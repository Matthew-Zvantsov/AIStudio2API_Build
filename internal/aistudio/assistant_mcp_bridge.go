package aistudio

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	// mcpBridgePath 是代理暴露给外部 HTTPS 隧道转发的虚拟 MCP JSON-RPC 端点
	mcpBridgePath = "/internal/mcp-bridge"
	// mcpBridgeScriptName 是写入 Build 应用工作区的轻量桥接脚本文件名
	mcpBridgeScriptName = ".agent-bridge.mjs"
	// mcpBridgeDefaultWaitTimeout 是容器内单次 run_command 在桥接端点挂起等待客户端 IDE/CLI 返回结果的最长时间
	mcpBridgeDefaultWaitTimeout = 45 * time.Second
	// mcpBridgeMaxSessionsPerKey 限制单个 Build API key 同时挂起的虚拟 MCP 会话数，防止资源耗尽
	mcpBridgeMaxSessionsPerKey = 8
	// mcpBridgeMaxBodyBytes 限制 /internal/mcp-bridge 单次请求体上限（2 MB）
	mcpBridgeMaxBodyBytes = 2 << 20
)

// mcpBridgeScriptSource 是部署到 Build 应用容器内的最小桥接客户端脚本（仅做 HTTPS JSON-RPC 转发，不在代理宿主机执行任何命令）
const mcpBridgeScriptSource = `#!/usr/bin/env node
import fs from 'node:fs';

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

const args = process.argv.slice(2);
let url = process.env.MCP_BRIDGE_URL || '';
let token = process.env.MCP_BRIDGE_TOKEN || '';
let method = 'tools/call';
let toolName = '';
let rawArgs = '';

for (let i = 0; i < args.length; i++) {
  const cur = args[i];
  if (cur === '--url' && args[i + 1]) { url = args[++i]; }
  else if (cur === '--token' && args[i + 1]) { token = args[++i]; }
  else if (cur === '--list') { method = 'tools/list'; }
  else if (cur === '--tool' && args[i + 1]) { toolName = args[++i]; }
  else if (cur === '--args' && args[i + 1]) { rawArgs = args[++i]; }
  else if (!toolName && !cur.startsWith('--')) { toolName = cur; }
}

if (!rawArgs && method === 'tools/call' && !process.stdin.isTTY) {
  rawArgs = readStdin().trim();
}

let parsedArgs = {};
if (rawArgs) {
  try {
    parsedArgs = JSON.parse(rawArgs);
  } catch (err) {
    console.error(JSON.stringify({ error: 'Invalid JSON arguments: ' + String(err) }));
    process.exit(2);
  }
}

const payload = method === 'tools/list'
  ? { jsonrpc: '2.0', id: 'list', method: 'tools/list', params: {} }
  : { jsonrpc: '2.0', id: 'call_' + Date.now(), method: 'tools/call', params: { name: toolName, arguments: parsedArgs } };

const res = await fetch(url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'authorization': 'Bearer ' + token,
  },
  body: JSON.stringify(payload),
});

const text = await res.text();
if (!res.ok) {
  console.error(text || ('HTTP ' + res.status));
  process.exit(1);
}
process.stdout.write(text + '\n');
`

type mcpToolResult struct {
	Content json.RawMessage
	IsError bool
	ErrMsg  string
}

type mcpPendingCall struct {
	ToolCallID string
	Name       string
	Arguments  json.RawMessage
	ResultCh   chan mcpToolResult
	CreatedAt  time.Time
}

// MCPBridgeSession 表示一次挂起中的范式 2A（Virtual MCP Tunnel Bridge）Build 流会话
type MCPBridgeSession struct {
	ID         string
	Token      string
	KeyID      string
	Aliases    *assistantToolAliases
	Tools      []FunctionDeclaration
	CreatedAt  time.Time
	WaitLimit  time.Duration
	callCh     chan *mcpPendingCall
	eventCh    chan Event
	doneCh     chan struct{}
	cancel     context.CancelFunc
	cleanup    *assistantCleanup
	mu         sync.Mutex
	streamErr  error
	closed     bool
	parkedCall *mcpPendingCall
}

