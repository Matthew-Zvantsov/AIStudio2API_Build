import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createBuildSafeSidecar } from './plugins/build-safe-mode/src/proxy.ts'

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
      url_context: true,
    },
    channels: ['playground'],
  },
  {
    id: 'gemini-3-pro-preview',
    name: 'Gemini 3 Pro Preview',
    description: 'Frontier reasoning and agentic coding model.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_levels: ['low', 'high'],
    default_thinking_level: 'high',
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
    id: 'gemini-3-flash-preview',
    name: 'Gemini 3 Flash Preview',
    description: 'High-speed Gemini 3 preview model.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_levels: ['minimal', 'low', 'medium', 'high'],
    default_thinking_level: 'medium',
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
    id: 'gemini-3.1-pro-preview',
    name: 'Gemini 3.1 Pro Preview',
    description: 'Latest Gemini 3.1 Pro preview with multi-tier thinking.',
    methods: ['generateContent', 'streamGenerateContent', 'countTokens'],
    input_token_limit: 1048576,
    output_token_limit: 65536,
    temperature: 1,
    max_temperature: 2,
    top_p: 0.95,
    top_k: 64,
    thinking_levels: ['low', 'medium', 'high'],
    default_thinking_level: 'high',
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
]

const accounts: Account[] = [
  {
    id: 'acc_main_01',
    label: 'Primary Studio Account',
    note: 'Clean residential IP',
    enabled: true,
    state: 'ready',
    proxy: '',
    egress: 'US-West',
    locale: 'en-US',
    timezone: 'America/Los_Angeles',
    models: models.map((m) => m.id),
    benefit_tier: 'PRO',
    message: 'Session active',
    active_requests: 0,
  },
  {
    id: 'acc_build_02',
    label: 'Build Worker Account',
    note: 'Dedicated Build channel test account',
    enabled: true,
    state: 'ready',
    proxy: '',
    egress: 'EU-Central',
    locale: 'en-GB',
    timezone: 'Europe/Berlin',
    models: models.map((m) => m.id),
    benefit_tier: 'PRO',
    message: 'Session active',
    active_requests: 0,
  },
]

const serviceConfig: Record<string, unknown> = {
  host: '0.0.0.0',
  port: 3000,
  admin_username: '',
  admin_password: '',
  admin_password_set: false,
  admin_public_access: true,
  proxy_api_key: '',
  api_key_accounts: '',
  proxy_url: '',
  request_timeout: 300,
  stream_idle_timeout: 120,
  headless: true,
  camoufox_path: '',
  camoufox_auto_download: true,
  debug_mode: false,
  enable_auto_start: true,
  auto_restart_service: false,
  auto_restart_interval_min: 180,
  check_updates: true,
  proxy_log_level: 'INFO',
  log_max_mb: 10,
  log_max_files: 5,
  api_log_requests: true,
  api_log_responses: false,
  build_chat_models: false,
  assistant_fallback: false,
  retry_enabled: true,
  retry_count: 2,
  retry_delay_ms: 1500,
  rate_limit_cooldown_sec: 120,
  model_cooldown_sec: 60,
  account_max_concurrency: 2,
  include_thoughts: true,
  thinking_budget: -1,
  thinking_level: 'high',
  tool_call_mode: 'auto',
  strip_thought_signatures: false,
  google_search_enabled: false,
  code_execution_enabled: false,
  url_context_enabled: false,
  safety_settings_off: false,
  default_model: 'gemini-2.5-pro',
  default_build_model: 'gemini-2.5-pro',
}

const logs: AdminLog[] = [
  {
    time: nowISO(),
    level: 'INFO',
    source: 'core',
    message: 'Upstream AIStudio2API preview server ready (unmodified core).',
    event: 'service.started',
  },
]

const savedPrompts: SavedPrompt[] = []
const systemPresets: SystemInstructionPreset[] = [
  {
    id: 'preset_concise',
    title: 'Concise Assistant',
    text: 'Respond concisely and accurately.',
  },
]

const sseClients = new Set<ServerResponse>()

function emitSSE(event: string, payload: unknown): void {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const res of sseClients) {
    try {
      res.write(frame)
    } catch {
      sseClients.delete(res)
    }
  }
}

