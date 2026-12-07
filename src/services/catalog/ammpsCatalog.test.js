// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  ammpsMatchKey, ammpsPriceToCents, ammpsStatus, ammpsToProduct, ammpsUpdate, cnopsMatchKey,
  formFamily, matchAmmps, normalizeBrand, normalizeDosage, packKey, parseAmmpsPage
} from './ammpsCatalog.js'

const page = readFileSync(path.resolve(process.cwd(), 'src/services/catalog/__fixtures__/ammps-page.html'), 'utf8')

describe('parseAmmpsPage (real page, search "DOLIPRANE", 3 results)', () => {
  const entries = parseAmmpsPage(page)

  it('reads one entry per result with every field', () => {
    expect(entries.length).toBe(3)
    expect(entries[0]).toMatchObject({
      ammps_id: '543',
      name: 'CODOLIPRANE',
      substance: 'PARACETAMOL / CODEINE',
      epi: 'BOTTU',
      dosage: '400 MG / 20 MG',
      form: 'COMPRIME SECABLE',
      presentation: 'BOITE DE 16',
      status_label: 'Commercialisé',
      ppv_cents: 2080,
      hospital_price_cents: 1300
    })
  })
})

describe('normalisation', () => {
  it('reads prices and statuses', () => {
    expect([ammpsPriceToCents('20,80 DH'), ammpsPriceToCents('1 500,00 DH'), ammpsPriceToCents('SANS PPV')]).toEqual([2080, 150000, null])
    expect([ammpsStatus('Commercialisé'), ammpsStatus('Non commercialisé'), ammpsStatus('Retiré'), ammpsStatus('')]).toEqual(['marketed', 'not_marketed', 'withdrawn', null])
  })

  it('makes both sources comparable', () => {
    expect(normalizeDosage('400   MG  /  20   MG')).toBe(normalizeDosage('400 MG / 20 MG'))
    expect(normalizeDosage('2,5 MG')).toBe('2.5MG')
    expect(packKey('BOITE DE 16')).toBe(packKey('1 BOITE 16 COMPRIME'))
    expect(packKey('FLACON DE 60 ML')).toBe(packKey('1 FLACON 60 ML'))
    expect(formFamily('SACHET', 'BOITE DE 12')).toBe(formFamily('POUDRE POUR SOLUTION BUVABLE', '1 BOITE 12 SACHET'))
    expect(formFamily('SUPPOSITOIRE')).not.toBe(formFamily('COMPRIME SECABLE'))
    // Le NOM 2014 porte souvent le dosage, pas l'AMMPS.
    expect(normalizeBrand('ACNO 20 MG')).toBe(normalizeBrand('ACNO'))
    expect(normalizeBrand('AUGMENTIN 1 G/125 MG')).toBe('AUGMENTIN')
    expect(normalizeBrand('DOLIPRANE VITAMINE C')).toBe('DOLIPRANE VITAMINE C')
  })
})

