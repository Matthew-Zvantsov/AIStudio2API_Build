package aistudio

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// BuildProfile 表示 Build Safe Mode 对请求解析出的通道与安全配置档
type BuildProfile string

const (
	BuildProfilePlayground  BuildProfile = "playground"
	BuildProfileSafeChat    BuildProfile = "safe_chat"
	BuildProfileCodingAgent BuildProfile = "coding_agent"
)

// BuildKeyScope 表示受管 Build API key 的访问范围
type BuildKeyScope string

const (
	BuildKeyScopeHybrid    BuildKeyScope = "hybrid"
	BuildKeyScopeBuildOnly BuildKeyScope = "build_only"
)

// BuildGuardPreset 表示 Build Safe Mode 的防护预设等级
type BuildGuardPreset string

const (
	BuildPresetMaximum  BuildGuardPreset = "maximum"
	BuildPresetBalanced BuildGuardPreset = "balanced"
	BuildPresetCustom   BuildGuardPreset = "custom"
)

// SafeChatToolPolicy 表示 Safe Chat 模式下遇到客户端工具声明的处理策略
type SafeChatToolPolicy string

const (
	SafeChatToolReject SafeChatToolPolicy = "reject"
	SafeChatToolStrip  SafeChatToolPolicy = "strip"
)

// AgentToolMode 表示 Coding Agent (-build-agent) 密钥使用的客户端工具传输方式
type AgentToolMode string

const (
	// AgentToolModeAskQuestion 是默认的兼容模式：Markdown function_calls + ask_question
	AgentToolModeAskQuestion AgentToolMode = "ask_question"
	// AgentToolModeTextProtocol 是范式 1：紧凑 TS 签名 + 随机 nonce XML 标签 + 工具别名 + Natural EOS（不使用 ask_question）
	AgentToolModeTextProtocol AgentToolMode = "text_protocol"
	// AgentToolModeMCPTunnel 是范式 2A：经 HTTPS 隧道与虚拟 MCP 桥接 + 挂起生成，工具仍由客户端 IDE/CLI 执行
	AgentToolModeMCPTunnel AgentToolMode = "mcp_tunnel"
)

// ErrBuildKeyNotFound 表示指定 ID 的受管 Build API key 不存在
var ErrBuildKeyNotFound = errors.New("API key not found")

// NormalizeAgentToolMode 规范化工具传输模式，空值默认回退到 ask_question
func NormalizeAgentToolMode(mode AgentToolMode) AgentToolMode {
	switch AgentToolMode(strings.TrimSpace(string(mode))) {
	case AgentToolModeTextProtocol:
		return AgentToolModeTextProtocol
	case AgentToolModeMCPTunnel:
		return AgentToolModeMCPTunnel
	default:
		return AgentToolModeAskQuestion
	}
}

// ValidateAgentToolMode 校验客户端提交的工具传输模式
func ValidateAgentToolMode(mode AgentToolMode) (AgentToolMode, error) {
	trimmed := AgentToolMode(strings.TrimSpace(string(mode)))
	if trimmed == "" {
		return AgentToolModeAskQuestion, nil
	}
	switch trimmed {
	case AgentToolModeAskQuestion, AgentToolModeTextProtocol, AgentToolModeMCPTunnel:
		return trimmed, nil
	default:
		return "", fmt.Errorf("invalid agent_tool_mode %q (expected ask_question, text_protocol, or mcp_tunnel)", mode)
	}
}

// ValidateMCPBridgeURL 校验虚拟 MCP 隧道的公开 HTTPS 地址，拒绝非 HTTPS、内嵌凭据或本地/私网目标
func ValidateMCPBridgeURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > 512 {
		return "", errors.New("mcp_bridge_url must be at most 512 characters")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid mcp_bridge_url: %w", err)
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return "", errors.New("mcp_bridge_url must use https://")
	}
	if parsed.User != nil {
		return "", errors.New("mcp_bridge_url must not contain embedded credentials")
	}
	host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
	if host == "" {
		return "", errors.New("mcp_bridge_url must include a valid host")
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return "", errors.New("mcp_bridge_url must point to a public tunnel host, not localhost")
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsUnspecified() {
			return "", errors.New("mcp_bridge_url must not target loopback or private IP addresses")
		}
	}
	return trimmed, nil
}

const (
	assistantAgentModelSuffix = "-build-agent"
	buildStateFileName        = "build-safe-mode.json"
	maxBuildSecurityEvents    = 200
)

var naturalAppletTitles = []string{
	"Workspace Notes",
	"API Prototype",
	"Layout Sandbox",
	"Data Explorer",
	"UI Draft",
	"Spec Scratchpad",
	"Query Helper",
	"Component Lab",
	"Schema Workbench",
	"Docs Preview",
	"Draft Utility",
	"Style Inspector",
}

// BuildGuardConfig 定义 Build Safe Mode 的全局防封禁与隔离配置
type BuildGuardConfig struct {
	Enabled                        bool               `json:"enabled"`
	StrictIsolation                bool               `json:"strict_isolation"`
	Preset                         BuildGuardPreset   `json:"preset"`
	MinDelaySec                    int                `json:"min_delay_sec"`
	JitterSec                      int                `json:"jitter_sec"`
	HourlyLimitPerAccount          int                `json:"hourly_limit_per_account"`
	DailyLimitPerAccount           int                `json:"daily_limit_per_account"`
	AppletRotateTrajectories       int                `json:"applet_rotate_trajectories"`
	AppletRotateHours              int                `json:"applet_rotate_hours"`
	MinAppletCreateIntervalMinutes int                `json:"min_applet_create_interval_minutes"`
	AgentMaxStepsPer5m             int                `json:"agent_max_steps_per_5m"`
	MaxContextKBSafeChat           int                `json:"max_context_kb_safe_chat"`
	MaxContextKBAgent              int                `json:"max_context_kb_agent"`
	SafeChatToolPolicy             SafeChatToolPolicy `json:"safe_chat_tool_policy"`
	AutoQuarantineOn403            bool               `json:"auto_quarantine_on_403"`
	AutoQuarantineMalformedLimit   int                `json:"auto_quarantine_malformed_threshold"`
}

// DefaultBuildGuardConfig 返回默认开启最高安全防护（但总开关关闭，需手动启用）的配置
func DefaultBuildGuardConfig() BuildGuardConfig {
	return BuildGuardConfig{
		Enabled:                        false,
		StrictIsolation:                true,
		Preset:                         BuildPresetMaximum,
		MinDelaySec:                    25,
		JitterSec:                      20,
		HourlyLimitPerAccount:          12,
		DailyLimitPerAccount:           45,
		AppletRotateTrajectories:       25,
		AppletRotateHours:              12,
		MinAppletCreateIntervalMinutes: 60,
		AgentMaxStepsPer5m:             6,
		MaxContextKBSafeChat:           120,
		MaxContextKBAgent:              240,
		SafeChatToolPolicy:             SafeChatToolStrip,
		AutoQuarantineOn403:            true,
		AutoQuarantineMalformedLimit:   2,
	}
}

