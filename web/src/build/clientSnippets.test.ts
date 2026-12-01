import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BuildApiKey, Model } from '../types'
import {
  allowedProfilesForKey,
  filterModelsForKeyScope,
  generateBuildClientSnippet,
} from './clientSnippets'

const catalogModels: Model[] = [
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    methods: ['generateContent'],
    input_token_limit: 1_048_576,
    output_token_limit: 65_536,
    channels: ['playground'],
  },
  {
    id: 'gemini-2.5-pro-build',
    name: 'Gemini 2.5 Pro (Build Safe Chat)',
    methods: ['generateContent'],
    input_token_limit: 524_288,
    output_token_limit: 32_768,
    channels: ['assistant'],
  },
  {
    id: 'gemini-2.5-pro-build-agent',
    name: 'Gemini 2.5 Pro (Build Coding Agent)',
    methods: ['generateContent'],
    input_token_limit: 524_288,
    output_token_limit: 32_768,
    channels: ['assistant'],
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    methods: ['generateContent'],
    input_token_limit: 1_048_576,
    output_token_limit: 65_536,
    channels: ['playground'],
  },
  {
    id: 'gemini-2.5-flash-build',
    name: 'Gemini 2.5 Flash (Build Safe Chat)',
    methods: ['generateContent'],
    input_token_limit: 1_048_576,
    output_token_limit: 65_536,
    channels: ['assistant'],
  },
  {
    id: 'gemini-2.5-flash-build-agent',
    name: 'Gemini 2.5 Flash (Build Coding Agent)',
    methods: ['generateContent'],
    input_token_limit: 1_048_576,
    output_token_limit: 65_536,
    channels: ['assistant'],
  },
]

const hybridKey: BuildApiKey = {
  id: 'key-hybrid',
  name: 'Hybrid Agent',
  key: 'bld_hybrid_secret_1234',
  scope: 'hybrid',
  allow_coding_agent: true,
  allow_web_search: false,
  enabled: true,
  allowed_accounts: [],
  created_at: '2026-01-01T00:00:00Z',
  requests_today: 0,
}

const buildOnlyNoAgentKey: BuildApiKey = {
  id: 'key-build-chat',
  name: 'Build Safe Chat',
  key: 'bld_safe_secret_5678',
  scope: 'build_only',
  allow_coding_agent: false,
  allow_web_search: false,
  enabled: true,
  allowed_accounts: [],
  created_at: '2026-01-01T00:00:00Z',
  requests_today: 0,
}

void describe('filterModelsForKeyScope', () => {
  void it('blocks all models for Hybrid and Build-only keys during Standby', () => {
    assert.deepEqual(
      filterModelsForKeyScope({
        models: catalogModels,
        key: hybridKey,
        buildSafeEnabled: false,
        strictIsolation: true,
      }),
      [],
    )
    assert.deepEqual(
      filterModelsForKeyScope({
        models: catalogModels,
        key: buildOnlyNoAgentKey,
        buildSafeEnabled: false,
        strictIsolation: false,
      }),
      [],
    )
  })

  void it('hides -build and -build-agent for standard keys when Standby or strictIsolation', () => {
    const standbyStandard = filterModelsForKeyScope({
      models: catalogModels,
      key: null,
      buildSafeEnabled: false,
      strictIsolation: false,
    })
    assert.deepEqual(
      standbyStandard.map((m) => m.id),
      ['gemini-2.5-pro', 'gemini-2.5-flash'],
    )

    const strictStandard = filterModelsForKeyScope({
      models: catalogModels,
      key: null,
      buildSafeEnabled: true,
      strictIsolation: true,
    })
    assert.deepEqual(
      strictStandard.map((m) => m.id),
      ['gemini-2.5-pro', 'gemini-2.5-flash'],
    )
  })

  void it('filters models strictly by Build-only and Hybrid scopes when Active', () => {
    const buildOnly = filterModelsForKeyScope({
      models: catalogModels,
      key: buildOnlyNoAgentKey,
      buildSafeEnabled: true,
      strictIsolation: true,
    })
    assert.deepEqual(
      buildOnly.map((m) => m.id),
      ['gemini-2.5-pro-build', 'gemini-2.5-flash-build'],
    )

    const hybrid = filterModelsForKeyScope({
      models: catalogModels,
      key: hybridKey,
      buildSafeEnabled: true,
      strictIsolation: true,
    })
    assert.equal(hybrid.length, catalogModels.length)
  })
})

