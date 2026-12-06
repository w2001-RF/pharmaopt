import { describe, expect, it } from 'vitest'
import { messages, supportedLocales } from './index.js'

function keys(obj, prefix = '') {
  return Object.entries(obj).flatMap(([key, value]) =>
    value && typeof value === 'object' ? keys(value, `${prefix}${key}.`) : [`${prefix}${key}`]
  )
}

describe('i18n', () => {
  it('only exposes French and Arabic', () => {
    expect(supportedLocales).toEqual(['fr', 'ar'])
  })

  it('has every French key translated in Arabic', () => {
    const ar = new Set(keys(messages.ar))
    expect(keys(messages.fr).filter(key => !ar.has(key))).toEqual([])
  })

  it('no longer shows the School Store brand', () => {
    for (const locale of Object.keys(messages)) {
      expect(messages[locale].brand.name).toBe('PharmaOpt')
    }
  })
})
