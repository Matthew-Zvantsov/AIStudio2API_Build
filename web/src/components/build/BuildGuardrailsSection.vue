<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type {
  BuildGuardConfig,
  BuildPreset,
  BuildStateSnapshot,
  SafeChatToolPolicy,
} from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

const MAXIMUM_PRESET: Omit<BuildGuardConfig, 'enabled'> = {
  strict_isolation: true,
  preset: 'maximum',
  min_delay_sec: 12,
  jitter_sec: 16,
  hourly_limit_per_account: 15,
  daily_limit_per_account: 60,
  applet_rotate_trajectories: 12,
  applet_rotate_hours: 24,
  min_applet_create_interval_minutes: 180,
  agent_max_steps_per_5m: 6,
  max_context_kb_safe_chat: 96,
  max_context_kb_agent: 160,
  safe_chat_tool_policy: 'reject',
  auto_quarantine_on_403: true,
  auto_quarantine_malformed_threshold: 3,
}

const BALANCED_PRESET: Omit<BuildGuardConfig, 'enabled'> = {
  strict_isolation: true,
  preset: 'balanced',
  min_delay_sec: 6,
  jitter_sec: 10,
  hourly_limit_per_account: 25,
  daily_limit_per_account: 110,
  applet_rotate_trajectories: 20,
  applet_rotate_hours: 24,
  min_applet_create_interval_minutes: 120,
  agent_max_steps_per_5m: 10,
  max_context_kb_safe_chat: 140,
  max_context_kb_agent: 220,
  safe_chat_tool_policy: 'strip',
  auto_quarantine_on_403: true,
  auto_quarantine_malformed_threshold: 4,
}

const draft = reactive<Omit<BuildGuardConfig, 'enabled'>>({
  ...MAXIMUM_PRESET,
})

const saving = ref(false)
const validationError = ref('')

function syncFromState(config: BuildGuardConfig): void {
  draft.strict_isolation = config.strict_isolation
  draft.preset = config.preset
  draft.min_delay_sec = config.min_delay_sec
  draft.jitter_sec = config.jitter_sec
  draft.hourly_limit_per_account = config.hourly_limit_per_account
  draft.daily_limit_per_account = config.daily_limit_per_account
  draft.applet_rotate_trajectories = config.applet_rotate_trajectories
  draft.applet_rotate_hours = config.applet_rotate_hours
  draft.min_applet_create_interval_minutes = config.min_applet_create_interval_minutes
  draft.agent_max_steps_per_5m = config.agent_max_steps_per_5m
  draft.max_context_kb_safe_chat = config.max_context_kb_safe_chat
  draft.max_context_kb_agent = config.max_context_kb_agent
  draft.safe_chat_tool_policy = config.safe_chat_tool_policy
  draft.auto_quarantine_on_403 = config.auto_quarantine_on_403
  draft.auto_quarantine_malformed_threshold = config.auto_quarantine_malformed_threshold
  validationError.value = ''
}

watch(
  () => props.state.config,
  (cfg) => {
    syncFromState(cfg)
  },
  { immediate: true, deep: true },
)

const isDirty = computed(() => {
  const c = props.state.config
  return (
    draft.strict_isolation !== c.strict_isolation ||
    draft.preset !== c.preset ||
    draft.min_delay_sec !== c.min_delay_sec ||
    draft.jitter_sec !== c.jitter_sec ||
    draft.hourly_limit_per_account !== c.hourly_limit_per_account ||
    draft.daily_limit_per_account !== c.daily_limit_per_account ||
    draft.applet_rotate_trajectories !== c.applet_rotate_trajectories ||
    draft.applet_rotate_hours !== c.applet_rotate_hours ||
    draft.min_applet_create_interval_minutes !== c.min_applet_create_interval_minutes ||
    draft.agent_max_steps_per_5m !== c.agent_max_steps_per_5m ||
    draft.max_context_kb_safe_chat !== c.max_context_kb_safe_chat ||
    draft.max_context_kb_agent !== c.max_context_kb_agent ||
    draft.safe_chat_tool_policy !== c.safe_chat_tool_policy ||
    draft.auto_quarantine_on_403 !== c.auto_quarantine_on_403 ||
    draft.auto_quarantine_malformed_threshold !== c.auto_quarantine_malformed_threshold
  )
})

