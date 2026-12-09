/**
 * Écrit dans dist/sw.js la liste de tous les fichiers du build et une version (empreinte
 * de leur contenu) : le service worker met toute l'application en cache à l'installation,
 * et une nouvelle version remplace proprement l'ancienne.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const SKIP = [/^sw\.js$/, /\.map$/, /^\.vite\//]

function listFiles(dir, root = dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return listFiles(full, root)
    return [path.relative(root, full).split(path.sep).join('/')]
  })
}

export function precachePlugin() {
  let outDir = 'dist'
  return {
    name: 'pharmaopt-precache',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js')
      if (!existsSync(swPath)) return
      const files = listFiles(outDir).filter(file => !SKIP.some(re => re.test(file))).sort()
      const hash = createHash('sha256')
      for (const file of files) hash.update(file).update(readFileSync(path.join(outDir, file)))
      const version = hash.digest('hex').slice(0, 12)
      const sw = readFileSync(swPath, 'utf8')
        .replace("'__PRECACHE_VERSION__'", JSON.stringify(version))
        .replace('[] /* __PRECACHE_LIST__ */', JSON.stringify(['./', ...files]))
      writeFileSync(swPath, sw)
      this.info?.(`service worker : ${files.length} fichiers en cache hors ligne (version ${version})`)
    }
  }
}
