import { describe, expect, it } from 'vitest'
import { decodeText, csvTextToRows } from './journalImport.js'
import { detectDelimiter } from '../imports/csvImporter.js'
import { planImport } from './salesEntries.js'

const NL = String.fromCharCode(10)
const CRLF = String.fromCharCode(13, 10)

describe('journal import files', () => {
  it('detects the French Excel semicolon separator', () => {
    expect(detectDelimiter(`date;libellé;prix${NL}01/12/2026;Doliprane;25,50`)).toBe(';')
    expect(detectDelimiter(`date,label,price${NL}2026-12-01,Doliprane,"25,50"`)).toBe(',')
  })

  it('keeps accented and Arabic headers and real line numbers', () => {
    const text = String.fromCharCode(0xfeff) + ['Date;Libellé;Prix;الكمية', '01/12/2026;Doliprane;25,50;', '', '02/12/2026;دواء;12;2'].join(CRLF)
    const { rows, lines } = csvTextToRows(text)
    expect(rows).toEqual([
      { Date: '01/12/2026', 'Libellé': 'Doliprane', Prix: '25,50', 'الكمية': '' },
      { Date: '02/12/2026', 'Libellé': 'دواء', Prix: '12', 'الكمية': '2' }
    ])
    expect(lines).toEqual([2, 4])

    const { valid } = planImport(rows, { userId: 'u', batchId: 'b', fileName: 'carnet.csv', lines, now: new Date('2026-12-06T12:00:00') })
    expect(valid.map(entry => [entry.label, entry.price_cents, entry.quantity, entry.sale_date, entry.source_ref])).toEqual([
      ['Doliprane', 2550, null, '2026-12-01', 'carnet.csv #2'],
      ['دواء', 1200, 2, '2026-12-02', 'carnet.csv #4']
    ])
  })

  it('falls back to Windows-1252 for non-UTF-8 files', () => {
    const latin1 = new Uint8Array([0x4c, 0x69, 0x62, 0x65, 0x6c, 0x6c, 0xe9]) // « Libellé » en Windows-1252
    expect(decodeText(latin1)).toEqual({ text: 'Libellé', encoding: 'windows-1252' })
    expect(decodeText(new TextEncoder().encode('دواء')).encoding).toBe('utf-8')
  })
})