// ApplyPreset 根据 preset 更新防护参数
func (c *BuildGuardConfig) ApplyPreset(preset BuildGuardPreset) {
	c.Preset = preset
	switch preset {
	case BuildPresetMaximum:
		def := DefaultBuildGuardConfig()
		c.MinDelaySec = def.MinDelaySec
		c.JitterSec = def.JitterSec
		c.HourlyLimitPerAccount = def.HourlyLimitPerAccount
		c.DailyLimitPerAccount = def.DailyLimitPerAccount
		c.AppletRotateTrajectories = def.AppletRotateTrajectories
		c.AppletRotateHours = def.AppletRotateHours
		c.MinAppletCreateIntervalMinutes = def.MinAppletCreateIntervalMinutes
		c.AgentMaxStepsPer5m = def.AgentMaxStepsPer5m
		c.MaxContextKBSafeChat = def.MaxContextKBSafeChat
		c.MaxContextKBAgent = def.MaxContextKBAgent
		c.SafeChatToolPolicy = def.SafeChatToolPolicy
		c.AutoQuarantineOn403 = def.AutoQuarantineOn403
		c.AutoQuarantineMalformedLimit = def.AutoQuarantineMalformedLimit
	case BuildPresetBalanced:
		c.MinDelaySec = 15
		c.JitterSec = 15
		c.HourlyLimitPerAccount = 20
		c.DailyLimitPerAccount = 80
		c.AppletRotateTrajectories = 40
		c.AppletRotateHours = 24
		c.MinAppletCreateIntervalMinutes = 60
		c.AgentMaxStepsPer5m = 10
		c.MaxContextKBSafeChat = 180
		c.MaxContextKBAgent = 360
		c.SafeChatToolPolicy = SafeChatToolStrip
		c.AutoQuarantineOn403 = true
		c.AutoQuarantineMalformedLimit = 3
	}
}

// Validate 校验配置取值范围与一致性
func (c BuildGuardConfig) Validate() error {
	if c.Preset != BuildPresetMaximum && c.Preset != BuildPresetBalanced && c.Preset != BuildPresetCustom {
		return fmt.Errorf("invalid build preset %q", c.Preset)
	}
	if c.SafeChatToolPolicy != SafeChatToolReject && c.SafeChatToolPolicy != SafeChatToolStrip {
		return fmt.Errorf("invalid safe_chat_tool_policy %q", c.SafeChatToolPolicy)
	}
	if c.MinDelaySec < 10 || c.MinDelaySec > 300 {
		return fmt.Errorf("min_delay_sec must be between 10 and 300 seconds")
	}
	if c.JitterSec < 0 || c.JitterSec > 300 {
		return fmt.Errorf("jitter_sec must be between 0 and 300 seconds")
	}
	if c.HourlyLimitPerAccount < 1 || c.HourlyLimitPerAccount > 200 {
		return fmt.Errorf("hourly_limit_per_account must be between 1 and 200")
	}
	if c.DailyLimitPerAccount < c.HourlyLimitPerAccount || c.DailyLimitPerAccount > 1000 {
		return fmt.Errorf("daily_limit_per_account must be >= hourly_limit_per_account and <= 1000")
	}
	if c.AppletRotateTrajectories < 1 || c.AppletRotateHours < 1 || c.MinAppletCreateIntervalMinutes < 60 || c.MinAppletCreateIntervalMinutes > 1440 {
		return fmt.Errorf("applet rotation thresholds are out of safe bounds (min create cooldown >= 60 min)")
	}
	if c.AgentMaxStepsPer5m < 1 || c.AgentMaxStepsPer5m > 60 {
		return fmt.Errorf("agent_max_steps_per_5m must be between 1 and 60")
	}
	if c.AutoQuarantineMalformedLimit < 1 || c.AutoQuarantineMalformedLimit > 20 {
		return fmt.Errorf("auto_quarantine_malformed_threshold must be between 1 and 20")
	}
	return nil
}

// BuildAPIKey 是受管的 Hybrid 或 Build-only API key
type BuildAPIKey struct {
	ID               string        `json:"id"`
	Name             string        `json:"name"`
	Key              string        `json:"key"`
	Scope            BuildKeyScope `json:"scope"`
	AllowCodingAgent bool          `json:"allow_coding_agent"`
	AgentToolMode    AgentToolMode `json:"agent_tool_mode"`
	MCPBridgeURL     string        `json:"mcp_bridge_url,omitempty"`
	AllowWebSearch   bool          `json:"allow_web_search"`
	Enabled          bool          `json:"enabled"`
	AllowedAccounts  []string      `json:"allowed_accounts"`
	CreatedAt        time.Time     `json:"created_at"`
	LastUsedAt       *time.Time    `json:"last_used_at,omitempty"`
	RequestsToday    int           `json:"requests_today"`
}

// BuildKeyOptions 定义创建或更新受管 Build API key 时的完整参数
type BuildKeyOptions struct {
	Name             string
	Scope            BuildKeyScope
	AllowCodingAgent bool
	AgentToolMode    AgentToolMode
	MCPBridgeURL     string
	AllowWebSearch   bool
	Enabled          bool
	AllowedAccounts  []string
}

// BuildAccountPolicy 保存单个账户在 Build 模式下的授权、隔离、配额、应用轮换与熔断状态
type BuildAccountPolicy struct {
	AccountID           string      `json:"account_id"`
	Label               string      `json:"label"`
	AccountEnabled      bool        `json:"account_enabled"`
	AccountState        string      `json:"account_state"`
	BuildEnabled        bool        `json:"build_enabled"`
	BuildOnly           bool        `json:"build_only"`
	Quarantined         bool        `json:"quarantined"`
	QuarantineReason    string      `json:"quarantine_reason"`
	QuarantinedAt       *time.Time  `json:"quarantined_at,omitempty"`
	RequestsLastHour    int         `json:"requests_last_hour"`
	RequestsToday       int         `json:"requests_today"`
	StepsLast5m         int         `json:"steps_last_5m"`
	LastBuildRequestAt  *time.Time  `json:"last_build_request_at,omitempty"`
	NextReadyAt         *time.Time  `json:"next_ready_at,omitempty"`
	ConsecutiveFailures int         `json:"consecutive_failures"`
	AppletID            string      `json:"applet_id"`
	AppletTitle         string      `json:"applet_title"`
	AppletCreatedAt     *time.Time  `json:"applet_created_at,omitempty"`
	TrajectoriesCount   int         `json:"trajectories_count"`
	requestTimestamps   []time.Time `json:"-"`
	agentStepTimestamps []time.Time `json:"-"`
}

// BuildSecurityEvent 记录一次 Build 安全护栏动作
type BuildSecurityEvent struct {
	ID           string       `json:"id"`
	Time         time.Time    `json:"time"`
	Severity     string       `json:"severity"`
	Kind         string       `json:"kind"`
	AccountID    string       `json:"account_id,omitempty"`
	AccountLabel string       `json:"account_label,omitempty"`
	KeyName      string       `json:"key_name,omitempty"`
	Profile      BuildProfile `json:"profile,omitempty"`
	Message      string       `json:"message"`
}

// BuildRouteResolution 是模型名与 URL 前缀解析后的目标路由信息
type BuildRouteResolution struct {
	BaseModel        string       `json:"baseModel"`
	RequestedModel   string       `json:"requestedModel"`
	Profile          BuildProfile `json:"profile"`
	ThinkingSuffix   string       `json:"thinkingSuffix"`
	ViaPrefix        string       `json:"viaPrefix"`
	ViaSuffix        string       `json:"viaSuffix"`
	StrippedPathname string       `json:"strippedPathname"`
}

// BuildRouteTestDecision 表示干跑路由测试 (/api/build/test-route) 的安全护栏判定结果
type BuildRouteTestDecision struct {
	Allowed          bool   `json:"allowed"`
	Status           int    `json:"status,omitempty"`
	Code             string `json:"code,omitempty"`
	Message          string `json:"message,omitempty"`
	AccountID        string `json:"accountId,omitempty"`
	AccountLabel     string `json:"accountLabel,omitempty"`
	WaitMS           int64  `json:"waitMs,omitempty"`
	StripClientTools bool   `json:"stripClientTools,omitempty"`
}

