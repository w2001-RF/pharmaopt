import { describe, expect, it, vi } from 'vitest'

vi.mock('../database/index.js', () => ({ db: {} }))

const {
  PRODUCT_LIST_COLUMNS, forgetFullImage, hasImage, imageFieldsForSave, loadFullImage,
  productListSelect, sizedRemoteUrl, thumbSource, vignetteOf
} = await import('./productImage.js')

const OFF = 'https://images.openfoodfacts.org/images/products/301/762/042/2003/front_fr.4.400.jpg'

describe('productImage', () => {
  it('lists products without the full photo in Supabase mode only', () => {
    expect(productListSelect({ engine: 'supabase' })).toBe(PRODUCT_LIST_COLUMNS.join(','))
    expect(PRODUCT_LIST_COLUMNS).not.toContain('image_url')
    expect(PRODUCT_LIST_COLUMNS).toEqual(expect.arrayContaining(['image_thumb', 'has_image', 'ppv_cents', 'stock']))
    expect(productListSelect({ engine: null, isSynced: true })).toBeUndefined()
  })

  it('knows a product has a photo even when the list did not load it', () => {
    expect(hasImage({ has_image: true })).toBe(true)
    expect(hasImage({ image_thumb: 'data:image/webp;base64,AA' })).toBe(true)
    expect(hasImage({ image_url: 'data:image/jpeg;base64,AA' })).toBe(true)
    expect(hasImage({ has_image: false, image_thumb: null })).toBe(false)
    expect(hasImage(null)).toBe(false)
  })

  it('asks Open Food Facts for the small size, other addresses unchanged', () => {
    expect(sizedRemoteUrl(OFF, 200)).toMatch(/front_fr\.4\.200\.jpg$/)
    expect(sizedRemoteUrl(OFF.replace('.400.', '.full.'), 400)).toMatch(/front_fr\.4\.400\.jpg$/)
    expect(sizedRemoteUrl('https://exemple.ma/boite.png', 200)).toBe('https://exemple.ma/boite.png')
    expect(thumbSource({ image_thumb: OFF })).toMatch(/\.200\.jpg$/)
    expect(thumbSource({ image_thumb: 'data:x', image_url: 'data:y' })).toBe('data:x')
    expect(thumbSource({ image_url: 'data:y' })).toBe('data:y')
    expect(thumbSource({ has_image: true })).toBeNull()
  })

  it('shows the PPV on the vignette, else the sale price, never an invented amount', () => {
    expect(vignetteOf({ ppv_cents: 2550, price: 30 })).toEqual({ kind: 'ppv', amount: 25.5 })
    expect(vignetteOf({ ppv_cents: null, price: 12 })).toEqual({ kind: 'price', amount: 12 })
    expect(vignetteOf({ ppv_cents: null, price: 0 })).toBeNull()
  })

  it('keeps the thumbnail in step with the photo when saving', () => {
    // Liste Supabase : la photo n'a pas été lue, rien n'est renvoyé.
    expect(imageFieldsForSave({ name: 'A', image_thumb: 't', has_image: true }, { image_thumb: 't' })).toEqual({ name: 'A' })
    // Photo retirée : la miniature part avec elle.
    expect(imageFieldsForSave({ image_url: '', image_thumb: 't' }, { image_url: 'data:a', image_thumb: 't' })).toEqual({ image_url: null, image_thumb: null })
    // Photo en ligne : elle sert de miniature.
    expect(imageFieldsForSave({ image_url: OFF, image_thumb: null }, {})).toEqual({ image_url: OFF, image_thumb: OFF })
    // Nouvelle photo importée avec sa miniature.
    expect(imageFieldsForSave({ image_url: 'data:new', image_thumb: 'data:t2' }, { image_url: 'data:old', image_thumb: 'data:t1' }))
      .toEqual({ image_url: 'data:new', image_thumb: 'data:t2' })
    // Photo changée sans miniature : l'ancienne n'est pas gardée.
    expect(imageFieldsForSave({ image_url: 'data:new', image_thumb: 'data:t1' }, { image_url: 'data:old', image_thumb: 'data:t1' }))
      .toEqual({ image_url: 'data:new', image_thumb: null })
  })

  it('reads the full photo once, only for that product, and caches it', async () => {
    const database = { find: vi.fn().mockResolvedValue([{ id: 'p1', image_url: 'data:image/webp;base64,FULL' }]) }
    const p = { id: 'p1', has_image: true, image_thumb: 'data:thumb' }
    const [a, b] = await Promise.all([loadFullImage(p, database), loadFullImage(p, database)])
    expect(a).toBe('data:image/webp;base64,FULL')
    expect(b).toBe(a)
    expect(await loadFullImage(p, database)).toBe(a)
    expect(database.find).toHaveBeenCalledTimes(1)
    expect(database.find).toHaveBeenCalledWith('products', { select: 'id,image_url', where: { id: 'p1' }, limit: 1 })
    forgetFullImage('p1')
    await loadFullImage(p, database)
    expect(database.find).toHaveBeenCalledTimes(2)
    // Photo déjà sur la ligne (base locale) : aucune requête.
    expect(await loadFullImage({ id: 'p2', image_url: 'data:local' }, database)).toBe('data:local')
    expect(await loadFullImage({ id: 'p3', has_image: false }, database)).toBeNull()
    expect(database.find).toHaveBeenCalledTimes(2)
  })
})