function applyPreset(preset: BuildPreset): void {
  if (preset === 'maximum') {
    Object.assign(draft, MAXIMUM_PRESET)
  } else if (preset === 'balanced') {
    Object.assign(draft, BALANCED_PRESET)
  } else {
    draft.preset = 'custom'
  }
  validationError.value = ''
}

function markCustom(): void {
  draft.preset = 'custom'
  validationError.value = ''
}

function setToolPolicy(policy: SafeChatToolPolicy): void {
  draft.safe_chat_tool_policy = policy
  markCustom()
}

function validate(): string {
  if (draft.min_delay_sec < 0 || draft.min_delay_sec > 300) {
    return 'Minimum delay must be between 0 and 300 seconds.'
  }
  if (draft.jitter_sec < 0 || draft.jitter_sec > 300) {
    return 'Jitter must be between 0 and 300 seconds.'
  }
  if (draft.hourly_limit_per_account < 1 || draft.hourly_limit_per_account > 500) {
    return 'Hourly limit per account must be between 1 and 500.'
  }
  if (draft.daily_limit_per_account < draft.hourly_limit_per_account || draft.daily_limit_per_account > 5000) {
    return 'Daily limit must be at least the hourly limit (max 5000).'
  }
  if (draft.applet_rotate_trajectories < 1 || draft.applet_rotate_trajectories > 200) {
    return 'Applet trajectory rotation must be between 1 and 200.'
  }
  if (draft.applet_rotate_hours < 1 || draft.applet_rotate_hours > 720) {
    return 'Applet age rotation must be between 1 and 720 hours.'
  }
  if (draft.min_applet_create_interval_minutes < 10 || draft.min_applet_create_interval_minutes > 1440) {
    return 'Minimum applet creation cooldown must be between 10 and 1440 minutes.'
  }
  if (draft.agent_max_steps_per_5m < 1 || draft.agent_max_steps_per_5m > 60) {
    return 'Coding Agent 5-minute step cap must be between 1 and 60.'
  }
  if (draft.max_context_kb_safe_chat < 8 || draft.max_context_kb_safe_chat > 1024) {
    return 'Safe Chat context cap must be between 8 and 1024 KB.'
  }
  if (draft.max_context_kb_agent < 16 || draft.max_context_kb_agent > 2048) {
    return 'Coding Agent context cap must be between 16 and 2048 KB.'
  }
  if (draft.auto_quarantine_malformed_threshold < 1 || draft.auto_quarantine_malformed_threshold > 20) {
    return 'Malformed response quarantine threshold must be between 1 and 20.'
  }
  return ''
}