// BuildGuardError 表示被 Build 安全护栏拦截的错误，携带 HTTP 状态码与错误码
type BuildGuardError struct {
	Status  int
	Code    string
	Message string
}

func (e *BuildGuardError) Error() string {
	return e.Message
}

// HTTPStatus 返回护栏错误对应的精确 HTTP 状态码，供 API 层错误编码器直接透传（避免退化为 502）
func (e *BuildGuardError) HTTPStatus() int {
	return e.Status
}

// ErrorCode 返回护栏错误的机器可读错误码
func (e *BuildGuardError) ErrorCode() string {
	return e.Code
}

type buildProfileContextKey struct{}
type buildKeyContextKey struct{}

// ContextWithBuildProfile 在上下文中写入解析后的 Build 安全配置档
func ContextWithBuildProfile(ctx context.Context, profile BuildProfile) context.Context {
	return context.WithValue(ctx, buildProfileContextKey{}, profile)
}

// BuildProfileFromContext 返回上下文中的 Build 配置档，缺省为 playground
func BuildProfileFromContext(ctx context.Context) BuildProfile {
	if profile, ok := ctx.Value(buildProfileContextKey{}).(BuildProfile); ok && profile != "" {
		return profile
	}
	return BuildProfilePlayground
}

// ContextWithBuildKey 在上下文中写入已鉴权的 Build/Hybrid API key
func ContextWithBuildKey(ctx context.Context, key *BuildAPIKey) context.Context {
	return context.WithValue(ctx, buildKeyContextKey{}, key)
}

// BuildKeyFromContext 返回上下文中已鉴权的 Build/Hybrid API key
func BuildKeyFromContext(ctx context.Context) *BuildAPIKey {
	key, _ := ctx.Value(buildKeyContextKey{}).(*BuildAPIKey)
	return key
}

// GenerateBuildAPIKey 使用加密安全随机数生成 bld_ 前缀密钥
func GenerateBuildAPIKey() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return "bld_" + hex.EncodeToString(buf), nil
}

// PickNaturalAppletTitle 返回不同于上次的自然 Build 应用标题
func PickNaturalAppletTitle(previous string) string {
	n, err := rand.Int(rand.Reader, big.NewInt(int64(len(naturalAppletTitles))))
	idx := 0
	if err == nil {
		idx = int(n.Int64())
	}
	title := naturalAppletTitles[idx]
	if title == previous && len(naturalAppletTitles) > 1 {
		title = naturalAppletTitles[(idx+1)%len(naturalAppletTitles)]
	}
	return title
}

func constantTimeStringEqual(a, b string) bool {
	sumA := sha256.Sum256([]byte(a))
	sumB := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(sumA[:], sumB[:]) == 1 && len(a) == len(b)
}

// ResolveBuildModelRoute 同时解析 /build/v1、/build/agent/v1 路径前缀、-build / -build-agent 后缀以及思考强度后缀
func ResolveBuildModelRoute(pathname string, rawModelID string) BuildRouteResolution {
	res := BuildRouteResolution{
		RequestedModel:   strings.TrimSpace(rawModelID),
		Profile:          BuildProfilePlayground,
		ViaPrefix:        "none",
		ViaSuffix:        "none",
		StrippedPathname: pathname,
	}

	switch {
	case strings.HasPrefix(pathname, "/build/agent/v1beta/") || pathname == "/build/agent/v1beta" ||
		strings.HasPrefix(pathname, "/build/agent/v1/") || pathname == "/build/agent/v1":
		res.ViaPrefix = "build_agent"
		res.StrippedPathname = strings.TrimPrefix(pathname, "/build/agent")
	case strings.HasPrefix(pathname, "/build/v1beta/") || pathname == "/build/v1beta" ||
		strings.HasPrefix(pathname, "/build/v1/") || pathname == "/build/v1":
		res.ViaPrefix = "build_safe"
		res.StrippedPathname = strings.TrimPrefix(pathname, "/build")
	}

	cleaned := strings.TrimPrefix(strings.TrimSpace(rawModelID), "models/")
	for _, suffix := range []string{"(minimal)", "(low)", "(medium)", "(high)", "(extra_high)", "(xhigh)", "(none)", "(max)"} {
		if len(cleaned) >= len(suffix) && strings.EqualFold(cleaned[len(cleaned)-len(suffix):], suffix) {
			res.ThinkingSuffix = cleaned[len(cleaned)-len(suffix):]
			cleaned = cleaned[:len(cleaned)-len(suffix)]
			break
		}
	}

	switch {
	case strings.HasSuffix(cleaned, assistantAgentModelSuffix):
		res.ViaSuffix = "build_agent"
		res.BaseModel = strings.TrimSuffix(cleaned, assistantAgentModelSuffix)
	case strings.HasSuffix(cleaned, assistantModelSuffix):
		res.ViaSuffix = "build"
		res.BaseModel = strings.TrimSuffix(cleaned, assistantModelSuffix)
	default:
		res.BaseModel = cleaned
	}

	if res.ViaPrefix == "build_agent" || res.ViaSuffix == "build_agent" {
		res.Profile = BuildProfileCodingAgent
	} else if res.ViaPrefix == "build_safe" || res.ViaSuffix == "build" {
		res.Profile = BuildProfileSafeChat
	}
	return res
}

// BuildGuard 是线程安全的 Build Safe Mode 运行时协调器与状态存储
type BuildGuard struct {
	mu       sync.Mutex
	filePath string
	config   BuildGuardConfig
	accounts map[string]*BuildAccountPolicy
	keys     []*BuildAPIKey
	events   []BuildSecurityEvent
	now      func() time.Time
}

type persistedBuildState struct {
	Config   BuildGuardConfig               `json:"config"`
	Accounts map[string]*BuildAccountPolicy `json:"accounts"`
	Keys     []*BuildAPIKey                 `json:"keys"`
	Events   []BuildSecurityEvent           `json:"events"`
}

var (
	defaultBuildGuardOnce sync.Once
	defaultBuildGuard     *BuildGuard
)

// DefaultBuildGuard 返回进程级共享 BuildGuard 实例
func DefaultBuildGuard() *BuildGuard {
	defaultBuildGuardOnce.Do(func() {
		defaultBuildGuard = NewBuildGuard("")
	})
	return defaultBuildGuard
}

// NewBuildGuard 创建 BuildGuard；storageDir 非空时从磁盘加载并持久化状态
func NewBuildGuard(storageDir string) *BuildGuard {
	g := &BuildGuard{
		config:   DefaultBuildGuardConfig(),
		accounts: make(map[string]*BuildAccountPolicy),
		keys:     make([]*BuildAPIKey, 0),
		events:   make([]BuildSecurityEvent, 0),
		now:      time.Now,
	}
	if strings.TrimSpace(storageDir) != "" {
		g.filePath = filepath.Join(storageDir, buildStateFileName)
		_ = g.loadLocked()
	}
	return g
}

