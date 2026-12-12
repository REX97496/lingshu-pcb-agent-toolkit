/**
 * The DSH-side facade over the easyeda-bridge protocol.
 *
 * Two modes:
 *  - `external`: an already running easyeda-bridge server (for example the one
 *    shipped with easyeda/easyeda-api-skill) owns the WebSocket; this plugin
 *    talks to it over its documented HTTP API.
 *  - `self`: this plugin owns the server on 127.0.0.1:49620-49629 and the
 *    EasyEDA gateway extension connects straight to it.
 *
 * `auto` prefers `external` and falls back to `self`, so running the official
 * bridge server and this plugin side by side never steals a connection.
 */
import { BridgeServer } from './server.js'
import { solveRoutePath } from '../route-path.js'
import {
  DEFAULT_PORT_END,
  DEFAULT_PORT_START,
  DEFAULT_TIMEOUT_MS,
  EdaBridgeError,
  DRC_SUMMARY_SNIPPET,
  NETLIST_CHECK_SNIPPET,
  PAD_LIST_SNIPPET,
  PCB_RULE_CHECK_SNIPPET,
  PROBE_SNIPPET,
  SERVICE_ID,
  captureViewCode,
  componentOverlapCode,
  designAction,
  padOverlapCode,
  pcbRouteCheckCode,
  pourRebuildCode,
  silkscreenOverlapCode,
  libSearchCode,
  modalDialogCode,
  moveComponentCode,
  placeByLcscCode,
  routeCode,
  routePathDataCode,
  schCheckCode,
  schGroupCode,
  schLabelBatchCode,
  schLabelDeleteCode,
  schPlaceBatchCode,
  schRuleCheckCode,
  schWireBatchCode,
  zonePourCode,
} from './protocol.js'
import {
  restoreCode,
  routeReplaceCode,
  ruleConfigCode,
  ruleSetCode,
  snapshotCode,
} from './recovery.js'

const PROBE_CACHE_MS = 2_000
const ACTIVITY_LIMIT = 24

/**
 * Rebuild a netlist from PCB pads when the schematic netlist exporter is
 * unavailable. This is intentionally a read-only fallback: the PCB pad net
 * names are the same connectivity the board actually has after import.
 * @param {{ pads?: Array<Record<string, unknown>> } | null} padResult
 * @param {string} reason
 */
export function netlistFromPads(padResult, reason) {
  const pads = (padResult && Array.isArray(padResult.pads)) ? padResult.pads : []
  const nets = new Map()
  const unconnectedPads = []
  const missingDesignators = []
  const designators = new Set()
  for (const pad of pads) {
    const designator = String(pad && pad.designator || '').trim()
    const pin = String(pad && pad.pin || '').trim()
    const net = String(pad && pad.net || '').trim()
    const ref = designator && pin ? `${designator}.${pin}` : null
    if (designator) designators.add(designator)
    if (!designator) missingDesignators.push({ designator: null, pin, net: net || null })
    if (!net) {
      unconnectedPads.push({ designator: designator || null, pin, primitiveId: pad && pad.primitiveId || null })
      continue
    }
    if (!nets.has(net)) nets.set(net, [])
    nets.get(net).push({ ref: ref || pin || null, designator: designator || null, pin, name: null })
  }
  const netRows = [...nets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, rows]) => ({
    name,
    padCount: rows.length,
    pads: rows,
  }))
  return {
    ok: true,
    source: 'pcb-pads',
    fallbackReason: reason,
    componentCount: designators.size,
    netCount: netRows.length,
    padCount: pads.length,
    missingDesignators,
    duplicateDesignators: [],
    duplicateDesignatorsAvailable: false,
    singlePinNets: netRows.filter((net) => net.padCount === 1).map((net) => net.name),
    unconnectedPads,
    nets: netRows,
    components: [...designators].sort().map((designator) => ({ designator })),
  }
}

/** @param {string} url @param {{ method?: string, body?: unknown, timeoutMs?: number }} [options] */
async function httpJson(url, options = {}) {
  const timeoutMs = options.timeoutMs || 10_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    })
    const text = await response.text()
    let payload
    try {
      payload = text.length > 0 ? JSON.parse(text) : null
    } catch {
      payload = text
    }
    return { status: response.status, ok: response.ok, payload }
  } finally {
    clearTimeout(timer)
  }
}

