#!/usr/bin/env node
/**
 * Runs the Robot Framework end-to-end suites against the app with the local SQLite adapter.
 *
 *   npm run test:e2e                      # every suite, headless
 *   npm run test:e2e -- --include smoke   # extra arguments go to robot
 *   npm run test:e2e -- e2e/tests/03_register.robot
 *
 * Starts its own Vite dev server on E2E_PORT (default 5189), waits for it, runs
 * `python -m robot`, then stops the server. With E2E_BASE_URL set, it uses that running
 * server instead and starts nothing. Results go to e2e/results (report.html, log.html).
 * Set E2E_HEADED=1 to watch the browser.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.E2E_PORT || 5189)
const external = process.env.E2E_BASE_URL
const baseUrl = external || `http://localhost:${port}/`
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const args = process.argv.slice(2)

if (!external && !existsSync(join(root, 'data', 'pharmaopt.db'))) {
  console.error('data/pharmaopt.db is missing: run `npm run db:build` first (the app seeds its local database from it).')
  process.exit(2)
}

let server = null
function stopServer() {
  if (!server || server.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' })
  else process.kill(-server.pid, 'SIGTERM')
}
process.on('exit', stopServer)
process.on('SIGINT', () => process.exit(130))

async function waitForServer(url, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (server && server.exitCode !== null) throw new Error(`Vite exited with code ${server.exitCode}`)
    try {
      if ((await fetch(url)).ok) return
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500))
  }
  throw new Error(`No answer from ${url} after ${timeoutMs / 1000}s`)
}

if (!external) {
  server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], {
    cwd: root,
    env: { ...process.env, VITE_DB_ADAPTER: 'sqlite' },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32'
  })
  server.stderr.on('data', d => process.stderr.write(`[vite] ${d}`))
  console.log(`Starting Vite (sqlite) on ${baseUrl} ...`)
}
await waitForServer(baseUrl)

const robotArgs = [
  '-m', 'robot',
  '--outputdir', join(root, 'e2e', 'results'),
  '--variable', `BASE_URL:${baseUrl}`,
  ...(process.env.E2E_HEADED ? ['--variable', 'HEADLESS:False'] : []),
  ...args,
  ...(args.some(a => a.endsWith('.robot') || (!a.startsWith('-') && existsSync(resolve(root, a)))) ? [] : [join(root, 'e2e', 'tests')])
]
const run = spawnSync(python, robotArgs, { cwd: root, stdio: 'inherit' })
if (run.error) console.error(`Could not run ${python}: ${run.error.message}. Install the tools with: pip install -r e2e/requirements.txt && rfbrowser init`)
process.exit(run.status ?? 1)
