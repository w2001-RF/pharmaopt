<template>
  <Modal :title="$t('register.pay.title')" width="820px" @close="$emit('close')">
    <form class="pay" @submit.prevent="submit">
      <section class="left">
        <div class="due">
          <span>{{ $t('register.pay.due') }}</span>
          <strong data-testid="amount-due">{{ formatMoney(totalAmount) }}</strong>
          <small v-if="discountAmount > 0">{{ $t('pos.subtotal') }} {{ formatMoney(subtotal) }} · {{ $t('pos.discount') }} -{{ formatMoney(discountAmount) }}</small>
        </div>

        <fieldset class="methods">
          <legend>{{ $t('pos.paymentMethod') }}</legend>
          <button
            v-for="m in methods" :key="m.id" type="button" class="method"
            :class="{ active: method === m.id }" :disabled="m.disabled" :aria-pressed="method === m.id"
            @click="selectMethod(m.id)"
          >
            <AppIcon :name="m.icon" :size="22" />
            <span>{{ $t(`register.methods.${m.id}`) }}</span>
          </button>
        </fieldset>
        <p v-if="isPassager" class="hint">{{ $t('register.pay.walkInHint') }}</p>

        <label v-if="needsReference" class="field-pro">
          {{ $t('register.pay.reference') }}
          <input v-model.trim="reference" :placeholder="$t('register.pay.referenceHint')" />
        </label>

        <div v-if="canDiscount" class="discount">
          <label class="field-pro">
            {{ $t('pos.discount') }}
            <span class="discount-row">
              <input v-model.number="discountValue" type="number" min="0" step="0.01" inputmode="decimal" data-testid="discount-input" />
              <span class="seg" role="group">
                <button type="button" :class="{ on: discountMode === 'pct' }" @click="discountMode = 'pct'">%</button>
                <button type="button" :class="{ on: discountMode === 'dh' }" @click="discountMode = 'dh'">DH</button>
              </span>
            </span>
            <small v-if="!isOwner">{{ $t('register.pay.discountCeiling', { max: maxDiscountPercent }) }}</small>
          </label>
        </div>
      </section>

      <section class="right">
        <div class="received" :class="{ dim: method === 'credit' }">
          <span>{{ method === 'credit' ? $t('register.pay.onAccount') : $t('pos.amountReceived') }}</span>
          <strong data-testid="amount-received">{{ formatMoney(paidValue) }}</strong>
        </div>
        <div v-if="method === 'cash'" class="notes">
          <button type="button" @click="setAmount(totalAmount)">{{ $t('register.pay.exact') }}</button>
          <button v-for="n in notes" :key="n" type="button" @click="setAmount(n)">{{ formatMoney(n) }}</button>
        </div>
        <div class="keypad" :class="{ locked: method !== 'cash' }">
          <button v-for="k in keys" :key="k" type="button" :disabled="method !== 'cash'" @click="press(k)">{{ k }}</button>
          <button type="button" :disabled="method !== 'cash'" :aria-label="$t('register.pay.backspace')" @click="press('⌫')">⌫</button>
        </div>

        <p v-if="error" class="state bad" role="alert">{{ error }}</p>
        <p v-else-if="changeDue > 0" class="state ok">{{ $t('pos.changeDue') }} <strong data-testid="change-due">{{ formatMoney(changeDue) }}</strong></p>
        <p v-else-if="remaining > 0" class="state warn">{{ $t('register.remaining') }} <strong>{{ formatMoney(remaining) }}</strong></p>
        <p v-else class="state ok">{{ $t('register.pay.settled') }}</p>

        <div class="actions">
          <button type="button" class="btn-secondary btn-lg" :disabled="submitting" @click="$emit('close')">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary btn-lg confirm" :disabled="!valid || submitting" data-testid="confirm-payment">
            <AppIcon name="check" />
            {{ submitting ? $t('pos.processingPayment') : $t('register.pay.confirm') }}
            <kbd>↵</kbd>
          </button>
        </div>
      </section>
    </form>
  </Modal>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Modal from '../common/Modal.vue'
