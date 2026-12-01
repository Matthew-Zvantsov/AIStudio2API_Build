<script setup lang="ts">
import { computed } from 'vue'
import type { BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  navigate: [section: 'accounts' | 'keys' | 'guardrails' | 'events']
}>()

const quotaPercent = computed(() => {
  const cap = props.state.summary.daily_capacity
  if (cap <= 0) return 0
  return Math.min(100, Math.round((props.state.summary.requests_today / cap) * 100))
})

const routeRows = [
  {
    route: '<model>',
    example: 'gemini-2.5-pro',
    channel: 'Playground',
    profile: 'Standard',
    risk: 'Standard',
    riskClass: 'text-gray-300',
    bestFor: 'High-frequency worker loops, bash/test retries, large contexts',
  },
  {
    route: '<model>-build  ·  /build/v1',
    example: 'gemini-2.5-pro-build(high)',
    channel: 'CodeAssistantOffline',
    profile: 'Safe Chat',
    risk: 'Minimal',
    riskClass: 'text-green-400',
    bestFor: 'Architecture, planning, code review, bug analysis (no client tool bridge)',
  },
  {
    route: '<model>-build-agent  ·  /build/agent/v1',
    example: 'gemini-2.5-pro-build-agent',
    channel: 'CodeAssistantOffline',
    profile: 'Coding Agent',
    risk: 'Controlled',
    riskClass: 'text-amber-300',
    bestFor: 'Targeted IDE/CLI edits in OpenCode or OpenDevin with 5m burst & pacing caps',
  },
]

const applicabilityRows = [
  {
    scenario: 'Planner / Architect / Code Reviewer (multi-agent CLI)',
    recommendation: '<model>-build (Safe Chat)',
    level: 'Safest',
    levelClass: 'text-green-400',
    why: 'Low cadence, compact prompt, zero ask_question tool hijacking.',
  },
  {
    scenario: 'Targeted module refactor, unit tests, documentation',
    recommendation: '<model>-build (Safe Chat)',
    level: 'Low risk',
    levelClass: 'text-green-400',
    why: 'Matches natural Build usage rhythm (5–15 requests/hour with jitter).',
  },
  {
    scenario: 'Interactive OpenCode / OpenDevin coding session',
    recommendation: '<model>-build-agent (Coding Agent)',
    level: 'Moderate',
    levelClass: 'text-amber-300',
    why: 'Client tool bridge enabled under 5-minute step cap and human-like pacing.',
  },
  {
    scenario: 'Autonomous long loops (30+ tool calls / test brute-forcing)',
    recommendation: '<model> (Playground via Hybrid key)',
    level: 'Avoid in Build',
    levelClass: 'text-red-400',
    why: 'Route workers to Playground under the same Hybrid key to keep Build accounts safe.',
  },
]
</script>

