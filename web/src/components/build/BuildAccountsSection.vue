<script setup lang="ts">
import { ref } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildAccountState, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'

defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()
const busyId = ref('')

async function updateAccount(
  acc: BuildAccountState,
  patch: { build_enabled: boolean; build_only: boolean },
): Promise<void> {
  busyId.value = acc.account_id
  try {
    const next = await api.updateBuildAccount(acc.account_id, patch)
    emit('updated', next)
    emit('notice', `Updated Build isolation for ${acc.label}.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyId.value = ''
  }
}

async function rotateApplet(acc: BuildAccountState): Promise<void> {
  busyId.value = acc.account_id
  try {
    const next = await api.rotateBuildApplet(acc.account_id)
    emit('updated', next)
    emit('notice', `Rotated Build applet for ${acc.label}.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyId.value = ''
  }
}

async function clearQuarantine(acc: BuildAccountState): Promise<void> {
  busyId.value = acc.account_id
  try {
    const next = await api.clearBuildQuarantine(acc.account_id)
    emit('updated', next)
    emit('notice', `Cleared Build quarantine for ${acc.label}.`, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busyId.value = ''
  }
}
</script>

<template>
  <section class="rounded-lg border border-line bg-panel">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
      <div>
        <h2 class="text-xs font-semibold uppercase tracking-wide text-gray-300">
          Account Isolation &amp; Drive Applets
        </h2>
        <p class="mt-0.5 text-[11px] text-gray-400">
          Only manually opted-in accounts serve Build traffic. Enable Build-only to keep secondary accounts out of Playground.
        </p>
      </div>
    </div>

    <div v-if="state.accounts.length === 0" class="px-4 py-10 text-center text-xs text-gray-400">
      No accounts configured yet. Add an account in the Accounts tab first.
    </div>

    <div v-else class="overflow-x-auto">
      <table class="w-full text-left text-xs">
        <thead class="border-b border-line text-[11px] uppercase text-gray-500">
          <tr>
            <th class="px-4 py-2.5 font-medium">Account</th>
            <th class="px-4 py-2.5 font-medium">Allow Build</th>
            <th class="px-4 py-2.5 font-medium">Build Only</th>
            <th class="px-4 py-2.5 font-medium">Usage (hr / day / 5m)</th>
            <th class="px-4 py-2.5 font-medium">Active Applet</th>
            <th class="px-4 py-2.5 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="acc in state.accounts" :key="acc.account_id" class="align-middle">
            <td class="px-4 py-3">
              <div class="font-medium text-white">{{ acc.label }}</div>
              <div class="mt-0.5 flex items-center gap-2 text-[11px]">
                <span :class="acc.account_enabled ? 'text-gray-400' : 'text-gray-500'">
                  {{ acc.account_state }}
                </span>
                <span v-if="acc.quarantined" class="text-red-400">
                  · Quarantined{{ acc.quarantine_reason ? `: ${acc.quarantine_reason}` : '' }}
                </span>
              </div>
            </td>

            <td class="px-4 py-3">
              <label class="inline-flex cursor-pointer items-center gap-2 text-gray-200">
                <input
                  type="checkbox"
                  class="h-3.5 w-3.5 rounded border-line-strong bg-raised accent-blue-600"
                  :checked="acc.build_enabled"
                  :disabled="busyId === acc.account_id"
                  @change="
                    updateAccount(acc, {
                      build_enabled: !acc.build_enabled,
                      build_only: !acc.build_enabled ? acc.build_only : false,
                    })
                  "
                />
                <span class="text-xs">{{ acc.build_enabled ? 'Allowed' : 'Off' }}</span>
              </label>
            </td>

            <td class="px-4 py-3">
              <label
                class="inline-flex items-center gap-2"
                :class="acc.build_enabled ? 'cursor-pointer text-gray-200' : 'cursor-not-allowed text-gray-500'"
              >
                <input
                  type="checkbox"
                  class="h-3.5 w-3.5 rounded border-line-strong bg-raised accent-blue-600"
                  :checked="acc.build_only"
                  :disabled="!acc.build_enabled || busyId === acc.account_id"
                  @change="
                    updateAccount(acc, {
                      build_enabled: acc.build_enabled,
                      build_only: !acc.build_only,
                    })
                  "
                />
                <span class="text-xs">{{ acc.build_only ? 'Isolated' : 'Shared' }}</span>
              </label>
            </td>

            <td class="px-4 py-3 font-mono text-[11px] text-gray-300 tabular-nums">
              {{ acc.requests_last_hour }}/{{ state.config.hourly_limit_per_account }} ·
              {{ acc.requests_today }}/{{ state.config.daily_limit_per_account }} ·
              {{ acc.steps_last_5m }}/{{ state.config.agent_max_steps_per_5m }}
            </td>

            <td class="px-4 py-3">
              <div v-if="acc.applet_title" class="text-xs text-gray-200">
                {{ acc.applet_title }}
              </div>
              <div v-else class="text-xs text-gray-500">Not created</div>
              <div v-if="acc.applet_id" class="mt-0.5 font-mono text-[11px] text-gray-500">
                {{ acc.trajectories_count }} trajectories
              </div>
            </td>

            <td class="px-4 py-3 text-right">
              <div class="inline-flex items-center gap-1.5">
                <button
                  v-if="acc.quarantined"
                  type="button"
                  class="inline-flex items-center gap-1 rounded border border-red-500/40 bg-raised px-2.5 py-1 text-[11px] text-red-300 transition hover:border-red-400 hover:text-white disabled:opacity-50"
                  :disabled="busyId === acc.account_id"
                  @click="clearQuarantine(acc)"
                >
                  <UiIcon name="check" :size="12" />
                  <span>Clear quarantine</span>
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded border border-line-strong bg-raised px-2.5 py-1 text-[11px] text-gray-200 transition hover:text-white disabled:opacity-50"
                  :disabled="!acc.build_enabled || busyId === acc.account_id"
                  @click="rotateApplet(acc)"
                >
                  <UiIcon name="rotate" :size="12" />
                  <span>Rotate applet</span>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
