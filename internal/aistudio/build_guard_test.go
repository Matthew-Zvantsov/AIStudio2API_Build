package aistudio

import (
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
	now := time.Now().UTC()
	g.now = func() time.Time { return now }

	created, err := g.CreateKey("OpenDevin Hybrid", BuildKeyScopeHybrid, true, true, nil)
	if err != nil {
		t.Fatalf("CreateKey failed: %v", err)
	}
	matched, err := g.MatchAPIKey([]string{created.Key})
	if err != nil || matched == nil || matched.ID != created.ID {
		t.Fatalf("MatchAPIKey failed: matched=%v err=%v", matched, err)
	}

	if _, err := g.RotateApplet("acc-1", "test@example.com", true); err != nil {
		t.Fatalf("initial force rotation failed: %v", err)
	}
	if _, err := g.RotateApplet("acc-1", "test@example.com", false); err == nil {
		t.Fatalf("second rotation inside cooldown should fail")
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
	dec := g.EvaluateRouteTest(pool, &key, string(key.Scope), safeRoute, false)
	if !dec.Allowed || dec.AccountID != "acc-1" {
		t.Fatalf("expected safe_chat route test to pass via acc-1, got %+v", dec)
	}

	agentRoute := ResolveBuildModelRoute("/v1/chat/completions", "gemini-2.5-pro-build-agent")
	decBlocked := g.EvaluateRouteTest(pool, &key, string(key.Scope), agentRoute, true)
	if decBlocked.Allowed || decBlocked.Code != "coding_agent_not_allowed" {
		t.Fatalf("expected coding_agent route test to be blocked for non-agent key, got %+v", decBlocked)
	}
}
