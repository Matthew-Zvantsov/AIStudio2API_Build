<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { api } from '@/api'
import {
  BUILD_CLIENTS,
  generateBuildClientSnippet,
  resolveBuildBaseModels,
  resolveEffectiveBaseModel,
  type BuildAddressingMode,
  type BuildClientId,
} from '@/build/clientSnippets'
import { useI18n } from '@/i18n'
import type {
  BuildAccountState,
  BuildApiKey,
  BuildKeyScope,
  BuildRouteTestResult,
  BuildStateSnapshot,
  Model,
} from '@/types'
import UiIcon from '@/components/UiIcon.vue'
import UiSelect from '@/components/UiSelect.vue'

const props = defineProps<{
  state: BuildStateSnapshot
  models: Model[]
  serviceState?: 'unavailable' | 'running' | 'launching' | 'stopping' | 'stopped' | undefined
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  refresh: []
  startService: []
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

const keys = computed<BuildApiKey[]>(() =>
  Array.isArray(props.state.keys)
    ? props.state.keys.map((k) => ({
        ...k,
        allowed_accounts: Array.isArray(k.allowed_accounts) ? k.allowed_accounts : [],
      }))
    : [],
)

const accounts = computed<BuildAccountState[]>(() =>
  Array.isArray(props.state.accounts) ? props.state.accounts : [],
)

const baseModelOptions = computed(() => resolveBuildBaseModels(props.models))
const serviceRunning = computed(() => props.serviceState === 'running')
const catalogReady = computed(() => serviceRunning.value && baseModelOptions.value.length > 0)
const baseModelPlaceholderLabel = computed(() => {
  if (props.serviceState === 'launching') return 'Starting service & loading models...'
  if (props.serviceState === 'running') return 'Loading catalog models...'
  return 'Start generation service to load models'
})

// Create / edit key form state
const creatingKey = ref(false)
const savingKeyId = ref('')
const revealedKeys = ref<Record<string, boolean>>({})
const keyForm = reactive({
  name: '',
  scope: 'hybrid' as BuildKeyScope,
  allow_coding_agent: false,
  allow_web_search: true,
  allowed_accounts: [] as string[],
})

// Client configuration generator state
const selectedKeyId = ref('')
const selectedClient = ref<BuildClientId>('opencode')
const addressingMode = ref<BuildAddressingMode>('unified_suffix')
const selectedBaseModel = ref(baseModelOptions.value[0]?.id ?? '')

// Route test state
const testKeyId = ref('')
const testPathname = ref('/v1/chat/completions')
const testModel = ref(selectedBaseModel.value ? `${selectedBaseModel.value}-build` : '')
const testHasClientTools = ref(false)
const testingRoute = ref(false)
const testResult = ref<BuildRouteTestResult | null>(null)
const testError = ref('')
const testModelDirty = ref(false)

watch(
  [baseModelOptions, serviceRunning],
  ([options, running]) => {
    const effective = running ? resolveEffectiveBaseModel(selectedBaseModel.value, options) : ''
    if (selectedBaseModel.value !== effective) {
      selectedBaseModel.value = effective
    }
  },
  { immediate: true },
)

watch(selectedBaseModel, (nextModel) => {
  if (!testModelDirty.value) {
    testModel.value = !nextModel
      ? ''
      : testPathname.value.startsWith('/build')
        ? nextModel
        : `${nextModel}-build`
  }
})

watch(testPathname, (nextPath) => {
  if (!testModelDirty.value) {
    testModel.value = !selectedBaseModel.value
      ? ''
      : nextPath.startsWith('/build')
        ? selectedBaseModel.value
        : `${selectedBaseModel.value}-build`
  }
})

watch(
  keys,
  (nextKeys) => {
    if (selectedKeyId.value && !nextKeys.some((k) => k.id === selectedKeyId.value)) {
      selectedKeyId.value = nextKeys[0]?.id ?? ''
    } else if (!selectedKeyId.value && nextKeys.length > 0) {
      selectedKeyId.value = nextKeys[0]!.id
    }
    if (testKeyId.value && !nextKeys.some((k) => k.id === testKeyId.value)) {
      testKeyId.value = nextKeys[0]?.id ?? ''
    } else if (!testKeyId.value && nextKeys.length > 0) {
      testKeyId.value = nextKeys[0]!.id
    }
  },
  { immediate: true },
)

const selectedKey = computed<BuildApiKey | null>(
  () => keys.value.find((k) => k.id === selectedKeyId.value) ?? null,
)

const origin = computed(() =>
  typeof window !== 'undefined' && window.location.origin
    ? window.location.origin
    : 'http://127.0.0.1:3000',
)

const snippet = computed(() =>
  generateBuildClientSnippet({
    client: selectedClient.value,
    mode: addressingMode.value,
    origin: origin.value,
    baseModel: catalogReady.value ? selectedBaseModel.value : '',
    key: selectedKey.value,
    safeChatToolPolicy: props.state.config.safe_chat_tool_policy,
  }),
)

function maskKey(secret: string): string {
  if (secret.length <= 12) return '••••••••••••'
  return `${secret.slice(0, 8)}••••••••${secret.slice(-4)}`
}

function toggleReveal(id: string): void {
  revealedKeys.value = { ...revealedKeys.value, [id]: !revealedKeys.value[id] }
}

function toggleDraftAccount(accountId: string, checked: boolean): void {
  const next = new Set(keyForm.allowed_accounts)
  if (checked) next.add(accountId)
  else next.delete(accountId)
  keyForm.allowed_accounts = [...next]
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    emit('notice', `${label} copied to clipboard.`, 'success')
  } catch {
    emit('notice', `Failed to copy ${label}.`, 'error')
  }
}