import AppIcon from '../common/AppIcon.vue'
import { computePaymentSummary } from '../../stores/invoices.js'
import { checkDiscount } from '../../services/pos/posRules.js'
import { formatMoney } from '../../utils/format.js'

const props = defineProps({
  subtotal: { type: Number, required: true },
  isPassager: { type: Boolean, default: false },
  submitting: { type: Boolean, default: false },
  role: { type: String, default: null },
  settings: { type: Object, required: true },
  canDiscount: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'confirm'])
const { t } = useI18n()

const method = ref('cash')
const entry = ref('') // saisie du pavé, texte « 120,5 »
const reference = ref('')
const discountMode = ref('pct')
const discountValue = ref(0)
const isOwner = computed(() => props.role === 'owner')
const maxDiscountPercent = computed(() => props.settings.max_discount_percent)

const methods = computed(() => [
  { id: 'cash', icon: 'cash' },
  { id: 'card', icon: 'card' },
  { id: 'cheque', icon: 'cheque' },
  { id: 'transfer', icon: 'transfer' },
  { id: 'credit', icon: 'credit', disabled: props.isPassager }
])
const needsReference = computed(() => ['card', 'cheque', 'transfer'].includes(method.value))
const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '00', '0', ',']

const discountAmount = computed(() => {
  const v = Math.max(0, Number(discountValue.value) || 0)
  const amount = discountMode.value === 'pct' ? props.subtotal * Math.min(100, v) / 100 : v
  return Math.round(amount * 100) / 100
})
const totalAmount = computed(() => Math.max(0, Math.round((props.subtotal - discountAmount.value) * 100) / 100))
const paidValue = computed(() => {
  if (method.value === 'credit') return 0
  if (method.value !== 'cash') return totalAmount.value
  return Number(entry.value.replace(',', '.')) || 0
})
const summary = computed(() => computePaymentSummary({
  totalAmount: props.subtotal, paidAmount: paidValue.value, isPassager: props.isPassager, discountAmount: discountAmount.value
}))
const discountError = computed(() => checkDiscount({ discount: discountAmount.value, subtotal: props.subtotal, role: props.role, settings: props.settings }))
const changeDue = computed(() => summary.value.changeDue)
const remaining = computed(() => summary.value.remaining)
const error = computed(() => {
  if (discountError.value) return t(`register.errors.${discountError.value}`, { max: maxDiscountPercent.value })
  if (method.value === 'cash' && props.isPassager && paidValue.value < totalAmount.value && entry.value) return t('register.errors.walkInPaysAll')
  return ''
})
const valid = computed(() => !discountError.value && summary.value.valid)

// Coupures marocaines courantes au-dessus du montant dû.
const notes = computed(() => {
  const due = totalAmount.value
  const list = [20, 50, 100, 200].map(n => Math.ceil(due / n) * n).filter(n => n > due)
  return [...new Set(list)].sort((a, b) => a - b).slice(0, 3)
})

function setAmount(value) {
  entry.value = String(Math.round(value * 100) / 100).replace('.', ',')
}
function press(k) {
  if (k === '⌫') { entry.value = entry.value.slice(0, -1); return }
  if (k === ',' && entry.value.includes(',')) return
  if (entry.value.includes(',') && entry.value.split(',')[1].length >= 2) return
  if (entry.value.replace(',', '').length >= 9) return
  entry.value = (entry.value === '0' && k !== ',' ? '' : entry.value) + k
}
function selectMethod(id) {
  method.value = id
  if (id === 'cash' && !entry.value) setAmount(totalAmount.value)
}
function submit() {
  if (!valid.value || props.submitting) return
  emit('confirm', {
    paid_amount: paidValue.value,
    discount_amount: discountAmount.value,
    payment_method: method.value,
    payment_reference: reference.value || null
  })
}

// Le total change avec la remise : le montant « exact » suit tant que le caissier n'a rien tapé.
let typed = false
watch(totalAmount, v => { if (!typed && method.value === 'cash') setAmount(v) })

