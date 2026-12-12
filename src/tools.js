/**
 * Universal tool registry. These definitions are transport-neutral: the MCP
 * server and the CLI both execute the same handlers, so the contract cannot
 * drift between hosts.
 *
 * Schema rules: every tool exposes a JSON Schema object. Keep required fields
 * explicit and avoid host-specific extensions so Claude, Cursor, Codex, Cline,
 * Windsurf and Continue can all consume tools/list without translation.
 */
import { GATEWAY_EXTENSION_URL } from '../lib/bridge/protocol.js'
import { saveCapture } from './result.js'

const s = (description, extra = {}) => ({ type: 'string', description, ...extra })
const n = (description, extra = {}) => ({ type: 'number', description, ...extra })
const b = (description) => ({ type: 'boolean', description })
const a = (description, items) => ({ type: 'array', description, items })
const o = (description, properties = {}, required = [], additionalProperties = false) => ({
  type: 'object',
  description,
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties,
})

const DESIGN_ACTIONS = [
  'probe',
  'drc_pcb',
  'drc_sch',
  'auto_route',
  'auto_layout',
  'import_changes',
  'apply_changes',
  'set_designator',
  'zoom_board',
  'create_pcb',
  'open_document',
  'board_outline',
  'preview_png',
  'api_introspect',
]

const LOCATION = o('A designator/pin or absolute PCB coordinate.', {
  designator: s('Component designator, e.g. U2.'),
  pin: s('Pin number/name, e.g. 1 or A3.'),
  x: n('PCB X in mil.'),
  y: n('PCB Y in mil.'),
  layer: n('Copper layer: 1 top, 2 bottom.', { enum: [1, 2] }),
})

const SCH_ITEM = o('Schematic placement item.', {
  deviceUuid: s('Library device UUID.'),
  libraryUuid: s('Optional library UUID; omit for the system library.'),
  x: n('Schematic X in 0.01 inch (10 mil).'),
  y: n('Schematic Y in 0.01 inch (10 mil).'),
  rotation: n('Rotation in degrees.'),
  designator: s('Optional designator, e.g. R1.'),
}, ['deviceUuid', 'x', 'y'])

const WIRE_ITEM = o('Schematic wire item.', {
  points: a('Polyline points [[x,y],...] in schematic units.', a('Point [x, y].', n('Coordinate.'))),
  net: s('Optional net name.'),
  color: s('Optional color.'),
  width: n('Line width.'),
}, ['points'])

const LABEL_ITEM = o('Schematic net label item.', {
  kind: s('flag or port.', { enum: ['flag', 'port'] }),
  type: s('Power/Ground/AnalogGround/ProtectGround for flags; IN/OUT/BI for ports.'),
  net: s('Net name.'),
  x: n('Schematic X.'),
  y: n('Schematic Y.'),
  rotation: n('Rotation in degrees.'),
}, ['kind', 'type', 'net', 'x', 'y'])

function tool(name, title, description, inputSchema, handler) {
  return { name, title, description, inputSchema, handler }
}

