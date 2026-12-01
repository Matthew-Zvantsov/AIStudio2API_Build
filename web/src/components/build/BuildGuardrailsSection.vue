<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildGuardConfig, BuildPreset, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'
import UiSelect from '@/components/UiSelect.vue'
import UiSwitch from '@/components/UiSwitch.vue'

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

watch(
  () => props.state.config,
  (next) => {
    Object.assign(draft, next)
  },
  { deep: true },
)

function applyPreset(preset: BuildPreset): void {
  draft.preset = preset
  if (preset === 'maximum') {
    draft.min_delay_sec = 45
    draft.jitter_sec = 20
    draft.hourly_limit_per_account = 12
    draft.daily_limit_per_account = 40
    draft.applet_rotate_trajectories = 5
    draft.applet_rotate_hours = 12
    draft.min_applet_create_interval_minutes = 60
    draft.agent_max_steps_per_5m = 10
    draft.max_context_kb_safe_chat = 128
    draft.max_context_kb_agent = 256
    draft.safe_chat_tool_policy = 'strip'
    draft.auto_quarantine_on_403 = true
    draft.auto_quarantine_malformed_threshold = 3
  } else if (preset === 'balanced') {
    draft.min_delay_sec = 20
    draft.jitter_sec = 10
    draft.hourly_limit_per_account = 25
    draft.daily_limit_per_account = 90
    draft.applet_rotate_trajectories = 10
    draft.applet_rotate_hours = 24
    draft.min_applet_create_interval_minutes = 30
    draft.agent_max_steps_per_5m = 20
    draft.max_context_kb_safe_chat = 256
    draft.max_context_kb_agent = 512
    draft.safe_chat_tool_policy = 'strip'
    draft.auto_quarantine_on_403 = true
    draft.auto_quarantine_malformed_threshold = 4
  }
}

function markCustom(): void {
  if (draft.preset !== 'custom') draft.preset = 'custom'
}

async function save(): Promise<void> {
  saving.value = true
  try {
    const next = await api.updateBuildConfig({ ...draft })
    emit('updated', next)
    emit('notice', 'Safety guardrails saved.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    saving.value = false
  }
}

const numberInputClass =
  'w-full rounded border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-white focus:border-blue-500 focus:outline-none'
</script>

<template>
  <form class="space-y-5" @submit.prevent="save">
    <div class="rounded-lg border border-line bg-panel p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-white">Guardrail Preset & Isolation</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Control pacing, per-account quotas, applet rotation, and automatic quarantine rules.
          </p>
        </div>
        <div class="flex rounded-md border border-line bg-canvas p-0.5">
          <button
            v-for="preset in (['maximum', 'balanced', 'custom'] as const)"
            :key="preset"
            type="button"
            class="rounded px-3 py-1 text-xs font-medium capitalize transition"
            :class="
              draft.preset === preset
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-gray-200'
            "
            @click="applyPreset(preset)"
          >
            {{ preset }}
          </button>
        </div>
      </div>

      <div class="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
        <div>
          <div class="text-xs font-medium text-white">Strict key isolation</div>
          <p class="mt-0.5 text-xs text-gray-400">
            Require a dedicated <code class="font-mono text-gray-300">bld_</code> key for all
            <code class="font-mono text-gray-300">-build</code> /
            <code class="font-mono text-gray-300">-build-agent</code> routes and hide Build models
            from standard <code class="font-mono text-gray-300">PROXY_API_KEY</code> callers.
          </p>
        </div>
        <UiSwitch id="build-strict-isolation" v-model="draft.strict_isolation" />
      </div>
    </div>

    <div class="grid gap-5 lg:grid-cols-2">
      <!-- Pacing & Quotas -->
      <div class="space-y-4 rounded-lg border border-line bg-panel p-5">
        <h3 class="text-xs font-semibold tracking-wider text-gray-400 uppercase">
          Pacing & Account Budgets
        </h3>
        <div class="grid grid-cols-2 gap-3">
          <label class="space-y-1 text-xs text-gray-400">
            <span>Min delay (sec)</span>
            <input
              v-model.number="draft.min_delay_sec"
              type="number"
              min="0"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Random jitter (sec)</span>
            <input
              v-model.number="draft.jitter_sec"
              type="number"
              min="0"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Hourly limit / account</span>
            <input
              v-model.number="draft.hourly_limit_per_account"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Daily limit / account</span>
            <input
              v-model.number="draft.daily_limit_per_account"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="col-span-2 space-y-1 text-xs text-gray-400">
            <span>Coding Agent max steps per 5 minutes</span>
            <input
              v-model.number="draft.agent_max_steps_per_5m"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
        </div>
      </div>

      <!-- Applet Rotation & Context -->
      <div class="space-y-4 rounded-lg border border-line bg-panel p-5">
        <h3 class="text-xs font-semibold tracking-wider text-gray-400 uppercase">
          Applet Rotation & Context Caps
        </h3>
        <div class="grid grid-cols-2 gap-3">
          <label class="space-y-1 text-xs text-gray-400">
            <span>Rotate after trajectories</span>
            <input
              v-model.number="draft.applet_rotate_trajectories"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Rotate after hours</span>
            <input
              v-model.number="draft.applet_rotate_hours"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="col-span-2 space-y-1 text-xs text-gray-400">
            <span>Min applet creation interval (minutes)</span>
            <input
              v-model.number="draft.min_applet_create_interval_minutes"
              type="number"
              min="1"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Safe Chat max context (KB)</span>
            <input
              v-model.number="draft.max_context_kb_safe_chat"
              type="number"
              min="16"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
          <label class="space-y-1 text-xs text-gray-400">
            <span>Coding Agent max context (KB)</span>
            <input
              v-model.number="draft.max_context_kb_agent"
              type="number"
              min="16"
              :class="numberInputClass"
              @input="markCustom"
            />
          </label>
        </div>
      </div>
    </div>

    <!-- Tool Policy & Circuit Breaker -->
    <div class="grid gap-5 rounded-lg border border-line bg-panel p-5 md:grid-cols-3">
      <label class="space-y-1.5 text-xs text-gray-400">
        <span>Safe Chat client tool policy</span>
        <UiSelect
          v-model="draft.safe_chat_tool_policy"
          class="w-full rounded border border-line bg-canvas px-3 py-1.5 text-xs text-white"
          @change="markCustom"
        >
          <option value="strip">Strip client tools automatically</option>
          <option value="reject">Reject requests containing tools</option>
        </UiSelect>
      </label>

      <label class="space-y-1.5 text-xs text-gray-400">
        <span>Auto-quarantine malformed threshold</span>
        <input
          v-model.number="draft.auto_quarantine_malformed_threshold"
          type="number"
          min="1"
          :class="numberInputClass"
          @input="markCustom"
        />
      </label>

      <div class="flex items-center justify-between gap-3 pt-4">
        <span class="text-xs text-gray-300">Auto-quarantine on HTTP 403</span>
        <UiSwitch
          id="build-quarantine-403"
          v-model="draft.auto_quarantine_on_403"
          @update:model-value="markCustom"
        />
      </div>
    </div>

    <div class="flex justify-end">
      <button
        type="submit"
        class="inline-flex items-center gap-2 rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
        :disabled="saving"
      >
        <UiIcon v-if="saving" name="spinner" :size="13" class="animate-spin" />
        <span>Save Guardrails</span>
      </button>
    </div>
  </form>
</template>
