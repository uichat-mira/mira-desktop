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

test('renders text category labels but rejects labels mixed into numeric series', async t => {
  const { call, py, root } = await fixture(t)
  py(`from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
w = Workbook()
s = w.active
s.append(["1月", 12])
s.append(["2月", 15])
chart = BarChart()
chart.add_data(Reference(s, min_col=2, min_row=1, max_row=2))
chart.set_categories(Reference(s, min_col=1, min_row=1, max_row=2))
s.add_chart(chart, "C1")
w.save("months.xlsx")
s["B2"] = "bad label"
w.save("bad-series.xlsx")`)
  const source = path.join(root, 'months.xlsx')
  const before = fs.readFileSync(source)
  assert.equal((await call('wenshu_validate', {input:'months.xlsx'})).valid, true)
  await call('office_export', {input:'months.xlsx', output:'months.pdf'})
  assert.deepEqual(fs.readFileSync(source), before)
  await assert.rejects(call('wenshu_validate', {input:'bad-series.xlsx'}), /series .*contains text/)
})
