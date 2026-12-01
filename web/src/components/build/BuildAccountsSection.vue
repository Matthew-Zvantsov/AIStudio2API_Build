<script setup lang="ts">
import { reactive } from 'vue'
import { api } from '@/api'
import { useI18n } from '@/i18n'
import type { BuildAccountState, BuildStateSnapshot } from '@/types'
import UiIcon from '@/components/UiIcon.vue'
import UiSwitch from '@/components/UiSwitch.vue'

const props = defineProps<{
  state: BuildStateSnapshot
}>()

const emit = defineEmits<{
  updated: [snapshot: BuildStateSnapshot]
  notice: [message: string, tone: 'success' | 'error']
}>()

const { errorText } = useI18n()
const busy = reactive<Record<string, boolean>>({})

async function runAction(id: string, task: () => Promise<BuildStateSnapshot>, okMessage: string) {
  busy[id] = true
  try {
    const next = await task()
    emit('updated', next)
    emit('notice', okMessage, 'success')
  } catch (error) {
    emit('notice', errorText(error), 'error')
  } finally {
    busy[id] = false
  }
}

function toggleBuildEnabled(account: BuildAccountState, enabled: boolean): void {
  void runAction(
    account.account_id,
    () =>
      api.updateBuildAccount(account.account_id, {
        build_enabled: enabled,
        build_only: enabled ? account.build_only : false,
      }),
    enabled
      ? `${account.label} opted into Build Safe Mode.`
      : `${account.label} removed from Build pool.`,
  )
}

function toggleBuildOnly(account: BuildAccountState, buildOnly: boolean): void {
  void runAction(
    account.account_id,
    () =>
      api.updateBuildAccount(account.account_id, {
        build_enabled: buildOnly ? true : account.build_enabled,
        build_only: buildOnly,
      }),
    buildOnly
      ? `${account.label} reserved exclusively for Build traffic.`
      : `${account.label} returned to shared pool.`,
  )
}

function rotateApplet(account: BuildAccountState): void {
  void runAction(
    account.account_id,
    () => api.rotateBuildApplet(account.account_id),
    `Rotated applet session for ${account.label}.`,
  )
}

function clearQuarantine(account: BuildAccountState): void {
  void runAction(
    account.account_id,
    () => api.clearBuildQuarantine(account.account_id),
    `Cleared quarantine for ${account.label}.`,
  )
}

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
</script>

<template>
  <div class="space-y-4">
    <div class="rounded-lg border border-line bg-panel px-5 py-4">
      <h2 class="text-sm font-semibold text-white">Account Pool & Applet Sessions</h2>
      <p class="mt-1 text-xs text-gray-400">
        Build Safe Mode never touches accounts automatically. Opt in individual accounts below, or
        mark an account as Build-only to keep it strictly separated from Playground requests.
      </p>
    </div>

    <div
      v-if="props.state.accounts.length === 0"
      class="rounded-lg border border-line bg-panel py-12 text-center text-sm text-gray-500"
    >
      No accounts available. Add and sign in to at least one Google account in the Accounts tab.
    </div>

    <div v-else class="space-y-3">
      <div
        v-for="account in props.state.accounts"
        :key="account.account_id"
        class="rounded-lg border bg-panel p-4 transition"
        :class="account.quarantined ? 'border-red-500/40' : 'border-line'"
      >
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="truncate text-sm font-semibold text-white">{{ account.label }}</span>
              <span
                class="rounded border px-1.5 py-0.5 font-mono text-[11px]"
                :class="
                  account.quarantined
                    ? 'border-red-500/40 bg-red-500/10 text-red-300'
                    : account.build_enabled
                      ? 'border-green-500/40 bg-green-500/10 text-green-300'
                      : 'border-line bg-raised text-gray-400'
                "
              >
                {{
                  account.quarantined
                    ? 'quarantined'
                    : account.build_enabled
                      ? account.build_only
                        ? 'build-only'
                        : 'opt-in'
                      : 'playground-only'
                }}
              </span>
              <span class="text-xs text-gray-500">Account state: {{ account.account_state }}</span>
            </div>

            <p
              v-if="account.quarantined && account.quarantine_reason"
              class="flex items-start gap-1.5 text-xs text-red-300"
            >
              <UiIcon name="warning" :size="13" class="mt-0.5 shrink-0" />
              <span>{{ account.quarantine_reason }}</span>
            </p>

            <div class="flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-gray-400 tabular-nums">
              <span>
                Hour:
                <strong class="text-gray-200">{{ account.requests_last_hour }}</strong>/{{
                  props.state.config.hourly_limit_per_account
                }}
              </span>
              <span>
                Today:
                <strong class="text-gray-200">{{ account.requests_today }}</strong>/{{
                  props.state.config.daily_limit_per_account
                }}
              </span>
              <span>
                Steps (5m):
                <strong class="text-gray-200">{{ account.steps_last_5m }}</strong>/{{
                  props.state.config.agent_max_steps_per_5m
                }}
              </span>
              <span>
                Trajectories:
                <strong class="text-gray-200">{{ account.trajectories_count }}</strong>/{{
                  props.state.config.applet_rotate_trajectories
                }}
              </span>
              <span v-if="account.last_build_request_at">
                Last used: {{ formatTime(account.last_build_request_at) }}
              </span>
            </div>

            <div v-if="account.applet_title || account.applet_id" class="text-xs text-gray-500">
              Applet:
              <span class="font-mono text-gray-300">{{
                account.applet_title || account.applet_id
              }}</span>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-4">
            <label
              :for="`build-opt-in-${account.account_id}`"
              class="flex items-center gap-2 text-xs text-gray-300"
            >
              <span>Allow Build</span>
              <UiSwitch
                :id="`build-opt-in-${account.account_id}`"
                :model-value="account.build_enabled"
                :disabled="busy[account.account_id] || !account.account_enabled"
                @update:model-value="toggleBuildEnabled(account, $event)"
              />
            </label>

            <label
              :for="`build-only-${account.account_id}`"
              class="flex items-center gap-2 text-xs text-gray-300"
            >
              <span>Build Only</span>
              <UiSwitch
                :id="`build-only-${account.account_id}`"
                :model-value="account.build_only"
                :disabled="busy[account.account_id] || !account.build_enabled"
                @update:model-value="toggleBuildOnly(account, $event)"
              />
            </label>

            <div class="flex items-center gap-2">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded border border-line-strong bg-raised px-2.5 py-1.5 text-xs text-gray-200 transition hover:text-white disabled:opacity-50"
                :disabled="busy[account.account_id] || !account.build_enabled"
                @click="rotateApplet(account)"
              >
                <UiIcon name="rotate" :size="12" />
                <span>Rotate Applet</span>
              </button>

              <button
                v-if="account.quarantined"
                type="button"
                class="inline-flex items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
                :disabled="busy[account.account_id]"
                @click="clearQuarantine(account)"
              >
                <UiIcon name="check" :size="12" />
                <span>Clear Quarantine</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
