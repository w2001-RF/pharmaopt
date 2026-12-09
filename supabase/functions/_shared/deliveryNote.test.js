import { describe, expect, it } from 'vitest'
import { checkDeliveryNote, parseDeliveryNoteText } from './deliveryNote.js'
import { isValidBarcode, offProductToProposal } from './openFoodFacts.js'

// Texte tel que l'OCR le rend : coches manuscrites, « o » pour « 0 », espaces en trop.
const OCR = `Kénipharma Grossisterie Pharmaceutique
BON DE LIVRAISON / FACTURE
0327 2612047055 C
08/12/26 2612047055 1/1
x1 AKINDEX ^^ AD SIROP 5% FL 29.40 19.45 19.45 41 0 -- 0003048
a1 BUCCOTHYMOL ^^ B.BOU FL 17.60 11.67 11.67 41 0 -- 0000867
1 FLAGYL ^^500MG BT 20COMP 46.5o 30.74 30.74 41 0 -- 0001299
1 PEVAGINE ^^CR CREME 1% TB 29.50 19.51 19.51 41 0 -- 0001899
1 ZAMOX ^^ 1G/12 SACH 1G BT 12 91.60 60.52 60.52 41 0 -- 0005983
GF 041 : 141.88`

describe('parseDeliveryNoteText', () => {
  const note = parseDeliveryNoteText(OCR)
  it('reads the header without inventing anything', () => {
    expect(note).toMatchObject({ supplier: 'Kénipharma', ref: '2612047055', date: '2026-12-08', totals: { '041': 14188 }, unread: [] })
  })
  it('reads every line, despite handwritten ticks and OCR confusions', () => {
    expect(note.lines).toHaveLength(5)
    expect(note.lines[2]).toEqual({ qty: 1, label: 'FLAGYL 500MG BT 20COMP', ppv_cents: 4650, pph_cents: 3074, amount_cents: 3074, ft: '041', tva: 0, supplier_code: '0001299' })
  })
  it('drops the wholesaler marks that the OCR reads as quotes', () => {
    const quoted = parseDeliveryNoteText('1 AKINDEX ”” AD SIROP 5% FL 29.40 19.45 19.45 41 0 -- 0003048\n1 PEVAGINE "CR CREME 1% TB 29.50 19.51 19.51 41 0 -- 0001899')
    expect(quoted.lines.map(l => l.label)).toEqual(['AKINDEX AD SIROP 5% FL', 'PEVAGINE CR CREME 1% TB'])
  })
  it('checks lines and totals, tolerating the wholesaler rounding', () => {
    expect(checkDeliveryNote(note)).toMatchObject({ ok: true, lineErrors: [], totals: [{ ft: '041', printed: 14188, computed: 14189, ok: true }] })
  })
  it('flags a misread amount and a line it could not understand', () => {
    const bad = parseDeliveryNoteText(OCR.replace('60.52 41', '66.52 41') + '\n1 ILLISIBLE 12.30 8.10')
    const check = checkDeliveryNote(bad)
    expect(check.ok).toBe(false)
    expect(check.lineErrors).toEqual([{ index: 4, expected: 6052, read: 6652 }])
    expect(bad.unread).toEqual(['1 ILLISIBLE 12.30 8.10'])
  })
  it('keeps a line once when two overlapping photos show it', () => {
    expect(parseDeliveryNoteText(`${OCR}\n${OCR}`).lines).toHaveLength(5)
  })
})

describe('Open Food Facts', () => {
  it('accepts only barcodes with a valid check digit', () => {
    expect(isValidBarcode('3017620422003')).toBe(true)
    expect(isValidBarcode('3017620422004')).toBe(false)
    expect(isValidBarcode('12345')).toBe(false)
  })
  it('turns a found product into a proposed sheet without price or stock', () => {
    const proposal = offProductToProposal('3017620422003', {
      status: 1, product: { product_name_fr: 'Lait de croissance', brands: 'Nestlé, NAN', quantity: '400 g', image_front_url: 'https://images.openfoodfacts.org/x.jpg' }
    })
    expect(proposal).toMatchObject({
      kind: 'new_product', source: 'openfoodfacts', source_ref: 'off:3017620422003',
      page_url: 'https://ma.openfoodfacts.org/mountaj/3017620422003',
      product_data: { name: 'NESTLÉ LAIT DE CROISSANCE — 400 G', barcode: '3017620422003', presentation: '400 g' }
    })
    expect(proposal.product_data).not.toHaveProperty('price')
    expect(proposal.product_data).not.toHaveProperty('stock')
    expect(offProductToProposal('3017620422003', { status: 0 })).toBeNull()
  })
})
