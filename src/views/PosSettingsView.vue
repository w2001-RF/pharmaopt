<template>
  <div class="pos-settings">
    <div class="page-head">
      <div>
        <h2>{{ $t('posSettings.title') }}</h2>
        <p>{{ $t('posSettings.subtitle') }}</p>
      </div>
      <span class="pill" :class="store.canEdit ? 'ok' : 'muted'">{{ store.canEdit ? $t('posSettings.editable') : $t('posSettings.readOnly') }}</span>
    </div>

    <form class="layout" @submit.prevent="save">
      <section class="card block">
        <h3>{{ $t('posSettings.rights') }}</h3>
        <p class="hint">{{ $t('posSettings.ownerAlways') }}</p>
        <div class="table-scroll">
          <table class="table-pro matrix" data-testid="rights-matrix">
            <thead>
              <tr>
                <th>{{ $t('posSettings.role') }}</th>
                <th v-for="a in actions" :key="a" class="center">{{ $t(`posSettings.actions.${a}`) }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in roles" :key="r">
                <td><strong>{{ $t(`posSettings.roles.${r}`) }}</strong></td>
                <td v-for="a in actions" :key="a" class="center">
                  <input
                    type="checkbox"
                    :checked="r === 'owner' || form[`${a}_roles`].includes(r)"
                    :disabled="r === 'owner' || !store.canEdit"
                    :aria-label="`${$t(`posSettings.roles.${r}`)} : ${$t(`posSettings.actions.${a}`)}`"
                    :data-testid="`right-${a}-${r}`"
                    @change="toggle(a, r, $event.target.checked)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <label class="field-pro narrow">
          {{ $t('posSettings.maxDiscount') }}
          <span class="suffix"><input v-model.number="form.max_discount_percent" type="number" min="0" max="100" step="1" :disabled="!store.canEdit" data-testid="max-discount" /><span>%</span></span>
          <small>{{ $t('posSettings.maxDiscountHint') }}</small>
        </label>
      </section>

      <section class="card block">
        <h3>{{ $t('posSettings.receipt') }}</h3>
        <label class="field-pro">
          {{ $t('posSettings.header') }}
          <textarea v-model="form.receipt_header" rows="4" maxlength="400" :disabled="!store.canEdit" :placeholder="$t('posSettings.headerHint')" data-testid="receipt-header"></textarea>
        </label>
        <label class="field-pro">
          {{ $t('posSettings.footer') }}
          <textarea v-model="form.receipt_footer" rows="3" maxlength="400" :disabled="!store.canEdit" :placeholder="$t('posSettings.footerHint')"></textarea>
        </label>
        <p class="preview-title">{{ $t('sales.receiptPreview') }}</p>
        <ReceiptTicket :invoice="sample" :header="form.receipt_header" :footer="form.receipt_footer" :shop-name="shopName" preview />
      </section>

      <div v-if="store.canEdit" class="save-bar">
        <button type="button" class="btn-secondary" :disabled="saving" @click="reset">{{ $t('posSettings.reset') }}</button>
        <button type="submit" class="btn-primary" :disabled="saving" data-testid="save-pos-settings">{{ saving ? $t('common.loading') : $t('posSettings.save') }}</button>
      </div>
    </form>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePosSettingsStore } from '../stores/posSettings.js'
import { useTenantStore } from '../stores/tenant.js'
import { useToast } from '../composables/useToast.js'
import { APP_CONFIG } from '../config/index.js'
import { POS_ACTIONS, POS_ROLES } from '../services/pos/posRules.js'
import ReceiptTicket from '../components/pos/ReceiptTicket.vue'

const store = usePosSettingsStore()
const tenant = useTenantStore()
const toast = useToast()
const { t } = useI18n()
const roles = POS_ROLES
const actions = POS_ACTIONS
const saving = ref(false)
const shopName = computed(() => tenant.organization?.name || APP_CONFIG.name)
const form = reactive({ sell_roles: [], discount_roles: [], cancel_roles: [], max_discount_percent: 0, receipt_header: '', receipt_footer: '' })

function reset() {
  const s = store.settings
  Object.assign(form, {
    sell_roles: [...s.sell_roles], discount_roles: [...s.discount_roles], cancel_roles: [...s.cancel_roles],
    max_discount_percent: s.max_discount_percent, receipt_header: s.receipt_header || '', receipt_footer: s.receipt_footer || ''
  })
}
function toggle(action, role, on) {
  const key = `${action}_roles`
  form[key] = on ? [...new Set([...form[key], role])] : form[key].filter(r => r !== role)
}
async function save() {
  saving.value = true
  try {
    await store.save({ ...form })
    reset()
    toast.success(t('posSettings.saved'))
  } catch (e) {
    toast.error(e.message)
  } finally { saving.value = false }
}

// Ticket d'exemple : uniquement pour l'aperçu (non enregistré).
const sample = computed(() => ({
  invoice_number: 'F-AAAAMMJJ-000000-000',
  created_at: new Date().toISOString(),
  agent_name: t('posSettings.sampleCashier'),
  customer_name: null,
  subtotal_amount: 50.6, discount_amount: 0, total_amount: 50.6, paid_amount: 50.6, status: 'paid',
  items: [{ id: 1, product_name: t('posSettings.sampleItem'), quantity: 2, unit_price: 25.3, total_price: 50.6 }],
  payments: [{ id: 1, method: 'cash', amount: 50.6 }]
}))

onMounted(async () => { await store.load(); reset() })
</script>

<style scoped>
.layout { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 18px; align-items: start; }
.block { padding: 18px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.block h3 { margin: 0; font-size: 1rem; }
.hint { margin: -8px 0 0; color: var(--muted); font-size: .86rem; }
.table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius-sm); }
.matrix .center { text-align: center; }
.matrix input { width: 18px; height: 18px; accent-color: var(--brand); cursor: pointer; }
.narrow { max-width: 260px; }
.suffix { display: flex; align-items: center; gap: 8px; }
.suffix input { width: 110px; }
.preview-title { margin: 4px 0 0; font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 700; text-align: center; }
.save-bar { grid-column: 1 / -1; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; position: sticky; bottom: 0; padding: 12px 0; background: linear-gradient(transparent, var(--paper) 30%); }
@media (max-width: 960px) { .layout { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 400px) { .block { padding: 14px; } .block :deep(.receipt.preview) { max-width: 100%; } }
</style>