void describe('generateBuildClientSnippet (OpenCode)', () => {
  void it('includes all allowed models with real token limits in all_allowed mode', () => {
    const snippet = generateBuildClientSnippet({
      clientId: 'opencode',
      origin: 'http://localhost:8080',
      key: hybridKey,
      baseModelId: 'gemini-2.5-pro',
      catalogModels,
      modelSelectionMode: 'all_allowed',
      defaultProfile: 'coding_agent',
      buildSafeEnabled: true,
      strictIsolation: true,
    })

    const parsed = JSON.parse(snippet.code) as {
      model: string
      provider: {
        aistudio2api: {
          options: { baseURL: string; apiKey: string }
          models: Record<string, { name: string; limit: { context: number; output: number } }>
        }
      }
    }

    assert.equal(parsed.model, 'aistudio2api/gemini-2.5-pro-build-agent')
    assert.equal(parsed.provider.aistudio2api.options.baseURL, 'http://localhost:8080/v1')
    assert.equal(parsed.provider.aistudio2api.options.apiKey, hybridKey.key)
    assert.deepEqual(Object.keys(parsed.provider.aistudio2api.models), [
      'gemini-2.5-pro',
      'gemini-2.5-pro-build',
      'gemini-2.5-pro-build-agent',
      'gemini-2.5-flash',
      'gemini-2.5-flash-build',
      'gemini-2.5-flash-build-agent',
    ])
    assert.deepEqual(parsed.provider.aistudio2api.models['gemini-2.5-pro-build-agent']?.limit, {
      context: 524_288,
      output: 32_768,
    })
  })

  void it('includes only variants of the selected base model in single_base mode', () => {
    const snippet = generateBuildClientSnippet({
      clientId: 'opencode',
      origin: 'http://localhost:8080',
      key: hybridKey,
      baseModelId: 'gemini-2.5-pro',
      catalogModels,
      modelSelectionMode: 'single_base',
      defaultProfile: 'playground',
      buildSafeEnabled: true,
      strictIsolation: true,
    })

    const parsed = JSON.parse(snippet.code) as {
      model: string
      provider: { aistudio2api: { models: Record<string, unknown> } }
    }

    assert.equal(parsed.model, 'aistudio2api/gemini-2.5-pro')
    assert.deepEqual(Object.keys(parsed.provider.aistudio2api.models), [
      'gemini-2.5-pro',
      'gemini-2.5-pro-build',
      'gemini-2.5-pro-build-agent',
    ])
  })

  void it('respects Build-only scope without coding agent', () => {
    assert.deepEqual(allowedProfilesForKey(buildOnlyNoAgentKey), ['safe_chat'])

    const snippet = generateBuildClientSnippet({
      clientId: 'opencode',
      origin: 'http://localhost:8080',
      key: buildOnlyNoAgentKey,
      baseModelId: 'gemini-2.5-pro',
      catalogModels,
      modelSelectionMode: 'all_allowed',
      defaultProfile: 'coding_agent',
      buildSafeEnabled: true,
      strictIsolation: true,
    })

    const parsed = JSON.parse(snippet.code) as {
      model: string
      provider: { aistudio2api: { models: Record<string, unknown> } }
    }

    assert.equal(parsed.model, 'aistudio2api/gemini-2.5-pro-build')
    assert.deepEqual(Object.keys(parsed.provider.aistudio2api.models), [
      'gemini-2.5-pro-build',
      'gemini-2.5-flash-build',
    ])
  })
})
