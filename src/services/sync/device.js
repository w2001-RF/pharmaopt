/**
 * Identité du poste (navigateur) et identifiants uniques.
 * Chaque poste a un identifiant stable, gardé dans le navigateur : il sert à tracer
 * l'origine des envois et à numéroter les factures sans collision entre postes.
 */
import { uuid } from '../../utils/uuid.js'

export const DEVICE_STORAGE_KEY = 'pharmaopt-device-id'

export function getDeviceId(storage = globalThis.localStorage) {
  try {
    let id = storage?.getItem(DEVICE_STORAGE_KEY)
    if (!id) {
      id = uuid()
      storage?.setItem(DEVICE_STORAGE_KEY, id)
    }
    return id
  } catch {
    return 'poste-inconnu'
  }
}

/** Code court du poste (4 caractères) : inclus dans les numéros de facture. */
export function deviceCode(id = getDeviceId()) {
  const code = String(id).replace(/[^0-9a-z]/gi, '').slice(0, 4).toUpperCase()
  return code.padEnd(4, '0')
}