async function createKey(): Promise<void> {
  const trimmed = keyForm.name.trim()
  if (!trimmed) {
    emit('notice', 'Enter a name for the new Build API key.', 'error')
    return
  }
  creatingKey.value = true
  try {
    const res = await api.createBuildKey({
      name: trimmed,
      scope: keyForm.scope,
      allow_coding_agent: keyForm.allow_coding_agent,
      allow_web_search: keyForm.allow_web_search,
      allowed_accounts: keyForm.allowed_accounts,
    })
    emit('updated', res.state)
    selectedKeyId.value = res.key.id
    testKeyId.value = res.key.id
    revealedKeys.value = { ...revealedKeys.value, [res.key.id]: true }
    keyForm.name = ''
    keyForm.allowed_accounts = []
    emit('notice', `Generated API key "${res.key.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    creatingKey.value = false
  }
}

async function patchKey(
  item: BuildApiKey,
  patch: Partial<Pick<BuildApiKey, 'enabled' | 'scope' | 'allow_coding_agent' | 'allow_web_search'>>,
): Promise<void> {
  savingKeyId.value = item.id
  try {
    const res = await api.updateBuildKey(item.id, {
      name: item.name,
      scope: patch.scope ?? item.scope,
      allow_coding_agent: patch.allow_coding_agent ?? item.allow_coding_agent,
      allow_web_search: patch.allow_web_search ?? item.allow_web_search,
      enabled: patch.enabled ?? item.enabled,
      allowed_accounts: item.allowed_accounts,
    })
    emit('updated', res.state)
    emit('notice', `Updated API key "${res.key.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    savingKeyId.value = ''
  }
}

async function deleteKey(item: BuildApiKey): Promise<void> {
  savingKeyId.value = item.id
  try {
    const next = await api.deleteBuildKey(item.id)
    emit('updated', next)
    emit('notice', `Revoked API key "${item.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    savingKeyId.value = ''
  }
}

async function runRouteTest(): Promise<void> {
  const modelValue =
    testModel.value.trim() ||
    (selectedBaseModel.value ? `${selectedBaseModel.value}-build` : '')
  if (!modelValue) {
    testResult.value = null
    testError.value = 'Start the generation service or enter a model name to test a route.'
    return
  }
  testingRoute.value = true
  testError.value = ''
  try {
    const result = await api.testBuildRoute({
      ...(testKeyId.value ? { key_id: testKeyId.value } : {}),
      pathname: testPathname.value,
      model: modelValue,
      has_client_tools: testHasClientTools.value,
    })
    testResult.value = result
    emit('refresh')
  } catch (error) {
    testResult.value = null
    const message = errorText(error)
    testError.value = message
    emit('notice', message, 'error')
  } finally {
    testingRoute.value = false
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Managed API Keys -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Managed Build API keys</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Issue Hybrid keys (Playground + Build) or Build-only keys scoped to specific opt-in
          accounts. Main proxy keys remain blocked from Build while strict isolation is enforced.
        </p>
      </div>

      <!-- New key form -->
      <form
        class="grid gap-4 border-b border-line px-5 py-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_auto] lg:items-end"
        @submit.prevent="createKey"
      >
        <div>
          <label for="build-new-key-name" class="mb-1 block text-xs text-gray-400">Key name</label>
          <input
            id="build-new-key-name"
            v-model="keyForm.name"
            type="text"
            maxlength="64"
            placeholder="e.g. OpenCode Local"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-white placeholder:text-gray-600 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div>
          <label class="mb-1 block text-xs text-gray-400">Key scope</label>
          <UiSelect
            v-model="keyForm.scope"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
            aria-label="Key scope"
          >
            <option value="hybrid">Hybrid (Playground + Build)</option>
            <option value="build_only">Build only (Isolated)</option>
          </UiSelect>
        </div>

        <button
          type="submit"
          class="inline-flex h-[32px] items-center justify-center gap-1.5 rounded bg-blue-600 px-3.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="creatingKey"
        >
          <UiIcon
            :name="creatingKey ? 'spinner' : 'add'"
            :size="13"
            :class="creatingKey ? 'animate-spin' : ''"
          />
          <span>Generate key</span>
        </button>

        <div class="flex flex-wrap items-center gap-5 lg:col-span-3">
          <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gray-300">
            <input v-model="keyForm.allow_coding_agent" type="checkbox" />
            <span>Allow Coding Agent (<code class="font-mono [font-variant-ligatures:none]">-build-agent</code>)</span>
          </label>
          <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gray-300">
            <input v-model="keyForm.allow_web_search" type="checkbox" />
            <span>Allow web search</span>
          </label>
        </div>

        <div v-if="accounts.length > 0" class="lg:col-span-3">
          <div class="mb-1.5 text-xs text-gray-500">
            Pin to specific opt-in accounts (optional — leave unchecked to use any opted-in account)
          </div>
          <div class="flex flex-wrap gap-3">
            <label
              v-for="account in accounts"
              :key="account.account_id"
              class="inline-flex cursor-pointer items-center gap-2 rounded border border-line bg-canvas px-2.5 py-1 text-xs text-gray-300"
            >
              <input
                type="checkbox"
                :checked="keyForm.allowed_accounts.includes(account.account_id)"
                @change="
                  toggleDraftAccount(account.account_id, ($event.target as HTMLInputElement).checked)
                "
              />
              <span>{{ account.label }}</span>
            </label>
          </div>
        </div>
      </form>

      <!-- Existing keys list -->
      <div v-if="keys.length === 0" class="px-5 py-8 text-center text-xs text-gray-500">
        No Build API keys created yet. Generate one above to configure coding clients.
      </div>
      <div v-else class="divide-y divide-line/60">
        <div
          v-for="item in keys"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
        >
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-2.5">
              <span class="text-xs font-semibold text-white">{{ item.name }}</span>
              <span class="font-mono text-[11px] text-blue-400">
                {{ item.scope === 'build_only' ? 'Build only' : 'Hybrid' }}
              </span>
              <span
                class="text-[11px] font-medium"
                :class="item.enabled ? 'text-green-400' : 'text-gray-500'"
              >
                · {{ item.enabled ? 'Active' : 'Disabled' }}
              </span>
              <span class="font-mono text-[11px] text-gray-500 tabular-nums">
                · {{ item.requests_today }} req today
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <code class="font-mono text-xs text-gray-300">
                {{ revealedKeys[item.id] ? item.key : maskKey(item.key) }}
              </code>
              <button
                type="button"
                class="rounded p-1 text-gray-400 transition hover:bg-raised hover:text-white"
                :aria-label="revealedKeys[item.id] ? 'Hide key' : 'Reveal key'"
                @click="toggleReveal(item.id)"
              >
                <UiIcon :name="revealedKeys[item.id] ? 'eyeOff' : 'eye'" :size="13" />
              </button>
              <button
                type="button"
                class="rounded p-1 text-gray-400 transition hover:bg-raised hover:text-white"
                aria-label="Copy key"
                @click="copyText(item.key, `API key ${item.name}`)"
              >
                <UiIcon name="copy" :size="13" />
              </button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <label class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-gray-300">
              <input
                type="checkbox"
                :checked="item.allow_coding_agent"
                :disabled="savingKeyId === item.id"
                @change="
                  patchKey(item, {
                    allow_coding_agent: ($event.target as HTMLInputElement).checked,
                  })
                "
              />
              <span>Coding Agent</span>
            </label>
            <label class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-gray-300">
              <input
                type="checkbox"
                :checked="item.enabled"
                :disabled="savingKeyId === item.id"
                @change="patchKey(item, { enabled: ($event.target as HTMLInputElement).checked })"
              />
              <span>Enabled</span>
            </label>
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-300 transition hover:border-red-500/60 hover:text-red-300 disabled:opacity-50"
              :disabled="savingKeyId === item.id"
              @click="deleteKey(item)"
            >
              <UiIcon name="trash" :size="12" />
              <span>Revoke</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Client & multi-agent CLI configuration -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Client &amp; multi-agent CLI configuration</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Generate ready-to-paste configs bound to your chosen Build API key and catalog model.
        </p>
      </div>

      <div class="space-y-4 px-5 py-4">
        <div
          v-if="!catalogReady"
          class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <UiIcon name="warning" :size="14" class="shrink-0 text-amber-300" />
            <span>
              {{
                serviceState === 'launching'
                  ? 'Starting generation service and fetching your live model catalog...'
                  : serviceState === 'running'
                    ? 'Waiting for live model catalog from your connected Google account.'
                    : 'Start the generation service to load your live model catalog before choosing a base model or copying a client config.'
              }}
            </span>
          </div>
          <button
            v-if="serviceState === 'stopped' || serviceState === 'launching'"
            type="button"
            class="inline-flex shrink-0 items-center gap-1.5 rounded bg-amber-500/20 px-3 py-1 text-xs font-medium text-amber-100 ring-1 ring-amber-400/40 transition hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-60"
            :disabled="serviceState === 'launching'"
            @click="emit('startService')"
          >
            <UiIcon
              :name="serviceState === 'launching' ? 'spinner' : 'play'"
              :size="12"
              :class="serviceState === 'launching' ? 'animate-spin' : ''"
            />
            <span>{{ serviceState === 'launching' ? 'Starting...' : 'Start service' }}</span>
          </button>
        </div>

        <div class="grid gap-3 md:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs text-gray-400">API key</label>
            <UiSelect
              v-model="selectedKeyId"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
              aria-label="Configuration API key"
            >
              <option value="">Placeholder (&lt;YOUR_BUILD_API_KEY&gt;)</option>
              <option v-for="item in keys" :key="item.id" :value="item.id">
                {{ item.name }} ({{ item.scope === 'build_only' ? 'Build only' : 'Hybrid' }})
              </option>
            </UiSelect>
          </div>

          <div>
            <label class="mb-1 block text-xs text-gray-400">Base model</label>
            <UiSelect
              v-model="selectedBaseModel"
              :disabled="!catalogReady"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              aria-label="Base model"
            >
              <option v-if="!catalogReady" value="" disabled>
                {{ baseModelPlaceholderLabel }}
              </option>
              <option v-for="model in baseModelOptions" :key="model.id" :value="model.id">
                {{ model.id }} — {{ model.name }}
              </option>
            </UiSelect>
          </div>

          <div>
            <label class="mb-1 block text-xs text-gray-400">Addressing mode</label>
            <UiSelect
              v-model="addressingMode"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
              aria-label="Addressing mode"
            >
              <option value="unified_suffix">Unified /v1 + -build / -build-agent suffix</option>
              <option value="dedicated_prefix">Dedicated /build/v1 or /build/agent/v1 prefix</option>
            </UiSelect>
          </div>
        </div>

        <!-- Client selector strip -->
        <div class="flex flex-wrap gap-1.5 border-b border-line pb-3">
          <button
            v-for="client in BUILD_CLIENTS"
            :key="client.id"
            type="button"
            class="rounded border px-3 py-1.5 text-xs font-medium transition"
            :class="
              selectedClient === client.id
                ? 'border-blue-500 bg-blue-600 text-white'
                : 'border-line bg-canvas text-gray-300 hover:border-line-strong hover:text-white'
            "
            @click="selectedClient = client.id"
          >
            {{ client.label }}
          </button>
        </div>

        <!-- Snippet preview -->
        <div class="overflow-hidden rounded-md border border-line bg-canvas">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised/50 px-4 py-2">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="font-medium text-white">{{ snippet.title }}</span>
              <span class="font-mono text-[11px] text-gray-500">{{ snippet.filename }}</span>
              <span
                class="font-mono text-[11px] [font-variant-ligatures:none]"
                :class="catalogReady ? 'text-blue-400' : 'text-amber-300'"
              >
                {{ snippet.modelId }}
              </span>
            </div>
            <button
              type="button"
              :disabled="!catalogReady"
              class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-panel px-2.5 py-1 text-xs font-medium text-gray-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              @click="copyText(snippet.code, snippet.title)"
            >
              <UiIcon name="copy" :size="12" />
              <span>Copy config</span>
            </button>
          </div>
          <pre
            class="overflow-x-auto p-4 font-mono text-xs leading-5 text-gray-200 [font-variant-ligatures:none]"
          ><code>{{ snippet.code }}</code></pre>
          <div class="border-t border-line px-4 py-2 text-[11px] text-gray-500">
            {{ snippet.note }}
          </div>
        </div>
      </div>
    </section>

    <!-- Live route & safety guard check -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Live route &amp; safety guard check</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Simulate an incoming request against the active Build guardrails, key scope, and opt-in
          account pool without sending upstream traffic.
        </p>
      </div>

      <form class="space-y-4 px-5 py-4" @submit.prevent="runRouteTest">
        <div class="grid gap-3 md:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs text-gray-400">Test key</label>
            <UiSelect
              v-model="testKeyId"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
              aria-label="Route test key"
            >
              <option value="">No key / Proxy default</option>
              <option v-for="item in keys" :key="item.id" :value="item.id">
                {{ item.name }} ({{ item.scope === 'build_only' ? 'Build only' : 'Hybrid' }})
              </option>
            </UiSelect>
          </div>

          <div>
            <label class="mb-1 block text-xs text-gray-400">Request path</label>
            <UiSelect
              v-model="testPathname"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
              aria-label="Route test pathname"
            >
              <option value="/v1/chat/completions">/v1/chat/completions</option>
              <option value="/build/v1/chat/completions">/build/v1/chat/completions</option>
              <option value="/build/agent/v1/chat/completions">/build/agent/v1/chat/completions</option>
              <option value="/v1/messages">/v1/messages (Anthropic)</option>
            </UiSelect>
          </div>

          <div>
            <label for="build-route-test-model" class="mb-1 block text-xs text-gray-400">
              Requested model
            </label>
            <input
              id="build-route-test-model"
              v-model="testModel"
              type="text"
              placeholder="e.g. gemini-4-neon-build"
              class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white placeholder:text-gray-600 focus:border-blue-500 focus:outline-none [font-variant-ligatures:none]"
              @input="testModelDirty = true"
            />
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3">
          <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gray-300">
            <input v-model="testHasClientTools" type="checkbox" />
            <span>Simulate request containing client tool declarations</span>
          </label>

          <button
            type="submit"
            class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
            :disabled="testingRoute"
          >
            <UiIcon
              :name="testingRoute ? 'spinner' : 'play'"
              :size="13"
              :class="testingRoute ? 'animate-spin' : ''"
            />
            <span>Run route test</span>
          </button>
        </div>

        <div
          v-if="testError"
          class="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-300"
        >
          {{ testError }}
        </div>

        <div
          v-if="testResult"
          class="space-y-3 rounded-md border px-4 py-3.5 text-xs"
          :class="
            testResult.decision.allowed
              ? 'border-green-600/40 bg-canvas'
              : 'border-amber-600/40 bg-canvas'
          "
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 font-semibold">
              <UiIcon
                :name="testResult.decision.allowed ? 'success' : 'warning'"
                :size="15"
                :class="testResult.decision.allowed ? 'text-green-400' : 'text-amber-300'"
              />
              <span :class="testResult.decision.allowed ? 'text-green-400' : 'text-amber-300'">
                {{ testResult.decision.allowed ? 'Route allowed' : 'Route blocked by guardrail' }}
              </span>
            </div>
            <span class="font-mono text-[11px] text-gray-400">
              auth_scope={{ testResult.auth_scope }} · profile={{ testResult.route.profile }}
            </span>
          </div>

          <p v-if="testResult.decision.message" class="text-gray-300">
            <span v-if="testResult.decision.code" class="mr-1.5 font-mono text-amber-300">
              [{{ testResult.decision.code }}]
            </span>
            {{ testResult.decision.message }}
          </p>

          <dl class="grid gap-3 border-t border-line pt-3 font-mono text-[11px] sm:grid-cols-4">
            <div>
              <dt class="text-gray-500">Resolved base model</dt>
              <dd class="mt-0.5 text-gray-200 [font-variant-ligatures:none]">
                {{ testResult.route.baseModel || '—' }}
              </dd>
            </div>
            <div>
              <dt class="text-gray-500">Selected account</dt>
              <dd class="mt-0.5 text-gray-200">
                {{ testResult.decision.accountLabel || 'Playground pool' }}
              </dd>
            </div>
            <div>
              <dt class="text-gray-500">Client tools</dt>
              <dd class="mt-0.5 text-gray-200">
                {{ testResult.decision.stripClientTools ? 'Stripped for Safe Chat' : 'Preserved' }}
              </dd>
            </div>
            <div>
              <dt class="text-gray-500">Visible models</dt>
              <dd class="mt-0.5 text-gray-200 tabular-nums">
                {{ (testResult.visible_models ?? []).length }} models
              </dd>
            </div>
          </dl>
        </div>
      </form>
    </section>
  </div>
</template>
