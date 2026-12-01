<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { api } from '@/api'
import { maskKey } from '@/apikey'
import {
  allowedProfilesForKey,
  extractBaseChatModels,
  generateBuildClientSnippet,
  type BuildClientId,
  type BuildDefaultProfile,
  type BuildModelSelectionMode,
} from '@/build/clientSnippets'
import { useI18n } from '@/i18n'
import type {
  BuildApiKey,
  BuildKeyScope,
  BuildRouteTestResult,
  BuildStateSnapshot,
  Model,
} from '@/types'
import CopyButton from '@/components/CopyButton.vue'
import UiIcon from '@/components/UiIcon.vue'
import UiSelect from '@/components/UiSelect.vue'
import UiSwitch from '@/components/UiSwitch.vue'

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
const origin = window.location.origin

// Create key form
const createForm = reactive({
  name: '',
  scope: 'hybrid' as BuildKeyScope,
  allow_coding_agent: true,
  allow_web_search: false,
})
const creating = ref(false)
const busyKeyId = ref('')
const revealedKeys = reactive(new Set<string>())

// Client snippet generator state
const selectedKeyId = ref('')
const clientId = ref<BuildClientId>('opencode')
const modelSelectionMode = ref<BuildModelSelectionMode>('all_allowed')
const baseModelId = ref('')
const defaultProfile = ref<BuildDefaultProfile>('coding_agent')

const clientTabs: { id: BuildClientId; label: string }[] = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cherry-studio', label: 'Cherry Studio' },
  { id: 'sillytavern', label: 'SillyTavern' },
  { id: 'curl', label: 'cURL' },
]

const baseChatModels = computed(() => extractBaseChatModels(props.models))

watch(
  () => props.state.keys,
  (keys) => {
    if (keys.length === 0) {
      selectedKeyId.value = ''
      return
    }
    if (!keys.some((item) => item.id === selectedKeyId.value)) {
      selectedKeyId.value = keys[0]!.id
    }
  },
  { immediate: true },
)

watch(
  baseChatModels,
  (list) => {
    if (list.length === 0) {
      if (!baseModelId.value) baseModelId.value = 'gemini-2.5-pro'
      return
    }
    if (!list.some((item) => item.id === baseModelId.value)) {
      const preferred =
        list.find((item) => item.id.includes('gemini-2.5-pro')) ??
        list.find((item) => item.id.includes('gemini-3')) ??
        list[0]!
      baseModelId.value = preferred.id
    }
  },
  { immediate: true },
)

const selectedKey = computed<BuildApiKey | null>(
  () => props.state.keys.find((item) => item.id === selectedKeyId.value) ?? null,
)

const availableProfiles = computed<BuildDefaultProfile[]>(() =>
  allowedProfilesForKey(selectedKey.value),
)

watch(
  availableProfiles,
  (profiles) => {
    if (!profiles.includes(defaultProfile.value)) {
      defaultProfile.value = profiles.at(-1) ?? 'safe_chat'
    }
  },
  { immediate: true },
)

const profileLabels: Record<BuildDefaultProfile, string> = {
  playground: 'Playground (Standard)',
  safe_chat: 'Safe Chat (-build)',
  coding_agent: 'Coding Agent (-build-agent)',
}

const supportsModelModeToggle = computed(
  () => clientId.value === 'opencode' || clientId.value === 'cherry-studio',
)

const snippet = computed(() =>
  generateBuildClientSnippet({
    clientId: clientId.value,
    origin,
    key: selectedKey.value,
    baseModelId: baseModelId.value || 'gemini-2.5-pro',
    catalogModels: props.models,
    modelSelectionMode: modelSelectionMode.value,
    defaultProfile: defaultProfile.value,
    buildSafeEnabled: props.state.config.enabled,
    strictIsolation: props.state.config.strict_isolation,
  }),
)

function toggleReveal(id: string): void {
  if (revealedKeys.has(id)) revealedKeys.delete(id)
  else revealedKeys.add(id)
}

