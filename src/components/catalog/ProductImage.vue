<template>
  <component
    :is="interactive ? 'button' : 'span'"
    v-if="shown"
    ref="root"
    v-bind="$attrs"
    class="pimg"
    :class="[`pimg--${size}`, { 'is-ready': ready, 'is-peeking': peek.on }]"
    :type="interactive ? 'button' : undefined"
    :aria-label="interactive ? $t('productImage.open', { name: productName }) : undefined"
    :title="interactive ? $t('productImage.hint') : undefined"
    data-testid="product-image"
    @pointerenter="onEnter"
    @pointerleave="onLeave"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @contextmenu="onContextMenu"
    @click.capture="onClickCapture"
    @click="onClick"
  >
    <span ref="frame" class="pimg-frame">
      <img
        v-if="src"
        ref="img"
        :src="src"
        :alt="interactive ? '' : productName"
        :width="pixelSize"
        :height="pixelSize"
        loading="lazy"
        decoding="async"
        draggable="false"
        @load="ready = true"
        @error="failed = true"
      />
      <span v-if="peek.on" class="pimg-lens" :style="lensStyle" aria-hidden="true"></span>
    </span>
    <span v-if="vignette && sticker" class="pimg-vignette" data-testid="product-vignette">
      <small>{{ sticker.kind === 'ppv' ? 'PPV' : $t('productImage.price') }}</small>
      <b dir="ltr">{{ formatMoney(sticker.amount) }}</b>
    </span>
  </component>

  <Teleport to="body">
    <div v-if="peek.on" class="pimg-loupe" :style="loupeStyle" aria-hidden="true" data-testid="product-loupe">
      <span class="pimg-loupe-zoom" dir="ltr">×{{ peek.zoom.toFixed(1).replace('.0', '') }}</span>
    </div>
  </Teleport>

  <Modal v-if="sheetOpen" :title="productName" width="560px" @close="sheetOpen = false">
    <div class="pimg-sheet">
      <ProductImage :product="product" size="sheet" :interactive="false" vignette />
      <p v-if="details" class="pimg-sheet-meta" dir="auto">{{ details }}</p>
      <p class="pimg-sheet-hint">{{ $t('productImage.hint') }}</p>
    </div>
  </Modal>
</template>

<script setup>
/**
 * Photo produit « vignette loupe » : miniature légère (chargée paresseusement), pastille
 * PPV façon vignette de boîte, et loupe ronde au survol (appui long sur écran tactile)
 * qui lit la photo complète seulement à ce moment-là.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import Modal from '../common/Modal.vue'
import { formatMoney } from '../../utils/format.js'
import { hasImage, loadFullImage, thumbSource, vignetteOf } from '../../services/catalog/productImage.js'

defineOptions({ name: 'ProductImage', inheritAttrs: false })

const props = defineProps({
  product: { type: Object, required: true },
  /** row 36 px · tile 46 px · card 88 px · form 132 px · sheet (grande) */
  size: { type: String, default: 'card' },
  vignette: { type: Boolean, default: false },
  /** Bouton qui ouvre la grande photo ; false dans un bouton (tuile de caisse) ou dans la fiche. */
  interactive: { type: Boolean, default: true },
  /** Photo pas encore enregistrée (formulaire) : sert de miniature et de photo complète. */
  previewSrc: { type: String, default: '' }
})

const PIXELS = { row: 36, tile: 46, card: 88, form: 132, sheet: 320 }
const LOUPE = { row: 156, tile: 164, card: 176, form: 190, sheet: 210 }
const HOVER_DELAY = 110
const PRESS_DELAY = 380

const root = ref(null)
const frame = ref(null)
const img = ref(null)
const ready = ref(false)
const failed = ref(false)
const lazySrc = ref(null)
const fullSrc = ref(null)
const sheetOpen = ref(false)
const peek = reactive({ on: false, touch: false, x: 0, y: 0, bgW: 0, bgH: 0, bgX: 0, bgY: 0, lensX: 0, lensY: 0, lensD: 0, zoom: 1 })

const productName = computed(() => props.product?.name || '')
const pixelSize = computed(() => PIXELS[props.size] || PIXELS.card)
const loupeSize = computed(() => LOUPE[props.size] || LOUPE.card)
const sticker = computed(() => vignetteOf(props.product))
// La grande photo (fiche) montre la photo complète dès qu'elle est lue, la miniature en attendant.
const wantsFull = computed(() => props.size === 'sheet')
const src = computed(() => props.previewSrc || (wantsFull.value && fullSrc.value) || thumbSource(props.product) || lazySrc.value)
const shown = computed(() => !failed.value && (Boolean(props.previewSrc) || hasImage(props.product)))
const peekSrc = computed(() => fullSrc.value || src.value)
const details = computed(() => [props.product?.dci, props.product?.dosage, props.product?.laboratory].filter(Boolean).join(' · '))

