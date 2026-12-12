import test from 'node:test'
import assert from 'node:assert/strict'
import { createMcpHandler } from '../mcp/server.js'

function fakeService() {
  return {
    health: async () => ({ status: 'ok', edaConnected: false, mode: 'self' }),
    probe: async (force) => ({ ok: true, force, project: null, document: null, documentKind: null }),
    execute: async (code, options) => ({ ok: true, code, options }),
  }
}

function handler() {
  return createMcpHandler({
    service: fakeService(),
    logger: { error() {}, warn() {}, info() {}, log() {} },
  })
}

test('initialize negotiates a supported protocol', async () => {
  const handle = handler()
  const response = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  })
  assert.equal(response.jsonrpc, '2.0')
  assert.equal(response.id, 1)
  assert.equal(response.result.protocolVersion, '2025-06-18')
  assert.equal(response.result.serverInfo.name, 'lingshu-pcb-agent-toolkit')
  assert.ok(response.result.capabilities.tools)
})

test('initialize falls back for an unknown protocol version', async () => {
  const response = await handler()({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '1999-01-01' },
  })
  assert.equal(response.result.protocolVersion, '2025-03-26')
})

test('tools/list exposes all 32 tools with input schemas', async () => {
  const response = await handler()({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  assert.equal(response.result.tools.length, 32)
  const names = response.result.tools.map((tool) => tool.name)
  assert.ok(names.includes('eda_status'))
  assert.ok(names.includes('eda_drc_summary'))
  assert.ok(names.includes('eda_capture_view'))
  for (const tool of response.result.tools) {
    assert.equal(tool.inputSchema.type, 'object')
  }
})

test('tools/call executes the shared handler', async () => {
  const response = await handler()({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'eda_status', arguments: {} },
  })
  assert.ok(Array.isArray(response.result.content))
  assert.equal(response.result.content[0].type, 'text')
  const payload = JSON.parse(response.result.content[0].text)
  assert.equal(payload.bridge.status, 'ok')
  assert.equal(payload.probe.force, false)
})

test('unknown tool and handler failures become MCP tool errors', async () => {
  const unknown = await handler()({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'eda_missing', arguments: {} },
  })
  assert.equal(unknown.result.isError, true)
  assert.match(unknown.result.content[0].text, /Unknown tool/)
})

test('notifications produce no response', async () => {
  const response = await handler()({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(response, null)
})

test('malformed requests return a JSON-RPC error', async () => {
  const response = await handler()({ jsonrpc: '2.0', id: 6, method: 'does/not/exist' })
  assert.equal(response.error.code, -32601)
})
