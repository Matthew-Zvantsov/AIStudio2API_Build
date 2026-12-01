import type { BuildApiKey, Model } from '../types'

export type BuildClientId =
  | 'opencode'
  | 'claude-code'
  | 'codex'
  | 'cherry-studio'
  | 'sillytavern'
  | 'curl'

export type BuildModelSelectionMode = 'all_allowed' | 'single_base'

export type BuildDefaultProfile = 'playground' | 'safe_chat' | 'coding_agent'

export interface FilterModelsForKeyScopeOptions {
  models: readonly Model[]
  key: BuildApiKey | null
  buildSafeEnabled: boolean
  strictIsolation: boolean
}

export interface GenerateBuildClientSnippetOptions {
  clientId: BuildClientId
  origin: string
  key: BuildApiKey | null
  baseModelId: string
  catalogModels: readonly Model[]
  modelSelectionMode?: BuildModelSelectionMode
  defaultProfile?: BuildDefaultProfile
  buildSafeEnabled?: boolean
  strictIsolation?: boolean
}

export interface GeneratedBuildSnippet {
  filename: string
  language: string
  title: string
  subtitle: string
  code: string
  defaultModelId: string
  includedModelIds: string[]
}

export function isBuildChatModelId(id: string): boolean {
  return id.endsWith('-build') || id.endsWith('-build-agent')
}

export function isCodingAgentModelId(id: string): boolean {
  return id.endsWith('-build-agent')
}

export function stripBuildSuffix(id: string): string {
  if (id.endsWith('-build-agent')) return id.slice(0, -'-build-agent'.length)
  if (id.endsWith('-build')) return id.slice(0, -'-build'.length)
  return id
}

export function allowedProfilesForKey(key: BuildApiKey | null): BuildDefaultProfile[] {
  if (key === null) return ['playground']
  if (key.scope === 'build_only') {
    return key.allow_coding_agent ? ['safe_chat', 'coding_agent'] : ['safe_chat']
  }
  return key.allow_coding_agent
    ? ['playground', 'safe_chat', 'coding_agent']
    : ['playground', 'safe_chat']
}

export function resolveProfileModelId(baseModelId: string, profile: BuildDefaultProfile): string {
  const base = stripBuildSuffix(baseModelId.trim() || 'gemini-2.5-pro')
  if (profile === 'coding_agent') return `${base}-build-agent`
  if (profile === 'safe_chat') return `${base}-build`
  return base
}

export function filterModelsForKeyScope(options: FilterModelsForKeyScopeOptions): Model[] {
  const { models, key, buildSafeEnabled, strictIsolation } = options

  if (key === null) {
    if (!buildSafeEnabled || strictIsolation) {
      return models.filter((model) => !isBuildChatModelId(model.id))
    }
    return [...models]
  }

  // Strict Standby lockdown: no bld_ key (Hybrid or Build-only) may access any route when Build Safe Mode is off.
  if (!buildSafeEnabled || !key.enabled) {
    return []
  }

  if (key.scope === 'build_only') {
    return models.filter((model) => {
      if (!isBuildChatModelId(model.id)) return false
      if (isCodingAgentModelId(model.id) && !key.allow_coding_agent) return false
      return true
    })
  }

  // Hybrid key when Build Safe Mode is Active: Playground + -build (+ -build-agent if enabled)
  return models.filter((model) => {
    if (isCodingAgentModelId(model.id) && !key.allow_coding_agent) return false
    return true
  })
}

function isChatCapable(model: Model): boolean {
  const methods = Array.isArray(model.methods) ? model.methods : []
  if (methods.length === 0) return true
  return methods.includes('generateContent')
}

export function extractBaseChatModels(models: readonly Model[]): Model[] {
  const seen = new Set<string>()
  const result: Model[] = []
  for (const model of models) {
    if (isBuildChatModelId(model.id)) continue
    if (!isChatCapable(model)) continue
    if (seen.has(model.id)) continue
    seen.add(model.id)
    result.push(model)
  }
  return result
}

function modelLimits(
  id: string,
  byId: ReadonlyMap<string, Model>,
): { context: number; output: number } {
  const direct = byId.get(id) ?? byId.get(stripBuildSuffix(id))
  return {
    context: direct?.input_token_limit ?? 1_048_576,
    output: direct?.output_token_limit ?? 65_536,
  }
}

