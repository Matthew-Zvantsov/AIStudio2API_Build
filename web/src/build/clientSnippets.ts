export type BuildClientId =
  | 'opencode'
  | 'opendevin'
  | 'claude-code'
  | 'codex'
  | 'cherry-studio'
  | 'curl'

export type BuildAddressMode = 'unified_suffix' | 'dedicated_prefix'

export interface SnippetOptions {
  clientId: BuildClientId
  addressMode: BuildAddressMode
  origin: string
  apiKey: string
  baseModel: string
  allowCodingAgent: boolean
  keyScope: 'hybrid' | 'build_only'
}

export interface GeneratedClientSnippet {
  clientId: BuildClientId
  title: string
  subtitle: string
  filename: string
  language: 'json' | 'toml' | 'bash' | 'text'
  baseUrl: string
  modelsUsed: { role: string; model: string; route: string }[]
  content: string
  notes: string[]
}

export function buildClientBaseUrl(
  origin: string,
  addressMode: BuildAddressMode,
  allowCodingAgent: boolean,
): string {
  const cleanOrigin = origin.replace(/\/+$/, '') || 'http://127.0.0.1:3000'
  if (addressMode === 'unified_suffix') {
    return `${cleanOrigin}/v1`
  }
  return allowCodingAgent ? `${cleanOrigin}/build/agent/v1` : `${cleanOrigin}/build/v1`
}

