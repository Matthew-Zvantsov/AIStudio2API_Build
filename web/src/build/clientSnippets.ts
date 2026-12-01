import type { BuildApiKey, Model } from '@/types'

export type BuildClientId =
  | 'opencode'
  | 'opendevin'
  | 'claude-code'
  | 'codex'
  | 'cherry-studio'
  | 'curl'

export type BuildAddressingMode = 'unified_suffix' | 'dedicated_prefix'

export interface BuildBaseModelOption {
  id: string
  name: string
}

export interface BuildClientDefinition {
  id: BuildClientId
  label: string
  protocol: string
  description: string
  defaultAgentProfile: boolean
}

export interface GeneratedClientSnippet {
  title: string
  filename: string
  language: 'json' | 'bash' | 'toml' | 'text'
  baseUrl: string
  modelId: string
  note: string
  code: string
}

export const MISSING_BASE_MODEL_PLACEHOLDER = '<START_SERVICE_TO_SELECT_MODEL>'

export const DEFAULT_BUILD_BASE_MODELS: readonly BuildBaseModelOption[] = []

export const BUILD_CLIENTS: readonly BuildClientDefinition[] = [
  {
    id: 'opencode',
    label: 'OpenCode',
    protocol: 'OpenAI-compatible JSON',
    description: 'Terminal coding agent configured via opencode.json provider models.',
    defaultAgentProfile: true,
  },
  {
    id: 'opendevin',
    label: 'OpenHands / OpenDevin',
    protocol: 'OpenAI-compatible env',
    description: 'Autonomous coding agent configured via LLM_BASE_URL and LLM_MODEL.',
    defaultAgentProfile: true,
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    protocol: 'Anthropic Messages API',
    description: 'Anthropic-compatible CLI using ANTHROPIC_BASE_URL and ANTHROPIC_MODEL.',
    defaultAgentProfile: true,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    protocol: 'OpenAI Responses / Chat TOML',
    description: 'Codex CLI ~/.codex/config.toml custom model provider.',
    defaultAgentProfile: true,
  },
  {
    id: 'cherry-studio',
    label: 'Cherry Studio',
    protocol: 'OpenAI-compatible GUI',
    description: 'Desktop chat client using unified Safe Chat or Playground routing.',
    defaultAgentProfile: false,
  },
  {
    id: 'curl',
    label: 'cURL',
    protocol: 'HTTP / OpenAI Chat',
    description: 'Direct command-line verification request against the active route.',
    defaultAgentProfile: false,
  },
]

const NON_CHAT_CAPABILITIES = [
  'image_generation',
  'image_route',
  'speech_route',
  'video_route',
  'music_route',
  'live_route',
  'transcription_output',
] as const

