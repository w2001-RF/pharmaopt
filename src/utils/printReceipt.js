/**
 * Imprime uniquement le ticket (.receipt-print) : la classe posée sur <html> active les
 * règles @media print de style.css (largeur 72 mm, imprimante thermique 80 mm).
 */
export function printReceipt() {
  if (typeof window === 'undefined' || typeof window.print !== 'function') return false
  const root = document.documentElement
  root.classList.add('printing-receipt')
  const done = () => {
    root.classList.remove('printing-receipt')
    window.removeEventListener('afterprint', done)
  }
  window.addEventListener('afterprint', done)
  window.print()
  // Certains navigateurs n'émettent pas afterprint : on nettoie quand même.
  setTimeout(done, 1000)
  return true
}
