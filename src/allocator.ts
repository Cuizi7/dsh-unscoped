import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export interface AllocateSessionDirOptions {
  readonly rootDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly now?: Date
  readonly randomHex?: () => string
  readonly maxAttempts?: number
}

function expandHome(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function resolveUnscopedRootDir(
  rootDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = typeof rootDir === 'string' ? rootDir.trim() : ''
  if (explicit.length > 0) {
    return path.resolve(expandHome(explicit))
  }
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (fromEnv.length > 0) {
    return path.resolve(expandHome(fromEnv), 'unscoped-sessions')
  }
  return path.join(os.homedir(), '.dsh', 'unscoped-sessions')
}

export function formatSessionDirName(now: Date, hex6: string): string {
  const normalizedHex = hex6.trim().toLowerCase()
  if (!/^[0-9a-f]{6}$/.test(normalizedHex)) {
    throw new Error(`Invalid 6-char hex suffix: "${hex6}"`)
  }
  const yyyy = String(now.getFullYear()).padStart(4, '0')
  const mm = pad2(now.getMonth() + 1)
  const dd = pad2(now.getDate())
  const hh = pad2(now.getHours())
  const mi = pad2(now.getMinutes())
  const ss = pad2(now.getSeconds())
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}-${normalizedHex}`
}

async function ensureRootDir(root: string): Promise<void> {
  let existed = true
  try {
    const info = await lstat(root)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Unscoped sessions root "${root}" exists and is not a real directory`)
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    existed = false
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (!existed) {
    await chmod(root, 0o700)
  }
}

export async function allocateUnscopedSessionDir(
  options: AllocateSessionDirOptions = {},
): Promise<string> {
  const root = resolveUnscopedRootDir(options.rootDir, options.env)
  await ensureRootDir(root)

  const maxAttempts = options.maxAttempts ?? 5
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`Invalid maxAttempts: ${String(maxAttempts)}`)
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const now = options.now ?? new Date()
    const hex = options.randomHex ? options.randomHex() : randomBytes(3).toString('hex')
    const candidate = path.join(root, formatSessionDirName(now, hex))
    try {
      await mkdir(candidate, { mode: 0o700 })
      await chmod(candidate, 0o700)
      return await realpath(candidate)
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        continue
      }
      throw err
    }
  }

  throw new Error(`Failed to allocate unique unscoped session directory after ${maxAttempts} attempts`)
}
