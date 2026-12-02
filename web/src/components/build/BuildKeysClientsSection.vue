<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '@/api'
import {
  buildClientSnippet,
  type AddressingMode,
  type ClientTarget,
} from '@/build/clientSnippets'
import { useI18n } from '@/i18n'
import type {
  AgentToolMode,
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
  serviceState?: 'unavailable' | 'running' | 'launching' | 'stopping' | 'stopped' | undefined
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  refresh: []
  startService: []
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

const toolModeOptions: {
  id: AgentToolMode
  label: string
  tag: string
  hint: string
}[] = [
  {
    id: 'ask_question',
    label: 'Ask Question',
    tag: 'Legacy',
    hint: 'ask_question + JSON code block',
  },
  {
    id: 'text_protocol',
    label: 'XML + TS Protocol',
    tag: 'Recommended',
    hint: 'No ask_question, per-session nonce XML',
  },
  {
    id: 'mcp_tunnel',
    label: 'MCP Tunnel Bridge',
    tag: 'Experimental',
    hint: 'run_command virtual MCP bridge',
  },
]

function toolModeBadgeLabel(mode: AgentToolMode | undefined): string {
  switch (mode) {
    case 'text_protocol':
      return 'XML + TS'
    case 'mcp_tunnel':
      return 'MCP Tunnel'
    default:
      return 'Ask Question'
  }
}

function validateTunnelUrlClient(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return 'HTTPS tunnel URL is required for MCP Tunnel Bridge.'
  if (trimmed.length > 512) return 'URL must be 512 characters or fewer.'
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return 'Enter a valid https:// URL.'
  }
  if (parsed.protocol !== 'https:') return 'Tunnel URL must use https://.'
  if (parsed.username || parsed.password) return 'Tunnel URL must not contain credentials.'
  const host = parsed.hostname.toLowerCase()
  if (
    host === '' ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return 'Tunnel URL must point to a public HTTPS endpoint, not localhost or a private IP.'
  }
  return ''
}

const localBridgeEndpoint = computed(() => {
  if (typeof window === 'undefined') return 'http://127.0.0.1:2048/internal/mcp-bridge'
  const port = window.location.port || (window.location.protocol === 'https:' ? '443' : '80')
  return `http://127.0.0.1:${port}/internal/mcp-bridge`
})

const originUrl = computed(() =>
  typeof window !== 'undefined' && window.location.origin
    ? window.location.origin
    : 'http://127.0.0.1:2048',
)

// Key form state
const formOpen = ref(false)
const editingKeyId = ref<string | null>(null)
const draftName = ref('')
const draftScope = ref<BuildKeyScope>('hybrid')
const draftAllowAgent = ref(false)
const draftToolMode = ref<AgentToolMode>('text_protocol')
const draftBridgeUrl = ref('')
const draftAllowSearch = ref(true)
const draftEnabled = ref(true)
const draftAllowedAccounts = ref<string[]>([])
const savingKey = ref(false)
const busyKeyId = ref('')
const revealedKeys = ref<Record<string, boolean>>({})

const optInAccounts = computed(() => props.state.accounts.filter((a) => a.build_enabled))

const tunnelUrlError = computed(() => {
  if (!draftAllowAgent.value || draftToolMode.value !== 'mcp_tunnel') return ''
  return validateTunnelUrlClient(draftBridgeUrl.value)
})

function openCreateForm(): void {
  editingKeyId.value = null
  draftName.value = ''
  draftScope.value = 'hybrid'
  draftAllowAgent.value = false
  draftToolMode.value = 'text_protocol'
  draftBridgeUrl.value = ''
  draftAllowSearch.value = true
  draftEnabled.value = true
  draftAllowedAccounts.value = []
  formOpen.value = true
}

function openEditForm(item: BuildApiKey): void {
  editingKeyId.value = item.id
  draftName.value = item.name
  draftScope.value = item.scope
  draftAllowAgent.value = item.allow_coding_agent
  draftToolMode.value = item.agent_tool_mode ?? 'ask_question'
  draftBridgeUrl.value = item.mcp_bridge_url ?? ''
  draftAllowSearch.value = item.allow_web_search
  draftEnabled.value = item.enabled
  draftAllowedAccounts.value = [...item.allowed_accounts]
  formOpen.value = true
}

