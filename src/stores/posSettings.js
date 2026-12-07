import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { db } from '../services/database/index.js'
import { canPos, DEFAULT_POS_SETTINGS, effectivePosRole, normalizePosSettings } from '../services/pos/posRules.js'
import { useAuthStore } from './auth.js'
import { useTenantStore } from './tenant.js'

const LOCAL_ID = 'local'
const isSupabase = () => db.constructor.name === 'SupabaseAdapter'

/**
 * Réglages de caisse de la pharmacie : qui vend, qui fait une remise, qui annule,
 * plafond de remise, en-tête et pied du ticket.
 * Supabase : table pos_settings (une ligne par pharmacie), écrite par save_pos_settings
 * (RLS : titulaire seulement). Local : une ligne id 'local', rôles en texte JSON.
 */
export const usePosSettingsStore = defineStore('posSettings', () => {
  const settings = ref(normalizePosSettings(DEFAULT_POS_SETTINGS))
  const loaded = ref(false)

  const role = computed(() => effectivePosRole({
    membershipRole: useTenantStore().role,
    profileRole: useAuthStore().user?.role
  }))
  const can = action => canPos(action, role.value, settings.value)
  const canEdit = computed(() => role.value === 'owner')

  async function load() {
    let row = null
    try {
      row = isSupabase()
        ? await db.findOne('pos_settings', { organization_id: useTenantStore().organizationId })
        : await db.findById('pos_settings', LOCAL_ID)
    } catch (e) {
      console.warn('[pos] réglages par défaut :', e.message)
    }
    settings.value = normalizePosSettings(row)
    loaded.value = true
    return settings.value
  }

  async function save(next) {
    if (!canEdit.value) throw new Error('Seul le titulaire peut modifier les réglages de caisse.')
    const s = normalizePosSettings(next)
    const fields = {
      sell_roles: s.sell_roles,
      discount_roles: s.discount_roles,
      cancel_roles: s.cancel_roles,
      max_discount_percent: s.max_discount_percent,
      receipt_header: s.receipt_header?.trim() || null,
      receipt_footer: s.receipt_footer?.trim() || null
    }
    if (isSupabase()) {
      const saved = await db.rpc('save_pos_settings', {
        p_sell_roles: fields.sell_roles,
        p_discount_roles: fields.discount_roles,
        p_cancel_roles: fields.cancel_roles,
        p_max_discount_percent: fields.max_discount_percent,
        p_receipt_header: fields.receipt_header,
        p_receipt_footer: fields.receipt_footer
      })
      settings.value = normalizePosSettings(Array.isArray(saved) ? saved[0] : saved)
      return settings.value
    }
    const row = {
      ...fields,
      sell_roles: JSON.stringify(fields.sell_roles),
      discount_roles: JSON.stringify(fields.discount_roles),
      cancel_roles: JSON.stringify(fields.cancel_roles),
      updated_by: useAuthStore().user?.id || null,
      updated_at: new Date().toISOString()
    }
    const existing = await db.findById('pos_settings', LOCAL_ID)
    const saved = existing
      ? await db.update('pos_settings', LOCAL_ID, row)
      : await db.create('pos_settings', { id: LOCAL_ID, ...row })
    settings.value = normalizePosSettings(saved)
    return settings.value
  }

  return { settings, loaded, role, can, canEdit, load, save }
})
