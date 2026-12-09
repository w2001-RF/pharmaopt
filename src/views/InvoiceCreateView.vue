<template>
  <div class="register" data-testid="register">
    <!-- ============ Catalogue : recherche / scan / tuiles ============ -->
    <section class="catalog">
      <div class="search-bar">
        <label class="search">
          <AppIcon name="search" />
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            autocomplete="off"
            :placeholder="$t('register.searchPlaceholder')"
            :aria-label="$t('register.searchPlaceholder')"
            data-testid="register-search"
            @keydown.enter.prevent="onSearchEnter"
            @keydown.esc="query = ''"
          />
          <kbd>F2</kbd>
        </label>
        <button type="button" class="tool" :class="{ on: showCamera }" :aria-pressed="showCamera" :title="$t('register.camera')" @click="showCamera = !showCamera">
          <AppIcon name="camera" />
          <span>{{ $t('register.camera') }}</span>
        </button>
      </div>

      <div v-if="showCamera" class="camera">
        <BarcodeScanner @scan="onScan" />
      </div>

      <div class="chips" role="tablist" :aria-label="$t('register.categories')">
        <button type="button" role="tab" :aria-selected="!categoryId" :class="{ on: !categoryId }" @click="categoryId = ''">{{ $t('register.all') }}</button>
        <button v-for="c in categories.items" :key="c.id" type="button" role="tab" :aria-selected="categoryId === c.id" :class="{ on: categoryId === c.id }" @click="categoryId = c.id">{{ c.name }}</button>
      </div>

      <p v-if="flash" class="flash" :class="flash.type" role="status" aria-live="polite">
        <AppIcon :name="flash.type === 'bad' ? 'close' : 'check'" :size="18" /> {{ flash.text }}
      </p>

      <div class="grid-wrap">
        <div v-if="products.loading && !products.items.length" class="empty">{{ $t('common.loading') }}</div>
        <div v-else-if="!filtered.length" class="empty">
          <AppIcon name="search" :size="28" />
          <p>{{ $t('register.noMatch') }}</p>
        </div>
        <div v-else class="tiles" data-testid="product-tiles">
          <button
            v-for="p in visible" :key="p.id" type="button" class="tile"
            :class="{ out: isOut(p), incart: cartQty(p.id) }"
            :disabled="isOut(p) || !(Number(p.price) > 0)"
            :title="p.name"
            @click="add(p)"
          >
            <span v-if="cartQty(p.id)" class="qty-badge">{{ cartQty(p.id) }}</span>
            <span class="t-top">
              <ProductImage :product="p" size="tile" :interactive="false" />
              <span class="t-name" dir="auto">{{ p.name }}</span>
            </span>
            <span class="t-meta" dir="auto">{{ [p.dci, p.dosage].filter(Boolean).join(' · ') || p.barcode || '' }}</span>
            <span class="t-foot">
              <strong class="t-price">{{ Number(p.price) > 0 ? formatMoney(p.price) : '—' }}</strong>
              <span class="pill" :class="stockClass(p)">{{ stockLabel(p) }}</span>
            </span>
          </button>
        </div>
        <button v-if="filtered.length > visible.length" type="button" class="more" @click="limit += 60">
          {{ $t('register.showMore', { count: filtered.length - visible.length }) }}
        </button>
      </div>
    </section>

    <!-- ============ Ticket ============ -->
    <aside class="ticket" :aria-label="$t('register.ticket')">
      <header class="t-head">
        <div>
          <span class="label">{{ $t('register.ticket') }}</span>
          <strong class="number" data-testid="ticket-number">{{ invoices.current?.invoice_number }}</strong>
        </div>
        <button type="button" class="ghost danger" :disabled="!lines.length" :title="$t('pos.clearCart')" @click="clearCart">
          <AppIcon name="trash" :size="18" />
        </button>
      </header>

      <button type="button" class="customer" data-testid="choose-client" @click="showClientSearch = true">
        <span class="avatar"><AppIcon name="user" :size="18" /></span>
        <span class="c-text">
          <strong>{{ selectedClient?.name || $t('register.walkIn') }}</strong>
          <small>{{ selectedClient ? clientDetail(selectedClient) : $t('register.chooseClientHint') }}</small>
        </span>
        <kbd>F4</kbd>
      </button>

      <div v-if="!posSettings.can('sell')" class="notice bad">{{ $t('register.errors.forbidden') }}</div>

      <ol v-if="lines.length" class="lines" data-testid="ticket-lines">
        <li v-for="(line, index) in lines" :key="line.product_id" :class="{ sel: selected === index }" @click="selected = index">
          <div class="l-main">
            <span class="l-name" dir="auto">{{ line.product_name }}</span>
            <span class="l-unit">{{ formatMoney(line.unit_price) }} <template v-if="stockOf(line) != null">· {{ $t('pos.stock', { stock: stockOf(line) }) }}</template></span>
          </div>
          <div class="stepper" role="group" :aria-label="$t('pos.quantityOf', { name: line.product_name })">
            <button type="button" :disabled="line.quantity <= 1" :aria-label="$t('pos.decreaseQuantity')" @click.stop="setQty(index, line.quantity - 1)"><AppIcon name="minus" :size="16" /></button>
            <input :value="line.quantity" type="number" min="1" inputmode="numeric" :aria-label="$t('pos.quantityOf', { name: line.product_name })" @change="setQty(index, $event.target.value)" @click.stop />
            <button type="button" :disabled="atMax(line)" :aria-label="$t('pos.increaseQuantity')" @click.stop="setQty(index, line.quantity + 1)"><AppIcon name="plus" :size="16" /></button>
          </div>
          <strong class="l-total">{{ formatMoney(line.total_price) }}</strong>
          <button type="button" class="ghost" :aria-label="$t('pos.removeFromInvoice', { name: line.product_name })" @click.stop="remove(index)"><AppIcon name="close" :size="16" /></button>
        </li>
      </ol>
      <div v-else class="empty-ticket">
        <AppIcon name="barcode" :size="42" />
        <p>{{ $t('register.emptyTicket') }}</p>
        <small>{{ $t('register.emptyHint') }}</small>
      </div>

      <footer class="t-foot-box">
        <dl>
          <div><dt>{{ $t('register.items', { count: invoices.currentCount }) }}</dt><dd></dd></div>
          <div><dt>{{ $t('pos.subtotal') }}</dt><dd>{{ formatMoney(invoices.currentTotal) }}</dd></div>
        </dl>
        <button type="button" class="pay-btn" :disabled="!lines.length || !posSettings.can('sell')" data-testid="pay" @click="openPayment">
          <span class="pay-label">{{ $t('register.charge') }} <kbd>F9</kbd></span>
          <strong data-testid="ticket-total">{{ formatMoney(invoices.currentTotal) }}</strong>
        </button>
      </footer>
    </aside>

    <PaymentDialog
      v-if="showPayment"
      :subtotal="invoices.currentTotal"
      :is-passager="isPassager"
      :submitting="submitting"
      :role="posSettings.role"
      :settings="posSettings.settings"
      :can-discount="posSettings.can('discount')"
      @close="showPayment = false"
      @confirm="confirmPayment"
    />
    <ClientSearchDialog
      v-if="showClientSearch"
      :clients="clients.items"
      @close="showClientSearch = false"
      @select="selectClient"
      @create="createClient"
    />

    <Modal v-if="done" :title="$t('register.done.title')" width="440px" @close="newSale">
      <div class="done" data-testid="sale-done">
        <span class="done-icon"><AppIcon name="check" :size="34" /></span>
        <p class="done-total">{{ formatMoney(done.invoice.total_amount) }}</p>
        <p v-if="done.changeDue > 0" class="done-change">{{ $t('pos.changeDue') }} <strong data-testid="done-change">{{ formatMoney(done.changeDue) }}</strong></p>
        <p class="done-number">{{ done.invoice.invoice_number }}</p>
        <div class="done-actions">
          <button type="button" class="btn-secondary btn-lg" data-testid="print-receipt" @click="print"><AppIcon name="printer" /> {{ $t('register.done.print') }}</button>
          <button ref="newSaleBtn" type="button" class="btn-primary btn-lg" data-testid="new-sale" @click="newSale"><AppIcon name="plus" /> {{ $t('register.done.newSale') }} <kbd>↵</kbd></button>
        </div>
        <router-link :to="`/invoices/${done.invoice.id}`" class="done-link">{{ $t('register.done.view') }}</router-link>
      </div>
    </Modal>

    <Teleport to="body">
      <div v-if="done?.full" class="receipt-print print-only">
        <ReceiptTicket :invoice="done.full" :header="posSettings.settings.receipt_header" :footer="posSettings.settings.receipt_footer" :shop-name="shopName" :change-due="done.changeDue" />
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useInvoicesStore } from '../stores/invoices.js'
import { useProductsStore } from '../stores/products.js'
import { useClientsStore } from '../stores/clients.js'
import { useCategoriesStore } from '../stores/categories.js'
import { usePosSettingsStore } from '../stores/posSettings.js'
import { useTenantStore } from '../stores/tenant.js'
import { APP_CONFIG } from '../config/index.js'
import AppIcon from '../components/common/AppIcon.vue'
import Modal from '../components/common/Modal.vue'
import BarcodeScanner from '../components/scanner/BarcodeScanner.vue'
import ClientSearchDialog from '../components/pos/ClientSearchDialog.vue'
import PaymentDialog from '../components/pos/PaymentDialog.vue'
import ReceiptTicket from '../components/pos/ReceiptTicket.vue'
import ProductImage from '../components/catalog/ProductImage.vue'
import { formatMoney } from '../utils/format.js'
import { printReceipt } from '../utils/printReceipt.js'