function handleToggleCodingAgent(checked: boolean): void {
  draftAllowAgent.value = checked
  if (checked && editingKeyId.value === null && !draftToolMode.value) {
    draftToolMode.value = 'text_protocol'
  }
}

function toggleAllowedAccount(accountId: string): void {
  if (draftAllowedAccounts.value.includes(accountId)) {
    draftAllowedAccounts.value = draftAllowedAccounts.value.filter((id) => id !== accountId)
  } else {
    draftAllowedAccounts.value = [...draftAllowedAccounts.value, accountId]
  }
}

async function submitKeyForm(): Promise<void> {
  const trimmedName = draftName.value.trim()
  if (!trimmedName) {
    emit('notice', 'Enter a key name.', 'error')
    return
  }
  if (draftAllowAgent.value && draftToolMode.value === 'mcp_tunnel' && tunnelUrlError.value) {
    emit('notice', tunnelUrlError.value, 'error')
    return
  }

  savingKey.value = true
  try {
    const modeToSave: AgentToolMode = draftAllowAgent.value
      ? draftToolMode.value
      : editingKeyId.value === null
        ? 'ask_question'
        : draftToolMode.value
    const bridgeToSave =
      draftAllowAgent.value && modeToSave === 'mcp_tunnel' ? draftBridgeUrl.value.trim() : ''

    if (editingKeyId.value === null) {
      const res = await api.createBuildKey({
        name: trimmedName,
        scope: draftScope.value,
        allow_coding_agent: draftAllowAgent.value,
        agent_tool_mode: modeToSave,
        mcp_bridge_url: bridgeToSave,
        allow_web_search: draftAllowSearch.value,
        allowed_accounts: draftAllowedAccounts.value,
      })
      emit('updated', res.state)
      selectedKeyId.value = res.key.id
      revealedKeys.value = { ...revealedKeys.value, [res.key.id]: true }
      emit('notice', `Generated API key "${res.key.name}".`, 'success')
    } else {
      const res = await api.updateBuildKey(editingKeyId.value, {
        name: trimmedName,
        scope: draftScope.value,
        allow_coding_agent: draftAllowAgent.value,
        agent_tool_mode: modeToSave,
        mcp_bridge_url: bridgeToSave,
        allow_web_search: draftAllowSearch.value,
        enabled: draftEnabled.value,
        allowed_accounts: draftAllowedAccounts.value,
      })
      emit('updated', res.state)
      emit('notice', `Updated API key "${res.key.name}".`, 'success')
    }
    formOpen.value = false
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    savingKey.value = false
  }
}

async function toggleKeyEnabled(item: BuildApiKey): Promise<void> {
  busyKeyId.value = item.id
  try {
    const res = await api.updateBuildKey(item.id, {
      name: item.name,
      scope: item.scope,
      allow_coding_agent: item.allow_coding_agent,
      agent_tool_mode: item.agent_tool_mode ?? 'ask_question',
      mcp_bridge_url: item.mcp_bridge_url ?? '',
      allow_web_search: item.allow_web_search,
      enabled: !item.enabled,
      allowed_accounts: item.allowed_accounts,
    })
    emit('updated', res.state)
    emit('notice', `${item.name} ${res.key.enabled ? 'enabled' : 'disabled'}.`, 'success')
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
    emit('notice', `Deleted API key "${item.name}".`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyKeyId.value = ''
  }
}

function maskKey(secret: string): string {
  if (secret.length <= 12) return '••••••••'
  return `${secret.slice(0, 8)}••••••${secret.slice(-4)}`
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    emit('notice', `Copied ${label}.`, 'success')
  } catch {
    emit('notice', `Unable to copy ${label} to clipboard.`, 'error')
  }
}

// Client configuration generator
const selectedKeyId = ref('')
const selectedBaseModel = ref('gemini-2.5-pro')
const addressingMode = ref<AddressingMode>('unified')
const clientTarget = ref<ClientTarget>('opencode')

