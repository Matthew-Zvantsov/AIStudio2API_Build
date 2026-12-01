import test from 'node:test'
import assert from 'node:assert/strict'
import { generateBuildClientSnippet } from './clientSnippets'

void test('OpenCode unified Hybrid config exposes Playground, -build, and -build-agent under one /v1 URL', () => {
  const snippet = generateBuildClientSnippet({
    clientId: 'opencode',
    addressMode: 'unified_suffix',
    origin: 'http://127.0.0.1:3000',
    apiKey: 'bld_testkey123456',
    baseModel: 'gemini-2.5-pro',
    allowCodingAgent: true,
    keyScope: 'hybrid',
  })

  assert.equal(snippet.baseUrl, 'http://127.0.0.1:3000/v1')
  const parsed = JSON.parse(snippet.content) as {
    provider: { aistudio_build: { models: Record<string, unknown>; options: { baseURL: string } } }
  }
  assert.equal(parsed.provider.aistudio_build.options.baseURL, 'http://127.0.0.1:3000/v1')
  assert.ok('gemini-2.5-pro' in parsed.provider.aistudio_build.models)
  assert.ok('gemini-2.5-pro-build' in parsed.provider.aistudio_build.models)
  assert.ok('gemini-2.5-pro-build-agent' in parsed.provider.aistudio_build.models)
})

void test('OpenDevin dedicated prefix mode switches URLs to /build/v1 and /build/agent/v1 with clean model IDs', () => {
  const snippet = generateBuildClientSnippet({
    clientId: 'opendevin',
    addressMode: 'dedicated_prefix',
    origin: 'http://localhost:8080/',
    apiKey: 'bld_demo',
    baseModel: 'gemini-2.5-pro',
    allowCodingAgent: true,
    keyScope: 'hybrid',
  })

  assert.ok(snippet.content.includes('base_url = "http://localhost:8080/build/v1"'))
  assert.ok(snippet.content.includes('base_url = "http://localhost:8080/build/agent/v1"'))
  assert.ok(snippet.content.includes('model = "openai/gemini-2.5-pro"'))
  assert.ok(!snippet.content.includes('gemini-2.5-pro-build-agent'))
})
