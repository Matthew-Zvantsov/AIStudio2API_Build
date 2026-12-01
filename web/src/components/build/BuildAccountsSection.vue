<script setup lang="ts">
import { ref } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildAccountState, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()
const busyAccountId = ref('')

function statusMeta(acc: BuildAccountState): { label: string; icon: 'success' | 'warning' | 'disable'; cls: string } {
  if (acc.quarantined) {
    return { label: 'Quarantined', icon: 'warning', cls: 'text-red-400' }
  }
  if (!acc.build_enabled) {
    return { label: 'Opt-out', icon: 'disable', cls: 'text-gray-500' }
  }
  if (!acc.account_enabled || acc.account_state !== 'ready') {
    return { label: acc.account_state || 'Unavailable', icon: 'warning', cls: 'text-amber-300' }
  }
  if (
    acc.requests_last_hour >= props.state.config.hourly_limit_per_account ||
    acc.requests_today >= props.state.config.daily_limit_per_account
  ) {
    return { label: 'Cap reached', icon: 'warning', cls: 'text-amber-300' }
  }
  return { label: 'Ready', icon: 'success', cls: 'text-green-400' }
}

async function toggleOptIn(acc: BuildAccountState, buildEnabled: boolean): Promise<void> {
  busyAccountId.value = acc.account_id
  try {
    const snapshot = await api.updateBuildAccount(acc.account_id, {
      build_enabled: buildEnabled,
      build_only: buildEnabled ? acc.build_only : false,
    })
    emit('updated', snapshot)
    emit(
      'notice',
      buildEnabled
        ? `Enabled Build Safe Mode on ${acc.label}`
        : `Disabled Build Safe Mode on ${acc.label}`,
      'success',
    )
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyAccountId.value = ''
  }
}

async function toggleBuildOnly(acc: BuildAccountState, buildOnly: boolean): Promise<void> {
  busyAccountId.value = acc.account_id
  try {
    const snapshot = await api.updateBuildAccount(acc.account_id, {
      build_enabled: acc.build_enabled,
      build_only: buildOnly,
    })
    emit('updated', snapshot)
    emit(
      'notice',
      buildOnly
        ? `${acc.label} is now reserved for Build only (excluded from Playground)`
        : `${acc.label} can now serve both Playground and Build`,
      'success',
    )
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyAccountId.value = ''
  }
}

