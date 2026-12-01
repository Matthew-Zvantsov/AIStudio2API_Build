<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '@/api'
import {
  generateBuildClientSnippet,
  type BuildAddressMode,
  type BuildClientId,
} from '@/build/clientSnippets'
import { useI18n } from '@/i18n'
import type {
  BuildApiKey,
  BuildKeyScope,
  BuildRouteTestResult,
  BuildStateSnapshot,
  Model,
} from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
  models: Model[]
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

// Create / Edit key state
const showKeyForm = ref(false)
const editingKeyId = ref<string | null>(null)
const formName = ref('')
const formScope = ref<BuildKeyScope>('hybrid')
const formAllowCodingAgent = ref(false)
const formAllowWebSearch = ref(true)
const formAllowedAccounts = ref<string[]>([])
const formError = ref('')
const savingKey = ref(false)

const revealedKeys = ref<Record<string, boolean>>({})
const copiedKeyId = ref('')
const copiedSnippet = ref(false)

// Client generator state
const selectedKeyId = ref('')
const selectedClient = ref<BuildClientId>('opencode')
const addressMode = ref<BuildAddressMode>('unified_suffix')
const selectedBaseModel = ref('gemini-2.5-pro')

// Route test state
const testModel = ref('gemini-2.5-pro-build')
const testIncludeTools = ref(false)
const testingRoute = ref(false)
const testResult = ref<BuildRouteTestResult | null>(null)

const clientOptions: { id: BuildClientId; label: string }[] = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'opendevin', label: 'OpenDevin / OpenHands CLI' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex CLI' },
  { id: 'cherry-studio', label: 'Cherry Studio' },
  { id: 'curl', label: 'cURL / SDK' },
]

const baseModelOptions = computed(() => {
  const regular = props.models
    .filter(
      (m) =>
        !m.id.endsWith('-build') &&
        !m.id.endsWith('-build-agent') &&
        m.methods.includes('generateContent') &&
        !m.capabilities?.image_generation,
    )
    .map((m) => m.id)
  return regular.length > 0 ? regular : ['gemini-2.5-pro', 'gemini-2.5-flash']
})

watch(
  () => props.state.keys,
  (keys) => {
    if (keys.length === 0) {
      selectedKeyId.value = ''
      return
    }
    if (!keys.some((k) => k.id === selectedKeyId.value)) {
      selectedKeyId.value = keys[0]!.id
    }
  },
  { immediate: true },
)

const activeKey = computed<BuildApiKey | null>(
  () => props.state.keys.find((k) => k.id === selectedKeyId.value) ?? null,
)

const snippet = computed(() =>
  generateBuildClientSnippet({
    clientId: selectedClient.value,
    addressMode: addressMode.value,
    origin: window.location.origin,
    apiKey: activeKey.value?.key ?? '',
    baseModel: selectedBaseModel.value,
    allowCodingAgent: activeKey.value?.allow_coding_agent ?? false,
    keyScope: activeKey.value?.scope ?? 'hybrid',
  }),
)

const testModelOptions = computed(() => {
  const base = selectedBaseModel.value
  if (addressMode.value === 'dedicated_prefix') {
    return [
      { label: `${base} via /build/v1 (Safe Chat)`, path: '/build/v1/chat/completions', model: base },
      {
        label: `${base} via /build/agent/v1 (Coding Agent)`,
        path: '/build/agent/v1/chat/completions',
        model: base,
      },
    ]
  }
  return [
    { label: `${base} (Playground)`, path: '/v1/chat/completions', model: base },
    { label: `${base}-build (Build Safe Chat)`, path: '/v1/chat/completions', model: `${base}-build` },
    {
      label: `${base}-build-agent (Build Coding Agent)`,
      path: '/v1/chat/completions',
      model: `${base}-build-agent`,
    },
  ]
})

const selectedTestTarget = ref(1)