<template>
  <div class="space-y-8">
    <!-- Quick readiness alert if enabled but missing opt-in accounts or keys -->
    <div
      v-if="state.summary.opt_in_accounts === 0 || state.summary.active_keys === 0"
      class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-panel px-4 py-3.5"
    >
      <div class="flex items-start gap-3">
        <UiIcon name="warning" :size="18" class="mt-0.5 shrink-0 text-amber-300" />
        <div class="text-sm">
          <p class="font-medium text-white">Setup checklist before connecting clients</p>
          <p class="mt-0.5 text-xs text-gray-400">
            <span v-if="state.summary.opt_in_accounts === 0">
              No accounts are opted into Build yet (manual opt-in is off by default).
            </span>
            <span v-if="state.summary.opt_in_accounts === 0 && state.summary.active_keys === 0">
              ·
            </span>
            <span v-if="state.summary.active_keys === 0">
              Generate a Hybrid or Build-only API key to connect OpenCode or OpenDevin CLI.
            </span>
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-if="state.summary.opt_in_accounts === 0"
          type="button"
          class="rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:text-white"
          @click="emit('navigate', 'accounts')"
        >
          Opt-in an account
        </button>
        <button
          v-if="state.summary.active_keys === 0"
          type="button"
          class="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
          @click="emit('navigate', 'keys')"
        >
          Create Hybrid / Build key
        </button>
      </div>
    </div>

    <!-- KPI summary strip -->
    <section aria-label="Build Safe Mode summary metrics">
      <div class="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        <div class="bg-panel p-4">
          <p class="text-xs font-medium text-gray-400">Opt-in Build accounts</p>
          <div class="mt-2 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.ready_accounts }}
            </span>
            <span class="text-xs text-gray-500 tabular-nums">
              / {{ state.summary.opt_in_accounts }} enabled · {{ state.accounts.length }} total
            </span>
          </div>
          <p class="mt-1.5 text-xs text-gray-500">
            {{ state.summary.build_only_accounts }} Build-only ·
            {{ state.summary.quarantined_accounts }} quarantined
          </p>
        </div>

        <div class="bg-panel p-4">
          <p class="text-xs font-medium text-gray-400">Managed API keys</p>
          <div class="mt-2 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.active_keys }}
            </span>
            <span class="text-xs text-gray-500">active</span>
          </div>
          <p class="mt-1.5 text-xs text-gray-500 tabular-nums">
            {{ state.summary.hybrid_keys }} Hybrid · {{ state.summary.build_only_keys }} Build-only
          </p>
        </div>

        <div class="bg-panel p-4">
          <p class="text-xs font-medium text-gray-400">Daily Build budget</p>
          <div class="mt-2 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.requests_today }}
            </span>
            <span class="text-xs text-gray-500 tabular-nums">
              / {{ state.summary.daily_capacity }} req ({{ quotaPercent }}%)
            </span>
          </div>
          <p class="mt-1.5 text-xs text-gray-500 tabular-nums">
            Cap {{ state.config.hourly_limit_per_account }}/hr · {{ state.config.daily_limit_per_account }}/day per account
          </p>
        </div>

        <div class="bg-panel p-4">
          <p class="text-xs font-medium text-gray-400">Active protection preset</p>
          <div class="mt-2 flex items-center gap-2">
            <UiIcon
              :name="state.summary.quarantined_accounts > 0 ? 'warning' : 'build'"
              :size="18"
              :class="state.summary.quarantined_accounts > 0 ? 'text-amber-300' : 'text-green-400'"
            />
            <span class="text-lg font-semibold capitalize text-white">
              {{ state.config.preset }}
            </span>
          </div>
          <p class="mt-1.5 text-xs text-gray-500 tabular-nums">
            Pacing {{ state.config.min_delay_sec }}–{{ state.config.min_delay_sec + state.config.jitter_sec }}s ·
            Agent {{ state.config.agent_max_steps_per_5m }} steps/5m
          </p>
        </div>
      </div>
    </section>

    <!-- 3-Route architecture table -->
    <section>
      <div class="mb-3 flex items-baseline justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-white">Hybrid routing & profile selection</h3>
          <p class="mt-0.5 text-xs text-gray-400">
            Connect IDE or multi-agent CLI with a single Hybrid key, then choose Playground vs Build per model suffix or URL prefix.
          </p>
        </div>
        <button
          type="button"
          class="text-xs font-medium text-blue-400 transition hover:underline"
          @click="emit('navigate', 'keys')"
        >
          Configure clients →
        </button>
      </div>

      <div class="overflow-x-auto rounded-lg border border-line bg-panel">
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-line text-gray-400">
              <th class="px-4 py-2.5 font-medium">Route / Model pattern</th>
              <th class="px-4 py-2.5 font-medium">Profile</th>
              <th class="px-4 py-2.5 font-medium">Ban risk</th>
              <th class="px-4 py-2.5 font-medium">Recommended role</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="row in routeRows" :key="row.route" class="align-top">
              <td class="px-4 py-3">
                <div class="font-mono font-medium text-white [font-variant-ligatures:none]">{{ row.route }}</div>
                <div class="mt-0.5 font-mono text-[11px] text-gray-500 [font-variant-ligatures:none]">{{ row.example }}</div>
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-gray-200">
                {{ row.profile }}
                <div class="mt-0.5 text-[11px] text-gray-500">{{ row.channel }}</div>
              </td>
              <td class="px-4 py-3 font-medium whitespace-nowrap" :class="row.riskClass">
                {{ row.risk }}
              </td>
              <td class="px-4 py-3 text-gray-300">{{ row.bestFor }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Safe applicability guide -->
    <section>
      <div class="mb-3 flex items-baseline justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-white">Safe applicability map</h3>
          <p class="mt-0.5 text-xs text-gray-400">
            Where Build mode delivers the highest value with the lowest detection footprint.
          </p>
        </div>
        <button
          type="button"
          class="text-xs font-medium text-blue-400 transition hover:underline"
          @click="emit('navigate', 'guardrails')"
        >
          Tune guardrails →
        </button>
      </div>

      <div class="overflow-x-auto rounded-lg border border-line bg-panel">
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-line text-gray-400">
              <th class="px-4 py-2.5 font-medium">Workload</th>
              <th class="px-4 py-2.5 font-medium">Recommended route</th>
              <th class="px-4 py-2.5 font-medium">Safety</th>
              <th class="px-4 py-2.5 font-medium">Rationale</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="row in applicabilityRows" :key="row.scenario" class="align-top">
              <td class="px-4 py-3 font-medium text-gray-200">{{ row.scenario }}</td>
              <td class="px-4 py-3 font-mono whitespace-nowrap text-blue-300 [font-variant-ligatures:none]">
                {{ row.recommendation }}
              </td>
              <td class="px-4 py-3 font-medium whitespace-nowrap" :class="row.levelClass">
                {{ row.level }}
              </td>
              <td class="px-4 py-3 text-gray-400">{{ row.why }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
