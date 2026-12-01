import assert from 'node:assert/strict'
import test from 'node:test'
import type { BuildApiKey, Model } from '../types'
import {
  BUILD_CLIENTS,
  MISSING_BASE_MODEL_PLACEHOLDER,
  generateBuildClientSnippet,
  resolveBuildBaseModels,
  resolveEffectiveBaseModel,
} from './clientSnippets'

const sampleKey: BuildApiKey = {
  id: 'bkey_1',
  name: 'Dev Hybrid Key',
  key: 'sk-build-test-secret',
  scope: 'hybrid',
  allow_coding_agent: true,
  allow_web_search: true,
  enabled: true,
  allowed_accounts: [],
  created_at: '2026-01-01T00:00:00Z',
  requests_today: 0,
}

void test('resolveBuildBaseModels prefers code_assistant models and derived -build catalog entries', () => {
  const catalog: Model[] = [
    {
      id: 'gemini-3-pro-preview',
      name: 'Gemini 3 Pro Preview',
      methods: ['generateContent'],
      capabilities: { code_assistant: true },
    },
    {
      id: 'gemini-2.5-flash-build',
      name: 'Gemini 2.5 Flash (Build)',
      methods: ['generateContent'],
    },
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      methods: ['generateContent'],
    },
    {
      id: 'imagen-3.0-generate-002',
      name: 'Imagen 3',
      methods: ['predict'],
      capabilities: { image_generation: true },
    },
  ]

  const result = resolveBuildBaseModels(catalog)
  assert.deepEqual(
    result.map((m) => m.id),
    ['gemini-3-pro-preview', 'gemini-2.5-flash'],
  )
})

void test('resolveBuildBaseModels falls back to chat models when no build metadata exists', () => {
  const catalog: Model[] = [
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      methods: ['generateContent', 'streamGenerateContent'],
    },
    {
      id: 'imagen-3.0-generate-002',
      name: 'Imagen 3',
      methods: ['generateContent'],
      capabilities: { image_route: true },
    },
  ]

  const result = resolveBuildBaseModels(catalog)
  assert.deepEqual(
    result.map((m) => m.id),
    ['gemini-2.5-flash'],
  )
})

void test('resolveBuildBaseModels returns empty list when catalog is empty instead of hardcoded models', () => {
  const result = resolveBuildBaseModels([])
  assert.deepEqual(result, [])
  assert.equal(resolveEffectiveBaseModel('gemini-2.5-pro', result), '')

  const snippet = generateBuildClientSnippet({
    client: 'opencode',
    mode: 'unified_suffix',
    origin: 'http://localhost:3000',
    baseModel: '',
    key: sampleKey,
  })
  assert.equal(snippet.modelId, MISSING_BASE_MODEL_PLACEHOLDER)
  assert.ok(!snippet.code.includes('gemini-2.5'))
})

void test('generateBuildClientSnippet dynamically interpolates selected baseModel for every client', () => {
  for (const client of BUILD_CLIENTS) {
    const unified = generateBuildClientSnippet({
      client: client.id,
      mode: 'unified_suffix',
      origin: 'http://localhost:3000',
      baseModel: 'gemini-3-pro-preview',
      key: sampleKey,
    })
    assert.ok(
      unified.code.includes('gemini-3-pro-preview'),
      `${client.id} unified snippet must include selected baseModel`,
    )
    assert.ok(
      !unified.code.includes('gemini-2.5'),
      `${client.id} unified snippet must not hardcode gemini-2.5`,
    )

    const dedicated = generateBuildClientSnippet({
      client: client.id,
      mode: 'dedicated_prefix',
      origin: 'http://localhost:3000',
      baseModel: 'gemini-2.5-flash',
      key: sampleKey,
    })
    assert.ok(
      dedicated.code.includes('gemini-2.5-flash'),
      `${client.id} dedicated snippet must include selected baseModel`,
    )
    assert.ok(
      dedicated.baseUrl.includes('/build'),
      `${client.id} dedicated baseUrl must include /build prefix`,
    )
  }
})
