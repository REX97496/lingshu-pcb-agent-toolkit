/**
 * Shared bridge protocol constants and the JavaScript snippets executed inside
 * the EasyEDA Pro extension runtime.
 *
 * Everything in this file is data: the snippets are sent verbatim over the
 * easyeda-bridge WebSocket and executed with `eda` in scope. Keep them free of
 * comments (the gateway collapses multi-line code to one line) and make every
 * snippet `return` a JSON-serialisable value.
 */

export const SERVICE_ID = 'easyeda-bridge'
export const DEFAULT_PORT_START = 49620
export const DEFAULT_PORT_END = 49629
export const DEFAULT_TIMEOUT_MS = 30_000
export const MAX_TIMEOUT_MS = 920_000
export const MAX_CODE_LENGTH = 200_000
export const GATEWAY_EXTENSION_URL = 'https://jlc-ext.com/item/oshwhub/run-api-gateway'

/** Current bridge protocol version implemented by this plugin. */
import { netWidthMil } from '../net-rules.js'

export const PROTOCOL_VERSION = 1

/** The status probe used by `eda_status`, the sidebar, and the agent. */
export const PROBE_SNIPPET = `
const project = await eda.dmt_Project.getCurrentProjectInfo();
const document = await eda.dmt_SelectControl.getCurrentDocumentInfo();
let boards = null;
try { boards = await eda.dmt_Board.getAllBoardsInfo(); } catch (error) { boards = String(error && error.message || error); }
let documentTypes = null;
try { documentTypes = Object.assign({}, EDMT_EditorDocumentType); } catch (error) { documentTypes = null; }
return { project, document, boards, documentTypes };
`.trim()

/** Export the active schematic page as a PNG data URL for the sidebar preview. */
export const PREVIEW_PNG_SNIPPET = `
const width = Math.max(320, Math.min(2048, Number(__WIDTH__) || 960));
let exportError = null;
if (eda.sch_ManufactureData && typeof eda.sch_ManufactureData.getPngFile === 'function') {
  try {
    const file = await eda.sch_ManufactureData.getPngFile('dsh-eda-preview', { width });
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const base64 = btoa(binary);
      const isPng = base64.startsWith('iVBORw0KGgo');
      if (isPng) {
        return { ok: true, isPng: true, name: file.name, size: bytes.length, mime: 'image/png', dataUrl: 'data:image/png;base64,' + base64 };
      }
    }
  } catch (error) {
    exportError = String((error && error.message) || error);
  }
}
if (!eda.dmt_EditorControl || typeof eda.dmt_EditorControl.getCurrentRenderedAreaImage !== 'function') {
  return { ok: false, reason: 'unsupported', message: exportError || '当前嘉立创EDA版本没有可用的预览导出接口' };
}
try {
  const captured = await eda.dmt_EditorControl.getCurrentRenderedAreaImage();
  if (!captured) return { ok: false, reason: 'no-image', message: exportError || '当前活动标签没有可渲染画布（请打开原理图或 PCB）' };
  if (typeof captured === 'string') {
    return { ok: true, fallback: 'viewport', isPng: true, mime: 'image/png', name: 'viewport.png', size: captured.length, dataUrl: captured, exportError };
  }
  const mime = captured.type || 'image/png';
  const bytes = new Uint8Array(await captured.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return { ok: true, fallback: 'viewport', isPng: mime === 'image/png', mime, name: 'viewport.png', size: bytes.length, dataUrl: 'data:' + mime + ';base64,' + btoa(binary), exportError };
} catch (error) {
  return { ok: false, reason: 'preview-error', message: String((error && error.message) || error), exportError };
}
`.trim()

/**
 * Capture the editor viewport exactly as the user sees it. This is the live
 * picture shown at the top of the 嘉立创 panel and the image returned by
 * `eda_view`; `getCurrentRenderedAreaImage` is the only public API that
 * captures the active canvas rather than exporting a manufacturing file.
 */
export const CAPTURE_VIEW_SNIPPET = `
if (!eda.dmt_EditorControl || typeof eda.dmt_EditorControl.getCurrentRenderedAreaImage !== 'function') {
  return { ok: false, reason: 'unsupported', message: '当前嘉立创EDA版本没有 dmt_EditorControl.getCurrentRenderedAreaImage' };
}
try { window.dispatchEvent(new Event('resize')); } catch (error) { /* ignore */ }
let captured;
try {
  captured = await eda.dmt_EditorControl.getCurrentRenderedAreaImage();
} catch (error) {
  return { ok: false, reason: 'capture-error', message: String((error && error.message) || error) };
}
if (!captured) {
  return { ok: false, reason: 'no-image', message: '当前活动标签没有可截取的画布（起始页/后台标签）' };
}
if (typeof captured === 'string') {
  return { ok: true, mime: 'image/png', size: captured.length, dataUrl: captured };
}
const mime = captured.type || 'image/png';
const bytes = new Uint8Array(await captured.arrayBuffer());
let binary = '';
const chunk = 0x8000;
for (let i = 0; i < bytes.length; i += chunk) {
  binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
}
const base64 = btoa(binary);
return { ok: true, mime, size: bytes.length, dataUrl: 'data:' + mime + ';base64,' + base64 };
`.trim()

/**
 * Shared DOM helper used while a PCB/import dialog is waiting for the user to
 * confirm “应用更改”. EasyEDA professional renders its dialogs in the page DOM,
 * so the extension can click the confirmation button even when the API call is
 * still waiting for it.
 */
const APPLY_DIALOG_HELPER = `
const normalizeText = (value) => String(value || '').replaceAll(' ', '').replace(/[：:]/g, '').toLowerCase();
const isVisible = (el) => {
  if (!el || !el.getBoundingClientRect) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (el.offsetParent === null && rect.top === 0 && rect.left === 0) return false;
  return true;
};
const applyTexts = new Set(['应用更改', '应用修改', 'applychanges', 'applychange']);
const findApplyButtons = () => {
  if (typeof document === 'undefined') return [];
  const nodes = Array.from(document.querySelectorAll('button,[role="button"]')).slice(0, 300);
  return nodes.filter((el) => !el.disabled && isVisible(el) && el.children.length <= 2 && applyTexts.has(normalizeText(el.textContent))).slice(0, 8);
};
const clickApplyNow = () => {
  const candidates = findApplyButtons();
  if (candidates.length === 0) return null;
  const el = candidates[0];
  try { el.click(); } catch (error) { /* try DOM events below */ }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); } catch (error) { /* ignore */ }
  }
  return { clicked: true, text: String(el.textContent || '').trim() };
};
// EasyEDA never fires timers >= 1ms while /execute is in flight, so wait for
// the dialog through DOM mutations instead of sleep().
const watchApplyDialog = () => {
  const immediate = clickApplyNow();
  if (immediate) return { promise: Promise.resolve(immediate), stop() {} };
  if (typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) {
    return { promise: Promise.resolve({ clicked: false, reason: 'no-dom' }), stop() {} };
  }
  let observer = null;
  const promise = new Promise((resolve) => {
    observer = new MutationObserver(() => {
      const result = clickApplyNow();
      if (result) {
        try { observer.disconnect(); } catch (error) { /* ignore */ }
        resolve(result);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'disabled', 'aria-hidden'] });
  });
  return { promise, stop: () => { try { if (observer) observer.disconnect(); } catch (error) { /* ignore */ } } };
};
const modalText = () => {
  if (typeof document === 'undefined') return [];
  const nodes = Array.from(document.querySelectorAll('[role="dialog"]')).slice(0, 10);
  return nodes.filter(isVisible).map((el) => String(el.textContent || '').trim()).filter(Boolean).slice(0, 3);
};
`

/**
 * Board outline frame for edge checks. EasyEDA's outline is a set of layer-11
 * line segments; the common case is a rounded rectangle, so derive its bounds
 * and corner radius, then build a polygon for point-in-board tests.
 */
const BOARD_EDGE_HELPER = `
const loadPcbLines = async () => {
  const api = eda.pcb_PrimitiveLine;
  if (!api) return { lines: [], source: 'none' };
  let ids = [];
  try {
    if (typeof api.getAllPrimitiveId === 'function') ids = await api.getAllPrimitiveId();
  } catch (error) {
    ids = [];
  }
  const lines = [];
  if (Array.isArray(ids) && ids.length > 0) {
    for (let index = 0; index < ids.length; index += 60) {
      const batch = await api.get(ids.slice(index, index + 60));
      if (Array.isArray(batch)) lines.push(...batch);
    }
    if (lines.length > 0) return { lines, source: 'getAllPrimitiveId' };
  }
  if (typeof api.getAll === 'function') {
    try {
      const all = await api.getAll();
      if (Array.isArray(all)) return { lines: all, source: 'getAll' };
    } catch (error) {
      return { lines, source: 'none' };
    }
  }
  return { lines, source: Array.isArray(ids) && ids.length ? 'getAllPrimitiveId' : 'none' };
};
const linePrimitiveId = (line) => String(
  (line && (line.primitiveId || line.PrimitiveId || (typeof line.getState_PrimitiveId === 'function' ? line.getState_PrimitiveId() : ''))) || ''
);
const lineLayer = (line) => {
  if (line && typeof line.getState_Layer === 'function') return Number(line.getState_Layer());
  return Number((line && (line.layer ?? line.Layer)) || 0);
};
const lineEndpoint = (line, name) => {
  if (line && typeof line['getState_' + name] === 'function') return Number(line['getState_' + name]());
  if (!line) return NaN;
  const lower = name.charAt(0).toLowerCase() + name.slice(1);
  return Number(line[lower] ?? line[name] ?? NaN);
};
const pruneDangling = (segments) => {
  let active = segments.slice();
  for (let pass = 0; pass < 20; pass += 1) {
    const degree = new Map();
    for (const segment of active) {
      degree.set(segment.a, (degree.get(segment.a) || 0) + 1);
      degree.set(segment.b, (degree.get(segment.b) || 0) + 1);
    }
    const next = active.filter((segment) => degree.get(segment.a) > 1 && degree.get(segment.b) > 1);
    if (next.length === active.length) break;
    active = next;
  }
  return active;
};
const loadBoardFrame = async () => {
  const lineResult = await loadPcbLines();
  const segments = [];
  const coordByKey = new Map();
  const keyOf = (x, y) => Math.round(x * 1000) + ',' + Math.round(y * 1000);
  for (const line of lineResult.lines) {
    if (lineLayer(line) !== 11) continue;
    const x1 = lineEndpoint(line, 'StartX');
    const y1 = lineEndpoint(line, 'StartY');
    const x2 = lineEndpoint(line, 'EndX');
    const y2 = lineEndpoint(line, 'EndY');
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    const a = keyOf(x1, y1);
    const b = keyOf(x2, y2);
    if (a === b) continue;
    coordByKey.set(a, [x1, y1]);
    coordByKey.set(b, [x2, y2]);
    segments.push({ id: linePrimitiveId(line), a, b });
  }
  const active = pruneDangling(segments);
  if (active.length === 0) return null;
  const adjacency = new Map();
  for (const segment of active) {
    for (const pair of [[segment.a, segment.b], [segment.b, segment.a]]) {
      const list = adjacency.get(pair[0]) || [];
      list.push({ id: segment.id, to: pair[1] });
      adjacency.set(pair[0], list);
    }
  }
  const start = active[0].a;
  const startCoord = coordByKey.get(start);
  if (!startCoord) return null;
  const points = [startCoord];
  const used = new Set();
  let current = start;
  for (let guard = 0; guard < active.length + 5; guard += 1) {
    const options = (adjacency.get(current) || []).filter((option) => !used.has(option.id));
    if (options.length === 0) break;
    used.add(options[0].id);
    current = options[0].to;
    const coord = coordByKey.get(current);
    if (!coord) break;
    points.push(coord);
    if (current === start) break;
  }
  if (points.length < 3) return null;
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  return {
    bbox: { minX, maxX, minY, maxY },
    radius: 0,
    approx: 'board-outline polygon',
    points,
    closed: points.length > 2 && keyOf(points[0][0], points[0][1]) === keyOf(points[points.length - 1][0], points[points.length - 1][1]),
  };
};
const pointInPolygon = (x, y, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
};
const bboxOutsideFrame = (bbox, frame) => {
  if (!frame) return { outside: null, cornersOutside: null };
  const corners = [[bbox.minX, bbox.minY], [bbox.maxX, bbox.minY], [bbox.maxX, bbox.maxY], [bbox.minX, bbox.maxY]];
  let cornersOutside = 0;
  for (const corner of corners) {
    if (!pointInPolygon(corner[0], corner[1], frame.points)) cornersOutside += 1;
  }
  return { outside: cornersOutside > 0, cornersOutside };
};
`

/**
 * Read the DRC "Safe Spacing" matrix from the live editor.  Different element
 * pairs (Track/Track, Track/Pad, Pad/Pad, ...) have different required
 * clearances; a single global maximum is too coarse and reports ordinary
 * 6/10 mil spacing as if it had to satisfy the largest matrix cell.
 */
const DRC_CLEARANCE_HELPER = `
const normalizeDrcElement = (value) => {
  const raw = value && typeof value === 'object'
    ? (value.name || value.label || value.value || value.type || '')
    : value;
  const text = String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!text) return null;
  if (text.includes('track') || text.includes('trace')) return 'track';
  if (text.includes('via')) return 'via';
  if (text.includes('pad') || text.includes('smd')) return 'pad';
  if (text.includes('hole') || text.includes('drill')) return 'hole';
  if (text.includes('outline') || text.includes('boardedge')) return 'boardoutline';
  if (text.includes('component') || text.includes('body')) return 'component';
  if (text.includes('silk')) return 'silkscreen';
  return text;
};
const drcElementList = (table, key) => {
  const list = table && (table[key] || table[key + 's']);
  if (!Array.isArray(list)) return [];
  return list.map((item) => normalizeDrcElement(item));
};
const loadDrcClearanceProfile = async () => {
  const empty = { pairs: {}, maxMm: null, tableCount: 0, sources: [] };
  try {
    const configuration = await eda.pcb_Drc.getCurrentRuleConfiguration();
    const spacing = configuration && configuration.config && configuration.config.Spacing && configuration.config.Spacing['Safe Spacing'];
    if (!spacing || typeof spacing !== 'object') return empty;
    const pairs = {};
    const sources = [];
    let maximum = 0;
    let tableCount = 0;
    for (const [name, table] of Object.entries(spacing)) {
      if (!table || typeof table !== 'object') continue;
      if (table.unit && table.unit !== 'mm') continue;
      const content = table.tables && table.tables['1'] && table.tables['1'].content
        ? table.tables['1'].content
        : table.table;
      if (!Array.isArray(content) || content.length === 0) continue;
      const columns = drcElementList(table, 'column');
      const rows = drcElementList(table, 'row');
      if (columns.length === 0 || rows.length === 0) continue;
      tableCount += 1;
      sources.push(name);
      for (let row = 0; row < content.length; row += 1) {
        for (let column = 0; column < (content[row] || []).length; column += 1) {
          const mm = Number(content[row][column]);
          if (!Number.isFinite(mm) || mm <= 0) continue;
          const rowName = rows[row] || null;
          const columnName = columns[column] || null;
          if (!rowName || !columnName) continue;
          const key = [rowName, columnName].sort().join('|');
          if (!pairs[key] || mm > pairs[key]) pairs[key] = mm;
          if (mm > maximum) maximum = mm;
        }
      }
    }
    return { pairs, maxMm: maximum > 0 ? maximum : null, tableCount, sources };
  } catch (error) {
    return { ...empty, error: String((error && error.message) || error) };
  }
};
const drcPairClearanceMm = (profile, first, second) => {
  const a = normalizeDrcElement(first);
  const b = normalizeDrcElement(second);
  if (!a || !b || !profile || !profile.pairs) return null;
  const value = profile.pairs[[a, b].sort().join('|')];
  return Number.isFinite(value) && value > 0 ? value : null;
};
const loadDrcClearanceMm = async () => {
  const profile = await loadDrcClearanceProfile();
  return profile.maxMm;
};
`

/**
 * Auto layout / auto route only work while the PCB editor tab is active.
 * EasyEDA returns a "success: true, 0 done" result when called from a
 * schematic tab, so switch to the matching PCB first and never lie about it.
 */
const PCB_ACTIVE_HELPER = `
const currentDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const wasPcb = !!(currentDoc && currentDoc.documentType === 3);
let switchedToPcb = false;
let pcbUuid = currentDoc && currentDoc.documentType === 3 ? currentDoc.uuid : null;
let switchError = null;
if (!pcbUuid) {
  const project = await eda.dmt_Project.getCurrentProjectInfo();
  const boards = (project && project.data) || [];
  let boardPcb = null;
  for (const board of boards) {
    const pages = (board && board.schematic && board.schematic.page) || [];
    if (pages.some((page) => page && page.uuid === (currentDoc && currentDoc.uuid))) {
      boardPcb = board.pcb && board.pcb.uuid;
      break;
    }
  }
  if (!boardPcb) {
    for (const board of boards) {
      if (board && board.pcb && board.pcb.uuid) { boardPcb = board.pcb.uuid; break; }
    }
  }
  if (boardPcb) {
    const pending = eda.dmt_EditorControl.openDocument(boardPcb)
      .then((value) => ({ value }))
      .catch((error) => ({ error: String((error && error.message) || error) }));
    const watch = watchApplyDialog();
    const first = await Promise.race([pending, watch.promise]);
    watch.stop();
    let settled = first;
    if (first && first.clicked !== undefined) { settled = await pending; }
    pcbUuid = boardPcb;
    if (settled && settled.error) switchError = settled.error;
  } else {
    switchError = 'no-pcb-found';
  }
}
const pcbDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const pcbActive = !!(pcbDoc && pcbDoc.documentType === 3);
switchedToPcb = pcbActive && !wasPcb;
`

/** Click the “应用更改” confirmation that EasyEDA shows after a schematic change. */
export const APPLY_CHANGES_SNIPPET = `${APPLY_DIALOG_HELPER}
const apply = clickApplyNow();
return { ok: true, apply: apply || { clicked: false }, dialogs: modalText() };
`.trim()

/** Import schematic changes into the PCB and confirm the resulting dialog. */
export const IMPORT_CHANGES_SNIPPET = `${APPLY_DIALOG_HELPER}
const uuid = __UUID__;
const preservePlacement = __PRESERVE__;
const componentIds = eda.pcb_PrimitiveComponent.getAllPrimitiveId
  ? await eda.pcb_PrimitiveComponent.getAllPrimitiveId()
  : [];
const snapshot = [];
if (preservePlacement) {
  for (let i = 0; i < componentIds.length; i += 40) {
    const batch = await eda.pcb_PrimitiveComponent.get(componentIds.slice(i, i + 40));
    for (const component of batch || []) {
      const designator = typeof component.getState_Designator === 'function' ? component.getState_Designator() : component.designator;
      if (!designator) continue;
      snapshot.push({
        designator,
        x: typeof component.getState_X === 'function' ? component.getState_X() : component.x,
        y: typeof component.getState_Y === 'function' ? component.getState_Y() : component.y,
        rotation: typeof component.getState_Rotation === 'function' ? component.getState_Rotation() : component.rotation,
      });
    }
  }
}
const pending = eda.pcb_Document.importChanges(uuid || undefined)
  .then((value) => ({ value }))
  .catch((error) => ({ error: String((error && error.message) || error) }));
const watch = watchApplyDialog();
const first = await Promise.race([pending, watch.promise]);
watch.stop();
let settled = first;
let apply = null;
if (first && first.clicked !== undefined) {
  apply = first;
  settled = await pending;
}
let restored = 0;
const restoreErrors = [];
if (preservePlacement && snapshot.length) {
  const byDesignator = new Map();
  const ids = eda.pcb_PrimitiveComponent.getAllPrimitiveId
    ? await eda.pcb_PrimitiveComponent.getAllPrimitiveId()
    : [];
  for (let i = 0; i < ids.length; i += 40) {
    const batch = await eda.pcb_PrimitiveComponent.get(ids.slice(i, i + 40));
    for (const component of batch || []) {
      const designator = typeof component.getState_Designator === 'function' ? component.getState_Designator() : component.designator;
      if (designator) byDesignator.set(designator, component);
    }
  }
  for (const item of snapshot) {
    const component = byDesignator.get(item.designator);
    if (!component) continue;
    try {
      const asyncComponent = component.toAsync();
      if (typeof asyncComponent.setState_X === 'function' && Number.isFinite(item.x)) asyncComponent.setState_X(item.x);
      if (typeof asyncComponent.setState_Y === 'function' && Number.isFinite(item.y)) asyncComponent.setState_Y(item.y);
      if (typeof asyncComponent.setState_Rotation === 'function' && Number.isFinite(item.rotation)) asyncComponent.setState_Rotation(item.rotation);
      await asyncComponent.done();
      restored += 1;
    } catch (error) {
      restoreErrors.push({ designator: item.designator, error: String((error && error.message) || error) });
    }
  }
}
return {
  imported: settled && settled.value !== undefined ? settled.value : null,
  importError: settled && settled.error ? settled.error : null,
  preservePlacement,
  snapshotCount: snapshot.length,
  restored,
  restoreErrors,
  apply,
  dialogs: modalText(),
};
`.trim()