async function rotateApplet(acc: BuildAccountState): Promise<void> {
  busyAccountId.value = acc.account_id
  try {
    const snapshot = await api.rotateBuildApplet(acc.account_id)
    emit('updated', snapshot)
    emit('notice', `Rotated Build applet for ${acc.label}`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyAccountId.value = ''
  }
}

async function clearQuarantine(acc: BuildAccountState): Promise<void> {
  busyAccountId.value = acc.account_id
  try {
    const snapshot = await api.clearBuildQuarantine(acc.account_id)
    emit('updated', snapshot)
    emit('notice', `Cleared Build quarantine for ${acc.label}`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyAccountId.value = ''
  }
}
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h3 class="text-sm font-semibold text-white">Account isolation & applet rotation</h3>
        <p class="mt-0.5 text-xs text-gray-400">
          Build is disabled on all accounts by default. Opt in specific secondary accounts, optionally mark them Build-only, and rotate applets with neutral titles.
        </p>
      </div>
      <div class="text-xs text-gray-500 tabular-nums">
        Auto-rotate every {{ state.config.applet_rotate_trajectories }} threads or {{ state.config.applet_rotate_hours }}h ·
        Min interval {{ state.config.min_applet_create_interval_minutes }}m
      </div>
    </div>

    <div
      v-if="state.accounts.length === 0"
      class="flex flex-col items-center justify-center rounded-lg border border-line bg-panel px-6 py-12 text-center"
    >
      <UiIcon name="empty" :size="28" class="text-gray-500" />
      <p class="mt-3 text-sm font-medium text-gray-200">No accounts available</p>
      <p class="mt-1 text-xs text-gray-500">
        Add Google accounts in the Accounts tab first, then explicitly opt them into Build here.
      </p>
    </div>

    <div v-else class="overflow-x-auto rounded-lg border border-line bg-panel">
      <table class="w-full border-collapse text-left text-xs">
        <thead>
          <tr class="border-b border-line text-gray-400">
            <th class="px-4 py-2.5 font-medium">Account</th>
            <th class="px-4 py-2.5 font-medium">Allow Build</th>
            <th class="px-4 py-2.5 font-medium">Build only</th>
            <th class="px-4 py-2.5 font-medium">Status</th>
            <th class="px-4 py-2.5 font-medium">Usage (hr / day / 5m)</th>
            <th class="px-4 py-2.5 font-medium">Active Applet</th>
            <th class="px-4 py-2.5 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="acc in state.accounts" :key="acc.account_id" class="align-middle">
            <td class="px-4 py-3">
              <div class="font-medium text-white">{{ acc.label }}</div>
              <div class="mt-0.5 font-mono text-[11px] text-gray-500">
                {{ acc.account_id }}
              </div>
              <p v-if="acc.quarantined && acc.quarantine_reason" class="mt-1 text-[11px] text-red-400">
                {{ acc.quarantine_reason }}
              </p>
            </td>

            <td class="px-4 py-3">
              <label class="inline-flex cursor-pointer items-center gap-2 text-gray-200">
                <input
                  type="checkbox"
                  :checked="acc.build_enabled"
                  :disabled="busyAccountId === acc.account_id"
                  :aria-label="`Allow Build for ${acc.label}`"
                  @change="toggleOptIn(acc, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ acc.build_enabled ? 'Allowed' : 'Off' }}</span>
              </label>
            </td>

            <td class="px-4 py-3">
              <label
                class="inline-flex items-center gap-2"
                :class="acc.build_enabled ? 'cursor-pointer text-gray-200' : 'text-gray-600'"
              >
                <input
                  type="checkbox"
                  :checked="acc.build_only"
                  :disabled="!acc.build_enabled || busyAccountId === acc.account_id"
                  :aria-label="`Reserve ${acc.label} for Build only`"
                  @change="toggleBuildOnly(acc, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ acc.build_only ? 'Isolated' : 'Shared' }}</span>
              </label>
            </td>

            <td class="px-4 py-3 whitespace-nowrap">
              <span class="inline-flex items-center gap-1.5 font-medium" :class="statusMeta(acc).cls">
                <UiIcon :name="statusMeta(acc).icon" :size="14" />
                {{ statusMeta(acc).label }}
              </span>
            </td>

            <td class="px-4 py-3 font-mono whitespace-nowrap text-gray-300 tabular-nums">
              {{ acc.requests_last_hour }}/{{ state.config.hourly_limit_per_account }} ·
              {{ acc.requests_today }}/{{ state.config.daily_limit_per_account }} ·
              {{ acc.steps_last_5m }}/{{ state.config.agent_max_steps_per_5m }}
            </td>

            <td class="px-4 py-3">
              <div class="text-gray-200">{{ acc.applet_title || 'Pending creation' }}</div>
              <div class="mt-0.5 text-[11px] text-gray-500 tabular-nums">
                {{ acc.trajectories_count }} / {{ state.config.applet_rotate_trajectories }} threads
              </div>
            </td>

            <td class="px-4 py-3 text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-2">
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs text-gray-200 transition hover:text-white disabled:opacity-50"
                  :disabled="busyAccountId === acc.account_id"
                  :aria-label="`Rotate applet for ${acc.label}`"
                  @click="rotateApplet(acc)"
                >
                  <UiIcon name="rotate" :size="12" />
                  Rotate applet
                </button>
                <button
                  v-if="acc.quarantined"
                  type="button"
                  class="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                  :disabled="busyAccountId === acc.account_id"
                  :aria-label="`Clear quarantine for ${acc.label}`"
                  @click="clearQuarantine(acc)"
                >
                  Clear quarantine
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
