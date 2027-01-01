import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createWenshuServer } from '../src/server.js'
import { fixture } from './client.js'

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('workspace did not settle')
}

test('same embedded surface, closed schema, workspace boundaries, cancellation and shutdown', async (t) => {
  const { root, client } = await fixture(t)
  const server = createWenshuServer({ root })
  const embedded = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), embedded.connect(b)])
  assert.deepEqual(
    JSON.parse(JSON.stringify((await embedded.listTools()).tools)),
    (await client.listTools()).tools,
  )
  await embedded.close()
  const args = { output: 'cancel.xlsx', sheets: { Data: [[1]] } }
  const request = (changes) => ({
    name: 'xlsx_create',
    arguments: { ...args, ...changes },
  })
  assert.ok((await client.callTool(request({ command: 'unexpected' }))).isError)
  fs.symlinkSync(path.dirname(root), path.join(root, 'link'), 'junction')
  assert.ok(
    (await client.callTool(request({ output: 'link/escape.xlsx' }))).isError,
  )
  const busy = () => fs.readdirSync(root).some((f) => f.startsWith('.wenshu-'))
  for (const close of [false, true]) {
    const controller = new AbortController()
    const rejected = assert.rejects(
      client.callTool(
        request({ sheets: { Data: Array(20000).fill([1, 2, 3]) } }),
        undefined,
        { signal: controller.signal },
      ),
    )
    await until(busy)
    if (close) await client.close()
    else controller.abort()
    await rejected
    await until(() => !busy())
    assert.ok(!fs.existsSync(path.join(root, args.output)))
  }
})
