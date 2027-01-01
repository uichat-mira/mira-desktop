#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createWenshuServer } from './server.js'

async function main() {
  const [root, ...rest] = process.argv.slice(2)
  if (!root || rest.length)
    throw Error('Usage: wenshu-mcp /absolute/authorized/workspace')
  const server = createWenshuServer({ root })
  await server.connect(new StdioServerTransport())
  process.stdin.once('end', () => server.close())
  for (const event of ['SIGTERM', 'SIGINT'])
    process.once(event, () => server.close())
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
