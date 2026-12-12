/**
 * Recovery-oriented EasyEDA snippets:
 *  - read / adjust the current DRC rule configuration
 *  - replace a net segment atomically (new tracks first, then old removed)
 *  - snapshot and restore tracks + vias for a simple undo path
 *
 * The snippets intentionally avoid timers. EasyEDA's extension runtime does
 * not run setTimeout(>=1ms) reliably while an /execute request is pending.
 */
import { APPLY_DIALOG_HELPER, PCB_ACTIVE_HELPER } from './protocol.js'

const PCB_CONTEXT = `${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
if (!pcbActive) return { ok: false, reason: 'PCB_NOT_ACTIVE', switchError };
`

/** Read the active DRC configuration and the net-specific rules. */
export function ruleConfigCode({ raw = false } = {}) {
  const includeRaw = raw === true
  return `
const current = await eda.pcb_Drc.getCurrentRuleConfiguration();
const config = (current && current.config) || {};
const spacingRoot = (config.Spacing && config.Spacing['Safe Spacing']) || {};
const tables = [];
for (const [name, value] of Object.entries(spacingRoot)) {
  if (!value || typeof value !== 'object') continue;
  const content = (value.tables && value.tables['1'] && value.tables['1'].content) || value.table || null;
  tables.push({
    name,
    unit: value.unit || 'mm',
    columns: value.column || [],
    rows: value.row || [],
    content,
    isSetDefault: !!value.isSetDefault,
  });
}
const netRules = await eda.pcb_Drc.getNetRules().catch(() => []);
const netClasses = await eda.pcb_Drc.getAllNetClasses().catch(() => []);
return {
  ok: true,
  name: (current && current.name) || null,
  tables,
  netRules: Array.isArray(netRules) ? netRules.filter((rule) => rule && rule.name).slice(0, 300) : [],
  netClasses,
  raw: ${includeRaw ? 'current' : 'null'},
};
`.trim()
}

/**
 * Adjust track-to-* clearance in every copper-thickness safe-spacing table.
 * Dry-run by default; pass apply:true to call overwriteCurrentRuleConfiguration.
 */
export function ruleSetCode({ clearanceMm, apply = false } = {}) {
  const clearance = Number(clearanceMm)
  if (!Number.isFinite(clearance) || clearance <= 0) {
    return `return { ok: false, reason: 'INVALID_CLEARANCE' };`
  }
  return `
const clearanceMm = ${clearance};
const apply = ${apply === true ? 'true' : 'false'};
const current = await eda.pcb_Drc.getCurrentRuleConfiguration();
const config = JSON.parse(JSON.stringify((current && current.config) || {}));
const spacingRoot = (config.Spacing && config.Spacing['Safe Spacing']) || {};
const changes = [];
for (const [tableName, table] of Object.entries(spacingRoot)) {
  if (!table || typeof table !== 'object') continue;
  if (table.unit && table.unit !== 'mm') continue;
  const slots = [];
  const nested = table.tables && table.tables['1'];
  if (nested && Array.isArray(nested.content)) slots.push({ content: nested.content, where: tableName + '.' + 'tables.1' });
  if (Array.isArray(table.table)) slots.push({ content: table.table, where: tableName + '.table' });
  for (const slot of slots) {
    const content = slot.content;
    if (!Array.isArray(content) || content.length === 0) continue;
    let changed = 0;
    for (let col = 0; col < (content[0] || []).length; col += 1) {
      if (content[0][col] !== clearanceMm) { content[0][col] = clearanceMm; changed += 1; }
    }
    for (let row = 1; row < content.length; row += 1) {
      if (!Array.isArray(content[row])) continue;
      if (content[row][0] !== clearanceMm) { content[row][0] = clearanceMm; changed += 1; }
    }
    changes.push({ table: slot.where, changed });
  }
}
const result = { ok: true, clearanceMm, apply, dryRun: !apply, name: (current && current.name) || null, changes };
if (apply) {
  result.saved = await eda.pcb_Drc.overwriteCurrentRuleConfiguration(config);
}
return result;
`.trim()
}

