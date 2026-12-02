import crypto from 'node:crypto'

export type BuildPreset = 'maximum' | 'balanced' | 'custom'
export type BuildKeyScope = 'hybrid' | 'build_only'
export type BuildProfile = 'playground' | 'safe_chat' | 'coding_agent'
export type SafeChatToolPolicy = 'reject' | 'strip'
export type AgentToolMode = 'ask_question' | 'text_protocol' | 'mcp_tunnel'
export type BuildEventKind = 'pacing' | 'quota' | 'profile' | 'applet' | 'quarantine' | 'auth' | 'config'
export type BuildEventSeverity = 'info' | 'warn' | 'error'

export interface BuildGuardConfig {
  enabled: boolean
  strict_isolation: boolean
  preset: BuildPreset
  min_delay_sec: number
  jitter_sec: number
  hourly_limit_per_account: number
  daily_limit_per_account: number
  applet_rotate_trajectories: number
  applet_rotate_hours: number
  min_applet_create_interval_minutes: number
  agent_max_steps_per_5m: number
  max_context_kb_safe_chat: number
  max_context_kb_agent: number
  safe_chat_tool_policy: SafeChatToolPolicy
  auto_quarantine_on_403: boolean
  auto_quarantine_malformed_threshold: number
}

export interface BuildAccountState {
  account_id: string
  label: string
  account_enabled: boolean
  account_state: string
  build_enabled: boolean
  build_only: boolean
  quarantined: boolean
  quarantine_reason: string
  quarantined_at?: string
  requests_last_hour: number
  requests_today: number
  steps_last_5m: number
  last_build_request_at?: string
  next_ready_at?: string
  consecutive_failures: number
  applet_id: string
  applet_title: string
  applet_created_at?: string
  trajectories_count: number
  /** Internal sliding timestamps (ms) used for rolling windows; omitted from wire snapshot when stripped */
  request_timestamps_ms?: number[]
  agent_step_timestamps_ms?: number[]
}

export interface BuildApiKey {
  id: string
  name: string
  key: string
  scope: BuildKeyScope
  allow_coding_agent: boolean
  agent_tool_mode: AgentToolMode
  mcp_bridge_url?: string
  allow_web_search: boolean
  enabled: boolean
  allowed_accounts: string[]
  created_at: string
  last_used_at?: string
  requests_today: number
}

export interface BuildSecurityEvent {
  id: string
  time: string
  severity: BuildEventSeverity
  kind: BuildEventKind
  account_id?: string
  account_label?: string
  key_name?: string
  profile?: BuildProfile
  message: string
}

export interface BuildStateSnapshot {
  config: BuildGuardConfig
  accounts: Omit<BuildAccountState, 'request_timestamps_ms' | 'agent_step_timestamps_ms'>[]
  keys: BuildApiKey[]
  events: BuildSecurityEvent[]
  summary: {
    opt_in_accounts: number
    ready_accounts: number
    quarantined_accounts: number
    build_only_accounts: number
    active_keys: number
    hybrid_keys: number
    build_only_keys: number
    requests_today: number
    daily_capacity: number
  }
}

export interface ParsedModelRoute {
  baseModel: string
  requestedModel: string
  profile: BuildProfile
  thinkingSuffix: string
  viaPrefix: 'none' | 'build_safe' | 'build_agent'
  viaSuffix: 'none' | 'build' | 'build_agent'
  strippedPathname: string
}

export interface AuthResolution {
  ok: boolean
  status?: number
  code?: string
  message?: string
  keyKind?: 'open' | 'standard' | 'hybrid' | 'build_only'
  keyRecord?: BuildApiKey
}

export interface GuardDecision {
  allowed: boolean
  status?: number
  code?: string
  message?: string
  accountId?: string
  accountLabel?: string
  waitMs?: number
  stripClientTools?: boolean
  shouldRotateApplet?: boolean
  rotatedAppletTitle?: string
  eventKind?: BuildEventKind
  eventSeverity?: BuildEventSeverity
}

export const NATURAL_APPLET_TITLES: readonly string[] = [
  'Workspace Notes',
  'API Prototype',
  'Layout Sandbox',
  'Data Explorer',
  'UI Draft',
  'Spec Scratchpad',
  'Query Helper',
  'Component Lab',
  'Schema Workbench',
  'Docs Preview',
  'Draft Utility',
  'Style Inspector',
]