const loupeStyle = computed(() => ({
  '--d': `${loupeSize.value}px`,
  transform: `translate3d(${peek.x}px, ${peek.y}px, 0)`,
  backgroundImage: peekSrc.value ? `url("${peekSrc.value}")` : 'none',
  backgroundSize: `${peek.bgW}px ${peek.bgH}px`,
  backgroundPosition: `${peek.bgX}px ${peek.bgY}px`
}))
const lensStyle = computed(() => ({
  width: `${peek.lensD}px`,
  height: `${peek.lensD}px`,
  transform: `translate3d(${peek.lensX - peek.lensD / 2}px, ${peek.lensY - peek.lensD / 2}px, 0)`
}))

watch(() => [props.product?.id, props.product?.image_thumb, props.product?.image_url, props.previewSrc], () => {
  failed.value = false
  ready.value = false
  fullSrc.value = null
  lazySrc.value = null
  observe()
  loadSheetImage()
})

function loadSheetImage() {
  if (!wantsFull.value || props.previewSrc || !shown.value) return
  loadFullImage(props.product).then(url => { if (url) fullSrc.value = url }).catch(() => {})
}

// ----- Photo sans miniature (fiche ancienne) : lue seulement quand elle devient visible -----
let observer = null
function observe() {
  observer?.disconnect()
  observer = null
  if (src.value || !shown.value || !root.value) return
  const load = () => loadFullImage(props.product).then(url => { lazySrc.value = url; if (!url) failed.value = true }).catch(() => { failed.value = true })
  if (typeof IntersectionObserver !== 'function') { load(); return }
  observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) { observer?.disconnect(); observer = null; load() }
  }, { rootMargin: '200px' })
  observer.observe(root.value.$el || root.value)
}
onMounted(() => { observe(); loadSheetImage() })

// ----- Loupe -----
let hoverTimer = null
let pressTimer = null
let pressStart = null
let suppressClick = false
let frameRequest = 0
let lastEvent = null

function fetchFull() {
  if (props.previewSrc) { fullSrc.value = props.previewSrc; return }
  if (fullSrc.value) return
  loadFullImage(props.product).then(url => {
    if (!url || !peek.on) { if (url) fullSrc.value = url; return }
    // Décodée hors écran avant d'être montrée : la loupe ne clignote pas.
    const probe = new Image()
    probe.decoding = 'async'
    probe.src = url
    probe.decode().catch(() => {}).finally(() => { fullSrc.value = url })
  }).catch(() => {})
}

function activate(event, touch) {
  if (!img.value || !ready.value) return
  peek.on = true
  peek.touch = touch
  fetchFull()
  place(event)
  window.addEventListener('scroll', deactivate, { capture: true, passive: true, once: true })
}

function deactivate() {
  clearTimeout(hoverTimer)
  clearTimeout(pressTimer)
  hoverTimer = pressTimer = null
  peek.on = false
  cancelAnimationFrame(frameRequest)
  frameRequest = 0
}

/** Position de la loupe et de l'image agrandie sous le pointeur (photo en « contain »). */
function place(event) {
  const el = img.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const nw = el.naturalWidth || r.width
  const nh = el.naturalHeight || r.height
  const fit = Math.min(r.width / nw, r.height / nh)
  const dw = nw * fit
  const dh = nh * fit
  const dx = r.left + (r.width - dw) / 2
  const dy = r.top + (r.height - dh) / 2
  const fx = Math.min(1, Math.max(0, (event.clientX - dx) / dw))
  const fy = Math.min(1, Math.max(0, (event.clientY - dy) / dh))
  const d = loupeSize.value
  // Agrandissement : au moins 2,5×, et assez pour qu'une petite miniature reste lisible.
  const bgW = Math.max(d * 2.4, dw * 2.5)
  const zoom = bgW / dw
  const bgH = dh * zoom
  peek.bgW = bgW
  peek.bgH = bgH
  peek.bgX = d / 2 - fx * bgW
  peek.bgY = d / 2 - fy * bgH
  peek.zoom = zoom
  // Cercle repère sur la miniature : la zone montrée dans la loupe.
  const fr = frame.value.getBoundingClientRect()
  peek.lensD = Math.max(10, d / zoom)
  peek.lensX = dx - fr.left + fx * dw
  peek.lensY = dy - fr.top + fy * dh
  // Loupe à côté du pointeur (au-dessus du doigt), côté fin de ligne, gardée dans l'écran.
  const rtl = getComputedStyle(root.value.$el || root.value).direction === 'rtl'
  const gap = peek.touch ? 28 : 18
  let x = rtl ? event.clientX - gap - d : event.clientX + gap
  if (x + d > window.innerWidth - 8) x = event.clientX - gap - d
  if (x < 8) x = Math.min(window.innerWidth - d - 8, event.clientX + gap)
  let y = event.clientY - d - (peek.touch ? 36 : gap)
  if (y < 8) y = event.clientY + gap
  peek.x = Math.max(8, x)
  peek.y = Math.min(window.innerHeight - d - 8, y)
}