function modelDisplayName(id: string, byId: ReadonlyMap<string, Model>): string {
  const direct = byId.get(id)
  if (direct?.name) return direct.name
  const baseId = stripBuildSuffix(id)
  const baseName = byId.get(baseId)?.name ?? baseId
  if (id.endsWith('-build-agent')) return `${baseName} (Build Coding Agent)`
  if (id.endsWith('-build')) return `${baseName} (Build Safe Chat)`
  return baseName
}

function defaultProfileForKey(
  key: BuildApiKey | null,
  requested?: BuildDefaultProfile,
): BuildDefaultProfile {
  const allowed = allowedProfilesForKey(key)
  if (requested && allowed.includes(requested)) return requested
  if (key === null) return 'playground'
  if (key.allow_coding_agent) return 'coding_agent'
  return 'safe_chat'
}

function buildSingleBaseModelIds(baseId: string, key: BuildApiKey | null): string[] {
  const allowed = allowedProfilesForKey(key)
  return allowed.map((profile) => resolveProfileModelId(baseId, profile))
}

function resolveOpenCodeModelEntries(
  options: GenerateBuildClientSnippetOptions,
  baseId: string,
  defaultModelId: string,
): { id: string; name: string; limit: { context: number; output: number } }[] {
  const {
    key,
    catalogModels,
    modelSelectionMode = 'all_allowed',
    buildSafeEnabled = true,
    strictIsolation = true,
  } = options
  const byId = new Map(catalogModels.map((model) => [model.id, model]))
  const chatCatalog = catalogModels.filter(isChatCapable)

  let ids: string[]
  if (modelSelectionMode === 'single_base') {
    ids = buildSingleBaseModelIds(baseId, key)
  } else {
    const scoped = filterModelsForKeyScope({
      models: chatCatalog,
      key,
      buildSafeEnabled,
      strictIsolation,
    })
    ids = scoped.map((model) => model.id)
    if (ids.length === 0 && buildSafeEnabled) {
      ids = buildSingleBaseModelIds(baseId, key)
    }
  }

  if (buildSafeEnabled && !ids.includes(defaultModelId)) {
    ids = [defaultModelId, ...ids]
  }

  const deduped = [...new Set(ids)]
  return deduped.map((id) => ({
    id,
    name: modelDisplayName(id, byId),
    limit: modelLimits(id, byId),
  }))
}

