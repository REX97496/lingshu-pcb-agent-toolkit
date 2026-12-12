# AGENTS.md — 灵枢 PCB Agent ToolKit

This repository is a **host-neutral** agent toolkit for EasyEDA Pro. It is not a
DSH plugin. Keep it usable from any MCP client and from the CLI.

## Before changing code

1. Read `skills/easyeda-pcb/SKILL.md` for the real EasyEDA workflow.
2. Run `npm test` and `npm run check` before and after changes.
3. Do not add runtime dependencies unless there is no alternative; the package is
   intentionally zero-dependency and Node 20+.

## Architecture boundaries

- `src/tools.js` is the single source of truth for tool names, JSON Schemas and
  handlers. MCP and CLI must import it; do not duplicate handlers.
- `mcp/server.js` only implements transport. It must not contain EDA logic.
- `cli.js` only implements command dispatch and formatting. It must not contain
  EDA logic.
- `lib/bridge/` is the DSH-free bridge core. Keep it free of `@deepseek-ai/*`
  imports and DSH-only concepts.
- `src/result.js` owns truncation, result files, capture files and error text.

## Protocol rules

- MCP stdout is **only** newline-delimited JSON-RPC. Every log must go to stderr.
- Tool errors are returned as `{ content, isError: true }`; do not throw across
  the MCP boundary.
- Every tool must have an object `inputSchema` with `type: "object"`. Avoid
  `$ref`, host-specific keywords and non-standard formats.
- Large results must be bounded to 20k characters and persisted under
  `.easyeda-agent/results/`; screenshots under `.easyeda-agent/captures/`.
- Keep the `initialize` protocol fallback (`2025-03-26`) and basic notifications
  working for older clients.

## Coordinate rules

- PCB coordinates, track width and pad positions are **mil**.
- Schematic coordinates are **0.01 inch / 10 mil**.
- `board_outline` dimensions and `clearanceMm`/`widthMm` parameters are **mm**.
- `eda_route` width is **mil**.
- PCB +Y is up; never flip Y.

## Tool behavior

- `eda_status` must never throw when EasyEDA is closed; it returns a diagnostic
  `bridge`/`probe` payload.
- `eda_drc_summary` must report the real `requiredClearanceMm`; a zero observed
  distance is `distanceMm: null` with `distanceKnown: false`, never `0`.
- Component overlap defaults to 6 mil (0.1524 mm); 10 mil is an explicit
  `clearanceMm: 0.254`. Pad overlap uses the active Pad↔Pad DRC rule; route
  checks resolve Track↔Pad/Track/Track/Via separately; silkscreen stays a
  0.2 mm readability audit.
- `eda_rule_set` remains dry-run unless `apply:true`.
- Never invent a successful placement, route or DRC pass. Report partial
  `failed` arrays and raw errors.

## Tests

- `test/tools.test.mjs`: registry shape, key handlers, capture output.
- `test/mcp.test.mjs`: initialize, tools/list, tools/call, unknown tool,
  notifications and protocol fallback — use a fake service, no EasyEDA.
- `test/cli.test.mjs`: `--version`, `--help`, `tools`, `config`, `skill`.
- Tests must not require a running EasyEDA window or network.
- Keep the suite fast and deterministic; no sleeps where an await works.

## Style

- ESM, 2-space indent, single quotes, no semicolons in existing files.
- Keep comments focused on why, not restating syntax.
- Use `node:fs`, `node:path`, `node:url` imports explicitly.
- Do not edit generated files under `.easyeda-agent/`.
