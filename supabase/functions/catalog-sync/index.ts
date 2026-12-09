/**
 * catalog-sync — données publiques des médicaments → PROPOSITIONS à valider.
 *
 * Actions (POST, JSON) :
 *   { action: 'run' }                  lit quelques pages de la base AMMPS (2 s entre deux
 *                                      pages), puis, la passe finie, compare avec le catalogue
 *                                      de chaque pharmacie et dépose les propositions.
 *                                      Appelée par pg_cron (en-tête x-catalog-sync-secret) ou
 *                                      par un titulaire / responsable.
 *   { action: 'status' }               avancement de la lecture.
 *   { action: 'barcode', organizationId, barcode }
 *                                      code-barres inconnu du catalogue → Open Food Facts
 *                                      (https://ma.openfoodfacts.org/mountaj/<code>) → fiche proposée.
 *
 * Rien n'est écrit dans le catalogue : un titulaire ou un responsable valide chaque
 * proposition (review_price_proposals), maintenant ou après écoulement de l'ancien stock.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { AMMPS_SOURCE, parseAmmpsPage } from '../_shared/ammpsCatalog.js'
import { ammpsProposals } from '../_shared/catalogMatch.js'
import { OFF_SOURCE, isValidBarcode, offProductToProposal } from '../_shared/openFoodFacts.js'
import { HttpError, corsHeaders, currentUser, json, loadProducts, requireRole, selectAll } from '../_shared/edge.js'

const PAGES_PER_RUN = Number(Deno.env.get('CATALOG_SYNC_PAGES_PER_RUN') || 15)
const PAGE_DELAY_MS = 2000
const REFRESH_DAYS = Number(Deno.env.get('CATALOG_SYNC_REFRESH_DAYS') || 7)
const USER_AGENT = 'Mozilla/5.0 (compatible; PharmaOpt-catalogue/1.0)'
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

async function fetchPage(page: number) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${AMMPS_SOURCE.url}?page=${page}`, { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'fr' } })
    if (res.ok) return await res.text()
    await sleep(PAGE_DELAY_MS * 2 ** attempt)
  }
  throw new Error(`AMMPS_PAGE_${page}_FAILED`)
}

const lastPage = (html: string) =>
  Math.max(1, ...[...html.matchAll(/recherche-medicaments\?page=(\d+)/g)].map(m => Number(m[1])))

// deno-lint-ignore no-explicit-any
async function runAmmps(admin: any, force: boolean) {
  const { data: existing } = await admin.from('catalog_sync_state').select('*').eq('source', 'ammps').maybeSingle()
  let state = existing || { source: 'ammps', phase: 'fetch', next_page: 1, total_pages: null, stats: {} }
  const now = new Date()
  const save = async (patch: Record<string, unknown>) => {
    state = { ...state, ...patch, last_run_at: new Date().toISOString() }
    const { error } = await admin.from('catalog_sync_state').upsert(state)
    if (error) throw error
  }

  if (state.phase === 'idle') {
    const age = (now.getTime() - new Date(state.pass_finished_at || 0).getTime()) / 86400000
    if (!force && age < REFRESH_DAYS) return { phase: 'idle', next_pass_in_days: +(REFRESH_DAYS - age).toFixed(1) }
    await save({ phase: 'fetch', next_page: 1, pass_started_at: now.toISOString(), last_error: null, stats: {} })
  }
  if (!state.pass_started_at) await save({ pass_started_at: now.toISOString() })

  if (state.phase === 'fetch') {
    let page = state.next_page
    let read = 0
    try {
      while (read < PAGES_PER_RUN && (!state.total_pages || page <= state.total_pages)) {
        if (read > 0) await sleep(PAGE_DELAY_MS)
        const html = await fetchPage(page)
        if (page === 1 || !state.total_pages) state.total_pages = lastPage(html)
        const entries = parseAmmpsPage(html)
        const rows = await Promise.all(entries.map(async entry => {
          const data = JSON.stringify(entry)
          return { source: 'ammps', source_key: entry.ammps_id, data: entry, data_hash: await sha256(data), last_seen_at: new Date().toISOString() }
        }))
        if (rows.length) {
          const { error } = await admin.rpc('catalog_store_entries', { p_rows: rows })
          if (error) throw error
        }
        page++
        read++
      }
    } catch (error) {
      await save({ next_page: page, last_error: String((error as Error).message || error) })
      throw error
    }
    const done = page > state.total_pages
    await save({ next_page: done ? state.total_pages : page, phase: done ? 'compare' : 'fetch', last_error: null })
    if (!done) return { phase: 'fetch', next_page: page, total_pages: state.total_pages, read }
  }

  // ----- Comparaison : une passe complète est lue -----
  const entries = (await selectAll(() => admin.from('catalog_source_entries').select('data')
    .eq('source', 'ammps').gte('last_seen_at', state.pass_started_at).order('source_key'))).map((r: { data: unknown }) => r.data)
  const { data: organizations, error } = await admin.from('organizations').select('id')
  if (error) throw error
  const stats: Record<string, unknown> = { entries: entries.length }
  for (const org of organizations) {
    const products = await loadProducts(admin, org.id)
    const out = ammpsProposals(products, entries)
    const items = [...out.prices, ...out.newProducts].map(item => ({ ...item, observed_at: state.pass_started_at }))
    const counts: Record<string, number> = {}
    for (let i = 0; i < items.length; i += 500) {
      const { data, error: rpcError } = await admin.rpc('catalog_propose_many', { p_org: org.id, p_items: items.slice(i, i + 500) })
      if (rpcError) throw rpcError
      for (const [k, v] of Object.entries(data || {})) counts[k] = (counts[k] || 0) + Number(v)
    }
    stats[org.id] = { ...counts, unchanged: out.unchanged, ambiguous: out.ambiguous }
  }
  await save({ phase: 'idle', next_page: 1, pass_finished_at: new Date().toISOString(), stats })
  return { phase: 'idle', stats }
}

// deno-lint-ignore no-explicit-any
async function lookupBarcode(admin: any, organizationId: string, barcode: string) {
  if (!isValidBarcode(barcode)) throw new HttpError(400, 'INVALID_BARCODE')
  const { data: known } = await admin.from('products').select('id, name')
    .eq('organization_id', organizationId).eq('barcode', barcode).maybeSingle()
  if (known) return { status: 'known', product: known }
  const res = await fetch(OFF_SOURCE.apiUrl(barcode), { headers: { 'User-Agent': 'PharmaOpt/1.0 (catalogue)' } })
  if (!res.ok) throw new HttpError(502, 'OPEN_FOOD_FACTS_UNAVAILABLE')
  const proposal = offProductToProposal(barcode, await res.json())
  if (!proposal) return { status: 'not_found', page_url: OFF_SOURCE.pageUrl(barcode) }
  const { data: result, error } = await admin.rpc('catalog_propose', { p_org: organizationId, p_item: proposal })
  if (error) throw error
  return { status: result === 'created' ? 'proposed' : 'already_proposed', proposal }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || 'run')

    const secret = Deno.env.get('CATALOG_SYNC_SECRET')
    const fromCron = Boolean(secret) && request.headers.get('x-catalog-sync-secret') === secret
    let user = null
    if (!fromCron) {
      const authHeader = request.headers.get('Authorization')
      if (!authHeader) throw new HttpError(401, 'UNAUTHORIZED')
      const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } })
      user = await currentUser(userClient)
    }

    if (action === 'status') {
      const { data } = await admin.from('catalog_sync_state').select('*').eq('source', 'ammps').maybeSingle()
      return json({ state: data })
    }
    if (action === 'barcode') {
      const organizationId = String(body.organizationId || '')
      if (user) await requireRole(admin, user.id, organizationId, ['owner', 'manager', 'stock_manager'])
      return json(await lookupBarcode(admin, organizationId, String(body.barcode || '').trim()))
    }
    if (action === 'run') {
      if (user) await requireRole(admin, user.id, String(body.organizationId || ''), ['owner', 'manager'])
      return json(await runAmmps(admin, Boolean(body.force) && !fromCron))
    }
    throw new HttpError(400, 'UNKNOWN_ACTION')
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500
    return json({ error: (error as Error).message || 'ERROR' }, status)
  }
})
