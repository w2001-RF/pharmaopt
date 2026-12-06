import { ImportError } from './ImportError.js'

const BOM = String.fromCharCode(0xfeff)
const LF = String.fromCharCode(10)
const CR = String.fromCharCode(13)

/** Séparateur probable : « ; » (Excel en français, la virgule étant décimale) ou « , ». */
export function detectDelimiter(text) {
  let semicolons = 0
  let commas = 0
  let quoted = false
  for (const character of text) {
    if (!quoted && (character === LF || character === CR)) break
    if (character === '"') quoted = !quoted
    else if (!quoted && character === ';') semicolons++
    else if (!quoted && character === ',') commas++
  }
  return semicolons > commas ? ';' : ','
}

/**
 * Analyse CSV en conservant le numéro de ligne (1 = première ligne du fichier) de chaque
 * enregistrement. Les lignes vides sont ignorées sans décaler la numérotation.
 * @returns {Array<{ cells: string[], line: number }>}
 */
export function parseCsvRecords(text, { delimiter } = {}) {
  const source = text.startsWith(BOM) ? text.slice(1) : text
  const separator = delimiter || detectDelimiter(source)
  const records = []
  let row = []
  let value = ''
  let quoted = false
  let line = 1
  let rowStart = 1

  for (let index = 0; index < source.length; index++) {
    const character = source[index]
    const next = source[index + 1]
    if (character === '"' && quoted && next === '"') { value += '"'; index++; continue }
    if (character === '"') { quoted = !quoted; continue }
    if (character === separator && !quoted) { row.push(value.trim()); value = ''; continue }
    if ((character === LF || character === CR) && !quoted) {
      if (character === CR && next === LF) index++
      row.push(value.trim()); value = ''
      if (row.some(cell => cell)) records.push({ cells: row, line: rowStart })
      row = []
      line++
      rowStart = line
      continue
    }
    if (character === LF) line++
    value += character
  }
  if (quoted) throw new ImportError('CSV invalide : guillemet non fermé')
  row.push(value.trim())
  if (row.some(cell => cell)) records.push({ cells: row, line: rowStart })
  return records
}

function parseCsv(text) {
  return parseCsvRecords(text).map(record => record.cells)
}

export const csvImporter = {
  id: 'csv',
  label: 'CSV',
  extensions: ['.csv'],
  async parse(file) {
    if (file.size > 10 * 1024 * 1024) throw new ImportError('Fichier trop volumineux. La taille maximale est de 10 Mo.')
    const rows = parseCsv(await file.text())
    if (!rows.length) return []
    const headers = rows.shift().map(header => header.toLowerCase().replace(/[^a-z0-9]+/g, '_'))
    return rows.map(row => Object.fromEntries(headers.map((header, index) => [header, row[index] || ''])))
  }
}
