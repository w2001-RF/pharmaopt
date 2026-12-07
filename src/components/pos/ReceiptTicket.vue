<template>
  <div class="receipt" :class="{ preview }" dir="auto">
    <header>
      <strong class="shop">{{ shopName }}</strong>
      <p v-for="(line, i) in headerLines" :key="'h' + i">{{ line }}</p>
    </header>
    <div class="rule"></div>
    <dl class="meta">
      <div><dt>{{ $t('register.receipt.number') }}</dt><dd>{{ invoice.invoice_number }}</dd></div>
      <div><dt>{{ $t('register.receipt.date') }}</dt><dd>{{ formatDate(invoice.created_at) }}</dd></div>
      <div v-if="invoice.agent_name"><dt>{{ $t('register.receipt.cashier') }}</dt><dd>{{ invoice.agent_name }}</dd></div>
      <div v-if="invoice.customer_name"><dt>{{ $t('register.receipt.customer') }}</dt><dd>{{ invoice.customer_name }}</dd></div>
    </dl>
    <div class="rule"></div>
    <table>
      <tbody>
        <template v-for="item in invoice.items" :key="item.id">
          <tr class="name"><td colspan="2">{{ item.product_name }}</td></tr>
          <tr class="calc">
            <td>{{ item.quantity }} × {{ formatMoney(item.unit_price) }}</td>
            <td class="num">{{ formatMoney(item.total_price) }}</td>
          </tr>
        </template>
      </tbody>
    </table>
    <div class="rule"></div>
    <dl class="totals">
      <div><dt>{{ $t('pos.subtotal') }}</dt><dd>{{ formatMoney(subtotal) }}</dd></div>
      <div v-if="discount > 0"><dt>{{ $t('pos.discount') }}</dt><dd>-{{ formatMoney(discount) }}</dd></div>
      <div class="grand"><dt>{{ $t('pos.total') }}</dt><dd>{{ formatMoney(invoice.total_amount) }}</dd></div>
      <div v-for="p in invoice.payments || []" :key="p.id"><dt>{{ methodLabel(p.method) }}</dt><dd>{{ formatMoney(p.amount) }}</dd></div>
      <div v-if="changeDue > 0"><dt>{{ $t('pos.changeDue') }}</dt><dd>{{ formatMoney(changeDue) }}</dd></div>
      <div v-if="remaining > 0"><dt>{{ $t('register.remaining') }}</dt><dd>{{ formatMoney(remaining) }}</dd></div>
    </dl>
    <p v-if="invoice.status === 'cancelled'" class="cancelled">{{ $t('register.receipt.cancelled') }}</p>
    <div class="rule"></div>
    <footer>
      <p v-for="(line, i) in footerLines" :key="'f' + i">{{ line }}</p>
      <p class="thanks" v-if="!footerLines.length">{{ $t('register.receipt.thanks') }}</p>
    </footer>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDate, formatMoney } from '../../utils/format.js'

const props = defineProps({
  invoice: { type: Object, required: true },
  header: { type: String, default: '' },
  footer: { type: String, default: '' },
  shopName: { type: String, default: 'PharmaOpt' },
  changeDue: { type: Number, default: 0 },
  preview: { type: Boolean, default: false }
})
const { t, te } = useI18n()
const split = text => String(text || '').split('\n').map(l => l.trim()).filter(Boolean)
const headerLines = computed(() => split(props.header))
const footerLines = computed(() => split(props.footer))
const discount = computed(() => Number(props.invoice.discount_amount || 0))
const subtotal = computed(() => Number(props.invoice.subtotal_amount) || (props.invoice.items || []).reduce((s, i) => s + Number(i.total_price || 0), 0))
const remaining = computed(() => props.invoice.status === 'cancelled' ? 0 : Math.max(0, Number(props.invoice.total_amount || 0) - Number(props.invoice.paid_amount || 0)))
const methodLabel = m => (te(`register.methods.${m}`) ? t(`register.methods.${m}`) : m)
</script>

<style scoped>
.receipt { font-family: ui-monospace, 'Cascadia Mono', Consolas, 'Courier New', monospace; font-size: 12px; line-height: 1.35; color: #000; background: #fff; }
.receipt.preview { width: 300px; max-width: 100%; margin: 0 auto; padding: 18px 16px 22px; border-radius: 4px; box-shadow: 0 1px 0 #e5e5e5, 0 12px 28px rgba(0, 0, 0, .14);
  -webkit-mask: radial-gradient(circle 6px at 50% 100%, transparent 98%, #000) 0 0 / 14px 100% repeat-x; mask: radial-gradient(circle 6px at 50% 100%, transparent 98%, #000) 0 0 / 14px 100% repeat-x; }
header, footer { text-align: center; }
header p, footer p { margin: 1px 0; }
.shop { display: block; font-size: 15px; letter-spacing: .04em; margin-bottom: 2px; }
.rule { border-top: 1px dashed #000; margin: 8px 0; }
dl { margin: 0; }
dl div { display: flex; justify-content: space-between; gap: 10px; }
dt { font-weight: 400; }
dd { margin: 0; text-align: end; }
table { width: 100%; border-collapse: collapse; }
.name td { padding-top: 4px; font-weight: 700; }
.calc td { color: #222; }
.num { text-align: end; white-space: nowrap; }
.grand { font-size: 15px; font-weight: 700; margin: 3px 0; }
.cancelled { text-align: center; font-weight: 700; border: 2px solid #000; padding: 4px; margin: 8px 0 0; letter-spacing: .1em; }
.thanks { font-weight: 700; }
</style>
