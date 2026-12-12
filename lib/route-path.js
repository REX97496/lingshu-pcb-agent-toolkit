/**
 * Pure, dependency-free PCB route-path solver.
 *
 * Input is the compact snapshot produced by ROUTE_PATH_DATA_SNIPPET inside
 * EasyEDA. The solver works in raw PCB mil, on a square grid, with A* and a
 * high layer-change cost so a single via is preferred over several.
 */

import { classifyNet, netWidthMil } from './net-rules.js'

const MM = 39.37007874015748

const round = (value, digits = 3) => {
  const factor = 10 ** digits
  return Math.round(Number(value) * factor) / factor
}

const pointInPolygon = (x, y, points) => {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i][0], yi = points[i][1]
    const xj = points[j][0], yj = points[j][1]
    if (((yi > y) !== (yj > y)) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const pointToSegment = (px, py, x1, y1, x2, y2) => {
  const dx = x2 - x1
  const dy = y2 - y1
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1)
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

const padSize = (pad) => {
  const w = Number(pad && pad.w)
  const h = Number(pad && pad.h)
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) return { w, h }
  return { w: 10, h: 10 }
}

const padRef = (value, pads, net, label) => {
  if (!value || typeof value !== 'object') return { error: `${label.toUpperCase()}_INVALID` }
  if (Number.isFinite(Number(value.x)) && Number.isFinite(Number(value.y))) {
    return {
      x: Number(value.x),
      y: Number(value.y),
      layer: Number.isFinite(Number(value.layer)) ? Number(value.layer) : null,
      pad: null,
    }
  }
  const designator = String(value.designator || '').trim().toUpperCase()
  const pin = String(value.pin ?? value.padNumber ?? '').trim()
  if (!designator || !pin) return { error: `${label.toUpperCase()}_INVALID` }
  const candidates = pads.filter((pad) => String(pad.designator || '').toUpperCase() === designator && String(pad.pin) === pin)
  if (candidates.length === 0) return { error: `${label.toUpperCase()}_PAD_NOT_FOUND` }
  const pad = candidates.find((item) => !net || item.net === net) || candidates[0]
  return { x: Number(pad.x), y: Number(pad.y), layer: Number(pad.layer) || null, pad }
}

class MinHeap {
  constructor() {
    this.keys = []
    this.values = []
  }
  get size() { return this.keys.length }
  push(key, value) {
    let i = this.keys.length
    this.keys.push(key)
    this.values.push(value)
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.keys[parent] <= key) break
      this.keys[i] = this.keys[parent]
      this.values[i] = this.values[parent]
      i = parent
    }
    this.keys[i] = key
    this.values[i] = value
  }
  pop() {
    const top = this.values[0]
    const lastKey = this.keys.pop()
    const lastValue = this.values.pop()
    if (this.keys.length > 0) {
      let i = 0
      const n = this.keys.length
      while (true) {
        let child = i * 2 + 1
        if (child >= n) break
        if (child + 1 < n && this.keys[child + 1] < this.keys[child]) child += 1
        if (this.keys[child] >= lastKey) break
        this.keys[i] = this.keys[child]
        this.values[i] = this.values[child]
        i = child
      }
      this.keys[i] = lastKey
      this.values[i] = lastValue
    }
    return top
  }
}

const simplify = (points) => {
  if (points.length < 3) return points
  const out = [points[0]]
  for (let i = 1; i < points.length - 1; i += 1) {
    const a = out[out.length - 1]
    const b = points[i]
    const c = points[i + 1]
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (Math.abs(cross) > 0.01) out.push(b)
  }
  out.push(points[points.length - 1])
  return out
}

const chamferRightAngles = (points, stepMil) => {
  if (points.length < 3) return points
  const out = [points[0]]
  for (let i = 1; i < points.length - 1; i += 1) {
    const a = out[out.length - 1]
    const b = points[i]
    const c = points[i + 1]
    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const vx = c[0] - b[0]
    const vy = c[1] - b[1]
    const lu = Math.hypot(ux, uy)
    const lv = Math.hypot(vx, vy)
    if (lu < 0.01 || lv < 0.01) continue
    const dot = (ux * vx + uy * vy) / (lu * lv)
    if (Math.abs(dot) > 0.05) { out.push(b); continue }
    const cut = Math.min(stepMil, lu / 2, lv / 2)
    out.push([b[0] - (ux / lu) * cut, b[1] - (uy / lu) * cut])
    out.push([b[0] + (vx / lv) * cut, b[1] + (vy / lv) * cut])
  }
  out.push(points[points.length - 1])
  return simplify(out)
}

