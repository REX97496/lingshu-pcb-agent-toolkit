/**
 * A dependency-free implementation of the `easyeda-bridge` server protocol.
 *
 * Compatible endpoints (same contract as easyeda/easyeda-api-skill):
 *   GET  /health
 *   GET  /eda-windows
 *   POST /eda-windows/select  { windowId }
 *   POST /execute             { code, windowId?, timeoutMs? }
 *   WS   /eda                 EasyEDA gateway extension channel
 *   WS   /agent               optional agent channel (execute/result/error)
 *
 * The EasyEDA gateway registers itself with `{ type: 'register', windowId }`;
 * code requests travel as `{ type: 'execute', id, code }` and answers as
 * `{ type: 'result' | 'error', id, result | error }`.
 */
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { acceptUpgrade } from './ws.js'
import {
  DEFAULT_PORT_END,
  DEFAULT_PORT_START,
  DEFAULT_TIMEOUT_MS,
  MAX_CODE_LENGTH,
  MAX_TIMEOUT_MS,
  SERVICE_ID,
} from './protocol.js'

const BODY_LIMIT = 2 * 1024 * 1024

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} payload */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/** @param {import('node:http').ServerResponse} res */
function sendCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

/** @param {import('node:http').IncomingMessage} req @returns {Promise<any>} */
async function readJsonBody(req) {
  /** @type {Buffer[]} */
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > BODY_LIMIT) throw new Error('request body too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return {}
  return JSON.parse(text)
}

export class BridgeServer {
  /**
   * @param {{ host?: string, portStart?: number, portEnd?: number, logger?: Console }} [options]
   */
  constructor(options = {}) {
    this.host = options.host || '127.0.0.1'
    this.portStart = Number(options.portStart) || DEFAULT_PORT_START
    this.portEnd = Number(options.portEnd) || DEFAULT_PORT_END
    this.logger = options.logger || console
    this.port = null
    /** @type {Map<string, { ws: import('./ws.js').WebSocketConnection, connectedAt: number }>} */
    this.windows = new Map()
    /** @type {Set<import('./ws.js').WebSocketConnection>} */
    this.unregistered = new Set()
    /** @type {Map<string, { resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, windowId: string }>} */
    this.pending = new Map()
    /** @type {Set<import('node:net').Socket>} */
    this.sockets = new Set()
    this.activeWindowId = null
    this.server = null
    this.closed = false
    this.startedAt = null
    this.lastMessageAt = null
    this.lastResetAt = null
  }

  /**
   * Listen on the first free port in the configured range.
   * @returns {Promise<number>}
   */
  async listen() {
    if (this.server) return /** @type {number} */ (this.port)
    let lastError = null
    for (let port = this.portStart; port <= this.portEnd; port += 1) {
      try {
        const server = createServer((req, res) => this.handleRequest(req, res))
        server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
        server.on('connection', (socket) => {
          this.sockets.add(socket)
          socket.on('close', () => this.sockets.delete(socket))
        })
        await new Promise((resolve, reject) => {
          const onError = (error) => {
            server.removeListener('listening', onListening)
            reject(error)
          }
          const onListening = () => {
            server.removeListener('error', onError)
            resolve(undefined)
          }
          server.once('error', onError)
          server.once('listening', onListening)
          server.listen(port, this.host)
        })
        this.server = server
        this.port = port
        this.startedAt = Date.now()
        this.closed = false
        return port
      } catch (error) {
        lastError = error
        if (error && error.code !== 'EADDRINUSE') throw error
      }
    }
    throw new Error(
      `easyeda-bridge: no free port in ${this.portStart}-${this.portEnd}` +
        (lastError && lastError.message ? ` (${lastError.message})` : ''),
    )
  }

  /** @returns {boolean} */
  get edaConnected() {
    return this.windows.size > 0 || this.unregistered.size > 0
  }

  /** @returns {{ windowId: string, connected: boolean, active: boolean }[]} */
  listWindows() {
    const windows = []
    for (const [windowId, entry] of this.windows) {
      windows.push({ windowId, connected: !entry.ws.closed, active: windowId === this.activeWindowId })
    }
    return windows
  }

