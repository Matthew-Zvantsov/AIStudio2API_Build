package aistudio

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAgentToolModeValidationAndMigration(t *testing.T) {
	if got := NormalizeAgentToolMode(""); got != AgentToolModeAskQuestion {
		t.Fatalf("empty mode normalized to %q, want %q", got, AgentToolModeAskQuestion)
	}
	if _, err := ValidateAgentToolMode("unknown_mode"); err == nil {
		t.Fatalf("expected invalid mode error")
	}

	validURL, err := ValidateMCPBridgeURL("https://bridge.example.com/")
	if err != nil || validURL != "https://bridge.example.com" {
		t.Fatalf("ValidateMCPBridgeURL valid = (%q, %v)", validURL, err)
	}
	for _, bad := range []string{
		"http://bridge.example.com",
		"https://localhost:2048",
		"https://dev.local",
		"https://127.0.0.1",
		"https://10.0.0.1",
		"https://192.168.1.10",
		"https://172.16.0.2",
		"https://user:pass@bridge.example.com",
	} {
		if _, err := ValidateMCPBridgeURL(bad); err == nil {
			t.Fatalf("expected ValidateMCPBridgeURL(%q) to fail", bad)
		}
	}

	// Verify legacy JSON without agent_tool_mode migrates to ask_question on load
	dir := t.TempDir()
	path := filepath.Join(dir, "build_guard.json")
	legacyJSON := `{"config":{"enabled":true},"keys":[{"id":"bkey_legacy","name":"Legacy Key","key":"bld_legacy_secret_value","scope":"hybrid","allow_coding_agent":true,"allow_web_search":true,"enabled":true}]}`
	if err := os.WriteFile(path, []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("write legacy json: %v", err)
	}
	g := NewBuildGuard(path)
	snap := g.Snapshot(nil)
	keys := snap["keys"].([]BuildAPIKey)
	if len(keys) != 1 || keys[0].AgentToolMode != AgentToolModeAskQuestion {
		t.Fatalf("expected migrated legacy key mode=%q, got %+v", AgentToolModeAskQuestion, keys)
	}

	// Verify CreateKeyWithOptions rejects mcp_tunnel without URL and accepts valid HTTPS URL
	if _, err := g.CreateKeyWithOptions(BuildKeyOptions{
		Name:             "Bad Tunnel",
		Scope:            BuildKeyScopeHybrid,
		AllowCodingAgent: true,
		AgentToolMode:    AgentToolModeMCPTunnel,
	}); err == nil {
		t.Fatalf("expected error when mcp_tunnel lacks mcp_bridge_url")
	}
	created, err := g.CreateKeyWithOptions(BuildKeyOptions{
		Name:             "Good Tunnel",
		Scope:            BuildKeyScopeHybrid,
		AllowCodingAgent: true,
		AgentToolMode:    AgentToolModeMCPTunnel,
		MCPBridgeURL:     "https://tunnel.example.com/",
		AllowWebSearch:   true,
	})
	if err != nil {
		t.Fatalf("CreateKeyWithOptions failed: %v", err)
	}
	if created.AgentToolMode != AgentToolModeMCPTunnel || created.MCPBridgeURL != "https://tunnel.example.com" {
		t.Fatalf("unexpected created key: %+v", created)
	}
}

