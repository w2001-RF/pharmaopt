<template>
  <div class="login-page">
    <div class="login-card">
      <div class="brand-mark" aria-hidden="true">⚕️</div>
      <p class="eyebrow">{{ $t('brand.tagline') }}</p>
      <h1>{{ $t('brand.name') }}</h1>
      <p class="subtitle">{{ $t('login.subtitle') }}</p>

      <div class="tabs">
        <button :class="{ active: mode === 'login' }" @click="mode = 'login'">{{ $t('login.signIn') }}</button>
        <button :class="{ active: mode === 'signup' }" @click="mode = 'signup'">{{ $t('login.signUp') }}</button>
      </div>

      <form @submit.prevent="handleSubmit">
        <div v-if="mode === 'signup'" class="form-group">
          <label>{{ $t('login.fullName') }}</label>
          <input v-model="form.fullName" required />
        </div>
        <div v-if="mode === 'signup'" class="form-group">
          <label>{{ $t('login.role') }}</label>
          <select v-model="form.role">
            <option value="agent">{{ $t('login.agent') }}</option>
            <option value="manager">{{ $t('login.manager') }}</option>
          </select>
        </div>
        <div class="form-group">
          <label>{{ $t('common.email') }}</label>
          <input v-model="form.email" type="email" required autocomplete="username" />
        </div>
        <div class="form-group">
          <label>{{ $t('login.password') }}</label>
          <input v-model="form.password" type="password" required autocomplete="current-password" :minlength="mode === 'signup' ? 6 : undefined" />
        </div>
        <div v-if="auth.error" class="error" aria-live="polite" role="alert">{{ auth.errorCode === 'offline_first_login' ? $t('sync.offlineFirstLogin') : auth.error }}</div>
        <button class="btn-primary" :disabled="auth.loading" type="submit">
          {{ auth.loading ? $t('login.wait') : (mode === 'login' ? $t('login.submitSignIn') : $t('login.submitSignUp')) }}
        </button>
      </form>

      <div class="demo-info">
        <template v-if="demoAccounts">
          <p>🔑 <strong>{{ $t('login.demo') }} :</strong></p>
          <p>manager@demo.com / demo1234</p>
        </template>
        <p class="env-hint">{{ $t('login.adapter') }} : <code>{{ currentAdapter }}</code></p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive } from 'vue'
import { useAuthStore } from '../stores/auth.js'
import { useRouter } from 'vue-router'

const mode = ref('login')
// Comptes de démonstration : seulement avec la base locale seule (sqlite, local).
const demoAccounts = ['sqlite', 'local'].includes((import.meta.env.VITE_DB_ADAPTER || 'sqlite').toLowerCase())
const form = reactive({ email: demoAccounts ? 'manager@demo.com' : '', password: demoAccounts ? 'demo1234' : '', fullName: '', role: 'agent' })
const auth = useAuthStore()
const router = useRouter()
const currentAdapter = import.meta.env.VITE_DB_ADAPTER || 'sqlite'

async function handleSubmit() {
  try {
    if (mode.value === 'login') {
      await auth.signIn({ email: form.email, password: form.password })
    } else {
      await auth.signUp({
        email: form.email,
        password: form.password,
        fullName: form.fullName,
        role: form.role
      })
    }
    router.push('/dashboard')
  } catch (e) { /* erreur affichée via auth.error */ }
}
</script>

<style scoped>
.login-page {
  min-height: 100vh; display: flex; align-items: center; justify-content: center;
  background: radial-gradient(circle at 12% 18%, rgba(255, 255, 255, .14), transparent 30%), linear-gradient(135deg, var(--sidebar-bg) 0%, var(--brand-strong) 55%, var(--brand) 120%);
  padding: 20px;
}
.login-card {
  background: rgba(255,255,255,.96); padding: 38px; border: 1px solid rgba(255,255,255,.65); border-radius: 20px;
  width: 100%; max-width: 440px; box-shadow: 0 24px 70px rgba(7, 49, 54, .25);
}
.brand-mark { display: grid; place-items: center; width: 56px; height: 56px; margin-bottom: 16px; border-radius: 16px; background: var(--brand-soft); border: 1px solid var(--line); font-size: 1.8rem; }
.eyebrow { margin: 0 0 4px; color: var(--brand); font-size: .74rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
h1 { margin: 0 0 8px; color: var(--ink); font-size: 2rem; }
.subtitle { color: var(--muted); margin: 0 0 20px; }
.tabs { display: flex; gap: 4px; margin-bottom: 20px; background: var(--surface-2); border-radius: 10px; padding: 4px; }
.tabs button {
  flex: 1; background: none; border: none; padding: 8px;
  border-radius: 6px; cursor: pointer; font-weight: 500;
}
.tabs button.active { background: white; color: var(--brand-strong); box-shadow: 0 3px 8px rgba(16, 48, 34,.1); }
.form-group { margin-bottom: 14px; }
label { display: block; margin-bottom: 6px; font-weight: 500; font-size: 0.9rem; }
input, select {
  width: 100%; padding: 11px 12px; border: 1px solid var(--line-strong);
  border-radius: 9px; font-size: 1rem; box-sizing: border-box; background: var(--surface);
}
input:focus, select:focus { outline: none; border-color: var(--brand); box-shadow: 0 0 0 3px rgba(10, 122, 75,.12); }
.btn-primary {
  width: 100%; padding: 13px; background: var(--brand-strong); color: white;
  border: none; border-radius: 9px; font-size: 1rem; font-weight: 700; cursor: pointer;
  margin-top: 8px;
}
.btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
.btn-primary:hover:not(:disabled) { background: var(--brand-strong); transform: translateY(-1px); box-shadow: 0 8px 18px rgba(7, 92, 57, .25); }
.error {
  color: var(--danger); background: var(--danger-soft); padding: 10px;
  border-radius: 6px; margin-bottom: 12px; font-size: 0.9rem;
}
.demo-info {
  margin-top: 20px; padding: 12px; background: var(--surface-2); border-radius: 8px;
  font-size: 0.85rem; color: var(--muted);
}
.demo-info p { margin: 4px 0; }
.env-hint code {
  background: var(--brand-soft); color: var(--brand-ink); padding: 2px 6px;
  border-radius: 4px; font-family: monospace;
}

@media (max-width: 480px) {
  .login-card { padding: 28px 22px; }
  .login-page { padding: 14px; }
}
</style>
