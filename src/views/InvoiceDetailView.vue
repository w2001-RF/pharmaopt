<template>
  <div v-if="invoice" class="detail">
    <div class="page-head">
      <div>
        <router-link to="/invoices" class="back"><AppIcon name="back" :size="16" /> {{ $t('sales.title') }}</router-link>
        <h2 class="mono">{{ invoice.invoice_number }}</h2>
        <p>{{ formatDate(invoice.created_at) }} · {{ invoice.customer_name || $t('register.walkIn') }}<template v-if="invoice.agent_name"> · {{ invoice.agent_name }}</template></p>
      </div>
      <div class="head-actions">
        <span class="pill big" :class="statusClass" data-testid="invoice-status">{{ $t(`status.${invoice.status}`) }}</span>
        <button v-if="canCancel && hasReturnableItems" type="button" class="btn-secondary" @click="openReturn"><AppIcon name="transfer" :size="18" /> {{ $t('detail.returnItems') }}</button>
        <button v-if="canCancel" type="button" class="btn-secondary danger-outline" data-testid="cancel-invoice" @click="showCancel = true"><AppIcon name="cancel" :size="18" /> {{ $t('sales.cancel') }}</button>
        <button type="button" class="btn-primary" data-testid="print-invoice" @click="print"><AppIcon name="printer" :size="18" /> {{ $t('register.done.print') }}</button>
      </div>
    </div>

    <p v-if="invoice.status === 'cancelled'" class="banner bad" data-testid="cancel-banner">
      <AppIcon name="cancel" :size="18" />
      <span>{{ $t('sales.cancelledOn', { date: formatDate(invoice.cancelled_at) }) }}<template v-if="invoice.cancel_reason"> — « {{ invoice.cancel_reason }} »</template></span>
    </p>

    <div class="layout">
      <section class="card">
        <table class="table-pro">
          <thead>
            <tr><th>{{ $t('detail.product') }}</th><th class="num">{{ $t('detail.quantity') }}</th><th class="num">{{ $t('detail.unitPrice') }}</th><th class="num">{{ $t('detail.total') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in invoice.items" :key="item.id">
              <td>
                {{ item.product_name }}
                <small v-if="item.product_barcode" class="muted mono"> {{ item.product_barcode }}</small>
                <span v-if="item.returned_quantity" class="pill warn">{{ $t('detail.returned', { count: item.returned_quantity }) }}</span>
              </td>
              <td class="num">{{ item.quantity }}</td>
              <td class="num">{{ formatMoney(item.unit_price) }}</td>
              <td class="num"><strong>{{ formatMoney(item.total_price) }}</strong></td>
            </tr>
          </tbody>
        </table>
        <dl class="totals">
          <div><dt>{{ $t('pos.subtotal') }}</dt><dd>{{ formatMoney(subtotalAmount) }}</dd></div>
          <div v-if="discountAmount > 0"><dt>{{ $t('pos.discount') }}</dt><dd>-{{ formatMoney(discountAmount) }}</dd></div>
          <div class="grand"><dt>{{ $t('pos.total') }}</dt><dd>{{ formatMoney(invoice.total_amount) }}</dd></div>
          <div><dt>{{ $t('detail.paid') }}</dt><dd>{{ formatMoney(invoice.paid_amount) }}</dd></div>
          <div v-if="remainingAmountValue > 0 && invoice.status !== 'cancelled'" class="due"><dt>{{ $t('register.remaining') }}</dt><dd>{{ formatMoney(remainingAmountValue) }}</dd></div>
        </dl>
        <h3 class="sub">{{ $t('detail.paymentHistory') }}</h3>
        <p v-if="!invoice.payments?.length" class="muted pad">{{ $t('detail.noPayments') }}</p>
        <ul v-else class="payments">
          <li v-for="payment in invoice.payments" :key="payment.id">
            <span><strong>{{ methodLabel(payment.method) }}</strong><small v-if="payment.payment_reference" class="muted"> · {{ payment.payment_reference }}</small><br /><small class="muted">{{ formatDate(payment.paid_at || payment.created_at) }}</small></span>
            <strong>{{ formatMoney(payment.amount) }}</strong>
          </li>
        </ul>
      </section>

      <aside class="preview-col">
        <p class="preview-title">{{ $t('sales.receiptPreview') }}</p>
        <ReceiptTicket :invoice="invoice" :header="posSettings.settings.receipt_header" :footer="posSettings.settings.receipt_footer" :shop-name="shopName" preview />
      </aside>
    </div>

    <Teleport to="body">
      <div class="receipt-print print-only">
        <ReceiptTicket :invoice="invoice" :header="posSettings.settings.receipt_header" :footer="posSettings.settings.receipt_footer" :shop-name="shopName" />
      </div>
    </Teleport>

    <Modal v-if="showCancel" :title="$t('sales.cancelTitle')" width="480px" @close="showCancel = false">
      <form class="dialog-form" @submit.prevent="confirmCancel">
        <p class="muted">{{ $t('sales.cancelHint') }}</p>
        <label class="field-pro">{{ $t('sales.reason') }} *
          <textarea v-model.trim="cancelReason" rows="3" required maxlength="300" data-testid="cancel-reason"></textarea>
        </label>
        <p v-if="actionError" class="banner bad" role="alert">{{ actionError }}</p>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="showCancel = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-danger" :disabled="!cancelReason || busy" data-testid="confirm-cancel">{{ $t('sales.confirmCancel') }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="showReturn" :title="$t('detail.returnItems')" @close="showReturn = false">
      <form class="dialog-form" @submit.prevent="submitReturn">
        <label v-for="item in returnableItems" :key="item.id" class="field-pro">
          {{ item.product_name }} <small>{{ $t('detail.returnMax', { max: item.maxReturnable }) }}</small>
          <input v-model.number="returnQuantities[item.id]" type="number" min="0" :max="item.maxReturnable" />
        </label>
        <p v-if="actionError" class="banner bad" role="alert">{{ actionError }}</p>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="showReturn = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary" :disabled="busy">{{ $t('detail.confirmReturn') }}</button>
        </div>
      </form>
    </Modal>
  </div>
  <div v-else-if="notFound" class="card empty">{{ $t('sales.notFound') }}</div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useInvoicesStore } from '../stores/invoices.js'
import { usePosSettingsStore } from '../stores/posSettings.js'
import { useTenantStore } from '../stores/tenant.js'
import { useToast } from '../composables/useToast.js'
import { APP_CONFIG } from '../config/index.js'
import { formatMoney, formatDate, remainingAmount } from '../utils/format.js'
import { printReceipt } from '../utils/printReceipt.js'
import Modal from '../components/common/Modal.vue'
import AppIcon from '../components/common/AppIcon.vue'
import ReceiptTicket from '../components/pos/ReceiptTicket.vue'

const route = useRoute()
const invoices = useInvoicesStore()
const posSettings = usePosSettingsStore()
const tenant = useTenantStore()
const toast = useToast()
const { t, te } = useI18n()

const invoice = ref(null)
const notFound = ref(false)
const showCancel = ref(false)
const cancelReason = ref('')
const showReturn = ref(false)
const returnQuantities = ref({})
const actionError = ref('')
const busy = ref(false)
const shopName = computed(() => tenant.organization?.name || APP_CONFIG.name)

const canCancel = computed(() => invoice.value?.status !== 'cancelled' && posSettings.can('cancel'))
const statusClass = computed(() => ({ paid: 'ok', pending: 'warn', cancelled: 'bad' }[invoice.value?.status] || 'muted'))
const subtotalAmount = computed(() => Number(invoice.value?.subtotal_amount) || (invoice.value?.items || []).reduce((s, i) => s + Number(i.total_price || 0), 0))
const discountAmount = computed(() => Number(invoice.value?.discount_amount || 0))
const remainingAmountValue = computed(() => remainingAmount(invoice.value))
const returnableItems = computed(() => (invoice.value?.items || [])
  .map(item => ({ ...item, maxReturnable: Number(item.quantity) - Number(item.returned_quantity || 0) }))
  .filter(item => item.maxReturnable > 0))
const hasReturnableItems = computed(() => returnableItems.value.length > 0)
const methodLabel = m => (te(`register.methods.${m}`) ? t(`register.methods.${m}`) : m)
const errorText = e => (e?.code ? t(`register.errors.${e.code}`, { ...e.params }) : (e?.message || String(e)))

onMounted(async () => {
  await posSettings.load()
  invoice.value = await invoices.fetchWithItems(route.params.id)
  notFound.value = !invoice.value
})

function print() {
  if (!printReceipt()) toast.error(t('register.errors.print'))
}

async function confirmCancel() {
  actionError.value = ''
  busy.value = true
  try {
    invoice.value = await invoices.cancelInvoice(invoice.value.id, cancelReason.value)
    showCancel.value = false
    cancelReason.value = ''
    toast.success(t('sales.cancelled'))
  } catch (e) {
    actionError.value = errorText(e)
  } finally { busy.value = false }
}

function openReturn() {
  returnQuantities.value = Object.fromEntries(returnableItems.value.map(item => [item.id, 0]))
  actionError.value = ''
  showReturn.value = true
}

async function submitReturn() {
  const returns = returnableItems.value
    .map(item => ({ itemId: item.id, productId: item.product_id, quantity: Number(returnQuantities.value[item.id] || 0) }))
    .filter(r => r.quantity > 0)
  if (!returns.length) { actionError.value = t('detail.noReturnableItems'); return }
  busy.value = true
  try {
    invoice.value = await invoices.returnItems(invoice.value.id, returns)
    showReturn.value = false
    toast.success(t('sales.returnDone'))
  } catch (e) {
    actionError.value = errorText(e)
  } finally { busy.value = false }
}
</script>

<style scoped>
.back { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); text-decoration: none; font-size: .86rem; margin-bottom: 6px; }
.back:hover { color: var(--brand); }
:root[dir='rtl'] .back .app-icon { transform: scaleX(-1); }
.mono { font-variant-numeric: tabular-nums; unicode-bidi: isolate; direction: ltr; }
.totals dd, .table-pro .num, .payments li > strong { unicode-bidi: isolate; direction: ltr; }
.head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pill.big { font-size: .82rem; padding: 6px 12px; }
.danger-outline { color: var(--danger-ink); border-color: var(--danger-line); }
.danger-outline:hover:not(:disabled) { background: var(--danger-soft) !important; }
.banner { display: flex; align-items: center; gap: 8px; margin: 0 0 16px; padding: 11px 14px; border-radius: var(--radius-sm); font-weight: 600; }
.banner.bad { background: var(--danger-soft); color: var(--danger-ink); border: 1px solid var(--danger-line); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 18px; align-items: start; }
.layout > .card { overflow: hidden; }
.muted { color: var(--muted); }
.totals { margin: 0; padding: 12px 14px; display: grid; gap: 6px; border-bottom: 1px solid var(--line); }
.totals div { display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; }
.totals dd { margin: 0; }
.totals .grand { font-size: 1.15rem; font-weight: 750; padding-top: 6px; border-top: 1px dashed var(--line-strong); }
.totals .due { color: var(--warning-ink); font-weight: 700; }
.sub { margin: 0; padding: 14px 14px 6px; font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.pad { padding: 0 14px 14px; margin: 0; }
.payments { list-style: none; margin: 0; padding: 0 14px 10px; }
.payments li { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
.payments li:last-child { border-bottom: 0; }
.preview-col { position: sticky; top: calc(var(--topbar-h) + 16px); }
.preview-title { margin: 0 0 10px; font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 700; text-align: center; }
.dialog-form { display: grid; gap: 12px; }
.dialog-form p { margin: 0; }
.empty { padding: 40px; text-align: center; color: var(--muted); }
@media (max-width: 980px) { .layout { grid-template-columns: 1fr; } .preview-col { position: static; } }
</style>
