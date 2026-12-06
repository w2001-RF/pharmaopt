import { describe, expect, it } from 'vitest'
import { NBSP, parsePriceToCents, isValidPriceCents, centsToAmount, amountToCents, formatCents, sumCents } from './money.js'
import { formatMoney, formatDay } from './format.js'

describe('parsePriceToCents', () => {
  it.each([
    ['12,50', 1250],
    ['12.5', 1250],
    ['12', 1200],
    ['0,05', 5],
    ['1 250,00', 125000],
    ['12,50 DH', 1250],
    ['12 dh', 1200],
    ['١٢٫٥٠', 1250],
    [12.5, 1250],
    [0.1 + 0.2, 30]
  ])('parses %s', (input, expected) => {
    expect(parsePriceToCents(input)).toBe(expected)
  })

  it.each(['', '   ', 'abc', '-5', '12,345', '1,2,3', null, undefined, -1, NaN, 1.234])(
    'rejects %s', input => {
      expect(parsePriceToCents(input)).toBeNull()
    }
  )
})

describe('cents helpers', () => {
  it('validates strictly positive integers only', () => {
    expect(isValidPriceCents(1)).toBe(true)
    expect(isValidPriceCents(0)).toBe(false)
    expect(isValidPriceCents(-100)).toBe(false)
    expect(isValidPriceCents(12.5)).toBe(false)
    expect(isValidPriceCents(null)).toBe(false)
  })

  it('converts between cents and amounts without float drift', () => {
    expect(centsToAmount(1250)).toBe(12.5)
    expect(centsToAmount(null)).toBeNull()
    expect(amountToCents(19.99)).toBe(1999)
    expect(amountToCents(1.005)).toBe(100)
    expect(sumCents([10, 20, null, 30])).toBe(60)
  })

  it('formats cents as MAD with the DH symbol', () => {
    expect(formatCents(1250)).toBe(`12,50${NBSP}DH`)
    expect(formatCents(125000)).toMatch(/^1\s250,00\sDH$/u)
  })
})

describe('formatMoney', () => {
  it('formats MAD as « 12,50 DH »', () => {
    expect(formatMoney(12.5)).toBe(`12,50${NBSP}DH`)
  })

  it('respects the currency parameter', () => {
    expect(formatMoney(12.5, 'EUR')).toContain('€')
    expect(formatMoney(12.5, 'EUR')).not.toContain('DH')
  })

  it('treats missing amounts as zero', () => {
    expect(formatMoney(null)).toBe(`0,00${NBSP}DH`)
  })
})

describe('formatDay', () => {
  it('formats an ISO day without timezone shift', () => {
    expect(formatDay('2026-01-31')).toBe('31/01/2026')
    expect(formatDay('')).toBe('')
  })
})
