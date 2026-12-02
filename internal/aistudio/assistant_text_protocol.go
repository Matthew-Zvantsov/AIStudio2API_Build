package aistudio

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

const (
	// assistantTextProtocolMaxSchemaBytes 是 TS 签名块的目标字节预算，确保自定义指令留在 24KB field 9 限制内
	assistantTextProtocolMaxSchemaBytes = 14000
	assistantTextProtocolMaxFuncDesc    = 140
	assistantTextProtocolMaxParamDesc   = 80
)

// assistantToolAliases 保存客户端工具名与避开 Build 内置工具冲突后的别名双向映射
type assistantToolAliases struct {
	toAlias    map[string]string
	toOriginal map[string]string
	declared   map[string]bool
	paramTypes map[string]map[string]string
}

func newAssistantToolAliases(functions []FunctionDeclaration) *assistantToolAliases {
	workspaceSet := make(map[string]bool, len(assistantWorkspaceTools))
	for _, name := range assistantWorkspaceTools {
		workspaceSet[name] = true
	}
	used := make(map[string]bool, len(functions))
	for _, fn := range functions {
		used[fn.Name] = true
	}

	m := &assistantToolAliases{
		toAlias:    make(map[string]string, len(functions)),
		toOriginal: make(map[string]string, len(functions)),
		declared:   make(map[string]bool, len(functions)),
		paramTypes: make(map[string]map[string]string, len(functions)),
	}
	for _, fn := range functions {
		m.declared[fn.Name] = true
		alias := fn.Name
		if workspaceSet[fn.Name] {
			alias = "client_" + fn.Name
			for used[alias] || workspaceSet[alias] {
				alias += "_tool"
			}
			used[alias] = true
		}
		m.toAlias[fn.Name] = alias
		m.toOriginal[alias] = fn.Name
		m.paramTypes[fn.Name] = extractParamTypes(fn.Parameters)
	}
	return m
}

func (a *assistantToolAliases) aliasFor(original string) string {
	if a == nil {
		return original
	}
	if alias, ok := a.toAlias[original]; ok {
		return alias
	}
	return original
}

func (a *assistantToolAliases) resolveName(called string) (string, bool) {
	called = strings.TrimSpace(called)
	if called == "" {
		return "", false
	}
	if a == nil {
		return called, true
	}
	if original, ok := a.toOriginal[called]; ok {
		return original, true
	}
	if a.declared[called] {
		return called, true
	}
	return "", false
}

func (a *assistantToolAliases) paramType(originalTool, paramName string) string {
	if a == nil {
		return ""
	}
	if params, ok := a.paramTypes[originalTool]; ok {
		return params[paramName]
	}
	return ""
}

// assistantTextNonce 生成会话稳定且外部代码不可预测的 6 位十六进制标签 nonce，用于提升前缀缓存命中率
func assistantTextNonce(apiKey string, contents []Content) string {
	h := sha256.New()
	h.Write([]byte("aistudio-xml-nonce\x00"))
	h.Write([]byte(apiKey))
	h.Write([]byte{0})
	seeded := false
	for _, content := range contents {
		if content.Role != RoleUser {
			continue
		}
		for _, part := range content.Parts {
			if part.Text != "" && !part.Thought {
				h.Write([]byte(part.Text))
				seeded = true
				break
			}
		}
		if seeded {
			break
		}
	}
	if !seeded {
		var buf [3]byte
		if _, err := rand.Read(buf[:]); err == nil {
			return hex.EncodeToString(buf[:])
		}
	}
	sum := h.Sum(nil)
	return hex.EncodeToString(sum[:3])
}

// compileToolsToTypeScript 把客户端 FunctionDeclaration 投影为紧凑的 TypeScript 函数签名
func compileToolsToTypeScript(functions []FunctionDeclaration, aliases *assistantToolAliases, maxBytes int) string {
	if len(functions) == 0 {
		return ""
	}
	if maxBytes <= 0 {
		maxBytes = assistantTextProtocolMaxSchemaBytes
	}
	// 先按完整描述生成；若超预算再降级为无参数注释的极简签名
	full := renderToolsTypeScript(functions, aliases, true)
	if len(full) <= maxBytes {
		return full
	}
	compact := renderToolsTypeScript(functions, aliases, false)
	if len(compact) <= maxBytes {
		return compact
	}
	return compact[:maxBytes]
}

