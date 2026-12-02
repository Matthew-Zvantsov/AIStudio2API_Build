import type { BuildApiKey, Model } from '@/types'

export type AddressingMode = 'unified' | 'dedicated'
export type ClientTarget =
  | 'opencode'
  | 'openhands'
  | 'claude_code'
  | 'codex_cli'
  | 'cherry_studio'
  | 'curl'

export interface FilterModelsForKeyScopeInput {
  models: readonly Model[]
  key: BuildApiKey | null
  buildSafeEnabled: boolean
  strictIsolation: boolean
}

function isBuildVariantId(id: string): boolean {
  return id.endsWith('-build') || id.endsWith('-build-agent')
}

function isBuildCapableChatModel(model: Model): boolean {
  if (isBuildVariantId(model.id)) return false
  if (model.capabilities?.image_generation) return false
  if (model.capabilities?.video_generation) return false
  if (model.capabilities?.speech_generation) return false
  if (model.capabilities?.music_generation) return false
  if (model.capabilities?.embedding) return false
  return model.methods.includes('generateContent')
}

export function filterModelsForKeyScope(input: FilterModelsForKeyScopeInput): Model[] {
  const baseModels = input.models.filter((m) => !isBuildVariantId(m.id))
  if (!input.buildSafeEnabled) {
    return input.key ? [] : baseModels
  }
  if (!input.key) {
    return input.strictIsolation ? baseModels : [...input.models]
  }

  const out: Model[] = []
  const seen = new Set<string>()
  const pushUnique = (model: Model) => {
    if (!seen.has(model.id)) {
      seen.add(model.id)
      out.push(model)
    }
  }

  if (input.key.scope === 'hybrid') {
    for (const model of baseModels) {
      pushUnique(model)
    }
  }

  for (const model of baseModels) {
    if (!isBuildCapableChatModel(model)) continue
    pushUnique({
      ...model,
      id: `${model.id}-build`,
      name: `${model.name} (Build Safe)`,
    })
    if (input.key.allow_coding_agent) {
      pushUnique({
        ...model,
        id: `${model.id}-build-agent`,
        name: `${model.name} (Build Agent)`,
      })
    }
  }

  return out
}

export interface SnippetOptions {
  origin: string
  apiKey: string
  baseModel: string
  allowCodingAgent: boolean
  addressing: AddressingMode
  target: ClientTarget
}

export interface GeneratedSnippet {
  title: string
  filename: string
  language: string
  hint: string
  code: string
}

function cleanOrigin(origin: string): string {
  return origin.replace(/\/+$/, '') || 'http://127.0.0.1:2048'
}