const invoices = useInvoicesStore()
const products = useProductsStore()
const clients = useClientsStore()
const categories = useCategoriesStore()
const posSettings = usePosSettingsStore()
const tenant = useTenantStore()
const { t } = useI18n()

const query = ref('')
const categoryId = ref('')
const limit = ref(60)
const showCamera = ref(false)
const showPayment = ref(false)
const showClientSearch = ref(false)
const submitting = ref(false)
const selected = ref(-1)
const flash = ref(null)
const done = ref(null)
const searchInput = ref(null)
const newSaleBtn = ref(null)
const shopName = computed(() => tenant.organization?.name || APP_CONFIG.name)

const lines = computed(() => invoices.current?.lines || [])
const productById = computed(() => new Map(products.items.map(p => [p.id, p])))
const selectedClient = computed(() => clients.items.find(c => c.id === invoices.current?.client_id) || null)
const isPassager = computed(() => !selectedClient.value || selectedClient.value.name?.toLowerCase() === 'passager')

const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const filtered = computed(() => {
  const q = fold(query.value.trim())
  return products.items.filter(p => {
    if (categoryId.value && p.category_id !== categoryId.value) return false
    if (!q) return true
    return fold(p.name).includes(q) || fold(p.dci).includes(q) || String(p.barcode || '').includes(q)
  })
})
const visible = computed(() => filtered.value.slice(0, limit.value))
watch([query, categoryId], () => { limit.value = 60 })

