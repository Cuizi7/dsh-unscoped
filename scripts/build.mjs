import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC_DIR = path.join(ROOT, 'src')
const LIB_DIR = path.join(ROOT, 'lib')
const CLIENT_DIR = path.join(ROOT, 'client')

fs.rmSync(LIB_DIR, { recursive: true, force: true })
fs.rmSync(CLIENT_DIR, { recursive: true, force: true })
fs.mkdirSync(LIB_DIR, { recursive: true })
fs.mkdirSync(CLIENT_DIR, { recursive: true })

const hostEntries = fs
  .readdirSync(SRC_DIR)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
  .map((file) => path.join(SRC_DIR, file))

await build({
  entryPoints: hostEntries,
  outdir: LIB_DIR,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  bundle: false,
  sourcemap: false,
})

const clientResult = await build({
  entryPoints: [path.join(SRC_DIR, 'client.tsx')],
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  bundle: true,
  write: false,
  sourcemap: false,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
})

const cjsBody = clientResult.outputFiles[0].text
const wrappedClient = [
  'window.__ModuleLoader__.load({',
  '  id: "dsh-unscoped",',
  '  factory(require) {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  cjsBody,
  '    return module.exports;',
  '  },',
  '});',
  '',
].join('\n')

fs.writeFileSync(path.join(CLIENT_DIR, 'client.js'), wrappedClient, 'utf8')