  health() {
    return {
      service: SERVICE_ID,
      status: 'ok',
      edaConnected: this.edaConnected,
      edaWindowCount: this.windows.size,
      activeWindowId: this.activeWindowId,
      pendingRequests: this.pending.size,
      port: this.port,
      protocolVersion: 1,
      plugin: '@dsh-eda/bridge',
      startedAt: this.startedAt,
      lastMessageAt: this.lastMessageAt,
      lastResetAt: this.lastResetAt,
      windows: this.listWindows(),
      timestamp: Date.now(),
    }
  }

  /**
   * Select the EasyEDA window that receives code by default.
   * @param {string} windowId
   */
  selectWindow(windowId) {
    if (!this.windows.has(windowId)) {
      throw new Error(`EDA window "${windowId}" not found`)
    }
    this.activeWindowId = windowId
    return { success: true, activeWindowId: windowId }
  }

  /**
   * Execute JavaScript inside the connected EasyEDA client.
   * @param {string} code
   * @param {{ windowId?: string, timeoutMs?: number }} [options]
   * @returns {Promise<unknown>}
   */
  execute(code, options = {}) {
    if (typeof code !== 'string' || code.trim().length === 0) {
      return Promise.reject(new Error('Missing "code" field (string)'))
    }
    if (code.length > MAX_CODE_LENGTH) {
      return Promise.reject(new Error(`Code is too long (${code.length} > ${MAX_CODE_LENGTH} bytes)`))
    }
    const windowId = options.windowId || this.activeWindowId || this.firstWindowId()
    if (!windowId) {
      const error = new Error(
        'No EasyEDA window connected. Install the run-api-gateway extension in EasyEDA Pro and keep the client open.',
      )
      error.code = 'EDA_NO_WINDOW'
      error.diagnostics = this.#diagnostics()
      return Promise.reject(error)
    }
    const entry = this.windows.get(windowId)
    if (!entry || entry.ws.closed) {
      const error = new Error(`EDA window "${windowId}" is no longer connected`)
      error.code = 'EDA_NO_WINDOW'
      error.diagnostics = this.#diagnostics()
      return Promise.reject(error)
    }
    const timeoutMs = clampTimeout(options.timeoutMs)
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const diagnostics = this.#diagnostics()
        this.pending.delete(id)
        const error = new Error(
          `Request ${id} timed out after ${timeoutMs}ms (pendingRequests=${diagnostics.pendingRequests}, ` +
            `edaWindowCount=${diagnostics.edaWindowCount}, lastMessageAt=${diagnostics.lastMessageAt ?? 'never'})`,
        )
        error.code = 'EDA_TIMEOUT'
        error.diagnostics = diagnostics
        reject(error)
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.pending.set(id, { resolve, reject, timer, windowId })
      try {
        entry.ws.sendJson({ type: 'execute', id, code, windowId, timestamp: Date.now() })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** @returns {string | undefined} */
  firstWindowId() {
    for (const [windowId, entry] of this.windows) {
      if (!entry.ws.closed) return windowId
    }
    return undefined
  }

  /** Diagnostics attached to timeout/no-window errors and returned by health(). */
  #diagnostics() {
    return {
      pendingRequests: this.pending.size,
      edaWindowCount: this.windows.size,
      activeWindowId: this.activeWindowId,
      lastMessageAt: this.lastMessageAt,
      modalDialog: null,
    }
  }

  /**
   * Reject every waiting request without closing the extension connection.
   * The extension may still be alive but stuck on a modal dialog; draining
   * lets the next request start from a clean pending map.
   * @param {string} [reason]
   */
  drain(reason = 'manual drain') {
    let drained = 0
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      const error = new Error(`Bridge queue drained: ${reason}`)
      error.code = 'EDA_DRAINED'
      error.diagnostics = this.#diagnostics()
      pending.reject(error)
      drained += 1
    }
    return { drained, pendingRequests: this.pending.size, ...this.#diagnostics() }
  }

  /**
   * Drain pending requests and drop every EasyEDA WebSocket, keeping the HTTP
   * listener alive so the extension can reconnect and register again.
   * @param {string} [reason]
   */
  reset(reason = 'manual reset') {
    const before = this.#diagnostics()
    const drained = this.drain(reason).drained
    let closedWindows = 0
    for (const entry of this.windows.values()) {
      try {
        entry.ws.close(4001, 'bridge reset')
      } catch {
        /* ignore */
      }
      closedWindows += 1
    }
    for (const connection of this.unregistered) {
      try {
        connection.close(4001, 'bridge reset')
      } catch {
        /* ignore */
      }
    }
    this.windows.clear()
    this.unregistered.clear()
    this.activeWindowId = null
    this.lastResetAt = Date.now()
    return {
      reset: true,
      reason,
      drained,
      closedWindows,
      before,
      pendingRequests: 0,
      edaWindowCount: 0,
      activeWindowId: null,
      lastResetAt: this.lastResetAt,
      port: this.port,
    }
  }

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  async handleRequest(req, res) {
    sendCors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)
    try {
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
        sendJson(res, 200, this.health())
        return
      }
      if (req.method === 'GET' && url.pathname === '/eda-windows') {
        const windows = this.listWindows()
        sendJson(res, 200, {
          windows,
          activeWindowId: this.activeWindowId,
          count: this.windows.size,
          connected: this.edaConnected,
        })
        return
      }
      if (req.method === 'POST' && url.pathname === '/eda-windows/select') {
        const body = await readJsonBody(req)
        const windowId = body && body.windowId
        if (typeof windowId !== 'string' || windowId.length === 0) {
          sendJson(res, 400, { success: false, error: 'windowId is required' })
          return
        }
        sendJson(res, 200, this.selectWindow(windowId))
        return
      }
      if (req.method === 'POST' && url.pathname === '/execute') {
        const body = await readJsonBody(req)
        const code = body && body.code
        if (typeof code !== 'string' || code.trim().length === 0) {
          sendJson(res, 400, { success: false, error: 'Missing "code" field (string)' })
          return
        }
        try {
          const result = await this.execute(code, {
            windowId: typeof body.windowId === 'string' ? body.windowId : undefined,
            timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
          })
          sendJson(res, 200, {
            success: true,
            result,
            windowId: body.windowId || this.activeWindowId,
          })
        } catch (error) {
          const status = `${(error && error.message) || ''}`.includes('No EasyEDA window') ? 503 : 500
          sendJson(res, status, { success: false, error: (error && error.message) || String(error) })
        }
        return
      }
      sendJson(res, 404, { error: 'Not found' })
    } catch (error) {
      sendJson(res, 400, { success: false, error: (error && error.message) || String(error) })
    }
  }

  /** @param {import('node:http').IncomingMessage} req @param {import('node:stream').Duplex} socket @param {Buffer} head */
  handleUpgrade(req, socket, head) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (path !== '/eda' && path !== '/agent') {
      try {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      } catch {
        /* ignore */
      }
      socket.destroy()
      return
    }
    /** @type {{ connection: import('./ws.js').WebSocketConnection | null, queued: string[] }} */
    const holder = { connection: null, queued: [] }
    const connection = acceptUpgrade(req, socket, head, {
      onMessage: (text) => {
        if (holder.connection === null) holder.queued.push(text)
        else this.handleMessage(path, holder.connection, text)
      },
      onClose: () => {
        if (holder.connection !== null) this.handleClose(path, holder.connection)
      },
      onError: (error) => {
        this.logger.warn?.(`[eda-bridge] websocket error: ${error.message}`)
      },
    })
    if (connection === null) return
    holder.connection = connection
    if (path === '/eda') this.unregistered.add(connection)
    connection.sendJson({ type: 'handshake', service: SERVICE_ID, clientType: path === '/eda' ? 'eda' : 'agent' })
    for (const text of holder.queued.splice(0)) this.handleMessage(path, connection, text)
  }

  /**
   * @param {string} path
   * @param {import('./ws.js').WebSocketConnection} connection
   * @param {string} text
   */
  handleMessage(path, connection, text) {
    this.lastMessageAt = Date.now()
    let message
    try {
      message = JSON.parse(text)
    } catch {
      this.logger.warn?.('[eda-bridge] dropped non-JSON websocket message')
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.type === 'ping') {
      connection.sendJson({ type: 'pong', id: message.id, timestamp: Date.now() })
      return
    }
    if (message.type === 'pong') return
    if (path === '/eda') {
      if (message.type === 'register' && typeof message.windowId === 'string') {
        this.registerWindow(message.windowId, connection)
        return
      }
      this.handleEdaMessage(message, connection)
      return
    }
    this.handleAgentMessage(message, connection)
  }

  /**
   * @param {string} windowId
   * @param {import('./ws.js').WebSocketConnection} connection
   */
  registerWindow(windowId, connection) {
    this.unregistered.delete(connection)
    const existing = this.windows.get(windowId)
    if (existing && existing.ws !== connection) {
      try {
        existing.ws.close(4000, 'replaced by a newer connection')
      } catch {
        /* ignore */
      }
    }
    this.windows.set(windowId, { ws: connection, connectedAt: Date.now() })
    if (this.activeWindowId === null || !this.windows.has(this.activeWindowId)) {
      this.activeWindowId = windowId
    }
    this.logger.info?.(`[eda-bridge] EasyEDA window registered: ${windowId} (total ${this.windows.size})`)
  }

  /**
   * @param {any} message
   * @param {import('./ws.js').WebSocketConnection} connection
   */
  handleEdaMessage(message, connection) {
    if (message.type !== 'result' && message.type !== 'error') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.type === 'result') pending.resolve(message.result)
    else pending.reject(new Error(message.error || 'Unknown EasyEDA error'))
  }

  /**
   * @param {any} message
   * @param {import('./ws.js').WebSocketConnection} connection
   */
  handleAgentMessage(message, connection) {
    if (message.type === 'execute') {
      this.execute(message.code, { windowId: message.windowId, timeoutMs: message.timeoutMs })
        .then((result) => {
          connection.sendJson({ type: 'result', id: message.id, result, timestamp: Date.now() })
        })
        .catch((error) => {
          connection.sendJson({ type: 'error', id: message.id, error: error.message, timestamp: Date.now() })
        })
    }
  }

  /**
   * @param {string} path
   * @param {import('./ws.js').WebSocketConnection} connection
   */
  handleClose(path, connection) {
    this.unregistered.delete(connection)
    for (const [windowId, entry] of this.windows) {
      if (entry.ws === connection) {
        this.windows.delete(windowId)
        if (this.activeWindowId === windowId) {
          this.activeWindowId = this.firstWindowId() || null
        }
        for (const [id, pending] of this.pending) {
          if (pending.windowId === windowId) {
            clearTimeout(pending.timer)
            this.pending.delete(id)
            pending.reject(new Error(`EDA window "${windowId}" disconnected`))
          }
        }
      }
    }
  }

  /** Close the server and every live connection. */
  async close() {
    if (this.closed && this.server === null) return
    this.closed = true
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Bridge server is shutting down'))
      this.pending.delete(id)
    }
    for (const entry of this.windows.values()) {
      try {
        entry.ws.close(1001, 'bridge shutting down')
      } catch {
        /* ignore */
      }
    }
    for (const connection of this.unregistered) {
      try {
        connection.close(1001, 'bridge shutting down')
      } catch {
        /* ignore */
      }
    }
    this.windows.clear()
    this.unregistered.clear()
    const server = this.server
    this.server = null
    this.port = null
    if (server) {
      await new Promise((resolve) => {
        server.close(() => resolve(undefined))
        for (const socket of this.sockets) {
          try {
            socket.destroy()
          } catch {
            /* ignore */
          }
        }
        this.sockets.clear()
      })
    }
  }
}

/**
 * @param {number | undefined} value
 * @returns {number}
 */
export function clampTimeout(value) {
  if (!Number.isFinite(value) || !value || value <= 0) return DEFAULT_TIMEOUT_MS
  return Math.max(1_000, Math.min(MAX_TIMEOUT_MS, Math.floor(value)))
}
