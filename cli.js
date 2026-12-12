#!/usr/bin/env node
/**
 * easyeda — CLI fallback for hosts that cannot run an MCP server yet.
 * Every command uses the same tool handlers as the MCP server.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createService } from './src/service.js'
import { buildToolRegistry, GATEWAY_EXTENSION_URL } from './src/tools.js'
import { errorText } from './src/result.js'
import { SERVER_NAME, VERSION } from './src/version.js'

const SERVER_PATH = fileURLToPath(new URL('./mcp/server.js', import.meta.url))

function usage() {
  console.log(`easyeda ${VERSION} — universal EasyEDA agent toolkit

Usage:
  easyeda serve                     Start the MCP stdio server
  easyeda status [--json]           Bridge + EasyEDA project status
  easyeda probe [--json]            Force a fresh project probe
  easyeda doctor                    Status plus gateway/install diagnostics
  easyeda tools [--json]            List tools exposed over MCP
  easyeda call <tool> [json|--file f] [--json]
                                    Call a tool; JSON argument or file
  easyeda exec <code> [--file f]    Execute async JavaScript in EasyEDA
  easyeda config [client]           Print MCP config (claude/cursor/codex/
                                    windsurf/cline/continue)
  easyeda skill [--print]           Print the Agent Skill path/content
  easyeda install-extension         Print the EasyEDA gateway install URL
  easyeda --version | --help

Examples:
  easyeda status
  easyeda tools
  easyeda call eda_lib_search '{"keyword":"AMS1117","limit":5}'
  easyeda call eda_place_by_lcsc '{"lcscId":"C6186","x":100,"y":80}'
  easyeda exec "return await eda.dmt_Project.getCurrentProjectInfo()"`)
}

function parseArgs(argv) {
  const flags = new Set()
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]
    if (value === '--json' || value === '--print' || value === '--help' || value === '-h' || value === '--version' || value === '-v') {
      flags.add(value)
    } else if (value === '--file') {
      const file = argv[i + 1]
      if (!file) throw new Error('--file requires a path')
      flags.add(`file:${file}`)
      i += 1
    } else {
      positional.push(value)
    }
  }
  return { flags, positional }
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2))
}

function printToolResult(result) {
  if (!result) {
    console.log('ok')
    return
  }
  if (Array.isArray(result.mcpContent)) {
    for (const block of result.mcpContent) {
      if (block.type === 'text') console.log(block.text)
      else if (block.type === 'image') console.log(`[image ${block.mimeType}, ${block.data.length} base64 chars]`)
    }
    if (result.value && result.value.path) console.log(`saved: ${result.value.path}`)
    return
  }
  printJson(result.value === undefined ? result : result.value)
}

function configFor(client) {
  const key = String(client || 'claude').toLowerCase()
  const claude = {
    mcpServers: {
      easyeda: { command: 'node', args: [SERVER_PATH] },
    },
  }
  if (key === 'claude' || key === 'cursor' || key === 'windsurf' || key === 'cline') {
    return JSON.stringify(claude, null, 2)
  }
  if (key === 'continue') {
    return `mcpServers:\n  - name: easyeda\n    command: node\n    args:\n      - ${JSON.stringify(SERVER_PATH)}`
  }
  if (key === 'codex') {
    return `[mcp_servers.easyeda]\ncommand = "node"\nargs = [${JSON.stringify(SERVER_PATH)}]`
  }
  throw new Error(`Unknown client: ${client}. Use claude, cursor, windsurf, cline, continue or codex.`)
}

async function main() {
  const argv = process.argv.slice(2)
  const { flags, positional } = parseArgs(argv)
  if (flags.has('--help') || flags.has('-h')) {
    usage()
    return
  }
  if (flags.has('--version') || flags.has('-v')) {
    console.log(VERSION)
    return
  }

  const command = positional[0] || 'help'
  if (command === 'help') {
    usage()
    return
  }
  if (command === 'install-extension') {
    console.log(`Install the EasyEDA Pro run-api-gateway extension:\n${GATEWAY_EXTENSION_URL}\n\nThen open EasyEDA Pro and keep the client window open.`)
    return
  }
  if (command === 'skill') {
    const skillPath = fileURLToPath(new URL('./skills/easyeda-pcb/SKILL.md', import.meta.url))
    if (flags.has('--print')) console.log(readFileSync(skillPath, 'utf8'))
    else console.log(skillPath)
    return
  }
  if (command === 'config') {
    console.log(configFor(positional[1] || 'claude'))
    return
  }

  const service = createService()
  try {
    if (command === 'serve') {
      const { runMcpServer } = await import('./mcp/server.js')
      await runMcpServer({ service, logger: console })
      return
    }

    const tools = buildToolRegistry(service)
    const byName = new Map(tools.map((item) => [item.name, item]))

    if (command === 'tools') {
      if (flags.has('--json')) {
        printJson(tools.map(({ name, title, description }) => ({ name, title, description })))
      } else {
        for (const item of tools) console.log(`${item.name.padEnd(28)} ${item.title}`)
      }
      return
    }

    if (command === 'status' || command === 'probe' || command === 'doctor') {
      const toolName = command === 'probe' ? 'eda_probe' : 'eda_status'
      const result = await byName.get(toolName).handler({})
      if (command === 'doctor' && result && result.bridge) {
        result.doctor = {
          gatewayUrl: GATEWAY_EXTENSION_URL,
          serverPath: SERVER_PATH,
          node: process.version,
          hint: 'Open EasyEDA Pro, install the run-api-gateway extension, then reload it if the bridge is connected but no window appears.',
        }
      }
      printToolResult(result)
      return
    }

    if (command === 'call') {
      const name = positional[1]
      if (!name) throw new Error('call requires a tool name')
      const definition = byName.get(name)
      if (!definition) throw new Error(`Unknown tool: ${name}`)
      let args = {}
      const fileFlag = [...flags].find((flag) => flag.startsWith('file:'))
      if (fileFlag) {
        args = JSON.parse(readFileSync(fileFlag.slice('file:'.length), 'utf8'))
      } else if (positional[2] === '-') {
        args = JSON.parse(await readStdin())
      } else if (positional[2]) {
        args = JSON.parse(positional[2])
      }
      const result = await definition.handler(args)
      printToolResult(result)
      return
    }

    if (command === 'exec') {
      let code = positional.slice(1).join(' ')
      const fileFlag = [...flags].find((flag) => flag.startsWith('file:'))
      if (fileFlag) code = readFileSync(fileFlag.slice('file:'.length), 'utf8')
      if (!code.trim()) throw new Error('exec requires JavaScript code or --file')
      const result = await byName.get('eda_exec').handler({ code })
      printToolResult(result)
      return
    }

    throw new Error(`Unknown command: ${command}. Run "easyeda --help".`)
  } finally {
    try {
      await service.dispose()
    } catch {
      /* best effort */
    }
  }
}

main().catch((error) => {
  console.error(`[${SERVER_NAME}] ${errorText(error)}`)
  process.exitCode = 1
})
