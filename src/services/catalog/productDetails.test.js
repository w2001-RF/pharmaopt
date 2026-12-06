import { describe, expect, it } from 'vitest'
import { normalizeProductDetails, parseFlag, toProductForm } from './productDetails.js'

describe('normalizeProductDetails', () => {
  it('keeps empty fields unknown instead of inventing values', () => {
    const { value, error } = normalizeProductDetails({
      name: ' Doliprane ', stock: '', low_stock_threshold: '', ppv: '', atc_code: '', tableau: '',
      market_status: '', notice_url: '', is_reimbursable: '', reimbursement_rate: ''
    })
    expect(error).toBeNull()
    expect(value).toMatchObject({
      name: 'Doliprane', stock: null, low_stock_threshold: null, ppv_cents: null, atc_code: null,
      tableau: null, market_status: null, notice_url: null, is_reimbursable: null, reimbursement_rate: null
    })
    expect(value).not.toHaveProperty('ppv')
  })

  it('normalises the regulatory fields', () => {
    const { value, error } = normalizeProductDetails({
      atc_code: ' n02be01 ', tableau: 'a', market_status: 'marketed', ppv: '14,50', hospital_price: 8.7,
      reimbursement_rate: '70', is_reimbursable: null, notice_url: 'https://example.org/notice.pdf', stock: '0'
    })
    expect(error).toBeNull()
    expect(value).toMatchObject({
      atc_code: 'N02BE01', tableau: 'A', ppv_cents: 1450, hospital_price_cents: 870,
      reimbursement_rate: 70, is_reimbursable: true, stock: 0
    })
  })

  it.each([
    [{ atc_code: 'PARACETAMOL' }, 'atc'],
    [{ tableau: 'D' }, 'tableau'],
    [{ market_status: 'en vente' }, 'status'],
    [{ notice_url: 'javascript:alert(1)' }, 'noticeUrl'],
    [{ ppv: '-3' }, 'ppv'],
    [{ reimbursement_rate: '120' }, 'rate'],
    [{ stock: '2.5' }, 'stock']
  ])('rejects %o', (input, error) => {
    expect(normalizeProductDetails(input).error).toBe(error)
  })
})

describe('parseFlag / toProductForm', () => {
  it('reads yes / no / unknown in French, Arabic and numbers', () => {
    expect([parseFlag('Oui'), parseFlag('non'), parseFlag(1), parseFlag('نعم'), parseFlag(''), parseFlag('peut-être')])
      .toEqual([true, false, true, true, null, null])
  })

  it('shows stored prices in DH and SQLite 0/1 flags as booleans', () => {
    const form = toProductForm({ ppv_cents: 1400, hospital_price_cents: null, is_generic: 0, is_reimbursable: null })
    expect(form).toMatchObject({ ppv: 14, hospital_price: null, is_generic: false, is_reimbursable: null })
  })
})