func renderToolsTypeScript(functions []FunctionDeclaration, aliases *assistantToolAliases, includeParamComments bool) string {
	var b strings.Builder
	b.WriteString("```ts\n")
	for _, fn := range functions {
		name := aliases.aliasFor(fn.Name)
		if desc := compactOneLine(fn.Description, assistantTextProtocolMaxFuncDesc); desc != "" {
			b.WriteString("// ")
			b.WriteString(desc)
			b.WriteByte('\n')
		}
		sig := renderSchemaObjectType(fn.Parameters, includeParamComments)
		b.WriteString("declare function ")
		b.WriteString(name)
		b.WriteByte('(')
		if sig != "{}" {
			b.WriteString("args: ")
			b.WriteString(sig)
		}
		b.WriteString("): void;\n")
	}
	b.WriteString("```")
	return b.String()
}

func compactOneLine(s string, maxLen int) string {
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return ""
	}
	joined := strings.Join(fields, " ")
	if maxLen > 3 && len(joined) > maxLen {
		return joined[:maxLen-3] + "..."
	}
	return joined
}

func extractParamTypes(raw json.RawMessage) map[string]string {
	out := map[string]string{}
	if len(raw) == 0 {
		return out
	}
	var schema map[string]any
	if err := json.Unmarshal(raw, &schema); err != nil {
		return out
	}
	props, ok := schema["properties"].(map[string]any)
	if !ok {
		return out
	}
	for key, val := range props {
		propMap, ok := val.(map[string]any)
		if !ok {
			continue
		}
		out[key] = schemaPrimaryType(propMap)
	}
	return out
}

func schemaPrimaryType(schema map[string]any) string {
	if t, ok := schema["type"].(string); ok && t != "" {
		return strings.ToLower(t)
	}
	if list, ok := schema["type"].([]any); ok {
		for _, item := range list {
			if s, ok := item.(string); ok && !strings.EqualFold(s, "null") {
				return strings.ToLower(s)
			}
		}
	}
	if _, ok := schema["properties"]; ok {
		return "object"
	}
	if _, ok := schema["items"]; ok {
		return "array"
	}
	return ""
}

