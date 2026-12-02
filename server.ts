import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createDefaultBuildConfig,
  evaluateBuildGuard,
  filterVisibleModelsForClient,
  generateBuildKeySecret,
  isDiscoveryPlaceholderKey,
  maskApiKey,
  normalizeAgentToolMode,
  parseModelAndRoute,
  pickNaturalAppletTitle,
  resolveApiKeyAuth,
  shouldRotateAppletForAccount,
  validateAgentToolMode,
  validateBuildConfigPatch,
  validateMcpBridgeUrl,
  type AgentToolMode,
  type BuildAccountState,
  type BuildApiKey,
  type BuildEventKind,
  type BuildEventSeverity,
  type BuildGuardConfig,
  type BuildKeyScope,
  type BuildProfile,
  type BuildSecurityEvent,
  type BuildStateSnapshot,
} from './build-guard.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.join(__dirname, 'web')
const DIST_DIR = path.join(__dirname, 'internal', 'webui', 'dist')
const PORT = Number(process.env.PORT ?? '3000')
const HOST = process.env.HOST ?? '0.0.0.0'
const IS_DEV = process.env.DEV_MODE === '1' || !fs.existsSync(path.join(DIST_DIR, 'index.html'))

interface Account {
  id: string
  label: string
  note?: string
  enabled: boolean
  state: 'ready' | 'busy' | 'cooldown' | 'auth_required' | 'restricted' | 'unavailable' | 'disabled'
  proxy: string
  egress: string
  locale: string
  timezone: string
  models: string[]
  benefit_tier: string
  message: string
  active_requests: number
}

interface Model {
  id: string
  name: string
  description?: string
  methods: string[]
  input_token_limit?: number
  output_token_limit?: number
  temperature?: number
  max_temperature?: number
  top_p?: number
  top_k?: number
  thinking_levels?: string[]
  default_thinking_level?: string
  thinking_budget?: { default?: number; max?: number; min?: number; can_disable?: boolean }
  capabilities?: Record<string, boolean>
  channels?: ('playground' | 'build' | 'assistant')[]
}

interface AdminLog {
  time: string
  level: 'INFO' | 'WARN' | 'ERROR'
  source: string
  message: string
  event: string
  request?: {
    id: string
    state: string
    method?: string
    path?: string
    status?: number
    duration_ms?: number
    error?: string
    client_ip?: string
    user_agent?: string
    auth_source?: string
    auth_key_hint?: string
    auth_reason?: string
  }
}

interface SavedPrompt {
  id: string
  title: string
  model: string
  description: string
  created_at: string
  updated_at: string
  turns?: number
  tokens?: number
  data: unknown
}

interface SystemInstructionPreset {
  id: string
  title: string
  text: string
}

const nowISO = () => new Date().toISOString()

let serviceState: 'STOPPED' | 'LAUNCHING' | 'RUNNING' = 'RUNNING'
let adminAuthenticated = true

const models: Model[] = [
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    description: 'High-capability reasoning and coding model.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_budget: { default: -1, min: 128, max: 32768, can_disable: false },
    capabilities: {
      chat_model: true,
      code_assistant: true,
      thinking: true,
      google_search: true,
      code_execution: true,
      url_context: true,
    },
    channels: ['playground'],
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    description: 'Fast multimodal model with adaptive thinking.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_budget: { default: -1, min: 0, max: 24576, can_disable: true },
    capabilities: {
      chat_model: true,
      code_assistant: true,
      thinking: true,
      google_search: true,
      code_execution: true,
      url_context: true,
    },
    channels: ['playground'],
  },
  {
    id: 'gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite',
    description: 'Lightweight low-latency Gemini model.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_budget: { default: 0, min: 0, max: 24576, can_disable: true },
    capabilities: {
      chat_model: true,
      code_assistant: true,
      thinking: true,
      google_search: true,
    },
    channels: ['playground'],
  },
  {
    id: 'imagen-3.0-generate-002',
    name: 'Imagen 3',
    description: 'Image generation model.',
    methods: ['predict'],
    capabilities: { image_generation: true, image_route: true },
    channels: ['playground'],
  },
]

function getAdminCatalogModels(): Model[] {
  const result: Model[] = [...models]
  for (const model of models) {
    if (model.capabilities?.code_assistant !== true) continue
    result.push(
      {
        ...model,
        id: `${model.id}-build`,
        name: `${model.name} (Build Safe Chat)`,
        description: `${model.description ?? ''} Routed through Build Safe Mode Safe Chat profile.`.trim(),
        channels: ['assistant'],
      },
      {
        ...model,
        id: `${model.id}-build-agent`,
        name: `${model.name} (Build Coding Agent)`,
        description: `${model.description ?? ''} Routed through Build Safe Mode Coding Agent profile.`.trim(),
        channels: ['assistant'],
      },
    )
  }
  return result
}

let accounts: Account[] = [
  {
    id: 'preview-account-1',
    label: 'primary@aistudio.local',
    note: 'Primary Playground account (opt-in Build disabled by default)',
    enabled: true,
    state: 'ready',
    proxy: '',
    egress: 'direct',
    locale: 'en-US',
    timezone: 'UTC',
    models: models.map((m) => m.id),
    benefit_tier: 'free',
    message: '',
    active_requests: 0,
  },
  {
    id: 'preview-account-2',
    label: 'sandbox-build@aistudio.local',
    note: 'Dedicated disposable candidate for Build Safe Mode',
    enabled: true,
    state: 'ready',
    proxy: '',
    egress: 'direct',
    locale: 'en-US',
    timezone: 'UTC',
    models: models.map((m) => m.id),
    benefit_tier: 'free',
    message: '',
    active_requests: 0,
  },
]

let buildConfig: BuildGuardConfig = createDefaultBuildConfig()
const buildAccountMap = new Map<string, BuildAccountState>([
  [
    'preview-account-1',
    {
      account_id: 'preview-account-1',
      label: 'primary@aistudio.local',
      account_enabled: true,
      account_state: 'ready',
      build_enabled: false,
      build_only: false,
      quarantined: false,
      quarantine_reason: '',
      requests_last_hour: 0,
      requests_today: 0,
      steps_last_5m: 0,
      consecutive_failures: 0,
      applet_id: 'applet_notes_01',
      applet_title: 'Workspace Notes',
      applet_created_at: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
      trajectories_count: 3,
      request_timestamps_ms: [],
      agent_step_timestamps_ms: [],
    },
  ],
  [
    'preview-account-2',
    {
      account_id: 'preview-account-2',
      label: 'sandbox-build@aistudio.local',
      account_enabled: true,
      account_state: 'ready',
      build_enabled: false,
      build_only: false,
      quarantined: false,
      quarantine_reason: '',
      requests_last_hour: 0,
      requests_today: 0,
      steps_last_5m: 0,
      consecutive_failures: 0,
      applet_id: 'applet_proto_02',
      applet_title: 'API Prototype',
      applet_created_at: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(),
      trajectories_count: 5,
      request_timestamps_ms: [],
      agent_step_timestamps_ms: [],
    },
  ],
])
let buildKeys: BuildApiKey[] = []
let buildEvents: BuildSecurityEvent[] = [
  {
    id: 'bev_init_1',
    time: nowISO(),
    severity: 'info',
    kind: 'config',
    message:
      'Build Safe Mode initialized with Maximum Protection preset (opt-in required per account, strict isolation enabled).',
  },
]

