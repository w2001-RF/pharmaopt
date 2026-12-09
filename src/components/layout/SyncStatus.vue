<template>
  <div v-if="enabled && state" class="sync-status" :class="`is-${state.status}`">
    <button
      class="sync-pill"
      type="button"
      data-testid="sync-status"
      :aria-expanded="open"
      :aria-label="`${$t('sync.label')} : ${statusLabel}`"
      :title="statusLabel"
      @click="toggle"
    >
      <AppIcon :name="icon" :size="18" :class="{ spin: state.status === 'syncing' }" />
      <span class="label">{{ statusLabel }}</span>
      <span v-if="waiting" class="count">{{ waiting }}</span>
    </button>

    <div v-if="open" class="sync-panel" role="dialog" :aria-label="$t('sync.label')" @keydown.esc="open = false">
      <p class="headline"><strong>{{ statusLabel }}</strong></p>
      <p class="detail">{{ $t(`sync.detail.${state.status}`) }}</p>
      <p v-if="state.lastError" class="error">{{ state.lastError }}</p>
      <p v-if="progressLabel" class="muted">{{ progressLabel }}</p>

      <ul class="facts">
        <li>{{ state.lastSyncAt ? $t('sync.lastSync', { time: formatTime(state.lastSyncAt) }) : $t('sync.never') }}</li>
        <li :class="{ warn: state.pending }">{{ $t('sync.pending', { count: state.pending }) }}</li>
        <li v-if="state.blocked" class="bad">{{ $t('sync.blocked', { count: state.blocked }) }}</li>
        <li v-if="state.conflicts" class="warn">{{ $t('sync.conflicts', { count: state.conflicts }) }}</li>
      </ul>

      <div class="actions">
        <button class="btn btn-primary" type="button" data-testid="sync-now" :disabled="state.status === 'syncing'" @click="syncNow">
          <AppIcon name="refresh" :size="16" /> {{ $t('sync.syncNow') }}
        </button>
        <button v-if="state.blocked" class="btn" type="button" @click="retry">{{ $t('sync.retry') }}</button>
      </div>

      <section v-if="blocked.length" class="block">
        <h3>{{ $t('sync.blockedTitle') }}</h3>
        <ul class="items">
          <li v-for="op in blocked" :key="op.op_id">
            <strong>{{ tableLabel(op.table_name) }}</strong> · {{ $t(`sync.kinds.${op.kind}`) }}
            <small>{{ op.last_error }}</small>
          </li>
        </ul>
      </section>

      <section v-if="conflicts.length" class="block">
        <h3>{{ $t('sync.conflictsTitle') }}</h3>
        <ul class="items">
          <li v-for="c in conflicts" :key="c.id">
            <strong>{{ tableLabel(c.table_name) }}</strong> · {{ c.field }}
            <small>{{ $t(`sync.resolution.${c.resolution}`) }}</small>
            <small><bdi>{{ $t('sync.deviceValue') }} : {{ show(c.device_value) }}</bdi> — <bdi>{{ $t('sync.serverValue') }} : {{ show(c.server_value) }}</bdi></small>
          </li>
        </ul>
        <button class="btn btn-sm" type="button" @click="reviewed">{{ $t('sync.markReviewed') }}</button>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import AppIcon from '../common/AppIcon.vue'
import { useSync } from '../../composables/useSync.js'
import { APP_CONFIG } from '../../config/index.js'

const { t, te, locale } = useI18n()
const { enabled, state, syncNow, retryBlocked, blockedOps, listConflicts, markConflictsReviewed } = useSync()
const open = ref(false)
const blocked = ref([])
const conflicts = ref([])

const statusLabel = computed(() => t(`sync.status.${state.value?.status || 'idle'}`))
const waiting = computed(() => (state.value?.pending || 0) + (state.value?.blocked || 0))
const icon = computed(() => ({
  idle: 'cloud', syncing: 'refresh', offline: 'offline', signed_out: 'cloudAlert', error: 'cloudAlert'
})[state.value?.status] || 'cloud')
const progressLabel = computed(() => {
  const p = state.value?.progress
  if (!p) return ''
  return p.phase === 'push'
    ? t('sync.progressPush', { count: p.count })
    : t('sync.progressPull', { table: tableLabel(p.table), count: p.count })
})

const tableLabel = name => (te(`sync.tables.${name}`) ? t(`sync.tables.${name}`) : name)
const show = value => {
  if (value == null || value === 'null') return '—'
  try { const parsed = JSON.parse(value); return parsed == null ? '—' : String(parsed) } catch { return String(value) }
}
const formatTime = iso => new Date(iso).toLocaleString(locale.value === 'ar' ? 'ar-MA-u-nu-latn' : APP_CONFIG.numberLocale, {
  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
})

async function loadDetails() {
  ;[blocked.value, conflicts.value] = await Promise.all([blockedOps(), listConflicts()])
}
function toggle() {
  open.value = !open.value
  if (open.value) loadDetails()
}
async function retry() {
  await retryBlocked()
  await loadDetails()
}
async function reviewed() {
  await markConflictsReviewed()
  await loadDetails()
}
watch(() => [state.value?.blocked, state.value?.conflicts], () => { if (open.value) loadDetails() })

function onDocumentClick(event) {
  if (open.value && !event.target.closest?.('.sync-status')) open.value = false
}
onMounted(() => document.addEventListener('click', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick))
</script>

<style scoped>
.sync-status { position: relative; }
.sync-pill {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 10px;
  border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink);
  font-size: .82rem; cursor: pointer; white-space: nowrap;
}
.sync-pill:hover { background: var(--surface-2); }
.is-idle .sync-pill { color: var(--success-ink); }
.is-offline .sync-pill { color: var(--warning-ink); border-color: currentColor; }
.is-error .sync-pill, .is-signed_out .sync-pill { color: var(--danger-ink); border-color: currentColor; }
.label { color: var(--ink); }
.count {
  min-width: 20px; height: 20px; padding: 0 6px; border-radius: 999px; display: inline-grid; place-items: center;
  background: var(--warning-soft); color: var(--warning-ink); font-size: .72rem; font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }

.sync-panel {
  position: absolute; inset-inline-end: 0; top: calc(100% + 8px); z-index: 30;
  width: min(360px, calc(100vw - 24px)); max-height: min(70vh, 560px); overflow: auto;
  padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px;
  background: var(--surface); box-shadow: var(--shadow-lg); color: var(--ink);
}
.headline { margin: 0 0 4px; }
.detail, .muted { margin: 0 0 8px; color: var(--muted); font-size: .84rem; line-height: 1.4; }
.error { margin: 0 0 8px; color: var(--danger-ink); font-size: .82rem; }
.facts { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 4px; font-size: .84rem; }
.facts .warn { color: var(--warning-ink); }
.facts .bad { color: var(--danger-ink); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.block { margin-top: 14px; border-top: 1px solid var(--line); padding-top: 10px; }
.block h3 { margin: 0 0 6px; font-size: .86rem; }
.items { list-style: none; margin: 0 0 8px; padding: 0; display: grid; gap: 8px; font-size: .82rem; }
.items small { display: block; color: var(--muted); overflow-wrap: anywhere; }

@media (max-width: 768px) {
  .label { display: none; }
  .sync-pill { padding: 0 8px; }
  /* Téléphone : panneau pleine largeur sous la barre (évite qu'il sorte de l'écran, y compris en arabe). */
  .sync-panel { position: fixed; top: calc(var(--topbar-h) + 6px); inset-inline: 12px; width: auto; }
}
</style>
