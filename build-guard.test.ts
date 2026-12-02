import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDefaultBuildConfig,
  evaluateBuildGuard,
  evaluateCircuitBreaker,
  filterVisibleModelsForClient,
  generateBuildKeySecret,
  maskApiKey,
  normalizeAgentToolMode,
  parseModelAndRoute,
  pickNaturalAppletTitle,
  resolveApiKeyAuth,
  shouldRotateAppletForAccount,
  validateAgentToolMode,
  validateBuildConfigPatch,
  validateMcpBridgeUrl,
  type BuildAccountState,
  type BuildApiKey,
  type SimpleModel,
} from './build-guard.ts'

const sampleModels: SimpleModel[] = [
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', methods: ['generateContent', 'countTokens'] },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', methods: ['generateContent', 'countTokens'] },
  {
    id: 'imagen-3.0-generate-002',
    name: 'Imagen 3',
    methods: ['predict'],
    capabilities: { image_generation: true },
  },
]

function makeAccount(overrides: Partial<BuildAccountState> = {}): BuildAccountState {
  return {
    account_id: 'acc-1',
    label: 'builder@example.com',
    account_enabled: true,
    account_state: 'ready',
    build_enabled: true,
    build_only: false,
    quarantined: false,
    quarantine_reason: '',
    requests_last_hour: 0,
    requests_today: 0,
    steps_last_5m: 0,
    consecutive_failures: 0,
    applet_id: 'applet-1',
    applet_title: 'Workspace Notes',
    applet_created_at: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    trajectories_count: 2,
    request_timestamps_ms: [],
    agent_step_timestamps_ms: [],
    ...overrides,
  }
}

function makeKey(overrides: Partial<BuildApiKey> = {}): BuildApiKey {
  return {
    id: 'key-1',
    name: 'OpenCode Hybrid',
    key: generateBuildKeySecret(),
    scope: 'hybrid',
    allow_coding_agent: true,
    agent_tool_mode: 'ask_question',
    allow_web_search: true,
    enabled: true,
    allowed_accounts: [],
    created_at: new Date().toISOString(),
    requests_today: 0,
    ...overrides,
  }
}

test('parseModelAndRoute resolves playground, -build, -build-agent, thinking suffixes, and URL prefixes', () => {
  const regular = parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro(high)')
  assert.equal(regular.profile, 'playground')
  assert.equal(regular.baseModel, 'gemini-2.5-pro')
  assert.equal(regular.thinkingSuffix, '(high)')

  const safeChat = parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build(medium)')
  assert.equal(safeChat.profile, 'safe_chat')
  assert.equal(safeChat.baseModel, 'gemini-2.5-pro')
  assert.equal(safeChat.thinkingSuffix, '(medium)')
  assert.equal(safeChat.viaSuffix, 'build')

  const agent = parseModelAndRoute('/v1/chat/completions', 'models/gemini-2.5-pro-build-agent(high)')
  assert.equal(agent.profile, 'coding_agent')
  assert.equal(agent.baseModel, 'gemini-2.5-pro')
  assert.equal(agent.thinkingSuffix, '(high)')
  assert.equal(agent.viaSuffix, 'build_agent')

  const prefixSafe = parseModelAndRoute('/build/v1/chat/completions', 'gemini-2.5-pro')
  assert.equal(prefixSafe.profile, 'safe_chat')
  assert.equal(prefixSafe.viaPrefix, 'build_safe')
  assert.equal(prefixSafe.strippedPathname, '/v1/chat/completions')

  const prefixAgent = parseModelAndRoute('/build/agent/v1beta/models', 'gemini-2.5-flash')
  assert.equal(prefixAgent.profile, 'coding_agent')
  assert.equal(prefixAgent.viaPrefix, 'build_agent')
  assert.equal(prefixAgent.strippedPathname, '/v1beta/models')
})

