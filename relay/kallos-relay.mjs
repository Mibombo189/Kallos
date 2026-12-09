#!/usr/bin/env node
// Kallos collaboration relay.
//
// Lets collaborators reach a project owner's Kallos from anywhere on the
// internet without port forwarding. The relay only forwards opaque frames:
// everything after the first "hello" is end-to-end encrypted with the
// collaborator's invite token, so the relay cannot read or change projects.
//
//   npm install            (installs "ws")
//   node kallos-relay.mjs --port 8080
//
// Put it behind HTTPS (e.g. a reverse proxy, or a host that terminates TLS) and
// enter wss://your-relay.example.com in Kallos › Collaboration › Connection.
//
// Owner:        wss://relay/host?room=<project id>&key=<secret>
// Collaborator: wss://relay/join?room=<project id>
// Frames between relay and owner: [type u8][connection id u32][payload]
//   1 = a collaborator connected, 2 = data, 3 = a collaborator disconnected.

import { createHash } from 'crypto'
import { createServer } from 'http'
import { WebSocketServer } from 'ws'

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : (process.env[`RELAY_${name.toUpperCase()}`] ?? def)
}
const PORT = Number(arg('port', process.env.PORT ?? 8080))
const MAX_GUESTS = Number(arg('max-guests', 50))
const MAX_PAYLOAD = 256 * 1024 * 1024

const OPEN = 1
const DATA = 2
const CLOSE = 3

/** room id -> { keyHash, host (ws|null), guests: Map<id, ws>, nextId } */
const rooms = new Map()

const frame = (type, id, payload) => {
  const head = Buffer.alloc(5)
  head.writeUInt8(type, 0)
  head.writeUInt32BE(id, 1)
  return payload ? Buffer.concat([head, payload]) : head
}
const sha = (s) => createHash('sha256').update(String(s)).digest('hex')
const log = (...a) => console.log(new Date().toISOString(), ...a)

const http = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end(`Kallos relay: ${rooms.size} room(s)\n`)
})
const wss = new WebSocketServer({ server: http, maxPayload: MAX_PAYLOAD })

wss.on('connection', (ws, req) => {
  const url = new URL(req.url ?? '/', 'http://relay')
  const room = url.searchParams.get('room') ?? ''
  if (!/^[\w-]{8,64}$/.test(room)) return ws.close(4400, 'bad room')

  if (url.pathname === '/host') {
    const key = url.searchParams.get('key') ?? ''
    if (key.length < 16) return ws.close(4401, 'bad key')
    let r = rooms.get(room)
    if (!r) {
      r = { keyHash: sha(key), host: null, guests: new Map(), nextId: 1 }
      rooms.set(room, r)
    }
    // The first owner to use a room claims it with their secret; later owners must match.
    if (r.keyHash !== sha(key)) return ws.close(4009, 'this project is registered to another owner')
    if (r.host) r.host.close(4009, 'this project was opened on another computer')
    r.host = ws
    log('host up', room)
    ws.on('message', (d) => {
      if (!Buffer.isBuffer(d) || d.length < 5) return
      const type = d.readUInt8(0)
      const id = d.readUInt32BE(1)
      const g = r.guests.get(id)
      if (!g) return
      if (type === DATA) g.send(d.subarray(5), { binary: true })
      else if (type === CLOSE) g.close(4001, 'closed by owner')
    })
    ws.on('close', () => {
      if (r.host !== ws) return
      r.host = null
      for (const g of r.guests.values()) g.close(4001, 'host-closed')
      r.guests.clear()
      log('host down', room)
      // Forget idle rooms after a day so the claim does not live forever.
      setTimeout(() => {
        if (rooms.get(room) === r && !r.host) rooms.delete(room)
      }, 24 * 3600 * 1000).unref()
    })
    return
  }

  if (url.pathname === '/join') {
    const r = rooms.get(room)
    if (!r?.host) return ws.close(4001, 'host-closed')
    if (r.guests.size >= MAX_GUESTS) return ws.close(4429, 'too many collaborators')
    const id = r.nextId++
    r.guests.set(id, ws)
    r.host.send(frame(OPEN, id), { binary: true })
    ws.on('message', (d) => {
      if (r.host && Buffer.isBuffer(d)) r.host.send(frame(DATA, id, d), { binary: true })
    })
    ws.on('close', () => {
      r.guests.delete(id)
      r.host?.send(frame(CLOSE, id), { binary: true })
    })
    return
  }
  ws.close(4404, 'unknown path')
})

http.listen(PORT, () => log(`Kallos relay listening on :${PORT}`))
