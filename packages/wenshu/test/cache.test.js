import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fixture } from './client.js'

test('validation identifies stale caches by sheet and cell and leaves the source intact', async t => {
  const { call, root } = await fixture(t)
  await call('xlsx_create', {
    output: 'before.xlsx',
    sheets: { Sales: [[120]], Summary: [['=Sales!A1-80', '=1>0', '="ok"']] },
  })
  await call('xlsx_fill', {
    input: 'before.xlsx', output: 'changed.xlsx', sheet: 'Sales', range: 'A1', formula: '=150',
  })
  const source = path.join(root, 'changed.xlsx')
  const original = fs.readFileSync(source)
  const report = await call('wenshu_validate', { input: 'changed.xlsx' })
  assert.equal(report.valid, false)
  assert.deepEqual(report.issues.map(issue => issue.split(':')[0]), ['Sales!A1', 'Summary!A1'])
  assert.deepEqual(fs.readFileSync(source), original)
  await call('xlsx_recalculate', { input: 'changed.xlsx', output: 'verified.xlsx' })
  assert.equal((await call('wenshu_validate', { input: 'verified.xlsx' })).valid, true)
})
