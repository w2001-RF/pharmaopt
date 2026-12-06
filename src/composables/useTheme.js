import { computed, ref } from 'vue'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS, readWithLegacy } from '../config/index.js'

const storageKey = STORAGE_KEYS.theme
const preference = ref(readWithLegacy(localStorage, storageKey, LEGACY_STORAGE_KEYS.theme) || 'system')
const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(mediaQuery.matches)

mediaQuery.addEventListener('change', event => {
  systemDark.value = event.matches
  if (preference.value === 'system') applyTheme()
})

const isDark = computed(() => preference.value === 'dark' || (preference.value === 'system' && systemDark.value))

function applyTheme() {
  document.documentElement.dataset.theme = isDark.value ? 'dark' : 'light'
  document.documentElement.style.colorScheme = isDark.value ? 'dark' : 'light'
}

function setTheme(nextTheme) {
  if (!['light', 'dark', 'system'].includes(nextTheme)) return
  preference.value = nextTheme
  localStorage.setItem(storageKey, nextTheme)
  applyTheme()
}

applyTheme()

export function useTheme() {
  return { preference, isDark, setTheme }
}
