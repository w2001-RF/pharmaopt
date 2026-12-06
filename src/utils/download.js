const BOM = String.fromCharCode(0xfeff)
const CRLF = String.fromCharCode(13, 10)

/** Déclenche le téléchargement d'un contenu (texte ou octets) dans le navigateur. */
export function downloadFile(content, fileName, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function csvCell(value, delimiter) {
  const text = value === null || value === undefined ? '' : String(value)
  return /["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * CSV lisible par Excel en français : séparateur « ; », BOM UTF-8 (accents et arabe),
 * fins de ligne CRLF.
 */
export function rowsToCsv(rows, { delimiter = ';' } = {}) {
  if (!rows.length) return BOM
  const headers = Object.keys(rows[0])
  const lines = [headers, ...rows.map(row => headers.map(header => row[header]))]
  return BOM + lines.map(cells => cells.map(cell => csvCell(cell, delimiter)).join(delimiter)).join(CRLF) + CRLF
}

/** Horodatage pour les noms de fichiers : 2026-12-06_1830. */
export function fileStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`
}
