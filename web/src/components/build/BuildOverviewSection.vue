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

const capacityPercent = computed(() => {
  const cap = props.state.summary.daily_capacity
  if (cap <= 0) return 0
  return Math.min(100, Math.round((props.state.summary.requests_today / cap) * 100))
})

const setupChecklist = computed(() => [
  {
    done: props.state.summary.opt_in_accounts > 0,
    title: 'Opt in at least one account',
    detail:
      props.state.summary.opt_in_accounts > 0
        ? `${props.state.summary.ready_accounts} ready of ${props.state.summary.opt_in_accounts} opted-in`
        : 'Standard accounts are never touched unless explicitly opted in',
    section: 'accounts' as BuildSection,
    cta: 'Manage accounts',
  },
  {
    done: props.state.summary.active_keys > 0,
    title: 'Create a Hybrid or Build-only API key',
    detail:
      props.state.summary.active_keys > 0
        ? `${props.state.summary.active_keys} active keys (${props.state.summary.hybrid_keys} Hybrid · ${props.state.summary.build_only_keys} Build only)`
        : 'Generate a scoped bld_ key and copy ready-to-use OpenCode / Claude Code configs',
    section: 'keys' as BuildSection,
    cta: 'Open keys & clients',
  },
  {
    done: true,
    title: 'Review pacing, quotas, and circuit breaker',
    detail: `Preset: ${props.state.config.preset} · ${props.state.config.hourly_limit_per_account}/hr · ${props.state.config.daily_limit_per_account}/day per account`,
    section: 'guardrails' as BuildSection,
    cta: 'Adjust guardrails',
  },
])
</script>

