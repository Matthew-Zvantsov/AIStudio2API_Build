package aistudio

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveBuildModelRoute(t *testing.T) {
	tests := []struct {
		name     string
		path     string
		model    string
		base     string
		profile  BuildProfile
		thinking string
	}{
		{"playground", "/v1/chat/completions", "gemini-2.5-pro(high)", "gemini-2.5-pro", BuildProfilePlayground, "(high)"},
		{"safe_suffix", "/v1/chat/completions", "gemini-2.5-pro-build(medium)", "gemini-2.5-pro", BuildProfileSafeChat, "(medium)"},
		{"agent_suffix", "/v1/chat/completions", "models/gemini-2.5-pro-build-agent(high)", "gemini-2.5-pro", BuildProfileCodingAgent, "(high)"},
		{"safe_prefix", "/build/v1/chat/completions", "gemini-2.5-pro", "gemini-2.5-pro", BuildProfileSafeChat, ""},
		{"agent_prefix", "/build/agent/v1beta/models", "gemini-2.5-flash", "gemini-2.5-flash", BuildProfileCodingAgent, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ResolveBuildModelRoute(tc.path, tc.model)
			if got.BaseModel != tc.base {
				t.Fatalf("base model = %q, want %q", got.BaseModel, tc.base)
			}
			if got.Profile != tc.profile {
				t.Fatalf("profile = %q, want %q", got.Profile, tc.profile)
			}
			if got.ThinkingSuffix != tc.thinking {
				t.Fatalf("thinking = %q, want %q", got.ThinkingSuffix, tc.thinking)
			}
		})
	}
}

func TestBuildGuardQuotasAndQuarantine(t *testing.T) {
	g := NewBuildGuard("")
	cfg := DefaultBuildGuardConfig()
	if cfg.MinDelaySec != 25 || cfg.JitterSec != 20 || cfg.HourlyLimitPerAccount != 12 || cfg.DailyLimitPerAccount != 45 ||
		cfg.AppletRotateTrajectories != 25 || cfg.AppletRotateHours != 12 || cfg.MinAppletCreateIntervalMinutes != 60 ||
		cfg.AgentMaxStepsPer5m != 6 || cfg.MaxContextKBSafeChat != 120 || cfg.MaxContextKBAgent != 240 ||
		cfg.SafeChatToolPolicy != SafeChatToolStrip || cfg.AutoQuarantineMalformedLimit != 2 {
		t.Fatalf("default config does not match unified Maximum Protection baseline: %+v", cfg)
	}
	cfg.Enabled = true
	cfg.HourlyLimitPerAccount = 2
	cfg.DailyLimitPerAccount = 4
	cfg.AgentMaxStepsPer5m = 1
	if _, err := g.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig failed: %v", err)
	}
	g.SetAccountPolicy("acc-1", "test@example.com", true, false)

	if _, err := g.CheckAndRecordBeforeBuild("acc-1", "test@example.com", BuildProfileCodingAgent, "OpenCode"); err != nil {
		t.Fatalf("first agent step should pass: %v", err)
	}
	if _, err := g.CheckAndRecordBeforeBuild("acc-1", "test@example.com", BuildProfileCodingAgent, "OpenCode"); err == nil {
		t.Fatalf("second agent step within 5m should be blocked by burst cap")
	}

	if !g.RecordBuildFailure("acc-1", "test@example.com", "http_403") {
		t.Fatalf("http_403 should auto-quarantine under maximum protection")
	}
	if g.IsAccountBuildAllowed("acc-1") {
		t.Fatalf("quarantined account must not be allowed for Build")
	}

	g.ClearQuarantine("acc-1", "test@example.com")
	if !g.IsAccountBuildAllowed("acc-1") {
		t.Fatalf("cleared account should be allowed again")
	}
}