/** Open a document and confirm any “应用更改” dialog caused by the switch. */
export const OPEN_DOCUMENT_SNIPPET = `${APPLY_DIALOG_HELPER}
const uuid = __UUID__;
if (!uuid) return { opened: false, message: 'uuid is required' };
const pending = eda.dmt_EditorControl.openDocument(uuid)
  .then((value) => ({ value }))
  .catch((error) => ({ error: String((error && error.message) || error) }));
const watch = watchApplyDialog();
const first = await Promise.race([pending, watch.promise]);
watch.stop();
let settled = first;
let apply = null;
if (first && first.clicked !== undefined) {
  apply = first;
  settled = await pending;
}
return {
  opened: !settled.error,
  uuid,
  tabId: settled.value === undefined ? null : settled.value,
  openError: settled.error || null,
  apply,
  dialogs: modalText(),
};
`.trim()

/** Export the schematic netlist and reduce it to net → pad rows. */
export const NETLIST_CHECK_SNIPPET = `
if (!eda.sch_ManufactureData || typeof eda.sch_ManufactureData.getNetlistFile !== 'function') {
  return { ok: false, reason: 'unsupported', message: '当前嘉立创EDA版本没有 sch_ManufactureData.getNetlistFile' };
}
const file = await eda.sch_ManufactureData.getNetlistFile('dsh-eda-netlist', 'JLCEDA');
if (!file) return { ok: false, reason: 'no-file', message: '嘉立创EDA没有返回网表文件' };
const text = typeof file === 'string' ? file : await file.text();
if (!text) return { ok: false, reason: 'empty', message: '网表文件为空' };
let raw;
try { raw = JSON.parse(text); } catch (error) { return { ok: false, reason: 'parse-error', message: String((error && error.message) || error) }; }
const components = raw.components || {};
const nets = {};
const componentRows = [];
const missingDesignators = [];
const duplicateDesignators = [];
const seen = {};
let padCount = 0;
for (const [id, component] of Object.entries(components)) {
  const props = (component && component.props) || {};
  const designator = String(props.Designator || '').trim();
  const deviceName = props.DeviceName || props.Value || props['Manufacturer Part'] || '';
  const footprint = props.FootprintName || null;
  if (!designator || designator.indexOf('?') >= 0) {
    missingDesignators.push({ id, designator: designator || null, name: deviceName || null });
  } else if (seen[designator]) {
    duplicateDesignators.push({ designator, ids: [seen[designator], id] });
  } else {
    seen[designator] = id;
  }
  let pins = 0;
  const pinInfo = (component && component.pinInfoMap) || {};
  for (const [pinNo, pin] of Object.entries(pinInfo)) {
    pins += 1;
    padCount += 1;
    const net = String((pin && pin.net) || '').trim();
    if (!net) continue;
    if (!nets[net]) nets[net] = [];
    nets[net].push({ ref: designator || id, pin: String((pin && pin.number) || pinNo), name: (pin && pin.name) || null });
  }
  componentRows.push({ id, designator: designator || null, name: deviceName || null, footprint, pins });
}
const netRows = Object.keys(nets).sort().map((name) => ({ name, padCount: nets[name].length, pads: nets[name] }));
const singlePinNets = netRows.filter((net) => net.padCount === 1).map((net) => net.name);
return {
  ok: true,
  fileName: (file && file.name) || null,
  bytes: text.length,
  version: raw.version || null,
  componentCount: componentRows.length,
  netCount: netRows.length,
  padCount,
  missingDesignators,
  duplicateDesignators,
  singlePinNets,
  nets: netRows,
  components: componentRows,
};
`.trim()

/**
 * Readability audit for the active schematic. It uses the bulk attribute list
 * (never getAll(), which times out above 100 primitives), then reports
 * overlapping net labels/designators and bad wires. With `apply: true` it
 * separates overlapping net labels and rotates them upright. It deliberately
 * never calls createNetLabel: that API blocks on an interactive placement.
 */
export const SCH_CHECK_SNIPPET = `
const applyFix = __APPLY__;
const spacing = Math.max(4, Math.min(200, Number(__SPACING__) || 24));
const rotate = __ROTATE__;
const currentDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!currentDoc || currentDoc.documentType !== 1) {
  return { ok: false, reason: 'SCH_NOT_ACTIVE', message: '请先切到原理图页再运行原理图可读性检查', document: currentDoc };
}
const attrModule = eda.sch_PrimitiveAttribute;
const ids = await attrModule.getAllPrimitiveId();
const attrs = [];
for (let index = 0; index < ids.length; index += 400) {
  const chunk = await attrModule.get(ids.slice(index, index + 400));
  if (Array.isArray(chunk)) attrs.push(...chunk);
  else if (chunk) attrs.push(chunk);
}
const labels = [];
const designators = [];
for (const attr of attrs) {
  const key = String((attr && attr.key) || '');
  const value = String((attr && attr.value) || '');
  if (!value) continue;
  if (key === 'Designator') designators.push(attr);
  else if (/net/i.test(key)) labels.push(attr);
}
// "Global Net Name" attributes belong to power symbols; moving their text
// detaches it from the symbol, so only ordinary labels are movable.
const movableLabels = labels.filter((attr) => String((attr && attr.key) || '') !== 'Global Net Name');
const boxOf = (item) => {
  const fontSize = Number(item.fontSize) || 6;
  const rotation = Number(item.rotation) || 0;
  const text = String(item.value || '');
  let width = Math.max(10, text.length * fontSize * 0.62);
  let height = fontSize * 1.35;
  if (Math.abs(rotation) % 180 === 90) { const swap = width; width = height; height = swap; }
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  return { x: x - width / 2, y: y - height / 2, width, height };
};
const overlaps = (a, b) => a.x < b.x + b.width - 2 && a.x + a.width > b.x + 2 && a.y < b.y + b.height - 2 && a.y + a.height > b.y + 2;
const issueRows = [];
for (let i = 0; i < labels.length; i += 1) {
  const a = boxOf(labels[i]);
  for (let j = i + 1; j < labels.length; j += 1) {
    const b = boxOf(labels[j]);
    if (overlaps(a, b)) issueRows.push({ kind: 'label-overlap', a: String(labels[i].value || ''), b: String(labels[j].value || ''), ax: labels[i].x, ay: labels[i].y, bx: labels[j].x, by: labels[j].y });
  }
}
for (const designator of designators) {
  const a = boxOf(designator);
  for (const label of labels) {
    const b = boxOf(label);
    if (overlaps(a, b)) issueRows.push({ kind: 'designator-label-overlap', a: String(designator.value || ''), b: String(label.value || ''), ax: designator.x, ay: designator.y, bx: label.x, by: label.y });
  }
}
const wireIds = await eda.sch_PrimitiveWire.getAllPrimitiveId();
const wires = wireIds.length > 0 ? await eda.sch_PrimitiveWire.get(wireIds) : [];
const zeroLength = [];
const thinWires = [];
for (const wire of Array.isArray(wires) ? wires : [wires]) {
  if (!wire) continue;
  const points = Array.isArray(wire.line) ? wire.line : [];
  if (points.length >= 4 && points[0] === points[2] && points[1] === points[3]) zeroLength.push({ id: wire.primitiveId, net: wire.net || '', line: points.slice(0, 4) });
  const width = Number(wire.lineWidth);
  if (Number.isFinite(width) && width > 0 && width < 3) thinWires.push({ id: wire.primitiveId, net: wire.net || '', width });
}
// Net flags are schematic components with no designator. Their visible text is
// the child "Name" attribute. Power symbols also expose "Global Net Name";
// those are intentionally skipped so rotating text never detaches a power flag.
const nameByParent = new Map();
const powerParents = new Set();
for (const attr of attrs) {
  const parent = String((attr && attr.parentPrimitiveId) || '');
  if (!parent) continue;
  if (String(attr.key || '') === 'Name') nameByParent.set(parent, attr);
  if (String(attr.key || '') === 'Global Net Name') powerParents.add(parent);
}
const compIds = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < compIds.length; index += 40) {
  const chunk = await eda.sch_PrimitiveComponent.get(compIds.slice(index, index + 40));
  if (Array.isArray(chunk)) components.push(...chunk);
  else if (chunk) components.push(chunk);
}
const netLabels = [];
for (const comp of components) {
  if (!comp || String(comp.designator || '').trim()) continue;
  const name = String(comp.name || '').trim();
  if (!name) continue;
  netLabels.push({
    primitiveId: String(comp.primitiveId || ''),
    name,
    x: Number(comp.x) || 0,
    y: Number(comp.y) || 0,
    rotation: Number(comp.rotation) || 0,
    power: powerParents.has(String(comp.primitiveId || '')),
    attr: nameByParent.get(String(comp.primitiveId || '')) || null,
  });
}
const unnamedLabels = netLabels.filter((label) => !label.power && /^(net|n)\d*$|^netlabel\d*$|^unnamed$/i.test(label.name));
const endpoints = [];
for (const wire of Array.isArray(wires) ? wires : [wires]) {
  const points = Array.isArray(wire && wire.line) ? wire.line : [];
  if (points.length >= 4) {
    // Keep the other endpoint so a horizontal wire tells us which way the label
    // should face: label at the left end -> text extends left (180°).
    endpoints.push({ x: Number(points[0]) || 0, y: Number(points[1]) || 0, otherX: Number(points[2]) || 0 });
    endpoints.push({ x: Number(points[2]) || 0, y: Number(points[3]) || 0, otherX: Number(points[0]) || 0 });
  }
}
const componentPlaces = components.filter((comp) => comp && String(comp.designator || '').trim() && Number.isFinite(Number(comp.x)) && Number.isFinite(Number(comp.y)));
const labelDirections = [];
let reoriented = 0;
for (const label of netLabels) {
  if (label.power || !label.attr) continue;
  let best = null;
  let bestDistance = 120 * 120;
  for (const point of endpoints) {
    const dx = point.x - label.x;
    const dy = point.y - label.y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) { bestDistance = distance; best = point; }
  }
  // The nearest wire endpoint is often a zero-length/vertical stub at the
  // label itself. Prefer the nearest real component to learn which side of the
  // label the schematic body is on; text rotation 0 extends right.
  let nearestPlace = null;
  let nearestPlaceDistance = Infinity;
  for (const place of componentPlaces) {
    const dx = Number(place.x) - label.x;
    const dy = Number(place.y) - label.y;
    const distance = dx * dx + dy * dy;
    if (distance < nearestPlaceDistance) { nearestPlaceDistance = distance; nearestPlace = place; }
  }
  const tolerance = 0.5;
  let desired = 0;
  if (nearestPlace && Number(nearestPlace.x) > label.x + 20) desired = 180;
  else if (best && Math.abs(Number(best.otherX) - label.x) > tolerance) {
    desired = Number(best.otherX) > label.x ? 180 : 0;
  }
  const current = Number(label.attr.rotation) || 0;
  const changed = current !== desired;
  labelDirections.push({ value: label.name, x: label.x, y: label.y, wireX: best.x, otherX: best.otherX, current, desired, changed });
  if (applyFix && rotate && changed) {
    try {
      const async = label.attr.toAsync();
      async.setState_Rotation(desired);
      await async.done();
      reoriented += 1;
    } catch (error) { /* report only; do not fail the audit */ }
  }
}
const netLabelBoxes = netLabels.map((label) => ({
  label,
  box: boxOf({ value: label.name, x: label.x, y: label.y, rotation: label.rotation, fontSize: label.attr && label.attr.fontSize ? label.attr.fontSize : 6 }),
}));
for (let i = 0; i < netLabelBoxes.length; i += 1) {
  for (const designator of designators) {
    if (overlaps(netLabelBoxes[i].box, boxOf(designator))) {
      issueRows.push({ kind: 'netlabel-designator-overlap', a: netLabelBoxes[i].label.name, b: String(designator.value || ''), ax: netLabelBoxes[i].label.x, ay: netLabelBoxes[i].label.y, bx: designator.x, by: designator.y });
    }
  }
  for (let j = i + 1; j < netLabelBoxes.length; j += 1) {
    if (overlaps(netLabelBoxes[i].box, netLabelBoxes[j].box)) {
      issueRows.push({ kind: 'netlabel-overlap', a: netLabelBoxes[i].label.name, b: netLabelBoxes[j].label.name, ax: netLabelBoxes[i].label.x, ay: netLabelBoxes[i].label.y, bx: netLabelBoxes[j].label.x, by: netLabelBoxes[j].label.y });
    }
  }
}
const rectIds = eda.sch_PrimitiveRectangle && eda.sch_PrimitiveRectangle.getAllPrimitiveId
  ? await eda.sch_PrimitiveRectangle.getAllPrimitiveId()
  : [];
const textIds = eda.sch_PrimitiveText && eda.sch_PrimitiveText.getAllPrimitiveId
  ? await eda.sch_PrimitiveText.getAllPrimitiveId()
  : [];
const groupFrames = (Array.isArray(rectIds) ? rectIds.length : 0) + (Array.isArray(textIds) ? textIds.length : 0);
const layoutWarnings = [];
if (netLabels.length > 0 && nameByParent.size === 0) layoutWarnings.push({ code: 'NET_LABEL_TEXT_MISSING', severity: 'warning' });
if (unnamedLabels.length > 0) layoutWarnings.push({ code: 'UNNAMED_NET_LABELS', severity: 'warning', count: unnamedLabels.length });
if (labelDirections.some((item) => item.changed)) layoutWarnings.push({ code: 'NET_LABEL_DIRECTION', severity: 'warning', count: labelDirections.filter((item) => item.changed).length });
if (components.filter((comp) => comp && String(comp.designator || '').trim()).length > 10 && groupFrames === 0) layoutWarnings.push({ code: 'GROUP_FRAMES_MISSING', severity: 'warning' });
let moved = 0;
let rotated = 0;
if (applyFix) {
  const placed = [];
  const ordered = movableLabels.slice().sort((a, b) => (Number(a.y) - Number(b.y)) || (Number(a.x) - Number(b.x)));
  for (const label of ordered) {
    let box = boxOf(label);
    let dx = 0;
    let dy = 0;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!placed.some((other) => overlaps(box, other))) break;
      dy += box.height + 4;
      box = { ...box, y: box.y + box.height + 4 };
    }
    if (placed.some((other) => overlaps(box, other))) {
      dx = box.width + spacing;
      box = { ...box, x: box.x + dx };
    }
    if (dx !== 0 || dy !== 0 || (rotate && Number(label.rotation) !== 0)) {
      try {
        const async = label.toAsync();
        if (dx !== 0) async.setState_X(Number(label.x) + dx);
        if (dy !== 0) async.setState_Y(Number(label.y) + dy);
        if (rotate && Number(label.rotation) !== 0) { async.setState_Rotation(0); rotated += 1; }
        await async.done();
        moved += dx !== 0 || dy !== 0 ? 1 : 0;
        placed.push(box);
      } catch (error) {
        placed.push(boxOf(label));
      }
    } else {
      placed.push(box);
    }
  }
}
return {
  ok: true,
  apply: Boolean(applyFix),
  labels: labels.length,
  movableLabels: movableLabels.length,
  skippedLabels: labels.length - movableLabels.length,
  designators: designators.length,
  wires: { count: Array.isArray(wires) ? wires.length : 0, zeroLength: zeroLength.slice(0, 20), thin: thinWires.slice(0, 20) },
  overlaps: issueRows.slice(0, 40),
  moved,
  rotated,
  spacing,
  netLabels: netLabels.length,
  customNetLabels: netLabels.filter((label) => !label.power).length,
  powerLabels: netLabels.filter((label) => label.power).length,
  orientation: { directions: labelDirections.slice(0, 60), changed: labelDirections.filter((item) => item.changed).length, reoriented },
  unnamedLabels: unnamedLabels.slice(0, 40),
  groupFrames,
  warnings: layoutWarnings,
  note: movableLabels.length === 0
    ? '当前页没有可移动的本地网络标签（Global Net Name 属于电源符号，已跳过）；未执行属性标签移动。网络标签方向/未命名检查仍会执行。'
    : null,
};
`.trim()

/** Fill the sch-check placeholders: apply, spacing, rotate. */

/**
 * Dedicated current-PCB component proximity audit.
 *
 * Returns every overlapping or near-by component pair with the exact overlap
 * rectangle, gap, bounding boxes and a concrete suggested move for one of the
 * two parts. Bounding boxes are axis-aligned; rotated parts are approximate.
 */
