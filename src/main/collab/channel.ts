// Transport pieces for collaboration: an end-to-end encrypted channel and a
// "link" abstraction that hides whether a peer is connected directly or
// through a relay server.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto'
import type WebSocket from 'ws'

/**
 * AES-256-GCM in both directions with keys derived from the invite token and
 * two fresh nonces. Every frame carries a strictly increasing counter, so frames
 * cannot be replayed or reordered. Only someone who knows the token can talk.
 */
export class SecureChannel {
  private sendCtr = 0n
  private recvCtr = 0n
  constructor(
    private readonly sendKey: Buffer,
    private readonly recvKey: Buffer
  ) {}

  seal(obj: unknown): Buffer {
    const iv = Buffer.alloc(12)
    iv.writeBigUInt64BE(this.sendCtr++, 4)
    const c = createCipheriv('aes-256-gcm', this.sendKey, iv)
    const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()])
    return Buffer.concat([iv.subarray(4), ct, c.getAuthTag()])
  }

  open(buf: Buffer): Record<string, unknown> {
    if (buf.length < 24) throw new Error('short frame')
    const ctr = buf.readBigUInt64BE(0)
    if (ctr !== this.recvCtr) throw new Error('out-of-order frame')
    const iv = Buffer.alloc(12)
    buf.copy(iv, 4, 0, 8)
    const d = createDecipheriv('aes-256-gcm', this.recvKey, iv)
    d.setAuthTag(buf.subarray(buf.length - 16))
    const pt = Buffer.concat([d.update(buf.subarray(8, buf.length - 16)), d.final()])
    this.recvCtr++
    return JSON.parse(pt.toString('utf8'))
  }
}

export function newNonce(): Buffer {
  return randomBytes(16)
}

export function deriveKeys(token: Buffer, nonceGuest: Buffer, nonceHost: Buffer): { g2h: Buffer; h2g: Buffer } {
  const okm = Buffer.from(hkdfSync('sha256', token, Buffer.concat([nonceGuest, nonceHost]), 'texide-collab-v1', 64))
  return { g2h: okm.subarray(0, 32), h2g: okm.subarray(32, 64) }
}

export function plain(obj: unknown): Buffer {
  return Buffer.from(JSON.stringify(obj), 'utf8')
}

export function parsePlain(buf: Buffer): Record<string, unknown> | null {
  try {
    const j = JSON.parse(buf.toString('utf8'))
    return j && typeof j === 'object' ? j : null
  } catch {
    return null
  }
}

/** One peer connection, direct or relayed. */
export interface Link {
  readonly remote: string
  send(data: Buffer): void
  close(code?: number, reason?: string): void
  onMessage(cb: (data: Buffer) => void): void
  onClose(cb: () => void): void
}

export function wsLink(ws: WebSocket, remote: string): Link {
  return {
    remote,
    send: (d) => {
      if (ws.readyState === ws.OPEN) ws.send(d, { binary: true })
    },
    close: (code, reason) => {
      try {
        ws.close(code ?? 1000, reason)
      } catch {
        /* already closed */
      }
    },
    onMessage: (cb) => ws.on('message', (d: Buffer | ArrayBuffer | Buffer[]) => cb(Buffer.isBuffer(d) ? d : Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d))),
    onClose: (cb) => ws.on('close', cb)
  }
}

// Relay framing between the relay server and the host: [type u8][connection id u32][payload].
export const RELAY_OPEN = 1
export const RELAY_DATA = 2
export const RELAY_CLOSE = 3

export function relayFrame(type: number, id: number, payload?: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt8(type, 0)
  head.writeUInt32BE(id, 1)
  return payload ? Buffer.concat([head, payload]) : head
}