async function createKey(): Promise<void> {
  const name = createForm.name.trim()
  if (!name) {
    emit('notice', 'Please enter a key name.', 'error')
    return
  }
  creating.value = true
  try {
    const result = await api.createBuildKey({
      name,
      scope: createForm.scope,
      allow_coding_agent: createForm.allow_coding_agent,
      allow_web_search: createForm.allow_web_search,
      allowed_accounts: [],
    })
    emit('updated', result.state)
    selectedKeyId.value = result.key.id
    revealedKeys.add(result.key.id)
    createForm.name = ''
    emit('notice', `API key "${result.key.name}" created.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    creating.value = false
  }
}

async function toggleKeyField(
  item: BuildApiKey,
  patch: Partial<Pick<BuildApiKey, 'enabled' | 'allow_coding_agent'>>,
): Promise<void> {
  busyKeyId.value = item.id
  try {
    const result = await api.updateBuildKey(item.id, {
      name: item.name,
      scope: item.scope,
      allow_coding_agent: patch.allow_coding_agent ?? item.allow_coding_agent,
      allow_web_search: item.allow_web_search,
      enabled: patch.enabled ?? item.enabled,
      allowed_accounts: item.allowed_accounts,
    })
    emit('updated', result.state)
    emit('notice', `Updated key "${item.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyKeyId.value = ''
  }
}

async function removeKey(item: BuildApiKey): Promise<void> {
  busyKeyId.value = item.id
  try {
    const next = await api.deleteBuildKey(item.id)
    emit('updated', next)
    emit('notice', `Deleted key "${item.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyKeyId.value = ''
  }
}

// Live Route Simulator
const testPathname = ref('/v1/chat/completions')
const testModel = ref('')
const testHasTools = ref(true)
const testingRoute = ref(false)
const routeResult = ref<BuildRouteTestResult | null>(null)

watch(
  () => snippet.value.defaultModelId,
  (next) => {
    if (!testModel.value) testModel.value = next
  },
  { immediate: true },
)

async function runRouteTest(): Promise<void> {
  testingRoute.value = true
  try {
    routeResult.value = await api.testBuildRoute({
      ...(selectedKeyId.value ? { key_id: selectedKeyId.value } : {}),
      pathname: testPathname.value.trim() || '/v1/chat/completions',
      model: testModel.value.trim() || snippet.value.defaultModelId,
      has_client_tools: testHasTools.value,
    })
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    testingRoute.value = false
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Create & Manage Keys -->
    <div class="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <form
        class="space-y-4 rounded-lg border border-line bg-panel p-5"
        @submit.prevent="createKey"
      >
        <div>
          <h2 class="text-sm font-semibold text-white">Create Build API Key</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Keys start with <code class="font-mono text-gray-300">bld_</code> and are active only
            while Build Safe Mode is enabled.
          </p>
        </div>

        <label class="block space-y-1 text-xs text-gray-400">
          <span>Key name</span>
          <input
            v-model="createForm.name"
            type="text"
            placeholder="e.g. OpenCode Daily"
            class="w-full rounded border border-line bg-canvas px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
          />
        </label>

        <label class="block space-y-1 text-xs text-gray-400">
          <span>Scope</span>
          <UiSelect
            v-model="createForm.scope"
            class="w-full rounded border border-line bg-canvas px-3 py-2 text-xs text-white"
          >
            <option value="hybrid">Hybrid (Playground + Build Safe Chat / Agent)</option>
            <option value="build_only">Build Only (-build / -build-agent only)</option>
          </UiSelect>
        </label>

        <div class="space-y-2.5 border-t border-line pt-3">
          <label
            for="create-key-coding-agent"
            class="flex items-center justify-between gap-2 text-xs text-gray-300"
          >
            <span>Allow Coding Agent (<code class="font-mono">-build-agent</code>)</span>
            <UiSwitch id="create-key-coding-agent" v-model="createForm.allow_coding_agent" />
          </label>
          <label
            for="create-key-web-search"
            class="flex items-center justify-between gap-2 text-xs text-gray-300"
          >
            <span>Allow Web Search</span>
            <UiSwitch id="create-key-web-search" v-model="createForm.allow_web_search" />
          </label>
        </div>

        <button
          type="submit"
          class="flex w-full items-center justify-center gap-1.5 rounded bg-blue-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="creating"
        >
          <UiIcon :name="creating ? 'spinner' : 'add'" :size="13" :class="creating ? 'animate-spin' : ''" />
          <span>Generate Key</span>
        </button>
      </form>

      <!-- Keys List -->
      <div class="rounded-lg border border-line bg-panel">
        <div class="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 class="text-sm font-semibold text-white">
            Configured Keys ({{ props.state.keys.length }})
          </h2>
          <span class="text-xs text-gray-500">Click a key to load it in the client generator</span>
        </div>

        <div v-if="props.state.keys.length === 0" class="py-12 text-center text-xs text-gray-500">
          No Build API keys yet. Create a Hybrid or Build-only key on the left.
        </div>

        <div v-else class="divide-y divide-line">
          <div
            v-for="item in props.state.keys"
            :key="item.id"
            class="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition"
            :class="selectedKeyId === item.id ? 'bg-raised/70' : 'hover:bg-raised/40'"
          >
            <button
              type="button"
              class="min-w-0 flex-1 text-left"
              @click="selectedKeyId = item.id"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-medium text-white">{{ item.name }}</span>
                <span
                  class="rounded border px-1.5 py-0.5 font-mono text-[11px]"
                  :class="
                    item.scope === 'hybrid'
                      ? 'border-blue-500/40 bg-blue-500/10 text-blue-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  "
                >
                  {{ item.scope === 'hybrid' ? 'Hybrid' : 'Build only' }}
                </span>
                <span
                  v-if="item.allow_coding_agent"
                  class="rounded border border-green-500/30 bg-green-500/10 px-1.5 py-0.5 font-mono text-[11px] text-green-300"
                >
                  agent
                </span>
                <span v-if="!item.enabled" class="text-xs text-red-400">Disabled</span>
              </div>
              <div class="mt-1 flex items-center gap-2 font-mono text-xs text-gray-400">
                <span class="truncate">{{
                  revealedKeys.has(item.id) ? item.key : maskKey(item.key)
                }}</span>
                <span class="text-gray-600">·</span>
                <span class="tabular-nums">{{ item.requests_today }} req today</span>
              </div>
            </button>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="flex h-7 w-7 items-center justify-center rounded text-gray-400 transition hover:bg-raised hover:text-white"
                :aria-label="revealedKeys.has(item.id) ? 'Hide key' : 'Reveal key'"
                @click="toggleReveal(item.id)"
              >
                <UiIcon :name="revealedKeys.has(item.id) ? 'eyeOff' : 'eye'" :size="14" />
              </button>
              <CopyButton :text="item.key" label="Copy API key" />
              <UiSwitch
                :id="`key-enabled-${item.id}`"
                :model-value="item.enabled"
                :disabled="busyKeyId === item.id"
                @update:model-value="toggleKeyField(item, { enabled: $event })"
              />
              <button
                type="button"
                class="flex h-7 w-7 items-center justify-center rounded text-gray-500 transition hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
                :disabled="busyKeyId === item.id"
                aria-label="Delete key"
                @click="removeKey(item)"
              >
                <UiIcon name="trash" :size="14" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Client Config Generator -->
    <div class="rounded-lg border border-line bg-panel">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 class="text-sm font-semibold text-white">Client Configuration Generator</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Generates configs strictly scoped to the selected API key. For Hybrid keys, switch
            between Playground, <code class="font-mono">-build</code>, and
            <code class="font-mono">-build-agent</code> directly inside your client.
          </p>
        </div>
        <div class="flex flex-wrap gap-1 rounded-md border border-line bg-canvas p-0.5">
          <button
            v-for="tab in clientTabs"
            :key="tab.id"
            type="button"
            class="rounded px-2.5 py-1 text-xs font-medium transition"
            :class="
              clientId === tab.id ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-gray-200'
            "
            @click="clientId = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="space-y-4 p-5">
        <div
          v-if="baseChatModels.length === 0"
          class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          <span>
            Model catalog is currently empty. Start the service or refresh to load live model IDs
            and token limits.
          </span>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="rounded border border-amber-400/40 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
              @click="emit('refresh')"
            >
              Refresh catalog
            </button>
            <button
              v-if="props.serviceState === 'stopped'"
              type="button"
              class="rounded bg-green-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-green-500"
              @click="emit('startService')"
            >
              Start service
            </button>
          </div>
        </div>

        <div class="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <label class="space-y-1 text-xs text-gray-400">
            <span>API Key</span>
            <UiSelect
              v-model="selectedKeyId"
              class="w-full rounded border border-line bg-canvas px-3 py-2 text-xs text-white"
            >
              <option v-if="props.state.keys.length === 0" value="">No keys created</option>
              <option v-for="item in props.state.keys" :key="item.id" :value="item.id">
                {{ item.name }} ({{ item.scope === 'hybrid' ? 'Hybrid' : 'Build only' }})
              </option>
            </UiSelect>
          </label>

          <label class="space-y-1 text-xs text-gray-400">
            <span>Base model</span>
            <UiSelect
              v-if="baseChatModels.length > 0"
              v-model="baseModelId"
              class="w-full rounded border border-line bg-canvas px-3 py-2 text-xs text-white"
            >
              <option v-for="model in baseChatModels" :key="model.id" :value="model.id">
                {{ model.id }}
              </option>
            </UiSelect>
            <input
              v-else
              v-model="baseModelId"
              type="text"
              class="w-full rounded border border-line bg-canvas px-3 py-2 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label class="space-y-1 text-xs text-gray-400">
            <span>Default profile</span>
            <UiSelect
              v-model="defaultProfile"
              class="w-full rounded border border-line bg-canvas px-3 py-2 text-xs text-white"
            >
              <option v-for="profile in availableProfiles" :key="profile" :value="profile">
                {{ profileLabels[profile] }}
              </option>
            </UiSelect>
          </label>

          <div v-if="supportsModelModeToggle" class="space-y-1 text-xs text-gray-400">
            <span>Models in config</span>
            <div class="flex rounded border border-line bg-canvas p-0.5">
              <button
                type="button"
                class="flex-1 rounded px-2 py-1.5 text-xs font-medium transition"
                :class="
                  modelSelectionMode === 'all_allowed'
                    ? 'bg-raised text-white'
                    : 'text-gray-400 hover:text-gray-200'
                "
                @click="modelSelectionMode = 'all_allowed'"
              >
                All allowed
              </button>
              <button
                type="button"
                class="flex-1 rounded px-2 py-1.5 text-xs font-medium transition"
                :class="
                  modelSelectionMode === 'single_base'
                    ? 'bg-raised text-white'
                    : 'text-gray-400 hover:text-gray-200'
                "
                @click="modelSelectionMode = 'single_base'"
              >
                Selected base
              </button>
            </div>
          </div>
        </div>

        <div class="overflow-hidden rounded-md border border-line bg-canvas">
          <div class="flex items-center justify-between border-b border-line bg-raised/50 px-3.5 py-2">
            <div class="min-w-0">
              <span class="font-mono text-xs text-gray-200">{{ snippet.filename }}</span>
              <span class="ml-2 text-xs text-gray-500">{{ snippet.subtitle }}</span>
            </div>
            <CopyButton :text="snippet.code" label="Copy configuration" />
          </div>
          <pre
            class="max-h-96 overflow-auto p-4 font-mono text-xs leading-5 text-gray-200"
          ><code>{{ snippet.code }}</code></pre>
        </div>
      </div>
    </div>

    <!-- Live Route Simulator -->
    <div class="rounded-lg border border-line bg-panel p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-white">Route & Policy Simulator</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Verify how Build Safe Mode evaluates a request path, model ID, and key before sending
            live traffic.
          </p>
        </div>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="testingRoute"
          @click="runRouteTest"
        >
          <UiIcon :name="testingRoute ? 'spinner' : 'play'" :size="12" :class="testingRoute ? 'animate-spin' : ''" />
          <span>Test Route</span>
        </button>
      </div>

      <div class="mt-4 grid gap-3 md:grid-cols-3">
        <label class="space-y-1 text-xs text-gray-400">
          <span>Path</span>
          <input
            v-model="testPathname"
            type="text"
            class="w-full rounded border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
          />
        </label>
        <label class="space-y-1 text-xs text-gray-400">
          <span>Model ID</span>
          <input
            v-model="testModel"
            type="text"
            class="w-full rounded border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
          />
        </label>
        <div class="flex items-end pb-1.5">
          <label
            for="route-test-tools"
            class="flex items-center gap-2 text-xs text-gray-300"
          >
            <UiSwitch id="route-test-tools" v-model="testHasTools" />
            <span>Simulate client tool definitions</span>
          </label>
        </div>
      </div>

      <div
        v-if="routeResult"
        class="mt-4 rounded-md border p-3.5 text-xs"
        :class="
          routeResult.decision.allowed
            ? 'border-green-500/40 bg-green-500/10 text-green-200'
            : 'border-red-500/40 bg-red-500/10 text-red-200'
        "
      >
        <div class="flex flex-wrap items-center gap-2 font-medium">
          <UiIcon :name="routeResult.decision.allowed ? 'success' : 'warning'" :size="14" />
          <span>
            {{
              routeResult.decision.allowed
                ? `Allowed (${routeResult.route.profile})`
                : `Blocked · HTTP ${routeResult.decision.status ?? 403} ${routeResult.decision.code ?? ''}`
            }}
          </span>
          <span v-if="routeResult.decision.accountLabel" class="font-mono text-[11px] opacity-80">
            · Account: {{ routeResult.decision.accountLabel }}
          </span>
          <span v-if="routeResult.decision.stripClientTools" class="font-mono text-[11px] opacity-80">
            · Tools will be stripped
          </span>
        </div>
        <p v-if="routeResult.decision.message" class="mt-1 opacity-90">
          {{ routeResult.decision.message }}
        </p>
      </div>
    </div>
  </div>
</template>