export class EdaBridgeService {
  /**
   * @param {{ mode?: 'auto' | 'external' | 'self', portStart?: number, portEnd?: number, host?: string, logger?: Console }} [config]
   */
  constructor(config = {}) {
    this.config = {
      mode: config.mode === 'external' || config.mode === 'self' ? config.mode : 'auto',
      portStart: Number(config.portStart) || DEFAULT_PORT_START,
      portEnd: Number(config.portEnd) || DEFAULT_PORT_END,
      host: config.host || '127.0.0.1',
      logger: config.logger || console,
    }
    this.logger = this.config.logger
    /** @type {'self' | 'external' | null} */
    this.mode = null
    /** @type {BridgeServer | null} */
    this.server = null
    this.externalPort = null
    this.startPromise = null
    this.disposed = false
    this.probeCache = { value: null, at: 0 }
    /** @type {Array<Record<string, unknown>>} */
    this.activity = []
    this.activitySeq = 0
  }

  get port() {
    return this.mode === 'self' ? this.server?.port ?? null : this.externalPort
  }

  /** Start discovery/hosting once; safe to call from every entry point. */
  start() {
    if (this.startPromise === null) {
      this.startPromise = this.#start().catch((error) => {
        this.startPromise = null
        throw error
      })
    }
    return this.startPromise
  }

  async #start() {
    if (this.disposed) throw new EdaBridgeError('EDA bridge service was disposed')
    if (this.config.mode === 'auto' || this.config.mode === 'external') {
      const externalPort = await this.#findExternal()
      if (externalPort !== null) {
        this.mode = 'external'
        this.externalPort = externalPort
        this.logger.info?.(`[eda-bridge] attached to an existing easyeda-bridge on port ${externalPort}`)
        return
      }
      if (this.config.mode === 'external') {
        this.mode = null
        this.logger.warn?.('[eda-bridge] no existing easyeda-bridge found; waiting for one to appear')
        return
      }
    }
    const server = new BridgeServer({
      host: this.config.host,
      portStart: this.config.portStart,
      portEnd: this.config.portEnd,
      logger: this.logger,
    })
    const port = await server.listen()
    this.server = server
    this.mode = 'self'
    this.logger.info?.(`[eda-bridge] serving easyeda-bridge on 127.0.0.1:${port}`)
  }

  /** @returns {Promise<number | null>} */
  async #findExternal() {
    for (let port = this.config.portStart; port <= this.config.portEnd; port += 1) {
      try {
        const { ok, payload } = await httpJson(`http://127.0.0.1:${port}/health`, { timeoutMs: 450 })
        if (ok && payload && payload.service === SERVICE_ID) return port
      } catch {
        /* not this port */
      }
    }
    return null
  }

  /** @returns {Promise<Record<string, any>>} */
  async health() {
    await this.start()
    if (this.mode === 'self' && this.server) {
      return { ...this.server.health(), mode: 'self' }
    }
    if (this.mode === 'external' && this.externalPort) {
      try {
        const { payload } = await httpJson(`http://127.0.0.1:${this.externalPort}/health`, { timeoutMs: 1200 })
        return { ...(payload || {}), mode: 'external', port: this.externalPort }
      } catch (error) {
        return {
          service: SERVICE_ID,
          status: 'unreachable',
          mode: 'external',
          port: this.externalPort,
          edaConnected: false,
          edaWindowCount: 0,
          error: (error && error.message) || String(error),
        }
      }
    }
    return {
      service: SERVICE_ID,
      status: 'waiting',
      mode: this.config.mode,
      port: null,
      edaConnected: false,
      edaWindowCount: 0,
      activeWindowId: null,
    }
  }

  /** @returns {Promise<Record<string, any>>} */
  async diagnostics() {
    let health = {}
    try {
      health = await this.health()
    } catch {
      /* best effort */
    }
    return {
      pendingRequests: Number.isFinite(health.pendingRequests) ? health.pendingRequests : 0,
      edaWindowCount: Number.isFinite(health.edaWindowCount) ? health.edaWindowCount : 0,
      activeWindowId: health.activeWindowId ?? null,
      lastMessageAt: health.lastMessageAt ?? null,
      modalDialog: null,
      port: health.port ?? null,
      mode: health.mode ?? null,
    }
  }

  /** Reject waiting requests; keep the extension connection. */
  async drain() {
    await this.start()
    if (this.mode === 'self' && this.server) {
      return { mode: 'self', ...this.server.drain('tool drain') }
    }
    return { mode: this.mode, drained: 0, pendingRequests: 0, message: '外部桥接不支持 drain，请重启扩展或桥接服务' }
  }

  /** Drop pending requests and all EDA sockets, keeping the listener alive. */
  async reset() {
    await this.start()
    if (this.mode === 'self' && this.server) {
      const result = this.server.reset('tool reset')
      this.probeCache = { value: null, at: 0 }
      return { mode: 'self', ...result, message: '已清空连接，请在嘉立创EDA中重新加载 run-api-gateway 扩展' }
    }
    return { mode: this.mode, reset: false, message: '外部桥接不支持 reset，请重启外部桥接服务后重连扩展' }
  }

  /** @param {number} port @param {Record<string, unknown>} body @param {number} timeoutMs */
  async #postExternal(port, path, body, timeoutMs = 30_000) {
    const { status, payload } = await httpJson(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      body,
      timeoutMs,
    })
    if (payload && payload.success === false) {
      throw new EdaBridgeError(String(payload.error || `easyeda-bridge HTTP ${status}`), { code: 'EDA_EXECUTE_FAILED' })
    }
    if (status >= 400) {
      throw new EdaBridgeError(`easyeda-bridge HTTP ${status}: ${JSON.stringify(payload)}`, { code: 'EDA_HTTP' })
    }
    return payload
  }

  /**
   * Execute code inside EasyEDA.
   * @param {string} code
   * @param {{ windowId?: string, timeoutMs?: number, action?: string, log?: boolean }} [options]
   */
  async execute(code, options = {}) {
    await this.start()
    const startedAt = Date.now()
    let result
    try {
      if (this.mode === 'self' && this.server) {
        result = await this.server.execute(code, {
          windowId: options.windowId,
          timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
        })
      } else if (this.mode === 'external' && this.externalPort) {
        const payload = await this.#postExternal(
          this.externalPort,
          '/execute',
          {
            code,
            windowId: options.windowId,
            timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
          },
          (options.timeoutMs || DEFAULT_TIMEOUT_MS) + 5_000,
        )
        result = payload ? payload.result : undefined
      } else {
        throw new EdaBridgeError(
          '没有可用的 easyeda-bridge 服务。请启动桥接服务，或在嘉立创EDA专业版中安装 run-api-gateway 扩展。',
          { code: 'NO_BRIDGE' },
        )
      }
      if (options.log !== false) {
        this.record({
          action: options.action || 'execute',
          ok: true,
          ms: Date.now() - startedAt,
          result,
        })
      }
      return result
    } catch (error) {
      const message = (error && error.message) || String(error)
      if (/timed?\s*out|aborted|AbortError/i.test(message)) {
        try {
          const diagnostics = await this.diagnostics()
          error.diagnostics = { ...diagnostics, ...(error.diagnostics || {}) }
          if (!/pendingRequests=/.test(message)) {
            error.message =
              `${message} (pendingRequests=${diagnostics.pendingRequests}, ` +
              `edaWindowCount=${diagnostics.edaWindowCount}, ` +
              `lastMessageAt=${diagnostics.lastMessageAt ?? 'never'})`
          }
        } catch {
          /* keep the original timeout error */
        }
      }
      if (options.log !== false) {
        this.record({
          action: options.action || 'execute',
          ok: false,
          ms: Date.now() - startedAt,
          error: (error && error.message) || String(error),
        })
      }
      throw error
    }
  }

  /** @param {{ action: string, ok: boolean, ms: number, error?: string, result?: unknown }} entry */
  record(entry) {
    this.activitySeq += 1
    this.activity.unshift({
      id: this.activitySeq,
      at: Date.now(),
      action: entry.action,
      ok: entry.ok,
      ms: entry.ms,
      error: entry.error,
      summary: summarize(entry.result),
    })
    if (this.activity.length > ACTIVITY_LIMIT) this.activity.length = ACTIVITY_LIMIT
  }

  /** @param {boolean} [force] */
  async probe(force = false) {
    const now = Date.now()
    if (!force && this.probeCache.value && now - this.probeCache.at < PROBE_CACHE_MS) {
      return this.probeCache.value
    }
    const health = await this.health()
    if (!health.edaConnected) {
      const value = {
        ok: false,
        reason: 'eda-disconnected',
        message: '嘉立创EDA未连接：请在游戏外打开嘉立创EDA专业版，并安装/启用 run-api-gateway 扩展。',
        bridge: health,
        project: null,
        document: null,
        boards: null,
        fetchedAt: now,
      }
      this.probeCache = { value, at: now }
      return value
    }
    try {
      const result = await this.execute(PROBE_SNIPPET, {
        action: 'probe',
        log: false,
        timeoutMs: 20_000,
      })
      const value = {
        ok: true,
        bridge: health,
        project: result?.project ?? null,
        document: result?.document ?? null,
        boards: result?.boards ?? null,
        documentKind: inferDocumentKind(result),
        fetchedAt: Date.now(),
      }
      this.probeCache = { value, at: Date.now() }
      return value
    } catch (error) {
      const value = {
        ok: false,
        reason: 'probe-failed',
        message: (error && error.message) || String(error),
        bridge: health,
        project: null,
        document: null,
        boards: null,
        fetchedAt: Date.now(),
      }
      this.probeCache = { value, at: Date.now() }
      return value
    }
  }

  /**
   * Export the schematic netlist and reduce it to net → pad rows. This is the
   * single source of truth for designator checks and for the agent's wiring
   * audits; `sch_Netlist.getNetlist()` is intentionally not used because it
   * performs one RPC per component and times out on real projects.
   */
  async netlistCheck() {
    const result = await this.execute(NETLIST_CHECK_SNIPPET, {
      action: 'netlist_check',
      timeoutMs: 60_000,
    })
    if (result && result.ok === true) return result

    // The schematic netlist exporter is flaky (and sometimes returns no file
    // for a freshly created sheet). The PCB pad table is a reliable fallback
    // and is what the board actually connects, so use it instead of failing.
    const fallbackReason = (result && (result.reason || result.message)) || 'NETLIST_UNAVAILABLE'
    try {
      const pads = await this.padList()
      const fallback = netlistFromPads(pads, String(fallbackReason))
      if (fallback.padCount > 0) return fallback
    } catch (error) {
      // Keep the original netlist error; the pad fallback is best-effort.
    }

    const error = new EdaBridgeError(
      (result && result.message) || '嘉立创EDA没有返回可用的网表',
      { code: (result && result.reason) || 'NETLIST_FAILED' },
    )
    error.diagnostics = result && result.reason ? { reason: result.reason } : undefined
    throw error
  }

  /** @param {string} keyword @param {{ libraryUuid?: string, limit?: number }} [options] */
  async libSearch(keyword, options = {}) {
    const result = await this.execute(libSearchCode(keyword, options.libraryUuid, options.limit), {
      action: 'lib_search',
      timeoutMs: 30_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '器件库搜索失败',
        { code: (result && result.reason) || 'LIB_SEARCH_FAILED' },
      )
    }
    return result
  }

  /** @param {{ lcscId: string, x?: number, y?: number, rotation?: number, subPartName?: string }} options */
  async placeByLcsc(options = {}) {
    const result = await this.execute(placeByLcscCode(options), {
      action: 'place_by_lcsc',
      timeoutMs: 45_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '按立创编号放件失败',
        { code: (result && result.reason) || 'PLACE_BY_LCSC_FAILED' },
      )
    }
    return result
  }

  /** Best-effort DOM inspection for a blocking dialog; never throws. */
  async modalDialog() {
    try {
      const result = await this.execute(modalDialogCode(), {
        action: 'doctor',
        timeoutMs: 5_000,
        log: false,
      })
      return result && typeof result === 'object' ? result : { hasModal: false }
    } catch (error) {
      return {
        hasModal: null,
        error: String((error && error.message) || error),
        code: (error && error.code) || 'MODAL_PROBE_FAILED',
      }
    }
  }

  /** @param {{ apply?: boolean, spacing?: number, rotate?: boolean }} [options] */
  async schCheck(options = {}) {
    const result = await this.execute(schCheckCode(options), {
      action: 'sch_check',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '原理图可读性检查失败',
        { code: (result && result.reason) || 'SCH_CHECK_FAILED' },
      )
    }
    return result
  }

  /** Create a titled frame + text label around a schematic group. */
  async schGroup(options = {}) {
    const result = await this.execute(schGroupCode(options), {
      action: 'sch_group',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '原理图分组框创建失败',
        { code: (result && result.reason) || 'SCH_GROUP_FAILED', data: result },
      )
    }
    return result
  }

  /** @param {{ target?: 'pcb'|'sch', applyNoConnect?: boolean }} [options] */
  async ruleCheck(options = {}) {
    const target = options.target === 'sch' ? 'sch' : 'pcb'
    const code = target === 'sch' ? schRuleCheckCode(options.applyNoConnect === true) : PCB_RULE_CHECK_SNIPPET
    const result = await this.execute(code, {
      action: `rule_check:${target}`,
      timeoutMs: 240_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '设计规则检查失败',
        { code: (result && result.reason) || 'RULE_CHECK_FAILED' },
      )
    }
    return result
  }

  /** Dedicated PCB component overlap / near-distance audit with suggested moves. */
  async componentOverlap(options = {}) {
    const result = await this.execute(componentOverlapCode(options), {
      action: 'component_overlap_check',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB 元件重叠检查失败',
        { code: (result && result.reason) || 'COMPONENT_OVERLAP_CHECK_FAILED' },
      )
    }
    return result
  }

  /** PCB pad-to-pad overlap / near-distance audit. */
  async padOverlap(options = {}) {
    const result = await this.execute(padOverlapCode(options), {
      action: 'pad_overlap_check',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB 焊盘重叠检查失败',
        { code: (result && result.reason) || 'PAD_OVERLAP_CHECK_FAILED' },
      )
    }
    return result
  }

  /**
   * Plan a clearance-aware route on the host side. EasyEDA only supplies a
   * geometry snapshot; the A* search stays in Node so it is testable and never
   * blocks the extension message loop.
   */
  async routePath(options = {}) {
    const snapshot = await this.execute(routePathDataCode(), {
      action: 'route_path_data',
      timeoutMs: 180_000,
    })
    if (!snapshot || snapshot.ok !== true) {
      throw new EdaBridgeError(
        (snapshot && snapshot.message) || '读取 PCB 几何快照失败',
        { code: (snapshot && snapshot.reason) || 'ROUTE_PATH_SNAPSHOT_FAILED' },
      )
    }
    const result = solveRoutePath(snapshot, options)
    if (!result.ok) {
      return { ...result, pcbUuid: snapshot.pcbUuid, counts: snapshot.counts }
    }
    return { ...result, pcbUuid: snapshot.pcbUuid, counts: snapshot.counts }
  }

  /** PCB routing audit: board edge, foreign pads, dangling / open trace ends. */
  async routeCheck(options = {}) {
    const result = await this.execute(pcbRouteCheckCode(options), {
      action: 'route_check',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB 布线检查失败',
        { code: (result && result.reason) || 'ROUTE_CHECK_FAILED' },
      )
    }
    return result
  }

  /** PCB silkscreen-to-silkscreen overlap / near-distance audit. */
  async silkscreenOverlap(options = {}) {
    const result = await this.execute(silkscreenOverlapCode(options), {
      action: 'silkscreen_overlap_check',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB 丝印重叠检查失败',
        { code: (result && result.reason) || 'SILKSCREEN_OVERLAP_CHECK_FAILED' },
      )
    }
    return result
  }

  /** Compact DRC counts + offending designator pairs; raw groups for resultPath. */
  async drcSummary() {
    const result = await this.execute(DRC_SUMMARY_SNIPPET, {
      action: 'drc_summary',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB DRC 摘要失败',
        { code: (result && result.reason) || 'DRC_SUMMARY_FAILED' },
      )
    }
    return result
  }

  /** Every PCB pad with designator/pin/net/coordinates/size. */
  async padList() {
    const result = await this.execute(PAD_LIST_SNIPPET, {
      action: 'pad_list',
      timeoutMs: 60_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '焊盘列表导出失败',
        { code: (result && result.reason) || 'PAD_LIST_FAILED' },
      )
    }
    return result
  }

  /** @param {{ net: string, layer?: number, width?: number, points: Array<[number, number]> }} options */
  async route(options = {}) {
    const result = await this.execute(routeCode(options), {
      action: 'route',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || 'PCB 布线失败',
        { code: (result && result.reason) || 'ROUTE_FAILED' },
      )
    }
    return result
  }

  /** @param {{ designator: string, x?: number, y?: number, rotation?: number }} options */
  async moveComponent(options = {}) {
    const result = await this.execute(moveComponentCode(options), {
      action: 'move_component',
      timeoutMs: 45_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '元件移动失败',
        { code: (result && result.reason) || 'MOVE_FAILED' },
      )
    }
    return result
  }

  /** @param {{ net?: string, layer?: number, inset?: number }} options */
  async zonePour(options = {}) {
    const result = await this.execute(zonePourCode(options), {
      action: 'zone_pour',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '铺铜失败',
        { code: (result && result.reason) || 'ZONE_POUR_FAILED' },
      )
    }
    return result
  }

  /** Rebuild existing copper pours into filled copper regions. */
  async pourRebuild(options = {}) {
    const result = await this.execute(pourRebuildCode(options), {
      action: 'pour_rebuild',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '重建覆铜失败',
        { code: (result && result.reason) || 'POUR_REBUILD_FAILED' },
      )
    }
    return result
  }

  /** Read the active PCB DRC rule configuration (safe-spacing tables + net rules). */
  async ruleConfig(options = {}) {
    const result = await this.execute(ruleConfigCode(options), {
      action: 'rule_config',
      timeoutMs: 60_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '读取设计规则失败',
        { code: (result && result.reason) || 'RULE_CONFIG_FAILED' },
      )
    }
    return result
  }

  /**
   * Adjust track-to-* clearance in every copper safe-spacing table.
   * Dry-run by default; `apply:true` writes the configuration.
   */
  async ruleSet(options = {}) {
    const result = await this.execute(ruleSetCode(options), {
      action: 'rule_set',
      timeoutMs: 60_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '修改设计规则失败',
        { code: (result && result.reason) || 'RULE_SET_FAILED' },
      )
    }
    return result
  }

  /** Replace same-net tracks in a region: create new first, then delete old. */
  async routeReplace(options = {}) {
    const result = await this.execute(routeReplaceCode(options), {
      action: 'route_replace',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '替换走线失败',
        { code: (result && result.reason) || 'ROUTE_REPLACE_FAILED' },
      )
    }
    return result
  }

  /** Snapshot all copper tracks and vias (board outline/components are untouched). */
  async snapshot() {
    const result = await this.execute(snapshotCode(), {
      action: 'snapshot',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '保存快照失败',
        { code: (result && result.reason) || 'SNAPSHOT_FAILED' },
      )
    }
    return result
  }

  /** Restore tracks and vias from a host-side snapshot. */
  async restore(snapshot) {
    const result = await this.execute(restoreCode(snapshot), {
      action: 'restore',
      timeoutMs: 180_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '恢复快照失败',
        { code: (result && result.reason) || 'RESTORE_FAILED' },
      )
    }
    return result
  }

  /** @param {Array<{deviceUuid:string,libraryUuid?:string,x:number,y:number,rotation?:number,designator?:string}>} items */
  async schPlaceBatch(items = []) {
    const result = await this.execute(schPlaceBatchCode(items), {
      action: 'sch_place_batch',
      timeoutMs: 600_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '原理图批量放件失败',
        { code: (result && result.reason) || 'SCH_PLACE_BATCH_FAILED' },
      )
    }
    return result
  }

  /** @param {Array<{points:Array<[number,number]>,net?:string,color?:string,width?:number}>} items */
  async schWireBatch(items = []) {
    const result = await this.execute(schWireBatchCode(items), {
      action: 'sch_wire_batch',
      timeoutMs: 600_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '原理图批量画线失败',
        { code: (result && result.reason) || 'SCH_WIRE_BATCH_FAILED' },
      )
    }
    return result
  }

  /** @param {Array<{kind:'flag'|'port',type:string,net:string,x:number,y:number,rotation?:number}>} items */
  async schLabelBatch(items = []) {
    const result = await this.execute(schLabelBatchCode(items), {
      action: 'sch_label_batch',
      timeoutMs: 600_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '原理图批量标签失败',
        { code: (result && result.reason) || 'SCH_LABEL_BATCH_FAILED' },
      )
    }
    return result
  }

  /** @param {string[]} ids */
  async schLabelDelete(ids = []) {
    const result = await this.execute(schLabelDeleteCode(ids), {
      action: 'sch_label_delete',
      timeoutMs: 120_000,
    })
    if (!result || result.ok !== true) {
      throw new EdaBridgeError(
        (result && result.message) || '删除原理图标签失败',
        { code: (result && result.reason) || 'SCH_LABEL_DELETE_FAILED' },
      )
    }
    return result
  }

  /** @param {string} action @param {Record<string, any>} [params] */
  async runDesign(action, params = {}) {
    if (action === 'import_changes') {
      let designatorCheck = null
      try {
        designatorCheck = await this.netlistCheck()
      } catch (error) {
        designatorCheck = {
          ok: false,
          reason: (error && error.code) || 'NETLIST_CHECK_FAILED',
          message: (error && error.message) || String(error),
        }
      }
      if (designatorCheck && designatorCheck.ok === true && Array.isArray(designatorCheck.missingDesignators) && designatorCheck.missingDesignators.length > 0) {
        const error = new EdaBridgeError(
          `有 ${designatorCheck.missingDesignators.length} 个元件未标注位号，已拒绝导入 PCB；请先运行 eda_netlist_check 并标注位号。`,
          { code: 'DESIGNATORS_MISSING' },
        )
        error.diagnostics = {
          missingDesignators: designatorCheck.missingDesignators.slice(0, 20),
          componentCount: designatorCheck.componentCount,
          netCount: designatorCheck.netCount,
        }
        throw error
      }
      const built = designAction(action, params)
      if (built === null) {
        throw new EdaBridgeError(`未知或参数不完整的 eda_design 动作：${action}`, { code: 'UNKNOWN_ACTION' })
      }
      const result = await this.execute(built.code, {
        action: `design:${action}`,
        windowId: params.windowId,
        timeoutMs: built.timeoutMs,
      })
      return { ...(result && typeof result === 'object' ? result : { result }), designatorCheck }
    }
    const built = designAction(action, params)
    if (built === null) {
      throw new EdaBridgeError(
        `未知或参数不完整的 eda_design 动作：${action}`,
        { code: 'UNKNOWN_ACTION' },
      )
    }
    return this.execute(built.code, {
      action: `design:${action}`,
      windowId: params.windowId,
      timeoutMs: built.timeoutMs,
    })
  }

  /**
   * Capture the editor viewport for the live panel and the `eda_view` tool.
   * @returns {Promise<{ buffer: Buffer, mime: string, width: number | null, height: number | null }>}
   */
  async captureView() {
    const startedAt = Date.now()
    let result
    try {
      result = await this.execute(captureViewCode(), {
        action: 'capture_view',
        timeoutMs: 8_000,
        log: false,
      })
    } catch (error) {
      const message = (error && error.message) || String(error)
      const code = /timed?\s*out|aborted|AbortError/i.test(message) ? 'CAPTURE_TIMEOUT' : (error && error.code) || 'CAPTURE_FAILED'
      const wrapped = new EdaBridgeError(message, {
        code,
        cause: error,
      })
      wrapped.diagnostics = error && error.diagnostics
      throw wrapped
    }
    if (!result || result.ok !== true || typeof result.dataUrl !== 'string') {
      throw new EdaBridgeError(
        (result && result.message) || '嘉立创EDA没有返回可用的实时画面',
        { code: (result && result.reason) || 'CAPTURE_UNAVAILABLE' },
      )
    }
    const mime = typeof result.mime === 'string' && result.mime.startsWith('image/') ? result.mime : 'image/png'
    const base64 = result.dataUrl.includes(',') ? result.dataUrl.split(',').pop() : result.dataUrl
    const buffer = Buffer.from(String(base64), 'base64')
    if (buffer.length < 8) {
      throw new EdaBridgeError('实时画面数据为空', { code: 'CAPTURE_EMPTY' })
    }
    const size = pngDimensions(buffer)
    this.record({
      action: 'capture_view',
      ok: true,
      ms: Date.now() - startedAt,
      result: { mime, bytes: buffer.length, width: size.width, height: size.height },
    })
    return { buffer, mime, width: size.width, height: size.height }
  }

  /** Fetch the active schematic as image bytes for the sidebar preview. */
  async previewPng(width = 960) {
    const result = await this.runDesign('preview_png', { width })
    if (!result || result.ok !== true || typeof result.dataUrl !== 'string') {
      throw new EdaBridgeError(
        (result && result.message) || '嘉立创EDA没有返回可用的预览图',
        { code: 'PREVIEW_UNAVAILABLE' },
      )
    }
    const base64 = result.dataUrl.includes(',') ? result.dataUrl.split(',').pop() : result.dataUrl
    const buffer = Buffer.from(String(base64), 'base64')
    if (buffer.length < 8) {
      throw new EdaBridgeError('预览图为空', { code: 'PREVIEW_EMPTY' })
    }
    const mime = typeof result.mime === 'string' && result.mime.startsWith('image/') ? result.mime : 'image/png'
    if (mime === 'image/png') {
      const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
      if (!isPng) throw new EdaBridgeError('导出的数据不是有效的 PNG 文件', { code: 'PREVIEW_NOT_PNG' })
    }
    const size = pngDimensions(buffer)
    return {
      buffer,
      name: result.name || (result.fallback === 'viewport' ? 'viewport.png' : 'preview.png'),
      mime,
      width: size.width,
      height: size.height,
      fallback: result.fallback || null,
    }
  }

  async dispose() {
    this.disposed = true
    const server = this.server
    this.server = null
    this.mode = null
    this.probeCache = { value: null, at: 0 }
    if (server) await server.close()
  }
}