const cartQty = id => lines.value.find(l => l.product_id === id)?.quantity || 0
const isOut = p => p.stock != null && Number(p.stock) - cartQty(p.id) <= 0
const stockOf = line => productById.value.get(line.product_id)?.stock ?? null
const atMax = line => stockOf(line) != null && line.quantity >= stockOf(line)
function stockClass(p) {
  if (p.stock == null) return 'muted'
  if (Number(p.stock) <= 0) return 'bad'
  return Number(p.stock) < Number(p.low_stock_threshold ?? APP_CONFIG.lowStockThreshold) ? 'warn' : 'ok'
}
function stockLabel(p) {
  if (p.stock == null) return t('register.stockUnknown')
  if (Number(p.stock) <= 0) return t('pos.outOfStock')
  return t('pos.stock', { stock: p.stock })
}
const clientDetail = c => [c.phone, c.discount_percent ? `-${c.discount_percent} %` : null].filter(Boolean).join(' · ') || t('register.clientFile')

// Isole un nom latin dans une phrase arabe (sinon « FDG 250 /-18 »).
const isolate = text => `\u2068${text}\u2069` // FSI … PDI
function showFlash(type, text) {
  flash.value = { type, text }
  clearTimeout(showFlash.timer)
  showFlash.timer = setTimeout(() => { flash.value = null }, 2600)
}
function errorText(e) {
  return e?.code ? t(`register.errors.${e.code}`, { ...e.params }) : (e?.message || String(e))
}