test('resolveApiKeyAuth & filterVisibleModelsForClient enforce standard, hybrid, and build_only scopes', () => {
  const cfg = { ...createDefaultBuildConfig(), enabled: true, strict_isolation: true }
  const hybridKey = makeKey({ scope: 'hybrid', allow_coding_agent: true })
  const safeBuildOnly = makeKey({ id: 'key-2', name: 'Safe Only', scope: 'build_only', allow_coding_agent: false })

  const stdAuth = resolveApiKeyAuth(['std-secret'], 'std-secret', [hybridKey, safeBuildOnly])
  assert.equal(stdAuth.ok, true)
  assert.equal(stdAuth.keyKind, 'standard')

  // Standard key sees only Playground models when strict isolation is active
  const stdModels = filterVisibleModelsForClient(sampleModels, stdAuth, '/v1/models', cfg)
  assert.deepEqual(
    stdModels.map((m) => m.id),
    ['gemini-2.5-pro', 'gemini-2.5-flash', 'imagen-3.0-generate-002'],
  )

  // Hybrid key on /v1/models sees Playground + -build + -build-agent
  const hybridAuth = resolveApiKeyAuth([hybridKey.key], 'std-secret', [hybridKey, safeBuildOnly])
  assert.equal(hybridAuth.ok, true)
  assert.equal(hybridAuth.keyKind, 'hybrid')
  const hybridModels = filterVisibleModelsForClient(sampleModels, hybridAuth, '/v1/models', cfg)
  assert.deepEqual(
    hybridModels.map((m) => m.id),
    [
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'imagen-3.0-generate-002',
      'gemini-2.5-pro-build',
      'gemini-2.5-pro-build-agent',
      'gemini-2.5-flash-build',
      'gemini-2.5-flash-build-agent',
    ],
  )

  // Hybrid key on /build/v1/models sees clean base IDs without suffixes (excluding Imagen)
  const prefixModels = filterVisibleModelsForClient(sampleModels, hybridAuth, '/build/v1/models', cfg)
  assert.deepEqual(
    prefixModels.map((m) => m.id),
    ['gemini-2.5-pro', 'gemini-2.5-flash'],
  )

  // Build-only key without coding agent sees only -build on /v1/models
  const buildOnlyAuth = resolveApiKeyAuth([safeBuildOnly.key], 'std-secret', [hybridKey, safeBuildOnly])
  const buildOnlyModels = filterVisibleModelsForClient(sampleModels, buildOnlyAuth, '/v1/models', cfg)
  assert.deepEqual(
    buildOnlyModels.map((m) => m.id),
    ['gemini-2.5-pro-build', 'gemini-2.5-flash-build'],
  )
})

