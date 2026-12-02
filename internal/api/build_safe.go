package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/Mag1cFall/AIStudio2API/internal/aistudio"
)

// buildPrefixMiddleware 处理 /build/v1/* 与 /build/agent/v1/* 专用前缀路由：
// 剥离前缀并把对应的 Build 安全配置档写入请求上下文，便于不接受模型后缀的 CLI 客户端使用
func buildPrefixMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route := aistudio.ResolveBuildModelRoute(r.URL.Path, "")
		if route.ViaPrefix != "none" {
			cloned := r.Clone(aistudio.ContextWithBuildProfile(r.Context(), route.Profile))
			cloned.URL.Path = route.StrippedPathname
			next.ServeHTTP(w, cloned)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// filterModelsForBuildScope 按当前请求的受管 API key 权限与 Build Safe Mode 隔离策略过滤可见模型列表
func filterModelsForBuildScope(r *http.Request, models []aistudio.Model) []aistudio.Model {
	guard := aistudio.DefaultBuildGuard()
	cfg := guard.Config()
	key := aistudio.BuildKeyFromContext(r.Context())
	prefixProfile := aistudio.BuildProfileFromContext(r.Context())

	if isPublicModelsDiscovery(r.Context()) {
		out := make([]aistudio.Model, 0, len(models))
		for _, m := range models {
			if aistudio.IsAssistantModelID(m.ID) {
				continue
			}
			out = append(out, m)
		}
		return out
	}

	if prefixProfile == aistudio.BuildProfileSafeChat || prefixProfile == aistudio.BuildProfileCodingAgent {
		if !cfg.Enabled {
			return []aistudio.Model{}
		}
		if cfg.StrictIsolation && key == nil {
			return []aistudio.Model{}
		}
		if prefixProfile == aistudio.BuildProfileCodingAgent && key != nil && !key.AllowCodingAgent {
			return []aistudio.Model{}
		}
		out := make([]aistudio.Model, 0, len(models))
		for _, m := range models {
			if aistudio.IsAssistantModelID(m.ID) {
				continue
			}
			if m.Capabilities["code_assistant"] {
				out = append(out, m)
			}
		}
		return out
	}

	if !cfg.Enabled && key != nil {
		return []aistudio.Model{}
	}

	allowBuild := cfg.Enabled && (key != nil || !cfg.StrictIsolation)
	allowAgent := allowBuild && (key == nil || key.AllowCodingAgent)
	buildOnly := key != nil && key.Scope == aistudio.BuildKeyScopeBuildOnly

	out := make([]aistudio.Model, 0, len(models))
	for _, m := range models {
		isAgent := strings.HasSuffix(m.ID, "-build-agent")
		isBuild := aistudio.IsAssistantModelID(m.ID)
		if isAgent && !allowAgent {
			continue
		}
		if isBuild && !isAgent && !allowBuild {
			continue
		}
		if buildOnly && !isBuild {
			continue
		}
		out = append(out, m)
	}
	return out
}

func (s *server) registerBuildSafeAdmin(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/build/state", s.handleBuildState)
	mux.HandleFunc("PUT /api/build/config", s.handleBuildConfigUpdate)
	mux.HandleFunc("PUT /api/build/accounts/{id}", s.handleBuildAccountUpdate)
	mux.HandleFunc("POST /api/build/accounts/{id}/rotate-applet", s.handleBuildRotateApplet)
	mux.HandleFunc("POST /api/build/accounts/{id}/clear-quarantine", s.handleBuildClearQuarantine)
	mux.HandleFunc("POST /api/build/keys", s.handleBuildKeyCreate)
	mux.HandleFunc("PUT /api/build/keys/{id}", s.handleBuildKeyUpdate)
	mux.HandleFunc("DELETE /api/build/keys/{id}", s.handleBuildKeyDelete)
	mux.HandleFunc("DELETE /api/build/events", s.handleBuildEventsClear)
	mux.HandleFunc("POST /api/build/test-route", s.handleBuildTestRoute)
}

func (s *server) buildAccountSnapshots(r *http.Request) []aistudio.BuildAccountSummary {
	if s.config.Admin == nil {
		return nil
	}
	accounts, err := s.config.Admin.Accounts(r.Context())
	if err != nil {
		return nil
	}
	out := make([]aistudio.BuildAccountSummary, 0, len(accounts))
	for _, acc := range accounts {
		out = append(out, aistudio.BuildAccountSummary{
			ID:      acc.ID,
			Label:   acc.Label,
			Enabled: acc.Enabled,
			State:   aistudio.AccountState(acc.State),
		})
	}
	return out
}

func (s *server) handleBuildState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, aistudio.DefaultBuildGuard().Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildConfigUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Preset                         *aistudio.BuildGuardPreset   `json:"preset"`
		Enabled                        *bool                        `json:"enabled"`
		StrictIsolation                *bool                        `json:"strict_isolation"`
		MinDelaySec                    *int                         `json:"min_delay_sec"`
		JitterSec                      *int                         `json:"jitter_sec"`
		HourlyLimitPerAccount          *int                         `json:"hourly_limit_per_account"`
		DailyLimitPerAccount           *int                         `json:"daily_limit_per_account"`
		AppletRotateTrajectories       *int                         `json:"applet_rotate_trajectories"`
		AppletRotateHours              *int                         `json:"applet_rotate_hours"`
		MinAppletCreateIntervalMinutes *int                         `json:"min_applet_create_interval_minutes"`
		AgentMaxStepsPer5m             *int                         `json:"agent_max_steps_per_5m"`
		MaxContextKBSafeChat           *int                         `json:"max_context_kb_safe_chat"`
		MaxContextKBAgent              *int                         `json:"max_context_kb_agent"`
		SafeChatToolPolicy             *aistudio.SafeChatToolPolicy `json:"safe_chat_tool_policy"`
		AutoQuarantineOn403            *bool                        `json:"auto_quarantine_on_403"`
		AutoQuarantineMalformedLimit   *int                         `json:"auto_quarantine_malformed_threshold"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_json", "Invalid request payload")
		return
	}
	guard := aistudio.DefaultBuildGuard()
	cfg := guard.Config()
	if body.Preset != nil {
		cfg.ApplyPreset(*body.Preset)
	}
	if body.Enabled != nil {
		cfg.Enabled = *body.Enabled
	}
	if body.StrictIsolation != nil {
		cfg.StrictIsolation = *body.StrictIsolation
	}
	if body.MinDelaySec != nil {
		cfg.MinDelaySec = *body.MinDelaySec
	}
	if body.JitterSec != nil {
		cfg.JitterSec = *body.JitterSec
	}
	if body.HourlyLimitPerAccount != nil {
		cfg.HourlyLimitPerAccount = *body.HourlyLimitPerAccount
	}
	if body.DailyLimitPerAccount != nil {
		cfg.DailyLimitPerAccount = *body.DailyLimitPerAccount
	}
	if body.AppletRotateTrajectories != nil {
		cfg.AppletRotateTrajectories = *body.AppletRotateTrajectories
	}
	if body.AppletRotateHours != nil {
		cfg.AppletRotateHours = *body.AppletRotateHours
	}
	if body.MinAppletCreateIntervalMinutes != nil {
		cfg.MinAppletCreateIntervalMinutes = *body.MinAppletCreateIntervalMinutes
	}
	if body.AgentMaxStepsPer5m != nil {
		cfg.AgentMaxStepsPer5m = *body.AgentMaxStepsPer5m
	}
	if body.MaxContextKBSafeChat != nil {
		cfg.MaxContextKBSafeChat = *body.MaxContextKBSafeChat
	}
	if body.MaxContextKBAgent != nil {
		cfg.MaxContextKBAgent = *body.MaxContextKBAgent
	}
	if body.SafeChatToolPolicy != nil {
		cfg.SafeChatToolPolicy = *body.SafeChatToolPolicy
	}
	if body.AutoQuarantineOn403 != nil {
		cfg.AutoQuarantineOn403 = *body.AutoQuarantineOn403
	}
	if body.AutoQuarantineMalformedLimit != nil {
		cfg.AutoQuarantineMalformedLimit = *body.AutoQuarantineMalformedLimit
	}
	if _, err := guard.UpdateConfig(cfg); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_build_config", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildAccountUpdate(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		BuildEnabled bool `json:"build_enabled"`
		BuildOnly    bool `json:"build_only"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_json", "Invalid request payload")
		return
	}
	label := id
	for _, acc := range s.buildAccountSnapshots(r) {
		if acc.ID == id {
			label = acc.Label
			break
		}
	}
	guard := aistudio.DefaultBuildGuard()
	guard.SetAccountPolicy(id, label, body.BuildEnabled, body.BuildOnly)
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildRotateApplet(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	label := id
	for _, acc := range s.buildAccountSnapshots(r) {
		if acc.ID == id {
			label = acc.Label
			break
		}
	}
	guard := aistudio.DefaultBuildGuard()
	if _, err := guard.RotateApplet(id, label, false); err != nil {
		if guardErr, ok := err.(*aistudio.BuildGuardError); ok {
			writeAdminError(w, guardErr.Status, guardErr.Code, guardErr.Message)
			return
		}
		writeAdminError(w, http.StatusBadRequest, "rotate_applet_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildClearQuarantine(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	label := id
	for _, acc := range s.buildAccountSnapshots(r) {
		if acc.ID == id {
			label = acc.Label
			break
		}
	}
	guard := aistudio.DefaultBuildGuard()
	guard.ClearQuarantine(id, label)
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildKeyCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name             string                 `json:"name"`
		Scope            aistudio.BuildKeyScope `json:"scope"`
		AllowCodingAgent bool                   `json:"allow_coding_agent"`
		AgentToolMode    aistudio.AgentToolMode `json:"agent_tool_mode"`
		MCPBridgeURL     string                 `json:"mcp_bridge_url"`
		AllowWebSearch   bool                   `json:"allow_web_search"`
		AllowedAccounts  []string               `json:"allowed_accounts"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_json", "Invalid request payload")
		return
	}
	guard := aistudio.DefaultBuildGuard()
	key, err := guard.CreateKeyWithOptions(aistudio.BuildKeyOptions{
		Name:             body.Name,
		Scope:            body.Scope,
		AllowCodingAgent: body.AllowCodingAgent,
		AgentToolMode:    body.AgentToolMode,
		MCPBridgeURL:     body.MCPBridgeURL,
		AllowWebSearch:   body.AllowWebSearch,
		Enabled:          true,
		AllowedAccounts:  body.AllowedAccounts,
	})
	if err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_build_key", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"key":   key,
		"state": guard.Snapshot(s.buildAccountSnapshots(r)),
	})
}

func (s *server) handleBuildKeyUpdate(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		Name             string                 `json:"name"`
		Scope            aistudio.BuildKeyScope `json:"scope"`
		AllowCodingAgent bool                   `json:"allow_coding_agent"`
		AgentToolMode    aistudio.AgentToolMode `json:"agent_tool_mode"`
		MCPBridgeURL     string                 `json:"mcp_bridge_url"`
		AllowWebSearch   bool                   `json:"allow_web_search"`
		Enabled          bool                   `json:"enabled"`
		AllowedAccounts  []string               `json:"allowed_accounts"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_json", "Invalid request payload")
		return
	}
	guard := aistudio.DefaultBuildGuard()
	key, err := guard.UpdateKeyWithOptions(id, aistudio.BuildKeyOptions{
		Name:             body.Name,
		Scope:            body.Scope,
		AllowCodingAgent: body.AllowCodingAgent,
		AgentToolMode:    body.AgentToolMode,
		MCPBridgeURL:     body.MCPBridgeURL,
		AllowWebSearch:   body.AllowWebSearch,
		Enabled:          body.Enabled,
		AllowedAccounts:  body.AllowedAccounts,
	})
	if err != nil {
		if errors.Is(err, aistudio.ErrBuildKeyNotFound) {
			writeAdminError(w, http.StatusNotFound, "build_key_not_found", err.Error())
			return
		}
		writeAdminError(w, http.StatusBadRequest, "invalid_build_key", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"key":   key,
		"state": guard.Snapshot(s.buildAccountSnapshots(r)),
	})
}

func (s *server) handleBuildKeyDelete(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	guard := aistudio.DefaultBuildGuard()
	if !guard.DeleteKey(id) {
		writeAdminError(w, http.StatusNotFound, "build_key_not_found", "Build API key not found")
		return
	}
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildEventsClear(w http.ResponseWriter, r *http.Request) {
	guard := aistudio.DefaultBuildGuard()
	guard.ClearEvents()
	writeJSON(w, http.StatusOK, guard.Snapshot(s.buildAccountSnapshots(r)))
}

func (s *server) handleBuildTestRoute(w http.ResponseWriter, r *http.Request) {
	var body struct {
		KeyID          string `json:"key_id"`
		Pathname       string `json:"pathname"`
		Model          string `json:"model"`
		HasClientTools bool   `json:"has_client_tools"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid_json", "Invalid request payload")
		return
	}
	targetPath := strings.TrimSpace(body.Pathname)
	if targetPath == "" {
		targetPath = "/v1/models"
	}
	targetModel := strings.TrimSpace(body.Model)
	if targetModel == "" {
		targetModel = "gemini-2.5-pro-build"
	}

	guard := aistudio.DefaultBuildGuard()
	var targetKey *aistudio.BuildAPIKey
	authScope := "open"
	if strings.TrimSpace(body.KeyID) != "" {
		targetKey = guard.KeyByID(body.KeyID)
		if targetKey == nil || !targetKey.Enabled {
			authScope = "unauthorized"
		} else {
			authScope = string(targetKey.Scope)
		}
	} else if s.config.APIKeys != nil && strings.TrimSpace(s.config.APIKeys()) != "" {
		authScope = "standard"
	}

	route := aistudio.ResolveBuildModelRoute(targetPath, targetModel)
	decision := guard.EvaluateRouteTest(s.buildAccountSnapshots(r), targetKey, authScope, route, body.HasClientTools)

	visibleModels := make([]string, 0)
	if authScope != "unauthorized" {
		var catalog []aistudio.Model
		if s.config.Admin != nil {
			if list, err := s.config.Admin.CatalogModels(r.Context()); err == nil {
				catalog = list
			}
		}
		if len(catalog) == 0 && s.service != nil {
			if list, err := s.service.Models(r.Context()); err == nil {
				catalog = list
			}
		}
		if len(catalog) > 0 {
			simCtx := r.Context()
			if targetKey != nil && targetKey.Enabled {
				simCtx = aistudio.ContextWithBuildKey(simCtx, targetKey)
			}
			if route.ViaPrefix != "none" {
				simCtx = aistudio.ContextWithBuildProfile(simCtx, route.Profile)
			}
			simReq := r.Clone(simCtx)
			simReq.URL.Path = route.StrippedPathname
			filtered := filterModelsForBuildScope(simReq, catalog)
			for _, m := range filtered {
				visibleModels = append(visibleModels, m.ID)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"route":          route,
		"auth_scope":     authScope,
		"visible_models": visibleModels,
		"decision":       decision,
	})
}
