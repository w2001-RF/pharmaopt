// Outils communs aux fonctions Edge (Deno). Aucune dépendance à l'application.

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-catalog-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400'
}

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

export class HttpError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

/** Utilisateur connecté (jeton de la requête) ou erreur 401. */
export async function currentUser(userClient) {
  const { data, error } = await userClient.auth.getUser()
  if (error || !data?.user) throw new HttpError(401, 'UNAUTHORIZED')
  return data.user
}

/** Vérifie que l'utilisateur est membre actif de la pharmacie avec l'un des rôles donnés. */
export async function requireRole(admin, userId, organizationId, roles) {
  if (!/^[0-9a-f-]{36}$/i.test(String(organizationId || ''))) throw new HttpError(400, 'INVALID_ORGANIZATION')
  const { data } = await admin.from('organization_members')
    .select('role, status').eq('organization_id', organizationId).eq('user_id', userId).maybeSingle()
  if (!data || data.status !== 'active' || !roles.includes(data.role)) throw new HttpError(403, 'PERMISSION_DENIED')
  return data.role
}

/** Lit toutes les lignes d'une requête, par pages de 1000 (limite de PostgREST). */
export async function selectAll(buildQuery, pageSize = 1000) {
  const rows = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1)
    if (error) throw error
    rows.push(...data)
    if (data.length < pageSize) return rows
  }
}

export const PRODUCT_COLUMNS = 'id, name, barcode, dosage, dosage_form, presentation, price, ppv_cents, hospital_price_cents, stock, source, source_ref, active'

export const loadProducts = (admin, organizationId) =>
  selectAll(() => admin.from('products').select(PRODUCT_COLUMNS).eq('organization_id', organizationId).order('id'))
