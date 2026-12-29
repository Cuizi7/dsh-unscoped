import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

assert.equal(pkg.name, 'dsh-unscoped')
assert.deepEqual(pkg.dependencies ?? {}, {}, 'runtime dependencies must remain empty')
assert.equal(pkg.engines?.dsh, '^0.4.0-0')

for (const rel of [
  'lib/index.js',
  'client/client.js',
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
]) {
  const full = path.join(ROOT, rel)
  assert.ok(fs.existsSync(full), `missing required artifact: ${rel}`)
}

const iconBytes = fs.statSync(path.join(ROOT, 'icon.svg')).size
assert.ok(iconBytes > 0 && iconBytes <= 256 * 1024, `icon.svg size out of range: ${iconBytes}`)

for (const localeFile of ['locale/en.json', 'locale/zh.json']) {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, localeFile), 'utf8'))
  assert.ok(typeof data.meta?.title === 'string' && data.meta.title.length > 0)
  assert.ok(typeof data.meta?.description === 'string' && data.meta.description.length > 0)
}

const clientBundle = fs.readFileSync(path.join(ROOT, 'client/client.js'), 'utf8')
assert.ok(
  !clientBundle.includes('@deepseek-ai/'),
  'client bundle must not import @deepseek-ai/*',
)
assert.ok(!clientBundle.includes('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED'))

const cacheDir = path.join(os.tmpdir(), 'dsh-unscoped-npm-cache')
const packJson = execFileSync(
  'npm',
  ['pack', '--dry-run', '--json', '--cache', cacheDir],
  { cwd: ROOT, encoding: 'utf8' },
)
const packed = JSON.parse(packJson)
const filePaths = new Set((packed[0]?.files ?? []).map((entry) => entry.path))
for (const expected of [
  'package.json',
  'cordis.patch.yml',
  'icon.svg',
  'locale/en.json',
  'locale/zh.json',
  'lib/index.js',
  'client/client.js',
]) {
  assert.ok(filePaths.has(expected), `npm pack output missing ${expected}`)
}

console.log(JSON.stringify({ ok: true, packedFiles: filePaths.size }))
