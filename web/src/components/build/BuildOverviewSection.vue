<script setup lang="ts">
import { computed } from 'vue'
import type { BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

type BuildSection = 'overview' | 'accounts' | 'keys' | 'guardrails' | 'events'

const props = defineProps<{
  state: BuildStateSnapshot
  togglingMaster?: boolean
}>()

const emit = defineEmits<{
  navigate: [section: BuildSection]
  enable: []
}>()

const enabled = computed(() => props.state.config.enabled)

const presetLabel = computed(() => {
  if (props.state.config.preset === 'maximum') return 'Maximum Protection'
  if (props.state.config.preset === 'balanced') return 'Balanced'
  return 'Custom'
})

const checklist = computed(() => [
  {
    step: '01',
    title: 'Activate Build Safe Mode',
    detail: enabled.value
      ? `Active with ${presetLabel.value} guardrails.`
      : 'Currently in Standby. All /build routes and -build suffixes are blocked until enabled.',
    done: enabled.value,
    actionLabel: enabled.value ? 'Active' : 'Enable now',
    section: null as BuildSection | null,
  },
  {
    step: '02',
    title: 'Opt-in disposable Build accounts',
    detail:
      props.state.summary.opt_in_accounts > 0
        ? `${props.state.summary.ready_accounts} ready out of ${props.state.summary.opt_in_accounts} opt-in account(s).`
        : 'No accounts opted in yet. Main Playground accounts stay excluded by default.',
    done: props.state.summary.ready_accounts > 0,
    actionLabel: 'Manage accounts',
    section: 'accounts' as BuildSection,
  },
  {
    step: '03',
    title: 'Generate Hybrid or Build-only API keys',
    detail:
      props.state.summary.active_keys > 0
        ? `${props.state.summary.active_keys} active key(s) (${props.state.summary.hybrid_keys} Hybrid, ${props.state.summary.build_only_keys} Build-only).`
        : 'Create dedicated client keys so Playground keys can never touch Build traffic.',
    done: props.state.summary.active_keys > 0,
    actionLabel: 'Configure keys',
    section: 'keys' as BuildSection,
  },
  {
    step: '04',
    title: 'Verify guardrails & isolation',
    detail: `${props.state.config.min_delay_sec}s min delay (+0-${props.state.config.jitter_sec}s jitter), ${props.state.config.hourly_limit_per_account}/hr, ${props.state.config.daily_limit_per_account}/day per account.`,
    done: props.state.config.strict_isolation,
    actionLabel: 'Tune guardrails',
    section: 'guardrails' as BuildSection,
  },
])

const routingRows = [
  {
    pattern: 'gemini-2.5-pro',
    endpoint: '/v1/chat/completions',
    profile: 'Playground',
    channel: 'Standard API',
    keys: 'Playground key or Hybrid key',
    behavior: 'Normal Playground upstream; Build guardrails do not interfere.',
  },
  {
    pattern: 'gemini-2.5-pro-build',
    endpoint: '/v1/chat/completions or /build/v1',
    profile: 'Safe Chat',
    channel: 'CodeAssistantOffline',
    keys: 'Hybrid or Build-only key',
    behavior: 'Conversational Build route with strict tool stripping/rejection and context cap.',
  },
  {
    pattern: 'gemini-2.5-pro-build-agent',
    endpoint: '/v1/chat/completions or /build/agent/v1',
    profile: 'Coding Agent',
    channel: 'CodeAssistantOffline',
    keys: 'Key with Coding Agent permission',
    behavior: 'Multi-step agent loop capped by 5-minute step budget and applet rotation.',
  },
]

const applicabilityRows = [
  {
    workload: 'Interactive coding chat & architecture Q&A',
    recommended: 'Safe Chat (-build)',
    status: 'Recommended',
    note: 'Low ban risk when paced on dedicated opt-in accounts with natural applet titles.',
  },
  {
    workload: 'Multi-file CLI agents (OpenCode, OpenHands, Claude Code, Codex)',
    recommended: 'Coding Agent (-build-agent)',
    status: 'Guarded',
    note: 'Requires explicit per-key opt-in; enforces 5m step budget and automatic quarantine on 403.',
  },
  {
    workload: 'High-volume batch scraping / parallel agent swarms',
    recommended: 'Blocked by guardrails',
    status: 'Unsafe',
    note: 'Never run high-concurrency loops on Build; use standard Playground or official API.',
  },
]
</script>

<template>
  <div class="space-y-6">
    <!-- Standby banner -->
    <section
      v-if="!enabled"
      class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-amber-500/40 bg-panel px-5 py-4"
    >
      <div class="flex min-w-0 flex-1 items-start gap-3">
        <UiIcon name="warning" :size="18" class="mt-0.5 shrink-0 text-amber-300" />
        <div class="min-w-0">
          <h2 class="text-sm font-semibold text-white">Build Safe Mode is in Standby</h2>
          <p class="mt-1 text-xs leading-5 text-gray-400">
            All <code class="font-mono text-gray-200 [font-variant-ligatures:none]">-build</code>,
            <code class="font-mono text-gray-200 [font-variant-ligatures:none]">-build-agent</code>,
            <code class="font-mono text-gray-200 [font-variant-ligatures:none]">/build/v1</code>,
            and
            <code class="font-mono text-gray-200 [font-variant-ligatures:none]">/build/agent/v1</code>
            routes are currently rejected. Enable Build Safe Mode to unlock account opt-in, API key
            isolation, safety guardrails, and security telemetry.
          </p>
        </div>
      </div>
      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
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
    </section>

    <!-- KPI summary strip -->
    <section class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="rounded-lg border border-line bg-panel px-4 py-3.5">
        <div class="text-xs text-gray-500">Opt-in Build accounts</div>
        <div class="mt-1 flex items-baseline gap-1.5 font-mono text-xl font-semibold text-white tabular-nums">
          <span>{{ state.summary.ready_accounts }}</span>
          <span class="text-xs font-normal text-gray-500">/ {{ state.summary.opt_in_accounts }} ready</span>
        </div>
        <div class="mt-1 text-xs text-gray-400 tabular-nums">
          {{ state.summary.quarantined_accounts }} quarantined · {{ state.summary.build_only_accounts }} build-only
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel px-4 py-3.5">
        <div class="text-xs text-gray-500">Managed API keys</div>
        <div class="mt-1 flex items-baseline gap-1.5 font-mono text-xl font-semibold text-white tabular-nums">
          <span>{{ state.summary.active_keys }}</span>
          <span class="text-xs font-normal text-gray-500">active</span>
        </div>
        <div class="mt-1 text-xs text-gray-400 tabular-nums">
          {{ state.summary.hybrid_keys }} Hybrid · {{ state.summary.build_only_keys }} Build-only
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel px-4 py-3.5">
        <div class="text-xs text-gray-500">Daily Build budget</div>
        <div class="mt-1 flex items-baseline gap-1.5 font-mono text-xl font-semibold text-white tabular-nums">
          <span>{{ state.summary.requests_today }}</span>
          <span class="text-xs font-normal text-gray-500">/ {{ state.summary.daily_capacity }}</span>
        </div>
        <div class="mt-1 text-xs text-gray-400 tabular-nums">
          {{ state.config.hourly_limit_per_account }}/hr · {{ state.config.daily_limit_per_account }}/day cap
        </div>
      </div>

      <div class="rounded-lg border border-line bg-panel px-4 py-3.5">
        <div class="text-xs text-gray-500">Guardrail profile</div>
        <div class="mt-1 text-base font-semibold text-white">{{ presetLabel }}</div>
        <div class="mt-1 text-xs text-gray-400 tabular-nums">
          {{ state.config.min_delay_sec }}s delay · {{ state.config.strict_isolation ? 'Strict isolation' : 'Relaxed isolation' }}
        </div>
      </div>
    </section>

    <!-- Operational checklist -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="flex items-center justify-between border-b border-line px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-white">Safety rollout checklist</h2>
          <p class="mt-0.5 text-xs text-gray-400">
            Follow these steps before connecting coding CLI tools to CodeAssistantOffline.
          </p>
        </div>
      </div>
      <div class="divide-y divide-line">
        <div
          v-for="item in checklist"
          :key="item.step"
          class="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
        >
          <div class="flex min-w-0 flex-1 items-start gap-3">
            <span
              class="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px] font-mono tabular-nums"
              :class="
                item.done
                  ? 'border-green-600/50 bg-green-900/20 text-green-300'
                  : 'border-line-strong bg-raised text-gray-400'
              "
            >
              <UiIcon v-if="item.done" name="check" :size="12" />
              <template v-else>{{ item.step }}</template>
            </span>
            <div class="min-w-0">
              <div class="text-xs font-medium text-white">{{ item.title }}</div>
              <p class="mt-0.5 text-xs text-gray-400">{{ item.detail }}</p>
            </div>
          </div>
          <button
            v-if="item.section === null && !enabled"
            type="button"
            class="shrink-0 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
            :disabled="togglingMaster"
            @click="emit('enable')"
          >
            {{ item.actionLabel }}
          </button>
          <button
            v-else-if="item.section !== null && enabled"
            type="button"
            class="shrink-0 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:text-white"
            @click="emit('navigate', item.section)"
          >
            {{ item.actionLabel }}
          </button>
          <span
            v-else
            class="shrink-0 text-xs font-medium"
            :class="item.done ? 'text-green-400' : 'text-gray-500'"
          >
            {{ item.done ? 'Completed' : 'Requires active mode' }}
          </span>
        </div>
      </div>
    </section>

    <!-- Hybrid routing matrix -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Hybrid routing matrix</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Clients can address Build routes via unified model suffixes or dedicated path prefixes.
        </p>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-line text-gray-500">
              <th class="px-5 py-2.5 font-medium">Model pattern</th>
              <th class="px-4 py-2.5 font-medium">Endpoint</th>
              <th class="px-4 py-2.5 font-medium">Profile</th>
              <th class="px-4 py-2.5 font-medium">Accepted keys</th>
              <th class="px-5 py-2.5 font-medium">Guard behavior</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line/60">
            <tr v-for="row in routingRows" :key="row.pattern">
              <td class="px-5 py-3 font-mono text-blue-400 [font-variant-ligatures:none]">
                {{ row.pattern }}
              </td>
              <td class="px-4 py-3 font-mono text-gray-300 [font-variant-ligatures:none]">
                {{ row.endpoint }}
              </td>
              <td class="px-4 py-3 font-medium text-white">{{ row.profile }}</td>
              <td class="px-4 py-3 text-gray-300">{{ row.keys }}</td>
              <td class="px-5 py-3 text-gray-400">{{ row.behavior }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Safe applicability map -->
    <section class="rounded-lg border border-line bg-panel">
      <div class="border-b border-line px-5 py-3.5">
        <h2 class="text-sm font-semibold text-white">Workload applicability</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Operational boundaries designed to minimize Google account verification and suspension risk.
        </p>
      </div>
      <div class="divide-y divide-line/60">
        <div
          v-for="row in applicabilityRows"
          :key="row.workload"
          class="grid gap-2 px-5 py-3.5 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1.4fr)] sm:items-center sm:gap-4"
        >
          <div class="text-xs font-medium text-white">{{ row.workload }}</div>
          <div class="font-mono text-xs text-gray-300 [font-variant-ligatures:none]">
            {{ row.recommended }}
          </div>
          <div class="text-xs text-gray-400">{{ row.note }}</div>
        </div>
      </div>
    </section>
  </div>
</template>
