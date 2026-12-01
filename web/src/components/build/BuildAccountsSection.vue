<script setup lang="ts">
import { computed, ref } from 'vue'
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

const pendingIds = ref<Record<string, boolean>>({})

const accounts = computed<BuildAccountState[]>(() =>
  Array.isArray(props.state.accounts) ? props.state.accounts : [],
)

function isBusy(accountId: string): boolean {
  return pendingIds.value[accountId] === true
}

function setBusy(accountId: string, busy: boolean): void {
  pendingIds.value = { ...pendingIds.value, [accountId]: busy }
}

function statusMeta(account: BuildAccountState): { label: string; className: string } {
  if (account.quarantined) {
    return { label: 'Quarantined', className: 'text-red-300' }
  }
  if (!account.account_enabled || account.account_state === 'disabled') {
    return { label: 'Account disabled', className: 'text-gray-500' }
  }
  if (!account.build_enabled) {
    return { label: 'Excluded', className: 'text-gray-500' }
  }
  if (account.account_state !== 'ready') {
    return { label: account.account_state, className: 'text-amber-300' }
  }
  return { label: 'Ready for Build', className: 'text-green-400' }
}

async function toggleOptIn(account: BuildAccountState, checked: boolean): Promise<void> {
  setBusy(account.account_id, true)
  try {
    const next = await api.updateBuildAccount(account.account_id, {
      build_enabled: checked,
      build_only: checked ? account.build_only : false,
    })
    emit('updated', next)
    emit(
      'notice',
      checked
        ? `Enabled Build Safe Mode opt-in for ${account.label}.`
        : `Excluded ${account.label} from Build Safe Mode.`,
      'success',
    )
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    setBusy(account.account_id, false)
  }
}

async function toggleBuildOnly(account: BuildAccountState, checked: boolean): Promise<void> {
  if (!account.build_enabled) return
  setBusy(account.account_id, true)
  try {
    const next = await api.updateBuildAccount(account.account_id, {
      build_enabled: account.build_enabled,
      build_only: checked,
    })
    emit('updated', next)
    emit(
      'notice',
      checked
        ? `${account.label} is now reserved for Build-only traffic.`
        : `${account.label} can serve both Playground and Build traffic.`,
      'success',
    )
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    setBusy(account.account_id, false)
  }
}