func renderSchemaObjectType(raw json.RawMessage, includeComments bool) string {
	if len(raw) == 0 {
		return "{}"
	}
	var schema map[string]any
	if err := json.Unmarshal(raw, &schema); err != nil {
		return "Record<string, unknown>"
	}
	props, ok := schema["properties"].(map[string]any)
	if !ok || len(props) == 0 {
		return "{}"
	}
	requiredSet := map[string]bool{}
	if reqList, ok := schema["required"].([]any); ok {
		for _, item := range reqList {
			if s, ok := item.(string); ok {
				requiredSet[s] = true
			}
		}
	}
	keys := make([]string, 0, len(props))
	for k := range props {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var parts []string
	for _, key := range keys {
		propMap, _ := props[key].(map[string]any)
		tsType := renderSchemaType(propMap, 0)
		opt := "?"
		if requiredSet[key] {
			opt = ""
		}
		field := fmt.Sprintf("%s%s: %s", formatTSPropKey(key), opt, tsType)
		if includeComments {
			if desc, _ := propMap["description"].(string); desc != "" {
				short := compactOneLine(desc, assistantTextProtocolMaxParamDesc)
				if short != "" {
					field += " /* " + strings.ReplaceAll(short, "*/", "* /") + " */"
				}
			}
		}
		parts = append(parts, field)
	}
	return "{ " + strings.Join(parts, "; ") + " }"
}

func formatTSPropKey(key string) string {
	if key == "" {
		return `""`
	}
	for i, r := range key {
		valid := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || r == '_' || r == '$' || (i > 0 && r >= '0' && r <= '9')
		if !valid {
			return strconv.Quote(key)
		}
	}
	return key
}

func renderSchemaType(schema map[string]any, depth int) string {
	if schema == nil || depth > 3 {
		return "unknown"
	}
	if enumVals, ok := schema["enum"].([]any); ok && len(enumVals) > 0 {
		lits := make([]string, 0, len(enumVals))
		for _, v := range enumVals {
			if raw, err := json.Marshal(v); err == nil {
				lits = append(lits, string(raw))
			}
		}
		if len(lits) > 0 {
			return strings.Join(lits, " | ")
		}
	}
	for _, unionKey := range []string{"anyOf", "oneOf"} {
		if branches, ok := schema[unionKey].([]any); ok && len(branches) > 0 {
			types := make([]string, 0, len(branches))
			for _, b := range branches {
				if bm, ok := b.(map[string]any); ok {
					types = append(types, renderSchemaType(bm, depth+1))
				}
			}
			if len(types) > 0 {
				return strings.Join(types, " | ")
			}
		}
	}
	switch schemaPrimaryType(schema) {
	case "string":
		return "string"
	case "integer", "number":
		return "number"
	case "boolean":
		return "boolean"
	case "null":
		return "null"
	case "array":
		if items, ok := schema["items"].(map[string]any); ok {
			inner := renderSchemaType(items, depth+1)
			if strings.Contains(inner, " | ") {
				return "(" + inner + ")[]"
			}
			return inner + "[]"
		}
		return "unknown[]"
	case "object":
		props, ok := schema["properties"].(map[string]any)
		if !ok || len(props) == 0 {
			return "Record<string, unknown>"
		}
		reqSet := map[string]bool{}
		if reqList, ok := schema["required"].([]any); ok {
			for _, item := range reqList {
				if s, ok := item.(string); ok {
					reqSet[s] = true
				}
			}
		}
		keys := make([]string, 0, len(props))
		for k := range props {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		fields := make([]string, 0, len(keys))
		for _, k := range keys {
			pm, _ := props[k].(map[string]any)
			opt := "?"
			if reqSet[k] {
				opt = ""
			}
			fields = append(fields, fmt.Sprintf("%s%s: %s", formatTSPropKey(k), opt, renderSchemaType(pm, depth+1)))
		}
		return "{ " + strings.Join(fields, "; ") + " }"
	default:
		return "unknown"
	}
}

// assistantTextToolProtocol 构建范式 1（XML + TS Protocol）的工具调用协议指令，完全不依赖 ask_question
func assistantTextToolProtocol(tsSignatures string, nonce string, inFile bool) string {
	openTag := "<call_" + nonce + ` name="<function name>">`
	closeTag := "</call_" + nonce + ">"
	header := "You can call the following client functions. " + assistantToolScope + "\n" + tsSignatures + "\n"
	if inFile {
		header = "You can call the client functions declared in the instructions file. " + assistantToolScope + "\n"
	}
	return header +
		"To call a client function, emit one or more XML call blocks directly in your reply using this exact tag format:\n" +
		openTag + "\n" +
		"  <arg name=\"<param>\">RAW_VALUE</arg>\n" +
		closeTag + "\n" +
		"Rules:\n" +
		"1. Put raw string values directly inside <arg name=\"...\">...</arg> without JSON escaping or surrounding quotes. For number, boolean, array, or object parameters, put valid JSON inside <arg>.\n" +
		"2. You may emit multiple " + openTag + "..." + closeTag + " blocks in one turn for parallel calls.\n" +
		"3. After the final " + closeTag + ", stop writing immediately and end your turn naturally. Do NOT call ask_question or any workspace tool.\n" +
		"4. Never write <tool_result> blocks yourself — the user's client executes the calls and returns <tool_result> blocks in the next user message. Answer normally when no function is needed."
}

// assistantTextProtocolRetryPrompt 是范式 1 下模型调用禁用工具或格式无效时的重试提示
func assistantTextProtocolRetryPrompt(nonce string, invalidWorkspaceTool bool) string {
	example := "<call_" + nonce + ` name="<function name>">` + "\n  <arg name=\"<param>\">RAW_VALUE</arg>\n</call_" + nonce + ">"
	if invalidWorkspaceTool {
		return "You called a forbidden remote workspace tool instead of a client function. Never call remote workspace tools or ask_question. Output only valid XML call block(s) and end your turn naturally:\n" + example
	}
	return "Your last tool call block could not be parsed. Output only valid XML call block(s) using the exact session tag and end your turn naturally:\n" + example
}

// formatTextProtocolCallForHistory 把历史中的 FunctionCall 编码为范式 1 XML 块
func formatTextProtocolCallForHistory(call *FunctionCall, nonce string, aliases *assistantToolAliases) string {
	name := aliases.aliasFor(call.Name)
	var args map[string]json.RawMessage
	var b strings.Builder
	fmt.Fprintf(&b, "<call_%s name=%q>\n", nonce, name)
	if json.Unmarshal(transcriptJSON(call.Arguments), &args) == nil && len(args) > 0 {
		keys := make([]string, 0, len(args))
		for k := range args {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			valRaw := args[k]
			var asStr string
			if json.Unmarshal(valRaw, &asStr) == nil {
				fmt.Fprintf(&b, "  <arg name=%q>%s</arg>\n", k, asStr)
			} else {
				fmt.Fprintf(&b, "  <arg name=%q>%s</arg>\n", k, strings.TrimSpace(string(valRaw)))
			}
		}
	}
	fmt.Fprintf(&b, "</call_%s>", nonce)
	return b.String()
}

// formatTextProtocolResultForHistory 把历史中的 FunctionResult 编码为 <tool_result> 块
func formatTextProtocolResultForHistory(res *FunctionResult, aliases *assistantToolAliases) string {
	name := aliases.aliasFor(res.Name)
	encoded := string(transcriptJSON(res.Content))
	return fmt.Sprintf("<tool_result name=%q>\n%s\n</tool_result>", name, encoded)
}

// textProtocolStreamState 是 AssistantStreamDecoder 在范式 1 模式下的流式 XML 解析状态
type textProtocolStreamState struct {
	nonce     string
	openMark  string // "<call_<nonce>"
	closeMark string // "</call_<nonce>>"
	aliases   *assistantToolAliases
	buf       string
	inCall    bool
	inFakeRes bool
}

func newTextProtocolStreamState(nonce string, aliases *assistantToolAliases) *textProtocolStreamState {
	return &textProtocolStreamState{
		nonce:     nonce,
		openMark:  "<call_" + nonce,
		closeMark: "</call_" + nonce + ">",
		aliases:   aliases,
	}
}

const fakeResultOpen = "<tool_result"
const fakeResultClose = "</tool_result>"

// feed 处理范式 1 下的增量正文：流式输出正常文本，扣留并解析 <call_<nonce>> 块，支持并行多调用与 Soft Drain
func (s *textProtocolStreamState) feed(d *AssistantStreamDecoder, delta string) []Event {
	s.buf += delta
	var events []Event
	emitText := func(text string) {
		if text != "" && !d.called {
			events = append(events, Event{Kind: EventText, Text: text})
		}
	}

	for {
		if s.inFakeRes {
			endIdx := strings.Index(s.buf, fakeResultClose)
			if endIdx < 0 {
				// 保留末尾可能截断的关闭标签前缀
				keep := min(len(s.buf), len(fakeResultClose)-1)
				s.buf = s.buf[len(s.buf)-keep:]
				return events
			}
			s.buf = s.buf[endIdx+len(fakeResultClose):]
			s.inFakeRes = false
			continue
		}

		if s.inCall {
			endIdx := strings.Index(s.buf, s.closeMark)
			if endIdx < 0 {
				return events
			}
			rawBlock := s.buf[:endIdx+len(s.closeMark)]
			s.buf = s.buf[endIdx+len(s.closeMark):]
			s.inCall = false
			if callEvent, ok := s.parseCallBlock(rawBlock); ok {
				d.called = true
				events = append(events, callEvent)
			} else {
				d.malformed = true
			}
			continue
		}

		// 查找最早出现的 <call_<nonce> 或伪造的 <tool_result
		callIdx := strings.Index(s.buf, s.openMark)
		resIdx := strings.Index(s.buf, fakeResultOpen)

		if callIdx < 0 && resIdx < 0 {
			// 没有完整起始标签：若已发出调用，继续静默 Soft Drain（不置 stopped，保留缓存与并行调用扫描）
			keep := max(trailingPrefixMatch(s.buf, s.openMark), trailingPrefixMatch(s.buf, fakeResultOpen))
			flush := s.buf[:len(s.buf)-keep]
			s.buf = s.buf[len(s.buf)-keep:]
			emitText(flush)
			return events
		}

		if resIdx >= 0 && (callIdx < 0 || resIdx < callIdx) {
			emitText(s.buf[:resIdx])
			s.buf = s.buf[resIdx:]
			s.inFakeRes = true
			continue
		}

		emitText(s.buf[:callIdx])
		s.buf = s.buf[callIdx:]
		s.inCall = true
	}
}

// flushEnd 在流结束时冲刷未闭合缓冲
func (s *textProtocolStreamState) flushEnd(d *AssistantStreamDecoder) []Event {
	if s.inFakeRes {
		s.buf = ""
		return nil
	}
	if s.inCall {
		raw := s.buf
		s.buf = ""
		s.inCall = false
		if callEvent, ok := s.parseCallBlock(raw + s.closeMark); ok {
			d.called = true
			return []Event{callEvent}
		}
		d.malformed = true
		return nil
	}
	if !d.called && s.buf != "" {
		rem := s.buf
		s.buf = ""
		if !(d.malformed || d.invalidTool) || strings.TrimSpace(rem) != "" {
			return []Event{{Kind: EventText, Text: rem}}
		}
	}
	s.buf = ""
	return nil
}

// trailingPrefixMatch 返回 text 末尾与 target 前缀匹配的最长字节数
func trailingPrefixMatch(text, target string) int {
	maxCheck := min(len(text), len(target)-1)
	for n := maxCheck; n > 0; n-- {
		if strings.HasSuffix(text, target[:n]) {
			return n
		}
	}
	return 0
}

// parseCallBlock 解析单个 <call_<nonce> name="...">...</call_<nonce>> 块为 EventToolCall
func (s *textProtocolStreamState) parseCallBlock(block string) (Event, bool) {
	if !strings.HasPrefix(block, s.openMark) {
		return Event{}, false
	}
	rest := block[len(s.openMark):]
	gt := strings.IndexByte(rest, '>')
	if gt < 0 {
		return Event{}, false
	}
	attrs := rest[:gt]
	inner := rest[gt+1:]
	if strings.HasSuffix(inner, s.closeMark) {
		inner = inner[:len(inner)-len(s.closeMark)]
	}
	rawName, ok := extractXMLAttr(attrs, "name")
	if !ok || rawName == "" {
		return Event{}, false
	}
	originalName, valid := s.aliases.resolveName(rawName)
	if !valid {
		return Event{}, false
	}

	argsMap, parsedArgs := s.parseArgs(originalName, inner)
	if !parsedArgs {
		return Event{}, false
	}
	encoded, err := json.Marshal(argsMap)
	if err != nil {
		return Event{}, false
	}
	return Event{
		Kind: EventToolCall,
		FunctionCall: &FunctionCall{
			ID:        uuid.NewString(),
			Name:      originalName,
			Arguments: encoded,
		},
	}, true
}

func (s *textProtocolStreamState) parseArgs(originalTool, inner string) (map[string]any, bool) {
	trimmed := strings.TrimSpace(inner)
	if trimmed == "" {
		return map[string]any{}, true
	}

	// 优先解析 <arg name="...">RAW</arg> 标签序列
	if strings.Contains(trimmed, "<arg") {
		out := map[string]any{}
		cursor := inner
		found := 0
		for {
			start := strings.Index(cursor, "<arg")
			if start < 0 {
				break
			}
			afterTag := cursor[start+len("<arg"):]
			gt := strings.IndexByte(afterTag, '>')
			if gt < 0 {
				return nil, false
			}
			attrStr := afterTag[:gt]
			paramName, ok := extractXMLAttr(attrStr, "name")
			if !ok || paramName == "" {
				return nil, false
			}
			bodyStart := afterTag[gt+1:]
			closeIdx := strings.Index(bodyStart, "</arg>")
			if closeIdx < 0 {
				return nil, false
			}
			rawVal := bodyStart[:closeIdx]
			out[paramName] = coerceXMLArgValue(rawVal, s.aliases.paramType(originalTool, paramName))
			found++
			cursor = bodyStart[closeIdx+len("</arg>"):]
		}
		if found > 0 {
			return out, true
		}
	}

	// 兼容模型直接在 <call_...> 内写出 JSON 对象的情况
	var fallback map[string]any
	if err := json.Unmarshal([]byte(trimmed), &fallback); err == nil {
		return fallback, true
	}
	if err := json.Unmarshal([]byte(repairJSONStrings(trimmed)), &fallback); err == nil {
		return fallback, true
	}
	return nil, false
}

func coerceXMLArgValue(raw string, schemaType string) any {
	trimmed := strings.TrimSpace(raw)
	switch schemaType {
	case "integer":
		if n, err := strconv.ParseInt(trimmed, 10, 64); err == nil {
			return n
		}
		if f, err := strconv.ParseFloat(trimmed, 64); err == nil {
			return f
		}
		return raw
	case "number":
		if f, err := strconv.ParseFloat(trimmed, 64); err == nil {
			return f
		}
		return raw
	case "boolean":
		if strings.EqualFold(trimmed, "true") {
			return true
		}
		if strings.EqualFold(trimmed, "false") {
			return false
		}
		return raw
	case "null":
		if strings.EqualFold(trimmed, "null") || trimmed == "" {
			return nil
		}
		return raw
	case "array", "object":
		var parsed any
		if err := json.Unmarshal([]byte(trimmed), &parsed); err == nil {
			return parsed
		}
		if err := json.Unmarshal([]byte(repairJSONStrings(trimmed)), &parsed); err == nil {
			return parsed
		}
		return raw
	case "string":
		return raw
	default:
		// 未声明类型时：仅对明确的 JSON 对象/数组/布尔做结构化解析，保留普通文本原样
		if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
			var parsed any
			if err := json.Unmarshal([]byte(trimmed), &parsed); err == nil {
				return parsed
			}
		}
		return raw
	}
}

func extractXMLAttr(attrs string, name string) (string, bool) {
	// 支持 name="value" 与 name='value'
	for _, quote := range []byte{'"', '\''} {
		prefix := name + "=" + string(quote)
		idx := strings.Index(attrs, prefix)
		if idx < 0 {
			continue
		}
		rest := attrs[idx+len(prefix):]
		end := strings.IndexByte(rest, quote)
		if end < 0 {
			continue
		}
		return rest[:end], true
	}
	return "", false
}

// resolveAssistantToolMode 根据上下文中的 BuildAPIKey 与请求配置档解析本次 Build 请求生效的工具模式
func resolveAssistantToolMode(ctx context.Context, request GenerateRequest) (AgentToolMode, string) {
	if len(request.Tools.Functions) == 0 || request.Tools.ToolConfig.Mode == "none" {
		return AgentToolModeAskQuestion, ""
	}
	buildKey := BuildKeyFromContext(ctx)
	if buildKey == nil || !buildKey.AllowCodingAgent {
		return AgentToolModeAskQuestion, ""
	}
	mode := NormalizeAgentToolMode(buildKey.AgentToolMode)
	if mode == AgentToolModeMCPTunnel && strings.TrimSpace(buildKey.MCPBridgeURL) == "" {
		// 若配置缺少隧道 URL，安全回退到 XML+TS 协议，不中断用户
		return AgentToolModeTextProtocol, ""
	}
	return mode, buildKey.MCPBridgeURL
}

// assistantForbiddenWorkspaceTools 返回对应工具模式下需要禁止的远程工作区内置工具列表
func assistantForbiddenWorkspaceTools(mode AgentToolMode, hasClientTools bool, allowSearch bool) []string {
	forbidden := slices.Clone(assistantWorkspaceTools)
	if allowSearch {
		forbidden = slices.DeleteFunc(forbidden, func(name string) bool { return name == "search_web" })
	}
	if !hasClientTools {
		return forbidden
	}
	switch mode {
	case AgentToolModeAskQuestion:
		// 仅旧模式保留 ask_question
		forbidden = slices.DeleteFunc(forbidden, func(name string) bool { return name == assistantQuestionTool })
	case AgentToolModeTextProtocol:
		// 范式 1 禁止全部工作区工具（含 ask_question）
	case AgentToolModeMCPTunnel:
		// 范式 2A 仅开放 run_command 供容器调用 .agent-bridge.mjs 转发到虚拟 MCP 桥
		forbidden = slices.DeleteFunc(forbidden, func(name string) bool { return name == "run_command" })
	}
	return forbidden
}
