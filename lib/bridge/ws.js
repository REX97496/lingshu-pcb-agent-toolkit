/**
 * Minimal RFC 6455 WebSocket server primitives.
 *
 * The DSH plugin cannot rely on the `ws` package being resolvable from the
 * profile's node_modules, so the easyeda-bridge compatible endpoint is built on
 * Node's own `http` upgrade event and the framing code below.
 *
 * Scope: text/binary messages, fragmentation, protocol ping/pong and close.
 * No extensions (permessage-deflate) are negotiated.
 */
import { createHash } from 'node:crypto'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024

export const OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
}

/**
 * @param {string} key the client's Sec-WebSocket-Key
 * @returns {string} the Sec-WebSocket-Accept value
 */
export function acceptKey(key) {
  return createHash('sha1').update(key + WS_GUID).digest('base64')
}

/**
 * Build the 101 response for an upgrade request.
 * @param {import('node:http').IncomingMessage} req
 * @returns {string | null} the response head, or null when the request is not a valid upgrade
 */
export function handshakeResponse(req) {
  const key = req.headers['sec-websocket-key']
  if (typeof key !== 'string' || key.trim().length === 0) return null
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return null
  const version = String(req.headers['sec-websocket-version'] || '13')
  if (version !== '13') return null
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key.trim())}`,
  ]
  const offered = req.headers['sec-websocket-protocol']
  if (typeof offered === 'string' && offered.trim().length > 0) {
    // EasyEDA's sys_WebSocket may offer sub-protocols; echoing the first one
    // keeps strict browser clients happy without implementing semantics.
    lines.push(`Sec-WebSocket-Protocol: ${offered.split(',')[0].trim()}`)
  }
  return lines.join('\r\n') + '\r\n\r\n'
}

class FrameReader {
  /** @param {(opcode: number, payload: Buffer) => void} onFrame */
  constructor(onFrame) {
    this.onFrame = onFrame
    this.buffer = Buffer.alloc(0)
    this.fragments = []
    this.fragmentsLength = 0
    this.fragmentOpcode = null
    this.failed = false
  }

  /** @param {Buffer} chunk */
  push(chunk) {
    if (this.failed) return
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    this.drain()
  }

  fail(error) {
    this.failed = true
    this.error = error
  }

  drain() {
    while (!this.failed) {
      if (this.buffer.length < 2) return
      const b0 = this.buffer[0]
      const b1 = this.buffer[1]
      const fin = (b0 & 0x80) !== 0
      const rsv = b0 & 0x70
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let length = b1 & 0x7f
      let offset = 2
      if (rsv !== 0) {
        this.fail(new Error('websocket: unsupported reserved bits'))
        return
      }
      if (!masked) {
        this.fail(new Error('websocket: client frames must be masked'))
        return
      }
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        const large = this.buffer.readBigUInt64BE(2)
        if (large > BigInt(MAX_MESSAGE_BYTES)) {
          this.fail(new Error('websocket: frame too large'))
          return
        }
        length = Number(large)
        offset = 10
      }
      if (length > MAX_MESSAGE_BYTES) {
        this.fail(new Error('websocket: frame too large'))
        return
      }
      if (this.buffer.length < offset + 4 + length) return
      const mask = this.buffer.subarray(offset, offset + 4)
      offset += 4
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length))
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] ^= mask[index & 3]
      }
      this.buffer = this.buffer.subarray(offset + length)
      this.acceptFrame(fin, opcode, payload)
    }
  }

  acceptFrame(fin, opcode, payload) {
    if (opcode === OPCODE.PING || opcode === OPCODE.PONG || opcode === OPCODE.CLOSE) {
      this.onFrame(opcode, payload)
      return
    }
    if (opcode === OPCODE.CONTINUATION) {
      if (this.fragmentOpcode === null) {
        this.fail(new Error('websocket: unexpected continuation frame'))
        return
      }
      this.fragments.push(payload)
      this.fragmentsLength += payload.length
      if (this.fragmentsLength > MAX_MESSAGE_BYTES) {
        this.fail(new Error('websocket: message too large'))
        return
      }
      if (fin) {
        const complete = Buffer.concat(this.fragments)
        const composedOpcode = this.fragmentOpcode
        this.fragments = []
        this.fragmentsLength = 0
        this.fragmentOpcode = null
        this.onFrame(composedOpcode, complete)
      }
      return
    }
    if (opcode !== OPCODE.TEXT && opcode !== OPCODE.BINARY) {
      this.fail(new Error(`websocket: unsupported opcode ${opcode}`))
      return
    }
    if (!fin) {
      this.fragmentOpcode = opcode
      this.fragments = [payload]
      this.fragmentsLength = payload.length
      return
    }
    this.onFrame(opcode, payload)
  }
}

/**
 * One accepted WebSocket connection.
 */
export class WebSocketConnection {
  /**
   * @param {import('node:net').Socket} socket upgraded socket
   * @param {Buffer} head bytes already read by the HTTP parser
   * @param {{ onMessage?: (text: string) => void, onClose?: () => void, onError?: (error: Error) => void }} handlers
   */
  constructor(socket, head, handlers = {}) {
    this.socket = socket
    this.handlers = handlers
    this.closed = false
    this.reader = new FrameReader((opcode, payload) => this.handleFrame(opcode, payload))
    socket.setNoDelay(true)
    socket.setTimeout(0)
    socket.on('data', (chunk) => {
      try {
        this.reader.push(chunk)
        if (this.reader.failed) this.terminate(this.reader.error)
      } catch (error) {
        this.terminate(error)
      }
    })
    socket.on('error', (error) => {
      try {
        this.handlers.onError?.(error)
      } finally {
        this.finish()
      }
    })
    socket.on('close', () => this.finish())
    if (head && head.length > 0) this.reader.push(head)
  }

  handleFrame(opcode, payload) {
    if (opcode === OPCODE.PING) {
      this.sendFrame(OPCODE.PONG, payload)
      return
    }
    if (opcode === OPCODE.PONG) return
    if (opcode === OPCODE.CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
      this.closeFrame(code)
      return
    }
    if (opcode === OPCODE.TEXT) {
      try {
        this.handlers.onMessage?.(payload.toString('utf8'))
      } catch (error) {
        this.handlers.onError?.(error)
      }
      return
    }
    if (opcode === OPCODE.BINARY) {
      // The bridge protocol is JSON over text frames; binary is ignored.
      return
    }
  }

  /** @param {number} opcode @param {Buffer} payload */
  sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.alloc(2)
      header[1] = length
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[1] = 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    header[0] = 0x80 | opcode
    try {
      this.socket.write(Buffer.concat([header, payload]))
    } catch (error) {
      this.handlers.onError?.(error)
    }
  }

  /** @param {string} text */
  sendText(text) {
    this.sendFrame(OPCODE.TEXT, Buffer.from(text, 'utf8'))
  }

  /** @param {unknown} value */
  sendJson(value) {
    this.sendText(JSON.stringify(value))
  }

  /** @param {number} [code] @param {string} [reason] */
  close(code = 1000, reason = '') {
    if (this.closed) return
    this.closeFrame(code, reason)
  }

  closeFrame(code, reason = '') {
    if (this.closed) return
    const reasonBytes = Buffer.from(String(reason || ''), 'utf8').subarray(0, 120)
    const payload = Buffer.alloc(2 + reasonBytes.length)
    payload.writeUInt16BE(code, 0)
    reasonBytes.copy(payload, 2)
    this.sendFrame(OPCODE.CLOSE, payload)
    this.closed = true
    try {
      this.socket.end()
    } catch {
      /* already gone */
    }
    this.handlers.onClose?.()
  }

  terminate(error) {
    if (this.closed) return
    if (error) this.handlers.onError?.(error)
    this.closed = true
    try {
      this.socket.destroy()
    } catch {
      /* already gone */
    }
    this.handlers.onClose?.()
  }

  finish() {
    if (this.closed) return
    this.closed = true
    this.handlers.onClose?.()
  }
}

/**
 * Complete the HTTP upgrade and attach a WebSocketConnection.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} head
 * @param {ConstructorParameters<typeof WebSocketConnection>[2]} handlers
 * @returns {WebSocketConnection | null}
 */
export function acceptUpgrade(req, socket, head, handlers) {
  const response = handshakeResponse(req)
  if (response === null) {
    try {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    } catch {
      /* ignore */
    }
    socket.destroy()
    return null
  }
  socket.write(response)
  return new WebSocketConnection(socket, head, handlers)
}