/** @param {import('./service.js').EdaBridgeService} service */
export function buildToolRegistry(service) {
  return [
    tool(
      'eda_status',
      'EasyEDA bridge status',
      'Read the bridge/health state, connected EasyEDA windows, current project/document and gateway URL. Call this first; it is safe when EasyEDA is closed.',
      o('No parameters.', {}),
      async () => {
        const bridge = await service.health()
        let probe
        try {
          probe = await service.probe(false)
        } catch (error) {
          probe = { ok: false, reason: 'probe-failed', message: (error && error.message) || String(error) }
        }
        return {
          ok: Boolean(probe && probe.ok) || Boolean(bridge && bridge.edaConnected),
          bridge,
          probe,
          gatewayUrl: GATEWAY_EXTENSION_URL,
        }
      },
    ),

    tool(
      'eda_probe',
      'Probe EasyEDA project',
      'Force a fresh probe of the active project, document, board and document type. Use it after switching schematics/PCBs.',
      o('No parameters.', {}),
      async () => service.probe(true),
    ),

    tool(
      'eda_exec',
      'Execute JavaScript in EasyEDA',
      'Escape hatch: execute async JavaScript inside the EasyEDA Pro extension runtime. The code must use `return` to return JSON-serialisable data. Prefer typed tools for normal work.',
      o('Execution request.', {
        code: s('Async JavaScript body. Must return a JSON-serialisable value.'),
        windowId: s('Optional EasyEDA window id.'),
        timeoutMs: n('Timeout in ms; default 30000, max 920000.'),
      }, ['code']),
      async (args) => service.execute(args.code, { windowId: args.windowId, timeoutMs: args.timeoutMs }),
    ),

    tool(
      'eda_design',
      'High-level EasyEDA design action',
      'Run a validated high-level action: probe, DRC, auto-route/layout, import changes, board outline, create PCB, open document, preview PNG or API introspection. Use eda_exec only when no action covers the job.',
      o('Design action.', {
        action: s('Action name.', { enum: DESIGN_ACTIONS }),
        params: o('Action-specific parameters (board_outline: widthMm/heightMm; open_document: uuid; preview_png: width; etc.).', {}, [], true),
        windowId: s('Optional EasyEDA window id.'),
      }, ['action']),
      async (args) => service.runDesign(args.action, {
        ...(args.params || {}),
        ...(args.windowId ? { windowId: args.windowId } : {}),
      }),
    ),

    tool(
      'eda_lib_search',
      'Search JLC/LCSC library',
      'Search the JLC/LCSC component library and return LCSC part numbers, device names, symbol/footprint names and UUIDs. Search before placing parts.',
      o('Library search.', {
        keyword: s('Part name or keyword, e.g. AMS1117 or ESP32-S3.'),
        libraryUuid: s('Optional library UUID.'),
        limit: n('Max results, 1-30; default 10.', { minimum: 1, maximum: 30 }),
      }, ['keyword']),
      async (args) => service.libSearch(args.keyword, { libraryUuid: args.libraryUuid, limit: args.limit }),
    ),

    tool(
      'eda_place_by_lcsc',
      'Place part by LCSC id',
      'Place a schematic component by its LCSC part number (e.g. C6186). Coordinates are schematic units: 0.01 inch / 10 mil.',
      o('Placement request.', {
        lcscId: s('LCSC part number, e.g. C6186.'),
        x: n('Schematic X; default 0.'),
        y: n('Schematic Y; default 0.'),
        rotation: n('Rotation in degrees; default 0.'),
        subPartName: s('Optional sub-part name for multi-part devices.'),
      }, ['lcscId']),
      async (args) => service.placeByLcsc(args),
    ),

    tool(
      'eda_sch_place_batch',
      'Batch place schematic parts',
      'Place many schematic components in one round trip. Coordinates are 0.01 inch / 10 mil.',
      o('Batch placement.', {
        items: a('Placement items.', SCH_ITEM),
      }, ['items']),
      async (args) => service.schPlaceBatch(args.items || []),
    ),

    tool(
      'eda_sch_wire_batch',
      'Batch draw schematic wires',
      'Draw many schematic wires in one round trip. Coordinates are 0.01 inch / 10 mil.',
      o('Batch wires.', {
        items: a('Wire items.', WIRE_ITEM),
      }, ['items']),
      async (args) => service.schWireBatch(args.items || []),
    ),

    tool(
      'eda_sch_label_batch',
      'Batch place schematic labels',
      'Place many net flags/ports in one round trip. Coordinates are 0.01 inch / 10 mil.',
      o('Batch labels.', {
        items: a('Label items.', LABEL_ITEM),
      }, ['items']),
      async (args) => service.schLabelBatch(args.items || []),
    ),

    tool(
      'eda_sch_check',
      'Check or tidy schematic labels',
      'Inspect schematic readability (unnamed labels, label direction, overlapping attributes). apply=true moves/rotates labels; default is report-only.',
      o('Schematic check.', {
        apply: b('Apply tidy-up changes; default false.'),
        spacing: n('Label separation in schematic units; default 24.'),
        rotate: b('Rotate labels back to horizontal; default true.'),
      }),
      async (args) => service.schCheck(args),
    ),

    tool(
      'eda_netlist_check',
      'Export schematic netlist',
      'Export net -> pad rows, missing/duplicate designators, single-pin nets and component counts. Run before importing changes into the PCB.',
      o('No parameters.', {}),
      async () => service.netlistCheck(),
    ),

    tool(
      'eda_pad_list',
      'List PCB pads',
      'Return every PCB pad with designator, pin, net, layer, coordinates and size. Use for coordinate-driven placement or routing.',
      o('No parameters.', {}),
      async () => service.padList(),
    ),

    tool(
      'eda_move',
      'Move a PCB component',
      'Move and/or rotate a PCB component by designator. Coordinates are PCB mil; rotation is degrees. Verify the result with eda_pad_list or eda_capture_view.',
      o('Move request.', {
        designator: s('Component designator, e.g. U2.'),
        x: n('New PCB X in mil.'),
        y: n('New PCB Y in mil.'),
        rotation: n('New rotation in degrees.'),
      }, ['designator']),
      async (args) => service.moveComponent(args),
    ),

    tool(
      'eda_drc_summary',
      'PCB DRC summary',
      'Run PCB DRC and return compact violations: counts, rule/layer, explanation, required clearance, object 1/2 designator+pin+geometry. A zero observed distance is reported as null, never as 0.',
      o('No parameters.', {}),
      async () => service.drcSummary(),
    ),

    tool(
      'eda_route_check',
      'Audit PCB routing',
      'Check board-edge violations, foreign-net pad/via/trace overlaps, dangling/open trace ends, angles and widths. Clearance is resolved per element pair from the active DRC Safe Spacing matrix.',
      o('Route audit.', {
        clearanceMm: n('Optional global override; omit to use per-element DRC values.'),
        minStubMm: n('Short dangling-stub threshold in mm; default 0.2.'),
        limit: n('Max violations; default 200.'),
      }),
      async (args) => service.routeCheck(args),
    ),

    tool(
      'eda_component_overlap',
      'Audit component overlaps',
      'Find overlapping or too-close PCB component bodies. Default threshold is 6 mil (0.1524 mm); pass 0.254 for 10 mil. Suggested moves are included.',
      o('Component overlap audit.', {
        clearanceMm: n('Optional threshold in mm; default 6 mil.'),
        includeNear: b('Include pairs closer than the threshold; default true.'),
        limit: n('Max pairs; default 100.'),
      }),
      async (args) => service.componentOverlap(args),
    ),

    tool(
      'eda_pad_overlap',
      'Audit pad overlaps',
      'Find overlapping or too-close pads. The default threshold comes from the active DRC Pad-to-Pad safe-spacing rule; clearanceMm overrides it.',
      o('Pad overlap audit.', {
        clearanceMm: n('Optional threshold in mm.'),
        includeNear: b('Include near pairs; default true.'),
        limit: n('Max pairs; default 100.'),
      }),
      async (args) => service.padOverlap(args),
    ),

    tool(
      'eda_silkscreen_overlap',
      'Audit silkscreen overlaps',
      'Find overlapping or too-close silkscreen text/lines. Default threshold is 0.2 mm; this is a readability check, not electrical DRC.',
      o('Silkscreen overlap audit.', {
        clearanceMm: n('Optional threshold in mm; default 0.2.'),
        includeNear: b('Include near pairs; default true.'),
        limit: n('Max pairs; default 100.'),
      }),
      async (args) => service.silkscreenOverlap(args),
    ),

    tool(
      'eda_route_path',
      'Plan a PCB route',
      'Plan a clearance-aware route between two pads or coordinates without drawing it. Returns 0/45/90-degree segments, vias and length. Review the result, then call eda_route with the chosen points.',
      o('Route planning request.', {
        net: s('Net name.'),
        from: LOCATION,
        to: LOCATION,
        layers: a('Allowed copper layers; default [1,2].', n('Layer.')),
        width: n('Track width in mil; default follows the net class.'),
        clearanceMm: n('Obstacle clearance in mm; default 0.2.'),
        viaCost: n('Layer-change cost multiplier; default 10.'),
        stepMil: n('A* grid step in mil; default 25.'),
        maxNodes: n('Search node budget; default 200000.'),
      }, ['net', 'from', 'to']),
      async (args) => service.routePath(args),
    ),

    tool(
      'eda_route',
      'Draw a PCB route',
      'Draw a complete copper polyline on one layer. Coordinates are PCB mil. Use eda_route_path first; then run eda_route_check and eda_drc_summary.',
      o('Route request.', {
        net: s('Net name.'),
        points: a('Polyline points [[x,y],...] in mil.', a('Point [x, y].', n('Coordinate.'))),
        layer: n('Copper layer: 1 top, 2 bottom.', { enum: [1, 2] }),
        width: n('Track width in mil.'),
      }, ['net', 'points']),
      async (args) => service.route(args),
    ),

    tool(
      'eda_zone_pour',
      'Create or rebuild copper pour',
      'Create/reuse a copper pour for a net and layer on the real board outline, then rebuild the filled region. GND typically needs one call per copper layer.',
      o('Copper pour request.', {
        net: s('Net name; default GND.'),
        layer: n('Copper layer: 1 top, 2 bottom.', { enum: [1, 2] }),
        inset: n('Inset from board outline in mil; default 10.'),
      }, ['layer']),
      async (args) => service.zonePour(args),
    ),

    tool(
      'eda_pour_rebuild',
      'Rebuild existing copper pours',
      'Rebuild existing pour borders into filled copper regions. Already-filled pours are skipped unless force=true.',
      o('Pour rebuild request.', {
        pourIds: a('Optional pour primitive ids; omit for all pours.', s('Pour id.')),
        force: b('Delete existing filled regions before rebuilding; default false.'),
      }),
      async (args) => service.pourRebuild(args),
    ),

    tool(
      'eda_route_replace',
      'Replace same-net tracks in a region',
      'Draw a new same-net polyline first, then delete old same-net tracks in the region. Atomic rollback is attempted if deletion fails.',
      o('Route replace request.', {
        net: s('Net name.'),
        points: a('New polyline points [[x,y],...] in mil.', a('Point [x, y].', n('Coordinate.'))),
        layer: n('Copper layer: 1 top, 2 bottom.', { enum: [1, 2] }),
        width: n('New track width in mil.'),
        region: o('Optional replacement region {x1,y1,x2,y2} in mil.', {
          x1: n('Left X.'), y1: n('Bottom Y.'), x2: n('Right X.'), y2: n('Top Y.'),
        }),
      }, ['net', 'points']),
      async (args) => service.routeReplace(args),
    ),

    tool(
      'eda_snapshot',
      'Snapshot copper tracks/vias',
      'Save all copper tracks and vias to a host-side snapshot before risky routing edits. Board outline, components and pours are not included.',
      o('No parameters.', {}),
      async () => {
        const result = await service.snapshot()
        return {
          ...result,
          snapshot: {
            tracks: Array.isArray(result && result.tracks) ? result.tracks : [],
            vias: Array.isArray(result && result.vias) ? result.vias : [],
          },
        }
      },
    ),

    tool(
      'eda_restore',
      'Restore copper tracks/vias',
      'Replace current tracks and vias with a snapshot returned by eda_snapshot. Board outline/components/pours are untouched. Pass the full snapshot object, not just its id.',
      o('Restore request.', {
        snapshot: o('Full snapshot object returned by eda_snapshot.', {}, [], true),
      }, ['snapshot']),
      async (args) => service.restore(args.snapshot),
    ),

    tool(
      'eda_capture_view',
      'Capture EasyEDA viewport',
      'Capture the current EasyEDA viewport as an image. Use it after placement/routing to verify the visual result; the tool result includes image content and a saved PNG path.',
      o('No parameters.', {}),
      async () => {
        const shot = await service.captureView()
        const path = saveCapture(shot.buffer, shot.mime)
        return {
          mcpContent: [
            { type: 'image', data: shot.buffer.toString('base64'), mimeType: shot.mime },
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                mime: shot.mime,
                width: shot.width,
                height: shot.height,
                bytes: shot.buffer.length,
                path,
              }, null, 2),
            },
          ],
          value: { ok: true, mime: shot.mime, width: shot.width, height: shot.height, bytes: shot.buffer.length, path },
        }
      },
    ),

    tool(
      'eda_rule_check',
      'Run design-rule audit',
      'Run the broader PCB or schematic design-rule audit (overlap, board edge, copper pour, long/non-45-degree tracks, dangling pins). This complements DRC.',
      o('Rule audit.', {
        target: s('pcb or sch; default pcb.', { enum: ['pcb', 'sch'] }),
        applyNoConnect: b('For sch: mark dangling pins as not connected; default false.'),
      }),
      async (args) => service.ruleCheck(args),
    ),

    tool(
      'eda_rule_config',
      'Read DRC rule configuration',
      'Read the active PCB DRC safe-spacing tables and net-specific rules. Use it to understand the real thresholds before changing them.',
      o('Rule config.', {
        raw: b('Return the full raw configuration; default false.'),
      }),
      async (args) => service.ruleConfig(args),
    ),

    tool(
      'eda_rule_set',
      'Set track clearance rules',
      'Adjust track-to-* clearance in the active PCB DRC safe-spacing tables. Dry-run by default; apply=true writes the configuration. Snapshot or review before applying.',
      o('Rule update.', {
        clearanceMm: n('Target clearance in mm; must be > 0.'),
        apply: b('Write the configuration; default false (dry-run).'),
      }, ['clearanceMm']),
      async (args) => service.ruleSet(args),
    ),

    tool(
      'eda_sch_group',
      'Draw schematic group frame',
      'Draw a titled frame around a group of schematic components (power, MCU, connector, etc.). Use designators or an explicit region.',
      o('Group frame.', {
        title: s('Frame title, e.g. Power.'),
        designators: a('Component designators to enclose.', s('Designator.')),
        region: o('Explicit schematic rectangle {x,y,width,height}.', {
          x: n('X.'), y: n('Y.'), width: n('Width.'), height: n('Height.'),
        }),
        padding: n('Padding in schematic units; default 40.'),
        fontSize: n('Title font size; default 12.'),
      }, ['title']),
      async (args) => service.schGroup(args),
    ),

    tool(
      'eda_sch_label_delete',
      'Delete schematic labels',
      'Delete schematic net labels/attributes/tracks by primitive id. Use for cleanup after a batch operation.',
      o('Delete labels.', {
        ids: a('Primitive ids to delete.', s('Primitive id.')),
      }, ['ids']),
      async (args) => service.schLabelDelete(args.ids || []),
    ),

    tool(
      'eda_modal_dialog',
      'Inspect blocking dialog',
      'Best-effort DOM check for a blocking EasyEDA dialog. Never throws; useful when an operation appears stuck.',
      o('No parameters.', {}),
      async () => service.modalDialog(),
    ),
  ]
}

export { DESIGN_ACTIONS, GATEWAY_EXTENSION_URL }
