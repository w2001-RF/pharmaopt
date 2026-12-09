/**
 * Photos produit : miniature légère pour les listes, photo complète lue à la demande.
 *
 *  - image_thumb : miniature (≤ 192 px, quelques Ko) chargée avec la liste ;
 *  - image_url   : photo complète (≤ 960 px) — en mode Supabase, la liste ne la lit pas :
 *                  elle n'est demandée qu'à l'ouverture de la loupe ou de la fiche ;
 *  - has_image   : colonne calculée côté serveur (image_url non vide).
 */
import { db } from '../database/index.js'

export const THUMB_SIZE = 192
export const FULL_SIZE = 960
/** Même limite que la contrainte du serveur (products.image_thumb). */
export const MAX_THUMB_LENGTH = 40000

/**
 * Colonnes de la liste des produits en mode Supabase : toutes sauf la photo complète
 * (et les champs techniques de synchronisation). Vérifié contre le schéma par supabase/schema.test.js.
 */
export const PRODUCT_LIST_COLUMNS = [
  'id', 'organization_id', 'name', 'description', 'barcode', 'category_id', 'active', 'price',
  'dci', 'dosage', 'dosage_form', 'presentation', 'laboratory', 'therapeutic_class',
  'ppv_cents', 'hospital_price_cents', 'practiced_price_cents', 'reimbursement_rate',
  'is_generic', 'is_medicine', 'requires_prescription', 'stock', 'low_stock_threshold',
  'image_thumb', 'has_image', 'source', 'source_ref', 'composition', 'atc_code', 'market_status',
  'tableau', 'product_nature', 'is_reimbursable', 'notice_url', 'created_at', 'updated_at'
]

/** `select` à passer à find('products') pour une liste ; undefined = toutes les colonnes. */
export function productListSelect(database = db) {
  return database?.engine === 'supabase' ? PRODUCT_LIST_COLUMNS.join(',') : undefined
}

const isRemote = url => /^https?:\/\//i.test(String(url || ''))

/** Le produit a-t-il une photo (même si la liste ne l'a pas chargée) ? */
export function hasImage(p) {
  return Boolean(p && (p.image_thumb || p.image_url || p.has_image === true || p.has_image === 1))
}

/**
 * Open Food Facts publie chaque photo en plusieurs tailles (…front_fr.4.400.jpg) :
 * on demande la petite pour une miniature. Toute autre adresse est rendue telle quelle.
 */
export function sizedRemoteUrl(url, size) {
  const s = String(url || '')
  if (!/^https:\/\/images\.openfoodfacts\.org\//.test(s)) return s
  return s.replace(/\.(\d+|full)\.jpg$/, `.${size}.jpg`)
}

/** Source de la miniature à afficher, sans requête supplémentaire ; null si inconnue. */
export function thumbSource(p) {
  if (!p) return null
  if (p.image_thumb) return isRemote(p.image_thumb) ? sizedRemoteUrl(p.image_thumb, 200) : p.image_thumb
  if (p.image_url) return isRemote(p.image_url) ? sizedRemoteUrl(p.image_url, 200) : p.image_url
  return null
}

// Photos complètes déjà lues (identifiant → source), limitées aux plus récentes.
const fullCache = new Map()
const pending = new Map()
const CACHE_LIMIT = 40

function remember(id, src) {
  fullCache.delete(id)
  fullCache.set(id, src)
  while (fullCache.size > CACHE_LIMIT) fullCache.delete(fullCache.keys().next().value)
}

/** Oublie la photo complète mémorisée (après modification de la fiche). */
export function forgetFullImage(id) {
  fullCache.delete(id)
}

/**
 * Photo complète d'un produit : déjà présente sur la ligne (base locale), en cache,
 * ou lue une seule fois au serveur (colonne image_url de ce seul produit).
 */
export async function loadFullImage(p, database = db) {
  if (!p) return null
  if (p.image_url) return isRemote(p.image_url) ? sizedRemoteUrl(p.image_url, 400) : p.image_url
  if (!hasImage(p) || !p.id) return null
  if (fullCache.has(p.id)) return fullCache.get(p.id)
  if (!pending.has(p.id)) {
    pending.set(p.id, (async () => {
      try {
        const rows = await database.find('products', { select: 'id,image_url', where: { id: p.id }, limit: 1 })
        const url = rows?.[0]?.image_url || null
        const src = url && isRemote(url) ? sizedRemoteUrl(url, 400) : url
        if (src) remember(p.id, src)
        return src
      } finally {
        pending.delete(p.id)
      }
    })())
  }
  return pending.get(p.id)
}

/**
 * Pastille « vignette » de la boîte : le PPV s'il est connu, sinon le prix de vente.
 * Rien n'est affiché sans prix (on n'invente pas de montant).
 * @returns {{ kind: 'ppv'|'price', amount: number }|null} montant en DH
 */
export function vignetteOf(p) {
  if (!p) return null
  const ppv = Number(p.ppv_cents)
  if (Number.isFinite(ppv) && ppv > 0) return { kind: 'ppv', amount: ppv / 100 }
  const price = Number(p.price)
  if (Number.isFinite(price) && price > 0) return { kind: 'price', amount: price }
  return null
}

/**
 * Champs photo à enregistrer avec la fiche. Une photo en ligne sert de miniature ;
 * une photo retirée emporte sa miniature ; une photo changée sans miniature fournie
 * n'en garde pas une ancienne.
 */
export function imageFieldsForSave(value, original = {}) {
  const out = { ...value }
  delete out.has_image // colonne calculée par le serveur
  if (!('image_url' in out)) {
    if ('image_thumb' in out && out.image_thumb === original.image_thumb) delete out.image_thumb
    return out
  }
  const url = out.image_url || null
  out.image_url = url
  if (!url) out.image_thumb = null
  else if (isRemote(url)) out.image_thumb = url.length <= 2000 ? url : null
  else if (url !== original.image_url && out.image_thumb === original.image_thumb) out.image_thumb = null
  if (out.image_thumb && out.image_thumb.length > MAX_THUMB_LENGTH) out.image_thumb = null
  return out
}

// ---------------------------------------------------------------------------
// Préparation d'une photo prise ou choisie : photo complète + miniature.
// ---------------------------------------------------------------------------

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { /* format non pris en charge : <img> */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

function draw(source, max) {
  const w = source.width
  const h = source.height
  const scale = Math.min(1, max / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  // Fond blanc : une photo détourée (PNG) reste lisible une fois en JPEG.
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** WebP si le navigateur sait l'écrire (≈ 30 % plus léger), sinon JPEG. */
function encode(canvas, quality) {
  const webp = canvas.toDataURL('image/webp', quality)
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', quality)
}

/**
 * @param {File|Blob} file photo choisie ou prise
 * @returns {Promise<{ full: string, thumb: string }>} data URLs
 */
export async function makeProductImages(file) {
  const source = await decode(file)
  try {
    const full = draw(source, FULL_SIZE)
    // La miniature est tirée de la photo réduite : deux réductions successives restent nettes.
    const small = draw(full, THUMB_SIZE)
    let thumb = encode(small, 0.72)
    if (thumb.length > MAX_THUMB_LENGTH) thumb = encode(draw(full, 128), 0.6)
    return { full: encode(full, 0.82), thumb: thumb.length <= MAX_THUMB_LENGTH ? thumb : null }
  } finally {
    source.close?.()
  }
}
