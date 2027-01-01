import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

export async function connect(root, env = {}) {
  const client = new Client({ name: 'wenshu-test', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.env.WENSHU_TEST_NODE || process.execPath,
      args: [process.env.WENSHU_TEST_ENTRY || fileURLToPath(new URL('../src/bin.js', import.meta.url)), root],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([k]) => k.startsWith('WENSHU_')),
        ),
        ...env,
      },
    }),
  )
  return client
}

export async function fixture(t) {
  const base = path.resolve(
    process.env.WENSHU_TEST_DIR || '../../.test-artifact/wenshu',
  )
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'case-'))
  const client = await connect(root)
  t.after(async () => {
    await client.close()
    if (!process.env.WENSHU_KEEP)
      fs.rmSync(root, { recursive: true, force: true })
  })
  const call = async (name, args) => {
    const response = await client.callTool({ name, arguments: args })
    assert.ok(!response.isError, response.content[0].text)
    return response.structuredContent
  }
  function py(code) {
    execFileSync(process.env.WENSHU_PYTHON || 'python3', ['-I', '-c', code], {
      cwd: root,
    })
  }
  return { root, client, call, py }
}
