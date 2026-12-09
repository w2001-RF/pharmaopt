<template>
  <div class="delivery-view">
    <div class="page-head">
      <div>
        <h2>{{ $t('pages.deliveryNotes') }}</h2>
        <p>{{ $t('deliveryImport.intro') }}</p>
      </div>
    </div>

    <p v-if="!available" class="card notice">{{ $t('catalogReview.unavailable') }}</p>
    <template v-else>
      <!-- ============ 1. Photos ============ -->
      <section class="card block">
        <h3>{{ $t('deliveryImport.newTitle') }}</h3>
        <p class="hint">{{ $t('deliveryImport.photosHint') }}</p>
        <label class="btn-secondary file-picker">
          📷 {{ $t('deliveryImport.photos') }}
          <input type="file" accept="image/*" capture="environment" multiple @change="addPhotos" />
        </label>
        <div v-if="photos.length" class="thumbs">
          <figure v-for="(photo, index) in photos" :key="photo.url">
            <img :src="photo.url" :style="{ transform: `rotate(${photo.rotation}deg)` }" alt="" />
            <figcaption>
              <button type="button" class="btn-secondary small" @click="photo.rotation = (photo.rotation + 90) % 360">↻ {{ $t('deliveryImport.rotate') }}</button>
              <button type="button" class="btn-secondary small" @click="removePhoto(index)">✕ {{ $t('deliveryImport.remove') }}</button>
            </figcaption>
          </figure>
        </div>
        <div v-if="photos.length" class="row">
          <button type="button" class="btn-primary" :disabled="reading" @click="readPhotos">{{ $t('deliveryImport.read') }}</button>
          <span v-if="reading" class="hint" role="status">{{ $t('deliveryImport.reading', { percent: Math.round(progress * 100) }) }}</span>
          <span v-else class="hint">{{ $t('deliveryImport.firstRun') }}</span>
        </div>
        <details class="paste">
          <summary>{{ $t('deliveryImport.pasteText') }}</summary>
          <textarea v-model="rawText" rows="8" dir="ltr" spellcheck="false"></textarea>
          <button type="button" class="btn-secondary" :disabled="!rawText.trim()" @click="analyse(rawText)">{{ $t('deliveryImport.parseText') }}</button>
        </details>
      </section>

      <!-- ============ 2. Contrôle ============ -->
      <section v-if="draft" class="card block">
        <h3>{{ $t('deliveryImport.checkTitle') }}</h3>
        <div class="head-fields">
          <label class="field-pro">{{ $t('deliveryImport.supplier') }} *<input v-model.trim="draft.supplier" maxlength="120" required /></label>
          <label class="field-pro">{{ $t('deliveryImport.ref') }} *<input v-model.trim="draft.ref" maxlength="40" dir="ltr" required /></label>
          <label class="field-pro">{{ $t('deliveryImport.date') }}<input v-model="draft.date" type="date" /><small v-if="!draft.date">{{ $t('deliveryImport.dateUnread') }}</small></label>
        </div>

        <p v-if="!draft.lines.length" class="error">{{ $t('deliveryImport.noLines') }}</p>
        <div class="table-wrap">
          <table class="table-pro edit">
            <thead>
              <tr>
                <th class="num">{{ $t('deliveryImport.qty') }}</th>
                <th>{{ $t('deliveryImport.label') }}</th>
                <th class="num">{{ $t('deliveryImport.ppv') }}</th>
                <th class="num">{{ $t('deliveryImport.pph') }}</th>
                <th class="num">{{ $t('deliveryImport.amount') }}</th>
                <th>F.T</th>
                <th>{{ $t('deliveryImport.code') }}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(line, index) in draft.lines" :key="line.key" :class="{ bad: badLines.has(index) }">
                <td><input v-model.number="line.qty" type="number" min="1" step="1" class="qty" :aria-label="$t('deliveryImport.qty')" /></td>
                <td><input v-model="line.label" class="label" maxlength="200" dir="ltr" :aria-label="$t('deliveryImport.label')" /></td>
                <td><input :value="toDh(line.ppv_cents)" type="number" min="0" step="0.01" class="money" :aria-label="$t('deliveryImport.ppv')" @change="line.ppv_cents = fromDh($event.target.value)" /></td>
                <td><input :value="toDh(line.pph_cents)" type="number" min="0" step="0.01" class="money" :aria-label="$t('deliveryImport.pph')" @change="line.pph_cents = fromDh($event.target.value)" /></td>
                <td><input :value="toDh(line.amount_cents)" type="number" min="0" step="0.01" class="money" :aria-label="$t('deliveryImport.amount')" @change="line.amount_cents = fromDh($event.target.value)" /></td>
                <td><input v-model.trim="line.ft" class="ft" maxlength="3" dir="ltr" aria-label="F.T" /></td>
                <td><input v-model.trim="line.supplier_code" class="code" maxlength="14" dir="ltr" :aria-label="$t('deliveryImport.code')" /></td>
                <td><button type="button" class="icon" :aria-label="$t('deliveryImport.remove')" @click="draft.lines.splice(index, 1)">✕</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <button type="button" class="btn-secondary small" @click="addLine">+ {{ $t('deliveryImport.addLine') }}</button>

        <div class="checks">
          <h4>{{ $t('deliveryImport.totals') }}</h4>
          <ul>
            <li v-for="total in checks.totals" :key="total.ft">
              <span class="pill" :class="total.ok ? 'ok' : 'bad'">{{ $t('deliveryImport.family', { ft: total.ft }) }}</span>
              {{ $t('deliveryImport.printed', { value: formatCents(total.printed) }) }} ·
              {{ $t('deliveryImport.computed', { value: formatCents(total.computed) }) }}
            </li>
            <li v-for="ft in checks.missingGroups" :key="`m${ft}`"><span class="pill warn">{{ $t('deliveryImport.missingTotal', { ft }) }}</span></li>
            <li v-if="checks.lineErrors.length"><span class="pill bad">{{ $t('deliveryImport.lineError') }} × {{ checks.lineErrors.length }}</span></li>
          </ul>
          <template v-if="draft.unread.length">
            <h4>{{ $t('deliveryImport.unread') }}</h4>
            <ul class="unread"><li v-for="row in draft.unread" :key="row" dir="ltr">{{ row }}</li></ul>
          </template>
          <p :class="checks.ok ? 'good' : 'error'">{{ checks.ok ? $t('deliveryImport.allGood') : $t('deliveryImport.checksFailed') }}</p>
        </div>

        <div class="form-actions">
          <button type="button" class="btn-primary" :disabled="submitting || !canSubmit" @click="submit">{{ $t('deliveryImport.submit') }}</button>
        </div>
      </section>

      <!-- ============ 3. Bons en attente ============ -->
      <section class="card block">
        <div class="section-head">
          <h3>{{ $t('deliveryImport.pendingTitle') }}</h3>
          <button type="button" class="btn-secondary small" :disabled="loadingImports" @click="loadImports">↻ {{ $t('actions.refresh') }}</button>
        </div>
        <p v-if="importsError" class="error">{{ importsError }}</p>
        <p v-else-if="!imports.length" class="hint">{{ $t('deliveryImport.noPending') }}</p>
        <table v-else class="table-pro">
          <tbody>
            <tr v-for="imp in imports" :key="imp.id">
              <td><strong>{{ imp.supplier_name }}</strong> · <span dir="ltr">{{ imp.delivery_note_ref }}</span></td>
              <td>{{ imp.delivery_date ? formatDay(imp.delivery_date) : '—' }}</td>
              <td>{{ $t('deliveryImport.linesCount', { n: imp.lines.length }) }}</td>
              <td>
                <span class="pill ok">{{ countStatus(imp, 'matched') }} {{ $t('deliveryImport.status.matched') }}</span>
                <span v-if="countStatus(imp, 'to_confirm')" class="pill warn">{{ countStatus(imp, 'to_confirm') }} {{ $t('deliveryImport.status.to_confirm') }}</span>
                <span v-if="countStatus(imp, 'unmatched')" class="pill bad">{{ countStatus(imp, 'unmatched') }} {{ $t('deliveryImport.status.unmatched') }}</span>
              </td>
              <td class="num"><button type="button" class="btn-primary small" @click="openImport(imp)">{{ $t('deliveryImport.open') }}</button></td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>

    <!-- ============ Validation d'un bon ============ -->
    <Modal v-if="review" :title="$t('deliveryImport.reviewTitle', { ref: review.delivery_note_ref, supplier: review.supplier_name })" width="1100px" @close="review = null">
      <p class="hint">{{ $t('deliveryImport.reviewHint') }}</p>
      <div class="table-wrap">
        <table class="table-pro review">
          <thead>
            <tr>
              <th class="num">{{ $t('deliveryImport.qty') }}</th>
              <th>{{ $t('deliveryImport.label') }}</th>
              <th class="num">{{ $t('deliveryImport.ppv') }}</th>
              <th>{{ $t('deliveryImport.chooseProduct') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(line, index) in review.lines" :key="index" :class="{ skipped: line.skip, missing: !lineReady(line) }">
              <td class="num">{{ line.qty }}</td>
              <td dir="ltr">
                {{ line.label }}
                <small class="meta">{{ line.supplier_code }}</small>
              </td>
              <td class="num">{{ line.ppv_cents ? formatCents(line.ppv_cents) : '—' }}</td>
              <td class="choose">
                <span class="pill" :class="{ matched: 'ok', to_confirm: 'warn', unmatched: 'bad' }[line.match_status] || 'muted'">{{ $t(`deliveryImport.status.${line.match_status || 'unmatched'}`) }}</span>
                <select v-model="line.product_id" :disabled="line.skip || line.create" :aria-label="$t('deliveryImport.chooseProduct')">
                  <option :value="null">—</option>
                  <option v-for="c in optionsFor(line)" :key="c.product_id" :value="c.product_id">
                    {{ c.name }}{{ c.ppv_cents ? ` — ${formatCents(c.ppv_cents)}` : '' }}
                  </option>
                </select>
                <div class="search">
                  <input
                    v-model="line.search" :placeholder="$t('deliveryImport.searchProduct')" :aria-label="$t('deliveryImport.searchProduct')"
                    :disabled="line.skip || line.create" @keydown.enter.prevent="searchFor(line)"
                  />
                  <button type="button" class="btn-secondary small" :disabled="!line.search || line.skip || line.create" @click="searchFor(line)">🔍</button>
                </div>
                <label class="check"><input v-model="line.create" type="checkbox" :disabled="line.skip" /> {{ $t('deliveryImport.createProduct') }}</label>
                <label class="check"><input v-model="line.skip" type="checkbox" /> {{ $t('deliveryImport.skip') }}</label>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="notReady" class="error">{{ $t('deliveryImport.notReady', { n: notReady }) }}</p>
      <p v-if="!canDecide" class="hint">{{ $t('deliveryImport.managerOnly') }}</p>
      <label class="field-pro note">{{ $t('catalogReview.note') }}<input v-model="reviewNote" maxlength="200" /></label>
      <div class="form-actions">
        <button type="button" class="btn-danger" :disabled="deciding || !canDecide" @click="decideImport('reject')">{{ $t('deliveryImport.rejectImport') }}</button>
        <button type="button" class="btn-primary" :disabled="deciding || !canDecide || notReady > 0" @click="decideImport('apply')">{{ $t('deliveryImport.apply') }}</button>
      </div>
    </Modal>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import Modal from '../components/common/Modal.vue'
import { useAuthStore } from '../stores/auth.js'
import { useTenantStore } from '../stores/tenant.js'
import { useToast } from '../composables/useToast.js'
import { db } from '../services/database/index.js'
import { formatCents } from '../utils/money.js'
import { formatDay } from '../utils/format.js'
import { checkDeliveryNote } from '../../supabase/functions/_shared/deliveryNote.js'
import {
  catalogValidationAvailable, lineReady, linesForReview, listDeliveryImports, productPriceCents,
  reviewDeliveryImport, submitDeliveryNote
} from '../services/catalog/catalogValidation.js'
import { parseNote, readDeliveryNotePhotos } from '../services/catalog/deliveryNoteOcr.js'

const { t } = useI18n()
const auth = useAuthStore()
const tenant = useTenantStore()
const toast = useToast()
const available = catalogValidationAvailable()

const photos = ref([])
const reading = ref(false)
const progress = ref(0)
const rawText = ref('')
const draft = ref(null)
const submitting = ref(false)

const imports = ref([])
const importsError = ref('')
const loadingImports = ref(false)
const review = ref(null)
const reviewNote = ref('')
const deciding = ref(false)

let lineKey = 0
const canDecide = computed(() => auth.isSuperAdmin || auth.isManager || tenant.isOwnerOrManager)

// ---------- Photos ----------
function addPhotos(event) {
  for (const file of event.target.files || []) photos.value.push({ file, url: URL.createObjectURL(file), rotation: 0 })
  event.target.value = ''
}
function removePhoto(index) {
  URL.revokeObjectURL(photos.value[index].url)
  photos.value.splice(index, 1)
}
async function readPhotos() {
  reading.value = true
  progress.value = 0
  try {
    const text = await readDeliveryNotePhotos(photos.value, p => { progress.value = p })
    rawText.value = text
    analyse(text)
  } catch (e) {
    toast.error(e.message)
  } finally {
    reading.value = false
  }
}

// ---------- Contrôle ----------
const toDh = cents => (Number.isInteger(cents) ? (cents / 100).toFixed(2) : '')
const fromDh = value => {
  const n = Number(String(value).replace(',', '.'))
  return value === '' || !Number.isFinite(n) || n <= 0 ? null : Math.round(n * 100)
}
const newLine = (line = {}) => ({ key: ++lineKey, qty: null, label: '', ppv_cents: null, pph_cents: null, amount_cents: null, ft: '', tva: null, supplier_code: '', ...line })

function analyse(text) {
  const note = parseNote(text)
  draft.value = {
    supplier: note.supplier || draft.value?.supplier || '',
    ref: note.ref || '',
    date: note.date || '',
    totals: note.totals,
    unread: note.unread,
    lines: note.lines.map(l => newLine(l))
  }
}
function addLine() { draft.value.lines.push(newLine()) }

const cleanLines = computed(() => (draft.value?.lines || []).map(l => ({
  ...l, ft: l.ft ? String(l.ft).replace(/\D/g, '').padStart(3, '0').slice(-3) : null
})))
const checks = computed(() => checkDeliveryNote({
  lines: cleanLines.value.map(l => ({ ...l, pph_cents: l.pph_cents || 0, amount_cents: l.amount_cents || 0 })),
  totals: draft.value?.totals || {},
  unread: draft.value?.unread || []
}))
const badLines = computed(() => new Set(checks.value.lineErrors.map(e => e.index)))
const canSubmit = computed(() => !!draft.value?.supplier && !!draft.value?.ref && cleanLines.value.length > 0 &&
  cleanLines.value.every(l => Number.isInteger(l.qty) && l.qty > 0 && String(l.label).trim()))

async function ensureOrganization() {
  if (!tenant.organization && auth.user?.id) await tenant.fetchCurrentOrganization(auth.user.id)
}

async function submit() {
  submitting.value = true
  try {
    await ensureOrganization()
    await submitDeliveryNote({
      organizationId: tenant.organizationId,
      supplierName: draft.value.supplier,
      ref: draft.value.ref,
      date: draft.value.date || null,
      lines: cleanLines.value.map(({ key, ...line }) => line),
      totals: draft.value.totals,
      unread: draft.value.unread
    })
    toast.success(t('deliveryImport.submitted'))
    draft.value = null
    rawText.value = ''
    photos.value.forEach(p => URL.revokeObjectURL(p.url))
    photos.value = []
    await loadImports()
  } catch (e) {
    toast.error(/ALREADY_IMPORTED|409/.test(e.message) ? t('deliveryImport.alreadyImported') : e.message)
  } finally {
    submitting.value = false
  }
}

// ---------- Bons en attente ----------
async function loadImports() {
  loadingImports.value = true
  importsError.value = ''
  try {
    await ensureOrganization()
    imports.value = await listDeliveryImports(tenant.organizationId)
  } catch (e) {
    importsError.value = e.message
  } finally {
    loadingImports.value = false
  }
}
const countStatus = (imp, status) => imp.lines.filter(l => l.match_status === status).length

function openImport(imp) {
  reviewNote.value = ''
  review.value = {
    ...imp,
    lines: imp.lines.map(l => ({ ...l, product_id: l.product_id || null, create: false, skip: false, search: '', found: [] }))
  }
}
function optionsFor(line) {
  const seen = new Set()
  return [...(line.candidates || []), ...(line.found || [])].filter(c => !seen.has(c.product_id) && seen.add(c.product_id))
}
async function searchFor(line) {
  try {
    const rows = await db.searchProducts(line.search, { limit: 8 })
    line.found = rows.slice(0, 8).map(p => ({ product_id: p.id, name: p.name, ppv_cents: productPriceCents(p) }))
    if (line.found.length) line.product_id = line.found[0].product_id
  } catch (e) {
    toast.error(e.message)
  }
}
const notReady = computed(() => (review.value?.lines || []).filter(l => !lineReady(l)).length)

async function decideImport(decision) {
  deciding.value = true
  try {
    const result = await reviewDeliveryImport(review.value.id, decision, {
      lines: decision === 'apply' ? linesForReview(review.value.lines) : null,
      note: reviewNote.value
    })
    toast.success(decision === 'apply'
      ? t('deliveryImport.applied', { units: result?.units ?? 0, created: result?.new_products ?? 0, proposals: result?.price_proposals ?? 0 })
      : t('deliveryImport.rejected'))
    review.value = null
    await loadImports()
  } catch (e) {
    toast.error(e.message)
  } finally {
    deciding.value = false
  }
}

onMounted(() => { if (available) loadImports() })
onBeforeUnmount(() => photos.value.forEach(p => URL.revokeObjectURL(p.url)))
</script>

<style scoped>
.notice { padding: 14px 16px; }
.block { padding: 16px 18px; margin-bottom: 16px; }
.block h3 { margin: 0 0 6px; font-size: 1.05rem; }
.block h4 { margin: 12px 0 6px; font-size: .9rem; }
.section-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.hint { color: var(--muted); font-size: .85rem; margin: 4px 0 10px; }
.row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.file-picker { position: relative; display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.file-picker input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.thumbs { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; }
.thumbs figure { margin: 0; width: 160px; display: grid; gap: 6px; }
.thumbs img { width: 160px; height: 160px; object-fit: contain; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-sm); transition: transform .2s; }
.thumbs figcaption { display: flex; gap: 4px; flex-wrap: wrap; }
.small { padding: 5px 9px; font-size: .8rem; }
.paste { margin-top: 12px; }
.paste summary { cursor: pointer; color: var(--muted); font-size: .88rem; }
.paste textarea { width: 100%; margin: 8px 0; padding: 10px; font: .82rem/1.4 ui-monospace, monospace; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); }
.head-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 10px 0 14px; }
.table-wrap { overflow-x: auto; margin-bottom: 10px; }
.edit td { padding: 4px 6px; }
.edit input { width: 100%; padding: 6px 7px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: .85rem; }
.edit .qty { width: 64px; }
.edit .label { min-width: 260px; }
.edit .money { width: 96px; text-align: end; }
.edit .ft { width: 56px; }
.edit .code { width: 100px; }
.edit tr.bad td { background: var(--danger-soft); }
.icon { border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 1rem; }
.checks ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; font-size: .88rem; }
.unread li { font: .8rem ui-monospace, monospace; color: var(--muted); }
.good { color: var(--success-ink); font-weight: 600; }
.error { color: var(--danger-ink); }
.review .choose { display: grid; gap: 6px; min-width: 320px; }
.review .choose .pill { justify-self: start; }
.review select, .review .search input { width: 100%; padding: 6px 8px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: .85rem; }
.review .search { display: flex; gap: 6px; }
.review tr.skipped td { opacity: .5; }
.review tr.missing td { background: var(--warning-soft); }
.meta { display: block; color: var(--muted); font-size: .76rem; }
.check { display: inline-flex; gap: 6px; align-items: center; font-size: .84rem; }
.note { margin-top: 12px; }
</style>
