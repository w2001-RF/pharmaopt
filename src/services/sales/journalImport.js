/**
 * Lecture des fichiers d'import historique du journal (CSV, XLSX).
 *
 * Contrairement à l'import catalogue hérité, les en-têtes sont conservés tels quels
 * (accents, arabe) et chaque ligne garde son numéro dans le fichier, utilisé comme
 * référence source quand le carnet n'en fournit pas.
 */
import { parseCsvRecords } from '../imports/csvImporter.js'
import { ImportError } from '../imports/ImportError.js'

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024

/** UTF-8 si valide, sinon Windows-1252 (CSV Excel « séparateur point-virgule »). */
export function decodeText(buffer) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'utf-8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buffer), encoding: 'windows-1252' }
  }
}

/** Empreinte SHA-256 (hex) du fichier : un même fichier ne peut pas être importé deux fois. */
export async function sha256Hex(buffer) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** CSV → { rows: objets indexés par en-tête brut, lines: numéro de ligne de chaque objet }. */
export function csvTextToRows(text) {
  const records = parseCsvRecords(text)
  if (!records.length) return { rows: [], lines: [] }
  const [header, ...data] = records
  const headers = header.cells.map(cell => cell.trim())
  return {
    rows: data.map(record => Object.fromEntries(headers.map((name, index) => [name, record.cells[index] ?? '']))),
    lines: data.map(record => record.line)
  }
}

/**
 * Lit un fichier choisi par l'utilisateur.
 * @returns {Promise<{ rows: object[], lines: number[], hash: string, encoding: string|null }>}
 */
export async function readJournalFile(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new ImportError('Fichier trop volumineux. La taille maximale est de 10 Mo.')
  const extension = file.name.split('.').pop().toLowerCase()
  const buffer = await file.arrayBuffer()
  const hash = await sha256Hex(buffer)

  if (extension === 'csv' || extension === 'txt') {
    const { text, encoding } = decodeText(buffer)
    return { ...csvTextToRows(text), hash, encoding }
  }
  if (extension === 'xlsx' || extension === 'xls') {
    const XLSX = await import('xlsx')
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
    const sheet = workbook.Sheets[workbook.SheetNames[0]]
    // raw: false → les cellules sont lues comme affichées (« 12,50 », « 01/12/2026 »)
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false, dateNF: 'dd/mm/yyyy' })
    // __rowNum__ (0-based) est ajouté par SheetJS sur chaque objet
    const lines = rows.map((row, index) => (Number.isInteger(row.__rowNum__) ? row.__rowNum__ + 1 : index + 2))
    return { rows, lines, hash, encoding: null }
  }
  throw new ImportError(`Format non supporté : .${extension} (CSV ou Excel attendu)`)
}
