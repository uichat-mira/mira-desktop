import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './client.js'

test('1000 formulas, preserved chart, DCF and real recalculation', async (t) => {
  const { call, py } = await fixture(t)
  py(`from openpyxl import Workbook
from openpyxl.chart import BarChart,Reference
w=Workbook()
s=w.active
s.title='Sales'
for i in range(1000): s.append([120+i,80+i])
x=w.create_sheet('Chart')
c=BarChart()
c.add_data(Reference(s,min_row=1,max_row=4,min_col=1))
x.add_chart(c,'A1')
x['C1']='=Sales!C1'
w.save('base.xlsx')`)
  const r = await call('xlsx_fill', {
    input: 'base.xlsx',
    output: 'f.xlsx',
    sheet: 'Sales',
    range: 'C1:C1000',
    formula: '=A1-B1',
  })
  assert.equal(r.cells, 1000)
  const sheets = {
    PL: [[120, 80, '=A1-B1']],
    CF: [['=PL!C1-10']],
    BS: [['=CF!A1+10-PL!C1']],
    DCF: [['=CF!A1*1.02/(0.1-0.02)']],
  }
  await call('xlsx_create', { sheets, output: 'model.xlsx', draft: true })
  await assert.rejects(
    call('xlsx_read', {
      input: 'f.xlsx',
      sheet: 'Sales',
      range: 'A1:XFD1048576',
    }),
  )
  py(`from zipfile import ZipFile
with ZipFile('base.xlsx') as a, ZipFile('f.xlsx') as b:
 assert [k for k in a.namelist() if a.read(k)!=b.read(k)]==['xl/worksheets/sheet1.xml']`)
  if (!process.env.WENSHU_SOFFICE)
    return t.diagnostic('LibreOffice checks require WENSHU_SOFFICE')
  assert.equal(
    (
      await call('xlsx_recalculate', {
        input: 'f.xlsx',
        output: 'checked.xlsx',
      })
    ).verified,
    1001,
  )
  py(`from openpyxl import load_workbook
a=load_workbook('checked.xlsx')
b=load_workbook('checked.xlsx',data_only=True)
assert len(a['Chart']._charts)==1 and b['Chart']['C1'].value==40
assert all(a['Sales'][f'C{i}'].value==f'=A{i}-B{i}' and b['Sales'][f'C{i}'].value==40 for i in range(1,1001))`)
  assert.equal(
    (
      await call('xlsx_read', {
        input: 'checked.xlsx',
        sheet: 'Sales',
        range: 'C1:C1000',
      })
    ).numericSum,
    40000,
  )
  assert.equal(
    (
      await call('xlsx_recalculate', {
        input: 'model.xlsx',
        output: 'DCF.xlsx',
      })
    ).verified,
    4,
  )
  const read = async (sheet) =>
    (await call('xlsx_read', { input: 'DCF.xlsx', sheet, range: 'A1' }))
      .cached[0][0]
  assert.equal(await read('DCF'), 382.5)
  assert.equal(await read('BS'), 0)
  const verified=await call('xlsx_create',{output:'delivery.xlsx',sheets:{Sales:[[120,80,'=A1-B1']]}})
  assert.equal(verified.verified,1)
  assert.equal((await call('xlsx_read',{input:'delivery.xlsx',sheet:'Sales',range:'C1'})).cached[0][0],40)
  await assert.rejects(call('xlsx_create',{output:'invalid.xlsx',sheets:{Notes:[['=收入-成本']]}}))
  py("import os;assert not os.path.exists('invalid.xlsx')")
  await call('xlsx_create', {
    sheets: { Bad: [['=1/0']] },
    output: 'error.xlsx',
    draft: true,
  })
  await assert.rejects(
    call('xlsx_recalculate', { input: 'error.xlsx', output: 'no.xlsx' }),
  )
  py("import os;assert not os.path.exists('no.xlsx')")
})