/** Read all tracks and vias so a host-side snapshot can restore a routing mistake. */
export function snapshotCode() {
  return `${PCB_CONTEXT}
const lineIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
const tracks = [];
for (let i = 0; i < lineIds.length; i += 40) {
  const batch = await eda.pcb_PrimitiveLine.get(lineIds.slice(i, i + 40));
  for (const line of batch || []) {
    const layer = line.getState_Layer ? line.getState_Layer() : null;
    if (layer !== 1 && layer !== 2) continue;
    tracks.push({
      x1: line.getState_StartX ? line.getState_StartX() : line.startX,
      y1: line.getState_StartY ? line.getState_StartY() : line.startY,
      x2: line.getState_EndX ? line.getState_EndX() : line.endX,
      y2: line.getState_EndY ? line.getState_EndY() : line.endY,
      layer,
      net: line.getState_Net ? line.getState_Net() : line.net,
      width: line.getState_LineWidth ? line.getState_LineWidth() : line.lineWidth,
    });
  }
}
const viaIds = await eda.pcb_PrimitiveVia.getAllPrimitiveId();
const vias = [];
for (let i = 0; i < viaIds.length; i += 40) {
  const batch = await eda.pcb_PrimitiveVia.get(viaIds.slice(i, i + 40));
  for (const via of batch || []) {
    vias.push({
      x: via.getState_X ? via.getState_X() : via.x,
      y: via.getState_Y ? via.getState_Y() : via.y,
      diameter: via.getState_Diameter ? via.getState_Diameter() : via.diameter,
      holeDiameter: via.getState_HoleDiameter ? via.getState_HoleDiameter() : via.holeDiameter,
      net: via.getState_Net ? via.getState_Net() : via.net,
      viaType: via.getState_ViaType ? via.getState_ViaType() : via.viaType,
    });
  }
}
return { ok: true, pcbUuid, trackCount: tracks.length, viaCount: vias.length, tracks, vias };
`.trim()
}

async function deleteById(moduleName, id) {
  for (const payload of [[id], id]) {
    try {
      const result = await moduleName.delete(payload)
      if (result !== false) return true
    } catch {
      // try the next signature
    }
  }
  return false
}

/** Restore a host-side snapshot by rebuilding tracks and vias. */
export function restoreCode(snapshot = {}) {
  const tracks = Array.isArray(snapshot.tracks) ? snapshot.tracks : []
  const vias = Array.isArray(snapshot.vias) ? snapshot.vias : []
  return `${PCB_CONTEXT}
const tracks = ${JSON.stringify(tracks)};
const vias = ${JSON.stringify(vias)};
const removed = { tracks: 0, vias: 0, failed: [] };
const lineIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
for (const id of lineIds) {
  const line = await eda.pcb_PrimitiveLine.get([id]).catch(() => []);
  const item = Array.isArray(line) ? line[0] : line;
  const layer = item && (item.getState_Layer ? item.getState_Layer() : item.layer);
  if (layer !== 1 && layer !== 2) continue;
  let deleted = false;
  for (const payload of [[id], id]) {
    try { const r = await eda.pcb_PrimitiveLine.delete(payload); if (r !== false) { deleted = true; break; } } catch {}
  }
  if (deleted) removed.tracks += 1; else removed.failed.push('track:' + id);
}
const viaIds = await eda.pcb_PrimitiveVia.getAllPrimitiveId();
for (const id of viaIds) {
  let deleted = false;
  for (const payload of [[id], id]) {
    try { const r = await eda.pcb_PrimitiveVia.delete(payload); if (r !== false) { deleted = true; break; } } catch {}
  }
  if (deleted) removed.vias += 1; else removed.failed.push('via:' + id);
}
const created = { tracks: 0, vias: 0, failed: [] };
for (const track of tracks) {
  try {
    await eda.pcb_PrimitiveLine.create(track.net || '', Number(track.layer) || 1, Number(track.x1), Number(track.y1), Number(track.x2), Number(track.y2), Number(track.width) || 6, false);
    created.tracks += 1;
  } catch (error) { created.failed.push('track:' + String((error && error.message) || error)); }
}
for (const via of vias) {
  try {
    await eda.pcb_PrimitiveVia.create(Number(via.x), Number(via.y), Number(via.diameter) || 24, Number(via.holeDiameter) || 12, via.net || '', Number(via.viaType) || 0);
    created.vias += 1;
  } catch (error) { created.failed.push('via:' + String((error && error.message) || error)); }
}
return { ok: created.failed.length === 0, removed, created, trackCount: tracks.length, viaCount: vias.length };
`.trim()
}