async function saveGuardrails(): Promise<void> {
  const err = validate()
  if (err !== '') {
    validationError.value = err
    return
  }
  saving.value = true
  validationError.value = ''
  try {
    const next = await api.updateBuildConfig({
      strict_isolation: draft.strict_isolation,
      preset: draft.preset,
      min_delay_sec: Number(draft.min_delay_sec),
      jitter_sec: Number(draft.jitter_sec),
      hourly_limit_per_account: Number(draft.hourly_limit_per_account),
      daily_limit_per_account: Number(draft.daily_limit_per_account),
      applet_rotate_trajectories: Number(draft.applet_rotate_trajectories),
      applet_rotate_hours: Number(draft.applet_rotate_hours),
      min_applet_create_interval_minutes: Number(draft.min_applet_create_interval_minutes),
      agent_max_steps_per_5m: Number(draft.agent_max_steps_per_5m),
      max_context_kb_safe_chat: Number(draft.max_context_kb_safe_chat),
      max_context_kb_agent: Number(draft.max_context_kb_agent),
      safe_chat_tool_policy: draft.safe_chat_tool_policy,
      auto_quarantine_on_403: draft.auto_quarantine_on_403,
      auto_quarantine_malformed_threshold: Number(draft.auto_quarantine_malformed_threshold),
    })
    emit('updated', next)
    emit('notice', 'Build safety guardrails saved.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="space-y-6" @submit.prevent="saveGuardrails">
    <!-- Preset selector -->
    <section class="rounded-lg border border-line bg-panel p-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-white">Protection preset</h3>
          <p class="mt-0.5 text-xs text-gray-400">
            Maximum Protection is enabled by default to match natural human Build sessions and minimize ban risk.
          </p>
        </div>
        <div class="inline-flex rounded border border-line-strong bg-canvas p-0.5 text-xs">
          <button
            type="button"
            class="rounded px-3 py-1.5 font-medium transition"
            :class="
              draft.preset === 'maximum'
                ? 'bg-raised text-white'
                : 'text-gray-400 hover:text-gray-200'
            "
            @click="applyPreset('maximum')"
          >
            Maximum Protection
          </button>
          <button
            type="button"
            class="rounded px-3 py-1.5 font-medium transition"
            :class="
              draft.preset === 'balanced'
                ? 'bg-raised text-white'
                : 'text-gray-400 hover:text-gray-200'
            "
            @click="applyPreset('balanced')"
          >
            Balanced
          </button>
          <button
            type="button"
            class="rounded px-3 py-1.5 font-medium transition"
            :class="
              draft.preset === 'custom'
                ? 'bg-raised text-white'
                : 'text-gray-400 hover:text-gray-200'
            "
            @click="applyPreset('custom')"
          >
            Custom
          </button>
        </div>
      </div>

      <div class="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
        <div>
          <p class="text-xs font-medium text-gray-200">Strict Playground / Build key isolation</p>
          <p class="mt-0.5 text-xs text-gray-500">
            Blocks legacy Standard keys from invoking Build models and blocks Build-only keys from touching Playground.
          </p>
        </div>
        <label class="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs text-gray-200">
          <input
            v-model="draft.strict_isolation"
            type="checkbox"
            class="h-4 w-4 rounded border-line-strong bg-canvas accent-blue-600"
            @change="markCustom"
          />
          <span>{{ draft.strict_isolation ? 'Enforced' : 'Relaxed' }}</span>
        </label>
      </div>
    </section>

    <!-- Pacing & rolling quotas -->
    <section class="rounded-lg border border-line bg-panel p-5">
      <h3 class="text-sm font-semibold text-white">Human-like pacing & rolling quotas</h3>
      <p class="mt-0.5 text-xs text-gray-400">
        Enforces per-account spacing with random jitter and caps total Build volume before Google abuse triggers fire.
      </p>

      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label class="block">
          <span class="text-xs font-medium text-gray-300">Min delay (sec)</span>
          <input
            v-model.number="draft.min_delay_sec"
            type="number"
            min="0"
            max="300"
            class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </label>

        <label class="block">
          <span class="text-xs font-medium text-gray-300">Random jitter (sec)</span>
          <input
            v-model.number="draft.jitter_sec"
            type="number"
            min="0"
            max="300"
            class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </label>

        <label class="block">
          <span class="text-xs font-medium text-gray-300">Hourly cap / account</span>
          <input
            v-model.number="draft.hourly_limit_per_account"
            type="number"
            min="1"
            max="500"
            class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </label>

        <label class="block">
          <span class="text-xs font-medium text-gray-300">Daily cap / account</span>
          <input
            v-model.number="draft.daily_limit_per_account"
            type="number"
            min="1"
            max="5000"
            class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </label>
      </div>
    </section>

    <!-- Applet lifecycle & agent limits -->
    <section class="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <div class="rounded-lg border border-line bg-panel p-5">
        <h3 class="text-sm font-semibold text-white">Applet rotation & Drive hygiene</h3>
        <p class="mt-0.5 text-xs text-gray-400">
          Rotates Build applets with natural titles while preventing rapid Drive applet creation storms.
        </p>

        <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label class="block">
            <span class="text-xs font-medium text-gray-300">Max trajectories</span>
            <input
              v-model.number="draft.applet_rotate_trajectories"
              type="number"
              min="1"
              max="200"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>

          <label class="block">
            <span class="text-xs font-medium text-gray-300">Max age (hours)</span>
            <input
              v-model.number="draft.applet_rotate_hours"
              type="number"
              min="1"
              max="720"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>

          <label class="block">
            <span class="text-xs font-medium text-gray-300">Create cooldown (min)</span>
            <input
              v-model.number="draft.min_applet_create_interval_minutes"
              type="number"
              min="10"
              max="1440"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel p-5">
        <h3 class="text-sm font-semibold text-white">Coding Agent burst & payload limits</h3>
        <p class="mt-0.5 text-xs text-gray-400">
          Keeps OpenCode / OpenDevin agent loops bounded and trims oversized contexts before hitting CodeAssistantOffline.
        </p>

        <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label class="block">
            <span class="text-xs font-medium text-gray-300">Agent steps / 5m</span>
            <input
              v-model.number="draft.agent_max_steps_per_5m"
              type="number"
              min="1"
              max="60"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>

          <label class="block">
            <span class="text-xs font-medium text-gray-300">Safe Chat cap (KB)</span>
            <input
              v-model.number="draft.max_context_kb_safe_chat"
              type="number"
              min="8"
              max="1024"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>

          <label class="block">
            <span class="text-xs font-medium text-gray-300">Agent cap (KB)</span>
            <input
              v-model.number="draft.max_context_kb_agent"
              type="number"
              min="16"
              max="2048"
              class="mt-1.5 w-full rounded border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>
        </div>
      </div>
    </section>

    <!-- Tool bridge & circuit breaker -->
    <section class="rounded-lg border border-line bg-panel p-5">
      <h3 class="text-sm font-semibold text-white">Safe Chat tool policy & auto-quarantine circuit breaker</h3>
      <p class="mt-0.5 text-xs text-gray-400">
        Controls how client tools are handled on Safe Chat routes and automatically quarantines an account on suspicious upstream errors.
      </p>

      <div class="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div class="space-y-2">
          <p class="text-xs font-medium text-gray-300">When a client sends tools to Safe Chat (-build)</p>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              class="rounded border px-3 py-2.5 text-left transition"
              :class="
                draft.safe_chat_tool_policy === 'reject'
                  ? 'border-blue-500 bg-raised text-white'
                  : 'border-line bg-canvas text-gray-400 hover:border-line-strong hover:text-gray-200'
              "
              @click="setToolPolicy('reject')"
            >
              <div class="text-xs font-medium">Reject with HTTP 400</div>
              <div class="mt-0.5 text-[11px] text-gray-500">
                Safest: forces explicit -build-agent model selection.
              </div>
            </button>
            <button
              type="button"
              class="rounded border px-3 py-2.5 text-left transition"
              :class="
                draft.safe_chat_tool_policy === 'strip'
                  ? 'border-blue-500 bg-raised text-white'
                  : 'border-line bg-canvas text-gray-400 hover:border-line-strong hover:text-gray-200'
              "
              @click="setToolPolicy('strip')"
            >
              <div class="text-xs font-medium">Strip client tools</div>
              <div class="mt-0.5 text-[11px] text-gray-500">
                Drops tool schemas silently and replies as pure chat.
              </div>
            </button>
          </div>
        </div>

        <div class="space-y-3">
          <div class="flex items-center justify-between gap-4">
            <div>
              <p class="text-xs font-medium text-gray-200">Auto-quarantine on HTTP 403 / verification</p>
              <p class="mt-0.5 text-[11px] text-gray-500">
                Immediately freezes the account for Build requests upon a 403 or account challenge.
              </p>
            </div>
            <input
              v-model="draft.auto_quarantine_on_403"
              type="checkbox"
              aria-label="Auto-quarantine on HTTP 403 or verification"
              class="h-4 w-4 rounded border-line-strong bg-canvas accent-blue-600"
              @change="markCustom"
            />
          </div>

          <label class="flex items-center justify-between gap-4">
            <div>
              <span class="text-xs font-medium text-gray-200">Consecutive malformed responses threshold</span>
              <p class="mt-0.5 text-[11px] text-gray-500">
                Quarantines an account after N consecutive protocol or MALFORMED_FUNCTION_CALL errors.
              </p>
            </div>
            <input
              v-model.number="draft.auto_quarantine_malformed_threshold"
              type="number"
              min="1"
              max="20"
              class="w-20 shrink-0 rounded border border-line-strong bg-canvas px-2.5 py-1.5 text-right font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
              @input="markCustom"
            />
          </label>
        </div>
      </div>
    </section>

    <!-- Validation & Save bar -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel px-4 py-3"
    >
      <div class="flex items-center gap-2 text-xs">
        <template v-if="validationError !== ''">
          <UiIcon name="warning" :size="14" class="text-red-400" />
          <span class="text-red-400">{{ validationError }}</span>
        </template>
        <template v-else-if="isDirty">
          <span class="text-amber-300">Unsaved guardrail changes</span>
        </template>
        <template v-else>
          <UiIcon name="success" :size="14" class="text-green-400" />
          <span class="text-gray-400">Guardrails active and synchronized</span>
        </template>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-300 transition hover:text-white disabled:opacity-40"
          :disabled="!isDirty || saving"
          @click="syncFromState(state.config)"
        >
          Reset
        </button>
        <button
          type="submit"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="!isDirty || saving"
        >
          <UiIcon v-if="saving" name="spinner" :size="13" class="animate-spin" />
          <span>Save guardrails</span>
        </button>
      </div>
    </div>
  </form>
</template>