describe('matchAmmps', () => {
  const cnops = (nom, dosage, forme, presentation) => ({ NOM: nom, FORME: forme, PRESENTATION: presentation, dosage })
  const local = [
    cnops('DOLIPRANE', '1 G', 'COMPRIME SECABLE', '1 BOITE 10 COMPRIME'),
    cnops('DOLIPRANE', '150 MG', 'POUDRE POUR SOLUTION BUVABLE', '1 BOITE 12 SACHET'),
    cnops('DOLIPRANE', '150 MG', 'SUPPOSITOIRE', '1 BOITE 10 SUPPOSITOIRE'),
    cnops('TWIN', '5 MG', 'COMPRIME', '1 BOITE 30 COMPRIME'),
    cnops('TWIN', '5 MG', 'COMPRIME PELLICULE', '1 BOITE 30 COMPRIME')
  ].map((row, i) => ({ key: cnopsMatchKey(row, row.dosage), product: { id: `p${i}` } }))
  const entry = (name, dosage, form, presentation, extra = {}) => ({ ammps_id: name + dosage + presentation, name, dosage, form, presentation, ppv_cents: 1310, hospital_price_cents: 820, status_label: 'Commercialisé', epi: 'BOTTU', ...extra })

  it('matches exact keys only, updates every barcode of the same product, keeps the rest unmatched', () => {
    const { matched, unmatched, ambiguous } = matchAmmps(local, [
      entry('DOLIPRANE', '1 G', 'COMPRIME SECABLE', 'BOITE DE 10'),
      entry('DOLIPRANE', '150 MG', 'SACHET', 'BOITE DE 12'),
      entry('DOLIPRANE', '150 MG', 'SUPPOSITOIRE', 'BOITE DE 10'),
      entry('DOLIPRANE', '1 G', 'COMPRIME EFFERVESCENT SECABLE', 'BOITE DE 8'),
      entry('TWIN', '5 MG', 'COMPRIME', 'BOITE DE 30')
    ])
    expect(matched.map(m => m.product.id)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
    expect(unmatched.map(e => e.presentation)).toEqual(['BOITE DE 8'])
    expect(ambiguous).toHaveLength(0)
  })

  it('matches without the form only when brand, dosage and pack point to one product on both sides', () => {
    const extra = [
      cnops('ABILIFY', '10 MG', 'COMPRIME', '1 BOITE 28 COMPRIME'),
      cnops('ZYX', '5 MG', 'COMPRIME', '1 BOITE 30 COMPRIME'),
      cnops('ZYX', '5 MG', 'SUPPOSITOIRE', '1 BOITE 30 SUPPOSITOIRE')
    ].map((row, i) => ({ key: cnopsMatchKey(row, row.dosage), product: { id: `x${i}` } }))
    const { matched, unmatched } = matchAmmps(extra, [
      entry('ABILIFY', '10 MG', '', 'BOITE DE 28'), // forme absente côté AMMPS
      entry('ZYX', '5 MG', '', 'BOITE DE 30') // 30 comprimés ou 30 suppositoires ? on ne devine pas
    ])
    expect(matched.map(m => m.product.id)).toEqual(['x0'])
    expect(unmatched.map(e => e.name)).toEqual(['ZYX'])
  })

  it('never matches when the AMMPS side is ambiguous', () => {
    const twice = entry('DOLIPRANE', '1 G', 'COMPRIME SECABLE', 'BOITE DE 10')
    const { matched, ambiguous } = matchAmmps(local, [twice, { ...twice, ammps_id: 'other' }])
    expect(matched).toHaveLength(0)
    expect(ambiguous).toHaveLength(2)
    expect(ammpsMatchKey(twice)).toBe(local[0].key)
  })
})

describe('conversion', () => {
  const e = { ammps_id: '564', name: 'DOLIPRANE', dosage: '1 G', form: 'COMPRIME SECABLE', presentation: 'BOITE DE 10', substance: 'PARACETAMOL', epi: 'BOTTU', status_label: 'Commercialisé', ppv_cents: 1310, hospital_price_cents: 820, rcp_url: null }

  it('updates prices and facts of a matched reference without inventing anything', () => {
    expect(ammpsUpdate(e)).toEqual({ laboratory: 'BOTTU', market_status: 'marketed', hospital_price_cents: 820, ppv_cents: 1310, price: 13.1, source: 'ammps' })
    expect(ammpsUpdate({ ...e, ppv_cents: null })).not.toHaveProperty('price')
  })

  it('creates a reference without barcode and with unknown stock', () => {
    expect(ammpsToProduct(e)).toMatchObject({ name: 'DOLIPRANE 1 G — BOITE DE 10', barcode: null, stock: null, price: 13.1, dci: 'PARACETAMOL', source: 'ammps', source_ref: 'ammps:564' })
    expect(ammpsToProduct({ ...e, ppv_cents: null })).toBeNull()
  })
})