export function generateBuildClientSnippet(
  options: GenerateBuildClientSnippetOptions,
): GeneratedBuildSnippet {
  const origin = options.origin.replace(/\/+$/, '')
  const apiKey = options.key?.key || 'bld_your_api_key_here'
  const baseId = stripBuildSuffix(options.baseModelId.trim() || 'gemini-2.5-pro')
  const effectiveProfile = defaultProfileForKey(options.key, options.defaultProfile)
  const defaultModelId = resolveProfileModelId(baseId, effectiveProfile)
  const byId = new Map(options.catalogModels.map((model) => [model.id, model]))
  const activeLimits = modelLimits(defaultModelId, byId)
  const isHybrid = options.key?.scope === 'hybrid'
  const mode = options.modelSelectionMode ?? 'all_allowed'

  if (options.clientId === 'opencode') {
    const entries = resolveOpenCodeModelEntries(options, baseId, defaultModelId)
    const modelsMap = Object.fromEntries(
      entries.map((entry) => [
        entry.id,
        {
          name: entry.name,
          limit: entry.limit,
        },
      ]),
    )
    const payload = {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        aistudio2api: {
          npm: '@ai-sdk/openai-compatible',
          name: 'AIStudio2API',
          options: {
            baseURL: `${origin}/v1`,
            apiKey,
          },
          models: modelsMap,
        },
      },
      model: `aistudio2api/${defaultModelId}`,
    }

    return {
      filename: '~/.config/opencode/opencode.json',
      language: 'json',
      title: 'OpenCode',
      subtitle:
        mode === 'all_allowed'
          ? `${entries.length} allowed models · default ${defaultModelId}`
          : `Single base model (${entries.length} variants) · default ${defaultModelId}`,
      code: JSON.stringify(payload, null, 2),
      defaultModelId,
      includedModelIds: entries.map((entry) => entry.id),
    }
  }

  if (options.clientId === 'claude-code') {
    const fastModelId = isHybrid ? baseId : resolveProfileModelId(baseId, 'safe_chat')
    const payload = {
      env: {
        ANTHROPIC_BASE_URL: origin,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_MODEL: defaultModelId,
        ANTHROPIC_DEFAULT_OPUS_MODEL: defaultModelId,
        ANTHROPIC_DEFAULT_SONNET_MODEL: defaultModelId,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: fastModelId,
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(activeLimits.context),
      },
    }
    return {
      filename: '~/.claude/settings.json',
      language: 'json',
      title: 'Claude Code',
      subtitle: isHybrid
        ? `Hybrid key: default ${defaultModelId}, Haiku routed to ${fastModelId}`
        : `Anthropic Messages bridge · default ${defaultModelId}`,
      code: JSON.stringify(payload, null, 2),
      defaultModelId,
      includedModelIds: [...new Set([defaultModelId, fastModelId])],
    }
  }

  if (options.clientId === 'codex') {
    const lines = [
      `model = "${defaultModelId}"`,
      'model_provider = "aistudio2api"',
      `model_context_window = ${activeLimits.context}`,
      '',
      '[model_providers.aistudio2api]',
      'name = "AIStudio2API"',
      `base_url = "${origin}/v1"`,
      'env_key = "AISTUDIO2API_KEY"',
      'wire_api = "responses"',
      '',
      `# Export before running codex:`,
      `# export AISTUDIO2API_KEY="${apiKey}"`,
    ]
    if (isHybrid) {
      lines.push(
        `# Hybrid switching: use "${baseId}" (Playground), "${baseId}-build" (Safe Chat)${
          options.key?.allow_coding_agent ? `, or "${baseId}-build-agent" (Coding Agent)` : ''
        }`,
      )
    }
    return {
      filename: '~/.codex/config.toml',
      language: 'ini',
      title: 'Codex CLI',
      subtitle: `OpenAI Responses API · default ${defaultModelId}`,
      code: lines.join('\n'),
      defaultModelId,
      includedModelIds: [defaultModelId],
    }
  }

  if (options.clientId === 'cherry-studio') {
    const entries = resolveOpenCodeModelEntries(options, baseId, defaultModelId)
    const lines = [
      `Provider Type: OpenAI Compatible`,
      `API Host:      ${origin}/v1`,
      `API Key:       ${apiKey}`,
      `Default Model: ${defaultModelId}`,
      `Models (${entries.length}):  ${entries.map((entry) => entry.id).join(', ')}`,
    ]
    return {
      filename: 'Cherry Studio Provider Settings',
      language: 'text',
      title: 'Cherry Studio',
      subtitle: `OpenAI Compatible · ${entries.length} allowed models`,
      code: lines.join('\n'),
      defaultModelId,
      includedModelIds: entries.map((entry) => entry.id),
    }
  }

  if (options.clientId === 'sillytavern') {
    const lines = [
      'API:               Chat Completion',
      'Source:            OpenAI Compatible (Custom)',
      `Custom Endpoint:   ${origin}/v1`,
      `API Key:           ${apiKey}`,
      `Custom Model ID:   ${defaultModelId}`,
    ]
    if (isHybrid) {
      lines.push(
        `Available Tiers:   ${baseId} (Playground) | ${baseId}-build (Build Safe Chat)${
          options.key?.allow_coding_agent ? ` | ${baseId}-build-agent (Coding Agent)` : ''
        }`,
      )
    }
    return {
      filename: 'SillyTavern Chat Completion Settings',
      language: 'text',
      title: 'SillyTavern',
      subtitle: `Chat Completion · default ${defaultModelId}`,
      code: lines.join('\n'),
      defaultModelId,
      includedModelIds: [defaultModelId],
    }
  }

  const curlLines = [
    `curl -sS "${origin}/v1/chat/completions" \\`,
    `  -H "Authorization: Bearer ${apiKey}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{`,
    `    "model": "${defaultModelId}",`,
    `    "messages": [{ "role": "user", "content": "Reply with OK" }]`,
    `  }'`,
  ]
  if (isHybrid) {
    curlLines.unshift(
      `# Hybrid key routes: "${baseId}" (Playground) · "${baseId}-build" (Safe Chat)${
        options.key?.allow_coding_agent ? ` · "${baseId}-build-agent" (Coding Agent)` : ''
      }`,
    )
  }

  return {
    filename: 'curl',
    language: 'bash',
    title: 'cURL',
    subtitle: `Direct OpenAI Chat Completions · ${defaultModelId}`,
    code: curlLines.join('\n'),
    defaultModelId,
    includedModelIds: [defaultModelId],
  }
}
