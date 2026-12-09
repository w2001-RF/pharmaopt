/**
 * Lecture des photos de bons de livraison dans le navigateur (tesseract.js, gratuit).
 * La photo ne quitte pas le poste : seul le texte reconnu, contrôlé par l'utilisateur,
 * est envoyé. Le moteur et la langue française sont chargés à la première utilisation.
 */
import { parseDeliveryNoteText } from '../../../supabase/functions/_shared/deliveryNote.js'

let workerPromise = null

async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js')
      const worker = await createWorker('fra', 1, {
        logger: m => { if (m.status === 'recognizing text') currentProgress?.(m.progress) }
      })
      // Garde les espaces entre colonnes : la ligne du bon reste lisible colonne par colonne.
      await worker.setParameters({ preserve_interword_spaces: '1' })
      return worker
    })().catch(error => { workerPromise = null; throw error })
  }
  currentProgress = onProgress
  return workerPromise
}
let currentProgress = null

/** Charge une image, la tourne (0/90/180/270°) et l'agrandit si elle est petite. */
export async function prepareImage(file, rotation = 0) {
  const bitmap = await createImageBitmap(file)
  const turn = ((rotation % 360) + 360) % 360
  const scale = Math.max(1, Math.min(2.5, 2400 / Math.max(bitmap.width, bitmap.height)))
  const w = Math.round(bitmap.width * scale)
  const h = Math.round(bitmap.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = turn % 180 ? h : w
  canvas.height = turn % 180 ? w : h
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((turn * Math.PI) / 180)
  ctx.filter = 'grayscale(1) contrast(1.4)'
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h)
  bitmap.close?.()
  return canvas
}

/**
 * Reconnaît le texte de plusieurs photos (pages ou parties d'un même bon).
 * @param {{ file: File, rotation: number }[]} photos
 * @param {(done: number) => void} onProgress  avancement global entre 0 et 1
 */
export async function readDeliveryNotePhotos(photos, onProgress = () => {}) {
  const texts = []
  for (let i = 0; i < photos.length; i++) {
    const worker = await getWorker(p => onProgress((i + p) / photos.length))
    const canvas = await prepareImage(photos[i].file, photos[i].rotation || 0)
    const { data } = await worker.recognize(canvas)
    texts.push(data.text || '')
    onProgress((i + 1) / photos.length)
  }
  return texts.join('\n')
}

/** Texte reconnu → en-tête et lignes du bon (les doublons entre photos sont fusionnés). */
export function parseNote(text) {
  return parseDeliveryNoteText(text)
}

export async function releaseOcr() {
  if (!workerPromise) return
  const worker = await workerPromise.catch(() => null)
  workerPromise = null
  await worker?.terminate()
}