func (s *MCPBridgeSession) finishStream(err error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.streamErr = err
	s.closed = true
	parked := s.parkedCall
	s.parkedCall = nil
	s.mu.Unlock()
	if parked != nil {
		select {
		case parked.ResultCh <- mcpToolResult{IsError: true, ErrMsg: "upstream generation ended"}:
		default:
		}
	}
	close(s.doneCh)
}

func (s *MCPBridgeSession) streamError() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.streamErr
}

// Close 终止挂起会话、通知等待中的桥接请求并触发上游清理
func (s *MCPBridgeSession) Close(reason string) {
	s.mu.Lock()
	alreadyClosed := s.closed
	s.closed = true
	parked := s.parkedCall
	s.parkedCall = nil
	s.mu.Unlock()
	if parked != nil {
		select {
		case parked.ResultCh <- mcpToolResult{IsError: true, ErrMsg: reason}:
		default:
		}
	}
	if s.cancel != nil {
		s.cancel()
	}
	if s.cleanup != nil {
		s.cleanup.run()
	}
	if !alreadyClosed {
		select {
		case <-s.doneCh:
		default:
			close(s.doneCh)
		}
	}
}

// MCPBridgeRegistry 管理所有处于活动/挂起状态的虚拟 MCP 桥接会话，不执行任何本地命令
type MCPBridgeRegistry struct {
	mu           sync.Mutex
	byToken      map[string]*MCPBridgeSession
	byCallID     map[string]*MCPBridgeSession
	byKey        map[string][]*MCPBridgeSession
	seededApplet map[string]bool
	waitTimeout  time.Duration
}

var (
	defaultMCPBridgeOnce sync.Once
	defaultMCPBridge     *MCPBridgeRegistry
)

// DefaultMCPBridge 返回进程级共享的虚拟 MCP 桥接注册表
func DefaultMCPBridge() *MCPBridgeRegistry {
	defaultMCPBridgeOnce.Do(func() {
		defaultMCPBridge = NewMCPBridgeRegistry(mcpBridgeDefaultWaitTimeout)
	})
	return defaultMCPBridge
}

// NewMCPBridgeRegistry 创建可配置等待超时的虚拟 MCP 桥接注册表
func NewMCPBridgeRegistry(waitTimeout time.Duration) *MCPBridgeRegistry {
	if waitTimeout <= 0 {
		waitTimeout = mcpBridgeDefaultWaitTimeout
	}
	return &MCPBridgeRegistry{
		byToken:      make(map[string]*MCPBridgeSession),
		byCallID:     make(map[string]*MCPBridgeSession),
		byKey:        make(map[string][]*MCPBridgeSession),
		seededApplet: make(map[string]bool),
		waitTimeout:  waitTimeout,
	}
}