export function componentOverlapCode(options = {}) {
  const configuredClearanceMm = Number.isFinite(Number(options.clearanceMm))
    ? Math.max(0, Number(options.clearanceMm))
    : null
  const includeNear = options.includeNear !== false
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 100))
  return `${APPLY_DIALOG_HELPER}\n${PCB_ACTIVE_HELPER}
if (!pcbActive) return {
  ok: false,
  reason: 'PCB_NOT_ACTIVE',
  switchedToPcb,
  switchError,
  pcbUuid,
};
const MM = 39.37007874015748;
const configuredClearanceMm = ${configuredClearanceMm === null ? 'null' : configuredClearanceMm};
${DRC_CLEARANCE_HELPER}
const drcProfile = await loadDrcClearanceProfile();
const drcClearanceMm = drcProfile.maxMm;
const componentPairMm = drcPairClearanceMm(drcProfile, 'component', 'component');
const defaultClearanceMm = componentPairMm !== null ? componentPairMm : 0.1524;
const clearanceMm = configuredClearanceMm !== null ? configuredClearanceMm : defaultClearanceMm;
const clearanceMil = clearanceMm * MM;
const clearanceSource = configuredClearanceMm !== null ? 'option' : (componentPairMm !== null ? 'drc-pair' : 'default-6mil');
const includeNear = ${includeNear ? 'true' : 'false'};
const pairLimit = ${limit};
const round = (value) => Math.round(Number(value) * 1000) / 1000;
const toMm = (value) => round(Number(value) / MM);
const pick = (obj, key) => {
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  const fn = obj['getState_' + key];
  return typeof fn === 'function' ? fn.call(obj) : undefined;
};
const bboxOf = async (id) => {
  try {
    const bbox = await eda.pcb_Primitive.getPrimitivesBBox([id]);
    if (!bbox) return null;
    const minX = Number(bbox.minX), maxX = Number(bbox.maxX);
    const minY = Number(bbox.minY), maxY = Number(bbox.maxY);
    if (![minX, maxX, minY, maxY].every(Number.isFinite)) return null;
    if (maxX <= minX || maxY <= minY) return null;
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  } catch (error) {
    return null;
  }
};
const bboxMm = (bbox) => ({
  minX: toMm(bbox.minX), minY: toMm(bbox.minY),
  maxX: toMm(bbox.maxX), maxY: toMm(bbox.maxY),
  width: toMm(bbox.width), height: toMm(bbox.height),
});
const componentIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < componentIds.length; index += 40) {
  const chunk = await eda.pcb_PrimitiveComponent.get(componentIds.slice(index, index + 40));
  if (Array.isArray(chunk)) components.push(...chunk);
}
const boxes = [];
for (const component of components) {
  const id = pick(component, 'PrimitiveId');
  if (!id) continue;
  const bbox = await bboxOf(id);
  if (!bbox) continue;
  boxes.push({
    id,
    designator: String(pick(component, 'Designator') || '') || null,
    x: Number(pick(component, 'X')) || 0,
    y: Number(pick(component, 'Y')) || 0,
    rotation: Number(pick(component, 'Rotation')) || 0,
    layer: Number(pick(component, 'LayerId') || component.layer) || null,
    bbox,
    area: bbox.width * bbox.height,
  });
}
const overlaps = [];
const near = [];
const pairs = [];
const centerOf = (box) => ({
  x: (box.bbox.minX + box.bbox.maxX) / 2,
  y: (box.bbox.minY + box.bbox.maxY) / 2,
});
for (let i = 0; i < boxes.length; i += 1) {
  const a = boxes[i];
  for (let j = i + 1; j < boxes.length; j += 1) {
    if (pairs.length >= pairLimit) break;
    const b = boxes[j];
    const overlapX = Math.min(a.bbox.maxX, b.bbox.maxX) - Math.max(a.bbox.minX, b.bbox.minX);
    const overlapY = Math.min(a.bbox.maxY, b.bbox.maxY) - Math.max(a.bbox.minY, b.bbox.minY);
    const gapX = Math.max(a.bbox.minX - b.bbox.maxX, b.bbox.minX - a.bbox.maxX, 0);
    const gapY = Math.max(a.bbox.minY - b.bbox.maxY, b.bbox.minY - a.bbox.maxY, 0);
    const gapMil = Math.hypot(gapX, gapY);
    const ca = centerOf(a), cb = centerOf(b);
    const target = a.area <= b.area ? a : b;
    const other = target === a ? b : a;
    const tc = centerOf(target), oc = centerOf(other);
    if (overlapX > 0 && overlapY > 0) {
      const axis = overlapX <= overlapY ? 'x' : 'y';
      const sign = axis === 'x'
        ? (tc.x >= oc.x ? 1 : -1)
        : (tc.y >= oc.y ? 1 : -1);
      const amount = (axis === 'x' ? overlapX : overlapY) + clearanceMil + 1;
      const move = {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        reason: 'separate overlapping bounding boxes',
      };
      move.dxMm = toMm(move.dxMil);
      move.dyMm = toMm(move.dyMil);
      const row = {
        type: 'OVERLAP',
        severity: 'error',
        action: 'MOVE_AWAY',
        message: '元件重叠，需要移开',
        a: { designator: a.designator, primitiveId: a.id, x: a.x, y: a.y, rotation: a.rotation, layer: a.layer, bboxMm: bboxMm(a.bbox) },
        b: { designator: b.designator, primitiveId: b.id, x: b.x, y: b.y, rotation: b.rotation, layer: b.layer, bboxMm: bboxMm(b.bbox) },
        overlapMm: {
          minX: toMm(Math.max(a.bbox.minX, b.bbox.minX)),
          minY: toMm(Math.max(a.bbox.minY, b.bbox.minY)),
          maxX: toMm(Math.min(a.bbox.maxX, b.bbox.maxX)),
          maxY: toMm(Math.min(a.bbox.maxY, b.bbox.maxY)),
          width: toMm(overlapX),
          height: toMm(overlapY),
          area: toMm(overlapX) * toMm(overlapY),
        },
        overlapMil: { width: round(overlapX), height: round(overlapY), area: round(overlapX * overlapY) },
        overlapCenterMm: { x: toMm((Math.max(a.bbox.minX, b.bbox.minX) + Math.min(a.bbox.maxX, b.bbox.maxX)) / 2), y: toMm((Math.max(a.bbox.minY, b.bbox.minY) + Math.min(a.bbox.maxY, b.bbox.maxY)) / 2) },
        overlapPercentOfTarget: target.area > 0 ? round(((axis === 'x' ? overlapX : overlapY) * (axis === 'x' ? overlapY : overlapX) / target.area) * 100) : 0,
        suggestedMove: move,
        summary: (a.designator || a.id) + ' overlaps ' + (b.designator || b.id) + ' by ' + toMm(overlapX) + ' x ' + toMm(overlapY) + ' mm; move ' + (target.designator || target.id) + ' ' + (axis === 'x' ? 'X' : 'Y') + ' ' + toMm(amount) + ' mm.',
      };
      overlaps.push(row);
      pairs.push(row);
    } else if (includeNear && gapMil <= clearanceMil) {
      const axis = gapX >= gapY ? 'x' : 'y';
      const sign = axis === 'x'
        ? (tc.x >= oc.x ? 1 : -1)
        : (tc.y >= oc.y ? 1 : -1);
      const amount = Math.max(1, clearanceMil - gapMil + 1);
      const move = {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        reason: 'increase clearance to threshold',
      };
      move.dxMm = toMm(move.dxMil);
      move.dyMm = toMm(move.dyMil);
      const measuredGapMil = gapMil > 0 ? gapMil : null;
      const row = {
        type: 'NEAR',
        severity: 'error',
        action: 'ADJUST_CLEARANCE',
        message: '距离过近，需要调整（小于当前 DRC 间距）',
        a: { designator: a.designator, primitiveId: a.id, x: a.x, y: a.y, rotation: a.rotation, layer: a.layer, bboxMm: bboxMm(a.bbox) },
        b: { designator: b.designator, primitiveId: b.id, x: b.x, y: b.y, rotation: b.rotation, layer: b.layer, bboxMm: bboxMm(b.bbox) },
        gapMil: measuredGapMil === null ? null : round(measuredGapMil),
        gapMm: measuredGapMil === null ? null : toMm(measuredGapMil),
        clearanceMm: toMm(clearanceMil),
        clearanceSource,
        suggestedMove: move,
        summary: (a.designator || a.id) + ' is ' + (measuredGapMil === null ? 'touching or below 0.001 mm from ' : toMm(measuredGapMil) + ' mm from ') + (b.designator || b.id) + ' (< ' + toMm(clearanceMil) + ' mm DRC clearance); move ' + (target.designator || target.id) + ' ' + (axis === 'x' ? 'X' : 'Y') + ' ' + toMm(amount) + ' mm.',
      };
      near.push(row);
      pairs.push(row);
    }
  }
  if (pairs.length >= pairLimit) break;
}
pairs.sort((left, right) => {
  const rank = { OVERLAP: 0, NEAR: 1 };
  return (rank[left.type] - rank[right.type]) || ((right.overlapMil && right.overlapMil.area) || 0) - ((left.overlapMil && left.overlapMil.area) || 0);
});
return {
  ok: true,
  switchedToPcb,
  pcbUuid,
  document: { uuid: pcbDoc.uuid, documentType: pcbDoc.documentType },
  clearanceMm: toMm(clearanceMil),
  clearanceMil: round(clearanceMil),
  clearanceSource,
  clearanceByElement: { component: toMm(clearanceMil) },
  drcClearanceMm: drcClearanceMm === null ? null : Math.round(drcClearanceMm * 1000) / 1000,
  includeNear,
  counts: { components: boxes.length, overlaps: overlaps.length, near: near.length, pairs: pairs.length },
  components: boxes.map((box) => ({
    designator: box.designator, primitiveId: box.id, x: box.x, y: box.y,
    rotation: box.rotation, layer: box.layer, bboxMm: bboxMm(box.bbox),
  })),
  overlaps,
  near,
  pairs,
  note: 'Axis-aligned component bounding boxes; rotated parts are approximate. Suggested moves are advisory; verify with eda_view and re-run this check after eda_move.',
};
`.trim()
}

/**
 * Dedicated current-PCB pad proximity audit.
 *
 * Pads are matched to their parent component through componentId + the pad
 * suffix; the returned bbox is the real primitive bbox (mil), not the pad
 * declaration rectangle. Opposite-side SMD pads are skipped; multi-layer /
 * through-hole pads are compared against both sides.
 */
/**
 * PCB routing audit: traces outside the board outline, traces crossing pads
 * of another net, and trace ends that connect to nothing / only one thing.
 *
 * Connectivity is decided geometrically because the public EasyEDA API does
 * not expose a reliable net graph: a trace end counts as connected when it
 * lands on a same-net pad/via or another same-net segment on the same layer.
 * All reads are batched; dense `getAll()` is never used.
 */
export function pcbRouteCheckCode(options = {}) {
  const configuredClearanceMm = Number.isFinite(Number(options.clearanceMm))
    ? Math.max(0, Number(options.clearanceMm))
    : null
  const minStubMm = Number.isFinite(Number(options.minStubMm))
    ? Math.max(0, Number(options.minStubMm))
    : 0.2
  const limit = Math.max(1, Math.min(1000, Number(options.limit) || 200))
  return `${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
if (!pcbActive) return {
  ok: false,
  reason: 'PCB_NOT_ACTIVE',
  switchedToPcb,
  switchError,
  pcbUuid,
};
const MM = 39.37007874015748;
const configuredClearanceMil = ${configuredClearanceMm === null ? 'null' : configuredClearanceMm} === null ? null : ${configuredClearanceMm === null ? '0' : configuredClearanceMm} * MM;
${DRC_CLEARANCE_HELPER}
const drcProfile = await loadDrcClearanceProfile();
const pairClearanceMil = (first, second, fallbackMm) => {
  if (configuredClearanceMil !== null) return configuredClearanceMil;
  const value = drcPairClearanceMm(drcProfile, first, second);
  return (value === null ? fallbackMm : value) * MM;
};
const padClearanceMil = pairClearanceMil('track', 'pad', 0.1524);
const traceClearanceMil = pairClearanceMil('track', 'track', 0.1524);
const viaClearanceMil = pairClearanceMil('track', 'via', 0.1524);
const minStubMil = ${minStubMm} * MM;
const violationLimit = ${limit};
const pick = (obj, key) => {
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  const lower = key.charAt(0).toLowerCase() + key.slice(1);
  if (obj[lower] !== undefined) return obj[lower];
  const fn = obj['getState_' + key];
  return typeof fn === 'function' ? fn.call(obj) : undefined;
};
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const round = (value) => Math.round(Number(value) * 1000) / 1000;
const toMm = (value) => round(Number(value) / MM);
${BOARD_EDGE_HELPER}
const frame = await loadBoardFrame();
const pointInside = (x, y) => (frame ? pointInPolygon(x, y, frame.points) : true);
const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const onSegment = (ax, ay, bx, by, cx, cy) => Math.min(ax, bx) <= cx && cx <= Math.max(ax, bx) && Math.min(ay, by) <= cy && cy <= Math.max(ay, by);
const segmentsCross = (ax, ay, bx, by, cx, cy, dx, dy) => {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
};
const segmentOutsideBoard = (x1, y1, x2, y2) => {
  if (!frame) return false;
  if (!pointInside(x1, y1) || !pointInside(x2, y2)) return true;
  const points = frame.points;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    if (segmentsCross(x1, y1, x2, y2, p[0], p[1], q[0], q[1])) return true;
  }
  return false;
};
const segmentIntersectsRect = (x1, y1, x2, y2, r) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, x1 - r.minX) && clip(dx, r.maxX - x1) && clip(-dy, y1 - r.minY) && clip(dy, r.maxY - y1);
};
const pointToSegment = (px, py, x1, y1, x2, y2) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

const compIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const owners = {};
for (let index = 0; index < compIds.length; index += 40) {
  const batch = await eda.pcb_PrimitiveComponent.get(compIds.slice(index, index + 40));
  for (const comp of batch || []) {
    const cid = String(pick(comp, 'PrimitiveId') || '');
    const designator = String(pick(comp, 'Designator') || '');
    const componentPads = pick(comp, 'Pads');
    if (!cid || !Array.isArray(componentPads)) continue;
    for (const pad of componentPads) {
      if (pad && pad.primitiveId) owners[cid + String(pad.primitiveId)] = designator || null;
    }
  }
}

const padIds = await eda.pcb_PrimitivePad.getAllPrimitiveId();
const pads = [];
for (let index = 0; index < padIds.length; index += 60) {
  const batch = await eda.pcb_PrimitivePad.get(padIds.slice(index, index + 60));
  for (const pad of batch || []) {
    const id = String(pick(pad, 'PrimitiveId') || '');
    if (!id) continue;
    const x = num(pick(pad, 'X'), 0);
    const y = num(pick(pad, 'Y'), 0);
    const net = String(pick(pad, 'Net') || '');
    const layer = num(pick(pad, 'Layer'), 0);
    const padArray = pick(pad, 'Pad');
    let width = 0;
    let height = 0;
    if (Array.isArray(padArray)) {
      const shape = String(padArray[0] || '').toUpperCase();
      if (shape === 'CIRCLE') {
        width = num(padArray[1], 0);
        height = width;
      } else {
        width = num(padArray[1], 0);
        height = num(padArray[2], 0);
      }
    }
    if (width <= 0 || height <= 0) {
      width = Math.max(width, 8);
      height = Math.max(height, 8);
    }
    const rotation = (num(pick(pad, 'Rotation'), 0) * Math.PI) / 180;
    const halfW = Math.abs((width / 2) * Math.cos(rotation)) + Math.abs((height / 2) * Math.sin(rotation));
    const halfH = Math.abs((width / 2) * Math.sin(rotation)) + Math.abs((height / 2) * Math.cos(rotation));
    pads.push({
      id,
      designator: owners[id] || null,
      pin: String(pick(pad, 'PadNumber') === undefined ? '' : pick(pad, 'PadNumber')),
      net,
      layer,
      x,
      y,
      width,
      height,
      bbox: { minX: x - halfW, maxX: x + halfW, minY: y - halfH, maxY: y + halfH },
    });
  }
}
const padsByNet = new Map();
for (const pad of pads) {
  if (!padsByNet.has(pad.net)) padsByNet.set(pad.net, []);
  padsByNet.get(pad.net).push(pad);
}

const viaIds = eda.pcb_PrimitiveVia && eda.pcb_PrimitiveVia.getAllPrimitiveId
  ? await eda.pcb_PrimitiveVia.getAllPrimitiveId()
  : [];
const vias = [];
for (let index = 0; index < viaIds.length; index += 60) {
  const batch = await eda.pcb_PrimitiveVia.get(viaIds.slice(index, index + 60));
  for (const via of batch || []) {
    vias.push({
      id: String(pick(via, 'PrimitiveId') || ''),
      net: String(pick(via, 'Net') || ''),
      x: num(pick(via, 'X'), 0),
      y: num(pick(via, 'Y'), 0),
      diameter: num(pick(via, 'Diameter'), 0),
    });
  }
}

const lineResult = await loadPcbLines();
const traces = [];
for (const line of lineResult.lines) {
  const layer = num(pick(line, 'Layer'), 0);
  if (layer === 11) continue;
  const net = String(pick(line, 'Net') || '');
  const width = num(pick(line, 'LineWidth'), num(pick(line, 'Width'), 0));
  const id = linePrimitiveId(line);
  const segments = [];
  const sx = num(pick(line, 'StartX'), NaN);
  const sy = num(pick(line, 'StartY'), NaN);
  const ex = num(pick(line, 'EndX'), NaN);
  const ey = num(pick(line, 'EndY'), NaN);
  if ([sx, sy, ex, ey].every(Number.isFinite)) {
    segments.push([sx, sy, ex, ey]);
  } else {
    let points = pick(line, 'Line');
    if (Array.isArray(points) && points.length >= 4) {
      if (Array.isArray(points[0])) points = points.flat();
      for (let i = 0; i + 3 < points.length; i += 2) {
        segments.push([points[i], points[i + 1], points[i + 2], points[i + 3]]);
      }
    }
  }
  for (const segment of segments) {
    const x1 = num(segment[0], 0);
    const y1 = num(segment[1], 0);
    const x2 = num(segment[2], 0);
    const y2 = num(segment[3], 0);
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length <= 0) continue;
    traces.push({ id, net, layer, width, x1, y1, x2, y2, length });
  }
}
const tracesByNetLayer = new Map();
for (const trace of traces) {
  const key = trace.net + '|' + trace.layer;
  if (!tracesByNetLayer.has(key)) tracesByNetLayer.set(key, []);
  tracesByNetLayer.get(key).push(trace);
}

const violations = [];
const addViolation = (violation) => {
  if (violations.length < violationLimit * 4) violations.push(violation);
};
const hasPadAt = (x, y, net, layer, width) => {
  const candidates = padsByNet.get(net) || [];
  for (const pad of candidates) {
    if (pad.layer !== 12 && pad.layer !== layer) continue;
    const extend = width / 2 + 2;
    if (x >= pad.bbox.minX - extend && x <= pad.bbox.maxX + extend && y >= pad.bbox.minY - extend && y <= pad.bbox.maxY + extend) return true;
  }
  return false;
};
const hasViaAt = (x, y, net, width) => {
  for (const via of vias) {
    if (via.net !== net) continue;
    if (Math.hypot(x - via.x, y - via.y) <= via.diameter / 2 + width / 2 + 2) return true;
  }
  return false;
};
const hasTraceAt = (trace, x, y) => {
  const candidates = tracesByNetLayer.get(trace.net + '|' + trace.layer) || [];
  for (const other of candidates) {
    if (other === trace) continue;
    if (pointToSegment(x, y, other.x1, other.y1, other.x2, other.y2) <= Math.max(2, other.width / 2 + 2)) return true;
  }
  return false;
};

const foreignKeys = new Set();
for (const trace of traces) {
  if (!trace.net) {
    addViolation({
      code: 'TRACE_WITHOUT_NET', severity: 'error', traceId: trace.id, net: null,
      layer: trace.layer, segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'trace has no net',
    });
  }
  if (segmentOutsideBoard(trace.x1, trace.y1, trace.x2, trace.y2)) {
    addViolation({
      code: 'TRACE_OUTSIDE_BOARD', severity: 'error', traceId: trace.id, net: trace.net, layer: trace.layer,
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'trace extends outside the board outline',
    });
  }
  for (const pad of pads) {
    if (pad.net === trace.net) continue;
    if (pad.layer !== 12 && pad.layer !== trace.layer) continue;
    const extend = padClearanceMil + trace.width / 2;
    const box = { minX: pad.bbox.minX - extend, maxX: pad.bbox.maxX + extend, minY: pad.bbox.minY - extend, maxY: pad.bbox.maxY + extend };
    if (Math.max(trace.x1, trace.x2) < box.minX || Math.min(trace.x1, trace.x2) > box.maxX) continue;
    if (Math.max(trace.y1, trace.y2) < box.minY || Math.min(trace.y1, trace.y2) > box.maxY) continue;
    if (!segmentIntersectsRect(trace.x1, trace.y1, trace.x2, trace.y2, box)) continue;
    const key = trace.id + '|' + pad.id;
    if (foreignKeys.has(key)) continue;
    foreignKeys.add(key);
    addViolation({
      code: 'TRACE_OVERLAPS_FOREIGN_PAD', severity: 'error', traceId: trace.id, net: trace.net, layer: trace.layer,
      pad: { designator: pad.designator, pin: pad.pin, net: pad.net, layer: pad.layer, x: toMm(pad.x), y: toMm(pad.y) },
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'trace intersects a pad on a different net',
    });
  }
}

const foreignTraceKeys = new Set();
const traceDistance = (a, b) => {
  if (segmentsCross(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)) return 0;
  return Math.min(
    pointToSegment(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2),
    pointToSegment(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2),
    pointToSegment(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2),
    pointToSegment(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2)
  );
};
for (let i = 0; i < traces.length; i += 1) {
  for (let j = i + 1; j < traces.length; j += 1) {
    const a = traces[i];
    const b = traces[j];
    if (a.layer !== b.layer || a.net === b.net) continue;
    if (!a.net || !b.net) continue;
    const extend = traceClearanceMil + (a.width + b.width) / 2;
    if (traceDistance(a, b) > extend) continue;
    const key = a.id + '|' + b.id;
    if (foreignTraceKeys.has(key)) continue;
    foreignTraceKeys.add(key);
    addViolation({
      code: 'TRACE_OVERLAPS_FOREIGN_TRACE', severity: 'error',
      traceId: a.id, otherTraceId: b.id, net: a.net, otherNet: b.net, layer: a.layer,
      segment: { x1: toMm(a.x1), y1: toMm(a.y1), x2: toMm(a.x2), y2: toMm(a.y2) },
      otherSegment: { x1: toMm(b.x1), y1: toMm(b.y1), x2: toMm(b.x2), y2: toMm(b.y2) },
      message: 'traces on the same layer are too close or connected across different nets',
    });
  }
}

let badAngles = 0;
let badWidths = 0;
let rightAngles = 0;
const powerWidthNets = new Set(['GND','AGND','PGND','DGND','VCC','VDD','VBUS','VIN','VBAT','3V3','5V','12V','+3V3','+5V','+12V','VCC_3V3','VDD_3V3']);
const diffWidthNets = new Set(['USBDP','USBDN','USB_DP','USB_DN','D+','D-','DP','DN','CANH','CANL','CAN_H','CAN_L','OUTP','OUTN','OUT_P','OUT_N']);
const allowedWidths = (net) => {
  const name = String(net || '').trim().toUpperCase();
  if (!name) return [6, 10];
  if (powerWidthNets.has(name) || /^\\+?\\d+(?:\\.\\d+)?V\\d*$/i.test(name) || /^(?:GND|AGND|PGND|DGND|VCC|VDD|VBUS|VIN|VBAT)(?:[_-].*)?$/i.test(name)) return [20];
  if (diffWidthNets.has(name) || /(?:^|[_-])(?:P|N|DP|DN)$/i.test(name)) return [8];
  return [6, 10];
};
for (const trace of traces) {
  if (!trace.net) continue;
  const dx = trace.x2 - trace.x1;
  const dy = trace.y2 - trace.y1;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const rem = Math.abs(((angle % 45) + 45) % 45);
  if (rem > 0.5 && rem < 44.5) {
    badAngles += 1;
    addViolation({
      code: 'TRACE_BAD_ANGLE', severity: 'warning', traceId: trace.id, net: trace.net, layer: trace.layer,
      angleDeg: round(angle),
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'trace angle is not 0/45/90 degrees; reroute with orthogonal or 45-degree segments',
    });
  }
  const allowed = allowedWidths(trace.net);
  if (!allowed.some((w) => Math.abs(Number(trace.width) - w) <= 0.5)) {
    badWidths += 1;
    addViolation({
      code: 'TRACE_WIDTH_RULE', severity: 'warning', traceId: trace.id, net: trace.net, layer: trace.layer,
      widthMil: round(trace.width), expectedWidthMil: allowed[0], allowedWidthsMil: allowed,
      message: 'trace width does not match the net rule (signal 6 or 10, power 20, differential 8 mil)',
    });
  }
}

const endpoints = new Map();
const endpointKey = (x, y) => Math.round(x * 1000) + '|' + Math.round(y * 1000);
for (const trace of traces) {
  if (!trace.net) continue;
  const ends = [[trace.x1, trace.y1, trace.x2, trace.y2], [trace.x2, trace.y2, trace.x1, trace.y1]];
  for (const [x, y, ox, oy] of ends) {
    const key = endpointKey(x, y);
    if (!endpoints.has(key)) endpoints.set(key, []);
    endpoints.get(key).push({ id: trace.id, net: trace.net, layer: trace.layer, x, y, dx: ox - x, dy: oy - y });
  }
}
const seenCorners = new Set();
for (const entries of endpoints.values()) {
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      if (a.net !== b.net || a.layer !== b.layer) continue;
      const lengthA = Math.hypot(a.dx, a.dy);
      const lengthB = Math.hypot(b.dx, b.dy);
      if (lengthA < 1 || lengthB < 1) continue;
      const cosine = Math.abs((a.dx * b.dx + a.dy * b.dy) / (lengthA * lengthB));
      if (cosine > 0.2) continue;
      const cornerKey = [a.id, b.id].sort().join('|') + '|' + endpointKey(a.x, a.y);
      if (seenCorners.has(cornerKey)) continue;
      seenCorners.add(cornerKey);
      rightAngles += 1;
      addViolation({
        code: 'TRACE_RIGHT_ANGLE', severity: 'error', traceId: a.id, otherTraceId: b.id, net: a.net, layer: a.layer,
        position: { x: toMm(a.x), y: toMm(a.y) },
        message: 'direct 90-degree corner is forbidden; replace it with two 45-degree segments (two 135-degree turns)',
      });
    }
  }
}

const foreignViaKeys = new Set();
for (const trace of traces) {
  for (const via of vias) {
    if (!via.net || via.net === trace.net) continue;
    const extend = viaClearanceMil + trace.width / 2 + (via.diameter || 0) / 2;
    if (pointToSegment(via.x, via.y, trace.x1, trace.y1, trace.x2, trace.y2) > extend) continue;
    const key = trace.id + '|' + via.id;
    if (foreignViaKeys.has(key)) continue;
    foreignViaKeys.add(key);
    addViolation({
      code: 'TRACE_OVERLAPS_FOREIGN_VIA', severity: 'error', traceId: trace.id, net: trace.net, layer: trace.layer,
      via: { net: via.net, x: toMm(via.x), y: toMm(via.y), diameterMm: toMm(via.diameter || 0) },
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'trace is too close to a via on a different net',
    });
  }
}

let dangling = 0;
let oneEndOpen = 0;
let shortStubs = 0;
for (const trace of traces) {
  const endA = hasPadAt(trace.x1, trace.y1, trace.net, trace.layer, trace.width) || hasViaAt(trace.x1, trace.y1, trace.net, trace.width) || hasTraceAt(trace, trace.x1, trace.y1);
  const endB = hasPadAt(trace.x2, trace.y2, trace.net, trace.layer, trace.width) || hasViaAt(trace.x2, trace.y2, trace.net, trace.width) || hasTraceAt(trace, trace.x2, trace.y2);
  const open = (endA ? 0 : 1) + (endB ? 0 : 1);
  if (open === 2) {
    dangling += 1;
    addViolation({
      code: 'TRACE_DANGLING', severity: 'error', traceId: trace.id, net: trace.net, layer: trace.layer,
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      message: 'both trace ends are unconnected',
    });
  } else if (open === 1) {
    oneEndOpen += 1;
    addViolation({
      code: 'TRACE_ONE_END_OPEN', severity: 'warning', traceId: trace.id, net: trace.net, layer: trace.layer,
      segment: { x1: toMm(trace.x1), y1: toMm(trace.y1), x2: toMm(trace.x2), y2: toMm(trace.y2) },
      openEnd: endA ? 'B' : 'A',
      message: 'one trace end is unconnected',
    });
  }
  if (trace.length < minStubMil && open > 0) {
    shortStubs += 1;
    addViolation({
      code: 'TRACE_SHORT_STUB', severity: 'warning', traceId: trace.id, net: trace.net, layer: trace.layer,
      lengthMm: toMm(trace.length),
      message: 'short trace stub with an unconnected end',
    });
  }
}

const errorCount = violations.filter((item) => item.severity === 'error').length;
const traceWarning = traces.length === 0 && pads.length > 0
  ? { code: 'TRACES_EMPTY', message: 'no traces were read while pads exist; verify the PCB has routed traces or inspect traceSource' }
  : null;
const warnings = traceWarning ? [traceWarning] : [];
const warningCount = violations.filter((item) => item.severity === 'warning').length + warnings.length;
return {
  ok: true,
  passed: errorCount === 0,
  errorCount,
  warningCount,
  counts: {
    traces: traces.length,
    pads: pads.length,
    vias: vias.length,
    lines: lineResult.lines.length,
    traceSource: lineResult.source,
    dangling,
    oneEndOpen,
    shortStubs,
    outsideBoard: violations.filter((item) => item.code === 'TRACE_OUTSIDE_BOARD').length,
    foreignPadOverlaps: violations.filter((item) => item.code === 'TRACE_OVERLAPS_FOREIGN_PAD').length,
    foreignViaOverlaps: violations.filter((item) => item.code === 'TRACE_OVERLAPS_FOREIGN_VIA').length,
    foreignTraceOverlaps: violations.filter((item) => item.code === 'TRACE_OVERLAPS_FOREIGN_TRACE').length,
    badAngles,
    badWidths,
    rightAngles,
  },
  board: frame ? {
    bbox: { minX: toMm(frame.bbox.minX), minY: toMm(frame.bbox.minY), maxX: toMm(frame.bbox.maxX), maxY: toMm(frame.bbox.maxY) },
    approx: frame.approx,
  } : null,
  warnings,
  violations: violations.slice(0, violationLimit),
  truncated: violations.length > violationLimit,
};
`.trim()
}