/**
 * @param {object} data snapshot from the EDA extension
 * @param {object} options { net, from, to, width, layers, stepMil, clearanceMm, viaCost, maxNodes, singleLayerFirst }
 */
export function solveRoutePath(data, options = {}) {
  const net = String(options.net || '').trim()
  if (!net) return { ok: false, reason: 'NET_REQUIRED' }
  const frame = data && data.frame
  const bbox = frame && frame.bbox
  if (!bbox || ![bbox.minX, bbox.maxX, bbox.minY, bbox.maxY].every(Number.isFinite)) {
    return { ok: false, reason: 'BOARD_FRAME_UNAVAILABLE' }
  }
  const stepMil = Math.max(5, Number(options.stepMil) || 25)
  const clearanceMil = Math.max(0, Number(options.clearanceMm ?? 0.2)) * MM
  const viaCost = Math.max(1, Number(options.viaCost) || 10)
  const maxNodes = Math.max(1000, Number(options.maxNodes) || 200000)
  const pads = Array.isArray(data.pads) ? data.pads : []
  const traces = Array.isArray(data.traces) ? data.traces : []
  const vias = Array.isArray(data.vias) ? data.vias : []
  const from = padRef(options.from, pads, net, 'from')
  const to = padRef(options.to, pads, net, 'to')
  if (from.error) return { ok: false, reason: from.error }
  if (to.error) return { ok: false, reason: to.error }
  if (from.pad && from.pad.net && from.pad.net !== net) return { ok: false, reason: 'FROM_NET_MISMATCH', fromPadNet: from.pad.net }
  if (to.pad && to.pad.net && to.pad.net !== net) return { ok: false, reason: 'TO_NET_MISMATCH', toPadNet: to.pad.net }

  const cols = Math.max(2, Math.floor((bbox.maxX - bbox.minX) / stepMil) + 1)
  const rows = Math.max(2, Math.floor((bbox.maxY - bbox.minY) / stepMil) + 1)
  const layers = Array.isArray(options.layers) && options.layers.length > 0
    ? options.layers.map(Number).filter((layer) => layer === 1 || layer === 2)
    : [1, 2]
  if (layers.length === 0) return { ok: false, reason: 'NO_LAYER' }

  const netKind = classifyNet(net)
  const widthMil = Number.isFinite(Number(options.width)) && Number(options.width) > 0
    ? Number(options.width)
    : netWidthMil(net)
  const routeHalfMil = widthMil / 2

  // Prefer a single-layer route. Only fall through to the full layer set when
  // the single-layer attempt proves there is no path on that layer.
  if (
    options.singleLayerFirst !== false &&
    layers.length > 1 &&
    (from.layer === 1 || from.layer === 2) &&
    from.layer === to.layer
  ) {
    const single = solveRoutePath(data, { ...options, layers: [from.layer], singleLayerFirst: false })
    if (single.ok) {
      return { ...single, singleLayer: true, layersAttempted: [from.layer] }
    }
  }

  const layerIndex = new Map(layers.map((layer, index) => [layer, index]))
  const grid = Array.from({ length: layers.length }, () => new Uint8Array(cols * rows))
  const cellX = (col) => bbox.minX + col * stepMil
  const cellY = (row) => bbox.minY + row * stepMil
  const indexOf = (col, row) => row * cols + col
  const pointAt = (col, row) => [cellX(col), cellY(row)]

  const blocked = (li, col, row) => {
    if (col < 0 || row < 0 || col >= cols || row >= rows) return true
    return grid[li][indexOf(col, row)] === 1
  }
  const markCell = (li, col, row) => {
    if (col >= 0 && row >= 0 && col < cols && row < rows) grid[li][indexOf(col, row)] = 1
  }
  const markRect = (li, minX, minY, maxX, maxY) => {
    const c0 = Math.max(0, Math.floor((minX - bbox.minX) / stepMil))
    const c1 = Math.min(cols - 1, Math.ceil((maxX - bbox.minX) / stepMil))
    const r0 = Math.max(0, Math.floor((minY - bbox.minY) / stepMil))
    const r1 = Math.min(rows - 1, Math.ceil((maxY - bbox.minY) / stepMil))
    for (let row = r0; row <= r1; row += 1) for (let col = c0; col <= c1; col += 1) markCell(li, col, row)
  }
  const markCircle = (li, x, y, radius) => markRect(li, x - radius, y - radius, x + radius, y + radius)
  const markSegment = (li, x1, y1, x2, y2, radius) => {
    const minX = Math.min(x1, x2) - radius
    const maxX = Math.max(x1, x2) + radius
    const minY = Math.min(y1, y2) - radius
    const maxY = Math.max(y1, y2) + radius
    const c0 = Math.max(0, Math.floor((minX - bbox.minX) / stepMil))
    const c1 = Math.min(cols - 1, Math.ceil((maxX - bbox.minX) / stepMil))
    const r0 = Math.max(0, Math.floor((minY - bbox.minY) / stepMil))
    const r1 = Math.min(rows - 1, Math.ceil((maxY - bbox.minY) / stepMil))
    for (let row = r0; row <= r1; row += 1) {
      for (let col = c0; col <= c1; col += 1) {
        if (pointToSegment(cellX(col), cellY(row), x1, y1, x2, y2) <= radius) markCell(li, col, row)
      }
    }
  }

  if (frame.points && frame.points.length >= 3) {
    for (let li = 0; li < layers.length; li += 1) {
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          if (!pointInPolygon(cellX(col), cellY(row), frame.points)) markCell(li, col, row)
        }
      }
    }
  }

  const markPad = (li, pad) => {
    const size = padSize(pad)
    const rotation = ((Number(pad.rotation) || 0) * Math.PI) / 180
    const cos = Math.cos(rotation)
    const sin = Math.sin(rotation)
    const halfW = size.w / 2 + clearanceMil + routeHalfMil
    const halfH = size.h / 2 + clearanceMil + routeHalfMil
    const extentX = Math.abs(halfW * cos) + Math.abs(halfH * sin)
    const extentY = Math.abs(halfW * sin) + Math.abs(halfH * cos)
    const minX = Number(pad.x) - extentX
    const maxX = Number(pad.x) + extentX
    const minY = Number(pad.y) - extentY
    const maxY = Number(pad.y) + extentY
    const c0 = Math.max(0, Math.floor((minX - bbox.minX) / stepMil))
    const c1 = Math.min(cols - 1, Math.ceil((maxX - bbox.minX) / stepMil))
    const r0 = Math.max(0, Math.floor((minY - bbox.minY) / stepMil))
    const r1 = Math.min(rows - 1, Math.ceil((maxY - bbox.minY) / stepMil))
    for (let row = r0; row <= r1; row += 1) {
      for (let col = c0; col <= c1; col += 1) {
        const dx = cellX(col) - Number(pad.x)
        const dy = cellY(row) - Number(pad.y)
        const localX = dx * cos + dy * sin
        const localY = -dx * sin + dy * cos
        if (Math.abs(localX) <= halfW && Math.abs(localY) <= halfH) markCell(li, col, row)
      }
    }
  }

  const startPadId = from.pad ? String(from.pad.id) : null
  const goalPadId = to.pad ? String(to.pad.id) : null
  for (const pad of pads) {
    if (String(pad.id) === startPadId || String(pad.id) === goalPadId) continue
    if (!pad.net || pad.net !== net) {
      const padLayers = Number(pad.layer) === 12 ? layers : [Number(pad.layer)]
      for (const layer of padLayers) {
        const li = layerIndex.get(layer)
        if (li !== undefined) markPad(li, pad)
      }
    }
  }
  for (const trace of traces) {
    const li = layerIndex.get(Number(trace.layer))
    if (li === undefined) continue
    markSegment(li, Number(trace.x1), Number(trace.y1), Number(trace.x2), Number(trace.y2), (Number(trace.width) || 0) / 2 + clearanceMil + routeHalfMil)
  }
  for (const via of vias) {
    if (via.net === net) continue
    for (let li = 0; li < layers.length; li += 1) {
      markCircle(li, Number(via.x), Number(via.y), (Number(via.diameter) || 0) / 2 + clearanceMil + routeHalfMil)
    }
  }

  const freeAround = (x, y, layer) => {
    const li = layerIndex.get(layer)
    if (li === undefined) return
    const radius = stepMil * 0.75
    const c0 = Math.max(0, Math.floor((x - radius - bbox.minX) / stepMil))
    const c1 = Math.min(cols - 1, Math.ceil((x + radius - bbox.minX) / stepMil))
    const r0 = Math.max(0, Math.floor((y - radius - bbox.minY) / stepMil))
    const r1 = Math.min(rows - 1, Math.ceil((y + radius - bbox.minY) / stepMil))
    for (let row = r0; row <= r1; row += 1) for (let col = c0; col <= c1; col += 1) grid[li][indexOf(col, row)] = 0
  }
  const startLayers = Number(from.layer) === 12 ? layers : [Number(from.layer) || layers[0]]
  const goalLayers = Number(to.layer) === 12 ? layers : [Number(to.layer) || layers[0]]
  for (const layer of startLayers) freeAround(from.x, from.y, layer)
  for (const layer of goalLayers) freeAround(to.x, to.y, layer)

  const startCols = startLayers.map((layer) => Math.max(0, Math.min(cols - 1, Math.round((from.x - bbox.minX) / stepMil))))
  const startRows = startLayers.map((layer) => Math.max(0, Math.min(rows - 1, Math.round((from.y - bbox.minY) / stepMil))))
  const goalCells = goalLayers.map((layer) => ({
    li: layerIndex.get(layer),
    col: Math.max(0, Math.min(cols - 1, Math.round((to.x - bbox.minX) / stepMil))),
    row: Math.max(0, Math.min(rows - 1, Math.round((to.y - bbox.minY) / stepMil))),
  })).filter((item) => item.li !== undefined)
  if (goalCells.length === 0) return { ok: false, reason: 'GOAL_LAYER_UNAVAILABLE' }
  const goalKeys = new Set(goalCells.map((item) => item.li * cols * rows + indexOf(item.col, item.row)))
  const isGoal = (li, col, row) => goalKeys.has(li * cols * rows + indexOf(col, row))

  const total = cols * rows * layers.length
  const gScore = new Float64Array(total).fill(Infinity)
  const came = new Int32Array(total).fill(-1)
  const cameVia = new Uint8Array(total)
  const closed = new Uint8Array(total)
  const heap = new MinHeap()
  const nodeKey = (li, col, row) => li * cols * rows + indexOf(col, row)
  const heuristic = (li, col, row) => {
    let best = Infinity
    for (const goal of goalCells) {
      const dx = Math.abs(col - goal.col)
      const dy = Math.abs(row - goal.row)
      const octile = (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy)
      const layerPenalty = goal.li === li ? 0 : viaCost
      if (octile + layerPenalty < best) best = octile + layerPenalty
    }
    return best
  }
  const dirs = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
  ]
  let startNodeCount = 0
  for (let i = 0; i < startLayers.length; i += 1) {
    const li = layerIndex.get(startLayers[i])
    if (li === undefined) continue
    const col = startCols[i]
    const row = startRows[i]
    if (blocked(li, col, row)) continue
    const key = nodeKey(li, col, row)
    gScore[key] = 0
    heap.push(heuristic(li, col, row), { key, li, col, row })
    startNodeCount += 1
  }
  if (startNodeCount === 0) return { ok: false, reason: 'START_BLOCKED' }

  let expanded = 0
  let goal = null
  while (heap.size > 0 && expanded < maxNodes) {
    const current = heap.pop()
    if (closed[current.key]) continue
    closed[current.key] = 1
    expanded += 1
    if (isGoal(current.li, current.col, current.row)) { goal = current; break }
    const baseCost = gScore[current.key]
    for (const [dx, dy, cost] of dirs) {
      const col = current.col + dx
      const row = current.row + dy
      if (blocked(current.li, col, row)) continue
      if (dx !== 0 && dy !== 0) {
        if (blocked(current.li, current.col + dx, current.row) || blocked(current.li, current.col, current.row + dy)) continue
      }
      const key = nodeKey(current.li, col, row)
      if (closed[key]) continue
      const next = baseCost + cost * stepMil
      if (next + 1e-6 >= gScore[key]) continue
      gScore[key] = next
      came[key] = current.key
      heap.push(next + heuristic(current.li, col, row) * stepMil, { key, li: current.li, col, row })
    }
    for (let li = 0; li < layers.length; li += 1) {
      if (li === current.li) continue
      if (blocked(li, current.col, current.row)) continue
      const key = nodeKey(li, current.col, current.row)
      if (closed[key]) continue
      const next = baseCost + viaCost * stepMil
      if (next + 1e-6 >= gScore[key]) continue
      gScore[key] = next
      came[key] = current.key
      cameVia[key] = 1
      heap.push(next + heuristic(li, current.col, current.row) * stepMil, { key, li, col: current.col, row: current.row })
    }
  }
  if (!goal) return { ok: false, reason: expanded >= maxNodes ? 'SEARCH_LIMIT' : 'NO_PATH', expanded, grid: { cols, rows, stepMil } }

  const states = []
  let cursor = goal.key
  let guard = 0
  while (cursor >= 0 && guard < total + 5) {
    const li = Math.floor(cursor / (cols * rows))
    const cell = cursor % (cols * rows)
    const col = cell % cols
    const row = Math.floor(cell / cols)
    states.push({ li, col, row, via: cameVia[cursor] === 1 })
    cursor = came[cursor]
    guard += 1
  }
  states.reverse()
  const viaPoints = []
  const runs = []
  let current = null
  for (const state of states) {
    const point = [cellX(state.col), cellY(state.row)]
    if (!current) {
      current = { layer: layers[state.li], points: [point] }
    } else if (state.via) {
      current.points.push(point)
      runs.push(current)
      current = { layer: layers[state.li], points: [point] }
    } else {
      current.points.push(point)
    }
    if (state.via) {
      const previous = runs.length > 0 ? runs[runs.length - 1].layer : current.layer
      viaPoints.push({ x: round(point[0]), y: round(point[1]), fromLayer: previous, toLayer: layers[state.li] })
    }
  }
  if (current) runs.push(current)
  if (runs.length === 0) return { ok: false, reason: 'NO_PATH', expanded }

  const segments = runs.map((run, index) => {
    const points = run.points.map(([x, y]) => [x, y])
    if (index === 0) points.unshift([from.x, from.y])
    if (index === runs.length - 1) points.push([to.x, to.y])
    const cleaned = simplify(points)
    const rounded = chamferRightAngles(cleaned, stepMil)
    return { layer: run.layer, points: rounded.map(([x, y]) => [round(x), round(y)]) }
  }).filter((segment) => segment.points.length >= 2 && segment.points.some((point, index) => index > 0 && (point[0] !== segment.points[index - 1][0] || point[1] !== segment.points[index - 1][1])))
  const path = segments.flatMap((segment) => segment.points)
  let lengthMil = 0
  for (const segment of segments) {
    for (let i = 1; i < segment.points.length; i += 1) {
      lengthMil += Math.hypot(segment.points[i][0] - segment.points[i - 1][0], segment.points[i][1] - segment.points[i - 1][1])
    }
  }
  return {
    ok: true,
    net,
    from: { x: round(from.x), y: round(from.y), layer: from.layer, pad: from.pad ? { designator: from.pad.designator, pin: from.pad.pin, net: from.pad.net } : null },
    to: { x: round(to.x), y: round(to.y), layer: to.layer, pad: to.pad ? { designator: to.pad.designator, pin: to.pad.pin, net: to.pad.net } : null },
    layers,
    stepMil,
    clearanceMm: round(clearanceMil / MM),
    netClass: netKind,
    widthMil,
    widthSource: Number.isFinite(Number(options.width)) && Number(options.width) > 0 ? 'override' : 'rule',
    singleLayer: layers.length === 1,
    viaCount: viaPoints.length,
    viasPaired: viaPoints.every((via) => (via.fromLayer === 1 || via.fromLayer === 2) && (via.toLayer === 1 || via.toLayer === 2) && via.fromLayer !== via.toLayer),
    grid: { cols, rows, layers: layers.length },
    path,
    points: path,
    segments,
    vias: viaPoints,
    lengthMil: round(lengthMil),
    lengthMm: round(lengthMil / MM),
    expanded,
    reason: null,
  }
}
