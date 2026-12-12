#!/usr/bin/env node
/**
 * Dependency-free MCP stdio server.
 *
 * MCP over stdio is newline-delimited JSON-RPC 2.0. Stdout is reserved for
 * protocol messages; every diagnostic goes to stderr. This works with Claude
 * Desktop/Code, Cursor, Codex, Cline, Windsurf, Continue and any other client
 * that supports stdio MCP servers.
 */
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { createService } from '../src/service.js'
import { buildToolRegistry } from '../src/tools.js'
import { errorText, limitResult } from '../src/result.js'
import { SERVER_NAME, VERSION } from '../src/version.js'

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
const FALLBACK_PROTOCOL = '2025-03-26'

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

/**
 * Build a transport-neutral MCP message handler. Exported so tests can drive
 * the protocol without spawning a process.
 * @param {{ service?: ReturnType<typeof createService>, logger?: Console | Record<string, Function> }} [options]
 */
export function createMcpHandler(options = {}) {
  const service = options.service || createService()
  const logger = options.logger || console
  const registry = buildToolRegistry(service)
  const toolMap = new Map(registry.map((item) => [item.name, item]))

  async function callTool(name, args = {}) {
    const definition = toolMap.get(name)
    if (!definition) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      }
    }
    try {
      const result = await definition.handler(args && typeof args === 'object' ? args : {})
      if (result && Array.isArray(result.mcpContent)) {
        return { content: result.mcpContent }
      }
      const limited = limitResult(result === undefined ? { ok: true } : result, name)
      return { content: [{ type: 'text', text: limited.text }] }
    } catch (error) {
      logger.error?.(`[${SERVER_NAME}] ${name}: ${errorText(error)}`)
      return {
        content: [{ type: 'text', text: errorText(error) }],
        isError: true,
      }
    }
  }

  async function handleOne(message) {
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return rpcError(message && message.id !== undefined ? message.id : null, -32600, 'Invalid Request')
    }
    const hasId = message.id !== undefined && message.id !== null
    const reply = (payload) => (hasId ? { jsonrpc: '2.0', id: message.id, ...payload } : null)
    const params = message.params && typeof message.params === 'object' ? message.params : {}

    try {
      switch (message.method) {
        case 'initialize': {
          const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
          const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : FALLBACK_PROTOCOL
          return reply({
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                logging: {},
              },
              serverInfo: { name: SERVER_NAME, version: VERSION },
              instructions:
                'EasyEDA Pro bridge. Call eda_status first. Coordinates: PCB = mil, schematic = 0.01 inch (10 mil). Use eda_capture_view after edits to verify visually.',
            },
          })
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null
        case 'ping':
          return reply({ result: {} })
        case 'tools/list':
          return reply({
            result: {
              tools: registry.map((item) => ({
                name: item.name,
                title: item.title,
                description: item.description,
                inputSchema: item.inputSchema,
              })),
            },
          })
        case 'tools/call': {
          const name = typeof params.name === 'string' ? params.name : ''
          const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
          const result = await callTool(name, args)
          return reply({ result })
        }
        case 'resources/list':
          return reply({ result: { resources: [] } })
        case 'resources/templates/list':
          return reply({ result: { resourceTemplates: [] } })
        case 'prompts/list':
          return reply({ result: { prompts: [] } })
        case 'logging/setLevel':
          return reply({ result: {} })
        case 'shutdown':
          return reply({ result: {} })
        default:
          return hasId ? rpcError(message.id, -32601, `Method not found: ${message.method}`) : null
      }
    } catch (error) {
      logger.error?.(`[${SERVER_NAME}] ${message.method}: ${errorText(error)}`)
      return rpcError(hasId ? message.id : null, -32603, (error && error.message) || String(error))
    }
  }

  return async function handle(message) {
    if (Array.isArray(message)) {
      const responses = await Promise.all(message.map((item) => handleOne(item)))
      const filtered = responses.filter(Boolean)
      return filtered.length > 0 ? filtered : null
    }
    return handleOne(message)
  }
}

function writeMessage(output, message) {
  if (message === null || message === undefined) return
  output.write(`${JSON.stringify(message)}\n`)
}

/**
 * Run an MCP stdio session until stdin closes.
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, service?: ReturnType<typeof createService>, logger?: Console | Record<string, Function> }} [options]
 */
export async function runMcpServer(options = {}) {
  const input = options.input || process.stdin
  const output = options.output || process.stdout
  const logger = options.logger || console
  const service = options.service || createService()
  const handle = createMcpHandler({ service, logger })
  const rl = createInterface({ input, crlfDelay: Infinity })

  const shutdown = async () => {
    try {
      await service.dispose()
    } catch {
      /* process is going away */
    }
  }

  const onSignal = () => {
    shutdown().finally(() => process.exit(0))
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  logger.error?.(`[${SERVER_NAME}] MCP stdio server v${VERSION} ready`)

  for await (const line of rl) {
    const text = line.trim()
    if (!text) continue
    let message
    try {
      message = JSON.parse(text)
    } catch (error) {
      writeMessage(output, rpcError(null, -32700, 'Parse error', (error && error.message) || String(error)))
      continue
    }
    try {
      writeMessage(output, await handle(message))
    } catch (error) {
      writeMessage(output, rpcError(message && message.id !== undefined ? message.id : null, -32603, (error && error.message) || String(error)))
    }
  }

  process.removeListener('SIGINT', onSignal)
  process.removeListener('SIGTERM', onSignal)
  await shutdown()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMcpServer().catch((error) => {
    console.error(`[${SERVER_NAME}] fatal: ${(error && error.stack) || error}`)
    process.exitCode = 1
  })
}