export const BUILD_PRESETS: Record<Exclude<BuildPreset, 'custom'>, Omit<BuildGuardConfig, 'enabled' | 'strict_isolation' | 'preset'>> = {
  maximum: {
    min_delay_sec: 25,
    jitter_sec: 20,
    hourly_limit_per_account: 12,
    daily_limit_per_account: 45,
    applet_rotate_trajectories: 25,
    applet_rotate_hours: 12,
    min_applet_create_interval_minutes: 60,
    agent_max_steps_per_5m: 6,
    max_context_kb_safe_chat: 120,
    max_context_kb_agent: 240,
    safe_chat_tool_policy: 'strip',
    auto_quarantine_on_403: true,
    auto_quarantine_malformed_threshold: 2,
  },
  balanced: {
    min_delay_sec: 15,
    jitter_sec: 15,
    hourly_limit_per_account: 20,
    daily_limit_per_account: 80,
    applet_rotate_trajectories: 40,
    applet_rotate_hours: 24,
    min_applet_create_interval_minutes: 60,
    agent_max_steps_per_5m: 10,
    max_context_kb_safe_chat: 180,
    max_context_kb_agent: 360,
    safe_chat_tool_policy: 'strip',
    auto_quarantine_on_403: true,
    auto_quarantine_malformed_threshold: 3,
  },
}

export function createDefaultBuildConfig(): BuildGuardConfig {
  return {
    enabled: false,
    strict_isolation: true,
    preset: 'maximum',
    ...BUILD_PRESETS.maximum,
  }
}

export function generateBuildKeySecret(): string {
  return `bld_${crypto.randomBytes(24).toString('hex')}`
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim()
  if (trimmed.length <= 10) return '••••••••'
  return `${trimmed.slice(0, 8)}••••••••${trimmed.slice(-4)}`
}

export function normalizeAgentToolMode(raw?: string): AgentToolMode {
  if (raw === 'text_protocol' || raw === 'mcp_tunnel') return raw
  return 'ask_question'
}

export function validateAgentToolMode(
  raw?: string,
): { ok: true; mode: AgentToolMode } | { ok: false; message: string } {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return { ok: true, mode: 'ask_question' }
  if (trimmed === 'ask_question' || trimmed === 'text_protocol' || trimmed === 'mcp_tunnel') {
    return { ok: true, mode: trimmed }
  }
  return {
    ok: false,
    message: `Invalid agent_tool_mode "${trimmed}" (expected ask_question, text_protocol, or mcp_tunnel).`,
  }
}

function isPrivateOrLocalIPv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p))) return false
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => n < 0 || n > 255)) return false
  const [a, b] = nums as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

function isPrivateOrLocalIPv6(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (!clean.includes(':')) return false
  return (
    clean === '::' ||
    clean === '::1' ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe8') ||
    clean.startsWith('fe9') ||
    clean.startsWith('fea') ||
    clean.startsWith('feb')
  )
}

export function validateMcpBridgeUrl(
  raw?: string,
): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = String(raw ?? '')
    .trim()
    .replace(/\/+$/, '')
  if (!trimmed) return { ok: true, url: '' }
  if (trimmed.length > 512) {
    return { ok: false, message: 'mcp_bridge_url must be at most 512 characters.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: 'mcp_bridge_url must be a valid HTTPS URL.' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, message: 'mcp_bridge_url must use https://.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: 'mcp_bridge_url must not contain embedded credentials.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return { ok: false, message: 'mcp_bridge_url must point to a public tunnel host, not localhost.' }
  }
  if (isPrivateOrLocalIPv4(host) || isPrivateOrLocalIPv6(host)) {
    return { ok: false, message: 'mcp_bridge_url must not target loopback or private IP addresses.' }
  }
  return { ok: true, url: trimmed }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest()
  const digestB = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(digestA, digestB) && a.length === b.length
}

export function pickNaturalAppletTitle(previousTitle?: string, seedIndex?: number): string {
  const index =
    typeof seedIndex === 'number'
      ? Math.abs(seedIndex) % NATURAL_APPLET_TITLES.length
      : crypto.randomInt(0, NATURAL_APPLET_TITLES.length)
  const picked = NATURAL_APPLET_TITLES[index] ?? NATURAL_APPLET_TITLES[0]!
  if (picked === previousTitle && NATURAL_APPLET_TITLES.length > 1) {
    return NATURAL_APPLET_TITLES[(index + 1) % NATURAL_APPLET_TITLES.length]!
  }
  return picked
}