func (g *BuildGuard) loadLocked() error {
	if g.filePath == "" {
		return nil
	}
	data, err := os.ReadFile(g.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var state persistedBuildState
	if err := json.Unmarshal(data, &state); err != nil {
		return err
	}
	migrated := migrateLegacyBuildGuardConfig(&state.Config)
	if err := state.Config.Validate(); err == nil {
		g.config = state.Config
	}
	if migrated {
		g.saveLocked()
	}
	if state.Accounts != nil {
		g.accounts = state.Accounts
	}
	if state.Keys != nil {
		g.keys = state.Keys
	} else {
		g.keys = make([]*BuildAPIKey, 0)
	}
	for _, key := range g.keys {
		if key != nil {
			if key.AllowedAccounts == nil {
				key.AllowedAccounts = make([]string, 0)
			}
			key.AgentToolMode = NormalizeAgentToolMode(key.AgentToolMode)
		}
	}
	if state.Events != nil {
		g.events = state.Events
	} else {
		g.events = make([]BuildSecurityEvent, 0)
	}
	return nil
}

func (g *BuildGuard) saveLocked() {
	if g.filePath == "" {
		return
	}
	payload, err := json.MarshalIndent(persistedBuildState{
		Config:   g.config,
		Accounts: g.accounts,
		Keys:     g.keys,
		Events:   g.events,
	}, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(g.filePath), 0o700)
	tmp := g.filePath + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o600); err == nil {
		_ = os.Rename(tmp, g.filePath)
	}
}

func (g *BuildGuard) appendEventLocked(severity, kind, accountID, accountLabel, keyName string, profile BuildProfile, message string) {
	now := g.now().UTC()
	idBytes := make([]byte, 6)
	_, _ = rand.Read(idBytes)
	event := BuildSecurityEvent{
		ID:           "bev_" + hex.EncodeToString(idBytes),
		Time:         now,
		Severity:     severity,
		Kind:         kind,
		AccountID:    accountID,
		AccountLabel: accountLabel,
		KeyName:      keyName,
		Profile:      profile,
		Message:      message,
	}
	g.events = append([]BuildSecurityEvent{event}, g.events...)
	if len(g.events) > maxBuildSecurityEvents {
		g.events = g.events[:maxBuildSecurityEvents]
	}
}

// Config 返回当前 Build Safe Mode 配置副本
func (g *BuildGuard) Config() BuildGuardConfig {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.config
}

