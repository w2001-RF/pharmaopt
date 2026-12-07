<template>
  <svg class="app-icon" :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path v-for="(d, i) in paths" :key="i" :d="d" />
  </svg>
</template>

<script setup>
import { computed } from 'vue'

/**
 * Icônes au trait (24×24, dessinées pour PharmaOpt, sans dépendance ni téléchargement).
 * Couleur = currentColor ; épaisseur réglée en CSS (.app-icon).
 */
const ICONS = {
  dashboard: ['M3 3h7v9H3z', 'M14 3h7v5h-7z', 'M14 12h7v9h-7z', 'M3 16h7v5H3z'],
  register: ['M4 10h16v10H4z', 'M7 10V5h10v5', 'M9 7h6', 'M8 14h2', 'M12 14h2', 'M16 14h0.01', 'M8 17h8'],
  receipt: ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9 8h6', 'M9 12h6', 'M9 16h3'],
  journal: ['M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z', 'M5 17a3 3 0 0 1 3-3h11', 'M9 8h6'],
  pill: ['M10.5 3.5a5 5 0 0 1 7 7l-7 7a5 5 0 0 1-7-7z', 'M7 7l10 10'],
  tag: ['M3 12V3h9l9 9-9 9z', 'M7.5 7.5h0.01'],
  users: ['M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M22 20v-1a4 4 0 0 0-3-3.9', 'M16 3.1a4 4 0 0 1 0 7.8'],
  chart: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  team: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M4 21v-1a6 6 0 0 1 12 0v1', 'M19 8v6', 'M16 11h6'],
  building: ['M4 21V5l8-3v19', 'M12 8h8v13', 'M8 8h0.01', 'M8 12h0.01', 'M8 16h0.01', 'M16 12h0.01', 'M16 16h0.01', 'M2 21h20'],
  database: ['M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3', 'M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
  settings: ['M4 6h10', 'M18 6h2', 'M4 12h4', 'M12 12h8', 'M4 18h12', 'M20 18h0', 'M16 4v4', 'M10 10v4', 'M18 16v4'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M5 21v-1a7 7 0 0 1 14 0v1'],
  logout: ['M10 17l5-5-5-5', 'M15 12H3', 'M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14', 'M21 21l-4.3-4.3'],
  barcode: ['M3 5v14', 'M7 5v14', 'M10 5v14', 'M14 5v14', 'M17 5v14', 'M21 5v14'],
  camera: ['M4 7h3l2-3h6l2 3h3v13H4z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 14h10l1-14', 'M10 11v6', 'M14 11v6'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  printer: ['M6 9V3h12v6', 'M6 18H4v-7h16v7h-2', 'M6 14h12v7H6z'],
  check: ['M4 12l5 5L20 6'],
  card: ['M3 6h18v12H3z', 'M3 10h18', 'M7 15h3'],
  cash: ['M2 6h20v12H2z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M6 12h0.01', 'M18 12h0.01'],
  cheque: ['M3 6h18v12H3z', 'M6 14c2-3 3 1 5-2', 'M14 14h4', 'M6 9h6'],
  transfer: ['M4 8h14l-3-3', 'M20 16H6l3 3'],
  credit: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18', 'M12 7v5l3 2'],
  percent: ['M19 5L5 19', 'M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4', 'M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4'],
  back: ['M15 18l-6-6 6-6'],
  cancel: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18', 'M5.6 5.6l12.8 12.8'],
  refresh: ['M20 11a8 8 0 0 0-14.9-3', 'M4 4v4h4', 'M4 13a8 8 0 0 0 14.9 3', 'M20 20v-4h-4'],
  offline: ['M2 2l20 20', 'M8.5 16.5a5 5 0 0 1 7 0', 'M5 12.9a10 10 0 0 1 4-2.4', 'M19 12.9a10 10 0 0 0-2.5-1.7', 'M12 20h0.01'],
  online: ['M5 12.9a10 10 0 0 1 14 0', 'M8.5 16.5a5 5 0 0 1 7 0', 'M2 9.3a15 15 0 0 1 20 0', 'M12 20h0.01'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  cloud: ['M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.2 4.4 4.4 0 0 0 7 18', 'M9.5 13.5l2 2 3.5-3.5'],
  cloudAlert: ['M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.2 4.4 4.4 0 0 0 7 18', 'M12 10v3', 'M12 15.5h0.01'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  grid: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
  table: ['M3 5h18v14H3z', 'M3 10h18', 'M3 15h18', 'M9 10v9'],
  sort: ['M8 4v16', 'M4 8l4-4 4 4', 'M16 20V4', 'M12 16l4 4 4-4'],
  globe: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'],
  box: ['M21 8l-9-5-9 5v8l9 5 9-5z', 'M3 8l9 5 9-5', 'M12 13v8'],
  keyboard: ['M2 6h20v12H2z', 'M6 10h0.01', 'M10 10h0.01', 'M14 10h0.01', 'M18 10h0.01', 'M7 14h10']
}

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 20 }
})
const paths = computed(() => ICONS[props.name] || ICONS.box)
</script>

<style>
.app-icon { flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
</style>
