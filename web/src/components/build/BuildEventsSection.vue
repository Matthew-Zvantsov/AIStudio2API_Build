<script setup lang="ts">
import { computed, ref } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildEventKind, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()
const activeKind = ref<'all' | BuildEventKind>('all')
const clearing = ref(false)

const categories: { id: 'all' | BuildEventKind; label: string }[] = [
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
  if (activeKind.value === 'all') return props.state.events
  return props.state.events.filter((e) => e.kind === activeKind.value)
})

async function clearLog(): Promise<void> {
  clearing.value = true
  try {
    const next = await api.clearBuildEvents()
    emit('updated', next)
    emit('notice', 'Cleared Build security log.', 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    clearing.value = false
  }
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString()
  } catch {
    return iso
  }
}
</script>

<template>
  <section class="rounded-lg border border-line bg-panel">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
      <div class="flex flex-wrap items-center gap-1">
        <button
          v-for="cat in categories"
          :key="cat.id"
          type="button"
          class="rounded px-2.5 py-1 text-xs transition"
          :class="
            activeKind === cat.id
              ? 'bg-raised font-medium text-white'
              : 'text-gray-400 hover:text-gray-200'
          "
          @click="activeKind = cat.id"
        >
          {{ cat.label }}
        </button>
      </div>

      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-300 hover:text-white disabled:opacity-50"
        :disabled="clearing || state.events.length === 0"
        @click="clearLog"
      >
        <UiIcon name="trash" :size="12" />
        <span>Clear log</span>
      </button>
    </div>

    <div v-if="filteredEvents.length === 0" class="px-4 py-10 text-center text-xs text-gray-400">
      No Build security events recorded for this filter.
    </div>

    <div v-else class="divide-y divide-line">
      <div
        v-for="ev in filteredEvents"
        :key="ev.id"
        class="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5 text-xs"
      >
        <div class="flex items-start gap-2.5">
          <span
            class="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
            :class="
              ev.severity === 'error'
                ? 'bg-red-500'
                : ev.severity === 'warn'
                  ? 'bg-amber-400'
                  : 'bg-blue-400'
            "
          />
          <div>
            <div class="text-gray-200">{{ ev.message }}</div>
            <div class="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-gray-500">
              <span>{{ ev.kind }}</span>
              <span v-if="ev.key_name">· key={{ ev.key_name }}</span>
              <span v-if="ev.account_label">· account={{ ev.account_label }}</span>
              <span v-if="ev.profile">· profile={{ ev.profile }}</span>
            </div>
          </div>
        </div>
        <span class="shrink-0 font-mono text-[11px] text-gray-500 tabular-nums">
          {{ formatTime(ev.time) }}
        </span>
      </div>
    </div>
  </section>
</template>
