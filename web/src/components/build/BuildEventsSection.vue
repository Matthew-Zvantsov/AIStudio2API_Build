<script setup lang="ts">
import { computed, ref } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildEventKind, BuildSecurityEvent, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()

type EventFilter = 'all' | BuildEventKind
const activeFilter = ref<EventFilter>('all')
const clearing = ref(false)

const filterOptions: { id: EventFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'auth', label: 'Auth & Scope' },
  { id: 'profile', label: 'Profile' },
  { id: 'pacing', label: 'Pacing' },
  { id: 'quota', label: 'Quota' },
  { id: 'applet', label: 'Applets' },
  { id: 'quarantine', label: 'Quarantine' },
  { id: 'config', label: 'Config' },
]

const filteredEvents = computed(() => {
  if (activeFilter.value === 'all') return props.state.events
  return props.state.events.filter((ev) => ev.kind === activeFilter.value)
})

function severityColor(severity: BuildSecurityEvent['severity']): string {
  if (severity === 'error') return 'text-red-400'
  if (severity === 'warn') return 'text-amber-300'
  return 'text-blue-400'
}

function severityIcon(severity: BuildSecurityEvent['severity']): 'warning' | 'security' {
  return severity === 'info' ? 'security' : 'warning'
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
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
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter security events">
        <button
          v-for="opt in filterOptions"
          :key="opt.id"
          type="button"
          class="rounded border px-2.5 py-1 text-xs font-medium transition"
          :class="
            activeFilter === opt.id
              ? 'border-blue-500 bg-raised text-white'
              : 'border-line bg-panel text-gray-400 hover:border-line-strong hover:text-gray-200'
          "
          @click="activeFilter = opt.id"
        >
          {{ opt.label }}
        </button>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-panel px-2.5 py-1 text-xs font-medium text-gray-300 transition hover:bg-raised hover:text-white disabled:opacity-40"
        :disabled="state.events.length === 0 || clearing"
        @click="clearEvents"
      >
        <UiIcon :name="clearing ? 'spinner' : 'trash'" :size="13" :class="clearing ? 'animate-spin' : ''" />
        <span>Clear log</span>
      </button>
    </div>

    <div class="overflow-hidden rounded-lg border border-line bg-panel">
      <div
        v-if="filteredEvents.length === 0"
        class="flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <UiIcon name="empty" :size="24" class="text-gray-500" />
        <p class="mt-2.5 text-sm font-medium text-gray-300">No Build security events yet</p>
        <p class="mt-1 max-w-md text-xs text-gray-500">
          Key rejections, pacing waits, quota caps, applet rotations, quarantine triggers, and configuration updates appear here in real time.
        </p>
      </div>

      <ul v-else class="divide-y divide-line">
        <li
          v-for="ev in filteredEvents"
          :key="ev.id"
          class="flex items-start gap-3 px-4 py-3 text-xs"
        >
          <UiIcon
            :name="severityIcon(ev.severity)"
            :size="15"
            class="mt-0.5 shrink-0"
            :class="severityColor(ev.severity)"
          />
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-500">
              <span class="font-mono text-gray-400 tabular-nums">{{ formatTime(ev.time) }}</span>
              <span>·</span>
              <span class="font-mono uppercase" :class="severityColor(ev.severity)">{{ ev.kind }}</span>
              <template v-if="ev.account_label">
                <span>·</span>
                <span class="text-gray-300">{{ ev.account_label }}</span>
              </template>
              <template v-if="ev.key_name">
                <span>·</span>
                <span class="text-gray-300">Key: {{ ev.key_name }}</span>
              </template>
              <template v-if="ev.profile">
                <span>·</span>
                <span class="font-mono text-gray-400">{{ ev.profile }}</span>
              </template>
            </div>
            <p class="mt-1 break-words text-gray-200">{{ ev.message }}</p>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>