function sendJSON(res: ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

async function readBody(req: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    total += buf.length
    if (total > maxBytes) throw new Error('Payload too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

async function readJSON<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const buf = await readBody(req)
  if (buf.length === 0) return {} as T
  return JSON.parse(buf.toString('utf8')) as T
}

function parseConfiguredKeys(): string[] {
  const raw = String(serviceConfig.proxy_api_key ?? '')
  return raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function extractRequestApiKey(req: IncomingMessage, url: URL): string {
  const auth = String(req.headers.authorization ?? '').trim()
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  const rawAuth = !bearer && auth && !auth.includes(' ') ? auth : ''
  return (
    String(req.headers['x-goog-api-key'] ?? '').trim() ||
    String(req.headers['x-api-key'] ?? '').trim() ||
    String(req.headers['api-key'] ?? '').trim() ||
    bearer ||
    rawAuth ||
    (url.searchParams.get('key') ?? '').trim()
  )
}

function checkUpstreamApiAuth(req: IncomingMessage, url: URL): { ok: boolean; boundAccountIds: string[] } {
  const keys = parseConfiguredKeys()
  if (keys.length === 0) return { ok: true, boundAccountIds: [] }
  const presented = extractRequestApiKey(req, url)
  if (!presented || !keys.includes(presented)) {
    return { ok: false, boundAccountIds: [] }
  }
  const rawBindings = serviceConfig.api_key_accounts
  if (typeof rawBindings === 'string') {
    for (const entry of rawBindings.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean)) {
      const colonIdx = entry.indexOf(':')
      if (colonIdx > 0 && entry.slice(0, colonIdx).trim() === presented) {
        const ids = entry
          .slice(colonIdx + 1)
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean)
        return { ok: true, boundAccountIds: ids }
      }
    }
    return { ok: true, boundAccountIds: [] }
  }
  const map = (rawBindings ?? {}) as Record<string, string[]>
  const bound = Array.isArray(map[presented]) ? map[presented]! : []
  return { ok: true, boundAccountIds: bound }
}

function getUpstreamCatalogModels(): Model[] {
  const out: Model[] = []
  const includeBuild = serviceConfig.build_chat_models === true
  for (const m of models) {
    out.push(m)
    if (includeBuild && m.capabilities?.code_assistant) {
      out.push({
        ...m,
        id: `${m.id}-build`,
        name: `${m.name} (Build)`,
        channels: ['build'],
      })
    }
  }
  return out
}

function getStatusSnapshot() {
  const activeAccounts = accounts.filter((a) => a.enabled && a.state === 'ready').length
  return {
    state: serviceState,
    version: 'upstream-preview',
    uptime_sec: Math.floor(process.uptime()),
    accounts_total: accounts.length,
    accounts_ready: activeAccounts,
    models_count: getUpstreamCatalogModels().length,
    host: serviceConfig.host,
    port: serviceConfig.port,
    proxy_url: serviceConfig.proxy_url,
    headless: serviceConfig.headless,
    camoufox_ready: true,
    camoufox_downloading: false,
    camoufox_progress: 100,
    build_chat_models: Boolean(serviceConfig.build_chat_models),
  }
}

async function handleUpstreamApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const method = req.method ?? 'GET'
  const pathname = url.pathname

  if (pathname === '/health' && method === 'GET') {
    sendJSON(res, 200, { status: 'ok', state: serviceState })
    return true
  }

  if (pathname === '/api/auth/session' && method === 'GET') {
    const authRequired = Boolean(serviceConfig.admin_password_set)
    sendJSON(res, 200, {
      authenticated: authRequired ? adminAuthenticated : true,
      auth_required: authRequired,
      username: String(serviceConfig.admin_username ?? ''),
      public_access: Boolean(serviceConfig.admin_public_access),
    })
    return true
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    await readJSON(req)
    adminAuthenticated = true
    sendJSON(res, 200, { ok: true, authenticated: true })
    return true
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    adminAuthenticated = false
    sendJSON(res, 200, { ok: true, authenticated: false })
    return true
  }

  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    res.write(`event: status\ndata: ${JSON.stringify(getStatusSnapshot())}\n\n`)
    res.write(`event: accounts\ndata: ${JSON.stringify(accounts)}\n\n`)
    res.write(`event: models\ndata: ${JSON.stringify(getUpstreamCatalogModels())}\n\n`)
    sseClients.add(res)
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n')
      } catch {
        clearInterval(heartbeat)
        sseClients.delete(res)
      }
    }, 20_000)
    req.on('close', () => {
      clearInterval(heartbeat)
      sseClients.delete(res)
    })
    return true
  }

  if (pathname === '/api/status' && method === 'GET') {
    sendJSON(res, 200, getStatusSnapshot())
    return true
  }

  if (pathname === '/api/control/start' && method === 'POST') {
    serviceState = 'RUNNING'
    emitSSE('status', getStatusSnapshot())
    sendJSON(res, 200, getStatusSnapshot())
    return true
  }

  if (pathname === '/api/control/stop' && method === 'POST') {
    serviceState = 'STOPPED'
    emitSSE('status', getStatusSnapshot())
    sendJSON(res, 200, getStatusSnapshot())
    return true
  }

  if (pathname === '/api/control/restart' && method === 'POST') {
    serviceState = 'RUNNING'
    emitSSE('status', getStatusSnapshot())
    sendJSON(res, 200, getStatusSnapshot())
    return true
  }

  if (pathname === '/api/logs' && method === 'GET') {
    sendJSON(res, 200, { logs, items: logs })
    return true
  }

  if (pathname === '/api/logs' && method === 'DELETE') {
    logs.length = 0
    sendJSON(res, 200, { ok: true })
    return true
  }

  if (pathname === '/api/update' && method === 'GET') {
    sendJSON(res, 200, {
      current_version: 'upstream-preview',
      latest_version: 'upstream-preview',
      update_available: false,
      checking: false,
    })
    return true
  }

  if (pathname === '/api/accounts' && method === 'GET') {
    sendJSON(res, 200, { accounts, items: accounts })
    return true
  }

  if (pathname === '/api/accounts' && method === 'POST') {
    const body = await readJSON<Partial<Account>>(req)
    const created: Account = {
      id: body.id?.trim() || `acc_${crypto.randomBytes(4).toString('hex')}`,
      label: body.label?.trim() || 'New Studio Account',
      note: body.note ?? '',
      enabled: body.enabled ?? true,
      state: 'ready',
      proxy: body.proxy ?? '',
      egress: body.egress ?? 'Direct',
      locale: body.locale ?? 'en-US',
      timezone: body.timezone ?? 'UTC',
      models: models.map((m) => m.id),
      benefit_tier: body.benefit_tier ?? 'PRO',
      message: 'Session active',
      active_requests: 0,
    }
    accounts.push(created)
    emitSSE('accounts', accounts)
    sendJSON(res, 201, created)
    return true
  }

  const accMatch = pathname.match(/^\/api\/accounts\/([^/]+)(?:\/([^/]+))?$/)
  if (accMatch) {
    const accId = decodeURIComponent(accMatch[1]!)
    const action = accMatch[2]
    const idx = accounts.findIndex((a) => a.id === accId)
    if (idx === -1) {
      sendJSON(res, 404, { error: { code: 'account_not_found', message: 'Account not found.' } })
      return true
    }
    const acc = accounts[idx]!
    if (!action && method === 'PUT') {
      const patch = await readJSON<Partial<Account>>(req)
      if (typeof patch.label === 'string') acc.label = patch.label
      if (typeof patch.note === 'string') acc.note = patch.note
      if (typeof patch.enabled === 'boolean') {
        acc.enabled = patch.enabled
        acc.state = patch.enabled ? 'ready' : 'disabled'
      }
      if (typeof patch.proxy === 'string') acc.proxy = patch.proxy
      emitSSE('accounts', accounts)
      sendJSON(res, 200, acc)
      return true
    }
    if (!action && method === 'DELETE') {
      accounts.splice(idx, 1)
      emitSSE('accounts', accounts)
      sendJSON(res, 200, { ok: true })
      return true
    }
    if (action && method === 'POST') {
      if (action === 'enable') {
        acc.enabled = true
        acc.state = 'ready'
      } else if (action === 'disable') {
        acc.enabled = false
        acc.state = 'disabled'
      }
      emitSSE('accounts', accounts)
      sendJSON(res, 200, acc)
      return true
    }
  }

  if (pathname === '/api/models' && method === 'GET') {
    const catalog = getUpstreamCatalogModels()
    sendJSON(res, 200, { models: catalog, items: catalog })
    return true
  }

  if (pathname === '/api/cooldowns' && method === 'GET') {
    sendJSON(res, 200, { cooldowns: [], items: [] })
    return true
  }

  if (pathname === '/api/requests' && method === 'GET') {
    sendJSON(res, 200, { active: [], recent: [], items: [] })
    return true
  }

  if (pathname === '/api/first-event-latency' && method === 'GET') {
    sendJSON(res, 200, { samples: [], p50_ms: 0, p95_ms: 0 })
    return true
  }

  if (pathname === '/api/config' && method === 'GET') {
    sendJSON(res, 200, { ...serviceConfig })
    return true
  }

  if (pathname === '/api/config' && method === 'PUT') {
    const patch = await readJSON<Record<string, unknown>>(req)
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'admin_password' && typeof v === 'string' && v.trim() !== '') {
        serviceConfig.admin_password_set = true
        continue
      }
      serviceConfig[k] = v
    }
    emitSSE('models', getUpstreamCatalogModels())
    emitSSE('status', getStatusSnapshot())
    sendJSON(res, 200, { ...serviceConfig })
    return true
  }

  if (pathname.startsWith('/api/usage') && method === 'GET') {
    sendJSON(res, 200, {
      total_requests: 0,
      total_input_tokens: 0,
      total_output_tokens: 0,
      by_model: [],
      by_account: [],
      buckets: [],
    })
    return true
  }

  if (pathname === '/api/pairing' && method === 'GET') {
    sendJSON(res, 200, { enabled: false, url: '' })
    return true
  }

  if (pathname === '/api/paths' && method === 'GET') {
    sendJSON(res, 200, {
      data_dir: path.join(__dirname, 'data'),
      logs_dir: path.join(__dirname, 'data', 'logs'),
      config_path: path.join(__dirname, 'data', 'config.json'),
    })
    return true
  }

  if (pathname === '/api/prompts' && method === 'GET') {
    sendJSON(res, 200, { prompts: savedPrompts, items: savedPrompts })
    return true
  }

  if (pathname === '/api/prompts' && method === 'POST') {
    const body = await readJSON<Partial<SavedPrompt>>(req)
    const item: SavedPrompt = {
      id: `prompt_${crypto.randomBytes(4).toString('hex')}`,
      title: body.title ?? 'Untitled Prompt',
      model: body.model ?? 'gemini-2.5-pro',
      description: body.description ?? '',
      created_at: nowISO(),
      updated_at: nowISO(),
      data: body.data ?? {},
    }
    savedPrompts.unshift(item)
    sendJSON(res, 201, item)
    return true
  }

  if (pathname === '/api/system-instructions' && method === 'GET') {
    sendJSON(res, 200, { presets: systemPresets, items: systemPresets })
    return true
  }

  // Standard upstream Data Plane: /v1/* and /v1beta/* (unmodified AIStudio2API semantics)
  if (pathname === '/v1/models' && method === 'GET') {
    const auth = checkUpstreamApiAuth(req, url)
    if (!auth.ok) {
      sendJSON(res, 401, { error: { code: 'unauthorized', message: 'Invalid API key.' } })
      return true
    }
    const catalog = getUpstreamCatalogModels()
    sendJSON(res, 200, {
      object: 'list',
      data: catalog.map((m) => ({
        id: m.id,
        object: 'model',
        created: 1735689600,
        owned_by: 'google',
      })),
    })
    return true
  }

  if (pathname === '/v1beta/models' && method === 'GET') {
    const auth = checkUpstreamApiAuth(req, url)
    if (!auth.ok) {
      sendJSON(res, 401, { error: { code: 'unauthorized', message: 'Invalid API key.' } })
      return true
    }
    const catalog = getUpstreamCatalogModels()
    sendJSON(res, 200, {
      models: catalog.map((m) => ({
        name: `models/${m.id}`,
        displayName: m.name,
        description: m.description ?? '',
        supportedGenerationMethods: m.methods,
        inputTokenLimit: m.input_token_limit ?? 1048576,
        outputTokenLimit: m.output_token_limit ?? 65536,
      })),
    })
    return true
  }

  if (pathname === '/v1/chat/completions' && method === 'POST') {
    const auth = checkUpstreamApiAuth(req, url)
    if (!auth.ok) {
      sendJSON(res, 401, { error: { code: 'unauthorized', message: 'Invalid API key.' } })
      return true
    }
    const body = await readJSON<Record<string, unknown>>(req)
    const reqModel = String(body.model ?? 'gemini-2.5-pro')
    const pinnedLabel =
      auth.boundAccountIds.length > 0
        ? (accounts.find((a) => auth.boundAccountIds.includes(a.id))?.label ?? auth.boundAccountIds[0])
        : 'default-pool'
    const text = `Upstream AIStudio2API preview response for model=${reqModel} (account=${pinnedLabel}).`

    if (body.stream === true) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
      const id = `chatcmpl_${crypto.randomBytes(6).toString('hex')}`
      res.write(
        `data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: reqModel,
          choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: reqModel,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return true
    }

    sendJSON(res, 200, {
      id: `chatcmpl_${crypto.randomBytes(6).toString('hex')}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: reqModel,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: text },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 18, total_tokens: 30 },
    })
    return true
  }

  if (pathname === '/v1/messages' && method === 'POST') {
    const auth = checkUpstreamApiAuth(req, url)
    if (!auth.ok) {
      sendJSON(res, 401, { error: { code: 'unauthorized', message: 'Invalid API key.' } })
      return true
    }
    const body = await readJSON<Record<string, unknown>>(req)
    const reqModel = String(body.model ?? 'gemini-2.5-pro')
    sendJSON(res, 200, {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      type: 'message',
      role: 'assistant',
      model: reqModel,
      content: [{ type: 'text', text: `Upstream AIStudio2API preview response for ${reqModel}.` }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, output_tokens: 14 },
    })
    return true
  }

  if (pathname === '/v1beta/files' && method === 'GET') {
    sendJSON(res, 200, { files: [] })
    return true
  }

  if (pathname === '/v1beta/voices' && method === 'GET') {
    sendJSON(res, 200, { voices: [] })
    return true
  }

  if (pathname.startsWith('/v1beta/models/') && pathname.endsWith(':countTokens') && method === 'POST') {
    const buf = await readBody(req)
    sendJSON(res, 200, { totalTokens: Math.max(1, Math.round(buf.length / 4)) })
    return true
  }

  if (
    pathname.startsWith('/v1beta/models/') &&
    (pathname.endsWith(':generateContent') || pathname.endsWith(':streamGenerateContent')) &&
    method === 'POST'
  ) {
    const auth = checkUpstreamApiAuth(req, url)
    if (!auth.ok) {
      sendJSON(res, 401, { error: { code: 'unauthorized', message: 'Invalid API key.' } })
      return true
    }
    await readBody(req)
    const text = 'Upstream AIStudio2API preview Gemini response.'
    const payload = {
      candidates: [
        {
          content: { role: 'model', parts: [{ text }] },
          finishReason: 'STOP',
          index: 0,
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 12, totalTokenCount: 22 },
    }
    if (pathname.endsWith(':streamGenerateContent') && url.searchParams.get('alt') === 'sse') {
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

  if (pathname.startsWith('/api/') || pathname.startsWith('/v1/') || pathname.startsWith('/v1beta/')) {
    sendJSON(res, 404, {
      error: {
        code: 'not_found',
        message: `Upstream preview endpoint ${method} ${pathname} not found.`,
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

function handleStatic(res: ServerResponse, url: URL): void {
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

  // 1. Start the clean, unmodified upstream AIStudio2API preview server on an internal loopback port.
  const upstreamServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    void handleUpstreamApi(req, res, url)
      .then((handled) => {
        if (handled) return
        if (viteMiddleware) {
          viteMiddleware(req, res, () => {
            res.writeHead(404)
            res.end('Not Found')
          })
        } else {
          handleStatic(res, url)
        }
      })
      .catch((err) => {
        console.error('Upstream request error:', err)
        if (!res.headersSent) {
          sendJSON(res, 500, { error: { code: 'internal_error', message: String(err) } })
        }
      })
  })

  await new Promise<void>((resolve) => {
    upstreamServer.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = upstreamServer.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind internal upstream preview server')
  }
  const upstreamUrl = `http://127.0.0.1:${addr.port}`

  // 2. Mount the standalone Build Safe Mode sidecar plugin in front of the clean upstream server.
  const sidecar = createBuildSafeSidecar({
    upstreamUrl,
    dataDir: process.env.BUILD_SAFE_DATA_DIR || path.join(__dirname, 'data', 'build-safe-mode'),
    runtimeDir: process.env.UPSTREAM_RUNTIME_DIR || '',
    adminUsername: process.env.UPSTREAM_ADMIN_USERNAME || '',
    adminPassword: process.env.UPSTREAM_ADMIN_PASSWORD || '',
    fallbackStandardKeys: process.env.PROXY_API_KEY || '',
  })

  await sidecar.refresh()

  sidecar.server.listen(PORT, HOST, () => {
    console.log(
      `AIStudio2API + Build Safe Mode sidecar listening on http://${HOST}:${PORT} -> upstream ${upstreamUrl} (${IS_DEV ? 'dev' : 'production'})`,
    )
  })
}

void start()