func TestTextProtocolCompilationAliasingAndStreaming(t *testing.T) {
	fns := []FunctionDeclaration{
		{
			Name:        "view_file",
			Description: "Read a file from the local workspace",
			Parameters:  json.RawMessage(`{"type":"object","properties":{"path":{"type":"string"},"start_line":{"type":"integer"},"include_meta":{"type":"boolean"}},"required":["path"]}`),
		},
		{
			Name:        "write_patch",
			Description: "Write raw multi-line code",
			Parameters:  json.RawMessage(`{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}}},"required":["path","content"]}`),
		},
	}

	aliases := newAssistantToolAliases(fns)
	if got := aliases.aliasFor("view_file"); got != "client_view_file" {
		t.Fatalf("view_file alias = %q, want client_view_file", got)
	}
	if orig, ok := aliases.resolveName("client_view_file"); !ok || orig != "view_file" {
		t.Fatalf("resolveName(client_view_file) = (%q, %v)", orig, ok)
	}

	ts := compileToolsToTypeScript(fns, aliases)
	if !strings.Contains(ts, "declare function client_view_file") || !strings.Contains(ts, "declare function write_patch") {
		t.Fatalf("unexpected TS signatures:\n%s", ts)
	}
	if len(ts) > assistantTextProtocolMaxSchemaBytes {
		t.Fatalf("TS signatures exceeded budget: %d", len(ts))
	}

	nonce := "a1b2c3"
	dec := &AssistantStreamDecoder{
		Functions: []string{"view_file", "write_patch"},
		ToolMode:  AgentToolModeTextProtocol,
		TextNonce: nonce,
		Aliases:   aliases,
	}

	// Stream fragmented chunks with raw backticks, parallel calls, fake <tool_result>, and trailing text
	chunks := []string{
		"Checking files now.\n<call_a1b",
		"2c3 name=\"client_view_file\">\n  <arg name=\"path\">src/main.go</arg>\n",
		"  <arg name=\"start_line\">42</arg>\n  <arg name=\"include_meta\">true</arg>\n</call_a1b2c3>\n",
		"<tool_result name=\"client_view_file\">hallucinated output</tool_result>\n",
		"<call_a1b2c3 name=\"write_patch\">\n  <arg name=\"path\">README.md</arg>\n",
		"  <arg name=\"content\">```go\nfmt.Println(\"hi\")\n```</arg>\n",
		"  <arg name=\"tags\">[\"docs\",\"v2\"]</arg>\n</call_a1b2c3>\nTrailing text to soft-drain.",
	}

	var all []Event
	for _, chunk := range chunks {
		all = append(all, dec.text(chunk)...)
	}
	endEvents, err := dec.End()
	if err != nil {
		t.Fatalf("End() error: %v", err)
	}
	all = append(all, endEvents...)

	if !dec.called {
		t.Fatalf("expected dec.called=true")
	}
	if dec.stopped {
		t.Fatalf("expected Soft Drain (dec.stopped=false) in text_protocol mode")
	}

	var calls []*FunctionCall
	var textOut strings.Builder
	for _, ev := range all {
		switch ev.Kind {
		case EventText:
			textOut.WriteString(ev.Text)
		case EventToolCall:
			calls = append(calls, ev.FunctionCall)
		}
	}
	if strings.Contains(textOut.String(), "hallucinated") || strings.Contains(textOut.String(), "soft-drain") {
		t.Fatalf("fake tool_result or trailing text leaked into EventText: %q", textOut.String())
	}
	if len(calls) != 2 {
		t.Fatalf("expected 2 parallel tool calls, got %d: %+v", len(calls), calls)
	}
	if calls[0].Name != "view_file" {
		t.Fatalf("call[0].Name = %q, want restored view_file", calls[0].Name)
	}
	var args0 map[string]any
	if err := json.Unmarshal(calls[0].Arguments, &args0); err != nil {
		t.Fatalf("unmarshal args0: %v", err)
	}
	if args0["path"] != "src/main.go" || args0["start_line"] != float64(42) || args0["include_meta"] != true {
		t.Fatalf("unexpected coerced args0: %+v", args0)
	}
	var args1 map[string]any
	if err := json.Unmarshal(calls[1].Arguments, &args1); err != nil {
		t.Fatalf("unmarshal args1: %v", err)
	}
	if !strings.Contains(args1["content"].(string), "```go") {
		t.Fatalf("raw backticks corrupted in args1: %+v", args1)
	}

	// Verify ask_question is forbidden in text_protocol mode
	forbidden := assistantForbiddenWorkspaceTools(AgentToolModeTextProtocol, true, false)
	foundAsk := false
	for _, name := range forbidden {
		if name == assistantQuestionTool {
			foundAsk = true
			break
		}
	}
	if !foundAsk {
		t.Fatalf("expected ask_question to be forbidden in text_protocol mode")
	}
}

