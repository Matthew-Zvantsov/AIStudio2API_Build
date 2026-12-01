<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '@/api'
import { normalizeBuildSnapshot } from '@/console'
import { useI18n } from '@/i18n'
import type { BuildStateSnapshot, Model } from '@/types'
import type { IconName } from '@/icons'
import UiIcon from '@/components/UiIcon.vue'
import BuildOverviewSection from '@/components/build/BuildOverviewSection.vue'
import BuildAccountsSection from '@/components/build/BuildAccountsSection.vue'
import BuildKeysClientsSection from '@/components/build/BuildKeysClientsSection.vue'
import BuildGuardrailsSection from '@/components/build/BuildGuardrailsSection.vue'
import BuildEventsSection from '@/components/build/BuildEventsSection.vue'

type BuildSection = 'overview' | 'accounts' | 'keys' | 'guardrails' | 'events'

const props = defineProps<{
  state: BuildStateSnapshot | null
  models: Model[]
  serviceState?: 'unavailable' | 'running' | 'launching' | 'stopping' | 'stopped' | undefined
  loading: boolean
  error: string
}>()

const emit = defineEmits<{
  refresh: []
  updated: [snapshot: BuildStateSnapshot]
  startService: []
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

const activeSection = ref<BuildSection>('overview')
const togglingMaster = ref(false)

const safeState = computed<BuildStateSnapshot | null>(() =>
  props.state ? normalizeBuildSnapshot(props.state) : null,
)

const buildEnabled = computed(() => safeState.value?.config.enabled === true)

watch(
  buildEnabled,
  (enabled) => {
    if (!enabled) {
      activeSection.value = 'overview'
    }
  },
  { immediate: true },
)

const navItems = computed<{ id: BuildSection; label: string; icon: IconName; meta: string }[]>(
  () => {
    const state = safeState.value
    const overview: { id: BuildSection; label: string; icon: IconName; meta: string } = {
      id: 'overview',
      label: 'Overview & Safety',
      icon: 'build',
      meta: '',
    }
    if (!state || !state.config.enabled) {
      return [overview]
    }
    const eventsCount = state.events.length
    return [
      overview,
      {
        id: 'accounts',
        label: 'Accounts & Applets',
        icon: 'accounts',
        meta: `${state.summary.ready_accounts}/${state.summary.opt_in_accounts}`,
      },
      {
        id: 'keys',
        label: 'API Keys & Clients',
        icon: 'terminal',
        meta: String(state.summary.active_keys),
      },
      { id: 'guardrails', label: 'Safety Guardrails', icon: 'sliders', meta: '' },
      {
        id: 'events',
        label: 'Security Log',
        icon: 'logs',
        meta: eventsCount > 0 ? String(eventsCount) : '',
      },
    ]
  },
)

function handleUpdated(next: BuildStateSnapshot): void {
  emit('updated', normalizeBuildSnapshot(next))
}

function handleNavigate(section: BuildSection): void {
  if (!buildEnabled.value && section !== 'overview') return
  activeSection.value = section
}

async function toggleMaster(): Promise<void> {
  if (!safeState.value) return
  togglingMaster.value = true
  const nextEnabled = !safeState.value.config.enabled
  try {
    const next = await api.updateBuildConfig({ enabled: nextEnabled })
    handleUpdated(next)
    if (!nextEnabled) {
      activeSection.value = 'overview'
    }
    emit(
      'notice',
      nextEnabled ? 'Build Safe Mode activated.' : 'Build Safe Mode switched to standby.',
      'success',
    )
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    togglingMaster.value = false
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-canvas">
    <!-- Top sticky header -->
    <header class="shrink-0 border-b border-line bg-panel px-5 py-4 sm:px-6">
      <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
        <div class="flex items-start gap-3">
          <div
            class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-raised"
          >
            <UiIcon
              name="build"
              :size="17"
              :class="buildEnabled ? 'text-green-400' : 'text-gray-400'"
            />
          </div>
          <div>
            <div class="flex flex-wrap items-center gap-2.5">
              <h1 class="text-base font-semibold text-white">Build Safe Mode</h1>
              <span
                v-if="safeState"
                class="inline-flex items-center gap-1.5 text-xs font-medium"
                :class="buildEnabled ? 'text-green-400' : 'text-gray-500'"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :class="buildEnabled ? 'bg-green-500' : 'bg-gray-600'"
                />
                {{ buildEnabled ? 'Active' : 'Standby' }}
              </span>
              <span
                v-if="safeState && safeState.config.strict_isolation"
                class="text-xs text-gray-500"
              >
                · Strict isolation
              </span>
            </div>
            <p class="mt-0.5 text-xs text-gray-400">
              Isolated CodeAssistantOffline workspace with manual opt-in accounts, Hybrid / Build-only keys, and anti-ban guardrails.
            </p>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:text-white disabled:opacity-50"
            :disabled="loading"
            @click="emit('refresh')"
          >
            <UiIcon name="refresh" :size="13" :class="loading ? 'animate-spin' : ''" />
            <span>Refresh</span>
          </button>

          <button
            v-if="safeState"
            type="button"
            class="inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
            :class="
              buildEnabled
                ? 'border border-line-strong bg-raised text-gray-200 hover:border-red-500/60 hover:text-red-300'
                : 'bg-blue-600 text-white hover:bg-blue-500'
            "
            :disabled="togglingMaster"
            @click="toggleMaster"
          >
            <UiIcon
              :name="togglingMaster ? 'spinner' : buildEnabled ? 'stop' : 'play'"
              :size="13"
              :class="togglingMaster ? 'animate-spin' : ''"
            />
            <span>{{ buildEnabled ? 'Disable Build Safe Mode' : 'Enable Build Safe Mode' }}</span>
          </button>
        </div>
      </div>

      <!-- Horizontal sub-navigation bar -->
      <nav
        aria-label="Build Safe Mode sections"
        class="mx-auto mt-4 -mb-4 flex max-w-6xl items-center gap-1 overflow-x-auto"
      >
        <button
          v-for="item in navItems"
          :key="item.id"
          type="button"
          class="inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-medium transition"
          :class="
            activeSection === item.id
              ? 'border-blue-500 text-white'
              : 'border-transparent text-gray-400 hover:text-gray-200'
          "
          @click="handleNavigate(item.id)"
        >
          <UiIcon :name="item.icon" :size="14" />
          <span>{{ item.label }}</span>
          <span
            v-if="item.meta !== ''"
            class="font-mono text-[11px] tabular-nums"
            :class="activeSection === item.id ? 'text-blue-400' : 'text-gray-500'"
          >
            {{ item.meta }}
          </span>
        </button>
      </nav>
    </header>

    <!-- Scrollable content body -->
    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6">
      <div class="mx-auto max-w-6xl">
        <div
          v-if="error !== '' && safeState === null"
          class="flex items-center justify-between gap-4 rounded-lg border border-red-500/40 bg-panel px-4 py-3 text-xs text-red-300"
        >
          <span>{{ error }}</span>
          <button
            type="button"
            class="rounded border border-line-strong bg-raised px-2.5 py-1 text-gray-200 hover:text-white"
            @click="emit('refresh')"
          >
            Retry
          </button>
        </div>

        <div
          v-else-if="safeState === null"
          class="flex items-center justify-center py-16 text-xs text-gray-400"
        >
          <UiIcon name="spinner" :size="16" class="mr-2 animate-spin" />
          <span>Loading Build Safe Mode state...</span>
        </div>

        <template v-else>
          <BuildOverviewSection
            v-if="!buildEnabled || activeSection === 'overview'"
            :state="safeState"
            :toggling-master="togglingMaster"
            @navigate="handleNavigate"
            @enable="toggleMaster"
          />
          <BuildAccountsSection
            v-else-if="activeSection === 'accounts'"
            :state="safeState"
            @updated="handleUpdated"
            @notice="(msg, tone) => emit('notice', msg, tone)"
          />
          <BuildKeysClientsSection
            v-else-if="activeSection === 'keys'"
            :state="safeState"
            :models="models"
            :service-state="serviceState"
            @updated="handleUpdated"
            @refresh="emit('refresh')"
            @start-service="emit('startService')"
            @notice="(msg, tone) => emit('notice', msg, tone)"
          />
          <BuildGuardrailsSection
            v-else-if="activeSection === 'guardrails'"
            :state="safeState"
            @updated="handleUpdated"
            @notice="(msg, tone) => emit('notice', msg, tone)"
          />
          <BuildEventsSection
            v-else
            :state="safeState"
            @updated="handleUpdated"
            @notice="(msg, tone) => emit('notice', msg, tone)"
          />
        </template>
      </div>
    </div>
  </div>
</template>
