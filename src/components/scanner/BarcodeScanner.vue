<template>
  <div class="scanner-wrapper" data-testid="barcode-scanner">
    <div v-if="mode === 'idle'" class="scanner-placeholder">
      <div class="scanner-icon" aria-hidden="true">📷</div>
      <p>{{ $t('scanner.activate') }}</p>
      <div class="placeholder-actions">
        <button type="button" class="btn-primary" data-testid="scanner-start" @click="start">{{ $t('scanner.start') }}</button>
        <button type="button" class="btn-secondary" @click="pickPhoto">{{ $t('scanner.photo') }}</button>
        <button v-if="hardwareSupported" type="button" class="btn-secondary" @click="startHardware">
          🔌 {{ $t('scanner.useDatalogic', 'Use Datalogic Scanner') }}
        </button>
      </div>
    </div>

    <div v-else-if="mode === 'error'" class="scanner-error" role="alert">
      <p>⚠️ {{ errorMsg }}</p>
      <div class="placeholder-actions">
        <button type="button" class="btn-primary" @click="start">{{ $t('scanner.retry') }}</button>
        <button type="button" class="btn-secondary" @click="pickPhoto">{{ $t('scanner.photo') }}</button>
      </div>
    </div>

    <!-- Le flux vidéo garde ses proportions (pas de bandes ni de recadrage) : la zone lue
         par html5-qrcode correspond alors exactement au cadre affiché. -->
    <div v-show="mode === 'starting' || mode === 'scanning'" class="scanner-active">
      <div class="scanner-video-container">
        <div :id="elementId" class="scanner-video"></div>
        <p v-if="mode === 'starting'" class="scanner-starting">{{ $t('scanner.starting') }}</p>
      </div>
      <p class="scanner-tip">{{ $t('scanner.tip') }}</p>
      <div class="scanner-actions">
        <button type="button" class="btn-secondary" @click="stop">{{ $t('scanner.stop') }}</button>
        <button type="button" class="btn-secondary" @click="pickPhoto">{{ $t('scanner.photo') }}</button>
        <button type="button" class="btn-primary" @click="manualEntry = !manualEntry">{{ $t('scanner.manual') }}</button>
      </div>
    </div>

    <div v-if="mode === 'hardware'" class="scanner-active hardware-scanner">
      <div class="hardware-status">
        <div class="status-icon">🔌</div>
        <h3>{{ $t('scanner.hardwareScanner', 'Datalogic Scanner') }}</h3>
        <p class="status-text">{{ $t('scanner.waitingForScan', 'Waiting for barcode scan...') }}</p>
      </div>
      <button type="button" class="btn-secondary" @click="stopHardware">{{ $t('scanner.stop') }}</button>
    </div>

    <form v-if="manualEntry || mode === 'error' || mode === 'hardware'" class="manual-entry" @submit.prevent="submitManual">
      <input
        v-model="manualCode"
        :placeholder="$t('scanner.code')"
        :aria-label="$t('scanner.code')"
        inputmode="text"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="done"
      />
      <button type="submit" class="btn-primary">{{ $t('scanner.validate') }}</button>
    </form>

    <p v-if="photoBusy" class="scanner-note" aria-live="polite">{{ $t('scanner.photoReading') }}</p>
    <div v-if="lastScanned" class="last-scanned" aria-live="polite">
      ✅ {{ $t('scanner.last') }} : <strong dir="ltr">{{ lastScanned }}</strong>
    </div>

    <!-- Photo : repli fiable sur iPhone quand la vidéo ne lit pas (reflets, mise au point). -->
    <input ref="photoInput" class="visually-hidden" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" @change="scanPhoto" />
    <div :id="photoElementId" class="visually-hidden" aria-hidden="true"></div>
  </div>
</template>

<script setup>
import { ref, onBeforeUnmount, nextTick, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Html5Qrcode, Html5QrcodeSupportedFormats as F } from 'html5-qrcode'
import { useHardware } from '../../composables/useHardware.js'
import { normalizeScannedCode } from '../../services/scanner/scanCode.js'

const emit = defineEmits(['scan'])
const { t } = useI18n()

const uid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
const elementId = `scanner-${uid}`
const photoElementId = `scanner-photo-${uid}`

// idle | starting | scanning | error | hardware
const mode = ref('idle')
const errorMsg = ref('')
const manualCode = ref('')
const manualEntry = ref(false)
const lastScanned = ref('')
const hardwareSupported = ref(false)
const photoBusy = ref(false)
const photoInput = ref(null)

const { scannerSupported, connectScanner, disconnectScanner, onScan } = useHardware()

// Boîtes de médicaments : EAN-13 surtout, DataMatrix GS1 de plus en plus. Limiter les
// formats accélère nettement le décodage sur iPhone (pas de BarcodeDetector natif).
const FORMATS = [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.DATA_MATRIX, F.QR_CODE]

