<template>
  <div class="backup">
    <p class="warning" role="note">⚠️ {{ $t('backup.storageWarning') }}</p>

    <p v-if="!format" class="panel">{{ $t('backup.unsupported') }}</p>

    <template v-else>
      <!-- ==================== Export ==================== -->
      <section class="panel">
        <h2>⬇️ {{ $t('backup.exportTitle') }}</h2>
        <p class="hint">{{ $t('backup.exportHint') }}</p>
        <p>{{ lastExport ? $t('backup.lastExport', { date: formatDate(lastExport) }) : $t('backup.neverExported') }}</p>
        <button v-if="can('backup.export')" type="button" class="btn-primary" :disabled="busy" @click="exportNow">{{ $t('backup.exportButton') }}</button>
      </section>

      <!-- ==================== Restauration ==================== -->
      <section v-if="can('backup.restore')" class="panel">
        <h2>♻️ {{ $t('backup.restoreTitle') }}</h2>
        <p class="hint">{{ $t('backup.restoreHint') }}</p>
        <label class="file-picker">
          📄 {{ $t('backup.chooseFile') }}
          <input type="file" :accept="`${format.extension},.db,.bak`" @change="checkFile" />
        </label>
        <p v-if="checking" class="hint">{{ $t('backup.checking') }}</p>
        <p v-if="checkResult && !checkResult.ok" class="error" role="alert">{{ $t('backup.invalid', { reason: checkResult.error }) }}</p>
        <template v-if="checkResult?.ok">
          <h3>{{ $t('backup.check') }} — {{ candidateName }}</h3>
          <ul class="counts">
            <li v-for="(value, key) in checkResult.counts" :key="key"><span>{{ $t(`backup.counts.${key}`) }}</span><strong>{{ value }}</strong></li>
          </ul>
          <label class="confirm"><input v-model="confirmed" type="checkbox" /> {{ $t('backup.confirmRestore') }}</label>
          <button type="button" class="btn-danger" :disabled="busy || !confirmed" @click="restoreNow">{{ $t('backup.restoreButton') }}</button>
        </template>
      </section>

      <!-- ==================== Instantanés ==================== -->
      <section class="panel">
        <h2>🗂️ {{ $t('backup.snapshotsTitle') }}</h2>
        <p class="hint">{{ $t('backup.snapshotsHint') }}</p>
        <p v-if="!snapshots.length" class="hint">{{ $t('backup.noSnapshots') }}</p>
        <ul class="snapshots">
          <li v-for="name in snapshots" :key="name">
            <code>{{ name }}</code>
            <button v-if="can('backup.export')" type="button" class="btn-secondary small" @click="downloadSnapshot(name)">{{ $t('backup.download') }}</button>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { db } from '../services/database/index.js'
import { usePermissions } from '../composables/usePermissions.js'
import { useToast } from '../composables/useToast.js'
import { STORAGE_KEYS } from '../config/index.js'
import { formatDate } from '../utils/format.js'
import { downloadFile, fileStamp } from '../utils/download.js'

const { t } = useI18n()
const { can } = usePermissions()
const toast = useToast()

const format = db.backupFormat
const busy = ref(false)
const lastExport = ref(localStorage.getItem(STORAGE_KEYS.lastBackup))
const snapshots = ref([])
const checking = ref(false)
const checkResult = ref(null)
const candidate = ref(null)
const candidateName = ref('')
const confirmed = ref(false)

async function loadSnapshots() {
  try { snapshots.value = await db.listSnapshots() } catch { snapshots.value = [] }
}

async function exportNow() {
  busy.value = true
  try {
    const bytes = await db.exportBackup()
    downloadFile(bytes, `pharmaopt_${fileStamp()}${format.extension}`, format.mime)
    lastExport.value = new Date().toISOString()
    localStorage.setItem(STORAGE_KEYS.lastBackup, lastExport.value)
    toast.success(t('backup.exported'))
  } catch (e) {
    toast.error(e.message)
  } finally {
    busy.value = false
  }
}

async function checkFile(event) {
  const file = event.target.files?.[0]
  if (!file) return
  checking.value = true
  confirmed.value = false
  checkResult.value = null
  try {
    candidate.value = new Uint8Array(await file.arrayBuffer())
    candidateName.value = file.name
    checkResult.value = await db.validateBackup(candidate.value)
  } catch (e) {
    checkResult.value = { ok: false, error: e.message }
  } finally {
    checking.value = false
    event.target.value = ''
  }
}

async function restoreNow() {
  busy.value = true
  try {
    const result = await db.restoreBackup(candidate.value)
    toast.success(t('backup.restored', { name: result.safetyCopy }), 6000)
    // Toutes les données en mémoire (stores) sont désormais périmées : rechargement complet.
    setTimeout(() => window.location.reload(), 1500)
  } catch (e) {
    toast.error(e.message)
  } finally {
    busy.value = false
  }
}

async function downloadSnapshot(name) {
  try {
    const bytes = await db.readSnapshot(name)
    downloadFile(bytes, name.replace(/\.bak$/, format.extension), format.mime)
  } catch (e) {
    toast.error(e.message)
  }
}

onMounted(loadSnapshots)
</script>

<style scoped>
.backup { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; max-width: 900px; }
.panel { background: var(--surface, #fff); border: 1px solid var(--line); border-radius: var(--radius, 14px); padding: 18px 20px; box-shadow: var(--shadow); }
.panel h2 { margin: 0 0 6px; font-size: 1.1rem; }
.panel h3 { margin: 14px 0 6px; font-size: 1rem; }
.hint { margin: 0 0 10px; color: var(--muted); font-size: .88rem; }
.warning { margin: 0; padding: 12px 14px; border-radius: 10px; background: var(--warning-soft); border: 1px solid var(--warning-line); color: var(--warning-ink); }
.file-picker { display: inline-flex; flex-wrap: wrap; gap: 8px; align-items: center; max-width: 100%; padding: 10px 14px; border: 1px dashed var(--line); border-radius: 10px; cursor: pointer; }
.file-picker input { max-width: 100%; min-width: 0; }
.counts { list-style: none; padding: 0; margin: 0 0 12px; display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; }
.counts li { display: flex; justify-content: space-between; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; }
.confirm { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
.confirm input { width: auto; }
.snapshots { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }
.snapshots li { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; }
.snapshots code { font-size: .82rem; overflow-wrap: anywhere; }
.small { padding: 6px 10px; font-size: .85rem; }
</style>