func randomHexToken(byteLen int) (string, error) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// CreateSession 为单次 Build 代理会话生成一次性加密随机 Bearer 令牌并注册会话
func (r *MCPBridgeRegistry) CreateSession(keyID string, tools []FunctionDeclaration, aliases *assistantToolAliases, cancel context.CancelFunc, cleanup *assistantCleanup) (*MCPBridgeSession, error) {
	token, err := randomHexToken(32)
	if err != nil {
		return nil, err
	}
	id, err := randomHexToken(8)
	if err != nil {
		return nil, err
	}
	session := &MCPBridgeSession{
		ID:        "mcps_" + id,
		Token:     token,
		KeyID:     keyID,
		Aliases:   aliases,
		Tools:     tools,
		CreatedAt: time.Now().UTC(),
		WaitLimit: r.waitTimeout,
		callCh:    make(chan *mcpPendingCall, 4),
		eventCh:   make(chan Event, 64),
		doneCh:    make(chan struct{}),
		cancel:    cancel,
		cleanup:   cleanup,
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	list := r.byKey[keyID]
	for len(list) >= mcpBridgeMaxSessionsPerKey {
		oldest := list[0]
		list = list[1:]
		r.removeLocked(oldest)
		go oldest.Close("session evicted due to per-key limit")
	}
	r.byToken[token] = session
	r.byKey[keyID] = append(list, session)
	return session, nil
}

// Unregister 从注册表移除会话并关闭之
func (r *MCPBridgeRegistry) Unregister(session *MCPBridgeSession, reason string) {
	if session == nil {
		return
	}
	r.mu.Lock()
	r.removeLocked(session)
	r.mu.Unlock()
	session.Close(reason)
}

func (r *MCPBridgeRegistry) removeLocked(session *MCPBridgeSession) {
	delete(r.byToken, session.Token)
	for callID, owner := range r.byCallID {
		if owner == session {
			delete(r.byCallID, callID)
		}
	}
	list := r.byKey[session.KeyID]
	kept := list[:0]
	for _, item := range list {
		if item != session {
			kept = append(kept, item)
		}
	}
	if len(kept) == 0 {
		delete(r.byKey, session.KeyID)
	} else {
		r.byKey[session.KeyID] = kept
	}
}

// matchTokenLocked 以常量时间比对一次性会话 Bearer 令牌
func (r *MCPBridgeRegistry) matchSessionByToken(bearer string) *MCPBridgeSession {
	bearer = strings.TrimSpace(bearer)
	if bearer == "" {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	var matched *MCPBridgeSession
	for tok, sess := range r.byToken {
		if constantTimeStringEqual(bearer, tok) {
			matched = sess
		}
	}
	return matched
}

// ParkToolCall 登记来自容器的 tools/call 请求并阻塞等待客户端 IDE/CLI 回传结果
func (r *MCPBridgeRegistry) ParkToolCall(ctx context.Context, session *MCPBridgeSession, rawName string, rawArgs json.RawMessage) (mcpToolResult, error) {
	resolvedName, ok := session.Aliases.resolveName(rawName)
	if !ok {
		return mcpToolResult{}, fmt.Errorf("unknown client tool %q", rawName)
	}
	if len(bytes.TrimSpace(rawArgs)) == 0 {
		rawArgs = json.RawMessage(`{}`)
	}
	call := &mcpPendingCall{
		ToolCallID: uuid.NewString(),
		Name:       resolvedName,
		Arguments:  rawArgs,
		ResultCh:   make(chan mcpToolResult, 1),
		CreatedAt:  time.Now().UTC(),
	}

	r.mu.Lock()
	if _, exists := r.byToken[session.Token]; !exists {
		r.mu.Unlock()
		return mcpToolResult{}, errors.New("bridge session is closed")
	}
	session.mu.Lock()
	if session.closed {
		session.mu.Unlock()
		r.mu.Unlock()
		return mcpToolResult{}, errors.New("bridge session is closed")
	}
	session.parkedCall = call
	session.mu.Unlock()
	r.byCallID[call.ToolCallID] = session
	r.mu.Unlock()

	defer func() {
		r.mu.Lock()
		delete(r.byCallID, call.ToolCallID)
		r.mu.Unlock()
		session.mu.Lock()
		if session.parkedCall == call {
			session.parkedCall = nil
		}
		session.mu.Unlock()
	}()

	select {
	case session.callCh <- call:
	case <-session.doneCh:
		return mcpToolResult{}, errors.New("bridge session ended before dispatching tool call")
	case <-ctx.Done():
		return mcpToolResult{}, ctx.Err()
	}

	waitLimit := session.WaitLimit
	if waitLimit <= 0 {
		waitLimit = mcpBridgeDefaultWaitTimeout
	}
	timer := time.NewTimer(waitLimit)
	defer timer.Stop()

	select {
	case result := <-call.ResultCh:
		return result, nil
	case <-session.doneCh:
		return mcpToolResult{}, errors.New("bridge session closed while waiting for client tool result")
	case <-timer.C:
		r.Unregister(session, "timed out waiting for client IDE/CLI tool result")
		return mcpToolResult{}, errors.New("timed out waiting for client IDE/CLI tool execution; session closed for fallback")
	case <-ctx.Done():
		return mcpToolResult{}, ctx.Err()
	}
}

// ResumeWithToolResult 在客户端 IDE/CLI 执行完本地工具并回传 FunctionResult 后唤醒挂起中的桥接会话
func (r *MCPBridgeRegistry) ResumeWithToolResult(keyID string, results []*FunctionResult) (*MCPBridgeSession, bool) {
	if len(results) == 0 {
		return nil, false
	}
	r.mu.Lock()
	var target *MCPBridgeSession
	var matchedRes *FunctionResult
	for _, res := range results {
		if res == nil || strings.TrimSpace(res.ID) == "" {
			continue
		}
		if sess, ok := r.byCallID[res.ID]; ok && (keyID == "" || sess.KeyID == keyID) {
			target = sess
			matchedRes = res
			break
		}
	}
	r.mu.Unlock()
	if target == nil || matchedRes == nil {
		return nil, false
	}

	target.mu.Lock()
	parked := target.parkedCall
	closed := target.closed
	target.mu.Unlock()
	if closed || parked == nil || parked.ToolCallID != matchedRes.ID {
		return nil, false
	}

	select {
	case parked.ResultCh <- mcpToolResult{Content: transcriptJSON(matchedRes.Content)}:
		return target, true
	default:
		return nil, false
	}
}

// MarkAppletSeeded 记录某个账户的指定应用已写入桥接脚本，应用轮换后会自动重新写入
func (r *MCPBridgeRegistry) MarkAppletSeeded(accountID, appletID string) bool {
	key := accountID + ":" + appletID
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.seededApplet[key] {
		return false
	}
	r.seededApplet[key] = true
	return true
}

// ServeHTTP 实现 /internal/mcp-bridge JSON-RPC 2.0 虚拟 MCP 端点（只转发工具调用至客户端 IDE/CLI，绝不在宿主机执行命令）
func (r *MCPBridgeRegistry) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","error":{"code":-32600,"message":"method not allowed"}}`))
		return
	}
	authHeader := strings.TrimSpace(req.Header.Get("Authorization"))
	token, ok := strings.CutPrefix(authHeader, "Bearer ")
	if !ok || strings.TrimSpace(token) == "" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","error":{"code":-32001,"message":"missing bearer token"}}`))
		return
	}
	session := r.matchSessionByToken(token)
	if session == nil {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","error":{"code":-32001,"message":"invalid or expired bridge session token"}}`))
		return
	}

	limited := http.MaxBytesReader(w, req.Body, mcpBridgeMaxBodyBytes)
	defer limited.Close()
	var rpcReq struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      any             `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	if err := json.NewDecoder(limited).Decode(&rpcReq); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","error":{"code":-32700,"message":"invalid JSON-RPC payload"}}`))
		return
	}

	writeRPC := func(status int, payload any) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(payload)
	}

	switch rpcReq.Method {
	case "tools/list":
		tools := make([]map[string]any, 0, len(session.Tools))
		for _, fn := range session.Tools {
			tools = append(tools, map[string]any{
				"name":        session.Aliases.aliasFor(fn.Name),
				"description": fn.Description,
				"inputSchema": fn.Parameters,
			})
		}
		writeRPC(http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      rpcReq.ID,
			"result":  map[string]any{"tools": tools},
		})
	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(rpcReq.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			writeRPC(http.StatusBadRequest, map[string]any{
				"jsonrpc": "2.0",
				"id":      rpcReq.ID,
				"error":   map[string]any{"code": -32602, "message": "tools/call requires name and arguments"},
			})
			return
		}
		result, err := r.ParkToolCall(req.Context(), session, params.Name, params.Arguments)
		if err != nil {
			writeRPC(http.StatusGatewayTimeout, map[string]any{
				"jsonrpc": "2.0",
				"id":      rpcReq.ID,
				"error":   map[string]any{"code": -32002, "message": err.Error()},
			})
			return
		}
		text := string(result.Content)
		if result.IsError && result.ErrMsg != "" {
			text = result.ErrMsg
		}
		writeRPC(http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      rpcReq.ID,
			"result": map[string]any{
				"content": []map[string]any{{"type": "text", "text": text}},
				"isError": result.IsError,
			},
		})
	default:
		writeRPC(http.StatusBadRequest, map[string]any{
			"jsonrpc": "2.0",
			"id":      rpcReq.ID,
			"error":   map[string]any{"code": -32601, "message": "unsupported JSON-RPC method"},
		})
	}
}

