/**
 * Universal service facade.
 *
 * The bridge core is DSH-free on purpose: it owns the local easyeda-bridge
 * WebSocket/HTTP endpoint and the EasyEDA snippets. `auto` mode attaches to an
 * already-running easyeda-bridge (for example the DSH plugin) and starts its
 * own server only when none exists.
 */
import { EdaBridgeService } from '../lib/bridge/service.js'

export { EdaBridgeService }

/** Logs must never go to stdout in MCP stdio mode. */
export function stderrLogger() {
  const write = (...args) => {
    const line = args.map((value) => (typeof value === 'string' ? value : String(value))).join(' ')
    process.stderr.write(`${line}\n`)
  }
  return { log: write, info: write, warn: write, error: write }
}

/**
 * @param {{ mode?: 'auto' | 'external' | 'self', portStart?: number, portEnd?: number, host?: string, logger?: Console | Record<string, Function> }} [config]
 */
export function createService(config = {}) {
  return new EdaBridgeService({
    mode: config.mode || 'auto',
    portStart: config.portStart,
    portEnd: config.portEnd,
    host: config.host,
    logger: config.logger || stderrLogger(),
  })
}