function schedulePlace(event) {
  lastEvent = event
  if (frameRequest) return
  frameRequest = requestAnimationFrame(() => {
    frameRequest = 0
    if (peek.on && lastEvent) place(lastEvent)
  })
}

function onEnter(event) {
  if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return
  clearTimeout(hoverTimer)
  hoverTimer = setTimeout(() => activate(event, false), HOVER_DELAY)
  lastEvent = event
}
function onLeave(event) {
  if (event.pointerType === 'mouse' || event.pointerType === 'pen') deactivate()
}
function onDown(event) {
  if (event.pointerType !== 'touch') return
  pressStart = { x: event.clientX, y: event.clientY }
  clearTimeout(pressTimer)
  pressTimer = setTimeout(() => {
    pressTimer = null
    suppressClick = true
    navigator.vibrate?.(8)
    activate(event, true)
  }, PRESS_DELAY)
}
function onMove(event) {
  if (pressTimer && pressStart && Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > 8) {
    clearTimeout(pressTimer)
    pressTimer = null
  }
  if (hoverTimer) lastEvent = event
  if (peek.on) schedulePlace(event)
}
function onUp(event) {
  clearTimeout(pressTimer)
  pressTimer = null
  if (event.pointerType === 'touch' && peek.on) deactivate()
}
function onContextMenu(event) {
  if (peek.on || suppressClick) event.preventDefault()
}
// Après un appui long, le relâchement ne doit ni ouvrir la photo ni ajouter au panier.
function onClickCapture(event) {
  if (!suppressClick) return
  suppressClick = false
  event.preventDefault()
  event.stopPropagation()
}
function onClick() {
  if (!props.interactive) return
  deactivate()
  sheetOpen.value = true
}

// Pendant la loupe au doigt, la page ne défile pas.
function blockScroll(event) { if (peek.on && peek.touch) event.preventDefault() }
onMounted(() => (root.value?.$el || root.value)?.addEventListener('touchmove', blockScroll, { passive: false }))
onBeforeUnmount(() => {
  deactivate()
  observer?.disconnect()
  ;(root.value?.$el || root.value)?.removeEventListener('touchmove', blockScroll)
})
</script>

<style scoped>
.pimg {
  --px: 88px;
  position: relative; display: inline-grid; flex: none; padding: 0; margin: 0; border: 0; background: none;
  color: inherit; font: inherit; line-height: 1; cursor: zoom-in;
  -webkit-touch-callout: none; user-select: none; touch-action: manipulation;
}
span.pimg { cursor: zoom-in; }
.pimg--row { --px: 36px; }
.pimg--tile { --px: 46px; }
.pimg--card { --px: 88px; }
.pimg--form { --px: 132px; }
.pimg--sheet { --px: min(320px, 70vw); display: grid; justify-self: center; margin: 4px auto 18px; }

/* Cadre « boîte » : fond papier, filet intérieur ; hachures tant que la photo n'est pas là. */
.pimg-frame {
  position: relative; display: block; overflow: hidden; width: var(--px); height: var(--px);
  border-radius: calc(var(--px) * .16);
  background:
    repeating-linear-gradient(135deg, transparent 0 5px, rgba(18, 48, 38, .05) 5px 6px),
    #f6f7f3;
  box-shadow: inset 0 0 0 1px rgba(18, 48, 38, .1);
}
.pimg-frame img {
  display: block; width: 100%; height: 100%; object-fit: contain; padding: calc(var(--px) * .06);
  opacity: 0; transition: opacity .22s ease;
}
.is-ready .pimg-frame { background: #fff; }
.is-ready .pimg-frame img { opacity: 1; }
button.pimg:focus-visible .pimg-frame { outline: 2px solid var(--brand); outline-offset: 2px; }
button.pimg:hover .pimg-frame { box-shadow: inset 0 0 0 1px rgba(18, 48, 38, .18), 0 2px 8px -3px rgba(0, 0, 0, .25); }

/* Zone montrée dans la loupe. */
.pimg-lens {
  position: absolute; top: 0; left: 0; border-radius: 50%; pointer-events: none;
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, .95), 0 0 0 3px rgba(18, 48, 38, .35);
  background: rgba(255, 255, 255, .12);
}
.is-peeking .pimg-frame img { filter: saturate(.85); }