const THINKING_SUFFIX_RE = /\((minimal|low|medium|high|extra_high|xhigh|none|max)\)$/i

export function parseModelAndRoute(pathname: string, rawModelId: string): ParsedModelRoute {
  let viaPrefix: ParsedModelRoute['viaPrefix'] = 'none'
  let strippedPathname = pathname

  if (pathname.startsWith('/build/agent/v1beta/') || pathname === '/build/agent/v1beta') {
    viaPrefix = 'build_agent'
    strippedPathname = pathname.slice('/build/agent'.length)
  } else if (pathname.startsWith('/build/agent/v1/') || pathname === '/build/agent/v1') {
    viaPrefix = 'build_agent'
    strippedPathname = pathname.slice('/build/agent'.length)
  } else if (pathname.startsWith('/build/v1beta/') || pathname === '/build/v1beta') {
    viaPrefix = 'build_safe'
    strippedPathname = pathname.slice('/build'.length)
  } else if (pathname.startsWith('/build/v1/') || pathname === '/build/v1') {
    viaPrefix = 'build_safe'
    strippedPathname = pathname.slice('/build'.length)
  }

  let cleaned = rawModelId.trim().replace(/^models\//, '')
  let thinkingSuffix = ''
  const thinkMatch = cleaned.match(THINKING_SUFFIX_RE)
  if (thinkMatch) {
    thinkingSuffix = thinkMatch[0]
    cleaned = cleaned.slice(0, -thinkingSuffix.length)
  }

  let viaSuffix: ParsedModelRoute['viaSuffix'] = 'none'
  let baseModel = cleaned
  if (cleaned.endsWith('-build-agent')) {
    viaSuffix = 'build_agent'
    baseModel = cleaned.slice(0, -'-build-agent'.length)
  } else if (cleaned.endsWith('-build')) {
    viaSuffix = 'build'
    baseModel = cleaned.slice(0, -'-build'.length)
  }

  let profile: BuildProfile = 'playground'
  if (viaPrefix === 'build_agent' || viaSuffix === 'build_agent') {
    profile = 'coding_agent'
  } else if (viaPrefix === 'build_safe' || viaSuffix === 'build') {
    profile = 'safe_chat'
  }

  return {
    baseModel,
    requestedModel: rawModelId.trim(),
    profile,
    thinkingSuffix,
    viaPrefix,
    viaSuffix,
    strippedPathname,
  }
}

const DISCOVERY_PLACEHOLDER_KEYS = new Set([
  'none',
  'null',
  'empty',
  'ollama',
  'no-key',
  'sk-no-key-required',
  'dummy',
  'test',
  'placeholder',
])

export function isDiscoveryPlaceholderKey(value: string): boolean {
  return DISCOVERY_PLACEHOLDER_KEYS.has(value.trim().toLowerCase())
}

export function resolveApiKeyAuth(
  candidates: string[],
  standardKeysCsv: string,
  managedKeys: BuildApiKey[],
  buildSafeEnabled = true,
): AuthResolution {
  const standardKeys = standardKeysCsv
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
  const nonEmptyCandidates = candidates.map((c) => c.trim()).filter(Boolean)

  for (const cand of nonEmptyCandidates) {
    for (const key of managedKeys) {
      if (constantTimeEqual(cand, key.key)) {
        if (!buildSafeEnabled) {
          return {
            ok: false,
            status: 403,
            code: 'build_mode_disabled',
            message:
              'Build Safe Mode is in Standby (disabled). Enable Build Safe Mode before using Build or Hybrid API keys.',
          }
        }
        if (!key.enabled) {
          return {
            ok: false,
            status: 403,
            code: 'build_key_disabled',
            message: `Build API key "${key.name}" is disabled.`,
          }
        }
        return {
          ok: true,
          keyKind: key.scope,
          keyRecord: key,
        }
      }
    }
    for (const stdKey of standardKeys) {
      if (constantTimeEqual(cand, stdKey)) {
        return { ok: true, keyKind: 'standard' }
      }
    }
  }

  if (standardKeys.length === 0 && nonEmptyCandidates.length === 0) {
    return { ok: true, keyKind: 'open' }
  }

  return {
    ok: false,
    status: 401,
    code: 'invalid_api_key',
    message: 'Invalid or missing API key.',
  }
}

export function checkRouteAuthorization(
  route: ParsedModelRoute,
  auth: AuthResolution,
  config: BuildGuardConfig,
): { ok: boolean; status?: number; code?: string; message?: string } {
  if (!auth.ok) {
    return { ok: false, status: auth.status ?? 401, code: auth.code ?? 'invalid_api_key', message: auth.message }
  }

  // In Standby, all Build Safe Mode managed keys (Hybrid and Build-only) are locked down
  if (!config.enabled && (auth.keyKind === 'hybrid' || auth.keyKind === 'build_only')) {
    return {
      ok: false,
      status: 403,
      code: 'build_mode_disabled',
      message:
        'Build Safe Mode is in Standby (disabled). Enable Build Safe Mode before using Build or Hybrid API keys.',
    }
  }

  const isBuildRoute = route.profile === 'safe_chat' || route.profile === 'coding_agent'
  const isBuildPrefix = route.viaPrefix !== 'none'

  // Build-only keys cannot hit regular Playground routes
  if (auth.keyKind === 'build_only' && !isBuildRoute && !isBuildPrefix) {
    return {
      ok: false,
      status: 403,
      code: 'build_only_key_scope',
      message: 'This API key is scoped to Build only. Use a -build model, /build/v1 prefix, or a Hybrid key for Playground.',
    }
  }

  if (!isBuildRoute && !isBuildPrefix) {
    return { ok: true }
  }

  // Build route requires Build Safe Mode enabled
  if (!config.enabled) {
    return {
      ok: false,
      status: 403,
      code: 'build_mode_disabled',
      message: 'Build Safe Mode is currently disabled. Enable it in the Build console tab first.',
    }
  }

  // Standard / Open keys cannot invoke Build when strict isolation is on
  if (config.strict_isolation && (auth.keyKind === 'standard' || auth.keyKind === 'open')) {
    return {
      ok: false,
      status: 403,
      code: 'build_key_required',
      message: 'Strict Build isolation is enabled. Use a Hybrid or Build-only API key (bld_...) for Build routes.',
    }
  }

  // Coding Agent profile requires allow_coding_agent on the key
  if (route.profile === 'coding_agent' && auth.keyRecord && !auth.keyRecord.allow_coding_agent) {
    return {
      ok: false,
      status: 403,
      code: 'coding_agent_not_allowed',
      message: `API key "${auth.keyRecord.name}" is restricted to Safe Chat. Enable "Coding Agent" on this key or use -build instead of -build-agent.`,
    }
  }

  return { ok: true }
}

export interface SimpleModel {
  id: string
  name: string
  description?: string
  methods: string[]
  capabilities?: Record<string, boolean>
}

export function isBuildCapableModel(model: SimpleModel): boolean {
  if (model.id.endsWith('-build') || model.id.endsWith('-build-agent')) return false
  return model.methods.includes('generateContent') && !model.capabilities?.image_generation
}

export function filterVisibleModelsForClient(
  baseModels: SimpleModel[],
  auth: AuthResolution,
  pathname: string,
  config: BuildGuardConfig,
): SimpleModel[] {
  const route = parseModelAndRoute(pathname, '')
  const regular = baseModels.filter((m) => !m.id.endsWith('-build') && !m.id.endsWith('-build-agent'))
  const buildEligible = regular.filter(isBuildCapableModel)

  // Dedicated prefix /build/v1/models or /build/agent/v1/models exposes clean base model IDs
  if (route.viaPrefix !== 'none') {
    if (!config.enabled) return []
    if (config.strict_isolation && (auth.keyKind === 'standard' || auth.keyKind === 'open')) return []
    if (route.viaPrefix === 'build_agent' && auth.keyRecord && !auth.keyRecord.allow_coding_agent) return []
    return buildEligible.map((m) => ({
      ...m,
      name:
        route.viaPrefix === 'build_agent'
          ? `${m.name} (Build Coding Agent)`
          : `${m.name} (Build Safe Chat)`,
    }))
  }

  if (!config.enabled && (auth.keyKind === 'hybrid' || auth.keyKind === 'build_only')) {
    return []
  }

  const allowBuildListing =
    config.enabled &&
    (auth.keyKind === 'hybrid' || auth.keyKind === 'build_only' || !config.strict_isolation)
  const allowAgentListing =
    allowBuildListing && (auth.keyRecord ? auth.keyRecord.allow_coding_agent : !config.strict_isolation)

  const buildModels: SimpleModel[] = []
  if (allowBuildListing) {
    for (const m of buildEligible) {
      buildModels.push({
        ...m,
        id: `${m.id}-build`,
        name: `${m.name} (Build Safe Chat)`,
      })
      if (allowAgentListing) {
        buildModels.push({
          ...m,
          id: `${m.id}-build-agent`,
          name: `${m.name} (Build Coding Agent)`,
        })
      }
    }
  }

  if (auth.keyKind === 'build_only') {
    return buildModels
  }

  return [...regular, ...buildModels]
}

export function pruneWindow(timestamps: number[], windowMs: number, nowMs: number): number[] {
  const cutoff = nowMs - windowMs
  return timestamps.filter((t) => t > cutoff)
}

export function countAccountWindows(account: BuildAccountState, nowMs: number): {
  lastHour: number
  today: number
  last5mSteps: number
} {
  const all = account.request_timestamps_ms ?? []
  const steps = account.agent_step_timestamps_ms ?? []
  const hourCount = pruneWindow(all, 60 * 60 * 1000, nowMs).length
  const dayCount = pruneWindow(all, 24 * 60 * 60 * 1000, nowMs).length
  const step5mCount = pruneWindow(steps, 5 * 60 * 1000, nowMs).length
  return {
    lastHour: Math.max(hourCount, account.requests_last_hour),
    today: Math.max(dayCount, account.requests_today),
    last5mSteps: Math.max(step5mCount, account.steps_last_5m),
  }
}

export function shouldRotateAppletForAccount(
  account: BuildAccountState,
  config: BuildGuardConfig,
  nowMs: number,
): { rotate: boolean; blockedByCooldown: boolean; cooldownRemainingMin: number } {
  const createdMs = account.applet_created_at ? Date.parse(account.applet_created_at) : 0
  const minIntervalMs = Math.max(1, config.min_applet_create_interval_minutes) * 60 * 1000
  const elapsedMs = createdMs > 0 ? Math.max(0, nowMs - createdMs) : Number.POSITIVE_INFINITY

  if (createdMs > 0 && elapsedMs < minIntervalMs) {
    const remainingMin = Math.ceil((minIntervalMs - elapsedMs) / 60000)
    return { rotate: false, blockedByCooldown: true, cooldownRemainingMin: remainingMin }
  }

  const byTrajectories = account.trajectories_count >= config.applet_rotate_trajectories
  const byAge =
    createdMs > 0 && nowMs - createdMs >= Math.max(1, config.applet_rotate_hours) * 60 * 60 * 1000

  return { rotate: byTrajectories || byAge || !account.applet_id, blockedByCooldown: false, cooldownRemainingMin: 0 }
}

export interface EvaluateGuardInput {
  route: ParsedModelRoute
  auth: AuthResolution
  config: BuildGuardConfig
  accounts: BuildAccountState[]
  hasClientTools: boolean
  contextBytes: number
  nowMs: number
  randomUnit?: () => number
}

export function evaluateBuildGuard(input: EvaluateGuardInput): GuardDecision {
  const { route, auth, config, accounts, hasClientTools, contextBytes, nowMs } = input
  const rand = input.randomUnit ?? Math.random

  const authCheck = checkRouteAuthorization(route, auth, config)
  if (!authCheck.ok) {
    return {
      allowed: false,
      status: authCheck.status,
      code: authCheck.code,
      message: authCheck.message,
      eventKind: 'auth',
      eventSeverity: 'warn',
    }
  }

  if (route.profile === 'playground') {
    return { allowed: true }
  }

  // Profile guard: Safe Chat tool policy
  let stripClientTools = false
  if (route.profile === 'safe_chat' && hasClientTools) {
    if (config.safe_chat_tool_policy === 'reject') {
      return {
        allowed: false,
        status: 400,
        code: 'safe_chat_tools_blocked',
        message:
          'Safe Chat (-build) blocks client tool definitions to minimize ban risk. Switch to -build-agent (or /build/agent/v1) for coding agents, or set Safe Chat tool policy to "strip".',
        eventKind: 'profile',
        eventSeverity: 'warn',
      }
    }
    stripClientTools = true
  }

  // Context size guard
  const maxKb =
    route.profile === 'coding_agent' ? config.max_context_kb_agent : config.max_context_kb_safe_chat
  const contextKb = Math.ceil(contextBytes / 1024)
  if (maxKb > 0 && contextKb > maxKb) {
    return {
      allowed: false,
      status: 413,
      code: 'build_context_limit_exceeded',
      message: `Context size (${contextKb} KB) exceeds Build ${route.profile === 'coding_agent' ? 'Coding Agent' : 'Safe Chat'} limit (${maxKb} KB). Compact your conversation or route large payloads to Playground.`,
      eventKind: 'profile',
      eventSeverity: 'warn',
    }
  }

  // Account eligibility: explicit opt-in, active, not quarantined, and permitted by key binding
  const allowedIds = auth.keyRecord?.allowed_accounts ?? []
  const optInAccounts = accounts.filter(
    (a) =>
      a.build_enabled &&
      a.account_enabled &&
      a.account_state === 'ready' &&
      (allowedIds.length === 0 || allowedIds.includes(a.account_id)),
  )

  if (optInAccounts.length === 0) {
    return {
      allowed: false,
      status: 503,
      code: 'no_build_accounts_enabled',
      message:
        'No opt-in Build accounts are currently enabled for this key. Enable "Allow Build" on at least one account in Build -> Accounts & Applets.',
      eventKind: 'quota',
      eventSeverity: 'warn',
    }
  }

  const healthyAccounts = optInAccounts.filter((a) => !a.quarantined)
  if (healthyAccounts.length === 0) {
    return {
      allowed: false,
      status: 503,
      code: 'all_build_accounts_quarantined',
      message:
        'All opt-in Build accounts are currently in quarantine. Review the Build Security Log and clear quarantine manually after checking account health.',
      eventKind: 'quarantine',
      eventSeverity: 'error',
    }
  }

  // Pick account with lowest daily usage that passes hourly, daily, and 5m burst caps
  const sorted = [...healthyAccounts].sort((a, b) => a.requests_today - b.requests_today)
  let quotaReason = ''
  let bestAccount: BuildAccountState | null = null
  let bestWaitMs = Number.POSITIVE_INFINITY

  for (const acc of sorted) {
    const win = countAccountWindows(acc, nowMs)
    if (win.lastHour >= config.hourly_limit_per_account) {
      quotaReason = `Account ${acc.label} reached hourly Build cap (${win.lastHour}/${config.hourly_limit_per_account}).`
      continue
    }
    if (win.today >= config.daily_limit_per_account) {
      quotaReason = `Account ${acc.label} reached daily Build cap (${win.today}/${config.daily_limit_per_account}).`
      continue
    }
    if (route.profile === 'coding_agent' && win.last5mSteps >= config.agent_max_steps_per_5m) {
      quotaReason = `Account ${acc.label} reached Coding Agent 5-minute burst limit (${win.last5mSteps}/${config.agent_max_steps_per_5m} steps).`
      continue
    }

    const lastMs = acc.last_build_request_at ? Date.parse(acc.last_build_request_at) : 0
    const nextReadyMs = acc.next_ready_at ? Date.parse(acc.next_ready_at) : 0
    const requiredDelayMs =
      (config.min_delay_sec + Math.round(Math.max(0, Math.min(1, rand())) * config.jitter_sec)) * 1000
    const earliestByLast = lastMs > 0 ? lastMs + requiredDelayMs : 0
    const earliestMs = Math.max(earliestByLast, nextReadyMs)
    const waitMs = Math.max(0, earliestMs - nowMs)

    if (waitMs < bestWaitMs) {
      bestWaitMs = waitMs
      bestAccount = acc
    }
    if (waitMs === 0) break
  }

  if (!bestAccount) {
    return {
      allowed: false,
      status: 429,
      code: 'build_quota_exceeded',
      message: quotaReason || 'All Build accounts reached their safety quota limits.',
      eventKind: 'quota',
      eventSeverity: 'warn',
    }
  }

  const rotation = shouldRotateAppletForAccount(bestAccount, config, nowMs)
  const rotatedTitle = rotation.rotate ? pickNaturalAppletTitle(bestAccount.applet_title) : undefined

  return {
    allowed: true,
    accountId: bestAccount.account_id,
    accountLabel: bestAccount.label,
    waitMs: bestWaitMs,
    stripClientTools,
    shouldRotateApplet: rotation.rotate,
    rotatedAppletTitle: rotatedTitle,
    eventKind: bestWaitMs > 0 ? 'pacing' : rotation.rotate ? 'applet' : 'profile',
    eventSeverity: 'info',
  }
}

export function evaluateCircuitBreaker(
  account: BuildAccountState,
  config: BuildGuardConfig,
  failureKind: 'http_403' | 'verification_required' | 'malformed_function_call' | 'waa_error',
): { shouldQuarantine: boolean; reason: string; nextFailures: number } {
  const nextFailures = account.consecutive_failures + 1
  if (failureKind === 'verification_required') {
    return {
      shouldQuarantine: true,
      reason: 'Google verification prompt detected on Build channel',
      nextFailures,
    }
  }
  if (failureKind === 'http_403' && config.auto_quarantine_on_403) {
    return {
      shouldQuarantine: true,
      reason: 'Upstream HTTP 403 / permission denied on CodeAssistantOffline',
      nextFailures,
    }
  }
  if (
    (failureKind === 'malformed_function_call' || failureKind === 'waa_error') &&
    nextFailures >= Math.max(1, config.auto_quarantine_malformed_threshold)
  ) {
    return {
      shouldQuarantine: true,
      reason: `Repeated ${failureKind} failures (${nextFailures}/${config.auto_quarantine_malformed_threshold})`,
      nextFailures,
    }
  }
  return { shouldQuarantine: false, reason: '', nextFailures }
}

export function validateBuildConfigPatch(
  current: BuildGuardConfig,
  patch: Partial<BuildGuardConfig>,
): { ok: true; config: BuildGuardConfig } | { ok: false; message: string } {
  const next: BuildGuardConfig = { ...current }

  if (patch.preset !== undefined) {
    if (patch.preset !== 'maximum' && patch.preset !== 'balanced' && patch.preset !== 'custom') {
      return { ok: false, message: 'Invalid Build safety preset.' }
    }
    next.preset = patch.preset
    if (patch.preset === 'maximum' || patch.preset === 'balanced') {
      Object.assign(next, BUILD_PRESETS[patch.preset])
    }
  }

  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (typeof patch.strict_isolation === 'boolean') next.strict_isolation = patch.strict_isolation
  if (typeof patch.auto_quarantine_on_403 === 'boolean') {
    next.auto_quarantine_on_403 = patch.auto_quarantine_on_403
  }
  if (patch.safe_chat_tool_policy !== undefined) {
    if (patch.safe_chat_tool_policy !== 'reject' && patch.safe_chat_tool_policy !== 'strip') {
      return { ok: false, message: 'safe_chat_tool_policy must be "reject" or "strip".' }
    }
    next.safe_chat_tool_policy = patch.safe_chat_tool_policy
  }

  const intFields: {
    key: keyof Pick<
      BuildGuardConfig,
      | 'min_delay_sec'
      | 'jitter_sec'
      | 'hourly_limit_per_account'
      | 'daily_limit_per_account'
      | 'applet_rotate_trajectories'
      | 'applet_rotate_hours'
      | 'min_applet_create_interval_minutes'
      | 'agent_max_steps_per_5m'
      | 'max_context_kb_safe_chat'
      | 'max_context_kb_agent'
      | 'auto_quarantine_malformed_threshold'
    >
    min: number
    max: number
  }[] = [
    { key: 'min_delay_sec', min: 10, max: 300 },
    { key: 'jitter_sec', min: 0, max: 300 },
    { key: 'hourly_limit_per_account', min: 1, max: 200 },
    { key: 'daily_limit_per_account', min: 1, max: 1000 },
    { key: 'applet_rotate_trajectories', min: 1, max: 200 },
    { key: 'applet_rotate_hours', min: 1, max: 720 },
    { key: 'min_applet_create_interval_minutes', min: 60, max: 1440 },
    { key: 'agent_max_steps_per_5m', min: 1, max: 60 },
    { key: 'max_context_kb_safe_chat', min: 16, max: 2048 },
    { key: 'max_context_kb_agent', min: 16, max: 4096 },
    { key: 'auto_quarantine_malformed_threshold', min: 1, max: 20 },
  ]

  for (const field of intFields) {
    const raw = patch[field.key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { ok: false, message: `${field.key} must be an integer.` }
    }
    if (raw < field.min || raw > field.max) {
      return { ok: false, message: `${field.key} must be between ${field.min} and ${field.max}.` }
    }
    next[field.key] = raw
  }

  if (next.daily_limit_per_account < next.hourly_limit_per_account) {
    return {
      ok: false,
      message: 'Daily Build limit per account must be greater than or equal to the hourly limit.',
    }
  }

  return { ok: true, config: next }
}
