import { normalizeSearchText } from '../sales/salesEntries.js'

/** Critères vides : aucun filtre. `flag` = 'any' | 'yes' | 'no' | 'unknown'. */
export function emptyProductFilters() {
  return { categoryId: '', priceMin: '', priceMax: '', lowStock: false, dosage: '', dci: '', reimbursable: 'any', generic: 'any' }
}

function amount(value) {
  if (value === '' || value === null || value === undefined) return null
  const n = Number(String(value).replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

function flagMatches(value, wanted) {
  if (wanted === 'any') return true
  const known = value === null || value === undefined ? null : Boolean(value)
  if (wanted === 'unknown') return known === null
  return known === (wanted === 'yes')
}

/** Nombre de critères actifs (pour le badge « Filtres (n) »). */
export function countActiveFilters(f) {
  const base = emptyProductFilters()
  return Object.keys(base).filter(key => String(f[key] ?? '').trim() !== String(base[key])).length
}

/**
 * Filtre une liste de produits.
 * @param {object[]} items
 * @param {ReturnType<typeof emptyProductFilters>} f
 * @param {{ isLowStock: (p: object) => boolean }} helpers
 */
export function filterProducts(items, f, { isLowStock }) {
  const min = amount(f.priceMin)
  const max = amount(f.priceMax)
  const dosage = normalizeSearchText(f.dosage || '').replace(/\s+/g, '')
  const dci = normalizeSearchText(f.dci || '')
  return items.filter(p => {
    if (f.categoryId === 'none' ? p.category_id : f.categoryId && p.category_id !== f.categoryId) return false
    const price = Number(p.price)
    if (min !== null && !(price >= min)) return false
    if (max !== null && !(price <= max)) return false
    if (f.lowStock && !isLowStock(p)) return false
    if (dosage && !normalizeSearchText(p.dosage || '').replace(/\s+/g, '').includes(dosage)) return false
    if (dci && !normalizeSearchText(p.dci || '').includes(dci)) return false
    if (!flagMatches(p.is_reimbursable, f.reimbursable)) return false
    if (!flagMatches(p.is_generic, f.generic)) return false
    return true
  })
}