async function rotateApplet(account: BuildAccountState): Promise<void> {
  setBusy(account.account_id, true)
  try {
    const next = await api.rotateBuildApplet(account.account_id)
    emit('updated', next)
    emit('notice', `Rotated Build applet for ${account.label}.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    setBusy(account.account_id, false)
  }
}

async function clearQuarantine(account: BuildAccountState): Promise<void> {
  setBusy(account.account_id, true)
  try {
    const next = await api.clearBuildQuarantine(account.account_id)
    emit('updated', next)
    emit('notice', `Cleared Build quarantine for ${account.label}.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    setBusy(account.account_id, false)
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-sm font-semibold text-white">Opt-in Build accounts &amp; applets</h2>
        <p class="mt-0.5 text-xs text-gray-400">
          Every account defaults to excluded. Opt in only disposable or dedicated accounts, and mark
          them Build-only to prevent Playground traffic overlap.
        </p>
      </div>
      <div class="font-mono text-xs text-gray-400 tabular-nums">
        {{ state.summary.ready_accounts }}/{{ state.summary.opt_in_accounts }} ready ·
        {{ state.summary.daily_capacity }} daily req capacity
      </div>
    </div>

    <div
      v-if="accounts.length === 0"
      class="rounded-lg border border-line bg-panel px-6 py-12 text-center"
    >
      <UiIcon name="accounts" :size="20" class="mx-auto text-gray-500" />
      <p class="mt-2 text-sm font-medium text-gray-200">No Google accounts registered</p>
      <p class="mt-1 text-xs text-gray-500">
        Add accounts in the main Accounts tab first, then return here to opt them in for Build Safe
        Mode.
      </p>
    </div>

    <div v-else class="overflow-hidden rounded-lg border border-line bg-panel">
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-line text-gray-500">
              <th class="px-4 py-2.5 font-medium">Account</th>
              <th class="px-4 py-2.5 font-medium">Allow Build</th>
              <th class="px-4 py-2.5 font-medium">Build only</th>
              <th class="px-4 py-2.5 font-medium">Status</th>
              <th class="px-4 py-2.5 text-right font-medium">Usage (hr / day / 5m)</th>
              <th class="px-4 py-2.5 font-medium">Active Applet</th>
              <th class="px-4 py-2.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line/60">
            <tr v-for="account in accounts" :key="account.account_id" class="hover:bg-raised/40">
              <td class="px-4 py-3">
                <div class="font-medium text-white">{{ account.label }}</div>
                <div class="font-mono text-[11px] text-gray-500">{{ account.account_id }}</div>
                <p v-if="account.quarantined && account.quarantine_reason" class="mt-1 text-[11px] text-red-300">
                  {{ account.quarantine_reason }}
                </p>
              </td>
              <td class="px-4 py-3">
                <label class="inline-flex cursor-pointer items-center gap-2 text-gray-300">
                  <input
                    type="checkbox"
                    :checked="account.build_enabled"
                    :disabled="isBusy(account.account_id)"
                    :aria-label="`Allow Build for ${account.label}`"
                    @change="toggleOptIn(account, ($event.target as HTMLInputElement).checked)"
                  />
                  <span>{{ account.build_enabled ? 'Opted in' : 'Excluded' }}</span>
                </label>
              </td>
              <td class="px-4 py-3">
                <label
                  class="inline-flex items-center gap-2"
                  :class="account.build_enabled ? 'cursor-pointer text-gray-300' : 'text-gray-600'"
                >
                  <input
                    type="checkbox"
                    :checked="account.build_only"
                    :disabled="!account.build_enabled || isBusy(account.account_id)"
                    :aria-label="`Reserve ${account.label} as Build only`"
                    @change="toggleBuildOnly(account, ($event.target as HTMLInputElement).checked)"
                  />
                  <span>{{ account.build_only ? 'Isolated' : 'Shared' }}</span>
                </label>
              </td>
              <td class="px-4 py-3 font-medium" :class="statusMeta(account).className">
                {{ statusMeta(account).label }}
              </td>
              <td class="px-4 py-3 text-right font-mono text-gray-300 tabular-nums">
                {{ account.requests_last_hour }} / {{ account.requests_today }} /
                {{ account.steps_last_5m }}
              </td>
              <td class="px-4 py-3">
                <div class="text-gray-200">{{ account.applet_title || 'Unassigned' }}</div>
                <div class="font-mono text-[11px] text-gray-500 tabular-nums">
                  {{ account.trajectories_count }} trajectories
                </div>
              </td>
              <td class="px-4 py-3 text-right">
                <div class="inline-flex items-center justify-end gap-2">
                  <button
                    v-if="account.quarantined"
                    type="button"
                    class="inline-flex items-center gap-1 rounded border border-amber-600/60 bg-raised px-2.5 py-1 text-xs font-medium text-amber-300 transition hover:text-white disabled:opacity-50"
                    :disabled="isBusy(account.account_id)"
                    @click="clearQuarantine(account)"
                  >
                    <UiIcon name="check" :size="12" />
                    <span>Clear quarantine</span>
                  </button>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 rounded border border-line-strong bg-raised px-2.5 py-1 text-xs font-medium text-gray-200 transition hover:text-white disabled:opacity-50"
                    :disabled="isBusy(account.account_id)"
                    @click="rotateApplet(account)"
                  >
                    <UiIcon
                      :name="isBusy(account.account_id) ? 'spinner' : 'rotate'"
                      :size="12"
                      :class="isBusy(account.account_id) ? 'animate-spin' : ''"
                    />
                    <span>Rotate applet</span>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