export function generateBuildClientSnippet(opts: SnippetOptions): GeneratedClientSnippet {
  const cleanOrigin = opts.origin.replace(/\/+$/, '') || 'http://127.0.0.1:3000'
  const baseModel = opts.baseModel.replace(/-build(-agent)?$/, '') || 'gemini-2.5-pro'
  const safeModel = opts.addressMode === 'unified_suffix' ? `${baseModel}-build` : baseModel
  const agentModel =
    opts.addressMode === 'unified_suffix' ? `${baseModel}-build-agent` : baseModel
  const key = opts.apiKey || 'bld_your_generated_key_here'
  const safeBaseUrl =
    opts.addressMode === 'unified_suffix' ? `${cleanOrigin}/v1` : `${cleanOrigin}/build/v1`
  const agentBaseUrl =
    opts.addressMode === 'unified_suffix' ? `${cleanOrigin}/v1` : `${cleanOrigin}/build/agent/v1`

  if (opts.clientId === 'opencode') {
    const modelsMap: Record<string, { name: string }> = {}
    if (opts.addressMode === 'unified_suffix' && opts.keyScope === 'hybrid') {
      modelsMap[baseModel] = { name: `${baseModel} · Playground` }
    }
    modelsMap[safeModel] = { name: `${baseModel} · Build Safe Chat` }
    if (opts.allowCodingAgent && opts.addressMode === 'unified_suffix') {
      modelsMap[agentModel] = { name: `${baseModel} · Build Coding Agent` }
    }

    const config = {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        aistudio_build: {
          npm: '@ai-sdk/openai-compatible',
          name:
            opts.addressMode === 'unified_suffix'
              ? 'AIStudio2API (Hybrid: Playground + Build)'
              : 'AIStudio2API (Build Dedicated)',
          options: {
            baseURL: opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl,
            apiKey: key,
          },
          models: modelsMap,
        },
      },
      model: `aistudio_build/${opts.allowCodingAgent ? agentModel : safeModel}`,
      small_model: `aistudio_build/${opts.keyScope === 'hybrid' && opts.addressMode === 'unified_suffix' ? baseModel : safeModel}`,
    }

    return {
      clientId: 'opencode',
      title: 'OpenCode',
      subtitle: 'opencode.json — switch between Playground, Safe Chat, and Coding Agent in IDE',
      filename: 'opencode.json',
      language: 'json',
      baseUrl: opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl,
      modelsUsed: [
        ...(opts.keyScope === 'hybrid' && opts.addressMode === 'unified_suffix'
          ? [{ role: 'Fast / Worker', model: baseModel, route: 'Playground' }]
          : []),
        { role: 'Architect / Reviewer', model: safeModel, route: 'Build Safe Chat' },
        ...(opts.allowCodingAgent
          ? [{ role: 'Interactive Coder', model: agentModel, route: 'Build Coding Agent' }]
          : []),
      ],
      content: JSON.stringify(config, null, 2),
      notes: [
        opts.addressMode === 'unified_suffix'
          ? 'Single API key connects to /v1 — switch model inside OpenCode chat to pick Playground vs Build.'
          : 'Dedicated Build URL keeps base model names untouched for strict client model validators.',
      ],
    }
  }

  if (opts.clientId === 'opendevin') {
    const unified = opts.addressMode === 'unified_suffix'
    const lines = [
      '# OpenDevin / OpenHands CLI multi-agent config (config.toml)',
      '# Uses ONE Hybrid API key with per-role model routing',
      '',
      '[llm]',
      `# Default worker / bash executor -> ${unified && opts.keyScope === 'hybrid' ? 'Playground (zero Build quota)' : 'Build Safe Chat'}`,
      `model = "openai/${unified && opts.keyScope === 'hybrid' ? baseModel : safeModel}"`,
      `base_url = "${unified ? `${cleanOrigin}/v1` : safeBaseUrl}"`,
      `api_key = "${key}"`,
      '',
      '[llm.planner]',
      '# Architect / Planner / Code Review -> Build Safe Chat (lowest ban risk)',
      `model = "openai/${safeModel}"`,
      `base_url = "${safeBaseUrl}"`,
      `api_key = "${key}"`,
    ]
    if (opts.allowCodingAgent) {
      lines.push(
        '',
        '[llm.coder_build]',
        '# Targeted multi-file coding -> Build Coding Agent (burst-limited)',
        `model = "openai/${agentModel}"`,
        `base_url = "${agentBaseUrl}"`,
        `api_key = "${key}"`,
      )
    }

    return {
      clientId: 'opendevin',
      title: 'OpenDevin / OpenHands CLI',
      subtitle: 'config.toml — multi-agent role split under a single Hybrid key',
      filename: 'config.toml',
      language: 'toml',
      baseUrl: unified ? `${cleanOrigin}/v1` : safeBaseUrl,
      modelsUsed: [
        ...(unified && opts.keyScope === 'hybrid'
          ? [{ role: 'Default Worker / Shell', model: `openai/${baseModel}`, route: 'Playground' }]
          : []),
        { role: 'Planner / Reviewer', model: `openai/${safeModel}`, route: 'Build Safe Chat' },
        ...(opts.allowCodingAgent
          ? [{ role: 'Targeted Coder', model: `openai/${agentModel}`, route: 'Build Coding Agent' }]
          : []),
      ],
      content: lines.join('\n'),
      notes: [
        'Route high-frequency shell/test loops to the Playground model and reserve -build for planning/reviews.',
        'If your CLI version rejects custom -build suffixes, switch Addressing Mode to Dedicated /build/v1.',
      ],
    }
  }

  if (opts.clientId === 'claude-code') {
    const baseUrl =
      opts.addressMode === 'unified_suffix'
        ? cleanOrigin
        : opts.allowCodingAgent
          ? `${cleanOrigin}/build/agent`
          : `${cleanOrigin}/build`
    const chosenModel = opts.allowCodingAgent ? agentModel : safeModel
    const lines = [
      `export ANTHROPIC_BASE_URL="${baseUrl}"`,
      `export ANTHROPIC_AUTH_TOKEN="${key}"`,
      `export ANTHROPIC_MODEL="${chosenModel}"`,
      ...(opts.keyScope === 'hybrid' && opts.addressMode === 'unified_suffix'
        ? [`export ANTHROPIC_SMALL_FAST_MODEL="${baseModel}"`]
        : []),
      'claude',
    ]
    return {
      clientId: 'claude-code',
      title: 'Claude Code CLI',
      subtitle: 'Environment variables for Anthropic-compatible endpoint',
      filename: 'claude-code.sh',
      language: 'bash',
      baseUrl,
      modelsUsed: [
        {
          role: 'Primary Model',
          model: chosenModel,
          route: opts.allowCodingAgent ? 'Build Coding Agent' : 'Build Safe Chat',
        },
      ],
      content: lines.join('\n'),
      notes: [
        'Claude Code sends frequent tool calls — enable Coding Agent on the key or keep Safe Chat for read-only reviews.',
      ],
    }
  }

  if (opts.clientId === 'codex') {
    const chosenModel = opts.allowCodingAgent ? agentModel : safeModel
    const targetUrl = opts.allowCodingAgent ? agentBaseUrl : safeBaseUrl
    const lines = [
      '# ~/.codex/config.toml',
      'model_provider = "aistudio_build"',
      `model = "${chosenModel}"`,
      '',
      '[model_providers.aistudio_build]',
      'name = "AIStudio2API Build Safe Mode"',
      `base_url = "${targetUrl}"`,
      'env_key = "AISTUDIO_BUILD_API_KEY"',
      'wire_api = "responses"',
      '',
      `# Export before launch: export AISTUDIO_BUILD_API_KEY="${key}"`,
    ]
    return {
      clientId: 'codex',
      title: 'Codex CLI',
      subtitle: '~/.codex/config.toml with Build Safe Mode provider',
      filename: 'config.toml',
      language: 'toml',
      baseUrl: targetUrl,
      modelsUsed: [
        {
          role: 'Codex Model',
          model: chosenModel,
          route: opts.allowCodingAgent ? 'Build Coding Agent' : 'Build Safe Chat',
        },
      ],
      content: lines.join('\n'),
      notes: ['Uses OpenAI Responses wire API with Build Safe Mode pacing and step burst caps.'],
    }
  }

  if (opts.clientId === 'cherry-studio') {
    const targetUrl = safeBaseUrl
    const lines = [
      `Provider Type: OpenAI Compatible`,
      `API Host:      ${targetUrl}`,
      `API Key:       ${key}`,
      `Safe Chat ID:  ${safeModel}`,
      ...(opts.allowCodingAgent ? [`Agent ID:      ${agentModel}`] : []),
      ...(opts.keyScope === 'hybrid' && opts.addressMode === 'unified_suffix'
        ? [`Playground ID: ${baseModel}`]
        : []),
    ]
    return {
      clientId: 'cherry-studio',
      title: 'Cherry Studio / Desktop Chat',
      subtitle: 'Recommended lowest-risk setup for daily Build Safe Chat',
      filename: 'cherry-studio.txt',
      language: 'text',
      baseUrl: targetUrl,
      modelsUsed: [{ role: 'Safe Chat', model: safeModel, route: 'Build Safe Chat' }],
      content: lines.join('\n'),
      notes: ['Ideal low-risk profile: disable MCP/client tools on Safe Chat conversations.'],
    }
  }

  // cURL / SDK
  const targetUrl = safeBaseUrl
  const content = [
    `# 1. Inspect models visible to this key`,
    `curl -s "${targetUrl}/models" \\`,
    `  -H "Authorization: Bearer ${key}"`,
    '',
    `# 2. Send a Build Safe Chat request`,
    `curl -s "${targetUrl}/chat/completions" \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${JSON.stringify({
      model: safeModel,
      messages: [{ role: 'user', content: 'Review this architecture design and suggest improvements.' }],
    })}'`,
  ].join('\n')

  return {
    clientId: 'curl',
    title: 'cURL / OpenAI SDK',
    subtitle: 'Direct verification commands for models and chat completions',
    filename: 'verify-build.sh',
    language: 'bash',
    baseUrl: targetUrl,
    modelsUsed: [{ role: 'Safe Chat', model: safeModel, route: 'Build Safe Chat' }],
    content,
    notes: ['Supports Authorization: Bearer, X-API-Key, or X-Goog-API-Key headers.'],
  }
}
