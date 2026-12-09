/**
 * delivery-note-import — bon de livraison lu sur photo → import EN ATTENTE de validation.
 *
 * La photo est lue dans le navigateur (OCR gratuit, hors ligne) ; cette fonction reçoit
 * les lignes reconnues, les contrôle, les rapproche des fiches du catalogue et enregistre
 * le tout dans delivery_imports. Rien n'entre en stock ni ne change de prix avant qu'un
 * titulaire ou un responsable ne valide (review_delivery_import).
 *
 * POST { organizationId, supplierName, ref, date?, lines: [{ qty, label, ppv_cents,
 *        pph_cents, amount_cents, ft, tva, supplier_code }], totals?: { "041": 14188 } }
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { matchDeliveryLine } from '../_shared/catalogMatch.js'
import { checkDeliveryNote } from '../_shared/deliveryNote.js'
import { HttpError, corsHeaders, currentUser, json, loadProducts, requireRole } from '../_shared/edge.js'

const MAX_LINES = 300
const int = (v: unknown) => (Number.isInteger(Number(v)) && v !== null && v !== '' ? Number(v) : null)

// deno-lint-ignore no-explicit-any
function cleanLine(raw: any) {
  const label = String(raw?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const qty = int(raw?.qty)
  if (!label || qty === null || qty <= 0 || qty > 100000) throw new HttpError(400, 'INVALID_LINE')
  const cents = (v: unknown) => { const n = int(v); return n !== null && n > 0 ? n : null }
  return {
    qty,
    label,
    ppv_cents: cents(raw.ppv_cents),
    pph_cents: cents(raw.pph_cents),
    amount_cents: cents(raw.amount_cents),
    ft: raw.ft ? String(raw.ft).replace(/\D/g, '').padStart(3, '0').slice(-3) : null,
    tva: int(raw.tva),
    supplier_code: raw.supplier_code ? String(raw.supplier_code).replace(/\D/g, '').slice(0, 14) || null : null
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  try {
    const authHeader = request.headers.get('Authorization')
    if (!authHeader) throw new HttpError(401, 'UNAUTHORIZED')
    const url = Deno.env.get('SUPABASE_URL')!
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } })
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const user = await currentUser(userClient)

    const body = await request.json().catch(() => { throw new HttpError(400, 'INVALID_JSON') })
    const organizationId = String(body.organizationId || '')
    await requireRole(admin, user.id, organizationId, ['owner', 'manager', 'stock_manager'])

    const supplierName = String(body.supplierName || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const ref = String(body.ref || '').replace(/\s+/g, '').slice(0, 40)
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? String(body.date) : null
    if (!supplierName || !ref) throw new HttpError(400, 'SUPPLIER_AND_REF_REQUIRED')
    if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > MAX_LINES) throw new HttpError(400, 'INVALID_LINES')
    const lines = body.lines.map(cleanLine)
    const totals = Object.fromEntries(Object.entries(body.totals || {})
      .map(([ft, cents]) => [String(ft).replace(/\D/g, '').padStart(3, '0').slice(-3), int(cents)])
      .filter(([, cents]) => cents !== null))

    // Codes du grossiste déjà connus (achats précédents) : rapprochement direct.
    const { data: supplier } = await admin.from('suppliers').select('id')
      .eq('organization_id', organizationId).ilike('name', supplierName).maybeSingle()
    const knownCodes = new Map<string, string>()
    if (supplier) {
      const { data: links } = await admin.from('product_suppliers').select('product_id, supplier_ref')
        .eq('organization_id', organizationId).eq('supplier_id', supplier.id).not('supplier_ref', 'is', null)
      for (const l of links || []) knownCodes.set(l.supplier_ref, l.product_id)
    }
    const products = (await loadProducts(admin, organizationId)).filter((p: { active: boolean }) => p.active !== false)
    const matched = lines.map(line => {
      const match = matchDeliveryLine(line, products, knownCodes)
      return { ...line, match_status: match.status, match_via: match.via ?? null, product_id: match.product_id, candidates: match.candidates }
    })
    const checks = checkDeliveryNote({ lines, totals, unread: Array.isArray(body.unread) ? body.unread.slice(0, 50) : [] })

    const { data: created, error } = await admin.from('delivery_imports').insert({
      organization_id: organizationId,
      supplier_name: supplierName,
      delivery_note_ref: ref,
      delivery_date: date,
      lines: matched,
      checks: { ...checks, totals_printed: totals },
      created_by: user.id
    }).select('id, status, delivery_note_ref, delivery_date, lines, checks').single()
    if (error) {
      if (error.code === '23505') throw new HttpError(409, 'ALREADY_IMPORTED')
      throw error
    }
    return json({ import: created })
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500
    return json({ error: (error as Error).message || 'ERROR' }, status)
  }
})