// UpdateConfig 校验并保存新配置
func (g *BuildGuard) UpdateConfig(next BuildGuardConfig) (BuildGuardConfig, error) {
	if err := next.Validate(); err != nil {
		return BuildGuardConfig{}, err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.config = next
	g.appendEventLocked("info", "config", "", "", "", "", fmt.Sprintf("Build Safe Mode updated (enabled=%t, preset=%s, strict_isolation=%t)", next.Enabled, next.Preset, next.StrictIsolation))
	g.saveLocked()
	return g.config, nil
}

// MatchAPIKey 以常量时间匹配受管 Hybrid / Build-only API key
func (g *BuildGuard) MatchAPIKey(candidates []string) (*BuildAPIKey, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, cand := range candidates {
		cand = strings.TrimSpace(cand)
		if cand == "" {
			continue
		}
		for _, item := range g.keys {
			if constantTimeStringEqual(cand, item.Key) {
				if !g.config.Enabled {
					msg := fmt.Sprintf("Build Safe Mode is in Standby. Enable Build Safe Mode to use API key %q.", item.Name)
					g.appendEventLocked("warn", "auth", "", "", item.Name, "", msg)
					g.saveLocked()
					return nil, &BuildGuardError{
						Status:  http.StatusForbidden,
						Code:    "build_mode_disabled",
						Message: msg,
					}
				}
				if !item.Enabled {
					return nil, &BuildGuardError{
						Status:  http.StatusForbidden,
						Code:    "build_key_disabled",
						Message: fmt.Sprintf("Build API key %q is disabled", item.Name),
					}
				}
				copied := *item
				copied.AllowedAccounts = slices.Clone(item.AllowedAccounts)
				return &copied, nil
			}
		}
	}
	return nil, nil
}

// KeyByID 按 ID 返回受管 API key 副本，未找到时返回 nil
func (g *BuildGuard) KeyByID(id string) *BuildAPIKey {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, item := range g.keys {
		if item.ID == id {
			copied := *item
			copied.AllowedAccounts = cloneNonNilStrings(item.AllowedAccounts)
			return &copied
		}
	}
	return nil
}

// CreateKey 生成并保存一个新的 Hybrid 或 Build-only API key（默认使用 ask_question 工具模式）
func (g *BuildGuard) CreateKey(name string, scope BuildKeyScope, allowCodingAgent, allowWebSearch bool, allowedAccounts []string) (BuildAPIKey, error) {
	return g.CreateKeyWithOptions(BuildKeyOptions{
		Name:             name,
		Scope:            scope,
		AllowCodingAgent: allowCodingAgent,
		AgentToolMode:    AgentToolModeAskQuestion,
		AllowWebSearch:   allowWebSearch,
		Enabled:          true,
		AllowedAccounts:  allowedAccounts,
	})
}

// CreateKeyWithOptions 生成并保存带工具传输模式配置的受管 Build API key
func (g *BuildGuard) CreateKeyWithOptions(opts BuildKeyOptions) (BuildAPIKey, error) {
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		return BuildAPIKey{}, errors.New("API key name is required")
	}
	if opts.Scope != BuildKeyScopeHybrid && opts.Scope != BuildKeyScopeBuildOnly {
		return BuildAPIKey{}, fmt.Errorf("invalid key scope %q", opts.Scope)
	}
	mode, err := ValidateAgentToolMode(opts.AgentToolMode)
	if err != nil {
		return BuildAPIKey{}, err
	}
	bridgeURL, err := ValidateMCPBridgeURL(opts.MCPBridgeURL)
	if err != nil {
		return BuildAPIKey{}, err
	}
	if opts.AllowCodingAgent && mode == AgentToolModeMCPTunnel && bridgeURL == "" {
		return BuildAPIKey{}, errors.New("mcp_bridge_url is required when agent_tool_mode is mcp_tunnel")
	}
	secret, err := GenerateBuildAPIKey()
	if err != nil {
		return BuildAPIKey{}, err
	}
	idBytes := make([]byte, 8)
	_, _ = rand.Read(idBytes)
	key := &BuildAPIKey{
		ID:               "bkey_" + hex.EncodeToString(idBytes),
		Name:             name,
		Key:              secret,
		Scope:            opts.Scope,
		AllowCodingAgent: opts.AllowCodingAgent,
		AgentToolMode:    mode,
		MCPBridgeURL:     bridgeURL,
		AllowWebSearch:   opts.AllowWebSearch,
		Enabled:          true,
		AllowedAccounts:  cloneNonNilStrings(opts.AllowedAccounts),
		CreatedAt:        g.now().UTC(),
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.keys = append([]*BuildAPIKey{key}, g.keys...)
	g.appendEventLocked("info", "auth", "", "", key.Name, "", fmt.Sprintf("Created %s API key %q (coding_agent=%t, tool_mode=%s)", key.Scope, key.Name, key.AllowCodingAgent, key.AgentToolMode))
	g.saveLocked()
	return *key, nil
}

// UpdateKey 更新已有受管 API key 的名称、范围、权限或启用状态（保留原有 agent_tool_mode 与 mcp_bridge_url）
func (g *BuildGuard) UpdateKey(id string, name string, scope BuildKeyScope, allowCodingAgent, allowWebSearch, enabled bool, allowedAccounts []string) (BuildAPIKey, error) {
	existing := g.KeyByID(id)
	if existing == nil {
		return BuildAPIKey{}, ErrBuildKeyNotFound
	}
	return g.UpdateKeyWithOptions(id, BuildKeyOptions{
		Name:             name,
		Scope:            scope,
		AllowCodingAgent: allowCodingAgent,
		AgentToolMode:    existing.AgentToolMode,
		MCPBridgeURL:     existing.MCPBridgeURL,
		AllowWebSearch:   allowWebSearch,
		Enabled:          enabled,
		AllowedAccounts:  allowedAccounts,
	})
}

// UpdateKeyWithOptions 更新已有受管 API key 的完整配置，包括 agent_tool_mode 与 mcp_bridge_url
func (g *BuildGuard) UpdateKeyWithOptions(id string, opts BuildKeyOptions) (BuildAPIKey, error) {
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		return BuildAPIKey{}, errors.New("API key name is required")
	}
	if opts.Scope != BuildKeyScopeHybrid && opts.Scope != BuildKeyScopeBuildOnly {
		return BuildAPIKey{}, fmt.Errorf("invalid key scope %q", opts.Scope)
	}
	mode, err := ValidateAgentToolMode(opts.AgentToolMode)
	if err != nil {
		return BuildAPIKey{}, err
	}
	bridgeURL, err := ValidateMCPBridgeURL(opts.MCPBridgeURL)
	if err != nil {
		return BuildAPIKey{}, err
	}
	if opts.AllowCodingAgent && mode == AgentToolModeMCPTunnel && bridgeURL == "" {
		return BuildAPIKey{}, errors.New("mcp_bridge_url is required when agent_tool_mode is mcp_tunnel")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, key := range g.keys {
		if key.ID == id {
			key.Name = name
			key.Scope = opts.Scope
			key.AllowCodingAgent = opts.AllowCodingAgent
			key.AgentToolMode = mode
			key.MCPBridgeURL = bridgeURL
			key.AllowWebSearch = opts.AllowWebSearch
			key.Enabled = opts.Enabled
			key.AllowedAccounts = cloneNonNilStrings(opts.AllowedAccounts)
			g.appendEventLocked("info", "auth", "", "", key.Name, "", fmt.Sprintf("Updated API key %q (scope=%s, coding_agent=%t, tool_mode=%s, enabled=%t)", key.Name, key.Scope, key.AllowCodingAgent, key.AgentToolMode, key.Enabled))
			g.saveLocked()
			return *key, nil
		}
	}
	return BuildAPIKey{}, ErrBuildKeyNotFound
}

// DeleteKey 删除指定受管 API key
func (g *BuildGuard) DeleteKey(id string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for idx, key := range g.keys {
		if key.ID == id {
			name := key.Name
			g.keys = slices.Delete(g.keys, idx, idx+1)
			g.appendEventLocked("warn", "auth", "", "", name, "", fmt.Sprintf("Revoked Build API key %q", name))
			g.saveLocked()
			return true
		}
	}
	return false
}

// SetAccountPolicy 设置单账户的 Build opt-in 与 build_only 开关
func (g *BuildGuard) SetAccountPolicy(accountID, label string, buildEnabled, buildOnly bool) BuildAccountPolicy {
	g.mu.Lock()
	defer g.mu.Unlock()
	policy := g.ensureAccountLocked(accountID, label)
	policy.BuildEnabled = buildEnabled
	policy.BuildOnly = buildEnabled && buildOnly
	g.appendEventLocked("info", "config", accountID, policy.Label, "", "", fmt.Sprintf("Updated Build opt-in for %s (build_enabled=%t, build_only=%t)", policy.Label, policy.BuildEnabled, policy.BuildOnly))
	g.saveLocked()
	return *policy
}

// IsAccountBuildAllowed 判断账户是否允许在 Build 通道调度
func (g *BuildGuard) IsAccountBuildAllowed(accountID string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.config.Enabled {
		return false
	}
	policy, ok := g.accounts[accountID]
	return ok && policy.BuildEnabled && !policy.Quarantined
}

// IsAccountBuildOnly 判断账户是否被标记为仅用于 Build（不参与 Playground）
func (g *BuildGuard) IsAccountBuildOnly(accountID string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	policy, ok := g.accounts[accountID]
	return ok && policy.BuildEnabled && policy.BuildOnly
}

// RotateApplet 受控轮换账户的 Build 应用标题，遵守最小新建间隔防风控冷却
func (g *BuildGuard) RotateApplet(accountID, label string, force bool) (BuildAccountPolicy, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	policy := g.ensureAccountLocked(accountID, label)
	now := g.now().UTC()
	if !force && policy.AppletCreatedAt != nil {
		minWait := time.Duration(g.config.MinAppletCreateIntervalMinutes) * time.Minute
		if elapsed := now.Sub(*policy.AppletCreatedAt); elapsed < minWait {
			remaining := int((minWait - elapsed).Minutes()) + 1
			return *policy, &BuildGuardError{
				Status:  http.StatusTooManyRequests,
				Code:    "applet_rotation_cooldown",
				Message: fmt.Sprintf("Applet rotation cooldown active (%d min remaining to avoid creating too many My Apps entries)", remaining),
			}
		}
	}
	policy.AppletTitle = PickNaturalAppletTitle(policy.AppletTitle)
	policy.AppletID = ""
	policy.AppletCreatedAt = &now
	policy.TrajectoriesCount = 0
	g.appendEventLocked("info", "applet", accountID, policy.Label, "", "", fmt.Sprintf("Scheduled applet rotation for %s -> %q", policy.Label, policy.AppletTitle))
	g.saveLocked()
	return *policy, nil
}

// ClearQuarantine 手动解除账户 Build 隔离并清零连续失败计数
func (g *BuildGuard) ClearQuarantine(accountID, label string) BuildAccountPolicy {
	g.mu.Lock()
	defer g.mu.Unlock()
	policy := g.ensureAccountLocked(accountID, label)
	policy.Quarantined = false
	policy.QuarantineReason = ""
	policy.QuarantinedAt = nil
	policy.ConsecutiveFailures = 0
	g.appendEventLocked("info", "quarantine", accountID, policy.Label, "", "", fmt.Sprintf("Cleared Build quarantine for %s", policy.Label))
	g.saveLocked()
	return *policy
}

// RecordBuildFailure 在 403、验证拦截或连续 malformed_function_call / WAA 故障时触发熔断隔离
func (g *BuildGuard) RecordBuildFailure(accountID, label, kind string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	policy := g.ensureAccountLocked(accountID, label)
	policy.ConsecutiveFailures++
	quarantine := false
	reason := ""
	switch kind {
	case "verification_required":
		quarantine = true
		reason = "Google verification prompt detected on Build channel"
	case "http_403":
		if g.config.AutoQuarantineOn403 {
			quarantine = true
			reason = "Upstream HTTP 403 / permission denied on CodeAssistantOffline"
		}
	case "malformed_function_call", "waa_error":
		if policy.ConsecutiveFailures >= max(1, g.config.AutoQuarantineMalformedLimit) {
			quarantine = true
			reason = fmt.Sprintf("Repeated %s failures (%d/%d)", kind, policy.ConsecutiveFailures, g.config.AutoQuarantineMalformedLimit)
		}
	}
	if quarantine {
		now := g.now().UTC()
		policy.Quarantined = true
		policy.QuarantineReason = reason
		policy.QuarantinedAt = &now
		g.appendEventLocked("error", "quarantine", accountID, policy.Label, "", "", fmt.Sprintf("Auto-quarantined %s: %s", policy.Label, reason))
		g.saveLocked()
	}
	return quarantine
}

// CheckAndRecordBeforeBuild 在发送 CodeAssistantOffline 前执行配额、节奏、burst 限流并记账
func (g *BuildGuard) CheckAndRecordBeforeBuild(accountID, label string, profile BuildProfile, keyName string) (time.Duration, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.config.Enabled {
		return 0, &BuildGuardError{Status: http.StatusForbidden, Code: "build_mode_disabled", Message: "Build Safe Mode is disabled"}
	}
	policy := g.ensureAccountLocked(accountID, label)
	if !policy.BuildEnabled {
		return 0, &BuildGuardError{Status: http.StatusForbidden, Code: "account_build_not_enabled", Message: fmt.Sprintf("Account %s is not opted into Build Safe Mode", policy.Label)}
	}
	if policy.Quarantined {
		return 0, &BuildGuardError{Status: http.StatusServiceUnavailable, Code: "account_quarantined", Message: fmt.Sprintf("Account %s is in Build quarantine: %s", policy.Label, policy.QuarantineReason)}
	}
	now := g.now().UTC()
	policy.requestTimestamps = pruneTimes(policy.requestTimestamps, now.Add(-24*time.Hour))
	policy.agentStepTimestamps = pruneTimes(policy.agentStepTimestamps, now.Add(-5*time.Minute))
	lastHour := countSince(policy.requestTimestamps, now.Add(-time.Hour))
	today := len(policy.requestTimestamps)
	steps5m := len(policy.agentStepTimestamps)
	policy.RequestsLastHour = lastHour
	policy.RequestsToday = today
	policy.StepsLast5m = steps5m

	if lastHour >= g.config.HourlyLimitPerAccount {
		msg := fmt.Sprintf("Account %s reached hourly Build cap (%d/%d)", policy.Label, lastHour, g.config.HourlyLimitPerAccount)
		g.appendEventLocked("warn", "quota", accountID, policy.Label, keyName, profile, msg)
		return 0, &BuildGuardError{Status: http.StatusTooManyRequests, Code: "build_hourly_quota_exceeded", Message: msg}
	}
	if today >= g.config.DailyLimitPerAccount {
		msg := fmt.Sprintf("Account %s reached daily Build cap (%d/%d)", policy.Label, today, g.config.DailyLimitPerAccount)
		g.appendEventLocked("warn", "quota", accountID, policy.Label, keyName, profile, msg)
		return 0, &BuildGuardError{Status: http.StatusTooManyRequests, Code: "build_daily_quota_exceeded", Message: msg}
	}
	if profile == BuildProfileCodingAgent && steps5m >= g.config.AgentMaxStepsPer5m {
		msg := fmt.Sprintf("Account %s reached Coding Agent 5-minute burst limit (%d/%d)", policy.Label, steps5m, g.config.AgentMaxStepsPer5m)
		g.appendEventLocked("warn", "quota", accountID, policy.Label, keyName, profile, msg)
		return 0, &BuildGuardError{Status: http.StatusTooManyRequests, Code: "build_agent_burst_exceeded", Message: msg}
	}

	var wait time.Duration
	if policy.NextReadyAt != nil && policy.NextReadyAt.After(now) {
		wait = policy.NextReadyAt.Sub(now)
	}
	jitterSec := 0
	if g.config.JitterSec > 0 {
		if n, err := rand.Int(rand.Reader, big.NewInt(int64(g.config.JitterSec+1))); err == nil {
			jitterSec = int(n.Int64())
		}
	}
	nextReady := now.Add(wait + time.Duration(g.config.MinDelaySec+jitterSec)*time.Second)
	policy.LastBuildRequestAt = &now
	policy.NextReadyAt = &nextReady
	policy.requestTimestamps = append(policy.requestTimestamps, now)
	policy.RequestsLastHour = countSince(policy.requestTimestamps, now.Add(-time.Hour))
	policy.RequestsToday = len(policy.requestTimestamps)
	if profile == BuildProfileCodingAgent {
		policy.agentStepTimestamps = append(policy.agentStepTimestamps, now)
		policy.StepsLast5m = len(policy.agentStepTimestamps)
	}
	policy.TrajectoriesCount++
	policy.ConsecutiveFailures = 0
	g.saveLocked()
	return wait, nil
}

// RecordKeyUsage 记录一次受管 Build API key 的使用时间与当日请求计数（按 UTC 自然日自动归零）
func (g *BuildGuard) RecordKeyUsage(keyID string) {
	keyID = strings.TrimSpace(keyID)
	if keyID == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now().UTC()
	today := now.Format("2006-01-02")
	for _, key := range g.keys {
		if key.ID == keyID {
			if key.LastUsedAt == nil || key.LastUsedAt.UTC().Format("2006-01-02") != today {
				key.RequestsToday = 0
			}
			key.RequestsToday++
			ts := now
			key.LastUsedAt = &ts
			g.saveLocked()
			return
		}
	}
}

// PrepareGenerateRequest 在进入账户队列之前执行 Build Safe Mode 路由标准化、密钥权限校验与 Safe Chat 工具剥离/拦截
func (g *BuildGuard) PrepareGenerateRequest(ctx context.Context, request GenerateRequest) (GenerateRequest, error) {
	prefixProfile := BuildProfileFromContext(ctx)
	route := ResolveBuildModelRoute("", request.Model)
	profile := route.Profile
	if prefixProfile == BuildProfileCodingAgent {
		profile = BuildProfileCodingAgent
	} else if prefixProfile == BuildProfileSafeChat && profile != BuildProfileCodingAgent {
		profile = BuildProfileSafeChat
	}

	if prefixProfile == BuildProfileSafeChat && !IsAssistantModelID(request.Model) && strings.TrimSpace(request.Model) != "" {
		request.Model = strings.TrimPrefix(strings.TrimSpace(request.Model), "models/") + assistantModelSuffix
	} else if prefixProfile == BuildProfileCodingAgent && !IsAssistantModelID(request.Model) && strings.TrimSpace(request.Model) != "" {
		request.Model = strings.TrimPrefix(strings.TrimSpace(request.Model), "models/") + assistantAgentModelSuffix
	}

	buildKey := BuildKeyFromContext(ctx)
	keyName := ""
	if buildKey != nil {
		keyName = buildKey.Name
	}

	g.mu.Lock()
	defer g.mu.Unlock()

	if buildKey != nil && !g.config.Enabled {
		msg := fmt.Sprintf("Build Safe Mode is in Standby. Enable Build Safe Mode to use API key %q.", buildKey.Name)
		g.appendEventLocked("warn", "auth", "", "", keyName, profile, msg)
		g.saveLocked()
		return request, &BuildGuardError{Status: http.StatusForbidden, Code: "build_mode_disabled", Message: msg}
	}

	if profile == BuildProfilePlayground {
		if buildKey != nil && buildKey.Scope == BuildKeyScopeBuildOnly {
			msg := fmt.Sprintf("API key %q is scoped to Build only. Use a -build model, /build/v1 prefix, or a Hybrid key for Playground.", buildKey.Name)
			g.appendEventLocked("warn", "auth", "", "", keyName, profile, msg)
			g.saveLocked()
			return request, &BuildGuardError{Status: http.StatusForbidden, Code: "build_only_key_scope", Message: msg}
		}
		return request, nil
	}

	if !g.config.Enabled {
		msg := "Build Safe Mode is currently in Standby. Enable it in the Build Safe Mode tab to use -build or -build-agent models."
		g.appendEventLocked("warn", "auth", "", "", keyName, profile, msg)
		g.saveLocked()
		return request, &BuildGuardError{Status: http.StatusForbidden, Code: "build_mode_disabled", Message: msg}
	}

	if g.config.StrictIsolation && buildKey == nil {
		msg := "Strict Build isolation is enabled. Use a Hybrid or Build-only API key (bld_...) for Build routes."
		g.appendEventLocked("warn", "auth", "", "", keyName, profile, msg)
		g.saveLocked()
		return request, &BuildGuardError{Status: http.StatusForbidden, Code: "build_key_required", Message: msg}
	}

	if profile == BuildProfileCodingAgent && buildKey != nil && !buildKey.AllowCodingAgent {
		msg := fmt.Sprintf("API key %q is restricted to Safe Chat. Enable Coding Agent on this key or use -build instead of -build-agent.", buildKey.Name)
		g.appendEventLocked("warn", "auth", "", "", keyName, profile, msg)
		g.saveLocked()
		return request, &BuildGuardError{Status: http.StatusForbidden, Code: "coding_agent_not_allowed", Message: msg}
	}

	if profile == BuildProfileSafeChat && len(request.Tools.Functions) > 0 && request.Tools.ToolConfig.Mode != "none" {
		if g.config.SafeChatToolPolicy == SafeChatToolReject {
			msg := "Safe Chat (-build) blocks client tools; switch to -build-agent or /build/agent/v1, or set Safe Chat tool policy to strip."
			g.appendEventLocked("warn", "profile", "", "", keyName, profile, msg)
			g.saveLocked()
			return request, &BuildGuardError{Status: http.StatusBadRequest, Code: "safe_chat_tools_blocked", Message: msg}
		}
		strippedCount := len(request.Tools.Functions)
		request.Tools.Functions = nil
		request.Tools.ToolConfig.Mode = "none"
		request.Tools.ToolConfig.AllowedFunctionNames = nil
		g.appendEventLocked("info", "profile", "", "", keyName, profile, fmt.Sprintf("Stripped %d client tool declaration(s) for Safe Chat (-build)", strippedCount))
		g.saveLocked()
	}

	return request, nil
}

// migrateLegacyBuildGuardConfig 把旧版本未对齐的 Maximum / Balanced 预设配置迁移至与 UI 一致的统一预设
func migrateLegacyBuildGuardConfig(cfg *BuildGuardConfig) bool {
	if cfg == nil {
		return false
	}
	if cfg.Preset == BuildPresetMaximum &&
		cfg.MinDelaySec == 12 &&
		cfg.JitterSec == 16 &&
		cfg.HourlyLimitPerAccount == 15 &&
		cfg.DailyLimitPerAccount == 60 &&
		cfg.AppletRotateTrajectories == 12 &&
		cfg.AppletRotateHours == 24 &&
		cfg.MinAppletCreateIntervalMinutes == 180 {
		cfg.ApplyPreset(BuildPresetMaximum)
		return true
	}
	if cfg.Preset == BuildPresetBalanced &&
		cfg.MinDelaySec == 6 &&
		cfg.JitterSec == 8 &&
		cfg.HourlyLimitPerAccount == 30 &&
		cfg.DailyLimitPerAccount == 120 &&
		cfg.AppletRotateTrajectories == 24 &&
		cfg.AppletRotateHours == 48 &&
		cfg.MinAppletCreateIntervalMinutes == 90 {
		cfg.ApplyPreset(BuildPresetBalanced)
		return true
	}
	return false
}

// ClearEvents 清空 Build 安全事件日志（保持空切片避免 JSON 序列化为 null）
func (g *BuildGuard) ClearEvents() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.events = make([]BuildSecurityEvent, 0)
	g.saveLocked()
}

