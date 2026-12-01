<script setup lang="ts">
import { computed, ref } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildEventKind, BuildStateSnapshot } from '@/types'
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
const severityFilter = ref<'all' | 'info' | 'warn' | 'error'>('all')
const kindFilter = ref<'all' | BuildEventKind>('all')
const clearing = ref(false)

const filteredEvents = computed(() =>
  props.state.events.filter((event) => {
    if (severityFilter.value !== 'all' && event.severity !== severityFilter.value) return false
    if (kindFilter.value !== 'all' && event.kind !== kindFilter.value) return false
    return true
  }),
)

function severityBadge(severity: 'info' | 'warn' | 'error'): string {
  if (severity === 'error') return 'border-red-500/40 bg-red-500/10 text-red-300'
  if (severity === 'warn') return 'border-amber-500/40 bg-amber-500/10 text-amber-300'
  return 'border-line bg-raised text-gray-300'
}

function formatTime(time: string): string {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return time
  return date.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

async function clearEvents(): Promise<void> {
  clearing.value = true
  try {
    const next = await api.clearBuildEvents()
    emit('updated', next)
    emit('notice', 'Build security log cleared.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    clearing.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel px-5 py-3.5"
    >
      <div class="flex flex-wrap items-center gap-2">
        <UiSelect
          v-model="severityFilter"
          class="rounded border border-line bg-canvas px-2.5 py-1.5 text-xs text-gray-200"
          aria-label="Filter by severity"
        >
          <option value="all">All severities</option>
          <option value="error">Errors</option>
          <option value="warn">Warnings</option>
          <option value="info">Info</option>
        </UiSelect>
        <UiSelect
          v-model="kindFilter"
          class="rounded border border-line bg-canvas px-2.5 py-1.5 text-xs text-gray-200"
          aria-label="Filter by category"
        >
          <option value="all">All categories</option>
          <option value="auth">Auth</option>
          <option value="profile">Profile</option>
          <option value="pacing">Pacing</option>
          <option value="quota">Quota</option>
          <option value="applet">Applet</option>
          <option value="quarantine">Quarantine</option>
          <option value="config">Config</option>
        </UiSelect>
        <span class="text-xs text-gray-500 tabular-nums">
          {{ filteredEvents.length }} events
        </span>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs text-gray-300 transition hover:text-white disabled:opacity-50"
        :disabled="clearing || props.state.events.length === 0"
        @click="clearEvents"
      >
        <UiIcon name="trash" :size="13" />
        <span>Clear Log</span>
      </button>
    </div>

    <div
      v-if="filteredEvents.length === 0"
      class="rounded-lg border border-line bg-panel py-12 text-center text-sm text-gray-500"
    >
      No security events match the current filter.
    </div>

    <div v-else class="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
      <div
        v-for="event in filteredEvents"
        :key="event.id"
        class="flex flex-wrap items-start gap-3 px-4 py-3 text-xs"
      >
        <span class="w-32 shrink-0 font-mono text-gray-500 tabular-nums">
          {{ formatTime(event.time) }}
        </span>
        <span
          class="rounded border px-1.5 py-0.5 font-mono text-[11px] uppercase"
          :class="severityBadge(event.severity)"
        >
          {{ event.severity }}
        </span>
        <span class="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-gray-400">
          {{ event.kind }}
        </span>
        <div class="min-w-0 flex-1 space-y-1">
          <p class="text-gray-200">{{ event.message }}</p>
          <div class="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-gray-500">
            <span v-if="event.account_label">Account: {{ event.account_label }}</span>
            <span v-if="event.key_name">Key: {{ event.key_name }}</span>
            <span v-if="event.profile">Profile: {{ event.profile }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