<template>
  <div class="space-y-6">
    <!-- Standby state -->
    <template v-if="!enabled">
      <div class="rounded-lg border border-line bg-panel p-6">
        <div class="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div class="max-w-2xl space-y-2.5">
            <div class="flex items-center gap-2 text-xs font-medium text-amber-300">
              <UiIcon name="lock" :size="14" />
              <span>Standby lockdown active</span>
            </div>
            <h2 class="text-lg font-semibold text-white">
              Build Safe Mode is currently in Standby
            </h2>
            <p class="text-sm leading-6 text-gray-400">
              While in Standby, all <code class="font-mono text-gray-200">bld_...</code> keys
              (both Hybrid and Build-only) and all
              <code class="font-mono text-gray-200">-build</code>,
              <code class="font-mono text-gray-200">-build-agent</code>, and
              <code class="font-mono text-gray-200">/build/*</code> routes are strictly blocked with
              <code class="font-mono text-amber-300">403 build_mode_disabled</code>. Standard
              Playground traffic continues unaffected.
            </p>
          </div>
          <div class="shrink-0">
            <button
              type="button"
              class="inline-flex items-center gap-2 rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
              :disabled="togglingMaster"
              @click="emit('enable')"
            >
              <UiIcon
                :name="togglingMaster ? 'spinner' : 'play'"
                :size="14"
                :class="togglingMaster ? 'animate-spin' : ''"
              />
              <span>Enable Build Safe Mode</span>
            </button>
          </div>
        </div>

        <div class="mt-6 grid gap-4 border-t border-line pt-5 md:grid-cols-3">
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="flex items-center gap-2 text-xs font-semibold text-white">
              <UiIcon name="accounts" :size="14" class="text-blue-400" />
              <span>Manual account opt-in</span>
            </div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Only accounts you explicitly enable for Build are ever scheduled for
              CodeAssistantOffline requests. Optional Build-only isolation keeps them off Playground
              traffic.
            </p>
          </div>
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="flex items-center gap-2 text-xs font-semibold text-white">
              <UiIcon name="terminal" :size="14" class="text-green-400" />
              <span>Scoped Hybrid & Build-only keys</span>
            </div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Issue <code class="font-mono text-gray-300">bld_</code> keys with per-key Coding Agent
              permissions and generate multi-model OpenCode, Claude Code, and Codex configs.
            </p>
          </div>
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="flex items-center gap-2 text-xs font-semibold text-white">
              <UiIcon name="sliders" :size="14" class="text-amber-400" />
              <span>Anti-ban guardrails</span>
            </div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Enforces delay + jitter pacing, hourly/daily account budgets, applet rotation, tool
              stripping in Safe Chat, and automatic 403 quarantine.
            </p>
          </div>
        </div>
      </div>

      <div
        v-if="state.keys.length > 0 || state.summary.opt_in_accounts > 0"
        class="rounded-lg border border-line bg-panel px-5 py-4 text-xs text-gray-400"
      >
        Saved configuration preserved while in Standby:
        <span class="font-mono text-gray-200">{{ state.summary.opt_in_accounts }}</span> opted-in
        accounts ·
        <span class="font-mono text-gray-200">{{ state.keys.length }}</span> configured
        <code class="font-mono text-gray-200">bld_</code> keys (currently blocked until enabled).
      </div>
    </template>

    <!-- Active state -->
    <template v-else>
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div class="rounded-lg border border-line bg-panel p-4">
          <div class="text-xs text-gray-500">Opt-in accounts</div>
          <div class="mt-1.5 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.ready_accounts }}/{{ state.summary.opt_in_accounts }}
            </span>
            <span class="text-xs text-gray-400">ready</span>
          </div>
          <div class="mt-1 text-xs text-gray-500">
            {{ state.summary.build_only_accounts }} build-only ·
            <span :class="state.summary.quarantined_accounts > 0 ? 'text-red-400' : ''">
              {{ state.summary.quarantined_accounts }} quarantined
            </span>
          </div>
        </div>

        <div class="rounded-lg border border-line bg-panel p-4">
          <div class="text-xs text-gray-500">Active API keys</div>
          <div class="mt-1.5 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.active_keys }}
            </span>
            <span class="text-xs text-gray-400">of {{ state.keys.length }}</span>
          </div>
          <div class="mt-1 text-xs text-gray-500">
            {{ state.summary.hybrid_keys }} Hybrid · {{ state.summary.build_only_keys }} Build only
          </div>
        </div>

        <div class="rounded-lg border border-line bg-panel p-4">
          <div class="text-xs text-gray-500">Build requests today</div>
          <div class="mt-1.5 flex items-baseline gap-2">
            <span class="font-mono text-2xl font-semibold text-white tabular-nums">
              {{ state.summary.requests_today }}
            </span>
            <span class="text-xs text-gray-400">/ {{ state.summary.daily_capacity }}</span>
          </div>
          <progress
            class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-raised [&::-moz-progress-bar]:rounded-full [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:rounded-full"
            :class="
              capacityPercent >= 85
                ? '[&::-moz-progress-bar]:bg-amber-400 [&::-webkit-progress-value]:bg-amber-400'
                : '[&::-moz-progress-bar]:bg-blue-500 [&::-webkit-progress-value]:bg-blue-500'
            "
            :value="state.summary.requests_today"
            :max="Math.max(1, state.summary.daily_capacity)"
          />
        </div>

        <div class="rounded-lg border border-line bg-panel p-4">
          <div class="text-xs text-gray-500">Active guardrail preset</div>
          <div class="mt-1.5 flex items-baseline gap-2">
            <span class="text-lg font-semibold text-white capitalize">
              {{ state.config.preset }}
            </span>
            <span
              class="text-xs"
              :class="state.config.strict_isolation ? 'text-green-400' : 'text-amber-300'"
            >
              {{ state.config.strict_isolation ? 'Strict isolation' : 'Shared routes' }}
            </span>
          </div>
          <div class="mt-1 font-mono text-xs text-gray-500 tabular-nums">
            {{ state.config.min_delay_sec }}s+{{ state.config.jitter_sec }}s ·
            {{ state.config.hourly_limit_per_account }}/hr
          </div>
        </div>
      </div>

      <!-- Setup checklist -->
      <div class="rounded-lg border border-line bg-panel">
        <div class="border-b border-line px-5 py-3">
          <h3 class="text-sm font-semibold text-white">Workspace Readiness</h3>
        </div>
        <div class="divide-y divide-line">
          <div
            v-for="item in setupChecklist"
            :key="item.title"
            class="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
          >
            <div class="flex min-w-0 items-start gap-3">
              <UiIcon
                :name="item.done ? 'success' : 'warning'"
                :size="16"
                class="mt-0.5 shrink-0"
                :class="item.done ? 'text-green-400' : 'text-amber-400'"
              />
              <div class="min-w-0">
                <div class="text-sm font-medium text-white">{{ item.title }}</div>
                <div class="text-xs text-gray-400">{{ item.detail }}</div>
              </div>
            </div>
            <button
              type="button"
              class="inline-flex shrink-0 items-center gap-1 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:text-white"
              @click="emit('navigate', item.section)"
            >
              <span>{{ item.cta }}</span>
              <UiIcon name="chevronRight" :size="13" />
            </button>
          </div>
        </div>
      </div>

      <!-- Route profiles reference -->
      <div class="rounded-lg border border-line bg-panel">
        <div class="border-b border-line px-5 py-3">
          <h3 class="text-sm font-semibold text-white">Execution Profiles & Model Routing</h3>
          <p class="mt-0.5 text-xs text-gray-400">
            Choose a model suffix in your client to control which upstream channel and safety policy
            handles each request.
          </p>
        </div>
        <div class="grid gap-4 p-5 md:grid-cols-3">
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="font-mono text-xs font-semibold text-blue-400">&lt;model&gt;</div>
            <div class="mt-1 text-sm font-medium text-white">Playground (Standard)</div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Uses standard Playground channel. Accessible with
              <code class="font-mono text-gray-300">PROXY_API_KEY</code> or
              <code class="font-mono text-gray-300">Hybrid</code> keys.
            </p>
          </div>
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="font-mono text-xs font-semibold text-green-400">&lt;model&gt;-build</div>
            <div class="mt-1 text-sm font-medium text-white">Build Safe Chat</div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Uses CodeAssistantOffline with client tools
              <span class="text-gray-200">{{
                state.config.safe_chat_tool_policy === 'strip' ? 'stripped' : 'rejected'
              }}</span>
              and context capped at {{ state.config.max_context_kb_safe_chat }} KB.
            </p>
          </div>
          <div class="rounded-md border border-line bg-canvas p-4">
            <div class="font-mono text-xs font-semibold text-amber-400">
              &lt;model&gt;-build-agent
            </div>
            <div class="mt-1 text-sm font-medium text-white">Build Coding Agent</div>
            <p class="mt-1.5 text-xs leading-5 text-gray-400">
              Full agentic tool calls on CodeAssistantOffline (requires key with Coding Agent
              enabled). Capped at {{ state.config.agent_max_steps_per_5m }} steps / 5m and
              {{ state.config.max_context_kb_agent }} KB context.
            </p>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
