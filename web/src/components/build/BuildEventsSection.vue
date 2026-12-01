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

const selectedKind = ref<'all' | BuildEventKind>('all')
const clearing = ref(false)

const kinds: { id: 'all' | BuildEventKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'auth', label: 'Auth' },
  { id: 'profile', label: 'Profile' },
  { id: 'pacing', label: 'Pacing' },
  { id: 'quota', label: 'Quota' },
  { id: 'applet', label: 'Applet' },
  { id: 'quarantine', label: 'Quarantine' },
  { id: 'config', label: 'Config' },
]

const events = computed<BuildSecurityEvent[]>(() =>
  Array.isArray(props.state.events) ? props.state.events : [],
)

const filteredEvents = computed(() =>
  selectedKind.value === 'all'
    ? events.value
    : events.value.filter((event) => event.kind === selectedKind.value),
)

function severityClass(severity: BuildSecurityEvent['severity']): string {
  if (severity === 'error') return 'text-red-300'
  if (severity === 'warn') return 'text-amber-300'
  return 'text-blue-400'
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

async function clearLog(): Promise<void> {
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
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="item in kinds"
          :key="item.id"
          type="button"
          class="rounded border px-2.5 py-1 text-xs font-medium transition"
          :class="
            selectedKind === item.id
              ? 'border-blue-500 bg-blue-600 text-white'
              : 'border-line bg-panel text-gray-400 hover:border-line-strong hover:text-white'
          "
          @click="selectedKind = item.id"
        >
          {{ item.label }}
        </button>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-gray-200 transition hover:border-red-500/60 hover:text-red-300 disabled:opacity-50"
        :disabled="clearing || events.length === 0"
        @click="clearLog"
      >
        <UiIcon
          :name="clearing ? 'spinner' : 'trash'"
          :size="13"
          :class="clearing ? 'animate-spin' : ''"
        />
        <span>Clear log</span>
      </button>
    </div>

    <div
      v-if="filteredEvents.length === 0"
      class="rounded-lg border border-line bg-panel px-6 py-12 text-center"
    >
      <UiIcon name="logs" :size="20" class="mx-auto text-gray-500" />
      <p class="mt-2 text-sm font-medium text-gray-200">No security events recorded</p>
      <p class="mt-1 text-xs text-gray-500">
        Guardrail decisions, key updates, applet rotations, and route test checks will appear here.
      </p>
    </div>

    <div v-else class="overflow-hidden rounded-lg border border-line bg-panel">
      <div class="divide-y divide-line/60">
        <div
          v-for="event in filteredEvents"
          :key="event.id"
          class="flex flex-wrap items-start gap-3 px-4 py-3 text-xs"
        >
          <span class="shrink-0 font-mono text-[11px] text-gray-500 tabular-nums">
            {{ formatTime(event.time) }}
          </span>
          <span
            class="w-12 shrink-0 font-mono text-[11px] font-semibold uppercase"
            :class="severityClass(event.severity)"
          >
            {{ event.severity }}
          </span>
          <span class="w-20 shrink-0 font-mono text-[11px] text-gray-400 uppercase">
            {{ event.kind }}
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-gray-200">{{ event.message }}</p>
            <div
              v-if="event.account_label || event.key_name || event.profile"
              class="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-gray-500"
            >
              <span v-if="event.account_label">account={{ event.account_label }}</span>
              <span v-if="event.key_name">key={{ event.key_name }}</span>
              <span v-if="event.profile">profile={{ event.profile }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
