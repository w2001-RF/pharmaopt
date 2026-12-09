import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ammpsProposals, deliveryLineFeatures, doseTokens, matchDeliveryLine } from './catalogMatch.js'

const fixture = JSON.parse(readFileSync(path.resolve(process.cwd(), 'supabase/functions/_shared/fixtures/delivery-lines.json'), 'utf8'))

describe('deliveryLineFeatures', () => {
  it('reads dose, box size, form and audience from wholesaler abbreviations', () => {
    expect(deliveryLineFeatures('FLAGYL ^^500MG BT 20COMP')).toMatchObject({ brand: ['FLAGYL'], doses: ['500MG'], counts: [20], form: 'ORAL_SOLIDE' })
    expect(deliveryLineFeatures('ZAMOX ^^ 1G/12 SACH 1G BT 12')).toMatchObject({ doses: ['1000MG'], counts: [12] })
    expect(deliveryLineFeatures('BRONCHATHIOL ^^ENF SIROP 2%').qualifiers).toEqual(['ENFANT'])
    expect(deliveryLineFeatures('PONSTYL CP COMP 500MG BT 20').brand).toEqual(['PONSTYL'])
  })
  it('normalises micrograms and shared units', () => {
    expect(doseTokens('VENTOLINE 100 µG')).toEqual(['100UG'])
    expect(doseTokens('MIGRALGINE GELU 400/20MG')).toEqual(['400MG', '20MG'])
  })
})

describe('matchDeliveryLine on 43 real delivery lines', () => {
  const results = fixture.lines.map(line => ({ line, result: matchDeliveryLine(line, fixture.products) }))

  it('never picks a wrong product on its own', () => {
    const wrong = results.filter(({ line, result }) => result.status === 'matched' && result.candidates[0].name !== line.expected)
    expect(wrong).toEqual([])
  })
  it('matches most lines and leaves real doubts to the manager', () => {
    const counts = results.reduce((acc, { result }) => ({ ...acc, [result.status]: (acc[result.status] || 0) + 1 }), {})
    expect(counts.matched).toBeGreaterThanOrEqual(36)
    // Produits absents du catalogue : jamais rapprochés d'autre chose.
    for (const { line, result } of results.filter(r => r.line.expected === null)) {
      expect(result.status, line.label).toBe('unmatched')
    }
    // Un prix très différent (SEPCEN 210,00 → 74,80) est toujours soumis au responsable.
    const sepcen = results.find(r => r.line.label.startsWith('SEPCEN')).result
    expect(sepcen.status).toBe('to_confirm')
    expect(sepcen.candidates[0].reasons).toContain('prix très différent')
  })
  it('uses a supplier code already known from previous deliveries first', () => {
    const product = fixture.products.find(p => p.name.startsWith('PONSTYL 500 MG — 1 BOITE 20'))
    const result = matchDeliveryLine({ label: 'PONSTYL ??', supplier_code: '0001545' }, fixture.products, new Map([['0001545', product.id]]))
    expect(result).toMatchObject({ status: 'matched', via: 'supplier_code', product_id: product.id })
  })
})

describe('ammpsProposals', () => {
  const products = [
    { id: 'a', name: 'DOLIPRANE 1 G — 1 BOITE 10 COMPRIME', dosage: '1 G', presentation: '1 BOITE 10 COMPRIME', dosage_form: 'COMPRIME', ppv_cents: 1400 },
    { id: 'b', name: 'FLAGYL 500 MG — 1 BOITE 20 COMPRIME', dosage: '500 MG', presentation: '1 BOITE 20 COMPRIME', dosage_form: 'COMPRIME', ppv_cents: 4650 },
    { id: 'c', name: 'ANCIEN', source_ref: 'ammps:77', ppv_cents: 1000 }
  ]
  const entry = (id, name, dosage, presentation, ppv, status = 'Commercialisé') =>
    ({ ammps_id: id, name, dosage, form: 'COMPRIME', presentation, ppv_cents: ppv, hospital_price_cents: null, status_label: status })

  it('proposes changed prices only, and new marketed products', () => {
    const out = ammpsProposals(products, [
      entry('1', 'DOLIPRANE', '1 G', 'BOITE DE 10 COMPRIME', 1310),
      entry('2', 'FLAGYL', '500 MG', 'BOITE DE 20 COMPRIME', 4650),
      entry('77', 'LIE PAR REFERENCE', '5 MG', 'BOITE DE 30', 1100),
      entry('3', 'NOUVEAU', '10 MG', 'BOITE DE 30 COMPRIME', 2500),
      entry('4', 'RETIRE', '10 MG', 'BOITE DE 30 COMPRIME', 2500, 'Non commercialisé')
    ])
    expect(out.prices.map(p => [p.product_id, p.ppv_cents])).toEqual([['a', 1310], ['c', 1100]])
    expect(out.unchanged).toBe(1)
    expect(out.newProducts.map(p => p.source_ref)).toEqual(['ammps:3'])
  })
})