function ensureBuildAccount(acc: Account): BuildAccountState {
  let state = buildAccountMap.get(acc.id)
  if (!state) {
    state = {
      account_id: acc.id,
      label: acc.label,
      account_enabled: acc.enabled,
      account_state: acc.state,
      build_enabled: false,
      build_only: false,
      quarantined: false,
      quarantine_reason: '',
      requests_last_hour: 0,
      requests_today: 0,
      steps_last_5m: 0,
      consecutive_failures: 0,
      applet_id: '',
      applet_title: pickNaturalAppletTitle(),
      trajectories_count: 0,
      request_timestamps_ms: [],
      agent_step_timestamps_ms: [],
    }
    buildAccountMap.set(acc.id, state)
  } else {
    state.label = acc.label
    state.account_enabled = acc.enabled
    state.account_state = acc.state
  }
  return state
}

function appendBuildEvent(
  severity: BuildEventSeverity,
  kind: BuildEventKind,
  message: string,
  extra?: { account_id?: string; account_label?: string; key_name?: string; profile?: BuildProfile },
) {
  const event: BuildSecurityEvent = {
    id: `bev_${crypto.randomBytes(6).toString('hex')}`,
    time: nowISO(),
    severity,
    kind,
    ...(extra?.account_id ? { account_id: extra.account_id } : {}),
    ...(extra?.account_label ? { account_label: extra.account_label } : {}),
    ...(extra?.key_name ? { key_name: extra.key_name } : {}),
    ...(extra?.profile ? { profile: extra.profile } : {}),
    message,
  }
  buildEvents = [event, ...buildEvents].slice(0, 200)
}

function getBuildSnapshot(): BuildStateSnapshot {
  const accountStates = accounts.map((acc) => {
    const st = ensureBuildAccount(acc)
    const { request_timestamps_ms: _r, agent_step_timestamps_ms: _s, ...wire } = st
    return wire
  })
  const optIn = accountStates.filter((a) => a.build_enabled)
  const ready = optIn.filter(
    (a) => !a.quarantined && a.account_enabled && a.account_state === 'ready',
  )
  const quarantined = optIn.filter((a) => a.quarantined)
  const buildOnly = optIn.filter((a) => a.build_only)
  const requestsToday = accountStates.reduce((sum, a) => sum + a.requests_today, 0)

  return {
    config: { ...buildConfig },
    accounts: accountStates,
    keys: buildKeys.map((k) => ({
      ...k,
      agent_tool_mode: normalizeAgentToolMode(k.agent_tool_mode),
      allowed_accounts: [...k.allowed_accounts],
    })),
    events: [...buildEvents],
    summary: {
      opt_in_accounts: optIn.length,
      ready_accounts: ready.length,
      quarantined_accounts: quarantined.length,
      build_only_accounts: buildOnly.length,
      active_keys: buildKeys.filter((k) => k.enabled).length,
      hybrid_keys: buildKeys.filter((k) => k.scope === 'hybrid').length,
      build_only_keys: buildKeys.filter((k) => k.scope === 'build_only').length,
      requests_today: requestsToday,
      daily_capacity: ready.length * buildConfig.daily_limit_per_account,
    },
  }
}

function broadcastBuildState() {
  broadcastEvent({ type: 'build', data: getBuildSnapshot() })
}