func TestBuildGuardKeyLifecycleAndAppletCooldown(t *testing.T) {
	g := NewBuildGuard("")
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	g.now = func() time.Time { return now }

	created, err := g.CreateKey("OpenDevin Hybrid", BuildKeyScopeHybrid, true, true, nil)
	if err != nil {
		t.Fatalf("CreateKey failed: %v", err)
	}
	// In Standby (default disabled), MatchAPIKey must reject bld_ keys with 403 build_mode_disabled
	if matched, err := g.MatchAPIKey([]string{created.Key}); err == nil || matched != nil {
		t.Fatalf("expected Standby MatchAPIKey to block bld_ key, got matched=%v err=%v", matched, err)
	} else if guardErr, ok := err.(*BuildGuardError); !ok || guardErr.Status != http.StatusForbidden || guardErr.Code != "build_mode_disabled" {
		t.Fatalf("expected 403 build_mode_disabled in Standby, got %#v", err)
	}

	cfg := g.Config()
	cfg.Enabled = true
	if _, err := g.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig failed: %v", err)
	}
	matched, err := g.MatchAPIKey([]string{created.Key})
	if err != nil || matched == nil || matched.ID != created.ID {
		t.Fatalf("MatchAPIKey failed when enabled: matched=%v err=%v", matched, err)
	}

	g.RecordKeyUsage(created.ID)
	g.RecordKeyUsage(created.ID)
	snap := g.Snapshot(nil)
	keys := snap["keys"].([]BuildAPIKey)
	if len(keys) != 1 || keys[0].RequestsToday != 2 {
		t.Fatalf("expected RequestsToday=2 after two calls, got %+v", keys)
	}
	// Rollover to next UTC day resets count in snapshot
	now = now.Add(24 * time.Hour)
	snapNextDay := g.Snapshot(nil)
	keysNextDay := snapNextDay["keys"].([]BuildAPIKey)
	if keysNextDay[0].RequestsToday != 0 {
		t.Fatalf("expected RequestsToday=0 on next UTC day, got %d", keysNextDay[0].RequestsToday)
	}

	if _, err := g.RotateApplet("acc-1", "test@example.com", true); err != nil {
		t.Fatalf("initial force rotation failed: %v", err)
	}
	if _, err := g.RotateApplet("acc-1", "test@example.com", false); err == nil {
		t.Fatalf("second rotation inside cooldown should fail")
	}
}

func TestBuildGuardPrepareGenerateRequestAndErrorStatus(t *testing.T) {
	g := NewBuildGuard("")
	cfg := DefaultBuildGuardConfig()
	cfg.Enabled = true
	if _, err := g.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig failed: %v", err)
	}
	safeKey, err := g.CreateKey("OpenCode Safe", BuildKeyScopeHybrid, false, true, nil)
	if err != nil {
		t.Fatalf("CreateKey failed: %v", err)
	}

	// Default Maximum Protection policy strips client tools automatically on -build
	ctx := ContextWithBuildKey(context.Background(), &safeKey)
	req := GenerateRequest{
		Model: "gemini-4-neon-build",
		Tools: Tools{
			Functions:  []FunctionDeclaration{{Name: "read_file"}},
			ToolConfig: ToolConfig{Mode: "auto"},
		},
	}
	prepared, err := g.PrepareGenerateRequest(ctx, req)
	if err != nil {
		t.Fatalf("expected Safe Chat strip policy to allow request, got err=%v", err)
	}
	if len(prepared.Tools.Functions) != 0 || prepared.Tools.ToolConfig.Mode != "none" {
		t.Fatalf("expected client tools to be stripped, got %+v", prepared.Tools)
	}

	// Switching policy to reject returns BuildGuardError implementing HTTPStatus() == 400 and ErrorCode()
	cfg.SafeChatToolPolicy = SafeChatToolReject
	if _, err := g.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig reject failed: %v", err)
	}
	_, err = g.PrepareGenerateRequest(ctx, req)
	if err == nil {
		t.Fatalf("expected Safe Chat reject policy to block client tools")
	}
	guardErr, ok := err.(*BuildGuardError)
	if !ok {
		t.Fatalf("expected *BuildGuardError, got %T", err)
	}
	if guardErr.HTTPStatus() != http.StatusBadRequest || guardErr.ErrorCode() != "safe_chat_tools_blocked" {
		t.Fatalf("unexpected BuildGuardError status/code: %d %q", guardErr.HTTPStatus(), guardErr.ErrorCode())
	}

	// Prefix /build/v1 rewrites bare base model to -build
	prefixCtx := ContextWithBuildProfile(ctx, BuildProfileSafeChat)
	prefixPrepared, err := g.PrepareGenerateRequest(prefixCtx, GenerateRequest{Model: "gemini-4-neon"})
	if err != nil {
		t.Fatalf("expected prefix Safe Chat without tools to pass, got %v", err)
	}
	if prefixPrepared.Model != "gemini-4-neon-build" {
		t.Fatalf("expected model rewrite to gemini-4-neon-build, got %q", prefixPrepared.Model)
	}
}