/* Vignette : l'étiquette de prix collée sur les boîtes, bords perforés, légèrement de travers. */
.pimg-vignette {
  position: absolute; inset-block-end: -7px; inset-inline-end: -12px; z-index: 1;
  display: grid; gap: 1px; padding: 3px 7px 4px 8px; min-width: 52px;
  transform: rotate(-6deg); transform-origin: 80% 60%;
  background:
    linear-gradient(90deg, #1f6b4f 0 2px, transparent 2px) 3px 4px / 100% calc(100% - 8px) no-repeat,
    #fffdf7;
  color: #183a2c; text-align: start; border-radius: 2px;
  -webkit-mask:
    radial-gradient(circle at 0 50%, transparent 1.6px, #000 1.8px) left / 51% 5px repeat-y,
    radial-gradient(circle at 100% 50%, transparent 1.6px, #000 1.8px) right / 51% 5px repeat-y;
  mask:
    radial-gradient(circle at 0 50%, transparent 1.6px, #000 1.8px) left / 51% 5px repeat-y,
    radial-gradient(circle at 100% 50%, transparent 1.6px, #000 1.8px) right / 51% 5px repeat-y;
  filter: drop-shadow(0 2px 3px rgba(0, 0, 0, .22));
  transition: transform .18s ease;
}
.pimg-vignette small { font: 700 .54rem/1 ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; letter-spacing: .12em; color: #1f6b4f; padding-inline-start: 4px; }
.pimg-vignette b { font: 700 .72rem/1.05 ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; white-space: nowrap; padding-inline-start: 4px; }
[dir='rtl'] .pimg-vignette { transform: rotate(6deg); transform-origin: 20% 60%; }
button.pimg:hover .pimg-vignette { transform: rotate(-3deg) translateY(-1px); }
[dir='rtl'] button.pimg:hover .pimg-vignette { transform: rotate(3deg) translateY(-1px); }
.pimg--sheet .pimg-vignette { inset-block-end: -10px; inset-inline-end: -18px; padding: 5px 12px 6px 13px; }
.pimg--sheet .pimg-vignette small { font-size: .66rem; }
.pimg--sheet .pimg-vignette b { font-size: 1rem; }

.pimg-sheet { display: grid; justify-items: center; gap: 6px; padding-block: 4px 2px; }
.pimg-sheet-meta { margin: 6px 0 0; color: var(--muted); font-size: .88rem; text-align: center; }
.pimg-sheet-hint { margin: 0; color: var(--muted); font-size: .74rem; }

:global(:root[data-theme='dark']) .pimg-frame { background: repeating-linear-gradient(135deg, transparent 0 5px, rgba(255, 255, 255, .06) 5px 6px), #2a302d; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .1); }
:global(:root[data-theme='dark']) .is-ready .pimg-frame { background: #eef0ec; }
:global(:root[data-theme='dark']) .pimg-frame img { filter: brightness(.94); }
:global(:root[data-theme='dark']) .pimg-vignette { filter: drop-shadow(0 2px 3px rgba(0, 0, 0, .5)) brightness(.94); }
</style>

<style>
/* Loupe : hors du composant (Teleport), au-dessus de tout, sans capter le pointeur. */
.pimg-loupe {
  position: fixed; top: 0; left: 0; z-index: 4000; width: var(--d); height: var(--d);
  border-radius: 50%; pointer-events: none; background-color: #fff; background-repeat: no-repeat;
  box-shadow:
    0 0 0 3px #fff,
    0 0 0 4.5px rgba(18, 48, 38, .28),
    0 18px 38px -12px rgba(0, 0, 0, .45),
    inset 0 0 0 1px rgba(0, 0, 0, .06),
    inset 0 -14px 24px -18px rgba(0, 0, 0, .35);
  animation: pimg-loupe-in .16s cubic-bezier(.2, .9, .3, 1.25);
  will-change: transform;
}
.pimg-loupe-zoom {
  position: absolute; inset-block-end: 9px; left: 50%; transform: translateX(-50%);
  padding: 1px 6px; border-radius: 999px; background: rgba(18, 48, 38, .78); color: #fff;
  font: 700 .62rem/1.5 ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; letter-spacing: .04em;
}
@keyframes pimg-loupe-in { from { opacity: 0; scale: .7; } to { opacity: 1; scale: 1; } }
@media (prefers-reduced-motion: reduce) {
  .pimg-loupe { animation: none; }
  .pimg-frame img, .pimg-vignette { transition: none; }
}
</style>
