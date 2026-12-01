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
import UiSelect from '@/components/UiSelect.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

const saving = ref(false)

const draft = reactive<BuildGuardConfig>({ ...props.state.config })

function syncFromProps(config: BuildGuardConfig): void {
  Object.assign(draft, { ...config })
}

watch(
  () => props.state.config,
  (config) => {
    syncFromProps(config)
  },
  { deep: true },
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
  draft.preset = preset
  if (preset === 'maximum') {
    draft.min_delay_sec = 25
    draft.jitter_sec = 20
    draft.hourly_limit_per_account = 12
    draft.daily_limit_per_account = 45
    draft.applet_rotate_trajectories = 25
    draft.applet_rotate_hours = 12
    draft.min_applet_create_interval_minutes = 60
    draft.agent_max_steps_per_5m = 6
    draft.max_context_kb_safe_chat = 120
    draft.max_context_kb_agent = 240
    draft.safe_chat_tool_policy = 'reject'
    draft.auto_quarantine_on_403 = true
    draft.auto_quarantine_malformed_threshold = 2
  } else if (preset === 'balanced') {
    draft.min_delay_sec = 15
    draft.jitter_sec = 15
    draft.hourly_limit_per_account = 20
    draft.daily_limit_per_account = 80
    draft.applet_rotate_trajectories = 40
    draft.applet_rotate_hours = 24
    draft.min_applet_create_interval_minutes = 60
    draft.agent_max_steps_per_5m = 10
    draft.max_context_kb_safe_chat = 180
    draft.max_context_kb_agent = 360
    draft.safe_chat_tool_policy = 'strip'
    draft.auto_quarantine_on_403 = true
    draft.auto_quarantine_malformed_threshold = 3
  }
}

function markCustom(): void {
  draft.preset = 'custom'
}

function validateDraft(): string | null {
  if (draft.min_delay_sec < 10) return 'Minimum delay must be at least 10 seconds.'
  if (draft.jitter_sec < 0) return 'Random jitter cannot be negative.'
  if (draft.hourly_limit_per_account < 1 || draft.daily_limit_per_account < 1) {
    return 'Hourly and daily limits must be at least 1 request.'
  }
  if (draft.hourly_limit_per_account > draft.daily_limit_per_account) {
    return 'Hourly limit cannot exceed daily limit.'
  }
  if (draft.min_applet_create_interval_minutes < 60) {
    return 'Minimum applet creation interval must be at least 60 minutes.'
  }
  if (draft.agent_max_steps_per_5m < 1) {
    return 'Agent max steps per 5 minutes must be at least 1.'
  }
  if (draft.auto_quarantine_malformed_threshold < 1) {
    return 'Malformed response quarantine threshold must be at least 1.'
  }
  return null
}