func TestBuildGuardMigratesLegacyMaximumDefaults(t *testing.T) {
	dir := t.TempDir()
	legacy := `{
  "config": {
    "enabled": true,
    "strict_isolation": true,
    "preset": "maximum",
    "min_delay_sec": 12,
    "jitter_sec": 16,
    "hourly_limit_per_account": 15,
    "daily_limit_per_account": 60,
    "applet_rotate_trajectories": 12,
    "applet_rotate_hours": 24,
    "min_applet_create_interval_minutes": 180,
    "agent_max_steps_per_5m": 6,
    "max_context_kb_safe_chat": 96,
    "max_context_kb_agent": 160,
    "safe_chat_tool_policy": "reject",
    "auto_quarantine_on_403": true,
    "auto_quarantine_malformed_threshold": 3
  },
  "accounts": {},
  "keys": [],
  "events": []
}`
	if err := os.WriteFile(filepath.Join(dir, buildStateFileName), []byte(legacy), 0o600); err != nil {
		t.Fatalf("write legacy state: %v", err)
	}
	g := NewBuildGuard(dir)
	cfg := g.Config()
	if !cfg.Enabled || cfg.MinDelaySec != 25 || cfg.JitterSec != 20 || cfg.HourlyLimitPerAccount != 12 || cfg.DailyLimitPerAccount != 45 || cfg.SafeChatToolPolicy != SafeChatToolStrip {
		t.Fatalf("legacy maximum config was not migrated cleanly: %+v", cfg)
	}
}