test('evaluateBuildGuard enforces opt-in, safe_chat tool policy, coding_agent permissions, quotas, and pacing', () => {
  const nowMs = Date.now()
  const cfg = { ...createDefaultBuildConfig(), enabled: true }
  const hybridSafeOnly = makeKey({ scope: 'hybrid', allow_coding_agent: false })
  const hybridAgent = makeKey({ id: 'key-agent', scope: 'hybrid', allow_coding_agent: true })

  // 1. Safe-only key blocked from -build-agent
  const blockedAgent = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build-agent'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridSafeOnly },
    config: cfg,
    accounts: [makeAccount()],
    hasClientTools: true,
    contextBytes: 4096,
    nowMs,
  })
  assert.equal(blockedAgent.allowed, false)
  assert.equal(blockedAgent.code, 'coding_agent_not_allowed')

  // 2. Safe Chat strips tools by default in unified Maximum Protection preset
  const strippedDefault = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridAgent },
    config: cfg,
    accounts: [makeAccount()],
    hasClientTools: true,
    contextBytes: 4096,
    nowMs,
  })
  assert.equal(strippedDefault.allowed, true)
  assert.equal(strippedDefault.stripClientTools, true)

  // 3. Safe Chat rejects tools when policy is explicitly set to "reject"
  const blockedTools = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridAgent },
    config: { ...cfg, safe_chat_tool_policy: 'reject' },
    accounts: [makeAccount()],
    hasClientTools: true,
    contextBytes: 4096,
    nowMs,
  })
  assert.equal(blockedTools.allowed, false)
  assert.equal(blockedTools.code, 'safe_chat_tools_blocked')

  // 4. Rejects if no account has manual build_enabled opt-in
  const noOptIn = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridAgent },
    config: cfg,
    accounts: [makeAccount({ build_enabled: false })],
    hasClientTools: false,
    contextBytes: 4096,
    nowMs,
  })
  assert.equal(noOptIn.allowed, false)
  assert.equal(noOptIn.code, 'no_build_accounts_enabled')

  // 5. Enforces Coding Agent 5-minute burst cap
  const burstLimited = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build-agent'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridAgent },
    config: cfg,
    accounts: [makeAccount({ steps_last_5m: 6 })],
    hasClientTools: true,
    contextBytes: 4096,
    nowMs,
  })
  assert.equal(burstLimited.allowed, false)
  assert.equal(burstLimited.status, 429)

  // 6. Calculates deterministic pacing + jitter delay
  const paced = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridAgent },
    config: cfg,
    accounts: [makeAccount({ last_build_request_at: new Date(nowMs - 5000).toISOString() })],
    hasClientTools: false,
    contextBytes: 4096,
    nowMs,
    randomUnit: () => 0.5,
  })
  assert.equal(paced.allowed, true)
  // min_delay_sec (25) + round(0.5 * 20) (10) = 35s -> 35s - 5s = 30000ms
  assert.equal(paced.waitMs, 30000)
})

test('applet rotation respects minimum creation interval cooldown and circuit breaker quarantines on 403', () => {
  const nowMs = Date.now()
  const cfg = createDefaultBuildConfig()

  const recentApplet = makeAccount({
    applet_created_at: new Date(nowMs - 30 * 60 * 1000).toISOString(),
    trajectories_count: 50,
  })
  const blocked = shouldRotateAppletForAccount(recentApplet, cfg, nowMs)
  assert.equal(blocked.rotate, false)
  assert.equal(blocked.blockedByCooldown, true)
  assert.ok(blocked.cooldownRemainingMin >= 29)

  const oldApplet = makeAccount({
    applet_created_at: new Date(nowMs - 90 * 60 * 1000).toISOString(),
    trajectories_count: 25,
  })
  const ready = shouldRotateAppletForAccount(oldApplet, cfg, nowMs)
  assert.equal(ready.rotate, true)
  assert.equal(ready.blockedByCooldown, false)

  const cb403 = evaluateCircuitBreaker(oldApplet, cfg, 'http_403')
  assert.equal(cb403.shouldQuarantine, true)

  const cbMalformed1 = evaluateCircuitBreaker(oldApplet, cfg, 'malformed_function_call')
  assert.equal(cbMalformed1.shouldQuarantine, false)
  const cbMalformed2 = evaluateCircuitBreaker(
    makeAccount({ consecutive_failures: 1 }),
    cfg,
    'malformed_function_call',
  )
  assert.equal(cbMalformed2.shouldQuarantine, true)

  const nextTitle = pickNaturalAppletTitle('Workspace Notes', 0)
  assert.notEqual(nextTitle, 'Workspace Notes')
  assert.ok(maskApiKey('bld_1234567890abcdef123456').startsWith('bld_1234'))
})

test('validateBuildConfigPatch rejects invalid ranges and inconsistent daily/hourly limits', () => {
  const base = createDefaultBuildConfig()
  const bad = validateBuildConfigPatch(base, { hourly_limit_per_account: 50, daily_limit_per_account: 20 })
  assert.equal(bad.ok, false)

  const good = validateBuildConfigPatch(base, { preset: 'balanced', enabled: true })
  assert.equal(good.ok, true)
  if (good.ok) {
    assert.equal(good.config.hourly_limit_per_account, 20)
    assert.equal(good.config.safe_chat_tool_policy, 'strip')
  }
})