export function buildClientSnippet(opts: SnippetOptions): GeneratedSnippet {
  const origin = cleanOrigin(opts.origin)
  const key = opts.apiKey || 'bld_your_key_here'
  const base = opts.baseModel || 'gemini-2.5-pro'
  const safeModel = opts.addressing === 'unified' ? `${base}-build` : base
  const agentModel = opts.addressing === 'unified' ? `${base}-build-agent` : base
  const safeBaseUrl = opts.addressing === 'unified' ? `${origin}/v1` : `${origin}/build/v1`
  const agentBaseUrl =
    opts.addressing === 'unified' ? `${origin}/v1` : `${origin}/build/agent/v1`

  switch (opts.target) {
    case 'opencode': {
      const models: Record<string, { name: string }> = {
        [safeModel]: { name: `${base} (Build Safe Chat)` },
      }
      if (opts.allowCodingAgent) {
        models[agentModel] = { name: `${base} (Build Coding Agent)` }
      }
      if (opts.addressing === 'unified') {
        models[base] = { name: `${base} (Playground)` }
      }
      const config =
        opts.addressing === 'unified'
          ? {
              $schema: 'https://opencode.ai/config.json',
              provider: {
                aistudio_build: {
                  npm: '@ai-sdk/openai-compatible',
                  name: 'AIStudio2API Build Safe',
                  options: {
                    baseURL: safeBaseUrl,
                    apiKey: key,
                  },
                  models,
                },
              },
            }
          : {
              $schema: 'https://opencode.ai/config.json',
              provider: {
                aistudio_build_safe: {
                  npm: '@ai-sdk/openai-compatible',
                  name: 'AIStudio2API Safe Chat',
                  options: {
                    baseURL: safeBaseUrl,
                    apiKey: key,
                  },
                  models: { [base]: { name: `${base} (Safe Chat)` } },
                },
                ...(opts.allowCodingAgent
                  ? {
                      aistudio_build_agent: {
                        npm: '@ai-sdk/openai-compatible',
                        name: 'AIStudio2API Coding Agent',
                        options: {
                          baseURL: agentBaseUrl,
                          apiKey: key,
                        },
                        models: { [base]: { name: `${base} (Coding Agent)` } },
                      },
                    }
                  : {}),
              },
            }
      return {
        title: 'OpenCode',
        filename: 'opencode.json',
        language: 'json',
        hint: opts.allowCodingAgent
          ? 'Route Planner/Reviewer to Safe Chat and targeted edits to Coding Agent.'
          : 'Safe Chat key: client tools are stripped/blocked on -build.',
        code: JSON.stringify(config, null, 2),
      }
    }

    case 'openhands': {
      const targetUrl = opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl
      const targetModel = opts.allowCodingAgent ? agentModel : safeModel
      return {
        title: 'OpenDevin / OpenHands CLI',
        filename: 'config.toml',
        language: 'toml',
        hint: 'Paste into ~/.openhands/config.toml or pass via LLM_* environment variables.',
        code: [
          '[llm]',
          `model = "openai/${targetModel}"`,
          `base_url = "${targetUrl}"`,
          `api_key = "${key}"`,
          '',
          '# Optional Safe Chat profile for planning',
          '[llm.planner]',
          `model = "openai/${safeModel}"`,
          `base_url = "${safeBaseUrl}"`,
          `api_key = "${key}"`,
        ].join('\n'),
      }
    }

    case 'claude_code': {
      const targetUrl = opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl
      const targetModel = opts.allowCodingAgent ? agentModel : safeModel
      return {
        title: 'Claude Code (OpenAI-compatible proxy)',
        filename: '.env',
        language: 'bash',
        hint: 'Point your OpenAI-compatible router/adapter to the Build Safe Mode base URL.',
        code: [
          `export OPENAI_BASE_URL="${targetUrl}"`,
          `export OPENAI_API_KEY="${key}"`,
          `export OPENAI_MODEL="${targetModel}"`,
        ].join('\n'),
      }
    }

    case 'codex_cli': {
      const targetUrl = opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl
      const targetModel = opts.allowCodingAgent ? agentModel : safeModel
      return {
        title: 'Codex CLI',
        filename: '~/.codex/config.toml',
        language: 'toml',
        hint: 'Uses custom OpenAI-compatible provider pointed at Build Safe Mode.',
        code: [
          `model = "${targetModel}"`,
          'model_provider = "aistudio_build"',
          '',
          '[model_providers.aistudio_build]',
          'name = "AIStudio2API Build"',
          `base_url = "${targetUrl}"`,
          'env_key = "AISTUDIO_BUILD_KEY"',
          '',
          `# export AISTUDIO_BUILD_KEY="${key}"`,
        ].join('\n'),
      }
    }

    case 'cherry_studio': {
      return {
        title: 'Cherry Studio',
        filename: 'Provider settings',
        language: 'text',
        hint: 'Add an OpenAI-compatible provider with the fields below.',
        code: [
          `API Host:  ${safeBaseUrl}`,
          `API Key:   ${key}`,
          `Models:    ${safeModel}${opts.allowCodingAgent ? `, ${agentModel}` : ''}`,
        ].join('\n'),
      }
    }

    case 'curl': {
      const targetUrl = opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl
      const targetModel = opts.allowCodingAgent ? agentModel : safeModel
      return {
        title: 'cURL / OpenAI SDK',
        filename: 'request.sh',
        language: 'bash',
        hint: 'Quick verification against the Build Safe Mode chat completions endpoint.',
        code: [
          `curl -sS "${targetUrl}/chat/completions" \\`,
          `  -H "Authorization: Bearer ${key}" \\`,
          '  -H "Content-Type: application/json" \\',
          `  -d '{"model":"${targetModel}","messages":[{"role":"user","content":"Review the routing architecture."}]}'`,
        ].join('\n'),
      }
    }
  }
}
