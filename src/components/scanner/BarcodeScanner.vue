<template>
  <div class="scanner-wrapper">
    <div v-if="!scanning && !errorMsg && !hardwareMode" class="scanner-placeholder">
      <div class="scanner-icon">📷</div>
      <p>{{ $t('scanner.activate') }}</p>
      <button class="btn-primary" @click="start">{{ $t('scanner.start') }}</button>
      <button v-if="hardwareSupported" class="btn-secondary hardware-btn" @click="startHardware">
        🔌 {{ $t('scanner.useDatalogic', 'Use Datalogic Scanner') }}
      </button>
    </div>
    <div v-else-if="errorMsg" class="scanner-error">
      <p>⚠️ {{ errorMsg }}</p>
      <button class="btn-secondary" @click="start">{{ $t('scanner.retry') }}</button>
    </div>
    <div v-if="scanning || starting" class="scanner-active">
      <div class="scanner-video-container">
        <div :id="elementId" class="scanner-video"></div>
        <div class="scanner-overlay">
          <div class="scan-line"></div>
          <div class="scan-corners"></div>
        </div>
      </div>
      <div class="scanner-actions">
        <button class="btn-secondary" @click="stop">{{ $t('scanner.stop') }}</button>
        <button class="btn-primary" @click="manualEntry = !manualEntry">{{ $t('scanner.manual') }}</button>
      </div>
      <div v-if="manualEntry" class="manual-entry">
        <input v-model="manualCode" :placeholder="$t('scanner.code')" @keyup.enter="submitManual" />
        <button class="btn-primary" @click="submitManual">{{ $t('scanner.validate') }}</button>
      </div>
    </div>
    <div v-else-if="hardwareMode" class="scanner-active hardware-scanner">
      <div class="hardware-status">
        <div class="status-icon">🔌</div>
        <h3>{{ $t('scanner.hardwareScanner', 'Datalogic Scanner') }}</h3>
        <p class="status-text">{{ $t('scanner.waitingForScan', 'Waiting for barcode scan...') }}</p>
      </div>
      <div class="manual-entry">
        <input v-model="manualCode" :placeholder="$t('scanner.code')" @keyup.enter="submitManual" />
        <button class="btn-primary" @click="submitManual">{{ $t('scanner.validate') }}</button>
      </div>
      <button class="btn-secondary" @click="stopHardware">{{ $t('scanner.stop') }}</button>
    </div>
    <div v-if="lastScanned" class="last-scanned">
      ✅ {{ $t('scanner.last') }} : <strong>{{ lastScanned }}</strong>
    </div>
  </div>
</template>

<script setup>
import { ref, onBeforeUnmount, nextTick, onMounted } from 'vue'
import { Html5Qrcode } from 'html5-qrcode'
import { useHardware } from '../../composables/useHardware.js'

const emit = defineEmits(['scan'])
const elementId = `scanner-${Date.now()}`
const scanning = ref(false)
const starting = ref(false)
const errorMsg = ref('')
const manualCode = ref('')
const manualEntry = ref(false)
const lastScanned = ref('')
const hardwareMode = ref(false)
const hardwareSupported = ref(false)

const { scannerSupported, connectScanner, disconnectScanner, onScan } = useHardware()

let scanner = null
let scanLocked = false
let unsubscribeScan = null

onMounted(async () => {
  hardwareSupported.value = scannerSupported.value
})

onBeforeUnmount(async () => {
  await stop()
  await stopHardware()
})

async function start() {
  errorMsg.value = ''
  if (scanner) await stop()
  scanLocked = false
  starting.value = true
  try {
    if (!window.isSecureContext) {
      throw new Error('la caméra nécessite une connexion HTTPS sur le téléphone')
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('la caméra n’est pas disponible dans ce navigateur')
    }
    await nextTick()
    scanner = new Html5Qrcode(elementId)
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 250 } },
      async (decodedText) => {
        if (scanLocked) return
        scanLocked = true
        lastScanned.value = decodedText
        emit('scan', decodedText)
        await stop()
        // bip visuel : brève pause pour éviter double scan
        setTimeout(() => { lastScanned.value = '' }, 1500)
      },
      () => {} // ignore erreurs de frame
    )
    scanning.value = true
    starting.value = false
  } catch (e) {
    const message = e?.message || (typeof e === 'string' ? e : 'permission refusée ou caméra indisponible')
    if (scanner && !scanning.value) {
      try { await scanner.clear() } catch {}
      scanner = null
    }
    errorMsg.value = `Impossible d'accéder à la caméra : ${message}. Utilisez la saisie manuelle.`
    manualEntry.value = true
    scanning.value = false
    starting.value = false
  }
}