// Du plus précis au plus permissif. 4:3 = format natif du capteur des iPhone (pas de recadrage).
const CAMERA_ATTEMPTS = [
  { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
  { facingMode: 'environment' },
  {}
]

let scanner = null
let scanLocked = false
let unsubscribeScan = null
let disposed = false
let session = 0 // change à chaque démarrage/arrêt : un démarrage dépassé s'annule
let resumeOnVisible = false
let clearLastTimer = null

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// Cadre de lecture large (codes-barres) mais assez haut pour un DataMatrix.
function qrbox(viewWidth, viewHeight) {
  const width = Math.max(60, Math.floor(viewWidth * 0.86))
  const height = Math.max(60, Math.floor(Math.min(viewHeight * 0.6, width * 0.62)))
  return { width, height }
}

function errorName(e) {
  const text = `${e?.name || ''} ${e?.message || ''} ${typeof e === 'string' ? e : ''}`
  if (/NotAllowed|Permission|denied/i.test(text)) return 'denied'
  if (/NotFound|DevicesNotFound|Requested device not found/i.test(text)) return 'notFound'
  if (/NotReadable|TrackStart|Could not start|in use/i.test(text)) return 'busy'
  if (/Overconstrained|Constraint/i.test(text)) return 'constraints'
  return 'generic'
}

function showError(key, detail = '') {
  errorMsg.value = t(`scanner.errors.${key}`, { detail })
  manualEntry.value = true
  mode.value = 'error'
}

function deliver(raw) {
  const code = normalizeScannedCode(raw)
  if (!code) return false
  lastScanned.value = code
  navigator.vibrate?.(60)
  emit('scan', code)
  clearTimeout(clearLastTimer)
  clearLastTimer = setTimeout(() => { lastScanned.value = '' }, 2500)
  return true
}

async function releaseCamera() {
  const current = scanner
  scanner = null
  if (!current) return
  try { if (current.isScanning) await current.stop() } catch { /* déjà arrêtée */ }
  try { current.clear() } catch { /* élément déjà vidé */ }
}

async function start() {
  if (mode.value === 'starting') return
  const mine = ++session
  errorMsg.value = ''
  manualEntry.value = false
  scanLocked = false
  await releaseCamera()

  if (!window.isSecureContext) return showError('insecure')
  if (!navigator.mediaDevices?.getUserMedia) return showError('unsupported')

  mode.value = 'starting'
  await nextTick()

  let lastError = null
  for (const [index, constraints] of CAMERA_ATTEMPTS.entries()) {
    if (mine !== session || disposed) return
    const candidate = new Html5Qrcode(elementId, { formatsToSupport: FORMATS, useBarCodeDetectorIfSupported: true, verbose: false })
    try {
      await candidate.start(
        constraints.facingMode ? { facingMode: constraints.facingMode } : { facingMode: 'environment' },
        { fps: 12, qrbox, disableFlip: true, ...(Object.keys(constraints).length ? { videoConstraints: constraints } : {}) },
        decodedText => {
          if (scanLocked) return
          if (!deliver(decodedText)) return
          scanLocked = true
          stop()
        },
        () => {} // image sans code : normal, on continue
      )
      if (mine !== session || disposed) {
        // Arrêté ou démonté pendant l'ouverture : on rend la caméra tout de suite.
        try { await candidate.stop() } catch { /* rien */ }
        try { candidate.clear() } catch { /* rien */ }
        return
      }
      scanner = candidate
      mode.value = 'scanning'
      return
    } catch (e) {
      lastError = e
      try { if (candidate.isScanning) await candidate.stop() } catch { /* rien */ }
      try { candidate.clear() } catch { /* rien */ }
      const kind = errorName(e)
      if (kind === 'denied' || kind === 'notFound') break
      // Caméra encore tenue par l'essai précédent (iOS la rend avec retard) : on patiente.
      await wait(kind === 'busy' ? 600 : 150)
      if (index === CAMERA_ATTEMPTS.length - 1) break
    }
  }
  if (mine !== session || disposed) return
  const kind = errorName(lastError)
  showError(kind === 'constraints' ? 'generic' : kind, String(lastError?.message || lastError || ''))
}

async function stop() {
  session++
  resumeOnVisible = false
  await releaseCamera()
  if (mode.value === 'starting' || mode.value === 'scanning') mode.value = 'idle'
}

// iOS coupe la caméra quand l'app passe en arrière-plan (appel, autre app, verrouillage) :
// on la libère proprement et on la relance au retour.
async function onVisibilityChange() {
  if (document.hidden) {
    if (mode.value === 'scanning' || mode.value === 'starting') {
      await stop()
      resumeOnVisible = true
    }
  } else if (resumeOnVisible && !disposed) {
    resumeOnVisible = false
    start()
  }
}

function pickPhoto() {
  photoInput.value?.click()
}

async function scanPhoto(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  await stop()
  photoBusy.value = true
  const reader = new Html5Qrcode(photoElementId, { formatsToSupport: FORMATS, useBarCodeDetectorIfSupported: true, verbose: false })
  try {
    const result = await reader.scanFileV2(file, false)
    if (!deliver(result?.decodedText)) throw new Error('empty')
    mode.value = 'idle'
  } catch {
    showError('photo')
  } finally {
    try { reader.clear() } catch { /* rien */ }
    photoBusy.value = false
  }
}

async function startHardware() {
  try {
    errorMsg.value = ''
    await stop()
    await connectScanner()
    mode.value = 'hardware'
    unsubscribeScan = onScan(barcode => deliver(barcode))
  } catch (error) {
    showError('generic', error?.message || '')
    console.error('Hardware scanner error:', error)
  }
}

async function stopHardware() {
  if (unsubscribeScan) {
    unsubscribeScan()
    unsubscribeScan = null
  }
  await disconnectScanner()
  if (mode.value === 'hardware') mode.value = 'idle'
  manualEntry.value = false
}

function submitManual() {
  if (deliver(manualCode.value)) manualCode.value = ''
}

onMounted(() => {
  hardwareSupported.value = scannerSupported.value
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', stop)
})

onBeforeUnmount(async () => {
  disposed = true
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pagehide', stop)
  clearTimeout(clearLastTimer)
  await stop()
  if (unsubscribeScan) await stopHardware()
})

defineExpose({ start, stop })
</script>

<style scoped>
.scanner-wrapper {
  background: var(--surface, #fff);
  border-radius: 12px;
  padding: 16px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.scanner-placeholder,
.scanner-error {
  text-align: center;
  padding: 20px 8px;
}

.scanner-error { color: var(--danger-ink, var(--danger)); }
.scanner-icon { font-size: 3.5rem; margin-bottom: 8px; }

.placeholder-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 12px;
}

.scanner-active { position: relative; width: 100%; }

.scanner-video-container {
  position: relative;
  margin: 0 auto;
  /* Taille fixée AVANT le démarrage : html5-qrcode mesure l'élément une seule fois.
     40dvh de large → vidéo 3:4 en portrait ≈ 53 % de la hauteur d'écran au plus. */
  width: min(100%, 440px, 40vh);
  width: min(100%, 440px, 40dvh);
}

.scanner-video {
  width: 100%;
  min-height: 180px;
  border-radius: 10px;
  overflow: hidden;
  background: #111;
}

/* Hauteur automatique : aucune bande ni recadrage, sinon la zone lue est décalée. */
.scanner-video :deep(video) {
  display: block;
  width: 100% !important;
  height: auto !important;
}

.scanner-video :deep(#qr-shaded-region) {
  border-color: rgba(0, 0, 0, 0.45) !important;
}

.scanner-starting {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  color: #fff;
  font-size: 0.9rem;
}

.scanner-tip {
  margin: 10px 0 0;
  text-align: center;
  color: var(--muted);
  font-size: 0.85rem;
  line-height: 1.4;
}

.scanner-actions {
  display: flex;
  gap: 8px;
  justify-content: center;
  margin-top: 12px;
  flex-wrap: wrap;
}

.manual-entry {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.manual-entry input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  font-size: 16px; /* 16px : iOS ne zoome pas au focus */
}

.scanner-note { margin: 10px 0 0; text-align: center; color: var(--muted); }

.last-scanned {
  margin-top: 12px;
  padding: 10px;
  background: var(--success-soft);
  border-radius: 8px;
  text-align: center;
}

.hardware-scanner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 16px;
  text-align: center;
  min-height: 240px;
}

.hardware-status { margin-bottom: 20px; }
.status-icon { font-size: 3rem; margin-bottom: 12px; animation: pulse 2s ease-in-out infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
@media (prefers-reduced-motion: reduce) { .status-icon { animation: none; } }
.hardware-status h3 { margin: 12px 0 8px; font-size: 1.3rem; color: var(--ink); }
.status-text { color: var(--muted); font-size: 0.95rem; }

.btn-primary,
.btn-secondary {
  min-height: 44px; /* cible tactile recommandée par Apple */
  padding: 10px 18px;
  border: none;
  border-radius: 8px;
  cursor: pointer;
  font-weight: 500;
  touch-action: manipulation;
}

.btn-primary { background: var(--brand-strong); color: white; }
.btn-secondary { background: var(--line); color: var(--ink); }

.visually-hidden {
  position: absolute !important;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 640px) {
  .scanner-wrapper { padding: 12px; }
  .scanner-actions button,
  .placeholder-actions button { flex: 1 1 140px; }
  .manual-entry { flex-direction: column; }
  .manual-entry button { width: 100%; }
}
</style>
