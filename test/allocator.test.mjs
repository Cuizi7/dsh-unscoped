import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  allocateUnscopedSessionDir,
  formatSessionDirName,
  resolveUnscopedRootDir,
} from '../lib/allocator.js'

test('resolveUnscopedRootDir prefers explicit rootDir, then DSH_HOME, then ~/.dsh', () => {
  assert.equal(
    resolveUnscopedRootDir('/custom/unscoped', { DSH_HOME: '/ignored' }),
    '/custom/unscoped',
  )
  assert.equal(
    resolveUnscopedRootDir(undefined, { DSH_HOME: '/tmp/dsh-custom' }),
    path.resolve('/tmp/dsh-custom', 'unscoped-sessions'),
  )
  assert.equal(
    resolveUnscopedRootDir('   ', { DSH_HOME: '   ' }),
    path.join(os.homedir(), '.dsh', 'unscoped-sessions'),
  )
})

test('formatSessionDirName emits local YYYYMMDD-HHmmss-<6hex>', () => {
  const dt = new Date(2026, 11, 28, 14, 35, 9)
  assert.equal(formatSessionDirName(dt, 'A3F91C'), '20261228-143509-a3f91c')
})

test('allocation rejects a symlinked root without creating children at its destination', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unscoped-alloc-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const rootDir = path.join(tmp, 'link')
  fs.symlinkSync(tmp, rootDir, 'dir')
  await assert.rejects(allocateUnscopedSessionDir({ rootDir }), {
    message: `Unscoped sessions root "${rootDir}" exists and is not a real directory`,
  })
  assert.deepEqual(fs.readdirSync(tmp), ['link'])
})

test('allocateUnscopedSessionDir creates 0700 root and child, canonicalizes path, and retries on EEXIST', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unscoped-alloc-'))
  try {
    const dshHome = path.join(tmp, 'dsh-home')
    const seq = ['111111', '111111', '222222']
    let idx = 0
    const now = new Date(2026, 11, 28, 16, 0, 0)
    const first = await allocateUnscopedSessionDir({
      env: { DSH_HOME: dshHome },
      now,
      randomHex: () => seq[idx++],
    })
    const second = await allocateUnscopedSessionDir({
      env: { DSH_HOME: dshHome },
      now,
      randomHex: () => seq[idx++],
    })
    assert.match(path.basename(first), /^20261228-160000-111111$/)
    assert.match(path.basename(second), /^20261228-160000-222222$/)
    assert.equal(first, fs.realpathSync(first))
    assert.equal(fs.statSync(path.dirname(first)).mode & 0o777, 0o700)
    assert.equal(fs.statSync(first).mode & 0o777, 0o700)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