/**
 * Snapshot the PCB geometry needed by the host-side A* route solver.
 * Keeping the solver in Node makes it testable and avoids a giant EDA snippet.
 */
export function routePathDataCode() {
  return `
${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
${BOARD_EDGE_HELPER}
const pick = (obj, key) => {
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  const lower = key.charAt(0).toLowerCase() + key.slice(1);
  if (obj[lower] !== undefined) return obj[lower];
  const fn = obj['getState_' + key];
  return typeof fn === 'function' ? fn.call(obj) : undefined;
};
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
if (!pcbActive || !pcbUuid) return { ok: false, reason: 'PCB_NOT_ACTIVE', pcbActive, switchError };
const frame = await loadBoardFrame();
if (!frame) return { ok: false, reason: 'BOARD_FRAME_UNAVAILABLE', pcbUuid };
const compResult = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let i = 0; i < compResult.length; i += 40) {
  const batch = await eda.pcb_PrimitiveComponent.get(compResult.slice(i, i + 40));
  if (Array.isArray(batch)) components.push(...batch);
}
const padInfo = new Map();
for (const component of components) {
  const designator = String(pick(component, 'Designator') || '').trim();
  for (const pad of component.pads || []) {
    const short = String(pad.primitiveId || '');
    const full = String(component.primitiveId || '') + short;
    const value = { designator, pin: String(pad.padNumber || '') };
    padInfo.set(full, value);
    if (short) padInfo.set(short, value);
  }
}
const padIds = await eda.pcb_PrimitivePad.getAllPrimitiveId();
const pads = [];
for (let i = 0; i < padIds.length; i += 60) {
  const batch = await eda.pcb_PrimitivePad.get(padIds.slice(i, i + 60));
  for (const pad of batch || []) {
    const id = String(pick(pad, 'PrimitiveId') || '');
    let info = padInfo.get(id);
    if (!info) {
      for (const [key, value] of padInfo) {
        if (key && id.endsWith(key)) { info = value; break; }
      }
    }
    let raw = pick(pad, 'Pad');
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (error) { raw = null; }
    }
    const shape = Array.isArray(raw) ? String(raw[0] || 'RECT') : 'RECT';
    let w = Array.isArray(raw) ? num(raw[1], 0) : 0;
    let h = Array.isArray(raw) ? num(raw[2], 0) : 0;
    if ((shape === 'CIRCLE' || shape === 'ELLIPSE') && h <= 0) h = w;
    pads.push({
      id,
      designator: info ? info.designator : '',
      pin: info ? info.pin : String(pick(pad, 'PadNumber') || ''),
      net: String(pick(pad, 'Net') || ''),
      layer: num(pick(pad, 'Layer'), 0),
      x: num(pick(pad, 'X'), 0),
      y: num(pick(pad, 'Y'), 0),
      rotation: num(pick(pad, 'Rotation'), 0),
      w, h, shape,
    });
  }
}
const lineResult = await loadPcbLines();
const traces = [];
for (const line of lineResult.lines) {
  const layer = num(pick(line, 'Layer'), 0);
  if (layer === 11) continue;
  const net = String(pick(line, 'Net') || '');
  const width = num(pick(line, 'LineWidth'), num(pick(line, 'Width'), 0));
  const id = linePrimitiveId(line);
  const sx = num(pick(line, 'StartX'), NaN);
  const sy = num(pick(line, 'StartY'), NaN);
  const ex = num(pick(line, 'EndX'), NaN);
  const ey = num(pick(line, 'EndY'), NaN);
  const segments = [];
  if ([sx, sy, ex, ey].every(Number.isFinite)) segments.push([sx, sy, ex, ey]);
  else {
    let points = pick(line, 'Line');
    if (Array.isArray(points) && points.length >= 4) {
      if (Array.isArray(points[0])) points = points.flat();
      for (let i = 0; i + 3 < points.length; i += 2) segments.push([points[i], points[i + 1], points[i + 2], points[i + 3]]);
    }
  }
  for (const segment of segments) {
    traces.push({ id, net, layer, width, x1: segment[0], y1: segment[1], x2: segment[2], y2: segment[3] });
  }
}
const viaIds = eda.pcb_PrimitiveVia && eda.pcb_PrimitiveVia.getAllPrimitiveId
  ? await eda.pcb_PrimitiveVia.getAllPrimitiveId()
  : [];
const vias = [];
for (let i = 0; i < viaIds.length; i += 60) {
  const batch = await eda.pcb_PrimitiveVia.get(viaIds.slice(i, i + 60));
  for (const via of batch || []) {
    vias.push({
      id: String(pick(via, 'PrimitiveId') || ''),
      net: String(pick(via, 'Net') || ''),
      x: num(pick(via, 'X'), 0),
      y: num(pick(via, 'Y'), 0),
      diameter: num(pick(via, 'Diameter'), 0),
    });
  }
}
return {
  ok: true,
  pcbUuid,
  switchedToPcb,
  document: { uuid: pcbUuid },
  frame: { bbox: frame.bbox, points: frame.points, approx: frame.approx },
  pads,
  traces,
  vias,
  counts: { components: components.length, pads: pads.length, traces: traces.length, vias: vias.length, traceSource: lineResult.source },
};
`.trim()
}

export function padOverlapCode(options = {}) {
  const configuredClearanceMm = Number.isFinite(Number(options.clearanceMm))
    ? Math.max(0, Number(options.clearanceMm))
    : null
  const includeNear = options.includeNear !== false
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 100))
  return `${APPLY_DIALOG_HELPER}\n${PCB_ACTIVE_HELPER}
if (!pcbActive) return {
  ok: false,
  reason: 'PCB_NOT_ACTIVE',
  switchedToPcb,
  switchError,
  pcbUuid,
};
const MM = 39.37007874015748;
const configuredClearanceMm = ${configuredClearanceMm === null ? 'null' : configuredClearanceMm};
${DRC_CLEARANCE_HELPER}
const drcProfile = await loadDrcClearanceProfile();
const drcClearanceMm = drcProfile.maxMm;
const padPairMm = drcPairClearanceMm(drcProfile, 'pad', 'pad');
const defaultClearanceMm = padPairMm !== null ? padPairMm : 0.1524;
const clearanceMm = configuredClearanceMm !== null ? configuredClearanceMm : defaultClearanceMm;
const clearanceMil = clearanceMm * MM;
const clearanceSource = configuredClearanceMm !== null ? 'option' : (padPairMm !== null ? 'drc-pair' : 'default-6mil');
const includeNear = ${includeNear ? 'true' : 'false'};
const pairLimit = ${limit};
const round = (value) => Math.round(Number(value) * 1000) / 1000;
const toMm = (value) => round(Number(value) / MM);
const pick = (obj, key) => {
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  const fn = obj['getState_' + key];
  return typeof fn === 'function' ? fn.call(obj) : undefined;
};
${BOARD_EDGE_HELPER}
const bboxOf = async (id) => {
  try {
    const bbox = await eda.pcb_Primitive.getPrimitivesBBox([id]);
    if (!bbox) return null;
    const minX = Number(bbox.minX), maxX = Number(bbox.maxX);
    const minY = Number(bbox.minY), maxY = Number(bbox.maxY);
    if (![minX, maxX, minY, maxY].every(Number.isFinite)) return null;
    if (maxX <= minX || maxY <= minY) return null;
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  } catch (error) {
    return null;
  }
};
const bboxMm = (bbox) => ({
  minX: toMm(bbox.minX), minY: toMm(bbox.minY),
  maxX: toMm(bbox.maxX), maxY: toMm(bbox.maxY),
  width: toMm(bbox.width), height: toMm(bbox.height),
});
const compIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const comps = [];
for (let index = 0; index < compIds.length; index += 40) {
  const chunk = await eda.pcb_PrimitiveComponent.get(compIds.slice(index, index + 40));
  if (Array.isArray(chunk)) comps.push(...chunk);
}
const owners = {};
for (const comp of comps) {
  const cid = String(pick(comp, 'PrimitiveId') || '');
  const designator = String(pick(comp, 'Designator') || '');
  const pads = pick(comp, 'Pads');
  if (!cid || !Array.isArray(pads)) continue;
  for (const pad of pads) {
    if (!pad || !pad.primitiveId) continue;
    owners[cid + String(pad.primitiveId)] = {
      designator: designator || null,
      pin: pad.padNumber === undefined ? null : String(pad.padNumber),
      net: pad.net === undefined ? null : String(pad.net),
    };
  }
}
const padIds = await eda.pcb_PrimitivePad.getAllPrimitiveId();
const pads = [];
for (let index = 0; index < padIds.length; index += 60) {
  const chunk = await eda.pcb_PrimitivePad.get(padIds.slice(index, index + 60));
  if (Array.isArray(chunk)) pads.push(...chunk);
}
const boxes = [];
for (const pad of pads) {
  const id = String(pick(pad, 'PrimitiveId') || '');
  if (!id) continue;
  const bbox = await bboxOf(id);
  if (!bbox) continue;
  const owner = owners[id] || {};
  boxes.push({
    id,
    kind: 'pad',
    designator: owner.designator || null,
    pin: String(pick(pad, 'PadNumber') === undefined ? (owner.pin || '') : pick(pad, 'PadNumber')),
    net: String(pick(pad, 'Net') === undefined ? (owner.net || '') : pick(pad, 'Net')),
    layer: Number(pick(pad, 'Layer')) || null,
    x: Number(pick(pad, 'X')) || 0,
    y: Number(pick(pad, 'Y')) || 0,
    rotation: Number(pick(pad, 'Rotation')) || 0,
    bbox,
    area: bbox.width * bbox.height,
  });
}
const boardFrame = await loadBoardFrame();
for (const box of boxes) {
  const edge = bboxOutsideFrame(box.bbox, boardFrame);
  box.outside = edge.outside;
  box.outsideCorners = edge.cornersOutside;
}
const overlaps = [];
const near = [];
const pairs = [];
const centerOf = (box) => ({ x: (box.bbox.minX + box.bbox.maxX) / 2, y: (box.bbox.minY + box.bbox.maxY) / 2 });
const layerCompatible = (a, b) => a.layer === b.layer || a.layer === 12 || b.layer === 12;
const describe = (box) => ({
  designator: box.designator,
  pin: box.pin,
  net: box.net,
  layer: box.layer,
  primitiveId: box.id,
  x: box.x,
  y: box.y,
  rotation: box.rotation,
  bboxMm: bboxMm(box.bbox),
  outside: box.outside,
  outsideCorners: box.outsideCorners,
});
const outsideBoard = boxes.filter((box) => box.outside === true).map(describe);
for (let i = 0; i < boxes.length; i += 1) {
  const a = boxes[i];
  for (let j = i + 1; j < boxes.length; j += 1) {
    if (pairs.length >= pairLimit) break;
    const b = boxes[j];
    if (!layerCompatible(a, b)) continue;
    const overlapX = Math.min(a.bbox.maxX, b.bbox.maxX) - Math.max(a.bbox.minX, b.bbox.minX);
    const overlapY = Math.min(a.bbox.maxY, b.bbox.maxY) - Math.max(a.bbox.minY, b.bbox.minY);
    const gapX = Math.max(a.bbox.minX - b.bbox.maxX, b.bbox.minX - a.bbox.maxX, 0);
    const gapY = Math.max(a.bbox.minY - b.bbox.maxY, b.bbox.minY - a.bbox.maxY, 0);
    const gapMil = Math.hypot(gapX, gapY);
    const sameComponent = !!(a.designator && a.designator === b.designator);
    const sameNet = !!(a.net && b.net && a.net === b.net);
    // Duplicate pads for the same pin (e.g. thermal pads) are not a defect.
    if (sameComponent && sameNet && a.pin && a.pin === b.pin) continue;
    const severity = sameNet ? 'warning' : 'error';
    const target = a.area <= b.area ? a : b;
    const other = target === a ? b : a;
    const tc = centerOf(target), oc = centerOf(other);
    if (overlapX > 0 && overlapY > 0) {
      const axis = overlapX <= overlapY ? 'x' : 'y';
      const sign = axis === 'x' ? (tc.x >= oc.x ? 1 : -1) : (tc.y >= oc.y ? 1 : -1);
      const amount = (axis === 'x' ? overlapX : overlapY) + clearanceMil + 1;
      const move = target.designator ? {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        note: 'Moving the component also moves its pads; re-run DRC afterwards.',
      } : null;
      if (move) {
        move.dxMm = toMm(move.dxMil);
        move.dyMm = toMm(move.dyMil);
      }
      const row = {
        type: 'OVERLAP',
        severity,
        action: 'MOVE_AWAY',
        message: sameNet ? '同网焊盘重叠，需要调整' : '异网焊盘重叠，需要移开',
        sameComponent,
        sameNet,
        a: describe(a),
        b: describe(b),
        overlapMm: {
          minX: toMm(Math.max(a.bbox.minX, b.bbox.minX)),
          minY: toMm(Math.max(a.bbox.minY, b.bbox.minY)),
          maxX: toMm(Math.min(a.bbox.maxX, b.bbox.maxX)),
          maxY: toMm(Math.min(a.bbox.maxY, b.bbox.maxY)),
          width: toMm(overlapX),
          height: toMm(overlapY),
          area: toMm(overlapX) * toMm(overlapY),
        },
        overlapMil: { width: round(overlapX), height: round(overlapY), area: round(overlapX * overlapY) },
        overlapCenterMm: {
          x: toMm((Math.max(a.bbox.minX, b.bbox.minX) + Math.min(a.bbox.maxX, b.bbox.maxX)) / 2),
          y: toMm((Math.max(a.bbox.minY, b.bbox.minY) + Math.min(a.bbox.maxY, b.bbox.maxY)) / 2),
        },
        suggestedMove: move,
        summary: (a.designator || a.id) + (a.pin ? '.' + a.pin : '') + ' pad overlaps ' + (b.designator || b.id) + (b.pin ? '.' + b.pin : '') + ' by ' + toMm(overlapX) + ' x ' + toMm(overlapY) + ' mm.',
      };
      overlaps.push(row);
      pairs.push(row);
    } else if (includeNear && gapMil <= clearanceMil) {
      const axis = gapX >= gapY ? 'x' : 'y';
      const sign = axis === 'x' ? (tc.x >= oc.x ? 1 : -1) : (tc.y >= oc.y ? 1 : -1);
      const amount = Math.max(1, clearanceMil - gapMil + 1);
      const move = target.designator ? {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        note: 'Moving the component also moves its pads; re-run DRC afterwards.',
      } : null;
      if (move) {
        move.dxMm = toMm(move.dxMil);
        move.dyMm = toMm(move.dyMil);
      }
      const measuredGapMil = gapMil > 0 ? gapMil : null;
      const row = {
        type: 'NEAR',
        severity: sameNet ? 'warning' : 'error',
        action: 'ADJUST_CLEARANCE',
        message: '距离过近，需要调整（小于当前 DRC 间距）',
        sameComponent,
        sameNet,
        a: describe(a),
        b: describe(b),
        gapMil: measuredGapMil === null ? null : round(measuredGapMil),
        gapMm: measuredGapMil === null ? null : toMm(measuredGapMil),
        clearanceMm: toMm(clearanceMil),
        clearanceSource,
        suggestedMove: move,
        summary: (a.designator || a.id) + (a.pin ? '.' + a.pin : '') + ' is ' + (measuredGapMil === null ? 'touching or below 0.001 mm from ' : toMm(measuredGapMil) + ' mm from ') + (b.designator || b.id) + (b.pin ? '.' + b.pin : '') + ' (< ' + toMm(clearanceMil) + ' mm DRC clearance).',
      };
      near.push(row);
      pairs.push(row);
    }
  }
  if (pairs.length >= pairLimit) break;
}
pairs.sort((left, right) => {
  const rank = { OVERLAP: 0, NEAR: 1 };
  return (rank[left.type] - rank[right.type]) || ((right.overlapMil && right.overlapMil.area) || 0) - ((left.overlapMil && left.overlapMil.area) || 0);
});
return {
  ok: true,
  target: 'pad',
  switchedToPcb,
  pcbUuid,
  document: { uuid: pcbDoc.uuid, documentType: pcbDoc.documentType },
  clearanceMm: toMm(clearanceMil),
  clearanceMil: round(clearanceMil),
  clearanceSource,
  clearanceByElement: { pad: toMm(clearanceMil) },
  drcClearanceMm: drcClearanceMm === null ? null : Math.round(drcClearanceMm * 1000) / 1000,
  includeNear,
  counts: { pads: boxes.length, overlaps: overlaps.length, near: near.length, pairs: pairs.length, outside: outsideBoard.length },
  pads: boxes.map(describe),
  overlaps,
  near,
  pairs,
  outsideBoard,
  board: boardFrame ? { bboxMm: { minX: toMm(boardFrame.bbox.minX), minY: toMm(boardFrame.bbox.minY), maxX: toMm(boardFrame.bbox.maxX), maxY: toMm(boardFrame.bbox.maxY) }, cornerRadiusMm: 0, approx: boardFrame.approx } : null,
  note: 'Pad overlap uses real primitive bounding boxes. Opposite-side SMD pads are skipped; through-hole / multi-layer pads are compared across sides. Same-net overlaps are warnings. Suggested moves are advisory; moving a component moves all of its pads. outsideBoard lists pads whose bounding box crosses the board outline (bbox approximation).',
};
`.trim()
}