async function save(): Promise<void> {
  const err = validateDraft()
  if (err) {
    emit('notice', err, 'error')
    return
  }
  saving.value = true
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
      safe_chat_tool_policy: draft.safe_chat_tool_policy as SafeChatToolPolicy,
      auto_quarantine_on_403: draft.auto_quarantine_on_403,
      auto_quarantine_malformed_threshold: Number(draft.auto_quarantine_malformed_threshold),
    })
    emit('updated', next)
    emit('notice', 'Safety guardrails saved.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="space-y-6" @submit.prevent="save">
    <!-- Presets -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Protection preset</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Choose a baseline safety envelope or customize individual rate limits and quarantine rules.
        </p>
      </div>
      <div class="grid gap-3 p-5 md:grid-cols-3">
        <button
          type="button"
          class="rounded-md border p-3.5 text-left transition"
          :class="
            draft.preset === 'maximum'
              ? 'border-blue-500 bg-raised'
              : 'border-line bg-canvas hover:border-line-strong'
          "
          @click="applyPreset('maximum')"
        >
          <div class="text-xs font-semibold text-white">Maximum Protection</div>
          <p class="mt-1 text-xs text-gray-400">
            25s+20s delay, 12/hr, 45/day, reject Safe Chat tools, strict 2-failure quarantine.
          </p>
        </button>

        <button
          type="button"
          class="rounded-md border p-3.5 text-left transition"
          :class="
            draft.preset === 'balanced'
              ? 'border-blue-500 bg-raised'
              : 'border-line bg-canvas hover:border-line-strong'
          "
          @click="applyPreset('balanced')"
        >
          <div class="text-xs font-semibold text-white">Balanced</div>
          <p class="mt-1 text-xs text-gray-400">
            15s+15s delay, 20/hr, 80/day, strip Safe Chat tools, 3-failure quarantine.
          </p>
        </button>

        <button
          type="button"
          class="rounded-md border p-3.5 text-left transition"
          :class="
            draft.preset === 'custom'
              ? 'border-blue-500 bg-raised'
              : 'border-line bg-canvas hover:border-line-strong'
          "
          @click="applyPreset('custom')"
        >
          <div class="text-xs font-semibold text-white">Custom</div>
          <p class="mt-1 text-xs text-gray-400">
            Manual parameter values within mandatory floor constraints (&ge;10s delay, &ge;60m rotation).
          </p>
        </button>
      </div>
    </section>

    <!-- Isolation -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div class="min-w-0 flex-1">
          <h2 class="text-sm font-semibold text-white">Strict Playground / Build key isolation</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Block legacy proxy keys from touching Build routes and hide Build models unless the
            caller authenticates with a managed Hybrid or Build-only key.
          </p>
        </div>
        <label class="inline-flex shrink-0 cursor-pointer items-center gap-2.5 text-xs font-medium text-white select-none">
          <input
            v-model="draft.strict_isolation"
            type="checkbox"
            aria-label="Enforce strict Playground and Build key isolation"
          />
          <span>Enforced</span>
        </label>
      </div>
    </section>

    <!-- Pacing, Quotas & Rotation -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Pacing, quotas &amp; applet rotation</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Per-account pacing mimics natural human coding cadence and prevents rapid My Apps churn.
        </p>
      </div>
      <div class="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label for="guard-min-delay" class="mb-1 block text-xs text-gray-400">
            Min delay between requests (sec, &ge;10)
          </label>
          <input
            id="guard-min-delay"
            v-model.number="draft.min_delay_sec"
            type="number"
            min="10"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-jitter" class="mb-1 block text-xs text-gray-400">
            Random jitter window (sec)
          </label>
          <input
            id="guard-jitter"
            v-model.number="draft.jitter_sec"
            type="number"
            min="0"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-hourly" class="mb-1 block text-xs text-gray-400">
            Hourly limit per account
          </label>
          <input
            id="guard-hourly"
            v-model.number="draft.hourly_limit_per_account"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-daily" class="mb-1 block text-xs text-gray-400">
            Daily limit per account
          </label>
          <input
            id="guard-daily"
            v-model.number="draft.daily_limit_per_account"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-rotate-traj" class="mb-1 block text-xs text-gray-400">
            Rotate applet every N trajectories
          </label>
          <input
            id="guard-rotate-traj"
            v-model.number="draft.applet_rotate_trajectories"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-rotate-hours" class="mb-1 block text-xs text-gray-400">
            Rotate applet every N hours
          </label>
          <input
            id="guard-rotate-hours"
            v-model.number="draft.applet_rotate_hours"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-min-applet-interval" class="mb-1 block text-xs text-gray-400">
            Min applet create cooldown (min, &ge;60)
          </label>
          <input
            id="guard-min-applet-interval"
            v-model.number="draft.min_applet_create_interval_minutes"
            type="number"
            min="60"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-agent-steps" class="mb-1 block text-xs text-gray-400">
            Agent max steps / 5 minutes
          </label>
          <input
            id="guard-agent-steps"
            v-model.number="draft.agent_max_steps_per_5m"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label class="mb-1 block text-xs text-gray-400">Safe Chat client tool policy</label>
          <UiSelect
            v-model="draft.safe_chat_tool_policy"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 text-xs text-gray-200 focus:border-blue-500 focus:outline-none"
            aria-label="Safe Chat tool policy"
            @update:model-value="markCustom"
          >
            <option value="reject">Reject requests with client tools (400)</option>
            <option value="strip">Strip client tools before upstream</option>
          </UiSelect>
        </div>

        <div>
          <label for="guard-ctx-safe" class="mb-1 block text-xs text-gray-400">
            Safe Chat max context (KB)
          </label>
          <input
            id="guard-ctx-safe"
            v-model.number="draft.max_context_kb_safe_chat"
            type="number"
            min="16"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-ctx-agent" class="mb-1 block text-xs text-gray-400">
            Coding Agent max context (KB)
          </label>
          <input
            id="guard-ctx-agent"
            v-model.number="draft.max_context_kb_agent"
            type="number"
            min="32"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>

        <div>
          <label for="guard-malformed" class="mb-1 block text-xs text-gray-400">
            Malformed failure quarantine threshold
          </label>
          <input
            id="guard-malformed"
            v-model.number="draft.auto_quarantine_malformed_threshold"
            type="number"
            min="1"
            class="w-full rounded-md border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white tabular-nums focus:border-blue-500 focus:outline-none"
            @input="markCustom"
          />
        </div>
      </div>

      <div class="border-t border-line px-5 py-3.5">
        <label class="inline-flex cursor-pointer items-center gap-2.5 text-xs font-medium text-white select-none">
          <input
            v-model="draft.auto_quarantine_on_403"
            type="checkbox"
            @change="markCustom"
          />
          <span>Auto-quarantine account immediately on HTTP 403 or Google verification prompt</span>
        </label>
      </div>
    </section>

    <!-- Save / Reset action bar -->
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel px-5 py-3.5">
      <div class="text-xs text-gray-400">
        {{ isDirty ? 'You have unsaved guardrail changes.' : 'All guardrails match active server policy.' }}
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:text-white disabled:opacity-50"
          :disabled="!isDirty || saving"
          @click="syncFromProps(state.config)"
        >
          Reset
        </button>
        <button
          type="submit"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="!isDirty || saving"
        >
          <UiIcon v-if="saving" name="spinner" :size="13" class="animate-spin" />
          <span>Save guardrails</span>
        </button>
      </div>
    </div>
  </form>
</template>