async function add(product) {
  try {
    await invoices.addProduct(product)
    selected.value = lines.value.findIndex(l => l.product_id === product.id)
    showFlash('ok', t('register.added', { name: isolate(product.name) }))
  } catch (e) { showFlash('bad', errorText(e)) }
}

async function onScan(code) {
  try {
    const product = await invoices.addProductByBarcode(code)
    selected.value = lines.value.findIndex(l => l.product_id === product.id)
    showFlash('ok', t('register.added', { name: isolate(product.name) }))
  } catch (e) { showFlash('bad', errorText(e)) }
}

// Entrée dans la recherche : code-barres exact (douchette USB) ou résultat unique.
async function onSearchEnter() {
  const q = query.value.trim()
  if (!q) return
  const exact = products.items.find(p => p.barcode && p.barcode === q)
  if (exact) { await add(exact); query.value = ''; return }
  if (/^\d{8,14}$/.test(q)) { showFlash('bad', t('register.errors.barcode', { code: q })); query.value = ''; return }
  if (filtered.value.length === 1) { await add(filtered.value[0]); query.value = '' }
}

function setQty(index, value) {
  const line = lines.value[index]
  let q = Math.max(1, Math.floor(Number(value)) || 1)
  const stock = stockOf(line)
  if (stock != null && q > stock) { q = Number(stock); showFlash('bad', t('register.errors.stock', { product_name: line.product_name, available: stock, requested: value })) }
  invoices.updateLine(index, { quantity: q })
}
function remove(index) {
  invoices.removeLine(index)
  selected.value = Math.min(selected.value, lines.value.length - 1)
}
function clearCart() {
  if (lines.value.length && window.confirm(t('register.confirmClear'))) {
    const clientId = invoices.current?.client_id
    invoices.newDraft()
    if (clientId) void invoices.applyClientPricing(clientId)
    selected.value = -1
  }
}

async function selectClient(client) {
  await invoices.applyClientPricing(client?.id || null)
  invoices.current.customer_name = client?.name || ''
  showClientSearch.value = false
}
async function createClient(data) {
  try {
    const client = await clients.create(data)
    await selectClient(client)
  } catch (e) { showFlash('bad', errorText(e)) }
}

function openPayment() {
  if (!lines.value.length || !posSettings.can('sell')) return
  showPayment.value = true
}

async function confirmPayment(payment) {
  if (submitting.value) return
  submitting.value = true
  try {
    const invoice = await invoices.validate(payment)
    showPayment.value = false
    done.value = { invoice, changeDue: invoice.change_due || 0, full: null }
    done.value.full = await invoices.fetchWithItems(invoice.id)
    await nextTick()
    newSaleBtn.value?.focus()
  } catch (e) {
    showPayment.value = false
    showFlash('bad', errorText(e))
  } finally {
    submitting.value = false
  }
}

async function print() {
  if (!done.value?.full) done.value.full = await invoices.fetchWithItems(done.value.invoice.id)
  await nextTick()
  if (!printReceipt()) showFlash('bad', t('register.errors.print'))
}

