import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SupabaseAdapter } from './SupabaseAdapter.js'
import { DatabaseAdapter } from './DatabaseAdapter.js'

function sourceFiles(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(js|vue)$/.test(name) && !/\.test\.js$/.test(name) ? [path] : []
  })
}

describe('adapter engine', () => {
  it('identifies Supabase without relying on the class name', () => {
    expect(new SupabaseAdapter({ url: 'http://localhost', anonKey: 'test' }).engine).toBe('supabase')
    expect(new DatabaseAdapter().engine).toBeNull()
  })

  // Le build de production minifie les noms de classe : « constructor.name ===
  // 'SupabaseAdapter' » y est toujours faux (pos_settings lu avec id=eq.local, erreur 42703).
  it('is never detected through constructor.name in the app sources', () => {
    const offenders = sourceFiles(join(process.cwd(), 'src'))
      .filter(file => /constructor\.name\s*===/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })
})
