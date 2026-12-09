/**
 * Lecture d'un bon de livraison de grossiste à partir du texte reconnu sur une photo
 * (OCR fait dans le navigateur). Rien n'est deviné : une valeur illisible reste vide et
 * chaque ligne est contrôlée (quantité × prix pharmacien = montant ; totaux par famille).
 *
 * Format visé (Kénipharma et grossistes au même gabarit) :
 *   QTE  DÉSIGNATION                      P.U PUBLIC  P.U PPH  MONTANT  F.T  TV  DDP  CODE P.
 *   1    FLAGYL ^^500MG BT 20COMP           46.50      30.74    30.74   41   0   --   0001299
 *   GF 041 : 141.88
 */

const NUMBER = '(\\d{1,4}[.,]\\d{2})'
// Qté (précédée parfois d'une coche manuscrite lue « x », « a », « & »…), désignation,
// PPV, PPH, montant, famille, TVA, puis code produit (6 ou 7 chiffres).
const LINE_RE = new RegExp(
  `^\\W*[a-zA-Z&]?\\W*(\\d{1,3})\\s+(.+?)\\s+${NUMBER}\\s+${NUMBER}\\s+${NUMBER}\\s+(\\d{1,2})\\s+(\\d{1,2})\\s*[-–—.:]*\\s*(\\d{6,7})\\b`
)
const toCents = s => Math.round(Number(String(s).replace(',', '.')) * 100)

/** Corrige les confusions courantes de l'OCR dans les zones de chiffres. */
function fixDigits(line) {
  return line
    .replace(/(?<=\d)[oO](?=\d)|(?<=\s)[oO](?=\d)|(?<=\d[.,]\d)[oO]\b|(?<=\d[.,])[oO](?=\d)/g, '0')
    .replace(/(?<=\d)[lI|](?=\d)/g, '1')
    .replace(/(\d)\s+([.,])\s*(\d{2})\b/g, '$1$2$3')
}

/**
 * @param {string} text  texte de l'OCR (une ligne du bon par ligne de texte)
 * @returns {{ supplier: string|null, ref: string|null, date: string|null, lines: object[], totals: Record<string, number>, unread: string[] }}
 */
export function parseDeliveryNoteText(text) {
  const rows = String(text ?? '').split(/\r?\n/).map(r => r.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const lines = []
  const unread = []
  const totals = {}
  let ref = null
  let date = null
  let supplier = null
  for (const row of rows) {
    if (!supplier && /k[ée]nipharma/i.test(row)) supplier = 'Kénipharma'
    const total = /\bGF\s*0?(\d{2,3})\s*[:;.]?\s*(\d{1,5}[.,]\d{2})/i.exec(row)
    if (total) { totals[total[1].padStart(3, '0')] = toCents(total[2]); continue }
    const m = LINE_RE.exec(fixDigits(row))
    if (m) {
      lines.push({
        qty: Number(m[1]),
        // Les « ^^ » du grossiste sont souvent lus comme des guillemets : on les retire.
        label: m[2].replace(/[\^*"“”«»]+/g, ' ').replace(/\s+/g, ' ').trim(),
        ppv_cents: toCents(m[3]),
        pph_cents: toCents(m[4]),
        amount_cents: toCents(m[5]),
        ft: m[6].padStart(3, '0'),
        tva: Number(m[7]),
        supplier_code: m[8].padStart(7, '0')
      })
      continue
    }
    // Numéro de BL : 10 chiffres commençant par l'année (26…), date JJ/MM/AA.
    if (!ref) {
      const r = /\b(2\d{9})\b/.exec(row)
      if (r) ref = r[1]
    }
    if (!date) {
      const d = /\b(\d{2})\/(\d{2})\/(\d{2,4})\b/.exec(row)
      if (d) {
        const year = d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3])
        const iso = `${year}-${d[2]}-${d[1]}`
        if (!Number.isNaN(new Date(`${iso}T00:00:00Z`).getTime()) && Number(d[2]) <= 12 && Number(d[1]) <= 31) date = iso
      }
    }
    // Ligne qui ressemble à un article mais n'a pas été comprise : à relire.
    if (/\d+[.,]\d{2}.*\d+[.,]\d{2}/.test(row) && !/GF|TOTAL|NET/i.test(row)) unread.push(row)
  }
  return { supplier, ref, date, lines: mergeDuplicates(lines), totals, unread }
}

// Une même ligne lue sur deux photos qui se chevauchent n'est gardée qu'une fois.
function mergeDuplicates(lines) {
  const seen = new Set()
  return lines.filter(l => {
    const key = [l.supplier_code, l.qty, l.amount_cents].join('|')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Contrôles : chaque ligne (qté × PPH = montant) et chaque total de famille (« GF »).
 * Le grossiste arrondit ses prix unitaires : un écart de 3 centimes par total est toléré.
 */
export function checkDeliveryNote(note, { tolerance = 3 } = {}) {
  const lineErrors = note.lines
    .map((l, index) => ({ index, expected: l.qty * l.pph_cents, read: l.amount_cents }))
    .filter(c => Math.abs(c.expected - c.read) > 1)
  const groups = {}
  for (const l of note.lines) groups[l.ft] = (groups[l.ft] || 0) + l.amount_cents
  const totals = Object.entries(note.totals || {}).map(([ft, printed]) => ({
    ft, printed, computed: groups[ft] || 0, ok: Math.abs((groups[ft] || 0) - printed) <= tolerance
  }))
  const missingGroups = Object.keys(groups).filter(ft => !(ft in (note.totals || {})))
  return {
    lineErrors,
    totals,
    missingGroups,
    ok: lineErrors.length === 0 && totals.length > 0 && totals.every(t => t.ok) && missingGroups.length === 0 && !(note.unread || []).length
  }
}