test('Standby mode strictly blocks all bld_ keys and -build / -build-agent routes', () => {
  const standby = createDefaultBuildConfig()
  assert.equal(standby.enabled, false)

  const hybridKey = makeKey({ scope: 'hybrid', allow_coding_agent: true })
  const buildOnlyKey = makeKey({ id: 'key-build', scope: 'build_only', allow_coding_agent: true })

  // Both Hybrid and Build-only keys are rejected in Standby
  const hybridAuth = resolveApiKeyAuth([hybridKey.key], 'std-secret', [hybridKey, buildOnlyKey], false)
  assert.equal(hybridAuth.ok, false)
  assert.equal(hybridAuth.status, 403)
  assert.equal(hybridAuth.code, 'build_mode_disabled')

  const buildAuth = resolveApiKeyAuth([buildOnlyKey.key], 'std-secret', [hybridKey, buildOnlyKey], false)
  assert.equal(buildAuth.ok, false)
  assert.equal(buildAuth.status, 403)
  assert.equal(buildAuth.code, 'build_mode_disabled')

  // Standard key works for Playground but is blocked on -build-agent in Standby
  const stdAuth = resolveApiKeyAuth(['std-secret'], 'std-secret', [hybridKey, buildOnlyKey], false)
  assert.equal(stdAuth.ok, true)

  const blockedInStandby = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro-build-agent'),
    auth: stdAuth,
    config: standby,
    accounts: [makeAccount()],
    hasClientTools: true,
    contextBytes: 1024,
    nowMs: Date.now(),
  })
  assert.equal(blockedInStandby.allowed, false)
  assert.equal(blockedInStandby.status, 403)
  assert.equal(blockedInStandby.code, 'build_mode_disabled')

  // Even a regular Playground model with a Hybrid key is blocked by guard if standby is active
  const hybridBlockedOnPlayground = evaluateBuildGuard({
    route: parseModelAndRoute('/v1/chat/completions', 'gemini-2.5-pro'),
    auth: { ok: true, keyKind: 'hybrid', keyRecord: hybridKey },
    config: standby,
    accounts: [makeAccount()],
    hasClientTools: false,
    contextBytes: 1024,
    nowMs: Date.now(),
  })
  assert.equal(hybridBlockedOnPlayground.allowed, false)
  assert.equal(hybridBlockedOnPlayground.code, 'build_mode_disabled')
})

test('validateAgentToolMode and validateMcpBridgeUrl enforce safe modes and public HTTPS tunnel URLs', () => {
  assert.equal(normalizeAgentToolMode(undefined), 'ask_question')
  assert.equal(normalizeAgentToolMode(''), 'ask_question')
  assert.equal(normalizeAgentToolMode('text_protocol'), 'text_protocol')
  assert.equal(normalizeAgentToolMode('mcp_tunnel'), 'mcp_tunnel')

  const validXml = validateAgentToolMode('text_protocol')
  assert.equal(validXml.ok, true)
  if (validXml.ok) assert.equal(validXml.mode, 'text_protocol')

  const invalidMode = validateAgentToolMode('invalid_mode')
  assert.equal(invalidMode.ok, false)

  const okUrl = validateMcpBridgeUrl('https://bridge.example.com/')
  assert.equal(okUrl.ok, true)
  if (okUrl.ok) assert.equal(okUrl.url, 'https://bridge.example.com')

  const emptyUrl = validateMcpBridgeUrl('')
  assert.equal(emptyUrl.ok, true)
  if (emptyUrl.ok) assert.equal(emptyUrl.url, '')

  for (const bad of [
    'http://bridge.example.com',
    'https://localhost:8443',
    'https://mybox.local/bridge',
    'https://127.0.0.1:2048',
    'https://10.0.0.5',
    'https://192.168.1.20',
    'https://172.16.0.1',
    'https://user:pass@bridge.example.com',
    'not-a-url',
  ]) {
    const res = validateMcpBridgeUrl(bad)
    assert.equal(res.ok, false, `expected ${bad} to be rejected`)
  }
})