async function newSale() {
  done.value = null
  invoices.newDraft()
  selected.value = -1
  query.value = ''
  await nextTick()
  searchInput.value?.focus()
}

// ---------- Clavier : douchette et raccourcis ----------
const modalOpen = () => showPayment.value || showClientSearch.value || Boolean(done.value)
function onKey(e) {
  if (e.key === 'F2') { e.preventDefault(); searchInput.value?.focus(); searchInput.value?.select(); return }
  if (modalOpen()) return
  if (e.key === 'F4') { e.preventDefault(); showClientSearch.value = true; return }
  if (e.key === 'F9') { e.preventDefault(); openPayment(); return }
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement
  if (typing) return
  if (selected.value >= 0 && lines.value[selected.value]) {
    if (e.key === '+') { e.preventDefault(); setQty(selected.value, lines.value[selected.value].quantity + 1); return }
    if (e.key === '-') { e.preventDefault(); setQty(selected.value, lines.value[selected.value].quantity - 1); return }
    if (e.key === 'Delete') { e.preventDefault(); remove(selected.value); return }
  }
  // Une douchette « clavier » tape hors du champ : on redirige vers la recherche.
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    searchInput.value?.focus()
  }
}

onMounted(async () => {
  if (!invoices.current) invoices.newDraft()
  window.addEventListener('keydown', onKey)
  await Promise.all([
    products.items.length ? null : products.fetchAll(),
    clients.fetchAll(),
    categories.fetchAll(),
    posSettings.load()
  ])
  await nextTick()
  searchInput.value?.focus()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  clearTimeout(showFlash.timer)
})
</script>

<style scoped>
.register {
  --ticket-w: 420px;
  display: grid; grid-template-columns: minmax(0, 1fr) var(--ticket-w);
  height: calc(100vh - var(--topbar-h)); min-height: 520px; background: var(--paper);
}

/* ----- Catalogue ----- */
.catalog { display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: 16px 18px 0; gap: 12px; }
.search-bar { display: flex; gap: 10px; min-width: 0; }
.search {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; height: 52px; padding: 0 14px;
  background: var(--surface); border: 1.5px solid var(--line-strong); border-radius: var(--radius); color: var(--muted);
  box-shadow: var(--shadow);
}
.search:focus-within { border-color: var(--brand); box-shadow: 0 0 0 4px var(--focus-ring); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--ink); font-size: 1.05rem; }
.tool {
  display: inline-flex; align-items: center; gap: 8px; height: 52px; padding: 0 16px; border-radius: var(--radius);
  border: 1.5px solid var(--line-strong); background: var(--surface); color: var(--ink); font-weight: 600; cursor: pointer;
}
.tool.on { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-ink); }
.camera { max-height: 46vh; overflow: auto; border-radius: var(--radius); }
.camera :deep(.scanner-wrapper) { box-shadow: none; border: 1px solid var(--line); border-radius: var(--radius); }

.chips { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: thin; }
.chips button { flex-shrink: 0; padding: 7px 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font-size: .86rem; font-weight: 600; cursor: pointer; }
.chips button.on { background: var(--ink); color: var(--surface); border-color: var(--ink); }

.flash { margin: 0; display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-radius: var(--radius-sm); font-size: .88rem; font-weight: 600; }
.flash.ok { background: var(--success-soft); color: var(--success-ink); }
.flash.bad { background: var(--danger-soft); color: var(--danger-ink); }