function onKey(e) {
  if (e.target instanceof HTMLInputElement) return
  if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); submit(); return }
  if (method.value !== 'cash') return
  if (/^[0-9]$/.test(e.key)) { if (!typed) entry.value = ''; typed = true; press(e.key); e.preventDefault() }
  else if (e.key === ',' || e.key === '.') { typed = true; press(','); e.preventDefault() }
  else if (e.key === 'Backspace') { typed = true; press('⌫'); e.preventDefault() }
}
onMounted(() => { setAmount(totalAmount.value); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<style scoped>
.pay { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
.left, .right { display: grid; gap: 14px; align-content: start; }
.due { padding: 16px 18px; border-radius: var(--radius); background: var(--sidebar-bg); color: #fff; }
.due span { display: block; font-size: .74rem; letter-spacing: .08em; text-transform: uppercase; opacity: .7; }
.due strong { display: block; margin-top: 4px; font-size: 2.3rem; font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
.due small { opacity: .75; }
.methods { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; border: 0; padding: 0; margin: 0; }
.methods legend { padding: 0; margin-bottom: 8px; font-size: .84rem; font-weight: 600; }
.method { display: grid; justify-items: center; gap: 6px; padding: 12px 6px; border: 1.5px solid var(--line); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); cursor: pointer; font: inherit; font-size: .84rem; font-weight: 600; }
.method:hover:not(:disabled) { border-color: var(--brand); }
.method.active { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-ink); box-shadow: inset 0 0 0 1px var(--brand); }
.hint { margin: -4px 0 0; color: var(--muted); font-size: .8rem; }
.discount-row { display: flex; gap: 8px; }
.discount-row input { flex: 1; }
.seg { display: inline-flex; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); overflow: hidden; }
.seg button { border: 0; background: var(--surface); color: var(--muted); padding: 0 14px; cursor: pointer; font-weight: 700; }
.seg button.on { background: var(--ink); color: var(--surface); }

.received { display: flex; align-items: baseline; justify-content: space-between; padding: 12px 16px; border: 1px solid var(--line-strong); border-radius: var(--radius); background: var(--surface-2); }
.received span { color: var(--muted); font-size: .84rem; font-weight: 600; }
.received strong { font-size: 1.7rem; font-variant-numeric: tabular-nums; }
.received.dim strong { color: var(--muted); }
.notes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.due strong, .received strong, .state strong, .notes button, .due small { unicode-bidi: isolate; direction: ltr; }
.notes button { padding: 9px 6px; border: 1px solid var(--brand); border-radius: var(--radius-sm); background: var(--brand-soft); color: var(--brand-ink); font-weight: 700; cursor: pointer; font-variant-numeric: tabular-nums; }
.keypad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.keypad button { height: 48px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font-size: 1.2rem; font-weight: 600; cursor: pointer; }
.keypad button:hover:not(:disabled) { background: var(--surface-2); }
.keypad button:active:not(:disabled) { transform: scale(.97); }
.keypad button:last-child { grid-column: span 3; height: 40px; font-size: 1rem; }
.keypad.locked { opacity: .45; }
.state { margin: 0; padding: 11px 14px; border-radius: var(--radius-sm); display: flex; justify-content: space-between; align-items: center; font-weight: 600; }
.state strong { font-size: 1.3rem; font-variant-numeric: tabular-nums; }
.state.ok { background: var(--success-soft); color: var(--success-ink); }
.state.warn { background: var(--warning-soft); color: var(--warning-ink); }
.state.bad { background: var(--danger-soft); color: var(--danger-ink); }
.actions { display: grid; grid-template-columns: auto 1fr; gap: 10px; }
.confirm kbd { background: rgba(255, 255, 255, .2); border-color: transparent; color: #fff; }

@media (max-width: 720px) {
  .pay { grid-template-columns: 1fr; }
  .methods { grid-template-columns: repeat(3, 1fr); }
}
</style>
