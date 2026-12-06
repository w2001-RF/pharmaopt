/**
 * UUID v4. `crypto.randomUUID` n'existe qu'en contexte sécurisé (https, localhost) ;
 * sur une adresse locale en http (ex. http://192.168.1.10:5173) on retombe sur
 * `crypto.getRandomValues`, disponible partout.
 */
export function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
