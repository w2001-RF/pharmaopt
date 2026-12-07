import { describe, expect, it } from 'vitest'
import { gtinFromGs1, hasValidGs1CheckDigit, normalizeScannedCode } from './scanCode.js'

const GS = String.fromCharCode(29)

describe('scanCode', () => {
  it('vérifie le chiffre de contrôle GS1', () => {
    expect(hasValidGs1CheckDigit('6118000040217')).toBe(true)
    expect(hasValidGs1CheckDigit('6118000040218')).toBe(false)
    expect(hasValidGs1CheckDigit('06118000040217')).toBe(true)
    expect(hasValidGs1CheckDigit('96385074')).toBe(true)
    expect(hasValidGs1CheckDigit('abc')).toBe(false)
  })

  it('garde un EAN-13 tel quel', () => {
    expect(normalizeScannedCode('6118000040217')).toBe('6118000040217')
    expect(normalizeScannedCode(' 6118000040217\n')).toBe('6118000040217')
  })

  it('ramène le DataMatrix GS1 au code-barres de la boîte', () => {
    expect(normalizeScannedCode(`0106118000040217172712311025A01${GS}21SN123`)).toBe('6118000040217')
    expect(normalizeScannedCode(']d20106118000040217172712311025A01')).toBe('6118000040217')
    expect(normalizeScannedCode('(01)06118000040217(17)271231(10)25A01')).toBe('6118000040217')
  })

  it('garde un GTIN-14 qui ne commence pas par 0', () => {
    expect(gtinFromGs1('0116118000040214')).toBe('16118000040214')
    expect(normalizeScannedCode('0116118000040214')).toBe('16118000040214')
  })

  it('ne touche pas aux autres codes', () => {
    expect(normalizeScannedCode('ABC-123')).toBe('ABC-123')
    expect(normalizeScannedCode('01ABC')).toBe('01ABC')
    expect(normalizeScannedCode('')).toBe('')
    expect(normalizeScannedCode(null)).toBe('')
  })
})