// EvaluateRouteTest 对单次模拟请求执行干跑安全校验（不消耗配额），并写入 Build 安全日志
func (g *BuildGuard) EvaluateRouteTest(
	poolAccounts []BuildAccountSummary,
	key *BuildAPIKey,
	authScope string,
	route BuildRouteResolution,
	hasClientTools bool,
) BuildRouteTestDecision {
	g.mu.Lock()
	defer g.mu.Unlock()

	keyName := ""
	if key != nil {
		keyName = key.Name
	}

	record := func(severity, kind string, decision BuildRouteTestDecision) BuildRouteTestDecision {
		msg := ""
		if decision.Allowed {
			target := decision.AccountLabel
			if target == "" {
				target = "Playground"
			}
			msg = fmt.Sprintf("Route test passed: %s -> %s via %s", route.RequestedModel, route.Profile, target)
		} else {
			msg = fmt.Sprintf("Route test blocked (%s): %s", decision.Code, decision.Message)
		}
		g.appendEventLocked(severity, kind, decision.AccountID, decision.AccountLabel, keyName, route.Profile, msg)
		g.saveLocked()
		return decision
	}

	if key != nil && !g.config.Enabled {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "build_mode_disabled",
			Message: fmt.Sprintf("Build Safe Mode is in Standby. Enable it to use managed API key %q.", key.Name),
		})
	}
	if key != nil && !key.Enabled {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "build_key_disabled",
			Message: fmt.Sprintf("Build API key %q is disabled.", key.Name),
		})
	}
	if authScope == "unauthorized" {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusUnauthorized,
			Code:    "invalid_api_key",
			Message: "Selected API key was not found or is invalid.",
		})
	}

	isBuildRoute := route.Profile == BuildProfileSafeChat || route.Profile == BuildProfileCodingAgent
	isBuildPrefix := route.ViaPrefix != "none"

	if authScope == string(BuildKeyScopeBuildOnly) && !isBuildRoute && !isBuildPrefix {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "build_only_key_scope",
			Message: "This API key is scoped to Build only. Use a -build model, /build/v1 prefix, or a Hybrid key for Playground.",
		})
	}

	if !isBuildRoute && !isBuildPrefix {
		return record("info", "profile", BuildRouteTestDecision{Allowed: true})
	}

	if !g.config.Enabled {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "build_mode_disabled",
			Message: "Build Safe Mode is currently in Standby. Enable it in the Build Safe Mode tab first.",
		})
	}

	if g.config.StrictIsolation && (authScope == "standard" || authScope == "open") {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "build_key_required",
			Message: "Strict Build isolation is enabled. Use a Hybrid or Build-only API key (bld_...) for Build routes.",
		})
	}

	if route.Profile == BuildProfileCodingAgent && key != nil && !key.AllowCodingAgent {
		return record("warn", "auth", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusForbidden,
			Code:    "coding_agent_not_allowed",
			Message: fmt.Sprintf("API key %q is restricted to Safe Chat. Enable \"Coding Agent\" on this key or use -build instead of -build-agent.", key.Name),
		})
	}

	stripClientTools := false
	if route.Profile == BuildProfileSafeChat && hasClientTools {
		if g.config.SafeChatToolPolicy == SafeChatToolReject {
			return record("warn", "profile", BuildRouteTestDecision{
				Allowed: false,
				Status:  http.StatusBadRequest,
				Code:    "safe_chat_tools_blocked",
				Message: "Safe Chat (-build) blocks client tool definitions to minimize ban risk. Switch to -build-agent (or /build/agent/v1) for coding agents, or set Safe Chat tool policy to \"strip\".",
			})
		}
		stripClientTools = true
	}

	now := g.now().UTC()
	var optIn []*BuildAccountPolicy
	for _, acc := range poolAccounts {
		policy := g.ensureAccountLocked(acc.ID, acc.Label)
		policy.AccountEnabled = acc.Enabled
		policy.AccountState = string(acc.State)
		if !policy.BuildEnabled || !policy.AccountEnabled || policy.AccountState != string(AccountReady) {
			continue
		}
		if key != nil && len(key.AllowedAccounts) > 0 && !slices.Contains(key.AllowedAccounts, policy.AccountID) {
			continue
		}
		optIn = append(optIn, policy)
	}

	if len(optIn) == 0 {
		return record("warn", "quota", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusServiceUnavailable,
			Code:    "no_build_accounts_enabled",
			Message: "No opt-in Build accounts are currently enabled for this key. Enable \"Allow Build\" on at least one account in Build -> Accounts & Applets.",
		})
	}

	var healthy []*BuildAccountPolicy
	for _, p := range optIn {
		if !p.Quarantined {
			healthy = append(healthy, p)
		}
	}
	if len(healthy) == 0 {
		return record("error", "quarantine", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusServiceUnavailable,
			Code:    "all_build_accounts_quarantined",
			Message: "All opt-in Build accounts are currently in quarantine. Review the Build Security Log and clear quarantine manually after checking account health.",
		})
	}

	slices.SortFunc(healthy, func(a, b *BuildAccountPolicy) int {
		return a.RequestsToday - b.RequestsToday
	})

	var best *BuildAccountPolicy
	var bestWait time.Duration
	quotaReason := ""
	for _, policy := range healthy {
		policy.requestTimestamps = pruneTimes(policy.requestTimestamps, now.Add(-24*time.Hour))
		policy.agentStepTimestamps = pruneTimes(policy.agentStepTimestamps, now.Add(-5*time.Minute))
		lastHour := countSince(policy.requestTimestamps, now.Add(-time.Hour))
		today := len(policy.requestTimestamps)
		steps5m := len(policy.agentStepTimestamps)
		if lastHour >= g.config.HourlyLimitPerAccount {
			quotaReason = fmt.Sprintf("Account %s reached hourly Build cap (%d/%d).", policy.Label, lastHour, g.config.HourlyLimitPerAccount)
			continue
		}
		if today >= g.config.DailyLimitPerAccount {
			quotaReason = fmt.Sprintf("Account %s reached daily Build cap (%d/%d).", policy.Label, today, g.config.DailyLimitPerAccount)
			continue
		}
		if route.Profile == BuildProfileCodingAgent && steps5m >= g.config.AgentMaxStepsPer5m {
			quotaReason = fmt.Sprintf("Account %s reached Coding Agent 5-minute burst limit (%d/%d steps).", policy.Label, steps5m, g.config.AgentMaxStepsPer5m)
			continue
		}
		var wait time.Duration
		if policy.NextReadyAt != nil && policy.NextReadyAt.After(now) {
			wait = policy.NextReadyAt.Sub(now)
		}
		if best == nil || wait < bestWait {
			best = policy
			bestWait = wait
		}
		if bestWait == 0 {
			break
		}
	}

	if best == nil {
		if quotaReason == "" {
			quotaReason = "All Build accounts reached their safety quota limits."
		}
		return record("warn", "quota", BuildRouteTestDecision{
			Allowed: false,
			Status:  http.StatusTooManyRequests,
			Code:    "build_quota_exceeded",
			Message: quotaReason,
		})
	}

	kind := "profile"
	if bestWait > 0 {
		kind = "pacing"
	}
	return record("info", kind, BuildRouteTestDecision{
		Allowed:          true,
		AccountID:        best.AccountID,
		AccountLabel:     best.Label,
		WaitMS:           bestWait.Milliseconds(),
		StripClientTools: stripClientTools,
	})
}