/** The probe snippet lives in protocol.js. */

/**
 * @param {{ project?: any, document?: any }} result
 * @returns {'schematic' | 'pcb' | 'other' | 'none'}
 */
export function inferDocumentKind(result) {
  if (!result || !result.document) return 'none'
  const document = result.document
  const numericType = document.documentType
  const map = result.documentTypes
  if (map && numericType !== undefined && map[String(numericType)] !== undefined) {
    const name = String(map[String(numericType)]).toUpperCase()
    if (name.includes('PCB')) return 'pcb'
    if (name.includes('SCH')) return 'schematic'
  }
  const probe = `${document.documentType ?? ''} ${document.type ?? ''} ${document.documentTypeName ?? ''}`.toUpperCase()
  if (probe.includes('PCB')) return 'pcb'
  if (probe.includes('SCH')) return 'schematic'
  return 'other'
}

/**
 * Read the IHDR dimensions of a PNG buffer. EasyEDA returns a PNG for the
 * viewport capture; JPEG/other formats simply report no dimensions.
 * @param {Buffer} buffer
 */
function pngDimensions(buffer) {
  const isPng =
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  if (!isPng) return { width: null, height: null }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

/** @param {unknown} value */
function summarize(value) {
  if (value === undefined || value === null) return ''
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 220 ? `${text.slice(0, 220)}…` : text
  } catch {
    return String(value).slice(0, 220)
  }
}