.grid-wrap { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 2px 18px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 10px; }
.tile {
  position: relative; display: flex; flex-direction: column; gap: 4px; min-height: 112px; padding: 12px;
  text-align: start; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); color: var(--ink);
  cursor: pointer; font: inherit; box-shadow: 0 1px 1px rgba(0, 0, 0, .03);
}
.tile:hover:not(:disabled) { border-color: var(--brand); box-shadow: var(--shadow); transform: translateY(-1px); }
.tile:active:not(:disabled) { transform: scale(.98); }
.tile.incart { border-color: var(--brand); background: linear-gradient(var(--brand-soft), var(--brand-soft)) top / 100% 4px no-repeat, var(--surface); }
.tile:disabled { cursor: not-allowed; opacity: .55; }
.t-top { display: flex; align-items: flex-start; gap: 9px; min-width: 0; }
.t-top .t-name { flex: 1; min-width: 0; }
.t-name { font-weight: 650; font-size: .9rem; line-height: 1.25; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.t-meta { color: var(--muted); font-size: .76rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t-foot { margin-top: auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 6px; }
.t-price { font-size: 1rem; font-variant-numeric: tabular-nums; }
.t-foot .pill { font-size: .66rem; padding: 2px 7px; }
.qty-badge { position: absolute; top: -7px; inset-inline-end: -7px; min-width: 24px; height: 24px; display: grid; place-items: center; padding: 0 6px; border-radius: 999px; background: var(--brand); color: #fff; font-size: .78rem; font-weight: 700; box-shadow: 0 2px 6px rgba(0, 0, 0, .2); }
.more { display: block; margin: 14px auto 0; padding: 9px 18px; border-radius: 999px; border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink); cursor: pointer; font-weight: 600; }
.empty { display: grid; place-items: center; gap: 8px; padding: 60px 20px; color: var(--muted); text-align: center; }

/* ----- Ticket ----- */
.ticket { display: flex; flex-direction: column; min-height: 0; background: var(--surface); border-inline-start: 1px solid var(--line); box-shadow: -8px 0 24px rgba(0, 0, 0, .04); }
.t-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px 10px; }
.t-head .label { display: block; font-size: .7rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.number { font-size: .95rem; font-variant-numeric: tabular-nums; }
.ghost { display: inline-grid; place-items: center; width: 34px; height: 34px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
.ghost:hover:not(:disabled) { background: var(--surface-2); color: var(--ink); }
.ghost.danger:hover:not(:disabled) { background: var(--danger-soft); color: var(--danger-ink); }

.customer { display: flex; align-items: center; gap: 10px; margin: 0 16px 10px; padding: 10px 12px; border: 1px dashed var(--line-strong); border-radius: var(--radius-sm); background: var(--surface-2); color: var(--ink); text-align: start; cursor: pointer; font: inherit; }
.customer:hover { border-color: var(--brand); }
.customer .avatar { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: var(--surface); color: var(--muted); border: 1px solid var(--line); }
.c-text { flex: 1; min-width: 0; display: grid; }
.c-text strong { font-size: .92rem; }
.c-text small { color: var(--muted); font-size: .76rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.notice { margin: 0 16px 10px; padding: 9px 12px; border-radius: var(--radius-sm); font-size: .84rem; font-weight: 600; }
.notice.bad { background: var(--danger-soft); color: var(--danger-ink); }

.lines { list-style: none; margin: 0; padding: 0 8px; flex: 1; min-height: 0; overflow-y: auto; border-top: 1px solid var(--line); }
.lines li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; align-items: center; gap: 8px; padding: 10px 8px; border-bottom: 1px solid var(--line); border-radius: 6px; cursor: pointer; }
.lines li.sel { background: var(--brand-soft); }
.l-main { min-width: 0; display: grid; }
.l-name { font-weight: 600; font-size: .88rem; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.l-unit { color: var(--muted); font-size: .74rem; font-variant-numeric: tabular-nums; }
.stepper { display: inline-flex; align-items: center; border: 1px solid var(--line-strong); border-radius: 8px; overflow: hidden; background: var(--surface); }
.stepper button { width: 30px; height: 32px; display: grid; place-items: center; border: 0; background: var(--surface-2); color: var(--ink); cursor: pointer; }
.stepper input { width: 40px; height: 32px; border: 0; text-align: center; font-weight: 700; background: var(--surface); color: var(--ink); -moz-appearance: textfield; }
.stepper input::-webkit-outer-spin-button, .stepper input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.l-total { min-width: 78px; text-align: end; font-variant-numeric: tabular-nums; font-size: .92rem; }
.empty-ticket { flex: 1; display: grid; place-content: center; justify-items: center; gap: 6px; padding: 20px; color: var(--muted); text-align: center; border-top: 1px solid var(--line); }
.empty-ticket p { margin: 6px 0 0; font-weight: 650; color: var(--ink); }

.t-foot-box { padding: 12px 16px 16px; border-top: 1px solid var(--line); background: var(--surface); }
.t-foot-box dl { margin: 0 0 10px; display: grid; gap: 4px; }
.t-foot-box dl div { display: flex; justify-content: space-between; color: var(--muted); font-size: .88rem; }
.t-foot-box dd { margin: 0; font-variant-numeric: tabular-nums; }
.pay-btn {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 16px 20px; border: 0; border-radius: var(--radius); cursor: pointer;
  background: var(--brand-strong); color: #fff; box-shadow: 0 10px 22px rgba(7, 92, 57, .28);
}
.pay-btn:hover:not(:disabled) { filter: brightness(1.08); }
.pay-label { display: inline-flex; align-items: center; gap: 8px; font-size: 1.05rem; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
.pay-label kbd { background: rgba(255, 255, 255, .18); border-color: transparent; color: #fff; }
.pay-btn strong { font-size: 1.6rem; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }

/* Montants : toujours « 12,50 DH », même en arabe (chiffres latins, ordre gauche-droite). */
.t-price, .l-unit, .l-total, .pay-btn strong, .t-foot-box dd, .done-total, .done-change strong, .number { unicode-bidi: isolate; direction: ltr; }
:root[dir='rtl'] .t-price, :root[dir='rtl'] .l-total, :root[dir='rtl'] .t-foot-box dd { text-align: start; }

/* ----- Vente terminée ----- */
.done { display: grid; justify-items: center; gap: 6px; text-align: center; }
.done-icon { display: grid; place-items: center; width: 64px; height: 64px; border-radius: 50%; background: var(--success-soft); color: var(--success); }
.done-total { margin: 6px 0 0; font-size: 2rem; font-weight: 750; font-variant-numeric: tabular-nums; }
.done-change { margin: 0; padding: 8px 14px; border-radius: var(--radius-sm); background: var(--warning-soft); color: var(--warning-ink); font-weight: 600; }
.done-change strong { font-size: 1.3rem; margin-inline-start: 6px; }
.done-number { margin: 0; color: var(--muted); font-size: .84rem; font-variant-numeric: tabular-nums; }
.done-actions { display: flex; flex-direction: column-reverse; gap: 8px; width: 100%; margin-top: 12px; }
.done-actions button { width: 100%; }
.done-actions kbd { background: rgba(255, 255, 255, .2); border-color: transparent; color: #fff; }
.done-link { margin-top: 6px; color: var(--brand); font-size: .88rem; }

@media (max-width: 1100px) {
  .register { --ticket-w: 360px; }
  .tool span { display: none; }
}
@media (max-width: 820px) {
  .register { display: flex; flex-direction: column; height: auto; }
  .catalog { padding: 12px; }
  .grid-wrap { max-height: 52vh; }
  .tiles { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
  .ticket { border-inline-start: 0; border-top: 1px solid var(--line); }
  .lines { max-height: none; overflow: visible; }
  .t-foot-box { position: sticky; bottom: 0; padding-bottom: calc(16px + env(safe-area-inset-bottom)); box-shadow: 0 -8px 18px rgba(0, 0, 0, .08); }
  kbd { display: none; }
}
@media (max-width: 480px) {
  .search-bar { gap: 8px; }
  .search { gap: 8px; height: 48px; padding: 0 10px; }
  .tool { height: 48px; padding: 0 12px; }
}
</style>
