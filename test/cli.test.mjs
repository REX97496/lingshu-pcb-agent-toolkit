import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const CLI = fileURLToPath(new URL('../cli.js', import.meta.url))

async function run(args) {
  const result = await execFileAsync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
  })
  return result.stdout
}

test('--version prints the package version', async () => {
  assert.equal((await run(['--version'])).trim(), '0.1.0')
})

test('--help prints host and coordinate guidance', async () => {
  const output = await run(['--help'])
  assert.match(output, /easyeda 0\.1\.0/)
  assert.match(output, /MCP/)
  assert.match(output, /easyeda call/)
})

test('tools lists the shared registry', async () => {
  const output = await run(['tools'])
  assert.match(output, /eda_status/)
  assert.match(output, /eda_drc_summary/)
  assert.equal(output.trim().split('\n').length, 32)
})

test('tools --json is valid JSON', async () => {
  const rows = JSON.parse(await run(['tools', '--json']))
  assert.equal(rows.length, 32)
  assert.ok(rows.some((row) => row.name === 'eda_route'))
})

test('config claude prints an MCP stdio config', async () => {
  const config = JSON.parse(await run(['config', 'claude']))
  assert.equal(config.mcpServers.easyeda.command, 'node')
  assert.match(config.mcpServers.easyeda.args[0], /mcp[\\/]server\.js$/)
})

test('config codex prints TOML for Codex', async () => {
  const output = await run(['config', 'codex'])
  assert.match(output, /\[mcp_servers\.easyeda\]/)
  assert.match(output, /command = "node"/)
})

test('skill prints the path or the full skill', async () => {
  const path = (await run(['skill'])).trim()
  assert.match(path, /skills[\\/]easyeda-pcb[\\/]SKILL\.md$/)
  const content = await run(['skill', '--print'])
  assert.match(content, /^---/)
  assert.match(content, /name: easyeda-pcb/)
})

test('unknown commands fail with a non-zero exit code', async () => {
  await assert.rejects(
    () => run(['not-a-command']),
    (error) => error.code === 1 && /Unknown command/.test(error.stderr),
  )
})
