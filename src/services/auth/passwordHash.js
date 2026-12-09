/**
 * Empreinte de mot de passe gardée sur le poste pour se connecter sans Internet
 * (PBKDF2-SHA-256, sel aléatoire). Le mot de passe lui-même n'est jamais stocké.
 * Web Crypto n'existe qu'en contexte sécurisé (HTTPS ou localhost) : ailleurs,
 * la connexion hors ligne n'est pas proposée.
 */
const ITERATIONS = 150000
const PREFIX = 'pbkdf2'

const toHex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
const fromHex = hex => new Uint8Array(hex.match(/../g).map(h => parseInt(h, 16)))

export const canHashPasswords = () => !!globalThis.crypto?.subtle

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const bits = await derive(password, salt, ITERATIONS)
  return `${PREFIX}$${ITERATIONS}$${toHex(salt)}$${toHex(bits)}`
}

export const isPasswordHash = value => typeof value === 'string' && value.startsWith(`${PREFIX}$`)

export async function verifyPassword(password, stored) {
  if (!isPasswordHash(stored) || !canHashPasswords()) return false
  const [, iterations, salt, expected] = stored.split('$')
  const bits = toHex(await derive(password, fromHex(salt), Number(iterations)))
  // Comparaison à durée constante.
  let diff = bits.length ^ expected.length
  for (let i = 0; i < Math.min(bits.length, expected.length); i++) diff |= bits.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}