/**
 * Replace the same-net segments in a region. New segments are created first;
 * old ones are deleted only after every new segment exists. If deletion fails,
 * the new segments are removed and deleted old segments are recreated.
 */
export function routeReplaceCode({ net, layer = 1, width = 10, region = null, points = [] } = {}) {
  const safeNet = String(net || '').trim()
  const safeWidth = Number.isFinite(Number(width)) && Number(width) > 0 ? Number(width) : 10
  const safePoints = Array.isArray(points)
    ? points.map((point) => [Number(point[0]), Number(point[1])]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    : []
  return `${PCB_CONTEXT}
const net = ${JSON.stringify(safeNet)};
const layer = ${Number(layer) || 1};
const region = ${JSON.stringify(region)};
const points = ${JSON.stringify(safePoints)};
if (!net) return { ok: false, reason: 'NET_REQUIRED' };
if (points.length < 2) return { ok: false, reason: 'POINTS_REQUIRED' };
const lineIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
const lines = [];
for (let i = 0; i < lineIds.length; i += 40) {
  const batch = await eda.pcb_PrimitiveLine.get(lineIds.slice(i, i + 40));
  for (const line of batch || []) {
    const id = line.getState_PrimitiveId ? line.getState_PrimitiveId() : line.primitiveId;
    const layerValue = line.getState_Layer ? line.getState_Layer() : line.layer;
    const netValue = line.getState_Net ? line.getState_Net() : line.net;
    const x1 = line.getState_StartX ? line.getState_StartX() : line.startX;
    const y1 = line.getState_StartY ? line.getState_StartY() : line.startY;
    const x2 = line.getState_EndX ? line.getState_EndX() : line.endX;
    const y2 = line.getState_EndY ? line.getState_EndY() : line.endY;
    lines.push({ id, layer: layerValue, net: netValue, x1, y1, x2, y2 });
  }
}
const overlapsRegion = (line) => {
  if (!region) return true;
  const minX = Math.min(Number(line.x1), Number(line.x2));
  const maxX = Math.max(Number(line.x1), Number(line.x2));
  const minY = Math.min(Number(line.y1), Number(line.y2));
  const maxY = Math.max(Number(line.y1), Number(line.y2));
  return maxX >= Number(region.x1 || region.minX) && minX <= Number(region.x2 || region.maxX)
    && maxY >= Number(region.y1 || region.minY) && minY <= Number(region.y2 || region.maxY);
};
const old = lines.filter((line) => line.layer === layer && line.net === net && overlapsRegion(line));
const created = [];
try {
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (x1 === x2 && y1 === y2) continue;
    const line = await eda.pcb_PrimitiveLine.create(net, layer, x1, y1, x2, y2, ${safeWidth}, false);
    const primitiveId = line && (line.getState_PrimitiveId ? line.getState_PrimitiveId() : line.primitiveId);
    created.push(primitiveId);
  }
} catch (error) {
  for (const id of created) { try { await eda.pcb_PrimitiveLine.delete([id]); } catch {} }
  return { ok: false, reason: 'CREATE_FAILED', message: String((error && error.message) || error), oldCount: old.length };
}
const deleted = [];
const failed = [];
for (const line of old) {
  let removed = false;
  for (const payload of [[line.id], line.id]) {
    try { const r = await eda.pcb_PrimitiveLine.delete(payload); if (r !== false) { removed = true; break; } } catch {}
  }
  if (removed) deleted.push(line); else failed.push(line.id);
}
if (failed.length > 0) {
  for (const id of created) { try { await eda.pcb_PrimitiveLine.delete([id]); } catch {} }
  for (const line of deleted) {
    try { await eda.pcb_PrimitiveLine.create(line.net || '', line.layer, line.x1, line.y1, line.x2, line.y2, ${safeWidth}, false); } catch {}
  }
  return { ok: false, reason: 'DELETE_FAILED', failed, restored: true, created: created.length };
}
return { ok: true, net, layer, created: created.length, deleted: deleted.length, createdIds: created, oldCount: old.length, points };
`.trim()
}