function checkSameOrigin(req: IncomingMessage): boolean {
  const secFetch = req.headers['sec-fetch-site']
  if (secFetch === 'cross-site') return false
  const originHeader = req.headers.origin
  if (!originHeader || typeof originHeader !== 'string') return true
  try {
    const parsed = new URL(originHeader)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = req.headers.host ?? ''
    return parsed.host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

interface RequestKeyCandidate {
  value: string
  source: string
}

function extractRequestApiKeyCandidatesWithSource(req: IncomingMessage, url: URL): RequestKeyCandidate[] {
  const authHeader = String(req.headers.authorization ?? '').trim()
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : ''
  const rawAuth = !bearer && authHeader && !authHeader.includes(' ') ? authHeader : ''
  return [
    { value: String(req.headers['x-goog-api-key'] ?? '').trim(), source: 'x-goog-api-key' },
    { value: String(req.headers['x-api-key'] ?? '').trim(), source: 'x-api-key' },
    { value: String(req.headers['api-key'] ?? '').trim(), source: 'api-key' },
    { value: bearer, source: 'authorization_bearer' },
    { value: rawAuth, source: 'authorization_raw' },
    { value: (url.searchParams.get('key') ?? '').trim(), source: 'query_key' },
  ].filter((item) => item.value.length > 0)
}

function requestClientIP(req: IncomingMessage): string {
  const xff = String(req.headers['x-forwarded-for'] ?? '').trim()
  if (xff) return xff.split(',')[0]!.trim()
  const realIp = String(req.headers['x-real-ip'] ?? '').trim()
  if (realIp) return realIp
  return req.socket.remoteAddress ?? ''
}

let logs: AdminLog[] = [
  {
    time: nowISO(),
    level: 'INFO',
    source: 'server',
    message: 'AIStudio2API Web Console preview server started on port ' + PORT,
    event: 'server.started',
  },
  {
    time: nowISO(),
    level: 'WARN',
    source: 'runtime',
    message:
      'Running in Node.js preview stub mode (Go binary / Camoufox browser backend is not installed in this container).',
    event: 'runtime.preview_mode',
  },
]

let serviceConfig: Record<string, unknown> = {
  auto_start: true,
  hide_dock_icon: false,
  request_body_log: false,
  log_file: false,
  log_max_total_mb: 100,
  admin_auth_enabled: false,
  admin_username: 'admin',
  admin_password_set: false,
  build_native_nonstream: false,
  nonstream_keepalive: false,
  fake_stream: false,
  youtube_links: false,
  search_model_aliases: false,
  discover_hidden_models: false,
  google_search: false,
  continuation_rewrite: false,
  continuation_prompt: '',
  reply_tool: false,
  user_message_rewrite: 'off',
  thinking_guard: false,
  strip_thought_signatures: false,
  first_event_hedge: 'off',
  first_event_hedge_models: '',
  first_event_timeout: 'off',
  auth_states: './auth_states',
  listen_addr: `0.0.0.0:${PORT}`,
  preview_listen_addr: '',
  proxy_api_key: '',
  public_models_list: true,
  active_listen_addr: `0.0.0.0:${PORT}`,
  reserved_listen_addr: '',
  active_preview_listen_addr: '',
  management_restart_required: false,
  service_restart_required: false,
  active_requests: 0,
  proxy: '',
  active_proxy: '',
  proxy_pool: [],
  init_timeout: '60s',
  request_timeout: '300s',
  warm_worker_limit: 1,
  max_active_workers: 4,
  warm_startup_concurrency: 1,
  per_account_concurrency: 2,
  max_account_switches: 2,
  account_switch_interval: 'off',
  max_quota_switches: 'off',
  routing_strategy: 'round-robin',
  account_order: '',
  upstream_channels: ['playground'],
  model_mapping: '',
  model_channels: '',
  model_accounts: '',
  api_key_accounts: '',
  waa_backend: 'camoufox',
  media_output: 'inline',
  media_base_url: '',
  build_chat_models: false,
  hide_models: '',
  generate_content_accounts: '',
  sillytavern_api_keys: '',
  environment: [],
  invalid: [],
}

const savedPrompts = new Map<string, SavedPrompt>()
const promptMedia = new Map<string, { mimeType: string; data: Buffer }>()
const systemInstructions = new Map<string, SystemInstructionPreset>()
const sseClients = new Set<ServerResponse>()

function getStatus() {
  const counters = {
    total: accounts.length,
    ready: accounts.filter((a) => a.state === 'ready').length,
    busy: accounts.filter((a) => a.state === 'busy').length,
    cooldown: accounts.filter((a) => a.state === 'cooldown').length,
    auth_required: accounts.filter((a) => a.state === 'auth_required').length,
  }
  return {
    state: serviceState,
    running: serviceState === 'RUNNING',
    ready: serviceState === 'RUNNING',
    version: 'preview-node',
    active_requests: 0,
    accounts: counters,
    camoufox: { ready: true, preparing: false },
    chrome_import: false,
    time: nowISO(),
  }
}

function broadcastEvent(event: { type: string; data: unknown }) {
  const payload = `data: ${JSON.stringify(event)}\n\n`
  for (const res of sseClients) {
    try {
      res.write(payload)
    } catch {
      sseClients.delete(res)
    }
  }
}

function appendLog(level: AdminLog['level'], source: string, message: string, event: string) {
  const entry: AdminLog = { time: nowISO(), level, source, message, event }
  logs.push(entry)
  if (logs.length > 500) logs = logs.slice(-500)
  broadcastEvent({ type: 'log', data: entry })
}

function sendJSON(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendNoContent(res: ServerResponse) {
  res.writeHead(204)
  res.end()
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks)
}

async function readJSON<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const buf = await readBody(req)
  if (buf.length === 0) return {} as T
  return JSON.parse(buf.toString('utf8')) as T
}

function emptyUsageStats() {
  return {
    requests: 0,
    succeeded: 0,
    failed: 0,
    canceled: 0,
    rate_limited: 0,
    input_tokens: 0,
    cached_tokens: 0,
    reasoning_tokens: 0,
    reply_tokens: 0,
    total_tokens: 0,
    duration: { avg_ms: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0 },
    first_event: { avg_ms: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0 },
    queue_avg_ms: 0,
  }
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const pathname = url.pathname
  const method = req.method ?? 'GET'

  if (pathname === '/health') {
    sendJSON(res, 200, { status: 'ok' })
    return true
  }

  // Admin auth
  if (pathname === '/api/auth/session' && method === 'GET') {
    const enabled = Boolean(serviceConfig.admin_auth_enabled)
    sendJSON(res, 200, {
      enabled,
      authenticated: !enabled || adminAuthenticated,
      username: enabled ? String(serviceConfig.admin_username ?? 'admin') : '',
    })
    return true
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJSON<{ username?: string }>(req)
    adminAuthenticated = true
    sendJSON(res, 200, {
      enabled: Boolean(serviceConfig.admin_auth_enabled),
      authenticated: true,
      username: body.username || String(serviceConfig.admin_username ?? 'admin'),
    })
    return true
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    adminAuthenticated = false
    sendNoContent(res)
    return true
  }

  // SSE stream
  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    sseClients.add(res)
    const send = (type: string, data: unknown) => {
      res.write(`data: ${JSON.stringify({ type, data })}\n\n`)
    }
    send('status', getStatus())
    send('accounts', { accounts })
    send('models', { models: getAdminCatalogModels() })
    send('cooldowns', [])
    send('account_tasks', { tasks: [] })
    send('build', getBuildSnapshot())
    for (const entry of logs) send('log', entry)

    const timer = setInterval(() => {
      try {
        res.write(': keepalive\n\n')
      } catch {
        clearInterval(timer)
        sseClients.delete(res)
      }
    }, 20000)

    req.on('close', () => {
      clearInterval(timer)
      sseClients.delete(res)
    })
    return true
  }

  // Core status & control
  if (pathname === '/api/status' && method === 'GET') {
    sendJSON(res, 200, getStatus())
    return true
  }
  if (pathname === '/api/control/start' && method === 'POST') {
    serviceState = 'RUNNING'
    const status = getStatus()
    broadcastEvent({ type: 'status', data: status })
    appendLog('INFO', 'service', 'Service started (preview mode).', 'service.started')
    sendJSON(res, 200, status)
    return true
  }
  if (pathname === '/api/control/stop' && method === 'POST') {
    serviceState = 'STOPPED'
    const status = getStatus()
    broadcastEvent({ type: 'status', data: status })
    appendLog('INFO', 'service', 'Service stopped (preview mode).', 'service.stopped')
    sendJSON(res, 200, status)
    return true
  }
  if (pathname === '/api/control/restart' && method === 'POST') {
    serviceState = 'RUNNING'
    const status = getStatus()
    broadcastEvent({ type: 'status', data: status })
    sendJSON(res, 200, status)
    return true
  }
  if (pathname === '/api/camoufox/download' && method === 'POST') {
    sendJSON(res, 200, getStatus())
    return true
  }
  if (pathname === '/api/logs' && method === 'DELETE') {
    logs = []
    sendNoContent(res)
    return true
  }

  // Update status
  if (pathname === '/api/update') {
    sendJSON(res, 200, {
      current: 'preview-node',
      available: false,
      mode: 'development',
      checked_at: nowISO(),
      updating: false,
      log_dir: '/tmp/aistudio2api',
    })
    return true
  }

  // Accounts
  if (pathname === '/api/accounts' && method === 'GET') {
    sendJSON(res, 200, { accounts })
    return true
  }
  if (pathname === '/api/accounts/exits' && method === 'GET') {
    sendJSON(res, 200, {
      exits: [{ proxy: '', ip: '127.0.0.1', country: 'LOCAL', timezone: 'UTC', locale: 'en-US' }],
    })
    return true
  }
  if (pathname === '/api/accounts/import/chrome' && method === 'GET') {
    sendJSON(res, 200, { profiles: [] })
    return true
  }
  if (pathname === '/api/accounts/import/browsers' && method === 'GET') {
    sendJSON(res, 200, { browsers: [] })
    return true
  }
  if (pathname === '/api/accounts/import/cookies/discover' && method === 'POST') {
    sendJSON(res, 200, { accounts: [] })
    return true
  }
  if (
    pathname === '/api/accounts' &&
    method === 'POST'
  ) {
    const task = {
      id: crypto.randomUUID(),
      kind: 'login',
      state: 'failed',
      items: [
        {
          label: '',
          state: 'failed',
          error: 'Browser login requires the Go + Camoufox desktop/server runtime.',
        },
      ],
      started_at: nowISO(),
    }
    sendJSON(res, 200, { task })
    return true
  }
  if (pathname.startsWith('/api/accounts/tasks/') && method === 'DELETE') {
    sendNoContent(res)
    return true
  }
  const accountMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/)
  if (accountMatch) {
    const id = decodeURIComponent(accountMatch[1]!)
    if (method === 'PUT') {
      const draft = await readJSON<Partial<Account>>(req)
      const acc = accounts.find((a) => a.id === id)
      if (!acc) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Account not found' } })
        return true
      }
      if (typeof draft.label === 'string') acc.label = draft.label
      if (typeof draft.note === 'string') acc.note = draft.note
      if (typeof draft.enabled === 'boolean') {
        acc.enabled = draft.enabled
        acc.state = draft.enabled ? 'ready' : 'disabled'
      }
      if (typeof draft.proxy === 'string') acc.proxy = draft.proxy
      if (typeof draft.locale === 'string') acc.locale = draft.locale
      if (typeof draft.timezone === 'string') acc.timezone = draft.timezone
      broadcastEvent({ type: 'accounts', data: { accounts } })
      broadcastEvent({ type: 'status', data: getStatus() })
      sendNoContent(res)
      return true
    }
    if (method === 'DELETE') {
      accounts = accounts.filter((a) => a.id !== id)
      broadcastEvent({ type: 'accounts', data: { accounts } })
      broadcastEvent({ type: 'status', data: getStatus() })
      sendNoContent(res)
      return true
    }
  }
  const accountStateMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/state$/)
  if (accountStateMatch && method === 'PUT') {
    const id = decodeURIComponent(accountStateMatch[1]!)
    const body = await readJSON<{ state?: 'ready' | 'disabled' }>(req)
    const acc = accounts.find((a) => a.id === id)
    if (acc && body.state) {
      acc.state = body.state
      acc.enabled = body.state === 'ready'
      broadcastEvent({ type: 'accounts', data: { accounts } })
      broadcastEvent({ type: 'status', data: getStatus() })
    }
    sendNoContent(res)
    return true
  }
  const accountRefreshMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/refresh$/)
  if (accountRefreshMatch && method === 'POST') {
    const id = decodeURIComponent(accountRefreshMatch[1]!)
    const acc = accounts.find((a) => a.id === id)
    if (!acc) {
      sendJSON(res, 404, { error: { code: 'not_found', message: 'Account not found' } })
      return true
    }
    sendJSON(res, 200, {
      account: acc,
      previous_tier: acc.benefit_tier,
      tier: acc.benefit_tier,
      previous_models: acc.models.length,
      models: acc.models.length,
    })
    return true
  }
  const cooldownDelMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/cooldowns\/([^/]+)$/)
  if (cooldownDelMatch && method === 'DELETE') {
    sendNoContent(res)
    return true
  }

  // Models, cooldowns, requests, latency
  if (pathname === '/api/models' && method === 'GET') {
    sendJSON(res, 200, { models: getAdminCatalogModels() })
    return true
  }
  if (pathname === '/api/cooldowns' && method === 'GET') {
    sendJSON(res, 200, { cooldowns: [] })
    return true
  }
  if (pathname === '/api/requests' && method === 'GET') {
    sendJSON(res, 200, { requests: [] })
    return true
  }
  if (pathname === '/api/first-event-latency' && method === 'GET') {
    sendJSON(res, 200, { latencies: [] })
    return true
  }

  // Config
  if (pathname === '/api/config' && method === 'GET') {
    sendJSON(res, 200, serviceConfig)
    return true
  }
  if (pathname === '/api/config' && method === 'PUT') {
    const incoming = await readJSON<Record<string, unknown>>(req)
    serviceConfig = {
      ...serviceConfig,
      ...incoming,
      invalid: [],
      environment: [],
    }
    sendJSON(res, 200, serviceConfig)
    return true
  }

  // Usage
  if (pathname === '/api/usage' && method === 'GET') {
    const to = new Date()
    const from = new Date(to.getTime() - 24 * 60 * 60 * 1000)
    sendJSON(res, 200, {
      from: from.toISOString(),
      to: to.toISOString(),
      bucket_seconds: 3600,
      generated_at: to.toISOString(),
      totals: emptyUsageStats(),
      previous: emptyUsageStats(),
      cost: 0,
      previous_cost: 0,
      api_key_cost: {},
      unpriced_models: [],
      recent: { minutes: 5, requests: 0, tokens: 0 },
      buckets: [],
      stack_by: 'model',
      series: [],
      groups: {
        model: [],
        account: [],
        channel: [],
        protocol: [],
        state: [],
        api_key: [],
        status: [],
      },
      options: {
        model: models.map((m) => m.id),
        account: accounts.map((a) => a.label),
        channel: ['playground'],
        protocol: [],
        state: [],
        api_key: [],
      },
    })
    return true
  }
  if (pathname === '/api/usage/pairs' && method === 'GET') {
    sendJSON(res, 200, { pairs: [] })
    return true
  }
  if (pathname === '/api/usage/records' && method === 'GET') {
    sendJSON(res, 200, { items: [] })
    return true
  }
  if (pathname === '/api/usage/records.csv' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' })
    res.end('id,time,protocol,path,model,account,channel,status,state,total_tokens\n')
    return true
  }

  // Pairing & Paths
  if (pathname === '/api/pairing') {
    sendJSON(res, 200, {
      token: 'preview-pairing-token',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    })
    return true
  }
  if (pathname === '/api/paths' && method === 'GET') {
    sendJSON(res, 200, { path: '/', parent: '', entries: [] })
    return true
  }
  if (pathname === '/api/paths/pick' && method === 'POST') {
    sendJSON(res, 200, { path: '' })
    return true
  }

  // Prompts & System Instructions
  if (pathname === '/api/prompts/system-instructions' && method === 'GET') {
    sendJSON(res, 200, { presets: [...systemInstructions.values()] })
    return true
  }
  const sysInstrMatch = pathname.match(/^\/api\/prompts\/system-instructions\/([^/]+)$/)
  if (sysInstrMatch) {
    const id = decodeURIComponent(sysInstrMatch[1]!)
    if (method === 'PUT') {
      const preset = await readJSON<SystemInstructionPreset>(req)
      systemInstructions.set(id, { id, title: preset.title ?? '', text: preset.text ?? '' })
      sendNoContent(res)
      return true
    }
    if (method === 'DELETE') {
      systemInstructions.delete(id)
      sendNoContent(res)
      return true
    }
  }
  if (pathname === '/api/prompts/media' && method === 'POST') {
    const data = await readBody(req)
    const id = crypto.randomUUID()
    promptMedia.set(id, {
      mimeType: String(req.headers['content-type'] ?? 'application/octet-stream'),
      data,
    })
    sendJSON(res, 200, { id })
    return true
  }
  const mediaMatch = pathname.match(/^\/api\/prompts\/media\/([^/]+)$/)
  if (mediaMatch && method === 'GET') {
    const item = promptMedia.get(decodeURIComponent(mediaMatch[1]!))
    if (!item) {
      res.writeHead(404)
      res.end()
      return true
    }
    res.writeHead(200, { 'Content-Type': item.mimeType })
    res.end(item.data)
    return true
  }
  if (pathname === '/api/prompts/title' && method === 'POST') {
    const body = await readJSON<{ prompt?: string }>(req)
    const title = (body.prompt ?? 'New Chat').trim().slice(0, 48) || 'New Chat'
    sendJSON(res, 200, { title })
    return true
  }
  if (pathname === '/api/prompts' && method === 'GET') {
    const prompts = [...savedPrompts.values()].map(({ data: _data, ...summary }) => summary)
    sendJSON(res, 200, { prompts })
    return true
  }
  const promptCopyMatch = pathname.match(/^\/api\/prompts\/([^/]+)\/copy$/)
  if (promptCopyMatch && method === 'POST') {
    const sourceId = decodeURIComponent(promptCopyMatch[1]!)
    const source = savedPrompts.get(sourceId)
    if (!source) {
      sendJSON(res, 404, { error: { code: 'not_found', message: 'Prompt not found' } })
      return true
    }
    const body = await readJSON<{ id?: string; title?: string }>(req)
    const copyId = body.id || crypto.randomUUID()
    const now = nowISO()
    const copy: SavedPrompt = {
      ...source,
      id: copyId,
      title: body.title || `${source.title} (Copy)`,
      created_at: now,
      updated_at: now,
    }
    savedPrompts.set(copyId, copy)
    const { data: _data, ...summary } = copy
    sendJSON(res, 200, summary)
    return true
  }
  const promptMatch = pathname.match(/^\/api\/prompts\/([^/]+)$/)
  if (promptMatch) {
    const id = decodeURIComponent(promptMatch[1]!)
    if (method === 'GET') {
      const prompt = savedPrompts.get(id)
      if (!prompt) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Prompt not found' } })
        return true
      }
      sendJSON(res, 200, prompt)
      return true
    }
    if (method === 'PUT') {
      const body = await readJSON<Partial<SavedPrompt>>(req)
      const existing = savedPrompts.get(id)
      const now = nowISO()
      const saved: SavedPrompt = {
        id,
        title: body.title ?? existing?.title ?? 'Untitled',
        model: body.model ?? existing?.model ?? 'gemini-2.5-flash',
        description: body.description ?? existing?.description ?? '',
        created_at: existing?.created_at ?? now,
        updated_at: now,
        ...(body.turns !== undefined ? { turns: body.turns } : {}),
        ...(body.tokens !== undefined ? { tokens: body.tokens } : {}),
        data: body.data ?? existing?.data ?? {},
      }
      savedPrompts.set(id, saved)
      const { data: _data, ...summary } = saved
      sendJSON(res, 200, summary)
      return true
    }
    if (method === 'PATCH') {
      const existing = savedPrompts.get(id)
      if (!existing) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Prompt not found' } })
        return true
      }
      const body = await readJSON<{ title?: string; description?: string }>(req)
      if (typeof body.title === 'string') existing.title = body.title
      if (typeof body.description === 'string') existing.description = body.description
      existing.updated_at = nowISO()
      const { data: _data, ...summary } = existing
      sendJSON(res, 200, summary)
      return true
    }
    if (method === 'DELETE') {
      savedPrompts.delete(id)
      sendNoContent(res)
      return true
    }
  }

  // Build Safe Mode management endpoints
  if (pathname.startsWith('/api/build')) {
    if (method !== 'GET' && !checkSameOrigin(req)) {
      sendJSON(res, 403, {
        error: {
          code: 'control_plane_origin_forbidden',
          message: 'Control plane requires a same-origin browser request.',
        },
      })
      return true
    }

    if (pathname === '/api/build/state' && method === 'GET') {
      sendJSON(res, 200, getBuildSnapshot())
      return true
    }

    if (pathname === '/api/build/config' && method === 'PUT') {
      const patch = await readJSON<Partial<BuildGuardConfig>>(req)
      const validated = validateBuildConfigPatch(buildConfig, patch)
      if (!validated.ok) {
        sendJSON(res, 400, { error: { code: 'invalid_build_config', message: validated.message } })
        return true
      }
      buildConfig = validated.config
      appendBuildEvent(
        'info',
        'config',
        `Updated Build Safe Mode config (enabled=${buildConfig.enabled}, preset=${buildConfig.preset}, strict_isolation=${buildConfig.strict_isolation}).`,
      )
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 200, snapshot)
      return true
    }

    const buildAccMatch = pathname.match(/^\/api\/build\/accounts\/([^/]+)$/)
    if (buildAccMatch && method === 'PUT') {
      const id = decodeURIComponent(buildAccMatch[1]!)
      const acc = accounts.find((a) => a.id === id)
      if (!acc) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Account not found.' } })
        return true
      }
      const body = await readJSON<{ build_enabled?: boolean; build_only?: boolean }>(req)
      const st = ensureBuildAccount(acc)
      if (typeof body.build_enabled === 'boolean') {
        st.build_enabled = body.build_enabled
        if (!st.build_enabled) st.build_only = false
      }
      if (typeof body.build_only === 'boolean') {
        st.build_only = st.build_enabled ? body.build_only : false
      }
      appendBuildEvent(
        'info',
        'config',
        `Updated Build opt-in for ${acc.label} (allow_build=${st.build_enabled}, build_only=${st.build_only}).`,
        { account_id: acc.id, account_label: acc.label },
      )
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 200, snapshot)
      return true
    }

    const rotateMatch = pathname.match(/^\/api\/build\/accounts\/([^/]+)\/rotate-applet$/)
    if (rotateMatch && method === 'POST') {
      const id = decodeURIComponent(rotateMatch[1]!)
      const acc = accounts.find((a) => a.id === id)
      if (!acc) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Account not found.' } })
        return true
      }
      const st = ensureBuildAccount(acc)
      const check = shouldRotateAppletForAccount(st, buildConfig, Date.now())
      if (check.blockedByCooldown) {
        const msg = `Applet rotation cooldown active for ${acc.label} (${check.cooldownRemainingMin} min remaining to protect My Apps history).`
        appendBuildEvent('warn', 'applet', msg, { account_id: acc.id, account_label: acc.label })
        broadcastBuildState()
        sendJSON(res, 429, { error: { code: 'applet_rotation_cooldown', message: msg } })
        return true
      }
      const nextTitle = pickNaturalAppletTitle(st.applet_title)
      st.applet_title = nextTitle
      st.applet_id = `applet_${crypto.randomBytes(4).toString('hex')}`
      st.applet_created_at = nowISO()
      st.trajectories_count = 0
      appendBuildEvent(
        'info',
        'applet',
        `Rotated Build applet for ${acc.label} to "${nextTitle}".`,
        { account_id: acc.id, account_label: acc.label },
      )
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 200, snapshot)
      return true
    }

    const clearQuarantineMatch = pathname.match(/^\/api\/build\/accounts\/([^/]+)\/clear-quarantine$/)
    if (clearQuarantineMatch && method === 'POST') {
      const id = decodeURIComponent(clearQuarantineMatch[1]!)
      const acc = accounts.find((a) => a.id === id)
      if (!acc) {
        sendJSON(res, 404, { error: { code: 'not_found', message: 'Account not found.' } })
        return true
      }
      const st = ensureBuildAccount(acc)
      st.quarantined = false
      st.quarantine_reason = ''
      delete st.quarantined_at
      st.consecutive_failures = 0
      appendBuildEvent('info', 'quarantine', `Manually cleared Build quarantine for ${acc.label}.`, {
        account_id: acc.id,
        account_label: acc.label,
      })
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 200, snapshot)
      return true
    }

    if (pathname === '/api/build/keys' && method === 'POST') {
      const body = await readJSON<{
        name?: string
        scope?: BuildKeyScope
        allow_coding_agent?: boolean
        agent_tool_mode?: AgentToolMode
        mcp_bridge_url?: string
        allow_web_search?: boolean
        allowed_accounts?: string[]
      }>(req)
      const name = String(body.name ?? '').trim()
      if (!name || name.length > 64) {
        sendJSON(res, 400, {
          error: { code: 'invalid_build_key', message: 'Key name must be between 1 and 64 characters.' },
        })
        return true
      }
      const allowCodingAgent = Boolean(body.allow_coding_agent)
      const modeCheck = validateAgentToolMode(body.agent_tool_mode)
      if (!modeCheck.ok) {
        sendJSON(res, 400, {
          error: { code: 'invalid_build_key', message: modeCheck.message },
        })
        return true
      }
      const urlCheck = validateMcpBridgeUrl(body.mcp_bridge_url)
      if (!urlCheck.ok) {
        sendJSON(res, 400, {
          error: { code: 'invalid_build_key', message: urlCheck.message },
        })
        return true
      }
      if (allowCodingAgent && modeCheck.mode === 'mcp_tunnel' && !urlCheck.url) {
        sendJSON(res, 400, {
          error: {
            code: 'invalid_build_key',
            message: 'mcp_bridge_url is required when agent_tool_mode is mcp_tunnel.',
          },
        })
        return true
      }
      const scope: BuildKeyScope = body.scope === 'build_only' ? 'build_only' : 'hybrid'
      const validIds = new Set(accounts.map((a) => a.id))
      const allowedAccounts = Array.isArray(body.allowed_accounts)
        ? body.allowed_accounts.filter((id) => typeof id === 'string' && validIds.has(id))
        : []
      const created: BuildApiKey = {
        id: `bkey_${crypto.randomBytes(6).toString('hex')}`,
        name,
        key: generateBuildKeySecret(),
        scope,
        allow_coding_agent: allowCodingAgent,
        agent_tool_mode: modeCheck.mode,
        ...(urlCheck.url ? { mcp_bridge_url: urlCheck.url } : {}),
        allow_web_search: body.allow_web_search !== false,
        enabled: true,
        allowed_accounts: allowedAccounts,
        created_at: nowISO(),
        requests_today: 0,
      }
      buildKeys = [created, ...buildKeys]
      appendBuildEvent(
        'info',
        'auth',
        `Generated ${created.scope} key "${created.name}" (coding_agent=${created.allow_coding_agent}, tool_mode=${created.agent_tool_mode}).`,
        { key_name: created.name },
      )
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 201, { key: created, state: snapshot })
      return true
    }

    const keyMatch = pathname.match(/^\/api\/build\/keys\/([^/]+)$/)
    if (keyMatch) {
      const id = decodeURIComponent(keyMatch[1]!)
      if (method === 'PUT') {
        const existing = buildKeys.find((k) => k.id === id)
        if (!existing) {
          sendJSON(res, 404, { error: { code: 'build_key_not_found', message: 'Build API key not found.' } })
          return true
        }
        const body = await readJSON<{
          name?: string
          scope?: BuildKeyScope
          allow_coding_agent?: boolean
          agent_tool_mode?: AgentToolMode
          mcp_bridge_url?: string
          allow_web_search?: boolean
          enabled?: boolean
          allowed_accounts?: string[]
        }>(req)
        const nextAllowCodingAgent =
          typeof body.allow_coding_agent === 'boolean'
            ? body.allow_coding_agent
            : existing.allow_coding_agent
        const modeCheck =
          body.agent_tool_mode !== undefined
            ? validateAgentToolMode(body.agent_tool_mode)
            : { ok: true as const, mode: normalizeAgentToolMode(existing.agent_tool_mode) }
        if (!modeCheck.ok) {
          sendJSON(res, 400, { error: { code: 'invalid_build_key', message: modeCheck.message } })
          return true
        }
        const urlCheck =
          body.mcp_bridge_url !== undefined
            ? validateMcpBridgeUrl(body.mcp_bridge_url)
            : { ok: true as const, url: existing.mcp_bridge_url ?? '' }
        if (!urlCheck.ok) {
          sendJSON(res, 400, { error: { code: 'invalid_build_key', message: urlCheck.message } })
          return true
        }
        if (nextAllowCodingAgent && modeCheck.mode === 'mcp_tunnel' && !urlCheck.url) {
          sendJSON(res, 400, {
            error: {
              code: 'invalid_build_key',
              message: 'mcp_bridge_url is required when agent_tool_mode is mcp_tunnel.',
            },
          })
          return true
        }
        if (typeof body.name === 'string') {
          const trimmed = body.name.trim()
          if (!trimmed || trimmed.length > 64) {
            sendJSON(res, 400, {
              error: { code: 'invalid_build_key', message: 'Key name must be between 1 and 64 characters.' },
            })
            return true
          }
          existing.name = trimmed
        }
        if (body.scope === 'hybrid' || body.scope === 'build_only') {
          existing.scope = body.scope
        }
        existing.allow_coding_agent = nextAllowCodingAgent
        existing.agent_tool_mode = modeCheck.mode
        if (urlCheck.url) {
          existing.mcp_bridge_url = urlCheck.url
        } else {
          delete existing.mcp_bridge_url
        }
        if (typeof body.allow_web_search === 'boolean') {
          existing.allow_web_search = body.allow_web_search
        }
        if (typeof body.enabled === 'boolean') {
          existing.enabled = body.enabled
        }
        if (Array.isArray(body.allowed_accounts)) {
          const validIds = new Set(accounts.map((a) => a.id))
          existing.allowed_accounts = body.allowed_accounts.filter(
            (accId) => typeof accId === 'string' && validIds.has(accId),
          )
        }
        appendBuildEvent(
          'info',
          'auth',
          `Updated API key "${existing.name}" (scope=${existing.scope}, coding_agent=${existing.allow_coding_agent}, tool_mode=${existing.agent_tool_mode}, enabled=${existing.enabled}).`,
          { key_name: existing.name },
        )
        const snapshot = getBuildSnapshot()
        broadcastBuildState()
        sendJSON(res, 200, { key: existing, state: snapshot })
        return true
      }
      if (method === 'DELETE') {
        const target = buildKeys.find((k) => k.id === id)
        if (!target) {
          sendJSON(res, 404, { error: { code: 'build_key_not_found', message: 'Build API key not found.' } })
          return true
        }
        buildKeys = buildKeys.filter((k) => k.id !== id)
        appendBuildEvent('warn', 'auth', `Revoked API key "${target.name}".`, { key_name: target.name })
        const snapshot = getBuildSnapshot()
        broadcastBuildState()
        sendJSON(res, 200, snapshot)
        return true
      }
    }

    if (pathname === '/api/build/events' && method === 'DELETE') {
      buildEvents = []
      const snapshot = getBuildSnapshot()
      broadcastBuildState()
      sendJSON(res, 200, snapshot)
      return true
    }

    if (pathname === '/api/build/test-route' && method === 'POST') {
      const body = await readJSON<{
        key_id?: string
        pathname?: string
        model?: string
        has_client_tools?: boolean
      }>(req)
      const targetKey = buildKeys.find((k) => k.id === body.key_id)
      const targetPath = String(body.pathname ?? '/v1/models')
      const targetModel = String(body.model ?? 'gemini-2.5-pro-build')
      const auth = targetKey
        ? resolveApiKeyAuth([targetKey.key], String(serviceConfig.proxy_api_key ?? ''), buildKeys, buildConfig.enabled)
        : resolveApiKeyAuth([], String(serviceConfig.proxy_api_key ?? ''), buildKeys, buildConfig.enabled)
      const visible = filterVisibleModelsForClient(models, auth, targetPath, buildConfig)
      const route = parseModelAndRoute(targetPath, targetModel)
      const accountStates = accounts.map((acc) => ensureBuildAccount(acc))
      const decision = evaluateBuildGuard({
        route,
        auth,
        config: buildConfig,
        accounts: accountStates,
        hasClientTools: Boolean(body.has_client_tools),
        contextBytes: 4096,
        nowMs: Date.now(),
      })
      appendBuildEvent(
        decision.allowed ? 'info' : (decision.eventSeverity ?? 'warn'),
        decision.eventKind ?? 'profile',
        decision.allowed
          ? `Route test passed: ${targetModel} -> ${route.profile} via ${decision.accountLabel ?? 'Playground'}`
          : `Route test blocked (${decision.code}): ${decision.message}`,
        {
          ...(targetKey ? { key_name: targetKey.name } : {}),
          ...(decision.accountId ? { account_id: decision.accountId } : {}),
          ...(decision.accountLabel ? { account_label: decision.accountLabel } : {}),
          profile: route.profile,
        },
      )
      broadcastBuildState()
      sendJSON(res, 200, {
        route,
        auth_scope: auth.keyKind ?? 'unauthorized',
        visible_models: visible.map((m) => m.id),
        decision,
      })
      return true
    }
  }

  if (pathname === '/internal/mcp-bridge') {
    if (method !== 'POST') {
      sendJSON(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'method not allowed' },
      })
      return true
    }
    const authHeader = String(req.headers.authorization ?? '').trim()
    if (!authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
      sendJSON(res, 401, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'missing bearer token' },
      })
      return true
    }
    sendJSON(res, 401, {
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'invalid or expired bridge session token (Go runtime required for active Build sessions)',
      },
    })
    return true
  }

  // OpenAI & Gemini compatibility endpoints with Build Safe Mode routing (/v1, /v1beta, /build/v1, /build/agent/v1)
  const routeInfo = parseModelAndRoute(pathname, '')
  const normalizedPath = routeInfo.strippedPathname
  const isPublicProxyPath =
    normalizedPath.startsWith('/v1/') ||
    normalizedPath.startsWith('/v1beta/') ||
    pathname.startsWith('/build/')

  if (isPublicProxyPath) {
    const provided = extractRequestApiKeyCandidatesWithSource(req, url)
    const rawCandidates = provided.map((item) => item.value)
    let auth = resolveApiKeyAuth(
      rawCandidates,
      String(serviceConfig.proxy_api_key ?? ''),
      buildKeys,
      buildConfig.enabled,
    )
    let isPublicDiscovery = false
    const isModelsListRoute =
      method === 'GET' &&
      routeInfo.viaPrefix === 'none' &&
      (normalizedPath === '/v1/models' || normalizedPath === '/v1beta/models')

    if (
      !auth.ok &&
      auth.status === 401 &&
      isModelsListRoute &&
      serviceConfig.public_models_list !== false &&
      provided.every((item) => isDiscoveryPlaceholderKey(item.value))
    ) {
      auth = { ok: true, keyKind: 'open' }
      isPublicDiscovery = true
    }

    if (!auth.ok) {
      const first = provided[0]
      const status = auth.status ?? 401
      const reason =
        status === 403 && auth.code
          ? auth.code
          : !first
            ? 'missing_key'
            : first.value.startsWith('bld_')
              ? 'unknown_build_key'
              : 'invalid_key'
      const logEntry: AdminLog = {
        time: nowISO(),
        level: 'ERROR',
        source: 'request',
        message: 'Request failed',
        event: 'request.finished',
        request: {
          id: `req_${crypto.randomBytes(6).toString('hex')}`,
          state: 'failed',
          method,
          path: pathname,
          status,
          duration_ms: 0,
          error: auth.message ?? 'Invalid API Key',
          client_ip: requestClientIP(req),
          user_agent: String(req.headers['user-agent'] ?? '').slice(0, 160),
          auth_source: first?.source ?? 'none',
          auth_key_hint: first ? maskApiKey(first.value) : '',
          auth_reason: reason,
        },
      }
      logs.push(logEntry)
      if (logs.length > 500) logs = logs.slice(-500)
      broadcastEvent({ type: 'log', data: logEntry })
      sendJSON(res, status, {
        error: { code: auth.code ?? 'invalid_api_key', message: auth.message ?? 'Unauthorized' },
      })
      return true
    }

    if (normalizedPath === '/v1/models' && method === 'GET') {
      const visible =
        serviceState !== 'RUNNING'
          ? []
          : isPublicDiscovery
            ? models.filter((m) => !m.id.endsWith('-build') && !m.id.endsWith('-build-agent'))
            : filterVisibleModelsForClient(models, auth, pathname, buildConfig)
      sendJSON(res, 200, {
        object: 'list',
        data: visible.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'google' })),
      })
      return true
    }
    if (normalizedPath === '/v1beta/models' && method === 'GET') {
      const visible =
        serviceState !== 'RUNNING'
          ? []
          : isPublicDiscovery
            ? models.filter((m) => !m.id.endsWith('-build') && !m.id.endsWith('-build-agent'))
            : filterVisibleModelsForClient(models, auth, pathname, buildConfig)
      sendJSON(res, 200, {
        models: visible.map((m) => ({
          name: `models/${m.id}`,
          displayName: m.name,
          description: m.description ?? '',
          supportedGenerationMethods: m.methods,
        })),
      })
      return true
    }
    if (normalizedPath === '/v1/chat/completions' && method === 'POST') {
      const body = await readJSON<{ model?: string; tools?: unknown[]; messages?: unknown[] }>(req)
      const reqModel = String(body.model ?? 'gemini-2.5-pro')
      const parsed = parseModelAndRoute(pathname, reqModel)
      const accountStates = accounts.map((acc) => ensureBuildAccount(acc))
      const decision = evaluateBuildGuard({
        route: parsed,
        auth,
        config: buildConfig,
        accounts: accountStates,
        hasClientTools: Array.isArray(body.tools) && body.tools.length > 0,
        contextBytes: Buffer.byteLength(JSON.stringify(body), 'utf8'),
        nowMs: Date.now(),
      })
      if (!decision.allowed) {
        appendBuildEvent(
          decision.eventSeverity ?? 'warn',
          decision.eventKind ?? 'profile',
          decision.message ?? 'Blocked by Build Safety Guard',
          {
            ...(auth.keyRecord ? { key_name: auth.keyRecord.name } : {}),
            profile: parsed.profile,
          },
        )
        broadcastBuildState()
        sendJSON(res, decision.status ?? 403, {
          error: { code: decision.code ?? 'build_guard_blocked', message: decision.message },
        })
        return true
      }
      if (parsed.profile !== 'playground' && decision.accountId) {
        const st = buildAccountMap.get(decision.accountId)
        if (st) {
          const nowMs = Date.now()
          st.requests_last_hour += 1
          st.requests_today += 1
          st.trajectories_count += 1
          st.last_build_request_at = nowISO()
          st.request_timestamps_ms = [...(st.request_timestamps_ms ?? []), nowMs]
          if (parsed.profile === 'coding_agent') {
            st.steps_last_5m += 1
            st.agent_step_timestamps_ms = [...(st.agent_step_timestamps_ms ?? []), nowMs]
          }
        }
        if (auth.keyRecord) {
          auth.keyRecord.requests_today += 1
          auth.keyRecord.last_used_at = nowISO()
        }
        appendBuildEvent(
          'info',
          decision.eventKind ?? 'profile',
          `Routed ${reqModel} (${parsed.profile}) via ${decision.accountLabel ?? 'account'}${decision.stripClientTools ? ' (client tools stripped)' : ''}.`,
          {
            ...(decision.accountId ? { account_id: decision.accountId } : {}),
            ...(decision.accountLabel ? { account_label: decision.accountLabel } : {}),
            ...(auth.keyRecord ? { key_name: auth.keyRecord.name } : {}),
            profile: parsed.profile,
          },
        )
        broadcastBuildState()
      }
      sendJSON(res, 200, {
        id: `chatcmpl_${crypto.randomBytes(8).toString('hex')}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: reqModel,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: `Build Safe Mode preview route verified: profile=${parsed.profile}, base_model=${parsed.baseModel}, account=${decision.accountLabel ?? 'playground'}.`,
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 24, total_tokens: 36 },
      })
      return true
    }
    if (normalizedPath === '/v1beta/files' && method === 'GET') {
      sendJSON(res, 200, { files: [] })
      return true
    }
    if (normalizedPath === '/v1beta/voices' && method === 'GET') {
      sendJSON(res, 200, { voices: [] })
      return true
    }
    if (normalizedPath.startsWith('/v1beta/models/') && normalizedPath.endsWith(':countTokens') && method === 'POST') {
      const buf = await readBody(req)
      sendJSON(res, 200, { totalTokens: Math.max(1, Math.round(buf.length / 4)) })
      return true
    }
    if (
      normalizedPath.startsWith('/v1beta/models/') &&
      (normalizedPath.endsWith(':generateContent') || normalizedPath.endsWith(':streamGenerateContent')) &&
      method === 'POST'
    ) {
      await readBody(req)
      const text =
        'Preview mode: AIStudio2API Go backend is not running in this Node.js container, so live upstream AI Studio inference is stubbed.'
      const payload = {
        candidates: [
          {
            content: { role: 'model', parts: [{ text }] },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 24, totalTokenCount: 34 },
      }
      if (normalizedPath.endsWith(':streamGenerateContent') && url.searchParams.get('alt') === 'sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        })
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
        res.end()
      } else {
        sendJSON(res, 200, payload)
      }
      return true
    }
  }

  if (pathname.startsWith('/api/') || pathname.startsWith('/v1/') || pathname.startsWith('/v1beta/') || pathname.startsWith('/build/')) {
    sendJSON(res, 404, {
      error: {
        code: 'not_implemented_in_preview',
        message: `Endpoint ${method} ${pathname} requires the Go AIStudio2API backend.`,
      },
    })
    return true
  }

  return false
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
}

function serveStaticFile(res: ServerResponse, filePath: string, gzipped: boolean): void {
  const ext = path.extname(filePath).toLowerCase()
  const headers: Record<string, string> = {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
  }
  if (gzipped) headers['Content-Encoding'] = 'gzip'
  if (filePath.includes(`${path.sep}assets${path.sep}`)) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  }
  const actualPath = gzipped ? `${filePath}.gz` : filePath
  res.writeHead(200, headers)
  fs.createReadStream(actualPath).pipe(res)
}

function handleStatic(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const decodedPath = decodeURIComponent(url.pathname)
  const relPath = decodedPath.replace(/^\/+/, '')
  const candidate = path.resolve(DIST_DIR, relPath)

  if (candidate.startsWith(DIST_DIR) && relPath !== '') {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      serveStaticFile(res, candidate, false)
      return
    }
    const gzCandidate = `${candidate}.gz`
    if (fs.existsSync(gzCandidate) && fs.statSync(gzCandidate).isFile()) {
      serveStaticFile(res, candidate, true)
      return
    }
  }

  const indexPath = path.join(DIST_DIR, 'index.html')
  if (fs.existsSync(indexPath)) {
    serveStaticFile(res, indexPath, false)
    return
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('Frontend build not found. Run npm run build first.')
}

async function start() {
  let viteMiddleware: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null =
    null

  if (IS_DEV) {
    const webRequire = createRequire(path.join(WEB_ROOT, 'package.json'))
    const vitePlusEntry = pathToFileURL(webRequire.resolve('vite-plus')).href
    type CreateServerFn = (config: Record<string, unknown>) => Promise<{ middlewares: unknown }>
    const vitePlus = (await import(vitePlusEntry)) as {
      createServer?: CreateServerFn
      default?: { createServer?: CreateServerFn }
    }
    const createServer = vitePlus.createServer ?? vitePlus.default?.createServer
    if (!createServer) {
      throw new Error('Failed to load createServer from vite-plus')
    }
    const vite = await createServer({
      root: WEB_ROOT,
      configFile: path.join(WEB_ROOT, 'vite.config.ts'),
      appType: 'spa',
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        allowedHosts: true,
      },
    })
    viteMiddleware = vite.middlewares as (
      req: IncomingMessage,
      res: ServerResponse,
      next: () => void,
    ) => void
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${PORT}`}`)
    void handleApi(req, res, url)
      .then((handled) => {
        if (handled) return
        if (viteMiddleware) {
          viteMiddleware(req, res, () => {
            res.writeHead(404)
            res.end('Not Found')
          })
        } else {
          handleStatic(req, res, url)
        }
      })
      .catch((err) => {
        console.error('Request error:', err)
        if (!res.headersSent) {
          sendJSON(res, 500, { error: { code: 'internal_error', message: String(err) } })
        }
      })
  })

  server.listen(PORT, HOST, () => {
    console.log(
      `AIStudio2API server listening on http://${HOST}:${PORT} (${IS_DEV ? 'dev' : 'production'})`,
    )
  })
}

void start()