/**
 * Current-PCB silkscreen overlap audit.
 *
 * Collects visible attributes (Designator / Value / Name) and standalone
 * strings/lines/arcs/fills/regions on Top/Bottom Silkscreen (layers 3 and 4).
 * Component footprint silk that EDA does not expose as separate primitives is
 * not included.
 */
export function silkscreenOverlapCode(options = {}) {
  const configuredClearanceMm = Number.isFinite(Number(options.clearanceMm))
    ? Math.max(0, Number(options.clearanceMm))
    : null
  const includeNear = options.includeNear !== false
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 100))
  return `${APPLY_DIALOG_HELPER}\n${PCB_ACTIVE_HELPER}
if (!pcbActive) return {
  ok: false,
  reason: 'PCB_NOT_ACTIVE',
  switchedToPcb,
  switchError,
  pcbUuid,
};
const MM = 39.37007874015748;
const configuredClearanceMm = ${configuredClearanceMm === null ? 'null' : configuredClearanceMm};
${DRC_CLEARANCE_HELPER}
const clearanceMm = configuredClearanceMm !== null ? configuredClearanceMm : 0.2;
const clearanceMil = clearanceMm * MM;
const clearanceSource = configuredClearanceMm !== null ? 'option' : 'default-silkscreen';
const drcClearanceMm = null;
const includeNear = ${includeNear ? 'true' : 'false'};
const pairLimit = ${limit};
const silkLayers = [3, 4];
const round = (value) => Math.round(Number(value) * 1000) / 1000;
const toMm = (value) => round(Number(value) / MM);
const pick = (obj, key) => {
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  const fn = obj['getState_' + key];
  return typeof fn === 'function' ? fn.call(obj) : undefined;
};
${BOARD_EDGE_HELPER}
const bboxOf = async (id) => {
  try {
    const bbox = await eda.pcb_Primitive.getPrimitivesBBox([id]);
    if (!bbox) return null;
    const minX = Number(bbox.minX), maxX = Number(bbox.maxX);
    const minY = Number(bbox.minY), maxY = Number(bbox.maxY);
    if (![minX, maxX, minY, maxY].every(Number.isFinite)) return null;
    if (maxX <= minX || maxY <= minY) return null;
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  } catch (error) {
    return null;
  }
};
const bboxMm = (bbox) => ({
  minX: toMm(bbox.minX), minY: toMm(bbox.minY),
  maxX: toMm(bbox.maxX), maxY: toMm(bbox.maxY),
  width: toMm(bbox.width), height: toMm(bbox.height),
});
const compIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const comps = [];
for (let index = 0; index < compIds.length; index += 40) {
  const chunk = await eda.pcb_PrimitiveComponent.get(compIds.slice(index, index + 40));
  if (Array.isArray(chunk)) comps.push(...chunk);
}
const owners = {};
for (const comp of comps) {
  const cid = String(pick(comp, 'PrimitiveId') || '');
  if (cid) owners[cid] = String(pick(comp, 'Designator') || '');
}
const items = [];
const load = async (moduleName, kind) => {
  const mod = eda[moduleName];
  if (!mod || typeof mod.getAllPrimitiveId !== 'function' || typeof mod.get !== 'function') return;
  const ids = await mod.getAllPrimitiveId();
  for (let index = 0; index < ids.length; index += 40) {
    const chunk = await mod.get(ids.slice(index, index + 40));
    if (!Array.isArray(chunk)) continue;
    for (const obj of chunk) {
      const id = String(pick(obj, 'PrimitiveId') || '');
      if (!id) continue;
      const layer = Number(pick(obj, 'Layer') || pick(obj, 'LayerId') || 0);
      if (!silkLayers.includes(layer)) continue;
      if (kind === 'attribute' && pick(obj, 'KeyVisible') !== true && pick(obj, 'ValueVisible') !== true) continue;
      const bbox = await bboxOf(id);
      if (!bbox) continue;
      const key = String(pick(obj, 'Key') || '');
      const text = kind === 'attribute'
        ? String(pick(obj, 'Value') || '')
        : String(pick(obj, 'Text') || pick(obj, 'Content') || pick(obj, 'String') || '');
      const parentId = String(pick(obj, 'ParentPrimitiveId') || '');
      items.push({
        id, kind, layer,
        x: Number(pick(obj, 'X')) || 0,
        y: Number(pick(obj, 'Y')) || 0,
        rotation: Number(pick(obj, 'Rotation')) || 0,
        key: key || null,
        text: text || null,
        designator: owners[parentId] || null,
        parentPrimitiveId: parentId || null,
        bbox,
        area: bbox.width * bbox.height,
      });
    }
  }
};
await load('pcb_PrimitiveAttribute', 'attribute');
await load('pcb_PrimitiveString', 'string');
await load('pcb_PrimitiveLine', 'line');
await load('pcb_PrimitiveArc', 'arc');
await load('pcb_PrimitiveFill', 'fill');
await load('pcb_PrimitiveRegion', 'region');
const boardFrame = await loadBoardFrame();
for (const item of items) {
  const edge = bboxOutsideFrame(item.bbox, boardFrame);
  item.outside = edge.outside;
  item.outsideCorners = edge.cornersOutside;
}
const overlaps = [];
const near = [];
const pairs = [];
const centerOf = (box) => ({ x: (box.bbox.minX + box.bbox.maxX) / 2, y: (box.bbox.minY + box.bbox.maxY) / 2 });
const describe = (box) => ({
  kind: box.kind,
  designator: box.designator,
  key: box.key,
  text: box.text,
  layer: box.layer,
  primitiveId: box.id,
  x: box.x,
  y: box.y,
  rotation: box.rotation,
  bboxMm: bboxMm(box.bbox),
  outside: box.outside,
  outsideCorners: box.outsideCorners,
});
const outsideBoard = items.filter((item) => item.outside === true).map(describe);
for (let i = 0; i < items.length; i += 1) {
  const a = items[i];
  for (let j = i + 1; j < items.length; j += 1) {
    if (pairs.length >= pairLimit) break;
    const b = items[j];
    const overlapX = Math.min(a.bbox.maxX, b.bbox.maxX) - Math.max(a.bbox.minX, b.bbox.minX);
    const overlapY = Math.min(a.bbox.maxY, b.bbox.maxY) - Math.max(a.bbox.minY, b.bbox.minY);
    const gapX = Math.max(a.bbox.minX - b.bbox.maxX, b.bbox.minX - a.bbox.maxX, 0);
    const gapY = Math.max(a.bbox.minY - b.bbox.maxY, b.bbox.minY - a.bbox.maxY, 0);
    const gapMil = Math.hypot(gapX, gapY);
    const sameComponent = !!(a.designator && a.designator === b.designator);
    const target = a.area <= b.area ? a : b;
    const other = target === a ? b : a;
    if (overlapX > 0 && overlapY > 0) {
      const axis = overlapX <= overlapY ? 'x' : 'y';
      const tc = centerOf(target), oc = centerOf(other);
      const sign = axis === 'x' ? (tc.x >= oc.x ? 1 : -1) : (tc.y >= oc.y ? 1 : -1);
      const amount = (axis === 'x' ? overlapX : overlapY) + clearanceMil + 1;
      const move = target.designator ? {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        note: 'Move the component or its silkscreen text, then re-run this check.',
      } : null;
      if (move) {
        move.dxMm = toMm(move.dxMil);
        move.dyMm = toMm(move.dyMil);
      }
      const row = {
        type: 'OVERLAP',
        severity: 'warning',
        action: 'MOVE_AWAY',
        message: '丝印重叠，需要调整',
        sameComponent,
        a: describe(a),
        b: describe(b),
        overlapMm: {
          minX: toMm(Math.max(a.bbox.minX, b.bbox.minX)),
          minY: toMm(Math.max(a.bbox.minY, b.bbox.minY)),
          maxX: toMm(Math.min(a.bbox.maxX, b.bbox.maxX)),
          maxY: toMm(Math.min(a.bbox.maxY, b.bbox.maxY)),
          width: toMm(overlapX),
          height: toMm(overlapY),
          area: toMm(overlapX) * toMm(overlapY),
        },
        overlapMil: { width: round(overlapX), height: round(overlapY), area: round(overlapX * overlapY) },
        overlapCenterMm: {
          x: toMm((Math.max(a.bbox.minX, b.bbox.minX) + Math.min(a.bbox.maxX, b.bbox.maxX)) / 2),
          y: toMm((Math.max(a.bbox.minY, b.bbox.minY) + Math.min(a.bbox.maxY, b.bbox.maxY)) / 2),
        },
        suggestedMove: move,
        summary: (a.designator || a.kind) + ' silkscreen overlaps ' + (b.designator || b.kind) + ' by ' + toMm(overlapX) + ' x ' + toMm(overlapY) + ' mm on layer ' + a.layer + '.',
      };
      overlaps.push(row);
      pairs.push(row);
    } else if (includeNear && gapMil <= clearanceMil) {
      const axis = gapX >= gapY ? 'x' : 'y';
      const tc = centerOf(target), oc = centerOf(other);
      const sign = axis === 'x' ? (tc.x >= oc.x ? 1 : -1) : (tc.y >= oc.y ? 1 : -1);
      const amount = Math.max(1, clearanceMil - gapMil + 1);
      const move = target.designator ? {
        designator: target.designator,
        primitiveId: target.id,
        axis,
        dxMil: axis === 'x' ? round(sign * amount) : 0,
        dyMil: axis === 'y' ? round(sign * amount) : 0,
        note: 'Move the component or its silkscreen text, then re-run this check.',
      } : null;
      if (move) {
        move.dxMm = toMm(move.dxMil);
        move.dyMm = toMm(move.dyMil);
      }
      const measuredGapMil = gapMil > 0 ? gapMil : null;
      const row = {
        type: 'NEAR',
        severity: 'warning',
        action: 'ADJUST_CLEARANCE',
        message: '丝印距离过近，需要调整（小于当前 DRC 间距）',
        sameComponent,
        a: describe(a),
        b: describe(b),
        gapMil: measuredGapMil === null ? null : round(measuredGapMil),
        gapMm: measuredGapMil === null ? null : toMm(measuredGapMil),
        clearanceMm: toMm(clearanceMil),
        clearanceSource,
        suggestedMove: move,
        summary: (a.designator || a.kind) + ' silkscreen is ' + (measuredGapMil === null ? 'touching or below 0.001 mm from ' : toMm(measuredGapMil) + ' mm from ') + (b.designator || b.kind) + ' (< ' + toMm(clearanceMil) + ' mm DRC clearance) on layer ' + a.layer + '.',
      };
      near.push(row);
      pairs.push(row);
    }
  }
  if (pairs.length >= pairLimit) break;
}
pairs.sort((left, right) => {
  const rank = { OVERLAP: 0, NEAR: 1 };
  return (rank[left.type] - rank[right.type]) || ((right.overlapMil && right.overlapMil.area) || 0) - ((left.overlapMil && left.overlapMil.area) || 0);
});
return {
  ok: true,
  target: 'silkscreen',
  switchedToPcb,
  pcbUuid,
  document: { uuid: pcbDoc.uuid, documentType: pcbDoc.documentType },
  clearanceMm: toMm(clearanceMil),
  clearanceMil: round(clearanceMil),
  clearanceSource,
  clearanceByElement: { silkscreen: toMm(clearanceMil) },
  drcClearanceMm: drcClearanceMm === null ? null : Math.round(drcClearanceMm * 1000) / 1000,
  includeNear,
  counts: { silkscreen: items.length, overlaps: overlaps.length, near: near.length, pairs: pairs.length, outside: outsideBoard.length },
  items: items.map(describe),
  overlaps,
  near,
  pairs,
  outsideBoard,
  board: boardFrame ? { bboxMm: { minX: toMm(boardFrame.bbox.minX), minY: toMm(boardFrame.bbox.minY), maxX: toMm(boardFrame.bbox.maxX), maxY: toMm(boardFrame.bbox.maxY) }, cornerRadiusMm: 0, approx: boardFrame.approx } : null,
  note: 'Visible silkscreen attributes/strings/lines/arcs/fills/regions on layers 3 and 4. Component footprint silk that EDA does not expose separately is not included. Overlaps are warnings; verify visually with eda_view. outsideBoard lists silkscreen elements whose bounding box crosses the board outline (bbox approximation).',
};
`.trim()
}

/** PCB design-rule check: overlaps, connector clearance, GND pours, vias, diagonal/long lines, outline, DRC. */
export const PCB_RULE_CHECK_SNIPPET = `${APPLY_DIALOG_HELPER}\n${PCB_ACTIVE_HELPER}
if (!pcbActive) return { ok: false, reason: 'PCB_NOT_ACTIVE', switchedToPcb, switchError, pcbUuid };
const violations = [];
const metrics = { componentCount: 0, connectorCount: 0, overlaps: 0, gndPourTop: 0, gndPourBottom: 0, viaCount: 0, diagonalLines: 0, longLines: 0, outlineSegments: 0, drcGroups: 0 };
const add = (code, severity, message, extra) => {
  if (violations.length >= 200) return;
  violations.push({ code, severity, message, ...(extra || {}) });
};
const bboxOf = async (id) => {
  try {
    const bbox = await eda.pcb_Primitive.getPrimitivesBBox([id]);
    if (!bbox) return null;
    const minX = Number(bbox.minX), maxX = Number(bbox.maxX), minY = Number(bbox.minY), maxY = Number(bbox.maxY);
    if (![minX, maxX, minY, maxY].every((value) => Number.isFinite(value))) return null;
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  } catch (error) { return null; }
};
const componentIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < componentIds.length; index += 40) {
  const list = await eda.pcb_PrimitiveComponent.get(componentIds.slice(index, index + 40));
  if (Array.isArray(list)) components.push(...list);
}
metrics.componentCount = components.length;
const boxes = [];
for (const component of components) {
  const id = component.primitiveId || (component.getState_PrimitiveId && component.getState_PrimitiveId());
  if (!id) continue;
  const designator = String(component.designator || (component.getState_Designator && component.getState_Designator()) || '');
  const bbox = await bboxOf(id);
  if (bbox) boxes.push({ id, designator, bbox, rotation: Number(component.rotation || 0) });
}
for (let i = 0; i < boxes.length; i += 1) {
  for (let j = i + 1; j < boxes.length; j += 1) {
    const a = boxes[i], b = boxes[j];
    const overlapX = Math.min(a.bbox.maxX, b.bbox.maxX) - Math.max(a.bbox.minX, b.bbox.minX);
    const overlapY = Math.min(a.bbox.maxY, b.bbox.maxY) - Math.max(a.bbox.minY, b.bbox.minY);
    if (overlapX > 0 && overlapY > 0) {
      metrics.overlaps += 1;
      add('COMPONENT_OVERLAP', 'error', '元件 ' + a.designator + ' 与 ' + b.designator + ' 的包围盒重叠', { a: a.designator, b: b.designator, overlapMil: Math.round(Math.min(overlapX, overlapY)) });
    }
  }
}
let outlineIds = [];
try { outlineIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId(); } catch (error) { outlineIds = []; }
let outlineLines = [];
for (let index = 0; index < outlineIds.length; index += 40) {
  const list = await eda.pcb_PrimitiveLine.get(outlineIds.slice(index, index + 40));
  if (Array.isArray(list)) outlineLines.push(...list);
}
const layerOf = (item) => Number(item.layer || (item.getState_LayerId && item.getState_LayerId()) || 0);
const boardLines = outlineLines.filter((item) => layerOf(item) === 11);
metrics.outlineSegments = boardLines.length;
if (boardLines.length === 4) {
  add('BOARD_OUTLINE_SQUARE', 'warning', '板框是直角矩形；建议使用圆角板框（board_outline 的 cornerRadiusMm 默认 1.5mm）');
}
let boardBox = null;
if (boardLines.length > 0) {
  const idList = boardLines.map((item) => item.primitiveId || (item.getState_PrimitiveId && item.getState_PrimitiveId())).filter(Boolean);
  for (const id of idList) {
    const bbox = await bboxOf(id);
    if (!bbox) continue;
    if (!boardBox) boardBox = { ...bbox };
    else boardBox = {
      minX: Math.min(boardBox.minX, bbox.minX), maxX: Math.max(boardBox.maxX, bbox.maxX),
      minY: Math.min(boardBox.minY, bbox.minY), maxY: Math.max(boardBox.maxY, bbox.maxY),
    };
  }
}
if (!boardBox) {
  boardBox = boxes.reduce((acc, item) => acc ? {
    minX: Math.min(acc.minX, item.bbox.minX), maxX: Math.max(acc.maxX, item.bbox.maxX),
    minY: Math.min(acc.minY, item.bbox.minY), maxY: Math.max(acc.maxY, item.bbox.maxY),
  } : { ...item.bbox }, null);
}
const connectors = boxes.filter((item) => /^(J|P|CN|USB|DC|SW|CON)/i.test(item.designator));
metrics.connectorCount = connectors.length;
if (boardBox) {
  for (const connector of connectors) {
    const distances = [
      connector.bbox.minX - boardBox.minX,
      boardBox.maxX - connector.bbox.maxX,
      connector.bbox.minY - boardBox.minY,
      boardBox.maxY - connector.bbox.maxY,
    ];
    const nearest = Math.min(...distances);
    if (nearest > 120) {
      add('CONNECTOR_NOT_AT_EDGE', 'warning', '连接器 ' + connector.designator + ' 距最近板边约 ' + Math.round(nearest / 39.37) + 'mm，可能不便插拔或被遮挡', { designator: connector.designator, distanceMm: Math.round(nearest / 39.37) });
    }
  }
}
const countGndPours = async (moduleName) => {
  const api = eda[moduleName];
  if (!api || typeof api.getAllPrimitiveId !== 'function') return { top: 0, bottom: 0, supported: false };
  const ids = await api.getAllPrimitiveId();
  let top = 0, bottom = 0;
  for (let index = 0; index < ids.length; index += 40) {
    const list = await api.get(ids.slice(index, index + 40));
    for (const item of (Array.isArray(list) ? list : [])) {
      const net = String(item.net || (item.getState_Net && item.getState_Net()) || '').toUpperCase();
      if (net !== 'GND') continue;
      const layer = layerOf(item);
      if (layer === 1) top += 1;
      if (layer === 2) bottom += 1;
    }
  }
  return { top, bottom, supported: true };
};
let pour = { top: 0, bottom: 0, supported: false };
for (const name of ['pcb_PrimitivePour', 'pcb_PrimitivePoured', 'pcb_PrimitiveFill', 'pcb_PrimitiveRegion']) {
  try {
    const result = await countGndPours(name);
    if (result.supported) { pour = result; break; }
  } catch (error) { /* try next */ }
}
metrics.gndPourTop = pour.top;
metrics.gndPourBottom = pour.bottom;
if (pour.supported) {
  if (pour.top === 0) add('GND_POUR_TOP_MISSING', 'error', '顶层没有 GND 铺铜');
  if (pour.bottom === 0) add('GND_POUR_BOTTOM_MISSING', 'error', '底层没有 GND 铺铜');
} else {
  add('GND_POUR_UNSUPPORTED', 'warning', '当前版本没有可读的铺铜 API，无法确认 GND 双层铺铜');
}
try {
  const viaIds = await eda.pcb_PrimitiveVia.getAllPrimitiveId();
  metrics.viaCount = viaIds.length;
  if (viaIds.length > 40) add('VIA_COUNT_HIGH', 'warning', '过孔数量 ' + viaIds.length + '，建议优先简化布线、减少过孔');
} catch (error) { metrics.viaCount = null; }
const lineIds = outlineIds;
const lines = outlineLines;
for (const line of lines) {
  if (layerOf(line) === 11) continue;
  let points = Array.isArray(line.line) ? line.line : null;
  if (!points && line.x1 !== undefined) points = [line.x1, line.y1, line.x2, line.y2];
  if (!points || points.length < 4) continue;
  const dx = Number(points[2]) - Number(points[0]);
  const dy = Number(points[3]) - Number(points[1]);
  const length = Math.hypot(dx, dy);
  if (length >= 1200) {
    metrics.longLines += 1;
    add('LONG_TRACE', 'warning', '存在约 ' + Math.round(length / 39.37) + 'mm 的长导线；建议拆分或改用网络标签', { lengthMil: Math.round(length) });
  }
  const angle = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
  const normalized = angle % 90;
  const off = Math.min(normalized, 90 - normalized);
  if (off > 1.5 && Math.abs(normalized - 45) > 1.5) {
    metrics.diagonalLines += 1;
    if (metrics.diagonalLines <= 20) add('DIAGONAL_TRACE', 'warning', '存在非 45° 倍数的斜线；建议横平竖直或统一 45°', { angleDeg: Math.round(angle) });
  }
}
try {
  const drc = await eda.pcb_Drc.check(true, false, true);
  if (Array.isArray(drc)) {
    metrics.drcGroups = drc.length;
    if (drc.length > 0) add('DRC_ERRORS', 'error', 'DRC 报告 ' + drc.length + ' 组问题', { sample: drc.slice(0, 10) });
  } else if (drc && Array.isArray(drc.groups)) {
    metrics.drcGroups = drc.groups.length;
    if (drc.groups.length > 0) add('DRC_ERRORS', 'error', 'DRC 报告 ' + drc.groups.length + ' 组问题', { sample: drc.groups.slice(0, 10) });
  } else {
    metrics.drcGroups = drc === true ? 0 : null;
  }
} catch (error) {
  metrics.drcGroups = null;
  add('DRC_UNAVAILABLE', 'warning', 'DRC 调用失败：' + String((error && error.message) || error));
}
const errors = violations.filter((item) => item.severity === 'error').length;
return { ok: true, pcbUuid, switchedToPcb, switchError, passed: errors === 0, errorCount: errors, warningCount: violations.length - errors, clearanceByElement: { trackPad: toMm(padClearanceMil), trackTrack: toMm(traceClearanceMil), trackVia: toMm(viaClearanceMil) }, clearanceSource: configuredClearanceMil !== null ? 'option' : 'drc-pair', metrics, violations };
`.trim()

