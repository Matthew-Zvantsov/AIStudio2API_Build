<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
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
const saving = ref(false)

const form = reactive<BuildGuardConfig>({ ...props.state.config })

watch(
  () => props.state.config,
  (cfg) => {
    Object.assign(form, cfg)
  },
  { deep: true },
)

function applyPreset(preset: BuildPreset): void {
  form.preset = preset
  if (preset === 'maximum') {
    form.min_delay_sec = 25
    form.jitter_sec = 20
    form.hourly_limit_per_account = 12
    form.daily_limit_per_account = 45
    form.applet_rotate_trajectories = 25
    form.applet_rotate_hours = 12
    form.min_applet_create_interval_minutes = 60
    form.agent_max_steps_per_5m = 6
    form.max_context_kb_safe_chat = 120
    form.max_context_kb_agent = 240
    form.auto_quarantine_on_403 = true
    form.auto_quarantine_malformed_threshold = 2
  } else if (preset === 'balanced') {
    form.min_delay_sec = 12
    form.jitter_sec = 10
    form.hourly_limit_per_account = 24
    form.daily_limit_per_account = 90
    form.applet_rotate_trajectories = 40
    form.applet_rotate_hours = 24
    form.min_applet_create_interval_minutes = 45
    form.agent_max_steps_per_5m = 12
    form.max_context_kb_safe_chat = 180
    form.max_context_kb_agent = 360
    form.auto_quarantine_on_403 = true
    form.auto_quarantine_malformed_threshold = 3
  }
}

async function save(): Promise<void> {
  saving.value = true
  try {
    const next = await api.updateBuildConfig({ ...form })
    emit('updated', next)
    emit('notice', 'Saved Build safety guardrails.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="rounded-lg border border-line bg-panel">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
      <div>
        <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
          Anti-Ban Guardrails &amp; Quotas
        </h2>
        <p class="mt-0.5 text-[11px] text-gray-400">
          Human-paced delays, rolling account limits, applet hygiene, and circuit-breaker quarantine.
        </p>
      </div>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        :disabled="saving"
        @click="save"
      >
        <UiIcon v-if="saving" name="spinner" :size="12" class="animate-spin" />
        <span>Save guardrails</span>
      </button>
    </div>

    <div class="space-y-5 p-4">
      <!-- Presets -->
      <div>
        <div class="mb-2 text-[11px] font-medium text-gray-300">Protection Preset</div>
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button
            v-for="p in (['maximum', 'balanced', 'custom'] as BuildPreset[])"
            :key="p"
            type="button"
            class="rounded border px-3 py-2 text-left text-xs transition"
            :class="
              form.preset === p
                ? 'border-blue-500 bg-blue-500/10 text-white'
                : 'border-line-strong bg-canvas text-gray-400 hover:text-gray-200'
            "
            @click="applyPreset(p)"
          >
            <div class="font-medium capitalize">
              {{ p === 'maximum' ? 'Maximum Protection' : p === 'balanced' ? 'Balanced' : 'Custom' }}
            </div>
            <div class="mt-0.5 text-[10px] text-gray-400">
              {{
                p === 'maximum'
                  ? '25–45s pacing, 12/hr, 45/day'
                  : p === 'balanced'
                    ? '12–22s pacing, 24/hr, 90/day'
                    : 'Manual limits below'
              }}
            </div>
          </button>
        </div>
      </div>

      <!-- Isolation & Tool Policy -->
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label class="flex cursor-pointer items-start gap-2.5 rounded border border-line bg-canvas p-3">
          <input
            v-model="form.strict_isolation"
            type="checkbox"
            class="mt-0.5 h-3.5 w-3.5 accent-blue-600"
          />
          <div>
            <div class="text-xs font-medium text-white">Strict Playground / Build key isolation</div>
            <div class="mt-0.5 text-[11px] text-gray-400">
              Blocks standard PROXY_API_KEY on -build routes and blocks Build-only keys on Playground.
            </div>
          </div>
        </label>

        <div class="rounded border border-line bg-canvas p-3">
          <label class="mb-1 block text-xs font-medium text-white">Safe Chat (-build) tool policy</label>
          <select
            :value="form.safe_chat_tool_policy"
            class="mt-1 w-full rounded border border-line-strong bg-panel px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none"
            @change="
              form.safe_chat_tool_policy = ($event.target as HTMLSelectElement)
                .value as SafeChatToolPolicy
            "
          >
            <option value="strip">Strip client tools silently (recommended for CLI clients)</option>
            <option value="reject">Reject with HTTP 400 when client tools are present</option>
          </select>
        </div>
      </div>

      <!-- Numeric limits -->
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Min delay (sec)</span>
          <input
            v-model.number="form.min_delay_sec"
            type="number"
            min="0"
            max="300"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Random jitter (sec)</span>
          <input
            v-model.number="form.jitter_sec"
            type="number"
            min="0"
            max="120"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Hourly cap / account</span>
          <input
            v-model.number="form.hourly_limit_per_account"
            type="number"
            min="1"
            max="200"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Daily cap / account</span>
          <input
            v-model.number="form.daily_limit_per_account"
            type="number"
            min="1"
            max="1000"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Agent steps / 5 min</span>
          <input
            v-model.number="form.agent_max_steps_per_5m"
            type="number"
            min="1"
            max="60"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Safe Chat cap (KB)</span>
          <input
            v-model.number="form.max_context_kb_safe_chat"
            type="number"
            min="16"
            max="2048"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Agent cap (KB)</span>
          <input
            v-model.number="form.max_context_kb_agent"
            type="number"
            min="16"
            max="4096"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-[11px] text-gray-400">Applet create cooldown (min)</span>
          <input
            v-model.number="form.min_applet_create_interval_minutes"
            type="number"
            min="5"
            max="1440"
            class="w-full rounded border border-line-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-white"
            @input="form.preset = 'custom'"
          />
        </label>
      </div>

      <!-- Auto-quarantine -->
      <div class="flex flex-wrap items-center justify-between gap-4 rounded border border-line bg-canvas p-3">
        <label class="flex cursor-pointer items-center gap-2 text-xs text-white">
          <input
            v-model="form.auto_quarantine_on_403"
            type="checkbox"
            class="h-3.5 w-3.5 accent-blue-600"
          />
          <span>Auto-quarantine account on HTTP 403 / verification</span>
        </label>
        <label class="flex items-center gap-2 text-xs text-gray-300">
          <span>Malformed call threshold</span>
          <input
            v-model.number="form.auto_quarantine_malformed_threshold"
            type="number"
            min="1"
            max="20"
            class="w-16 rounded border border-line-strong bg-panel px-2 py-1 font-mono text-xs text-white"
          />
        </label>
      </div>
    </div>
  </section>
</template>
