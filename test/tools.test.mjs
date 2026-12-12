import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildToolRegistry, DESIGN_ACTIONS } from '../src/tools.js'

function fakeService() {
  const calls = []
  const record = (name) => async (...args) => {
    calls.push([name, args])
    return { ok: true, tool: name }
  }
  return {
    calls,
    health: async () => ({ status: 'ok', edaConnected: false, mode: 'self' }),
    probe: async (force) => ({ ok: true, force, project: null }),
    execute: record('execute'),
    runDesign: async (action, params) => ({ ok: true, action, params }),
    libSearch: async (keyword, options) => ({ ok: true, keyword, options }),
    placeByLcsc: async (options) => ({ ok: true, options }),
    schPlaceBatch: async (items) => ({ ok: true, items }),
    schWireBatch: async (items) => ({ ok: true, items }),
    schLabelBatch: async (items) => ({ ok: true, items }),
    schCheck: async (options) => ({ ok: true, options }),
    netlistCheck: async () => ({ ok: true }),
    padList: async () => ({ ok: true, pads: [] }),
    moveComponent: async (options) => ({ ok: true, options }),
    drcSummary: async () => ({ ok: true }),
    routeCheck: async (options) => ({ ok: true, options }),
    componentOverlap: async (options) => ({ ok: true, options }),
    padOverlap: async (options) => ({ ok: true, options }),
    silkscreenOverlap: async (options) => ({ ok: true, options }),
    routePath: async (options) => ({ ok: true, options }),
    route: async (options) => ({ ok: true, options }),
    zonePour: async (options) => ({ ok: true, options }),
    pourRebuild: async (options) => ({ ok: true, options }),
    routeReplace: async (options) => ({ ok: true, options }),
    snapshot: async () => ({ ok: true, tracks: [], vias: [] }),
    restore: async (snapshot) => ({ ok: true, snapshot }),
    captureView: async () => ({ buffer: Buffer.from('fake-png'), mime: 'image/png', width: 10, height: 10 }),
    ruleCheck: async (options) => ({ ok: true, options }),
    ruleConfig: async (options) => ({ ok: true, options }),
    ruleSet: async (options) => ({ ok: true, options }),
    schGroup: async (options) => ({ ok: true, options }),
    schLabelDelete: async (ids) => ({ ok: true, ids }),
    modalDialog: async () => ({ ok: true }),
  }
}

function byName(registry, name) {
  const found = registry.find((item) => item.name === name)
  assert.ok(found, `missing tool ${name}`)
  return found
}

test('registry exposes stable, unique MCP tools with object schemas', () => {
  const registry = buildToolRegistry(fakeService())
  assert.equal(registry.length, 32)
  assert.equal(new Set(registry.map((item) => item.name)).size, 32)
  for (const item of registry) {
    assert.match(item.name, /^eda_[a-z_]+$/)
    assert.equal(item.inputSchema.type, 'object')
    assert.equal(typeof item.handler, 'function')
    assert.ok(item.description.length > 20)
  }
  assert.deepEqual(DESIGN_ACTIONS, [
    'probe', 'drc_pcb', 'drc_sch', 'auto_route', 'auto_layout', 'import_changes',
    'apply_changes', 'set_designator', 'zoom_board', 'create_pcb', 'open_document',
    'board_outline', 'preview_png', 'api_introspect',
  ])
})

test('eda_status returns bridge/probe diagnostics without throwing', async () => {
  const service = fakeService()
  const result = await byName(buildToolRegistry(service), 'eda_status').handler({})
  assert.equal(result.ok, true)
  assert.equal(result.bridge.status, 'ok')
  assert.equal(result.probe.force, false)
  assert.match(result.gatewayUrl, /^https:\/\//)
})

test('eda_design merges params and action', async () => {
  const service = fakeService()
  const result = await byName(buildToolRegistry(service), 'eda_design').handler({
    action: 'board_outline',
    params: { widthMm: 50, heightMm: 30 },
  })
  assert.deepEqual(result, {
    ok: true,
    action: 'board_outline',
    params: { widthMm: 50, heightMm: 30 },
  })
})

test('batch tools pass their arguments through', async () => {
  const service = fakeService()
  const registry = buildToolRegistry(service)
  const items = [{ deviceUuid: 'dev-1', x: 10, y: 20 }]
  const placed = await byName(registry, 'eda_sch_place_batch').handler({ items })
  assert.deepEqual(placed.items, items)
  const wires = await byName(registry, 'eda_sch_wire_batch').handler({ items: [{ points: [[0, 0], [1, 1]] }] })
  assert.equal(wires.items.length, 1)
})

test('eda_capture_view returns MCP image content and writes a PNG', async () => {
  const previous = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'easyeda-kit-'))
  process.chdir(dir)
  try {
    const result = await byName(buildToolRegistry(fakeService()), 'eda_capture_view').handler({})
    assert.equal(result.mcpContent[0].type, 'image')
    assert.equal(result.mcpContent[0].mimeType, 'image/png')
    assert.equal(result.mcpContent[0].data, Buffer.from('fake-png').toString('base64'))
    assert.equal(result.value.ok, true)
    assert.ok(existsSync(result.value.path))
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('route and audit tools forward their options', async () => {
  const service = fakeService()
  const registry = buildToolRegistry(service)
  const check = await byName(registry, 'eda_route_check').handler({ clearanceMm: 0.1524, limit: 10 })
  assert.deepEqual(check.options, { clearanceMm: 0.1524, limit: 10 })
  const route = await byName(registry, 'eda_route').handler({ net: 'GND', points: [[0, 0], [10, 0]], width: 20 })
  assert.equal(route.options.net, 'GND')
  assert.equal(route.options.width, 20)
  const moved = await byName(registry, 'eda_move').handler({ designator: 'U1', x: 100, y: 200 })
  assert.equal(moved.options.designator, 'U1')
  const snapshot = await byName(registry, 'eda_snapshot').handler({})
  assert.ok(snapshot.snapshot)
  const restored = await byName(registry, 'eda_restore').handler({ snapshot: snapshot.snapshot })
  assert.deepEqual(restored.snapshot, { tracks: [], vias: [] })
})