/** Schematic rule check: floating pins, long wires, optional no-connect flags. */
export function schRuleCheckCode(applyNoConnect = false) {
  return `
const applyNoConnect = ${applyNoConnect ? 'true' : 'false'};
const currentDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!currentDoc || currentDoc.documentType !== 1) {
  return { ok: false, reason: 'SCH_NOT_ACTIVE', message: '请先切到原理图页再运行原理图规则检查', document: currentDoc };
}
const file = await eda.sch_ManufactureData.getNetlistFile('dsh-rule-netlist', 'JLCEDA');
if (!file || typeof file.text !== 'function') {
  return {
    ok: true,
    netlistAvailable: false,
    reason: 'NETLIST_UNAVAILABLE',
    message: 'getNetlistFile 没有返回文件；请等原理图加载/保存后重试；本次只报告网表不可用，未检查悬空引脚',
    floatingPins: [],
    floatingPinCount: null,
    longWires: [],
    longWireCount: null,
    noConnectApplied: 0,
    violations: [{ code: 'NETLIST_UNAVAILABLE', severity: 'warning', message: '网表导出失败，无法检查悬空引脚/单点网络' }],
  };
}
const data = JSON.parse(await file.text());
const components = Object.values(data.components || {}).filter(Boolean);
const floating = [];
for (const component of components) {
  const designator = String((component.props && component.props.Designator) || component.designator || '');
  const pins = component.pinInfoMap && typeof component.pinInfoMap === 'object' ? Object.values(component.pinInfoMap) : [];
  for (const pin of pins) {
    const net = String((pin && pin.net) || '').trim();
    if (!net) floating.push({ designator, pinNumber: (pin && pin.number) || '', pinName: (pin && pin.name) || '' });
  }
}
const wireIds = await eda.sch_PrimitiveWire.getAllPrimitiveId();
const wires = [];
for (let index = 0; index < wireIds.length; index += 40) {
  const list = await eda.sch_PrimitiveWire.get(wireIds.slice(index, index + 40));
  if (Array.isArray(list)) wires.push(...list);
}
const longWires = [];
for (const wire of wires) {
  const points = Array.isArray(wire.line) ? wire.line : null;
  if (!points || points.length < 4) continue;
  let length = 0;
  for (let index = 0; index + 3 < points.length; index += 2) {
    length += Math.hypot(Number(points[index + 2]) - Number(points[index]), Number(points[index + 3]) - Number(points[index + 1]));
  }
  if (length >= 1200) longWires.push({ primitiveId: wire.primitiveId || null, length: Math.round(length) });
}
let applied = 0;
if (applyNoConnect && floating.length > 0) {
  const componentIds = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
  const byDesignator = {};
  for (let index = 0; index < componentIds.length; index += 40) {
    const list = await eda.sch_PrimitiveComponent.get(componentIds.slice(index, index + 40));
    for (const component of (Array.isArray(list) ? list : [])) {
      const designator = String(component.designator || (component.getState_Designator && component.getState_Designator()) || '');
      if (designator) byDesignator[designator] = component;
    }
  }
  for (const item of floating) {
    const component = byDesignator[item.designator];
    if (!component) continue;
    const componentId = component.primitiveId || (component.getState_PrimitiveId && component.getState_PrimitiveId());
    if (!componentId) continue;
    let pins = [];
    try { pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(componentId); } catch (error) { pins = []; }
    const pin = (Array.isArray(pins) ? pins : []).find((candidate) => String(candidate.pinNumber || '') === String(item.pinNumber));
    if (!pin) continue;
    const pinId = pin.primitiveId || (pin.getState_PrimitiveId && pin.getState_PrimitiveId());
    if (!pinId) continue;
    try {
      const list = await eda.sch_PrimitivePin.get([pinId]);
      const target = Array.isArray(list) ? list[0] : list;
      if (target && target.toAsync) {
        const async = target.toAsync();
        async.setState_NoConnected(true);
        await async.done();
        applied += 1;
      }
    } catch (error) { /* continue */ }
  }
}
const violations = [];
if (floating.length > 0) violations.push({ code: 'FLOATING_PINS', severity: 'warning', count: floating.length, sample: floating.slice(0, 30), applied });
if (longWires.length > 0) violations.push({ code: 'LONG_WIRES', severity: 'warning', count: longWires.length, sample: longWires.slice(0, 20) });
return { ok: true, netlist: { componentCount: components.length, pinCount: components.reduce((sum, component) => sum + (component.pinInfoMap ? Object.keys(component.pinInfoMap).length : 0), 0) }, floatingPins: floating.slice(0, 50), floatingPinCount: floating.length, longWires: longWires.slice(0, 20), longWireCount: longWires.length, noConnectApplied: applied, violations };
`.trim()
}


export function schCheckCode({ apply = false, spacing = 24, rotate = true } = {}) {
  return fillTemplate(SCH_CHECK_SNIPPET, {
    __APPLY__: apply ? 'true' : 'false',
    __SPACING__: String(Math.max(4, Math.min(200, Number(spacing) || 24))),
    __ROTATE__: rotate === false ? 'false' : 'true',
  })
}

/**
 * Create a titled frame around a group of schematic components. The frame is a
 * `sch_PrimitiveRectangle`; the title is a `sch_PrimitiveText` placed above the
 * top-left corner. This is the drawing primitive behind the "power / MCU /
 * amplifier / interface / speaker" visual grouping rule.
 */
export function schGroupCode(options = {}) {
  const title = String(options.title || '').trim().slice(0, 80)
  if (!title) throw new Error('schGroupCode requires a title')
  const designators = Array.isArray(options.designators)
    ? options.designators.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 120)
    : []
  const region = options.region && typeof options.region === 'object'
    ? {
        x: Number(options.region.x),
        y: Number(options.region.y),
        width: Number(options.region.width),
        height: Number(options.region.height),
      }
    : null
  if (!designators.length && (!region || !Number.isFinite(region.width) || !Number.isFinite(region.height))) {
    throw new Error('schGroupCode requires designators or a numeric region')
  }
  const padding = Math.max(0, Math.min(400, Number(options.padding) || 40))
  const fontSize = Math.max(6, Math.min(72, Number(options.fontSize) || 12))
  const color = String(options.color || '#2F80ED')
  const textColor = String(options.textColor || color)
  const dryRun = options.dryRun === true
  return `
const title = ${JSON.stringify(title)};
const wanted = ${JSON.stringify(designators)};
const region = ${JSON.stringify(region)};
const padding = ${padding};
const fontSize = ${fontSize};
const color = ${JSON.stringify(color)};
const textColor = ${JSON.stringify(textColor)};
const dryRun = ${dryRun ? 'true' : 'false'};
const currentDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!currentDoc || currentDoc.documentType !== 1) {
  return { ok: false, reason: 'SCH_NOT_ACTIVE', message: '请先切到原理图页再创建分组框', document: currentDoc };
}
const compIds = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < compIds.length; index += 40) {
  const chunk = await eda.sch_PrimitiveComponent.get(compIds.slice(index, index + 40));
  if (Array.isArray(chunk)) components.push(...chunk);
  else if (chunk) components.push(chunk);
}
const byDesignator = new Map();
for (const comp of components) {
  if (!comp) continue;
  const designator = String(comp.designator || '').trim();
  if (designator) byDesignator.set(designator, comp);
}
let selected = [];
const missing = [];
for (const designator of wanted) {
  const comp = byDesignator.get(designator);
  if (comp) selected.push(comp);
  else missing.push(designator);
}
let frame;
if (region && Number.isFinite(region.x) && Number.isFinite(region.y) && Number.isFinite(region.width) && Number.isFinite(region.height)) {
  frame = { minX: region.x - padding, minY: region.y - padding, maxX: region.x + region.width + padding, maxY: region.y + region.height + padding };
} else {
  if (!selected.length) return { ok: false, reason: 'NO_GROUP_TARGETS', message: '没有找到任何指定位号的元件', designators: wanted, missing };
  const boxes = [];
  for (const comp of selected) {
    try {
      const box = await eda.sch_Primitive.getPrimitivesBBox([comp.primitiveId]);
      if (box && Number.isFinite(Number(box.minX))) boxes.push(box);
    } catch (error) { /* skip a component whose bbox is unavailable */ }
  }
  if (!boxes.length) return { ok: false, reason: 'NO_GROUP_BBOX', message: '指定位号的元件都没有可用包围盒', designators: wanted, missing };
  frame = {
    minX: Math.min(...boxes.map((box) => Number(box.minX))) - padding,
    minY: Math.min(...boxes.map((box) => Number(box.minY))) - padding,
    maxX: Math.max(...boxes.map((box) => Number(box.maxX))) + padding,
    maxY: Math.max(...boxes.map((box) => Number(box.maxY))) + padding,
  };
}
const box = { x: frame.minX, y: frame.minY, width: Math.max(20, frame.maxX - frame.minX), height: Math.max(20, frame.maxY - frame.minY) };
if (dryRun) {
  return { ok: true, dryRun: true, title, designators: selected.map((comp) => String(comp.designator || '')), missing, box };
}
let rectangle = null;
let label = null;
try {
  rectangle = await eda.sch_PrimitiveRectangle.create(box.x, box.y, box.width, box.height, 0, 0, color);
  const labelY = box.y - fontSize * 1.8;
  label = await eda.sch_PrimitiveText.create(box.x + 8, labelY, title, 0, textColor, null, fontSize, true, false, false, 0);
} catch (error) {
  if (rectangle) { try { await eda.sch_PrimitiveRectangle.delete([rectangle]); } catch (cleanupError) {} }
  return { ok: false, reason: 'SCH_GROUP_CREATE_FAILED', message: String(error && error.message || error), title, designators: selected.map((comp) => String(comp.designator || '')), missing, box };
}
return {
  ok: true,
  dryRun: false,
  title,
  designators: selected.map((comp) => String(comp.designator || '')),
  missing,
  box,
  created: {
    rectangleId: rectangle && rectangle.getState_PrimitiveId ? rectangle.getState_PrimitiveId() : null,
    textId: label && label.getState_PrimitiveId ? label.getState_PrimitiveId() : null,
  },
};
`.trim()
}

/** Fill the open-document uuid placeholder. */
export function openDocumentCode(uuid) {
  return fillTemplate(OPEN_DOCUMENT_SNIPPET, { __UUID__: uuid ? JSON.stringify(String(uuid)) : 'null' })
}

/** Fill the import-changes uuid placeholder. */
export function importChangesCode(uuid, options = {}) {
  return fillTemplate(IMPORT_CHANGES_SNIPPET, {
    __UUID__: uuid ? JSON.stringify(String(uuid)) : 'null',
    __PRESERVE__: options.preservePlacement === false ? 'false' : 'true',
  })
}

/** List the methods of one `eda.*` module plus the source of one method. */
export const INTROSPECT_SNIPPET = `
const name = __MODULE__;
const moduleValue = eda[name];
if (!moduleValue) return { found: false, module: name, available: Object.keys(eda).filter((key) => String(key).toLowerCase().includes(String(name).toLowerCase())) };
const names = new Set(Object.keys(moduleValue));
let proto = Object.getPrototypeOf(moduleValue);
while (proto && proto !== Object.prototype) {
  for (const key of Object.getOwnPropertyNames(proto)) names.add(key);
  proto = Object.getPrototypeOf(proto);
}
const methods = Array.from(names).filter((key) => typeof moduleValue[key] === 'function').sort();
const result = { found: true, module: name, methods };
const method = __METHOD__;
if (method) {
  const fn = moduleValue[method];
  result.method = method;
  result.exists = typeof fn === 'function';
  result.arity = typeof fn === 'function' ? fn.length : null;
  result.source = typeof fn === 'function' ? String(fn).slice(0, 1200) : null;
}
return result;
`.trim()

/**
 * @param {string} template
 * @param {Record<string, string>} replacements JSON-encoded values
 */
export function fillTemplate(template, replacements) {
  let output = template
  for (const [key, value] of Object.entries(replacements)) {
    output = output.split(key).join(value)
  }
  return output
}

/** @param {string} moduleName */
export function introspectCode(moduleName, methodName = '') {
  return fillTemplate(INTROSPECT_SNIPPET, {
    __MODULE__: JSON.stringify(moduleName),
    __METHOD__: JSON.stringify(methodName || ''),
  })
}

/** @param {number} width */
export function previewPngCode(width = 960) {
  const safeWidth = Number.isFinite(width) ? Math.round(width) : 960
  return fillTemplate(PREVIEW_PNG_SNIPPET, { __WIDTH__: String(safeWidth) })
}

/** The live viewport capture used by the panel and `eda_view`. */
export function captureViewCode() {
  return CAPTURE_VIEW_SNIPPET
}

const MM_TO_MIL = 39.37007874015748

/**
 * Build the verified high-level design actions executed by `eda_design`.
 * Each entry returns `{ code, timeoutMs }`.
 * @param {string} action
 * @param {Record<string, unknown>} params
 * @returns {{ code: string, timeoutMs: number } | null}
 */