async function stop() {
  if (scanner) {
    try { await scanner.stop(); await scanner.clear() } catch {}
    scanner = null
  }
  scanning.value = false
  starting.value = false
}

async function startHardware() {
  try {
    errorMsg.value = ''
    await connectScanner()
    hardwareMode.value = true
    manualEntry.value = true

    // Register scan callback
    unsubscribeScan = onScan((barcode) => {
      lastScanned.value = barcode
      emit('scan', barcode)
      setTimeout(() => { lastScanned.value = '' }, 1500)
    })
  } catch (error) {
    errorMsg.value = `Erreur connexion scanner: ${error.message}`
    console.error('Hardware scanner error:', error)
  }
}

async function stopHardware() {
  if (unsubscribeScan) {
    unsubscribeScan()
    unsubscribeScan = null
  }
  await disconnectScanner()
  hardwareMode.value = false
  manualEntry.value = false
}

function submitManual() {
  if (manualCode.value.trim()) {
    lastScanned.value = manualCode.value.trim()
    emit('scan', manualCode.value.trim())
    manualCode.value = ''
  }
}
</script>

<style scoped>
.scanner-wrapper {
  background: white;
  border-radius: 12px;
  padding: 20px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.scanner-placeholder {
  text-align: center;
  padding: 30px 10px;
}

.scanner-icon {
  font-size: 4rem;
  margin-bottom: 12px;
}

.hardware-btn {
  margin-top: 12px;
  width: 100%;
}

.scanner-error {
  text-align: center;
  padding: 20px;
  color: var(--danger);
}

.scanner-active {
  position: relative;
  width: 100%;
}

.scanner-video-container {
  position: relative;
  width: 100%;
  max-width: 500px;
  margin: 0 auto;
}

.scanner-video {
  width: 100%;
  max-width: 500px;
  aspect-ratio: 4 / 3;
  margin: 0 auto;
  border-radius: 8px;
  overflow: hidden;
  background: var(--ink);
}

.scanner-video :deep(video) {
  display: block;
  width: 100% !important;
  height: 100% !important;
  object-fit: scale-down;
}

.scanner-overlay {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(70vw, 250px);
  aspect-ratio: 1;
  pointer-events: none;
}

.scan-corners {
  position: absolute;
  inset: 0;
  border: 3px solid var(--success);
  border-radius: 8px;
}

.scan-line {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--success);
  animation: scan 2s linear infinite;
  box-shadow: 0 0 8px var(--success);
}

@keyframes scan {

  0%,
  100% {
    top: 0
  }

  50% {
    top: 100%
  }
}

.scanner-actions {
  display: flex;
  gap: 10px;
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
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
}

.last-scanned {
  margin-top: 12px;
  padding: 10px;
  background: var(--success-soft);
  border-radius: 6px;
  text-align: center;
}

.hardware-scanner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  text-align: center;
  min-height: 300px;
}

.hardware-status {
  margin-bottom: 24px;
}

.status-icon {
  font-size: 3rem;
  margin-bottom: 12px;
  animation: pulse 2s ease-in-out infinite;
}

@keyframes pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.6;
  }
}

.hardware-status h3 {
  margin: 12px 0 8px;
  font-size: 1.3rem;
  color: var(--ink);
}

.status-text {
  color: var(--muted);
  font-size: 0.95rem;
}

.btn-primary,
.btn-secondary {
  padding: 10px 18px;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-weight: 500;
}

.btn-primary {
  background: var(--brand-strong);
  color: white;
}

.btn-secondary {
  background: var(--line);
  color: var(--ink);
}

@media (max-width: 640px) {
  .scanner-wrapper {
    padding: 12px;
  }

  .scanner-video {
    max-width: none;
    aspect-ratio: 3 / 4;
  }

  .scanner-overlay {
    width: min(68vw, 240px);
  }

  .scanner-actions button {
    flex: 1;
    min-width: 120px;
  }

  .manual-entry {
    flex-direction: column;
  }

  .manual-entry button {
    width: 100%;
  }

  .scanner-video :deep(#qr-shaded-region) {
    border-width: 3px !important;
    border-color: var(--success) !important;
    border-radius: 8px !important;
  }

  .scanner-video :deep(#qr-shaded-region) > div {
    box-shadow: none !important;
    border-color: transparent !important;
  }
}
</style>