watch([addressMode, selectedBaseModel], ([mode], [prevMode]) => {
  if (mode !== prevMode) {
    selectedTestTarget.value = mode === 'dedicated_prefix' ? 0 : 1
  }
  selectedTestTarget.value = Math.min(selectedTestTarget.value, testModelOptions.value.length - 1)
  const item = testModelOptions.value[selectedTestTarget.value]
  if (item) testModel.value = item.model
})

function maskKey(key: string): string {
  if (key.length <= 12) return '••••••••'
  return `${key.slice(0, 8)}••••••••${key.slice(-4)}`
}

function openCreateForm(): void {
  editingKeyId.value = null
  formName.value = ''
  formScope.value = 'hybrid'
  formAllowCodingAgent.value = false
  formAllowWebSearch.value = true
  formAllowedAccounts.value = []
  formError.value = ''
  showKeyForm.value = true
}

function openEditForm(key: BuildApiKey): void {
  editingKeyId.value = key.id
  formName.value = key.name
  formScope.value = key.scope
  formAllowCodingAgent.value = key.allow_coding_agent
  formAllowWebSearch.value = key.allow_web_search
  formAllowedAccounts.value = [...key.allowed_accounts]
  formError.value = ''
  showKeyForm.value = true
}

function toggleAllowedAccount(accountId: string, checked: boolean): void {
  if (checked) {
    if (!formAllowedAccounts.value.includes(accountId)) {
      formAllowedAccounts.value = [...formAllowedAccounts.value, accountId]
    }
  } else {
    formAllowedAccounts.value = formAllowedAccounts.value.filter((id) => id !== accountId)
  }
}

async function submitKeyForm(): Promise<void> {
  const trimmed = formName.value.trim()
  if (!trimmed) {
    formError.value = 'Please enter a key name (for example: OpenCode Hybrid or OpenDevin CLI).'
    return
  }
  formError.value = ''
  savingKey.value = true
  try {
    if (editingKeyId.value) {
      const existing = props.state.keys.find((k) => k.id === editingKeyId.value)
      const res = await api.updateBuildKey(editingKeyId.value, {
        name: trimmed,
        scope: formScope.value,
        allow_coding_agent: formAllowCodingAgent.value,
        allow_web_search: formAllowWebSearch.value,
        enabled: existing?.enabled ?? true,
        allowed_accounts: formAllowedAccounts.value,
      })
      emit('updated', res.state)
      emit('notice', `Updated API key "${res.key.name}"`, 'success')
    } else {
      const res = await api.createBuildKey({
        name: trimmed,
        scope: formScope.value,
        allow_coding_agent: formAllowCodingAgent.value,
        allow_web_search: formAllowWebSearch.value,
        allowed_accounts: formAllowedAccounts.value,
      })
      selectedKeyId.value = res.key.id
      emit('updated', res.state)
      emit('notice', `Created API key "${res.key.name}"`, 'success')
    }
    showKeyForm.value = false
  } catch (error) {
    formError.value = errorText(error)
  } finally {
    savingKey.value = false
  }
}