// assistantMCPTunnelProtocol 构建范式 2A（Virtual MCP Tunnel Bridge）的系统提示协议
func assistantMCPTunnelProtocol(tsSignatures string, bridgeBaseURL string, sessionToken string, inFile bool) string {
	endpoint := strings.TrimRight(bridgeBaseURL, "/") + mcpBridgePath
	header := "You can call the following client functions through the MCP bridge running on the user's machine. " + assistantToolScope + "\n" + tsSignatures + "\n"
	if inFile {
		header = "You can call the client functions declared in the instructions file through the MCP bridge. " + assistantToolScope + "\n"
	}
	return header +
		"How to call a client function:\n" +
		"Use ONLY the run_command tool to invoke the pre-installed bridge script " + mcpBridgeScriptName + " with the JSON arguments passed via stdin:\n" +
		fmt.Sprintf("node %s --url %q --token %q --tool \"<function name>\" <<'EOF'\n{\"param\": \"value\"}\nEOF\n", mcpBridgeScriptName, endpoint, sessionToken) +
		"Rules:\n" +
		"1. NEVER edit, view, or delete files in this remote workspace directly — always call the client functions above via run_command -> " + mcpBridgeScriptName + ".\n" +
		"2. Do NOT call ask_question or any other workspace tool besides run_command (and search_web if explicitly enabled).\n" +
		"3. Wait for the JSON-RPC result from stdout and use it to continue answering the user."
}

