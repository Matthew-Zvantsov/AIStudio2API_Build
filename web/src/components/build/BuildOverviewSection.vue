<script setup lang="ts">
import { computed } from 'vue'
import type { BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

type BuildSection = 'overview' | 'accounts' | 'keys' | 'guardrails' | 'events'

const props = defineProps<{
  state: BuildStateSnapshot
  togglingMaster: boolean
}>()

const emit = defineEmits<{
  navigate: [section: BuildSection]
  enable: []
}>()

const enabled = computed(() => props.state.config.enabled)

const presetLabel = computed(() => {
  switch (props.state.config.preset) {
    case 'maximum':
      return 'Maximum Protection'
    case 'balanced':
      return 'Balanced'
    default:
      return 'Custom'
  }
})

const budgetPct = computed(() => {
  const cap = props.state.summary.daily_capacity
  if (cap <= 0) return 0
  return Math.min(100, Math.round((props.state.summary.requests_today / cap) * 100))
})

const checklist = computed(() => [
  {
    done: props.state.summary.opt_in_accounts > 0,
    title: 'Opt in at least one account for Build',
    detail:
      props.state.summary.opt_in_accounts > 0
        ? `${props.state.summary.ready_accounts} ready of ${props.state.summary.opt_in_accounts} opt-in accounts.`
        : 'Select a secondary account under Accounts & Applets to keep your main account isolated.',
    actionLabel: 'Configure accounts',
    target: 'accounts' as BuildSection,
  },
  {
    done: props.state.summary.active_keys > 0,
    title: 'Generate a Hybrid or Build-only API key',
    detail:
      props.state.summary.active_keys > 0
        ? `${props.state.summary.active_keys} active key(s) (${props.state.summary.hybrid_keys} Hybrid, ${props.state.summary.build_only_keys} Build-only).`
        : 'Create a bld_ key and pick the Coding Agent tool transport mode if needed.',
    actionLabel: 'Manage keys',
    target: 'keys' as BuildSection,
  },
  {
    done: props.state.config.strict_isolation,
    title: 'Review anti-ban pacing & strict isolation',
    detail: `${props.state.config.min_delay_sec}s + 0..${props.state.config.jitter_sec}s pacing, ${props.state.config.hourly_limit_per_account}/hr, ${props.state.config.daily_limit_per_account}/day.`,
    actionLabel: 'Open guardrails',
    target: 'guardrails' as BuildSection,
  },
])
</script>

<template>
  <div class="space-y-6">
    <!-- Standby hero when Build Safe Mode is off -->
    <section
      v-if="!enabled"
      class="rounded-lg border border-line bg-panel p-6"
    >
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="max-w-2xl space-y-2">
          <div class="inline-flex items-center gap-2 text-xs font-medium text-gray-400">
            <UiIcon name="security" :size="14" class="text-blue-400" />
            <span>Standby · Zero Build traffic allowed</span>
          </div>
          <h2 class="text-base font-semibold text-white">
            Isolated CodeAssistantOffline workspace
          </h2>
          <p class="text-xs leading-relaxed text-gray-400">
            Build Safe Mode gates all <code class="font-mono text-gray-200">-build</code> and
            <code class="font-mono text-gray-200">-build-agent</code> traffic behind manual account opt-in,
            scoped <code class="font-mono text-gray-200">bld_</code> keys, human-paced delays, rolling quotas,
            and automatic 403/malformed quarantine.
          </p>
        </div>

        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
          :disabled="togglingMaster"
          @click="emit('enable')"
        >
          <UiIcon
            :name="togglingMaster ? 'spinner' : 'play'"
            :size="13"
            :class="togglingMaster ? 'animate-spin' : ''"
          />
          <span>Enable Build Safe Mode</span>
        </button>
      </div>
    </section>

    <!-- Active KPI strip -->
    <section v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div class="rounded-lg border border-line bg-panel p-4">
        <div class="flex items-center justify-between text-xs text-gray-400">
          <span>Opt-in Accounts</span>
          <UiIcon name="accounts" :size="14" class="text-gray-500" />
        </div>
        <div class="mt-2 flex items-baseline gap-2">
          <span class="font-mono text-xl font-semibold text-white tabular-nums">
            {{ state.summary.ready_accounts }}/{{ state.summary.opt_in_accounts }}
          </span>
          <span class="text-xs text-gray-500">ready</span>
        </div>
        <div class="mt-1 text-[11px] text-gray-500">
          {{ state.summary.build_only_accounts }} build-only · {{ state.summary.quarantined_accounts }} quarantined
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel p-4">
        <div class="flex items-center justify-between text-xs text-gray-400">
          <span>Active Build Keys</span>
          <UiIcon name="terminal" :size="14" class="text-gray-500" />
        </div>
        <div class="mt-2 flex items-baseline gap-2">
          <span class="font-mono text-xl font-semibold text-white tabular-nums">
            {{ state.summary.active_keys }}
          </span>
          <span class="text-xs text-gray-500">keys</span>
        </div>
        <div class="mt-1 text-[11px] text-gray-500">
          {{ state.summary.hybrid_keys }} hybrid · {{ state.summary.build_only_keys }} build-only
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel p-4">
        <div class="flex items-center justify-between text-xs text-gray-400">
          <span>Daily Build Budget</span>
          <UiIcon name="capacity" :size="14" class="text-gray-500" />
        </div>
        <div class="mt-2 flex items-baseline gap-2">
          <span class="font-mono text-xl font-semibold text-white tabular-nums">
            {{ state.summary.requests_today }}
          </span>
          <span class="font-mono text-xs text-gray-500 tabular-nums">
            / {{ state.summary.daily_capacity }}
          </span>
        </div>
        <div class="mt-2 h-1 w-full overflow-hidden rounded-full bg-raised">
          <div
            class="h-full rounded-full transition-all"
            :class="budgetPct >= 85 ? 'bg-amber-400' : 'bg-blue-500'"
            :style="{ width: `${budgetPct}%` }"
          />
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel p-4">
        <div class="flex items-center justify-between text-xs text-gray-400">
          <span>Safety Preset</span>
          <UiIcon name="sliders" :size="14" class="text-gray-500" />
        </div>
        <div class="mt-2 text-sm font-semibold text-white">
          {{ presetLabel }}
        </div>
        <div class="mt-1 text-[11px] text-gray-500">
          {{ state.config.min_delay_sec }}–{{ state.config.min_delay_sec + state.config.jitter_sec }}s delay ·
          {{ state.config.agent_max_steps_per_5m }} agent steps / 5m
        </div>
      </div>
    </section>

    <!-- Readiness checklist -->
    <section v-if="enabled" class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-4 py-3">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
          Readiness Checklist
        </h2>
      </div>
      <div class="divide-y divide-line">
        <div
          v-for="item in checklist"
          :key="item.title"
          class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        >
          <div class="flex items-start gap-2.5">
            <UiIcon
              :name="item.done ? 'success' : 'warning'"
              :size="15"
              class="mt-0.5 shrink-0"
              :class="item.done ? 'text-green-400' : 'text-amber-400'"
            />
            <div>
              <div class="text-xs font-medium text-white">{{ item.title }}</div>
              <div class="mt-0.5 text-[11px] text-gray-400">{{ item.detail }}</div>
            </div>
          </div>
          <button
            type="button"
            class="rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-200 transition hover:text-white"
            @click="emit('navigate', item.target)"
          >
            {{ item.actionLabel }}
          </button>
        </div>
      </div>
    </section>

    <!-- Routing profiles reference -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-4 py-3">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
          Hybrid Routing &amp; Profile Selection
        </h2>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="border-b border-line text-[11px] uppercase text-gray-500">
            <tr>
              <th class="px-4 py-2.5 font-medium">Route / Model</th>
              <th class="px-4 py-2.5 font-medium">Profile</th>
              <th class="px-4 py-2.5 font-medium">Client Tools</th>
              <th class="px-4 py-2.5 font-medium">Recommended Role</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line text-gray-300">
            <tr>
              <td class="px-4 py-2.5 font-mono text-gray-200">gemini-2.5-pro</td>
              <td class="px-4 py-2.5">Playground</td>
              <td class="px-4 py-2.5 text-gray-400">Native</td>
              <td class="px-4 py-2.5 text-gray-400">Long loops, tests, bulk file reads</td>
            </tr>
            <tr>
              <td class="px-4 py-2.5 font-mono text-gray-200">*-build · /build/v1</td>
              <td class="px-4 py-2.5 text-green-400">Safe Chat</td>
              <td class="px-4 py-2.5 text-gray-400">Stripped or rejected</td>
              <td class="px-4 py-2.5 text-gray-400">Architecture, planning, code review</td>
            </tr>
            <tr>
              <td class="px-4 py-2.5 font-mono text-gray-200">*-build-agent · /build/agent/v1</td>
              <td class="px-4 py-2.5 text-blue-400">Coding Agent</td>
              <td class="px-4 py-2.5 text-gray-400">Selectable per key (3 modes)</td>
              <td class="px-4 py-2.5 text-gray-400">Targeted IDE/CLI edits in OpenCode / Claude Code</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