func TestBuildGuardSnapshotNonNilSlicesAndRouteTest(t *testing.T) {
	g := NewBuildGuard("")

	snap := g.Snapshot(nil)
	if accounts, ok := snap["accounts"].([]BuildAccountPolicy); !ok || accounts == nil {
		t.Fatalf("expected non-nil empty accounts slice, got %#v", snap["accounts"])
	}
	if keys, ok := snap["keys"].([]BuildAPIKey); !ok || keys == nil {
		t.Fatalf("expected non-nil empty keys slice, got %#v", snap["keys"])
	}
	if events, ok := snap["events"].([]BuildSecurityEvent); !ok || events == nil {
		t.Fatalf("expected non-nil empty events slice, got %#v", snap["events"])
	}

	cfg := DefaultBuildGuardConfig()
	cfg.Enabled = true
	if _, err := g.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig failed: %v", err)
	}
	g.ClearEvents()
	snapAfterClear := g.Snapshot(nil)
	if events, ok := snapAfterClear["events"].([]BuildSecurityEvent); !ok || events == nil {
		t.Fatalf("expected non-nil events slice after ClearEvents, got %#v", snapAfterClear["events"])
	}

	key, err := g.CreateKey("CLI Hybrid", BuildKeyScopeHybrid, false, true, nil)
	if err != nil {
		t.Fatalf("CreateKey failed: %v", err)
	}
	if key.AllowedAccounts == nil {
		t.Fatalf("expected non-nil AllowedAccounts on created key")
	}
	g.SetAccountPolicy("acc-1", "sandbox@example.com", true, false)
	pool := []BuildAccountSummary{{ID: "acc-1", Label: "sandbox@example.com", Enabled: true, State: AccountReady}}

	safeRoute := ResolveBuildModelRoute("/v1/chat/completions", "gemini-2.5-pro-build")
	dec := g.EvaluateRouteTest(pool, &key, string(key.Scope), safeRoute, true)
	if !dec.Allowed || dec.AccountID != "acc-1" || !dec.StripClientTools {
		t.Fatalf("expected safe_chat route test to strip tools and pass via acc-1, got %+v", dec)
	}

	agentRoute := ResolveBuildModelRoute("/v1/chat/completions", "gemini-2.5-pro-build-agent")
	decBlocked := g.EvaluateRouteTest(pool, &key, string(key.Scope), agentRoute, true)
	if decBlocked.Allowed || decBlocked.Code != "coding_agent_not_allowed" {
		t.Fatalf("expected coding_agent route test to be blocked for non-agent key, got %+v", decBlocked)
	}
}

func TestBuildGuardStandbyLockdown(t *testing.T) {
	g := NewBuildGuard("")
	hybridKey, err := g.CreateKey("Hybrid", BuildKeyScopeHybrid, true, true, nil)
	if err != nil {
		t.Fatalf("CreateKey hybrid failed: %v", err)
	}
	buildOnlyKey, err := g.CreateKey("BuildOnly", BuildKeyScopeBuildOnly, true, true, nil)
	if err != nil {
		t.Fatalf("CreateKey buildOnly failed: %v", err)
	}

	// Standby must block both hybrid and build_only keys in MatchAPIKey
	for _, k := range []BuildAPIKey{hybridKey, buildOnlyKey} {
		_, matchErr := g.MatchAPIKey([]string{k.Key})
		guardErr, ok := matchErr.(*BuildGuardError)
		if !ok || guardErr.Status != http.StatusForbidden || guardErr.Code != "build_mode_disabled" {
			t.Fatalf("expected 403 build_mode_disabled for %s key in Standby, got %#v", k.Scope, matchErr)
		}
	}

	// Standby must block -build and -build-agent even without a bld_ key
	for _, modelID := range []string{"gemini-2.5-pro-build", "gemini-2.5-pro-build-agent"} {
		_, prepErr := g.PrepareGenerateRequest(context.Background(), GenerateRequest{Model: modelID})
		guardErr, ok := prepErr.(*BuildGuardError)
		if !ok || guardErr.Status != http.StatusForbidden || guardErr.Code != "build_mode_disabled" {
			t.Fatalf("expected 403 build_mode_disabled for %s in Standby, got %#v", modelID, prepErr)
		}
	}

	// Regular playground model without bld_ key still passes in Standby
	if _, prepErr := g.PrepareGenerateRequest(context.Background(), GenerateRequest{Model: "gemini-2.5-pro"}); prepErr != nil {
		t.Fatalf("expected regular Playground model to pass in Standby, got %v", prepErr)
	}

	// Route test in Standby blocks bld_ key even on Playground model
	pool := []BuildAccountSummary{{ID: "acc-1", Label: "sandbox@example.com", Enabled: true, State: AccountReady}}
	dec := g.EvaluateRouteTest(pool, &hybridKey, string(hybridKey.Scope), ResolveBuildModelRoute("/v1/chat/completions", "gemini-2.5-pro"), false)
	if dec.Allowed || dec.Code != "build_mode_disabled" {
		t.Fatalf("expected route test to block hybrid key in Standby, got %+v", dec)
	}
}