export function designAction(action, params = {}) {
  switch (action) {
    case 'probe':
      return { code: PROBE_SNIPPET, timeoutMs: DEFAULT_TIMEOUT_MS }
    case 'preview_png':
      return { code: previewPngCode(Number(params.width) || 960), timeoutMs: 120_000 }
    case 'capture_view':
      return { code: CAPTURE_VIEW_SNIPPET, timeoutMs: 60_000 }
    case 'api_introspect':
      return {
        code: introspectCode(String(params.module || 'pcb_PrimitiveString'), String(params.method || '')),
        timeoutMs: DEFAULT_TIMEOUT_MS,
      }
    case 'drc_pcb': {
      const strict = params.strict === false ? 'false' : 'true'
      return {
        code: `
const strict = ${strict};
const groups = await eda.pcb_Drc.check(strict, false, true);
if (!Array.isArray(groups)) return { passed: groups === true, groups: [] };
return { passed: groups.length === 0, groups };
`.trim(),
        timeoutMs: 180_000,
      }
    }
    case 'drc_sch':
      return {
        code: `
if (!eda.sch_Drc || typeof eda.sch_Drc.check !== 'function') return { supported: false, message: 'sch_Drc.check is not available in this EasyEDA build' };
const result = await eda.sch_Drc.check(false, true);
return { supported: true, passed: result === true || (Array.isArray(result) && result.length === 0), result };
`.trim(),
        timeoutMs: 120_000,
      }
    case 'auto_route': {
      const props = params.props && typeof params.props === 'object' ? JSON.stringify(params.props) : 'undefined'
      return {
        code: `${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
if (!pcbActive) {
  return { ok: false, reason: 'PCB_NOT_ACTIVE', switchedToPcb, switchError, pcbUuid, result: null };
}
const started = Date.now();
const result = await eda.pcb_Document.autoRouting(${props});
const ok = !!(result && result.success === true && (Number(result.totalNetsCount) === 0 || Number(result.successNetsCount) > 0));
return {
  ok,
  success: ok,
  reason: ok ? null : 'AUTO_ROUTE_NOOP',
  warning: ok ? null : '自动布线没有处理任何网络；请检查 PCB 是否激活、网络是否已选中，或改用 eda_route 手工布线。',
  result,
  elapsedMs: Date.now() - started,
  switchedToPcb,
  pcbUuid,
};
`.trim(),
        timeoutMs: MAX_TIMEOUT_MS,
      }
    }
    case 'auto_layout':
      return {
        code: `${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
if (!pcbActive) {
  return { ok: false, reason: 'PCB_NOT_ACTIVE', switchedToPcb, switchError, pcbUuid, result: null };
}
const started = Date.now();
const result = await eda.pcb_Document.autoLayout();
const ok = !!(result && result.success === true && (Number(result.totalComponentsCount) === 0 || Number(result.successComponentsCount) > 0));
return {
  ok,
  success: ok,
  reason: ok ? null : 'AUTO_LAYOUT_NOOP',
  warning: ok ? null : '自动布局没有移动任何元件；请检查 PCB 是否激活、元件是否锁定，或手动放置。',
  result,
  elapsedMs: Date.now() - started,
  switchedToPcb,
  pcbUuid,
};
`.trim(),
        timeoutMs: MAX_TIMEOUT_MS,
      }
    case 'set_designator': {
      const primitiveId = String(params.primitiveId || '').trim()
      const designator = String(params.designator || '').trim()
      if (!primitiveId || !designator) return null
      return {
        code: `
const primitiveId = ${JSON.stringify(primitiveId)};
const designator = ${JSON.stringify(designator)};
const list = await eda.sch_PrimitiveComponent.get([primitiveId]);
const component = Array.isArray(list) ? list[0] : list;
if (!component) return { ok: false, reason: 'component-not-found', primitiveId };
const async = component.toAsync();
async.setState_Designator(designator);
await async.done();
return { ok: true, primitiveId, designator };
`.trim(),
        timeoutMs: 30_000,
      }
    }
    case 'import_changes':
      return {
        code: importChangesCode(params.uuid, { preservePlacement: params.mode !== 'full' }),
        timeoutMs: 600_000,
      }
    case 'apply_changes':
      return { code: APPLY_CHANGES_SNIPPET, timeoutMs: 30_000 }
    case 'zoom_board':
      return {
        code: `
const zoomed = await eda.pcb_Document.zoomToBoardOutline();
return { zoomed };
`.trim(),
        timeoutMs: DEFAULT_TIMEOUT_MS,
      }
    case 'create_pcb':
      return {
        code: `${APPLY_DIALOG_HELPER}
const uuid = await eda.dmt_Pcb.createPcb();
let tabId = null;
let openError = null;
let apply = null;
if (uuid) {
  const pending = eda.dmt_EditorControl.openDocument(uuid)
    .then((value) => ({ value }))
    .catch((error) => ({ error: String((error && error.message) || error) }));
  const watch = watchApplyDialog();
  const first = await Promise.race([pending, watch.promise]);
  watch.stop();
  let settled = first;
  if (first && first.clicked !== undefined) { apply = first; settled = await pending; }
  tabId = settled && settled.value !== undefined ? settled.value : null;
  openError = settled && settled.error ? settled.error : null;
}
return { uuid, tabId, openError, apply };
`.trim(),
        timeoutMs: 120_000,
      }
    case 'open_document':
      return { code: openDocumentCode(params.uuid), timeoutMs: 60_000 }
    case 'board_outline': {
      const width = Number(params.widthMm)
      const height = Number(params.heightMm)
      if (!(width > 0) || !(height > 0)) return null
      const left = Number.isFinite(Number(params.leftMm)) ? Number(params.leftMm) : 0
      const bottom = Number.isFinite(Number(params.bottomMm)) ? Number(params.bottomMm) : 0
      const thickness = Number.isFinite(Number(params.lineWidthMm)) && Number(params.lineWidthMm) > 0 ? Number(params.lineWidthMm) : 0.1
      const radiusMm = Number.isFinite(Number(params.cornerRadiusMm))
        ? Math.max(0, Math.min(Number(params.cornerRadiusMm), width / 2, height / 2))
        : Math.max(0, Math.min(1.5, width / 2, height / 2))
      const cornerVias = params.cornerVias !== false
      const x0 = Math.round(left * MM_TO_MIL)
      const y0 = Math.round(bottom * MM_TO_MIL)
      const x1 = Math.round((left + width) * MM_TO_MIL)
      const y1 = Math.round((bottom + height) * MM_TO_MIL)
      const lineWidth = Math.max(1, Math.round(thickness * MM_TO_MIL))
      const radius = Math.round(radiusMm * MM_TO_MIL)
      return {
        code: `
const layers = await eda.pcb_Layer.getAllLayers();
const outlineLayer = (layers || []).find((item) => {
  const name = String((item && item.name) || '').toLowerCase().replace(/[^a-z]/g, '');
  return name === 'boardoutlinelayer' || name === 'boardoutline';
}) || (layers || []).find((item) => item && item.id === 11);
if (!outlineLayer) {
  return { ok: false, error: 'BOARD_OUTLINE_LAYER_NOT_FOUND', layers: (layers || []).map((item) => ({ id: item.id, name: item.name, type: item.type })) };
}
const layer = outlineLayer.id;
const stroke = ${lineWidth};
const boardWidthMm = ${width};
const boardHeightMm = ${height};
const x0 = ${x0}, y0 = ${y0}, x1 = ${x1}, y1 = ${y1}, r = ${radius};
const points = [];
const arc = (cx, cy, a0, a1) => {
  const steps = 10;
  for (let i = 0; i <= steps; i += 1) {
    const a = a0 + (a1 - a0) * (i / steps);
    points.push([Math.round(cx + r * Math.cos(a)), Math.round(cy + r * Math.sin(a))]);
  }
};
if (r > 0) {
  arc(x1 - r, y0 + r, -Math.PI / 2, 0);
  arc(x1 - r, y1 - r, 0, Math.PI / 2);
  arc(x0 + r, y1 - r, Math.PI / 2, Math.PI);
  arc(x0 + r, y0 + r, Math.PI, Math.PI * 1.5);
} else {
  points.push([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
}
const unique = points.filter((point, index) => index === 0 || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1]);
const closed = unique.concat([unique[0]]);
const ids = [];
for (let index = 0; index < closed.length - 1; index += 1) {
  const start = closed[index];
  const end = closed[index + 1];
  if (start[0] === end[0] && start[1] === end[1]) continue;
  const primitive = await eda.pcb_PrimitiveLine.create('', layer, start[0], start[1], end[0], end[1], stroke, false);
  ids.push(primitive && primitive.getState_PrimitiveId ? primitive.getState_PrimitiveId() : null);
}
const vias = [];
let viaNet = '';
if (${cornerVias}) {
  try {
    const nets = await eda.pcb_Net.getAllNets();
    if ((nets || []).some((item) => String((item && item.net) || item) === 'GND')) viaNet = 'GND';
    const margin = Math.min(2 * ${MM_TO_MIL}, ${width} * ${MM_TO_MIL} / 4, ${height} * ${MM_TO_MIL} / 4);
    const corners = [
      [${x0} + margin, ${y0} + margin],
      [${x1} - margin, ${y0} + margin],
      [${x1} - margin, ${y1} - margin],
      [${x0} + margin, ${y1} - margin],
    ];
    for (const [x, y] of corners) {
      const via = await eda.pcb_PrimitiveVia.create(x, y, 24, 12, viaNet);
      vias.push({
        id: via && via.getState_PrimitiveId ? via.getState_PrimitiveId() : null,
        x,
        y,
        net: viaNet,
      });
    }
  } catch (error) {
    vias.push({ error: String((error && error.message) || error) });
  }
}
const createdIds = ids.filter(Boolean);
let actual = null;
try {
  const bbox = createdIds.length ? await eda.pcb_Primitive.getPrimitivesBBox(createdIds) : null;
  if (bbox) {
    const minX = Number(bbox.minX), minY = Number(bbox.minY), maxX = Number(bbox.maxX), maxY = Number(bbox.maxY);
    if ([minX, minY, maxX, maxY].every((value) => Number.isFinite(value))) {
      actual = { minX, minY, maxX, maxY, widthMm: (maxX - minX) / ${MM_TO_MIL}, heightMm: (maxY - minY) / ${MM_TO_MIL} };
    }
  }
} catch (error) { actual = { error: String((error && error.message) || error) }; }
return { created: ids.length, ids, cornerRadiusMm: ${radiusMm}, cornerVias: ${cornerVias}, vias, outline: { leftMm: ${left}, bottomMm: ${bottom}, widthMm: boardWidthMm, heightMm: boardHeightMm }, actual };
`.trim(),
        timeoutMs: 60_000,
      }
    }
    default:
      return null
  }
}

/** Search the JLCEDA / LCSC device library. */
export function libSearchCode(keyword, libraryUuid, limit = 10) {
  return `
const keyword = ${JSON.stringify(String(keyword || ''))};
const limit = Math.max(1, Math.min(30, ${Number(limit) || 10}));
const systemLibraryUuid = await eda.lib_LibrariesList.getSystemLibraryUuid();
const library = ${JSON.stringify(libraryUuid || null)} || systemLibraryUuid;
const rows = await eda.lib_Device.search(keyword, library, undefined, undefined, limit, 1);
const list = Array.isArray(rows) ? rows : (rows ? [rows] : []);
return {
  ok: true,
  keyword,
  libraryUuid: library,
  systemLibraryUuid,
  count: list.length,
  devices: list.map((device) => ({
    uuid: device.uuid,
    libraryUuid: device.libraryUuid,
    name: device.name,
    lcscId: device.supplierId || null,
    manufacturer: device.manufacturer || null,
    footprintName: device.footprintName || null,
    footprintUuid: device.footprintUuid || null,
    symbolName: device.symbolName || null,
    symbolUuid: device.symbolUuid || null,
  })),
};
`.trim()
}

/** Place a schematic component from an LCSC part number. */
export function placeByLcscCode({ lcscId, x, y, rotation = 0, subPartName = '' } = {}) {
  return `
const lcscId = ${JSON.stringify(String(lcscId || ''))};
const x = Number(${Number(x) || 0});
const y = Number(${Number(y) || 0});
const rotation = Number(${Number(rotation) || 0});
const subPartName = ${JSON.stringify(String(subPartName || ''))};
const systemLibraryUuid = await eda.lib_LibrariesList.getSystemLibraryUuid();
let rows = await eda.lib_Device.getByLcscIds([lcscId], systemLibraryUuid, false);
if (!Array.isArray(rows) || rows.length === 0) {
  rows = await eda.lib_Device.search(lcscId, systemLibraryUuid, undefined, undefined, 10, 1);
}
const list = Array.isArray(rows) ? rows : (rows ? [rows] : []);
const device = list.find((item) => item.supplierId === lcscId) || list[0];
if (!device) return { ok: false, reason: 'not-found', message: '没有在系统库找到 ' + lcscId };
const component = { libraryUuid: device.libraryUuid, uuid: device.uuid };
const created = await eda.sch_PrimitiveComponent.create(component, x, y, subPartName, rotation, false, true, true);
let primitiveId = null;
try {
  if (created && typeof created.getState_PrimitiveId === 'function') primitiveId = created.getState_PrimitiveId();
  else if (created && typeof created.primitiveId === 'string') primitiveId = created.primitiveId;
} catch (error) { primitiveId = null; }
return {
  ok: true,
  lcscId,
  device: {
    uuid: device.uuid,
    libraryUuid: device.libraryUuid,
    name: device.name,
    footprintName: device.footprintName || null,
    symbolName: device.symbolName || null,
  },
  placement: { x, y, rotation, subPartName },
  primitiveId,
};
`.trim()
}

/** Inspect the browser DOM for a blocking EasyEDA modal dialog. */
export function modalDialogCode() {
  return `
const visible = (element) => {
  if (!element || !element.isConnected) return false;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 20 && rect.height > 12;
};
const textOf = (element) => String((element && element.innerText) || (element && element.textContent) || '').replace(/\\s+/g, ' ').trim().slice(0, 500);
const candidates = Array.from(document.querySelectorAll('[role="dialog"],.dialog,.modal,.ant-modal,.el-dialog,.jlc-dialog,.window,.popup')).filter(visible);
const dialogs = candidates.slice(0, 5).map((element) => ({
  tag: element.tagName,
  className: String(element.className || '').slice(0, 200),
  text: textOf(element),
  buttons: Array.from(element.querySelectorAll('button,[role="button"]')).map((button) => textOf(button)).filter(Boolean).slice(0, 12),
}));
const visibleButtons = Array.from(document.querySelectorAll('button,[role="button"]')).filter(visible).map((button) => textOf(button)).filter(Boolean);
return {
  hasModal: dialogs.length > 0,
  dialogs,
  visibleButtons: visibleButtons.slice(0, 30),
  title: document.title,
  url: location.href,
};
`.trim()
}

/**
 * Compact PCB DRC summary. The raw `pcb_Drc.check` payload is often >100 KB;
 * the agent needs the counts and the offending pairs, not the full tree.
 */
export const DRC_SUMMARY_SNIPPET = `
const groups = await eda.pcb_Drc.check(true, false, true);
const flat = [];
for (const group of (groups || [])) {
  for (const category of (group.list || [])) {
    for (const error of (category.list || [])) {
      flat.push({ group: group.name, category: category.name, error });
    }
  }
}
const allLayers = await eda.pcb_Layer.getAllLayers();
const layerName = (id) => {
  const layer = (allLayers || []).find((entry) => Number(entry.id) === Number(id));
  return layer ? (layer.name || layer.title || null) : null;
};
const byType = {};
const connectionByNet = {};
const pairs = [];
const pairIndex = new Map();
const byDesignator = {};
const violations = [];
const suffixNet = (suffix) => {
  const text = String(suffix || '');
  if (!text.startsWith('(')) return null;
  const end = text.indexOf(')');
  return end > 1 ? text.slice(1, end) : null;
};
const suffixDesignator = (suffix) => {
  const text = String(suffix || '');
  const marker = text.indexOf('):');
  if (marker < 0) return null;
  const tail = text.slice(marker + 2).trim();
  const match = tail.match(/^([A-Z]{1,4}\\d{1,4})(?:_|$)/);
  return match ? match[1] : null;
};
const objectInfo = (obj, id, typeName, suffix) => {
  const label = suffix || (obj && obj.suffix) || null;
  const designator = suffixDesignator(label);
  const part = designator && label ? String(label).slice(String(label).indexOf(designator) + designator.length).replace(/^[._:-]+/, '') : null;
  return {
    id: id || null,
    type: typeName || (obj && obj.typeName) || null,
    suffix: label,
    label,
    net: suffixNet(label),
    designator,
    pin: part || null,
  };
};
for (const item of flat) {
  const error = item.error || {};
  const type = String(error.errorType || item.group || 'Other');
  byType[type] = (byType[type] || 0) + 1;
  const data = error.explanation && error.explanation.errData ? error.explanation.errData : {};
  const net = String(data.net || (error.obj1 && error.obj1.net) || item.category || '');
  if (type === 'Connection Error' && net) {
    connectionByNet[net] = (connectionByNet[net] || 0) + 1;
  }
  const suffixes = [];
  if (error.obj1 && error.obj1.suffix) suffixes.push(String(error.obj1.suffix));
  else if (data.obj1Suffix) suffixes.push(String(data.obj1Suffix));
  if (error.obj2 && error.obj2.suffix) suffixes.push(String(error.obj2.suffix));
  else if (data.obj2Suffix) suffixes.push(String(data.obj2Suffix));
  for (const suffix of suffixes) {
    const designator = suffixDesignator(suffix);
    if (designator) byDesignator[designator] = (byDesignator[designator] || 0) + 1;
  }
  if (suffixes.length >= 2) {
    const designators = suffixes.map((suffix) => suffixDesignator(suffix)).filter(Boolean);
    if (designators.length >= 2) {
      const key = designators[0] + '×' + designators[1];
      if (pairIndex.has(key)) pairs[pairIndex.get(key)][1] += 1;
      else { pairIndex.set(key, pairs.length); pairs.push([key, 1]); }
    }
  }
  const rawPos = (error.pos && Number.isFinite(Number(error.pos.x)))
    ? error.pos
    : (data.position && Number.isFinite(Number(data.position.x)) ? data.position : null);
  const positionMm = rawPos ? { x: Number(rawPos.x), y: Number(rawPos.y) } : null;
  const positionMil = positionMm ? { x: positionMm.x * 39.37007874015748, y: positionMm.y * 39.37007874015748 } : null;
  const obj1 = objectInfo(error.obj1, data.obj1, data.obj1Type, data.obj1Suffix);
  const obj2 = objectInfo(error.obj2, data.obj2, data.obj2Type, data.obj2Suffix);
  const explanation = (() => {
    const value = error.explanation;
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (value.str) return String(value.str);
    if (value.message) return String(value.message);
    if (value.description) return String(value.description);
    if (value.text) return String(value.text);
    if (value.errData && value.errData.message) return String(value.errData.message);
    return null;
  })();
  // clearance is the required value; minDistance is the observed value.
  const requiredClearance = Number(data.clearance);
  const requiredClearanceMm = Number.isFinite(requiredClearance) && requiredClearance > 0 ? Math.round(requiredClearance * 1000) / 1000 : null;
  const observedDistance = Number(data.minDistance);
  const distanceMm = Number.isFinite(observedDistance) && observedDistance > 0 ? Math.round(observedDistance * 1000) / 1000 : null;
  const distanceKnown = distanceMm !== null;
  const readableExplanation = explanation ? explanation
    .replaceAll('{obj1}', obj1.designator || obj1.label || obj1.type || 'object 1')
    .replaceAll('{obj2}', obj2.designator || obj2.label || obj2.type || 'object 2')
    .replaceAll('{minDistance}', distanceKnown ? distanceMm + ' mm' : '0 or unknown')
    .replaceAll('{shouldBe}', requiredClearanceMm !== null ? requiredClearanceMm + ' mm' : 'unknown') : null;
  const layerId = typeof error.layer === 'number' ? error.layer : (Number(data.layer) || null);
  const resolvedLayer = typeof error.layer === 'string' ? error.layer : layerName(layerId);
  const message = (error.ruleName || type) + (resolvedLayer ? ' @ ' + resolvedLayer : '') + ': ' + (obj1.designator || obj1.label || obj1.type || 'object 1') + ' vs ' + (obj2.designator || obj2.label || obj2.type || 'object 2') + (requiredClearanceMm !== null ? ' — required ' + requiredClearanceMm + ' mm' : '') + (distanceKnown ? ', observed ' + distanceMm + ' mm' : ', observed distance not positive (avoid showing 0)') + (readableExplanation ? '; ' + readableExplanation : '');
  violations.push({
    globalIndex: data.globalIndex || error.globalIndex || null,
    group: item.group,
    category: item.category,
    errorType: type,
    ruleName: error.ruleName || data.name || null,
    layer: layerId,
    layerName: resolvedLayer,
    explanation,
    readableExplanation,
    requiredClearanceMm,
    distanceMm,
    distanceKnown,
    message,
    action: 'FIX_DRC',
    positionMm,
    positionMil,
    positionSource: positionMm ? 'drc' : null,
    objects: [obj1.id, obj2.id].filter(Boolean),
    obj1,
    obj2,
  });
}
const trackIds = [];
const padIds = [];
for (const violation of violations) {
  for (const object of [violation.obj1, violation.obj2]) {
    if (!object.id) continue;
    if (String(object.type || '').includes('Track')) trackIds.push(object.id);
    if (String(object.type || '').includes('Pad')) padIds.push(object.id);
  }
}
const geometry = {};
const unique = (ids) => Array.from(new Set(ids));
const loadGeometry = async (ids, client, kind) => {
  for (let index = 0; index < ids.length; index += 60) {
    const batch = await client.get(ids.slice(index, index + 60));
    if (!Array.isArray(batch)) continue;
    for (const item of batch) {
      const id = item.getState_PrimitiveId ? item.getState_PrimitiveId() : null;
      if (!id) continue;
      if (kind === 'track') {
        geometry[id] = {
          kind: 'segment',
          x1: item.getState_StartX ? item.getState_StartX() : item.startX,
          y1: item.getState_StartY ? item.getState_StartY() : item.startY,
          x2: item.getState_EndX ? item.getState_EndX() : item.endX,
          y2: item.getState_EndY ? item.getState_EndY() : item.endY,
          width: item.getState_LineWidth ? item.getState_LineWidth() : item.lineWidth,
          net: item.getState_Net ? item.getState_Net() : item.net,
          layer: item.getState_Layer ? item.getState_Layer() : item.layer,
        };
      } else {
        geometry[id] = {
          kind: 'pad',
          x: item.getState_X ? item.getState_X() : item.x,
          y: item.getState_Y ? item.getState_Y() : item.y,
          layer: item.getState_Layer ? item.getState_Layer() : item.layer,
          net: item.getState_Net ? item.getState_Net() : item.net,
          pin: item.getState_PadNumber ? item.getState_PadNumber() : item.padNumber,
          shape: item.getState_Pad ? item.getState_Pad() : item.pad,
        };
      }
    }
  }
};
await loadGeometry(unique(trackIds), eda.pcb_PrimitiveLine, 'track');
await loadGeometry(unique(padIds), eda.pcb_PrimitivePad, 'pad');
for (const violation of violations) {
  violation.obj1.geometry = violation.obj1.id ? geometry[violation.obj1.id] || null : null;
  violation.obj2.geometry = violation.obj2.id ? geometry[violation.obj2.id] || null : null;
  if (!violation.positionMm) {
    const source = violation.obj1.geometry || violation.obj2.geometry;
    if (source) {
      if (source.kind === 'segment' && [source.x1, source.y1, source.x2, source.y2].every((value) => Number.isFinite(Number(value)))) {
        violation.positionMm = { x: (Number(source.x1) + Number(source.x2)) / 2, y: (Number(source.y1) + Number(source.y2)) / 2 };
        violation.positionSource = 'segment-midpoint';
      } else if (Number.isFinite(Number(source.x)) && Number.isFinite(Number(source.y))) {
        violation.positionMm = { x: Number(source.x), y: Number(source.y) };
        violation.positionSource = source.kind + '-center';
      }
      if (violation.positionMm) {
        violation.positionMil = { x: violation.positionMm.x * 39.37007874015748, y: violation.positionMm.y * 39.37007874015748 };
      }
    }
  }
}
return {
  ok: true,
  passed: flat.length === 0,
  errorCount: flat.length,
  warningCount: 0,
  byType,
  connectionByNet,
  byDesignator,
  pairs,
  violations,
  groups: (groups || []).map((group) => ({ name: group.name, count: group.count })),
  rawGroups: groups,
};
`.trim()

/** Every PCB pad with its component designator and physical coordinates. */
export const PAD_LIST_SNIPPET = `
const componentIds = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < componentIds.length; index += 40) {
  const batch = await eda.pcb_PrimitiveComponent.get(componentIds.slice(index, index + 40));
  if (Array.isArray(batch)) components.push(...batch);
}
const padIds = await eda.pcb_PrimitivePad.getAllPrimitiveId();
const pads = [];
for (let index = 0; index < padIds.length; index += 60) {
  const batch = await eda.pcb_PrimitivePad.get(padIds.slice(index, index + 60));
  if (Array.isArray(batch)) pads.push(...batch);
}
const byPadKey = new Map();
for (const component of components) {
  const designator = String(component.designator || (component.getState_Designator ? component.getState_Designator() : '') || '');
  const componentId = String((component.getState_PrimitiveId && component.getState_PrimitiveId()) || component.primitiveId || component.id || '');
  for (const pad of (component.pads || [])) {
    const suffix = String(pad.primitiveId || '');
    const key = componentId && suffix ? componentId + suffix : '';
    if (key) byPadKey.set(key, { designator, net: pad.net || null });
  }
}
const lookup = (id) => byPadKey.get(String(id)) || null;
const dimensions = (shape) => {
  if (!Array.isArray(shape)) return { w: null, h: null };
  if (shape[0] === 'CIRCLE' || shape[0] === 'ELLIPSE') {
    return { w: Number(shape[1]) || null, h: Number(shape[2]) || Number(shape[1]) || null };
  }
  return { w: Number(shape[1]) || null, h: Number(shape[2]) || null };
};
const rows = pads.map((pad) => {
  const id = String(pad.getState_PrimitiveId());
  const meta = lookup(id) || {};
  const shape = pad.getState_Pad();
  const size = dimensions(shape);
  return {
    designator: meta.designator || null,
    pin: String(pad.getState_PadNumber() || ''),
    net: pad.getState_Net() || meta.net || null,
    x: pad.getState_X(),
    y: pad.getState_Y(),
    layer: pad.getState_Layer(),
    w: size.w,
    h: size.h,
    shape: Array.isArray(shape) ? shape[0] : null,
  };
});
return { ok: true, count: rows.length, pads: rows };
`.trim()