async function toggleKeyEnabled(key: BuildApiKey): Promise<void> {
  try {
    const res = await api.updateBuildKey(key.id, {
      name: key.name,
      scope: key.scope,
      allow_coding_agent: key.allow_coding_agent,
      allow_web_search: key.allow_web_search,
      enabled: !key.enabled,
      allowed_accounts: key.allowed_accounts,
    })
    emit('updated', res.state)
    emit('notice', `${key.name} ${res.key.enabled ? 'enabled' : 'paused'}`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  }
}

async function deleteKey(key: BuildApiKey): Promise<void> {
  try {
    const snapshot = await api.deleteBuildKey(key.id)
    emit('updated', snapshot)
    emit('notice', `Revoked API key "${key.name}"`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  }
}

async function copyText(text: string, marker: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    if (marker === 'snippet') {
      copiedSnippet.value = true
      window.setTimeout(() => (copiedSnippet.value = false), 1800)
    } else {
      copiedKeyId.value = marker
      window.setTimeout(() => {
        if (copiedKeyId.value === marker) copiedKeyId.value = ''
      }, 1800)
    }
    emit('notice', 'Copied to clipboard', 'success')
  } catch {
    emit('notice', 'Clipboard copy failed', 'error')
  }
}

async function runRouteTest(): Promise<void> {
  const target = testModelOptions.value[selectedTestTarget.value] ?? testModelOptions.value[0]!
  testingRoute.value = true
  try {
    testResult.value = await api.testBuildRoute({
      ...(activeKey.value ? { key_id: activeKey.value.id } : {}),
      pathname: target.path,
      model: target.model,
      has_client_tools: testIncludeTools.value,
    })
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    testingRoute.value = false
  }
}
</script>

<template>
  <div class="space-y-8">
    <!-- Section 1: Managed API keys -->
    <section class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-white">Hybrid & Build-only API keys</h3>
          <p class="mt-0.5 text-xs text-gray-400">
            Generate server-issued <span class="font-mono text-gray-300">bld_</span> keys. Use
            <strong class="font-medium text-gray-200">Hybrid</strong> for one-key multi-agent CLI/IDE switching, or
            <strong class="font-medium text-gray-200">Build only</strong> for strict isolation.
          </p>
        </div>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
          @click="openCreateForm"
        >
          <UiIcon name="add" :size="14" />
          New Build / Hybrid key
        </button>
      </div>

      <!-- Inline create/edit form -->
      <form
        v-if="showKeyForm"
        class="space-y-4 rounded-lg border border-line-strong bg-panel p-4"
        @submit.prevent="submitKeyForm"
      >
        <div class="flex items-center justify-between gap-2">
          <h4 class="text-sm font-medium text-white">
            {{ editingKeyId ? 'Edit API key policy' : 'Create Hybrid / Build API key' }}
          </h4>
          <button
            type="button"
            class="rounded p-1 text-gray-400 transition hover:bg-raised hover:text-white"
            aria-label="Close key form"
            @click="showKeyForm = false"
          >
            <UiIcon name="close" :size="14" />
          </button>
        </div>

        <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label class="block space-y-1.5 text-xs">
            <span class="font-medium text-gray-300">Key name</span>
            <input
              v-model="formName"
              type="text"
              maxlength="64"
              placeholder="e.g. OpenCode Hybrid or OpenDevin CLI"
              class="w-full rounded border border-line-strong bg-canvas px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label class="block space-y-1.5 text-xs">
            <span class="font-medium text-gray-300">Key scope</span>
            <select
              v-model="formScope"
              class="w-full rounded border border-line-strong bg-canvas px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
            >
              <option value="hybrid">Hybrid (Playground + Build via model suffix / prefix)</option>
              <option value="build_only">Build only (strictly blocked from Playground)</option>
            </select>
          </label>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="flex cursor-pointer items-start gap-2.5 rounded border border-line bg-canvas px-3 py-2.5 text-xs">
            <input v-model="formAllowCodingAgent" type="checkbox" class="mt-0.5" />
            <span>
              <span class="block font-medium text-gray-200">Allow Coding Agent profile (-build-agent)</span>
              <span class="mt-0.5 block text-gray-500">
                Enables client tool bridge for OpenCode / OpenDevin under 5-minute burst limits. Leave off for Safe Chat only.
              </span>
            </span>
          </label>

          <label class="flex cursor-pointer items-start gap-2.5 rounded border border-line bg-canvas px-3 py-2.5 text-xs">
            <input v-model="formAllowWebSearch" type="checkbox" class="mt-0.5" />
            <span>
              <span class="block font-medium text-gray-200">Allow built-in search_web</span>
              <span class="mt-0.5 block text-gray-500">
                Permits Build channel built-in web search when requested by the client.
              </span>
            </span>
          </label>
        </div>

        <div v-if="state.accounts.length > 0" class="space-y-1.5 text-xs">
          <span class="block font-medium text-gray-300">
            Account binding (optional — leave all unchecked to use any opt-in Build account)
          </span>
          <div class="flex flex-wrap gap-3 pt-1">
            <label
              v-for="acc in state.accounts"
              :key="acc.account_id"
              class="inline-flex cursor-pointer items-center gap-2 text-gray-300"
            >
              <input
                type="checkbox"
                :checked="formAllowedAccounts.includes(acc.account_id)"
                @change="toggleAllowedAccount(acc.account_id, ($event.target as HTMLInputElement).checked)"
              />
              <span>{{ acc.label }}</span>
            </label>
          </div>
        </div>

        <p v-if="formError" role="alert" class="text-xs text-red-400">{{ formError }}</p>

        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            class="rounded border border-line-strong px-3 py-1.5 text-xs text-gray-300 transition hover:text-white"
            @click="showKeyForm = false"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
            :disabled="savingKey"
          >
            {{ editingKeyId ? 'Save key changes' : 'Generate API key' }}
          </button>
        </div>
      </form>

      <!-- Keys empty state or table -->
      <div
        v-if="state.keys.length === 0"
        class="flex flex-col items-center justify-center rounded-lg border border-line bg-panel px-6 py-10 text-center"
      >
        <UiIcon name="accounts" :size="24" class="text-gray-500" />
        <p class="mt-2.5 text-sm font-medium text-gray-200">No Build or Hybrid API keys yet</p>
        <p class="mt-1 max-w-md text-xs text-gray-500">
          Create a Hybrid key to connect OpenCode or OpenDevin CLI with one token while separating Playground, Safe Chat, and Coding Agent routes.
        </p>
        <button
          type="button"
          class="mt-4 inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
          @click="openCreateForm"
        >
          <UiIcon name="add" :size="14" />
          Create first Hybrid key
        </button>
      </div>

      <div v-else class="overflow-x-auto rounded-lg border border-line bg-panel">
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-line text-gray-400">
              <th class="px-4 py-2.5 font-medium">Name</th>
              <th class="px-4 py-2.5 font-medium">Scope & profiles</th>
              <th class="px-4 py-2.5 font-medium">Token</th>
              <th class="px-4 py-2.5 font-medium">Status</th>
              <th class="px-4 py-2.5 font-medium">Today</th>
              <th class="px-4 py-2.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="key in state.keys" :key="key.id" class="align-middle">
              <td class="px-4 py-3 font-medium text-white">{{ key.name }}</td>
              <td class="px-4 py-3 text-gray-300">
                <div>
                  {{ key.scope === 'hybrid' ? 'Hybrid (Playground + Build)' : 'Build only' }}
                </div>
                <div class="mt-0.5 text-[11px] text-gray-500">
                  {{ key.allow_coding_agent ? 'Safe Chat + Coding Agent' : 'Safe Chat only' }} ·
                  {{ key.allowed_accounts.length === 0 ? 'All opt-in accounts' : `${key.allowed_accounts.length} bound account(s)` }}
                </div>
              </td>
              <td class="px-4 py-3 font-mono whitespace-nowrap text-gray-300">
                <div class="inline-flex items-center gap-1.5">
                  <span>{{ revealedKeys[key.id] ? key.key : maskKey(key.key) }}</span>
                  <button
                    type="button"
                    class="rounded p-1 text-gray-400 transition hover:bg-raised hover:text-white"
                    :aria-label="`${revealedKeys[key.id] ? 'Hide' : 'Reveal'} token for ${key.name}`"
                    @click="revealedKeys[key.id] = !revealedKeys[key.id]"
                  >
                    <UiIcon :name="revealedKeys[key.id] ? 'eyeOff' : 'eye'" :size="13" />
                  </button>
                  <button
                    type="button"
                    class="rounded p-1 text-gray-400 transition hover:bg-raised hover:text-white"
                    :aria-label="`Copy token for ${key.name}`"
                    @click="copyText(key.key, key.id)"
                  >
                    <UiIcon :name="copiedKeyId === key.id ? 'check' : 'copy'" :size="13" />
                  </button>
                </div>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <span
                  class="inline-flex items-center gap-1 font-medium"
                  :class="key.enabled ? 'text-green-400' : 'text-gray-500'"
                >
                  <UiIcon :name="key.enabled ? 'success' : 'disable'" :size="13" />
                  {{ key.enabled ? 'Active' : 'Paused' }}
                </span>
              </td>
              <td class="px-4 py-3 font-mono text-gray-300 tabular-nums">
                {{ key.requests_today }}
              </td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    class="rounded border border-line-strong px-2 py-1 text-xs text-gray-300 transition hover:text-white"
                    :aria-label="`${key.enabled ? 'Pause' : 'Resume'} ${key.name}`"
                    @click="toggleKeyEnabled(key)"
                  >
                    {{ key.enabled ? 'Pause' : 'Resume' }}
                  </button>
                  <button
                    type="button"
                    class="rounded border border-line-strong p-1 text-gray-400 transition hover:text-white"
                    :aria-label="`Edit ${key.name}`"
                    @click="openEditForm(key)"
                  >
                    <UiIcon name="edit" :size="13" />
                  </button>
                  <button
                    type="button"
                    class="rounded border border-line-strong p-1 text-gray-400 transition hover:text-red-400"
                    :aria-label="`Delete ${key.name}`"
                    @click="deleteKey(key)"
                  >
                    <UiIcon name="trash" :size="13" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Section 2: Client & Multi-Agent CLI Config Generator -->
    <section class="space-y-4 border-t border-line pt-6">
      <div>
        <h3 class="text-sm font-semibold text-white">Client & multi-agent CLI configuration</h3>
        <p class="mt-0.5 text-xs text-gray-400">
          Pick a key, client, and addressing mode. Use Unified <span class="font-mono">/v1</span> + suffixes for single-key model switching, or Dedicated <span class="font-mono">/build/v1</span> for CLIs that reject custom suffixes.
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label class="block space-y-1 text-xs">
          <span class="font-medium text-gray-400">Selected API key</span>
          <select
            v-model="selectedKeyId"
            class="w-full rounded border border-line-strong bg-panel px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
          >
            <option v-if="state.keys.length === 0" value="">Placeholder key (create one above)</option>
            <option v-for="key in state.keys" :key="key.id" :value="key.id">
              {{ key.name }} · {{ key.scope === 'hybrid' ? 'Hybrid' : 'Build only' }}
            </option>
          </select>
        </label>

        <label class="block space-y-1 text-xs">
          <span class="font-medium text-gray-400">Base model</span>
          <select
            v-model="selectedBaseModel"
            class="w-full rounded border border-line-strong bg-panel px-2.5 py-2 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
          >
            <option v-for="m in baseModelOptions" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>

        <div class="space-y-1 text-xs">
          <span class="block font-medium text-gray-400">Addressing mode</span>
          <div class="grid grid-cols-2 rounded border border-line-strong bg-panel p-0.5">
            <button
              type="button"
              class="rounded px-2 py-1.5 text-xs font-medium transition"
              :class="
                addressMode === 'unified_suffix'
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-400 hover:text-white'
              "
              @click="addressMode = 'unified_suffix'"
            >
              Unified /v1 + suffix
            </button>
            <button
              type="button"
              class="rounded px-2 py-1.5 text-xs font-medium transition"
              :class="
                addressMode === 'dedicated_prefix'
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-400 hover:text-white'
              "
              @click="addressMode = 'dedicated_prefix'"
            >
              Dedicated /build/v1
            </button>
          </div>
        </div>
      </div>

      <!-- Client selector bar -->
      <div class="flex flex-wrap gap-1.5" role="tablist" aria-label="Target client">
        <button
          v-for="client in clientOptions"
          :key="client.id"
          type="button"
          role="tab"
          :aria-selected="selectedClient === client.id"
          class="rounded border px-3 py-1.5 text-xs font-medium transition"
          :class="
            selectedClient === client.id
              ? 'border-blue-500 bg-blue-600 text-white'
              : 'border-line bg-panel text-gray-400 hover:border-line-strong hover:text-white'
          "
          @click="selectedClient = client.id"
        >
          {{ client.label }}
        </button>
      </div>

      <!-- Generated config display -->
      <div class="overflow-hidden rounded-lg border border-line bg-panel">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div>
            <span class="text-xs font-semibold text-white">{{ snippet.title }}</span>
            <span class="mx-2 text-gray-600">·</span>
            <span class="font-mono text-xs text-gray-400">{{ snippet.filename }}</span>
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-200 transition hover:text-white"
            @click="copyText(snippet.content, 'snippet')"
          >
            <UiIcon :name="copiedSnippet ? 'check' : 'copy'" :size="13" />
            {{ copiedSnippet ? 'Copied' : 'Copy config' }}
          </button>
        </div>
        <pre class="overflow-x-auto bg-canvas p-4 font-mono text-xs leading-relaxed text-gray-200"><code>{{ snippet.content }}</code></pre>
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-xs text-gray-400">
          <span>{{ snippet.notes[0] }}</span>
          <span class="font-mono text-gray-500">Base URL: {{ snippet.baseUrl }}</span>
        </div>
      </div>
    </section>

    <!-- Section 3: Live Route & Guardrail Check -->
    <section class="space-y-3 border-t border-line pt-6">
      <div>
        <h3 class="text-sm font-semibold text-white">Live route & safety guard check</h3>
        <p class="mt-0.5 text-xs text-gray-400">
          Verify which models your selected key sees and whether Build Safety Guard permits or blocks a request before connecting your IDE or CLI.
        </p>
      </div>

      <div class="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-panel p-4">
        <label class="min-w-60 flex-1 space-y-1 text-xs">
          <span class="font-medium text-gray-400">Test route & model</span>
          <select
            v-model.number="selectedTestTarget"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-2 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
          >
            <option v-for="(opt, idx) in testModelOptions" :key="opt.label" :value="idx">
              {{ opt.label }}
            </option>
          </select>
        </label>

        <label class="inline-flex h-9 cursor-pointer items-center gap-2 text-xs text-gray-300">
          <input v-model="testIncludeTools" type="checkbox" />
          <span>Simulate client tools</span>
        </label>

        <button
          type="button"
          class="inline-flex h-9 items-center gap-1.5 rounded bg-blue-600 px-3.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="testingRoute"
          @click="runRouteTest"
        >
          <UiIcon :name="testingRoute ? 'spinner' : 'play'" :size="13" />
          Run route test
        </button>
      </div>

      <div
        v-if="testResult"
        class="space-y-3 rounded-lg border border-line bg-panel p-4 text-xs"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span
            class="inline-flex items-center gap-1.5 font-semibold"
            :class="testResult.decision.allowed ? 'text-green-400' : 'text-red-400'"
          >
            <UiIcon :name="testResult.decision.allowed ? 'success' : 'warning'" :size="15" />
            {{ testResult.decision.allowed ? 'Allowed by Build Safety Guard' : `Blocked (${testResult.decision.code})` }}
          </span>
          <span class="font-mono text-gray-400">
            Scope: {{ testResult.auth_scope }} · Profile: {{ testResult.route.profile }}
          </span>
        </div>

        <p v-if="testResult.decision.message" class="text-gray-300">
          {{ testResult.decision.message }}
        </p>
        <p v-else-if="testResult.decision.accountLabel" class="text-gray-300">
          Selected Build account:
          <span class="font-mono text-white">{{ testResult.decision.accountLabel }}</span>
          <span v-if="testResult.decision.stripClientTools" class="text-amber-300">
            · Client tools stripped (Safe Chat policy)
          </span>
        </p>

        <div class="border-t border-line pt-2.5">
          <span class="text-gray-400">Visible models on this endpoint ({{ testResult.visible_models.length }}): </span>
          <span class="font-mono text-gray-200">
            {{ testResult.visible_models.length > 0 ? testResult.visible_models.join(', ') : 'None' }}
          </span>
        </div>
      </div>
    </section>
  </div>
</template>