const baseModelOptions = computed(() => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of props.models) {
    const clean = m.id.replace(/-build(?:-agent)?$/, '')
    if (!seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  if (out.length === 0) {
    return ['gemini-2.5-pro', 'gemini-2.5-flash']
  }
  return out
})

watch(
  () => props.state.keys,
  (keys) => {
    if (keys.length > 0 && !keys.some((k) => k.id === selectedKeyId.value)) {
      selectedKeyId.value = keys[0]?.id ?? ''
    }
  },
  { immediate: true },
)

const selectedKey = computed(
  () => props.state.keys.find((k) => k.id === selectedKeyId.value) ?? props.state.keys[0] ?? null,
)

const activeSnippet = computed(() =>
  buildClientSnippet({
    origin: originUrl.value,
    apiKey: selectedKey.value?.key ?? '',
    baseModel: selectedBaseModel.value,
    allowCodingAgent: selectedKey.value?.allow_coding_agent ?? false,
    addressing: addressingMode.value,
    target: clientTarget.value,
  }),
)

const clientTargets: { id: ClientTarget; label: string }[] = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'openhands', label: 'OpenHands CLI' },
  { id: 'claude_code', label: 'Claude Code' },
  { id: 'codex_cli', label: 'Codex CLI' },
  { id: 'cherry_studio', label: 'Cherry Studio' },
  { id: 'curl', label: 'cURL / SDK' },
]

// Live route & safety guard check
const routeTestPreset = ref<'safe' | 'agent' | 'playground'>('safe')
const simulateTools = ref(true)
const testingRoute = ref(false)
const routeResult = ref<BuildRouteTestResult | null>(null)