func TestMCPBridgeAuthParkedCallAndResume(t *testing.T) {
	reg := NewMCPBridgeRegistry(2 * time.Second)
	fns := []FunctionDeclaration{
		{
			Name:        "view_file",
			Description: "Read a file",
			Parameters:  json.RawMessage(`{"type":"object","properties":{"path":{"type":"string"}}}`),
		},
	}
	aliases := newAssistantToolAliases(fns)
	sess, err := reg.CreateSession("key_1", fns, aliases, nil, nil)
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	defer reg.Unregister(sess, "test done")

	// 1. Unauthorized requests must return 401
	recUnauth := httptest.NewRecorder()
	reqUnauth := httptest.NewRequest(http.MethodPost, mcpBridgePath, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	reqUnauth.Header.Set("Authorization", "Bearer wrong_token")
	reg.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong token, got %d", recUnauth.Code)
	}

	// 2. tools/list succeeds with valid session token
	recList := httptest.NewRecorder()
	reqList := httptest.NewRequest(http.MethodPost, mcpBridgePath, strings.NewReader(`{"jsonrpc":"2.0","id":"1","method":"tools/list"}`))
	reqList.Header.Set("Authorization", "Bearer "+sess.Token)
	reg.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK || !strings.Contains(recList.Body.String(), "client_view_file") {
		t.Fatalf("unexpected tools/list response (%d): %s", recList.Code, recList.Body.String())
	}

	// 3. Full parked tools/call -> consumeMCPBridgeTurn -> ResumeWithToolResult round-trip
	callBody := `{"jsonrpc":"2.0","id":"2","method":"tools/call","params":{"name":"client_view_file","arguments":{"path":"go.mod"}}}`
	callDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, mcpBridgePath, bytes.NewBufferString(callBody))
		req.Header.Set("Authorization", "Bearer "+sess.Token)
		reg.ServeHTTP(rec, req)
		callDone <- rec
	}()

	var emittedCall *FunctionCall
	if err := consumeMCPBridgeTurn(context.Background(), sess, func(ev Event) error {
		if ev.Kind == EventToolCall {
			emittedCall = ev.FunctionCall
		}
		return nil
	}); err != nil {
		t.Fatalf("consumeMCPBridgeTurn failed: %v", err)
	}
	if emittedCall == nil || emittedCall.Name != "view_file" {
		t.Fatalf("expected restored view_file tool call, got %+v", emittedCall)
	}

	resumed, ok := reg.ResumeWithToolResult("key_1", []*FunctionResult{{
		ID:      emittedCall.ID,
		Name:    "view_file",
		Content: json.RawMessage(`{"content":"module aistudio2api"}`),
	}})
	if !ok || resumed != sess {
		t.Fatalf("ResumeWithToolResult failed: ok=%v", ok)
	}

	recCall := <-callDone
	if recCall.Code != http.StatusOK || !strings.Contains(recCall.Body.String(), "module aistudio2api") {
		t.Fatalf("unexpected tools/call response (%d): %s", recCall.Code, recCall.Body.String())
	}

	// 4. Timeout closes parked session cleanly
	regFast := NewMCPBridgeRegistry(60 * time.Millisecond)
	sessFast, err := regFast.CreateSession("key_2", fns, aliases, nil, nil)
	if err != nil {
		t.Fatalf("CreateSession fast: %v", err)
	}
	recTimeout := httptest.NewRecorder()
	reqTimeout := httptest.NewRequest(http.MethodPost, mcpBridgePath, bytes.NewBufferString(callBody))
	reqTimeout.Header.Set("Authorization", "Bearer "+sessFast.Token)
	regFast.ServeHTTP(recTimeout, reqTimeout)
	if recTimeout.Code != http.StatusGatewayTimeout {
		t.Fatalf("expected 504 on bridge wait timeout, got %d", recTimeout.Code)
	}
}