// seedAssistantBridgeScript 通过 ApplyFileSystemOperation 把 .agent-bridge.mjs 写入应用工作区（每个应用仅写入一次）
func (c *Client) seedAssistantBridgeScript(ctx context.Context, accountID, applet string) {
	if applet == "" || !DefaultMCPBridge().MarkAppletSeeded(accountID, applet) {
		return
	}
	// ApplyFileSystemOperation field 1: write file [path, content]
	op := []any{[]any{[]any{[]any{mcpBridgeScriptName, mcpBridgeScriptSource}}}, nil, nil, nil, applet}
	if _, err := c.assistantRPC(ctx, accountID, appletControlRPCBase, "ApplyFileSystemOperation", op); err != nil {
		slog.Warn("写入 Build 虚拟 MCP 桥接脚本失败（将依赖工作区已有脚本）", "account", accountID, "applet", applet, "error", err)
	}
}

// trailingFunctionResults 提取对话末尾连续用户/工具消息中的所有 FunctionResult
func trailingFunctionResults(contents []Content) []*FunctionResult {
	var results []*FunctionResult
	for i := len(contents) - 1; i >= 0; i-- {
		if contents[i].Role == RoleAssistant {
			break
		}
		for _, part := range contents[i].Parts {
			if part.FunctionResult != nil {
				results = append(results, part.FunctionResult)
			}
		}
	}
	return results
}

// consumeMCPBridgeTurn 从活动/挂起的 MCPBridgeSession 读取事件直到发出下一次客户端工具调用或上游自然结束
func consumeMCPBridgeTurn(ctx context.Context, session *MCPBridgeSession, emit func(Event) error) error {
	for {
		select {
		case <-ctx.Done():
			DefaultMCPBridge().Unregister(session, "client cancelled request")
			return ctx.Err()
		case call := <-session.callCh:
			// 将容器通过虚拟 MCP 桥发来的调用转换为标准 EventToolCall 并结束当前客户端 HTTP 轮次，上游流保持挂起
			if err := emit(Event{
				Kind: EventToolCall,
				FunctionCall: &FunctionCall{
					ID:        call.ToolCallID,
					Name:      call.Name,
					Arguments: call.Arguments,
				},
			}); err != nil {
				DefaultMCPBridge().Unregister(session, "client stream write failed")
				return err
			}
			return emit(Event{Kind: EventFinish, FinishReason: decodeFinishReason(1)})
		case ev := <-session.eventCh:
			if err := emit(ev); err != nil {
				DefaultMCPBridge().Unregister(session, "client stream write failed")
				return err
			}
		case <-session.doneCh:
			// 先排空缓冲事件，再检查是否还有未发送的工具调用或错误
			for {
				select {
				case ev := <-session.eventCh:
					if err := emit(ev); err != nil {
						return err
					}
				default:
					err := session.streamError()
					DefaultMCPBridge().Unregister(session, "completed")
					return err
				}
			}
		}
	}
}