async function runRouteTest(): Promise<void> {
  testingRoute.value = true
  try {
    const base = selectedBaseModel.value || 'gemini-2.5-pro'
    const model =
      routeTestPreset.value === 'agent'
        ? `${base}-build-agent`
        : routeTestPreset.value === 'safe'
          ? `${base}-build`
          : base
    routeResult.value = await api.testBuildRoute({
      ...(selectedKey.value ? { key_id: selectedKey.value.id } : {}),
      pathname: '/v1/chat/completions',
      model,
      has_client_tools: simulateTools.value,
    })
    emit('refresh')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    testingRoute.value = false
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Section 1: Build & Hybrid API Keys -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
            Build &amp; Hybrid API Keys
          </h2>
          <p class="mt-0.5 text-[11px] text-gray-400">
            Scope keys to Hybrid or Build-only, control Coding Agent access, and pick the tool transport mode per key.
          </p>
        </div>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
          @click="openCreateForm"
        >
          <UiIcon name="add" :size="13" />
          <span>New Build / Hybrid key</span>
        </button>
      </div>

      <!-- Create / Edit Key Form -->
      <div v-if="formOpen" class="border-b border-line bg-raised/40 px-4 py-4">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="text-xs font-semibold text-white">
            {{ editingKeyId === null ? 'Create Build API Key' : 'Edit Build API Key' }}
          </h3>
          <button
            type="button"
            class="text-gray-400 transition hover:text-white"
            @click="formOpen = false"
          >
            <UiIcon name="close" :size="14" />
          </button>
        </div>

        <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label class="mb-1 block text-[11px] font-medium text-gray-300">Key name</label>
            <input
              v-model="draftName"
              type="text"
              maxlength="64"
              placeholder="e.g. OpenCode Multi-Agent"
              class="w-full rounded border border-line-strong bg-canvas px-3 py-1.5 text-xs text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label class="mb-1 block text-[11px] font-medium text-gray-300">Key scope</label>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="rounded border px-3 py-1.5 text-left text-xs transition"
                :class="
                  draftScope === 'hybrid'
                    ? 'border-blue-500 bg-blue-500/10 text-white'
                    : 'border-line-strong bg-canvas text-gray-400 hover:text-gray-200'
                "
                @click="draftScope = 'hybrid'"
              >
                <div class="font-medium">Hybrid</div>
                <div class="text-[10px] text-gray-400">Playground + Build</div>
              </button>
              <button
                type="button"
                class="rounded border px-3 py-1.5 text-left text-xs transition"
                :class="
                  draftScope === 'build_only'
                    ? 'border-blue-500 bg-blue-500/10 text-white'
                    : 'border-line-strong bg-canvas text-gray-400 hover:text-gray-200'
                "
                @click="draftScope = 'build_only'"
              >
                <div class="font-medium">Build only</div>
                <div class="text-[10px] text-gray-400">No Playground access</div>
              </button>
            </div>
          </div>
        </div>

        <!-- Capabilities -->
        <div class="mt-4 space-y-3">
          <label class="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              class="mt-0.5 h-3.5 w-3.5 rounded border-line-strong bg-canvas accent-blue-600"
              :checked="draftAllowAgent"
              @change="handleToggleCodingAgent(($event.target as HTMLInputElement).checked)"
            />
            <div>
              <div class="text-xs font-medium text-white">
                Allow Coding Agent (<code class="font-mono text-gray-300">-build-agent</code>)
              </div>
              <div class="text-[11px] text-gray-400">
                Enables client IDE/CLI tool calling on <code class="font-mono">-build-agent</code> and
                <code class="font-mono">/build/agent/v1</code>.
              </div>
            </div>
          </label>

          <!-- Minimalist 3-mode Coding Agent Tool Transport selector (ONLY shown when Allow Coding Agent is enabled) -->
          <div
            v-if="draftAllowAgent"
            class="ml-6 rounded-md border border-line bg-canvas/80 p-3"
          >
            <div class="mb-2 flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium text-gray-200">
                Coding Agent Tool Transport
              </span>
              <span class="text-[10px] text-gray-500">
                Tools always execute inside your IDE / CLI
              </span>
            </div>

            <div class="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label
                v-for="opt in toolModeOptions"
                :key="opt.id"
                class="flex cursor-pointer items-start gap-2 rounded border px-2.5 py-2 transition"
                :class="
                  draftToolMode === opt.id
                    ? 'border-blue-500 bg-blue-500/10 text-white'
                    : 'border-line-strong bg-panel/60 text-gray-300 hover:border-gray-500'
                "
              >
                <input
                  v-model="draftToolMode"
                  type="radio"
                  name="agent-tool-mode"
                  :value="opt.id"
                  class="mt-0.5 h-3.5 w-3.5 accent-blue-500"
                />
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-xs font-medium">{{ opt.label }}</span>
                    <span
                      class="text-[10px] font-medium"
                      :class="
                        opt.id === 'text_protocol'
                          ? 'text-green-400'
                          : opt.id === 'mcp_tunnel'
                            ? 'text-amber-400'
                            : 'text-gray-400'
                      "
                    >
                      {{ opt.tag }}
                    </span>
                  </div>
                  <div class="mt-0.5 text-[10px] leading-snug text-gray-400">
                    {{ opt.hint }}
                  </div>
                </div>
              </label>
            </div>

            <!-- Conditional Tunnel Public URL field (ONLY shown for Mode 3: mcp_tunnel) -->
            <div v-if="draftToolMode === 'mcp_tunnel'" class="mt-3 space-y-2 border-t border-line pt-3">
              <div>
                <label class="mb-1 block text-[11px] font-medium text-gray-200">
                  Tunnel Public URL (HTTPS)
                </label>
                <input
                  v-model="draftBridgeUrl"
                  type="url"
                  placeholder="https://bridge.example.com"
                  class="w-full rounded border bg-panel px-2.5 py-1.5 font-mono text-xs text-white placeholder-gray-500 focus:outline-none"
                  :class="
                    tunnelUrlError
                      ? 'border-red-500/70 focus:border-red-400'
                      : 'border-line-strong focus:border-blue-500'
                  "
                />
                <div v-if="tunnelUrlError" class="mt-1 text-[11px] text-red-400">
                  {{ tunnelUrlError }}
                </div>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
                <span>
                  Point your tunnel to
                  <code class="font-mono text-gray-200">{{ localBridgeEndpoint }}</code>
                </span>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded border border-line-strong bg-raised px-2 py-0.5 text-[10px] text-gray-200 hover:text-white"
                  @click="copyText(localBridgeEndpoint, 'local bridge URL')"
                >
                  <UiIcon name="copy" :size="11" />
                  <span>Copy target</span>
                </button>
              </div>

              <div class="flex items-start gap-1.5 text-[11px] text-amber-300/90">
                <UiIcon name="warning" :size="13" class="mt-0.5 shrink-0 text-amber-400" />
                <span>
                  Requires an active HTTPS tunnel (e.g. Cloudflare Tunnel). Tool approvals slower than 45s fall back to a fresh turn.
                </span>
              </div>
            </div>
          </div>

          <label class="flex cursor-pointer items-start gap-2.5">
            <input
              v-model="draftAllowSearch"
              type="checkbox"
              class="mt-0.5 h-3.5 w-3.5 rounded border-line-strong bg-canvas accent-blue-600"
            />
            <div>
              <div class="text-xs font-medium text-white">Allow web search</div>
              <div class="text-[11px] text-gray-400">
                Permits built-in <code class="font-mono">search_web</code> grounding when requested.
              </div>
            </div>
          </label>

          <div v-if="optInAccounts.length > 0" class="pt-1">
            <div class="mb-1.5 text-[11px] font-medium text-gray-300">
              Pin to specific opt-in accounts (optional)
            </div>
            <div class="flex flex-wrap gap-2">
              <label
                v-for="acc in optInAccounts"
                :key="acc.account_id"
                class="inline-flex cursor-pointer items-center gap-1.5 rounded border border-line-strong bg-canvas px-2.5 py-1 text-[11px] text-gray-200"
              >
                <input
                  type="checkbox"
                  class="h-3 w-3 accent-blue-600"
                  :checked="draftAllowedAccounts.includes(acc.account_id)"
                  @change="toggleAllowedAccount(acc.account_id)"
                />
                <span>{{ acc.label }}</span>
              </label>
            </div>
          </div>
        </div>

        <div class="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            class="rounded border border-line-strong bg-canvas px-3 py-1.5 text-xs text-gray-300 hover:text-white"
            @click="formOpen = false"
          >
            Cancel
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            :disabled="savingKey || Boolean(tunnelUrlError)"
            @click="submitKeyForm"
          >
            <UiIcon v-if="savingKey" name="spinner" :size="12" class="animate-spin" />
            <span>{{ editingKeyId === null ? 'Generate API key' : 'Save changes' }}</span>
          </button>
        </div>
      </div>

      <!-- API Keys Table -->
      <div v-if="state.keys.length === 0" class="px-4 py-8 text-center text-xs text-gray-400">
        No Build API keys yet. Create a Hybrid or Build-only key to connect OpenCode or other agents.
      </div>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="border-b border-line text-[11px] uppercase text-gray-500">
            <tr>
              <th class="px-4 py-2.5 font-medium">Name &amp; Secret</th>
              <th class="px-4 py-2.5 font-medium">Scope &amp; Agent Mode</th>
              <th class="px-4 py-2.5 font-medium">Today</th>
              <th class="px-4 py-2.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="item in state.keys" :key="item.id" class="align-middle">
              <td class="px-4 py-3">
                <div class="flex items-center gap-2">
                  <span
                    class="h-1.5 w-1.5 rounded-full"
                    :class="item.enabled ? 'bg-green-500' : 'bg-gray-600'"
                  />
                  <span class="font-medium text-white">{{ item.name }}</span>
                </div>
                <div class="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-gray-400">
                  <span>{{ revealedKeys[item.id] ? item.key : maskKey(item.key) }}</span>
                  <button
                    type="button"
                    class="text-gray-500 hover:text-gray-200"
                    :title="revealedKeys[item.id] ? 'Hide key' : 'Show key'"
                    @click="revealedKeys = { ...revealedKeys, [item.id]: !revealedKeys[item.id] }"
                  >
                    <UiIcon :name="revealedKeys[item.id] ? 'eyeOff' : 'eye'" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="text-gray-500 hover:text-gray-200"
                    title="Copy API key"
                    @click="copyText(item.key, `key ${item.name}`)"
                  >
                    <UiIcon name="copy" :size="12" />
                  </button>
                </div>
              </td>

              <td class="px-4 py-3">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-xs text-gray-200">
                    {{ item.scope === 'build_only' ? 'Build only' : 'Hybrid' }}
                  </span>
                  <span v-if="item.allow_coding_agent" class="text-[11px] text-blue-400">
                    · Coding Agent
                  </span>
                  <span
                    v-if="item.allow_coding_agent"
                    class="rounded border border-line-strong bg-raised px-1.5 py-0.5 font-mono text-[10px] text-gray-200"
                  >
                    {{ toolModeBadgeLabel(item.agent_tool_mode) }}
                  </span>
                  <span v-else class="text-[11px] text-gray-500">
                    · Safe Chat only
                  </span>
                </div>
                <div
                  v-if="item.allow_coding_agent && item.agent_tool_mode === 'mcp_tunnel' && item.mcp_bridge_url"
                  class="mt-0.5 truncate font-mono text-[10px] text-gray-500"
                >
                  {{ item.mcp_bridge_url }}
                </div>
              </td>

              <td class="px-4 py-3 font-mono text-[11px] text-gray-300 tabular-nums">
                {{ item.requests_today }}
              </td>

              <td class="px-4 py-3 text-right">
                <div class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    class="rounded border border-line-strong bg-raised p-1.5 text-gray-300 hover:text-white"
                    title="Edit key"
                    @click="openEditForm(item)"
                  >
                    <UiIcon name="edit" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="rounded border border-line-strong bg-raised p-1.5 text-gray-300 hover:text-white disabled:opacity-50"
                    :title="item.enabled ? 'Disable key' : 'Enable key'"
                    :disabled="busyKeyId === item.id"
                    @click="toggleKeyEnabled(item)"
                  >
                    <UiIcon :name="item.enabled ? 'disable' : 'play'" :size="12" />
                  </button>
                  <button
                    type="button"
                    class="rounded border border-line-strong bg-raised p-1.5 text-gray-300 hover:border-red-500/60 hover:text-red-300 disabled:opacity-50"
                    title="Delete key"
                    :disabled="busyKeyId === item.id"
                    @click="removeKey(item)"
                  >
                    <UiIcon name="trash" :size="12" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Section 2: Client Configuration Generator -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
            Client Configuration Generator
          </h2>
          <p class="mt-0.5 text-[11px] text-gray-400">
            Ready-to-paste configs for OpenCode, OpenHands CLI, Claude Code, Codex CLI, Cherry Studio, and cURL.
          </p>
        </div>
        <button
          v-if="serviceState === 'stopped'"
          type="button"
          class="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-raised px-2.5 py-1 text-[11px] text-amber-300 hover:text-white"
          @click="emit('startService')"
        >
          <UiIcon name="play" :size="11" />
          <span>Start service</span>
        </button>
      </div>

      <div class="space-y-4 p-4">
        <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div>
            <label class="mb-1 block text-[11px] font-medium text-gray-400">API Key</label>
            <select
              v-model="selectedKeyId"
              class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none"
            >
              <option v-if="state.keys.length === 0" value="">No keys created yet</option>
              <option v-for="k in state.keys" :key="k.id" :value="k.id">
                {{ k.name }} ({{ k.scope === 'build_only' ? 'Build only' : 'Hybrid' }})
              </option>
            </select>
          </div>

          <div>
            <label class="mb-1 block text-[11px] font-medium text-gray-400">Base Model</label>
            <select
              v-model="selectedBaseModel"
              class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white focus:border-blue-500 focus:outline-none"
            >
              <option v-for="m in baseModelOptions" :key="m" :value="m">
                {{ m }}
              </option>
            </select>
          </div>

          <div>
            <label class="mb-1 block text-[11px] font-medium text-gray-400">Addressing Mode</label>
            <div class="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                class="rounded border px-2 py-1.5 text-xs transition"
                :class="
                  addressingMode === 'unified'
                    ? 'border-blue-500 bg-blue-500/10 text-white'
                    : 'border-line-strong bg-canvas text-gray-400 hover:text-gray-200'
                "
                @click="addressingMode = 'unified'"
              >
                Unified /v1
              </button>
              <button
                type="button"
                class="rounded border px-2 py-1.5 text-xs transition"
                :class="
                  addressingMode === 'dedicated'
                    ? 'border-blue-500 bg-blue-500/10 text-white'
                    : 'border-line-strong bg-canvas text-gray-400 hover:text-gray-200'
                "
                @click="addressingMode = 'dedicated'"
              >
                Dedicated /build/v1
              </button>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div class="flex flex-wrap items-center gap-1">
            <button
              v-for="t in clientTargets"
              :key="t.id"
              type="button"
              class="rounded px-2.5 py-1 text-xs transition"
              :class="
                clientTarget === t.id
                  ? 'bg-raised font-medium text-white'
                  : 'text-gray-400 hover:text-gray-200'
              "
              @click="clientTarget = t.id"
            >
              {{ t.label }}
            </button>
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-200 hover:text-white"
            @click="copyText(activeSnippet.code, `${activeSnippet.title} config`)"
          >
            <UiIcon name="copy" :size="12" />
            <span>Copy config</span>
          </button>
        </div>

        <div class="text-[11px] text-gray-400">
          <span class="font-mono text-gray-300">{{ activeSnippet.filename }}</span> ·
          {{ activeSnippet.hint }}
        </div>
        <pre
          class="overflow-x-auto rounded border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-gray-200"
        ><code>{{ activeSnippet.code }}</code></pre>
      </div>
    </section>

    <!-- Section 3: Live Route & Safety Guard Check -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-4 py-3">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
          Live Route &amp; Safety Guard Check
        </h2>
      </div>
      <div class="space-y-3 p-4">
        <div class="flex flex-wrap items-center gap-3">
          <select
            v-model="routeTestPreset"
            class="rounded border border-line-strong bg-canvas px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none"
          >
            <option value="safe">{{ selectedBaseModel }}-build (Build Safe Chat)</option>
            <option value="agent">{{ selectedBaseModel }}-build-agent (Coding Agent)</option>
            <option value="playground">{{ selectedBaseModel }} (Playground)</option>
          </select>

          <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gray-300">
            <input
              v-model="simulateTools"
              type="checkbox"
              class="h-3.5 w-3.5 rounded border-line-strong bg-canvas accent-blue-600"
            />
            <span>Simulate client tools</span>
          </label>

          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 hover:text-white disabled:opacity-50"
            :disabled="testingRoute"
            @click="runRouteTest"
          >
            <UiIcon
              :name="testingRoute ? 'spinner' : 'play'"
              :size="12"
              :class="testingRoute ? 'animate-spin' : ''"
            />
            <span>Run route test</span>
          </button>
        </div>

        <div
          v-if="routeResult"
          class="rounded border px-3 py-2.5 text-xs"
          :class="
            routeResult.decision.allowed
              ? 'border-green-500/40 bg-green-500/5 text-green-300'
              : 'border-red-500/40 bg-red-500/5 text-red-300'
          "
        >
          <div class="font-medium">
            {{ routeResult.decision.allowed ? 'Allowed' : `Blocked (${routeResult.decision.code ?? routeResult.decision.status})` }}
            · profile={{ routeResult.route.profile }}
            <span v-if="routeResult.decision.accountLabel">
              · account={{ routeResult.decision.accountLabel }}
            </span>
          </div>
          <div v-if="routeResult.decision.message" class="mt-1 text-[11px] opacity-90">
            {{ routeResult.decision.message }}
          </div>
          <div class="mt-1 text-[11px] text-gray-400">
            Visible models: {{ routeResult.visible_models.length }}
            <span v-if="routeResult.decision.stripClientTools"> · client tools stripped</span>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
