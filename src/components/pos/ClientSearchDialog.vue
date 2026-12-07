<template>
  <Modal :title="$t('register.client.title')" width="560px" @close="$emit('close')">
    <div class="client-dialog">
      <template v-if="!creating">
        <label class="search">
          <AppIcon name="search" :size="18" />
          <input ref="searchInput" v-model="query" type="search" :placeholder="$t('register.client.search')" :aria-label="$t('register.client.search')" @keydown.enter.prevent="selectFirst" />
        </label>
        <button type="button" class="row walk-in" @click="$emit('select', null)">
          <span class="avatar"><AppIcon name="user" :size="18" /></span>
          <span class="txt"><strong>{{ $t('register.walkIn') }}</strong><small>{{ $t('register.client.walkInHint') }}</small></span>
        </button>
        <div class="results">
          <button v-for="client in matches" :key="client.id" type="button" class="row" @click="$emit('select', client)">
            <span class="avatar initials">{{ initials(client.name) }}</span>
            <span class="txt">
              <strong>{{ client.name }}</strong>
              <small>{{ [client.phone, client.email, client.ice ? `ICE ${client.ice}` : null].filter(Boolean).join(' · ') || $t('register.clientFile') }}</small>
            </span>
            <span v-if="Number(client.discount_percent)" class="pill ok">-{{ client.discount_percent }} %</span>
          </button>
          <p v-if="!matches.length" class="empty">{{ $t('register.client.none') }}</p>
        </div>
        <button type="button" class="btn-secondary" @click="startCreate"><AppIcon name="plus" :size="18" /> {{ $t('register.client.new') }}</button>
      </template>

      <form v-else class="create" @submit.prevent="submitCreate">
        <label class="field-pro">{{ $t('register.client.name') }} *
          <input ref="nameInput" v-model.trim="form.name" required maxlength="120" />
        </label>
        <div class="two">
          <label class="field-pro">{{ $t('register.client.phone') }}
            <input v-model.trim="form.phone" type="tel" inputmode="tel" maxlength="30" />
          </label>
          <label class="field-pro">ICE
            <input v-model.trim="form.ice" inputmode="numeric" maxlength="20" />
          </label>
        </div>
        <label class="field-pro">{{ $t('register.client.notes') }}
          <input v-model.trim="form.notes" maxlength="200" />
        </label>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="creating = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary" :disabled="!form.name">{{ $t('register.client.save') }}</button>
        </div>
      </form>
    </div>
  </Modal>
</template>

<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import Modal from '../common/Modal.vue'
import AppIcon from '../common/AppIcon.vue'

const props = defineProps({ clients: { type: Array, default: () => [] } })
const emit = defineEmits(['close', 'select', 'create'])
const query = ref('')
const creating = ref(false)
const searchInput = ref(null)
const nameInput = ref(null)
const form = reactive({ name: '', phone: '', ice: '', notes: '' })

const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const matches = computed(() => {
  const q = fold(query.value.trim())
  const list = props.clients.filter(c => fold(c.name) !== 'passager')
  if (!q) return list.slice(0, 30)
  return list.filter(c => [c.name, c.email, c.phone, c.ice].some(f => fold(f).includes(q))).slice(0, 30)
})
const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('')

onMounted(async () => { await nextTick(); searchInput.value?.focus() })

function selectFirst() {
  if (matches.value[0]) emit('select', matches.value[0])
}
async function startCreate() {
  form.name = query.value.trim()
  creating.value = true
  await nextTick()
  nameInput.value?.focus()
}
function submitCreate() {
  if (!form.name) return
  emit('create', Object.fromEntries(Object.entries({ ...form }).map(([k, v]) => [k, v || null])))
}
</script>

<style scoped>
.client-dialog { display: grid; gap: 12px; }
.search { display: flex; align-items: center; gap: 8px; padding: 0 12px; height: 46px; border: 1.5px solid var(--line-strong); border-radius: var(--radius-sm); color: var(--muted); background: var(--surface); }
.search:focus-within { border-color: var(--brand); }
.search input { flex: 1; border: 0; outline: 0; background: transparent; color: var(--ink); font-size: 1rem; }
.results { display: grid; max-height: 320px; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius-sm); }
.row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px 12px; border: 0; border-bottom: 1px solid var(--line); background: var(--surface); color: var(--ink); text-align: start; cursor: pointer; font: inherit; }
.row:last-child { border-bottom: 0; }
.row:hover { background: var(--surface-2); }
.walk-in { border: 1px dashed var(--line-strong); border-radius: var(--radius-sm); }
.avatar { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: var(--surface-2); color: var(--muted); flex-shrink: 0; }
.avatar.initials { background: var(--brand-soft); color: var(--brand-ink); font-size: .78rem; font-weight: 700; }
.txt { flex: 1; min-width: 0; display: grid; }
.txt small { color: var(--muted); font-size: .78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty { margin: 0; padding: 16px; text-align: center; color: var(--muted); }
.create { display: grid; gap: 12px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
</style>