/** Create a complete polyline for one net in a single round trip. */
export function routeCode({ net, layer, width = null, points = [] } = {}) {
  const safePoints = JSON.stringify(Array.isArray(points) ? points.slice(0, 500) : [])
  const safeWidth = Number.isFinite(Number(width)) && Number(width) > 0 ? Number(width) : netWidthMil(net)
  return `
const net = ${JSON.stringify(String(net || ''))};
const layer = ${Number(layer) || 1};
const width = ${safeWidth};
const points = ${safePoints};
if (!Array.isArray(points) || points.length < 2) {
  return { ok: false, reason: 'POINTS_REQUIRED', message: 'points 至少需要 2 个点' };
}
const ids = [];
let totalLength = 0;
for (let index = 0; index < points.length - 1; index += 1) {
  const start = points[index];
  const end = points[index + 1];
  const x1 = Number(start && start[0]);
  const y1 = Number(start && start[1]);
  const x2 = Number(end && end[0]);
  const y2 = Number(end && end[1]);
  if (![x1, y1, x2, y2].every(Number.isFinite)) {
    return { ok: false, reason: 'INVALID_POINT', index, points };
  }
  if (x1 === x2 && y1 === y2) continue;
  const line = await eda.pcb_PrimitiveLine.create(net, layer, x1, y1, x2, y2, width, false);
  if (!line) return { ok: false, reason: 'LINE_CREATE_FAILED', index, created: ids.length };
  const id = line.getState_PrimitiveId ? line.getState_PrimitiveId() : null;
  if (id) ids.push(id);
  totalLength += Math.hypot(x2 - x1, y2 - y1);
}
return { ok: true, net, layer, width, count: ids.length, ids, totalLength: Math.round(totalLength) };
`.trim()
}

/** Move and/or rotate a placed PCB component by designator. */
export function moveComponentCode({ designator, x, y, rotation } = {}) {
  const safeDesignator = JSON.stringify(String(designator || ''))
  const safeX = Number.isFinite(Number(x)) ? Number(x) : null
  const safeY = Number.isFinite(Number(y)) ? Number(y) : null
  const safeRotation = Number.isFinite(Number(rotation)) ? Number(rotation) : null
  const xLine = safeX === null ? '' : `async.setState_X(${safeX});`
  const yLine = safeY === null ? '' : `async.setState_Y(${safeY});`
  const rotationLine = safeRotation === null ? '' : `async.setState_Rotation(${safeRotation});`
  return `
const designator = ${safeDesignator};
const ids = await eda.pcb_PrimitiveComponent.getAllPrimitiveId();
const components = [];
for (let index = 0; index < ids.length; index += 40) {
  const batch = await eda.pcb_PrimitiveComponent.get(ids.slice(index, index + 40));
  if (Array.isArray(batch)) components.push(...batch);
}
const component = components.find((item) => String(item.getState_Designator ? item.getState_Designator() : item.designator || '') === designator);
if (!component) return { ok: false, reason: 'COMPONENT_NOT_FOUND', designator };
const before = {
  x: component.getState_X ? component.getState_X() : component.x,
  y: component.getState_Y ? component.getState_Y() : component.y,
  rotation: component.getState_Rotation ? component.getState_Rotation() : component.rotation,
};
const async = component.toAsync();
${xLine}
${yLine}
${rotationLine}
await async.done();
const after = {
  x: component.getState_X ? component.getState_X() : component.x,
  y: component.getState_Y ? component.getState_Y() : component.y,
  rotation: component.getState_Rotation ? component.getState_Rotation() : component.rotation,
};
return {
  ok: true,
  designator,
  primitiveId: component.getState_PrimitiveId ? component.getState_PrimitiveId() : null,
  before,
  after,
  changed: { x: ${safeX !== null}, y: ${safeY !== null}, rotation: ${safeRotation !== null} },
};
`.trim()
}

/**
 * Create a copper pour from the real board-outline polygon and rebuild it so the
 * filled region actually exists. EasyEDA does not fill a pour at create() time.
 */
export function zonePourCode({ net, layer, inset = 10 } = {}) {
  const safeNet = JSON.stringify(String(net || 'GND'))
  const safeLayer = Number(layer) || 1
  const safeInset = Number.isFinite(Number(inset)) ? Math.max(0, Number(inset)) : 10
  return `
${APPLY_DIALOG_HELPER}
${PCB_ACTIVE_HELPER}
${BOARD_EDGE_HELPER}
const net = ${safeNet};
const layer = ${safeLayer};
const inset = ${safeInset};
if (switchError) return { ok: false, reason: 'PCB_SWITCH_FAILED', message: switchError };
const frame = await loadBoardFrame();
if (!frame) return { ok: false, reason: 'BOARD_OUTLINE_NOT_FOUND', message: '当前 PCB 没有有效板框线（layer 11）' };

// A board can only hold one pour per net+layer pair. Rebuild it instead of
// creating a duplicate, otherwise EasyEDA rejects the create with a generic
// "invalid copper pour border" error.
const pourIds = await eda.pcb_PrimitivePour.getAllPrimitiveId();
const pours = [];
for (let index = 0; index < pourIds.length; index += 40) {
  const batch = await eda.pcb_PrimitivePour.get(pourIds.slice(index, index + 40));
  if (Array.isArray(batch)) pours.push(...batch);
}
const pouredBefore = await eda.pcb_PrimitivePoured.getAllPrimitiveId();
const pouredSet = new Set(pouredBefore);
const existing = pours.find((pour) => String(pour.getState_Net ? pour.getState_Net() : '').toUpperCase() === String(net).toUpperCase() && Number(pour.getState_Layer ? pour.getState_Layer() : 0) === layer);
if (existing) {
  const primitiveId = existing.getState_PrimitiveId ? existing.getState_PrimitiveId() : null;
  if (primitiveId && pouredSet.has(primitiveId)) {
    return {
      ok: true,
      net,
      layer,
      primitiveId,
      reused: true,
      alreadyFilled: true,
      rebuilt: false,
      pouredCount: pouredBefore.length,
      bounds: frame.bbox,
    };
  }
  let rebuilt = false;
  let rebuildError = null;
  let regionId = null;
  try {
    const region = await existing.rebuildCopperRegion();
    rebuilt = region !== undefined && region !== null;
    regionId = region && region.getState_PrimitiveId ? region.getState_PrimitiveId() : null;
  } catch (error) {
    rebuildError = String((error && error.message) || error);
  }
  const poured = await eda.pcb_PrimitivePoured.getAllPrimitiveId();
  return {
    ok: rebuilt,
    reason: rebuilt ? null : 'POUR_REBUILD_FAILED',
    net,
    layer,
    primitiveId,
    reused: true,
    rebuilt,
    rebuildError,
    regionId,
    pouredCount: poured.length,
    bounds: frame.bbox,
  };
}

const points = frame.points.map((point) => [Number(point[0]), Number(point[1])]).filter((point) => point.every(Number.isFinite));
if (points.length < 3) return { ok: false, reason: 'BOARD_OUTLINE_INVALID', message: '板框闭合点多于 3 个才可铺铜' };
const cx = (frame.bbox.minX + frame.bbox.maxX) / 2;
const cy = (frame.bbox.minY + frame.bbox.maxY) / 2;
const shifted = points.map(([x, y]) => {
  if (!(inset > 0)) return [x, y];
  const dx = cx - x, dy = cy - y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return [x, y];
  const k = Math.min(0.25, inset / length);
  return [x + dx * k, y + dy * k];
});
const source = [shifted[0][0], shifted[0][1]];
for (let index = 1; index < shifted.length; index += 1) source.push('L', shifted[index][0], shifted[index][1]);
const polygon = eda.pcb_MathPolygon.createPolygon(source);
const pour = await eda.pcb_PrimitivePour.create(net, layer, polygon);
if (!pour) return { ok: false, reason: 'POUR_CREATE_FAILED', source };
const primitiveId = pour.getState_PrimitiveId ? pour.getState_PrimitiveId() : null;
let rebuilt = false;
let rebuildError = null;
let regionId = null;
try {
  const region = await pour.rebuildCopperRegion();
  rebuilt = region !== undefined && region !== null;
  regionId = region && region.getState_PrimitiveId ? region.getState_PrimitiveId() : null;
} catch (error) {
  rebuildError = String((error && error.message) || error);
}
const poured = await eda.pcb_PrimitivePoured.getAllPrimitiveId();
return {
  ok: true,
  net,
  layer,
  primitiveId,
  inset,
  reused: false,
  rebuilt,
  rebuildError,
  regionId,
  pouredCount: poured.length,
  points: shifted.length,
  bounds: frame.bbox,
};
`.trim()
}

/**
 * Rebuild one or more existing copper pours so polygon pours become filled
 * copper regions. EasyEDA does not fill a pour at create() time; the filled
 * region is only produced by rebuildCopperRegion().
 * @param {{ pourIds?: string[] }} [options]
 */
export function pourRebuildCode({ pourIds, force = false } = {}) {
  const requested = Array.isArray(pourIds)
    ? pourIds.map((id) => String(id)).filter(Boolean).slice(0, 200)
    : null
  return `
const requested = ${JSON.stringify(requested)};
const ids = requested && requested.length
  ? requested
  : await eda.pcb_PrimitivePour.getAllPrimitiveId();
const pours = [];
for (let index = 0; index < ids.length; index += 40) {
  const batch = await eda.pcb_PrimitivePour.get(ids.slice(index, index + 40));
  if (Array.isArray(batch)) pours.push(...batch);
}
const force = ${force ? 'true' : 'false'};
const pouredBefore = await eda.pcb_PrimitivePoured.getAllPrimitiveId();
const pouredObjects = [];
for (let index = 0; index < pouredBefore.length; index += 60) {
  const batch = await eda.pcb_PrimitivePoured.get(pouredBefore.slice(index, index + 60));
  if (Array.isArray(batch)) pouredObjects.push(...batch);
}
const pouredByPour = new Map();
for (const poured of pouredObjects) {
  const pourId = poured.getState_PourPrimitiveId ? poured.getState_PourPrimitiveId() : null;
  if (!pourId) continue;
  const list = pouredByPour.get(pourId) || [];
  list.push(poured);
  pouredByPour.set(pourId, list);
}
const results = [];
for (const pour of pours) {
  const primitiveId = pour.getState_PrimitiveId ? pour.getState_PrimitiveId() : null;
  const already = primitiveId ? pouredByPour.get(primitiveId) || [] : [];
  let deletedPoured = 0;
  if (already.length && force) {
    try {
      await eda.pcb_PrimitivePoured.delete(already.map((item) => item.getState_PrimitiveId()));
      deletedPoured = already.length;
    } catch (error) {
      results.push({
        primitiveId,
        rebuilt: false,
        deletedPoured: 0,
        error: 'DELETED_POURED_FAILED: ' + String((error && error.message) || error),
        net: pour.getState_Net ? pour.getState_Net() : null,
        layer: pour.getState_Layer ? pour.getState_Layer() : null,
      });
      continue;
    }
  } else if (already.length) {
    results.push({
      primitiveId,
      rebuilt: true,
      alreadyFilled: true,
      net: pour.getState_Net ? pour.getState_Net() : null,
      layer: pour.getState_Layer ? pour.getState_Layer() : null,
    });
    continue;
  }
  try {
    const region = await pour.rebuildCopperRegion();
    results.push({
      primitiveId,
      rebuilt: region !== undefined && region !== null,
      deletedPoured,
      regionId: region && region.getState_PrimitiveId ? region.getState_PrimitiveId() : null,
      pourId: region && region.getState_PourPrimitiveId ? region.getState_PourPrimitiveId() : null,
      net: pour.getState_Net ? pour.getState_Net() : null,
      layer: pour.getState_Layer ? pour.getState_Layer() : null,
    });
  } catch (error) {
    results.push({
      primitiveId,
      rebuilt: false,
      error: String((error && error.message) || error),
      net: pour.getState_Net ? pour.getState_Net() : null,
      layer: pour.getState_Layer ? pour.getState_Layer() : null,
    });
  }
}
const pouredAfter = await eda.pcb_PrimitivePoured.getAllPrimitiveId();
return {
  ok: true,
  pourCount: pours.length,
  pouredBefore: pouredBefore.length,
  pouredAfter: pouredAfter.length,
  deletedPoured: results.reduce((sum, item) => sum + (item.deletedPoured || 0), 0),
  rebuiltCount: results.filter((item) => item.rebuilt).length,
  failedCount: results.filter((item) => !item.rebuilt).length,
  results,
};
`.trim()
}

/**
 * Place many schematic components in one extension round-trip.
 * @param {Array<{deviceUuid:string,libraryUuid?:string,x:number,y:number,rotation?:number,designator?:string}>} items
 */
export function schPlaceBatchCode(items = []) {
  return `
const items = ${JSON.stringify(items)};
const placed = [];
const failed = [];
const defaultLibraryUuid = eda.sch_PrimitiveComponent.defaultLibraryUuid || null;
for (let index = 0; index < items.length; index += 1) {
  const item = items[index] || {};
  const designator = item.designator ? String(item.designator) : null;
  try {
    if (!item.deviceUuid) throw new Error('MISSING_DEVICE_UUID');
    const libraryUuid = item.libraryUuid || defaultLibraryUuid;
    if (!libraryUuid) throw new Error('MISSING_LIBRARY_UUID');
    const component = await eda.sch_PrimitiveComponent.create(
      { libraryUuid, uuid: item.deviceUuid },
      Number(item.x) || 0,
      Number(item.y) || 0,
      '',
      Number(item.rotation) || 0,
      false,
      true,
      true,
    );
    const primitiveId = component && (component.getState_PrimitiveId ? component.getState_PrimitiveId() : component.primitiveId);
    if (!primitiveId) throw new Error('NO_PRIMITIVE_ID');
    if (designator) {
      const [primitive] = await eda.sch_PrimitiveComponent.get([primitiveId]);
      if (!primitive) throw new Error('COMPONENT_READBACK_FAILED');
      const async = primitive.toAsync();
      async.setState_Designator(designator);
      await async.done();
    }
    placed.push({ designator, primitiveId });
  } catch (error) {
    failed.push({ index, designator, error: String((error && error.message) || error) });
  }
}
return { ok: true, total: items.length, placed, failed };
`.trim()
}

/**
 * Draw many schematic wires in one extension round-trip.
 * @param {Array<{points:Array<[number,number]>,net?:string,color?:string,width?:number}>} items
 */
export function schWireBatchCode(items = []) {
  return `
const items = ${JSON.stringify(items)};
const ids = [];
const wires = [];
const failed = [];
for (let index = 0; index < items.length; index += 1) {
  const item = items[index] || {};
  const points = Array.isArray(item.points) ? item.points : [];
  try {
    if (points.length < 2) throw new Error('POINTS_REQUIRED');
    const net = item.net == null ? '' : String(item.net);
    const color = item.color == null ? '' : String(item.color);
    const width = Number(item.width) > 0 ? Number(item.width) : 6;
    const segmentIds = [];
    for (let pointIndex = 0; pointIndex < points.length - 1; pointIndex += 1) {
      const start = points[pointIndex];
      const end = points[pointIndex + 1];
      if (!Array.isArray(start) || !Array.isArray(end)) throw new Error('POINT_INVALID');
      const x1 = Number(start[0]), y1 = Number(start[1]), x2 = Number(end[0]), y2 = Number(end[1]);
      if (![x1, y1, x2, y2].every(Number.isFinite)) throw new Error('POINT_NOT_FINITE');
      const wire = await eda.sch_PrimitiveWire.create([x1, y1, x2, y2], net, color, width, 0);
      const id = wire && (wire.getState_PrimitiveId ? wire.getState_PrimitiveId() : wire.primitiveId);
      if (!id) throw new Error('WIRE_CREATE_FAILED');
      segmentIds.push(id);
    }
    ids.push(...segmentIds);
    wires.push({ index, net, segments: segmentIds.length, ids: segmentIds });
  } catch (error) {
    failed.push({ index, net: item.net || null, error: String((error && error.message) || error) });
  }
}
return { ok: true, total: items.length, created: ids.length, ids, wires, failed };
`.trim()
}

/**
 * Place many schematic net flags or ports in one extension round-trip.
 * @param {Array<{kind:'flag'|'port',type:string,net:string,x:number,y:number,rotation?:number}>} items
 */
export function schLabelBatchCode(items = []) {
  return `
const items = ${JSON.stringify(items)};
const flagTypes = new Set(['Power', 'Ground', 'AnalogGround', 'ProtectGround']);
const portTypes = new Set(['IN', 'OUT', 'BI']);
const ids = [];
const labels = [];
const failed = [];
for (let index = 0; index < items.length; index += 1) {
  const item = items[index] || {};
  try {
    const kind = item.kind === 'port' ? 'port' : 'flag';
    const type = String(item.type || '');
    if (!type) throw new Error('TYPE_REQUIRED');
    if (kind === 'flag' && !flagTypes.has(type)) throw new Error('INVALID_FLAG_TYPE');
    if (kind === 'port' && !portTypes.has(type)) throw new Error('INVALID_PORT_TYPE');
    const net = String(item.net || '');
    if (!net) throw new Error('NET_REQUIRED');
    const x = Number(item.x), y = Number(item.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('POSITION_INVALID');
    const rotation = Number(item.rotation) || 0;
    const result = kind === 'flag'
      ? await eda.sch_PrimitiveComponent.createNetFlag(type, net, x, y, rotation, false)
      : await eda.sch_PrimitiveComponent.createNetPort(type, net, x, y, rotation, false);
    const primitiveId = result && (result.getState_PrimitiveId ? result.getState_PrimitiveId() : result.primitiveId);
    if (!primitiveId) throw new Error('LABEL_CREATE_FAILED');
    ids.push(primitiveId);
    labels.push({ index, kind, type, net, primitiveId });
  } catch (error) {
    failed.push({ index, kind: item.kind || 'flag', type: item.type || null, net: item.net || null, error: String((error && error.message) || error) });
  }
}
return { ok: true, total: items.length, created: ids.length, ids, labels, failed };
`.trim()
}

/**
 * Delete schematic labels/attributes/wires by primitive id. EDA versions
 * disagree on whether delete() takes a scalar or an array and on which
 * module owns a net label, so probe the known primitive modules and call
 * both forms. Returns the exact ids that were actually removed.
 */
export function schLabelDeleteCode(ids = []) {
  return `
const ids = ${JSON.stringify(ids)};
const modules = ['sch_PrimitiveAttribute', 'sch_PrimitiveComponent', 'sch_PrimitiveText', 'sch_PrimitiveWire'];
const deleted = [];
const failed = [];
const attempts = [];
for (const id of ids) {
  let removed = false;
  for (const name of modules) {
    const mod = eda[name];
    if (!mod || typeof mod.delete !== 'function') continue;
    let exists = null;
    if (typeof mod.get === 'function') {
      try {
        const got = await mod.get([id]);
        exists = Array.isArray(got) ? got.length > 0 : !!got;
      } catch (error) { exists = null; }
    }
    if (exists === false) continue;
    let result;
    let error = null;
    try {
      result = await mod.delete([id]);
      if (result === false && typeof mod.delete === 'function') {
        result = await mod.delete(id);
      }
    } catch (e) {
      error = String((e && e.message) || e);
      try { result = await mod.delete(id); error = null; } catch (e2) { error = String((e2 && e2.message) || e2); }
    }
    let stillExists = null;
    if (typeof mod.get === 'function') {
      try {
        const after = await mod.get([id]);
        stillExists = Array.isArray(after) ? after.length > 0 : !!after;
      } catch (e) { stillExists = null; }
    }
    attempts.push({ id, module: name, result: result === undefined ? null : result, error, stillExists });
    if (error === null && stillExists !== true) {
      deleted.push({ id, module: name });
      removed = true;
      break;
    }
  }
  if (!removed) failed.push({ id, error: 'DELETE_FAILED' });
}
return { ok: true, total: ids.length, deleted: deleted.length, ids: deleted.map((item) => item.id), deletedItems: deleted, failed, attempts };
`.trim()
}

/** Thrown when a bridge request cannot reach EasyEDA. */
export class EdaBridgeError extends Error {
  constructor(message, { code = 'EDA_BRIDGE_ERROR', cause } = {}) {
    super(message)
    this.name = 'EdaBridgeError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

export { APPLY_DIALOG_HELPER, PCB_ACTIVE_HELPER }