// BuildAccountSummary 是生成 Build 快照时所需的账户摘要字段
type BuildAccountSummary struct {
	ID      string
	Label   string
	Enabled bool
	State   AccountState
}

// Snapshot 返回供管理台渲染的完整 Build Safe Mode 状态快照（所有数组字段均为非 nil 切片）
func (g *BuildGuard) Snapshot(poolAccounts []BuildAccountSummary) map[string]any {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now().UTC()
	accountList := make([]BuildAccountPolicy, 0, len(poolAccounts))
	optIn, ready, quarantined, buildOnly, reqToday := 0, 0, 0, 0, 0
	for _, acc := range poolAccounts {
		policy := g.ensureAccountLocked(acc.ID, acc.Label)
		policy.AccountEnabled = acc.Enabled
		policy.AccountState = string(acc.State)
		policy.requestTimestamps = pruneTimes(policy.requestTimestamps, now.Add(-24*time.Hour))
		policy.agentStepTimestamps = pruneTimes(policy.agentStepTimestamps, now.Add(-5*time.Minute))
		policy.RequestsLastHour = countSince(policy.requestTimestamps, now.Add(-time.Hour))
		policy.RequestsToday = len(policy.requestTimestamps)
		policy.StepsLast5m = len(policy.agentStepTimestamps)
		if policy.BuildEnabled {
			optIn++
			if policy.BuildOnly {
				buildOnly++
			}
			if policy.Quarantined {
				quarantined++
			} else if policy.AccountEnabled && policy.AccountState == string(AccountReady) {
				ready++
			}
		}
		reqToday += policy.RequestsToday
		accountList = append(accountList, *policy)
	}
	activeKeys, hybridKeys, buildOnlyKeys := 0, 0, 0
	todayKey := now.Format("2006-01-02")
	keysCopy := make([]BuildAPIKey, 0, len(g.keys))
	for _, key := range g.keys {
		copied := *key
		copied.AllowedAccounts = cloneNonNilStrings(key.AllowedAccounts)
		if copied.LastUsedAt == nil || copied.LastUsedAt.UTC().Format("2006-01-02") != todayKey {
			copied.RequestsToday = 0
		}
		keysCopy = append(keysCopy, copied)
		if key.Enabled {
			activeKeys++
		}
		if key.Scope == BuildKeyScopeHybrid {
			hybridKeys++
		} else {
			buildOnlyKeys++
		}
	}
	eventsCopy := make([]BuildSecurityEvent, len(g.events))
	copy(eventsCopy, g.events)
	return map[string]any{
		"config":   g.config,
		"accounts": accountList,
		"keys":     keysCopy,
		"events":   eventsCopy,
		"summary": map[string]int{
			"opt_in_accounts":      optIn,
			"ready_accounts":       ready,
			"quarantined_accounts": quarantined,
			"build_only_accounts":  buildOnly,
			"active_keys":          activeKeys,
			"hybrid_keys":          hybridKeys,
			"build_only_keys":      buildOnlyKeys,
			"requests_today":       reqToday,
			"daily_capacity":       ready * g.config.DailyLimitPerAccount,
		},
	}
}

func cloneNonNilStrings(items []string) []string {
	if len(items) == 0 {
		return make([]string, 0)
	}
	out := make([]string, len(items))
	copy(out, items)
	return out
}

func (g *BuildGuard) ensureAccountLocked(accountID, label string) *BuildAccountPolicy {
	policy, ok := g.accounts[accountID]
	if !ok {
		policy = &BuildAccountPolicy{
			AccountID:   accountID,
			Label:       label,
			AppletTitle: PickNaturalAppletTitle(""),
		}
		g.accounts[accountID] = policy
	} else if label != "" {
		policy.Label = label
	}
	return policy
}

func pruneTimes(list []time.Time, cutoff time.Time) []time.Time {
	out := list[:0]
	for _, ts := range list {
		if ts.After(cutoff) {
			out = append(out, ts)
		}
	}
	return out
}

func countSince(list []time.Time, cutoff time.Time) int {
	n := 0
	for _, ts := range list {
		if ts.After(cutoff) {
			n++
		}
	}
	return n
}
