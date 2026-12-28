import type { IncomingMessage, ServerResponse } from 'node:http'
import { executeMaterializeOrRestore, type UnscopedHostConfig } from './materialize.js'
import { MATERIALIZE_PATH, PLUGIN_NAME } from './shared.js'

export const name = PLUGIN_NAME
export const inject = ['webServer', 'sessionController']

const MAX_BODY_BYTES = 64 * 1024

class PayloadTooLargeError extends Error {}

function isOwnerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null) return false
  if ('principal' in peer && (peer as { principal?: unknown }).principal !== undefined) {
    const principal = (peer as { principal?: { kind?: unknown } }).principal
    return principal?.kind === 'owner'
  }
  return (peer as { role?: unknown }).role === 'owner'
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    const onData = (chunk: Buffer | string) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      total += buf.byteLength
      if (total > maxBytes) {
        done = true
        cleanup()
        reject(new PayloadTooLargeError('Request body exceeds 64 KiB'))
        return
      }
      chunks.push(buf)
    }
    const onEnd = () => {
      if (done) return
      done = true
      cleanup()
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (err: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(err)
    }
    const cleanup = () => {
      req.off?.('data', onData)
      req.off?.('end', onEnd)
      req.off?.('error', onError)
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

export function apply(ctx: Record<string, any>, config?: UnscopedHostConfig): void {
  if (config?.rootDir !== undefined && typeof config.rootDir !== 'string') {
    throw new TypeError(`${PLUGIN_NAME}: config.rootDir must be a string when provided`)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: MATERIALIZE_PATH,
        auth: 'required',
        handler: async (req: IncomingMessage, res: ServerResponse, peer?: unknown) => {
          if (!isOwnerPeer(peer)) {
            sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Owner role required' })
            return
          }
          if (req.method !== 'POST') {
            sendJson(
              res,
              405,
              { ok: false, code: 'method-not-allowed', message: 'POST required' },
              { allow: 'POST' },
            )
            return
          }

          let rawText: string
          try {
            rawText = await readBoundedBody(req, MAX_BODY_BYTES)
          } catch (err: unknown) {
            if (err instanceof PayloadTooLargeError) {
              sendJson(res, 413, { ok: false, code: 'payload-too-large', message: err.message })
              return
            }
            sendJson(res, 400, { ok: false, code: 'bad-request', message: 'Failed to read request body' })
            return
          }

          let parsed: unknown
          try {
            parsed = rawText.trim().length === 0 ? {} : JSON.parse(rawText)
          } catch {
            sendJson(res, 400, { ok: false, code: 'invalid-json', message: 'Malformed JSON body' })
            return
          }

          const outcome = await executeMaterializeOrRestore(ctx, config, parsed)
          sendJson(res, outcome.status, outcome.body)
        },
      }),
    `${PLUGIN_NAME}: materialize route`,
  )
}