function normalizeModelId(raw: string): string {
  return raw.trim().replace(/^models\//, '')
}

function stripBuildSuffix(id: string): string {
  if (id.endsWith('-build-agent')) return id.slice(0, -'-build-agent'.length)
  if (id.endsWith('-build')) return id.slice(0, -'-build'.length)
  return id
}

function isBuildVariantId(id: string): boolean {
  return id.endsWith('-build') || id.endsWith('-build-agent')
}

function isChatCapableModel(model: Model): boolean {
  const id = normalizeModelId(model.id)
  if (!id || isBuildVariantId(id)) return false
  const methods = Array.isArray(model.methods) ? model.methods : []
  if (!methods.includes('generateContent')) return false
  const caps = model.capabilities ?? {}
  if (NON_CHAT_CAPABILITIES.some((cap) => caps[cap] === true)) return false
  return true
}

function formatFallbackModelName(id: string): string {
  return id
    .split('-')
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(' ')
}

/**
 * Resolves the selectable base models for Build Safe Mode client configuration:
 * 1. Build-capable catalog models (`capabilities.code_assistant === true` or base IDs derived from `-build` / `-build-agent` catalog entries)
 * 2. Fallback to chat-capable non-suffixed models (`methods.includes('generateContent')` excluding media/live/transcription models)
 * 3. Returns an empty list when the live catalog is empty so the UI disables model selection until the service starts
 */
export function resolveBuildBaseModels(models: readonly Model[]): BuildBaseModelOption[] {
  const safeModels = Array.isArray(models) ? models : []
  const byId = new Map<string, Model>()
  for (const model of safeModels) {
    const id = normalizeModelId(model.id)
    if (id) byId.set(id, model)
  }

  const buildCandidates = new Map<string, BuildBaseModelOption>()
  for (const model of safeModels) {
    const id = normalizeModelId(model.id)
    if (!id) continue
    if (isBuildVariantId(id)) {
      const baseId = stripBuildSuffix(id)
      if (!baseId || buildCandidates.has(baseId)) continue
      const baseModel = byId.get(baseId)
      buildCandidates.set(baseId, {
        id: baseId,
        name: baseModel?.name?.trim() || formatFallbackModelName(baseId),
      })
      continue
    }
    if (model.capabilities?.code_assistant === true) {
      buildCandidates.set(id, {
        id,
        name: model.name?.trim() || formatFallbackModelName(id),
      })
    }
  }

  if (buildCandidates.size > 0) {
    return [...buildCandidates.values()]
  }

  const chatFallbacks = new Map<string, BuildBaseModelOption>()
  for (const model of safeModels) {
    if (!isChatCapableModel(model)) continue
    const id = normalizeModelId(model.id)
    if (!chatFallbacks.has(id)) {
      chatFallbacks.set(id, {
        id,
        name: model.name?.trim() || formatFallbackModelName(id),
      })
    }
  }

  if (chatFallbacks.size > 0) {
    return [...chatFallbacks.values()]
  }

  return []
}

export function resolveEffectiveBaseModel(
  selectedBaseModel: string,
  options: readonly BuildBaseModelOption[],
): string {
  if (options.length === 0) return ''
  const normalized = stripBuildSuffix(normalizeModelId(selectedBaseModel))
  if (normalized && options.some((item) => item.id === normalized)) {
    return normalized
  }
  return options[0]?.id ?? ''
}

export function generateBuildClientSnippet(params: {
  client: BuildClientId
  mode: BuildAddressingMode
  origin: string
  baseModel: string
  key: BuildApiKey | null
  useAgentProfile?: boolean
  safeChatToolPolicy?: 'reject' | 'strip'
}): GeneratedClientSnippet {
  const origin = params.origin.replace(/\/+$/, '') || 'http://127.0.0.1:3000'
  const cleanBaseModel = stripBuildSuffix(normalizeModelId(params.baseModel))
  const hasRealModel = cleanBaseModel.length > 0
  const displayBaseModel = hasRealModel ? cleanBaseModel : MISSING_BASE_MODEL_PLACEHOLDER
  const clientDef = BUILD_CLIENTS.find((c) => c.id === params.client) ?? BUILD_CLIENTS[0]!
  const allowAgent = params.key ? params.key.allow_coding_agent : clientDef.defaultAgentProfile
  const wantAgent =
    params.useAgentProfile !== undefined
      ? params.useAgentProfile && allowAgent
      : clientDef.defaultAgentProfile && allowAgent

  const apiKeyPlaceholder = params.key?.key || '<YOUR_BUILD_API_KEY>'
  const isDedicated = params.mode === 'dedicated_prefix'
  const routeSuffix = wantAgent ? '-build-agent' : '-build'
  const routePrefix = wantAgent ? '/build/agent' : '/build'

  const openAiBaseUrl = isDedicated ? `${origin}${routePrefix}/v1` : `${origin}/v1`
  const anthropicBaseUrl = isDedicated ? `${origin}${routePrefix}` : origin
  const effectiveModelId = !hasRealModel
    ? MISSING_BASE_MODEL_PLACEHOLDER
    : isDedicated
      ? cleanBaseModel
      : `${cleanBaseModel}${routeSuffix}`

  const profileLabel = wantAgent ? 'Coding Agent' : 'Safe Chat'
  let scopeNote = params.key
    ? `Key "${params.key.name}" (${params.key.scope === 'build_only' ? 'Build only' : 'Hybrid'}, ${params.key.allow_coding_agent ? 'Coding Agent enabled' : 'Safe Chat only'})`
    : 'Select or generate a Build key to embed its secret automatically.'
  if (!hasRealModel) {
    scopeNote = 'Start the generation service to load your real catalog models before copying this config.'
  } else if (clientDef.defaultAgentProfile && !wantAgent) {
    scopeNote +=
      params.safeChatToolPolicy === 'reject'
        ? ' · Warning: Safe Chat policy is set to Reject (400) — coding CLIs send tools on every turn.'
        : ' · Safe Chat will automatically strip CLI client tools so chats stay text-only.'
  }

  if (params.client === 'opencode') {
    const code = JSON.stringify(
      {
        $schema: 'https://opencode.ai/config.json',
        provider: {
          aistudio2api: {
            npm: '@ai-sdk/openai-compatible',
            name: `AIStudio2API (${profileLabel})`,
            options: {
              baseURL: openAiBaseUrl,
              apiKey: apiKeyPlaceholder,
            },
            models: {
              [effectiveModelId]: {
                name: `${displayBaseModel} (${profileLabel})`,
              },
            },
          },
        },
        model: `aistudio2api/${effectiveModelId}`,
      },
      null,
      2,
    )
    return {
      title: 'OpenCode configuration',
      filename: 'opencode.json',
      language: 'json',
      baseUrl: openAiBaseUrl,
      modelId: effectiveModelId,
      note: scopeNote,
      code,
    }
  }

  if (params.client === 'opendevin') {
    const code = [
      `export LLM_BASE_URL="${openAiBaseUrl}"`,
      `export LLM_API_KEY="${apiKeyPlaceholder}"`,
      `export LLM_MODEL="openai/${effectiveModelId}"`,
      'export LLM_DISABLE_VISION="false"',
    ].join('\n')
    return {
      title: 'OpenHands / OpenDevin environment',
      filename: '.env.openhands',
      language: 'bash',
      baseUrl: openAiBaseUrl,
      modelId: effectiveModelId,
      note: scopeNote,
      code,
    }
  }

  if (params.client === 'claude-code') {
    const code = [
      `export ANTHROPIC_BASE_URL="${anthropicBaseUrl}"`,
      `export ANTHROPIC_AUTH_TOKEN="${apiKeyPlaceholder}"`,
      `export ANTHROPIC_MODEL="${effectiveModelId}"`,
      `export ANTHROPIC_SMALL_FAST_MODEL="${effectiveModelId}"`,
      'claude',
    ].join('\n')
    return {
      title: 'Claude Code shell setup',
      filename: 'claude-code.sh',
      language: 'bash',
      baseUrl: anthropicBaseUrl,
      modelId: effectiveModelId,
      note: scopeNote,
      code,
    }
  }

  if (params.client === 'codex') {
    const code = [
      'model_provider = "aistudio2api"',
      `model = "${effectiveModelId}"`,
      '',
      '[model_providers.aistudio2api]',
      `name = "AIStudio2API (${profileLabel})"`,
      `base_url = "${openAiBaseUrl}"`,
      'env_key = "AISTUDIO2API_BUILD_KEY"',
      'wire_api = "chat"',
      '',
      `# Shell export: export AISTUDIO2API_BUILD_KEY="${apiKeyPlaceholder}"`,
    ].join('\n')
    return {
      title: 'Codex CLI configuration',
      filename: '~/.codex/config.toml',
      language: 'toml',
      baseUrl: openAiBaseUrl,
      modelId: effectiveModelId,
      note: scopeNote,
      code,
    }
  }

  if (params.client === 'cherry-studio') {
    const code = [
      `Provider Type: OpenAI-Compatible`,
      `API Host:      ${openAiBaseUrl}`,
      `API Key:       ${apiKeyPlaceholder}`,
      `Model ID:      ${effectiveModelId}`,
      `Route Profile: ${profileLabel}${params.key?.scope === 'hybrid' ? ' (Hybrid key also supports plain Playground models on /v1)' : ''}`,
    ].join('\n')
    return {
      title: 'Cherry Studio provider settings',
      filename: 'cherry-studio.txt',
      language: 'text',
      baseUrl: openAiBaseUrl,
      modelId: effectiveModelId,
      note: scopeNote,
      code,
    }
  }

  const code = [
    `curl -sS "${openAiBaseUrl}/chat/completions" \\`,
    `  -H "Authorization: Bearer ${apiKeyPlaceholder}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{`,
    `    "model": "${effectiveModelId}",`,
    `    "messages": [`,
    `      { "role": "user", "content": "Explain the Build Safe Mode guardrails in two sentences." }`,
    `    ]`,
    `  }'`,
  ].join('\n')
  return {
    title: 'cURL verification command',
    filename: 'test-build.sh',
    language: 'bash',
    baseUrl: openAiBaseUrl,
    modelId: effectiveModelId,
    note: scopeNote,
    code,
  }
}
