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
  const exported = await call('office_export', { input: 'f.xlsx', output: 'chart.pdf' })
  assert.ok(exported.pages > 1)
  py(`from zipfile import ZipFile
import pypdfium2 as pdf
from itertools import groupby
with ZipFile('f.xlsx') as src:
 assert b'numCache' not in src.read('xl/charts/chart1.xml')
with pdf.PdfDocument('chart.pdf') as doc:
 page=doc[len(doc)-1]
 image=page.render(scale=1).to_pil().convert('RGB')
 # An empty chart frame also produces a valid PDF. Require four filled bars.
 def blue_column(x):
  return sum(b-r>60 for r,g,b in image.crop((x,0,x+1,image.height)).get_flattened_data())>30
 runs=groupby(map(blue_column,range(image.width)))
 assert sum(1 for blue,columns in runs if blue and len(list(columns))>5)==4`)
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
  await assert.rejects(
    call('office_export', { input: 'error.xlsx', output: 'invalid.pdf' }),
    /#DIV\/0!/,
  )
  py("import os; assert not os.path.exists('invalid.pdf')")
  py("import os;assert not os.path.exists('no.xlsx')")
})

test('recomputes changed cross-sheet DCF and NPV without trusting stale caches', async (t) => {
  const { call, py } = await fixture(t)
  const initial = await call('xlsx_create', {
    sheets: {
      收入: [[120], [140]],
      现金流: [["='收入'!A1-80"], ["='收入'!A2-80"]],
      估值: [["='现金流'!A1*1.02/(0.1-0.02)", "=NPV(0.1,'现金流'!A1:A2)", '=1>0', '="#DIV/0!"']],
    },
    output: 'before.xlsx',
  })
  assert.equal(initial.engine, 'IronCalc')
  assert.equal(initial.verified, 6)
  await call('xlsx_fill', {
    input: 'before.xlsx', output: 'changed.xlsx',
    sheet: '收入', range: 'A1', formula: '=150',
  })
  await call('xlsx_recalculate', { input: 'changed.xlsx', output: 'after.xlsx' })
  for (const [input, cash] of [['before.xlsx', 40], ['after.xlsx', 70]]) {
    const { rows, cached } = await call('xlsx_read', { input, sheet: '估值', range: 'A1:D1' })
    assert.equal(rows[0][1], "=NPV(0.1,'现金流'!A1:A2)")
    const [dcf, npv, logical, text] = cached[0]
    assert.ok(Math.abs(dcf - cash * 12.75) < 1e-9)
    assert.ok(Math.abs(npv - (cash / 1.1 + 60 / 1.21)) < 1e-9)
    assert.equal(logical, true)
    assert.equal(text, '#DIV/0!')
  }
  await assert.rejects(call('xlsx_create', {
    sheets: { Bad: [['=1/0']] }, output: 'failed.xlsx',
  }), /#DIV\/0!/)
  py("import os; assert not os.path.exists('failed.xlsx')")
})

test('shared formula references move by row and external formulas never publish', async (t) => {
  const { call, py } = await fixture(t)
  await call('xlsx_create', {
    sheets: { Sales: [[120, 80, '=A1-B1'], [200, 81, '=A2-B2']] },
    draft: true, output: 'base.xlsx',
  })
  py(`from zipfile import ZipFile
from lxml import etree as ET
with ZipFile('base.xlsx') as src, ZipFile('shared.xlsx','w') as dst:
 for key in src.namelist():
  data=src.read(key)
  if key=='xl/worksheets/sheet1.xml':
   root=ET.fromstring(data)
   first,second=root.xpath('//*[local-name()="f"]')
   for node in (first,second):
    node.set('t','shared')
    node.set('si','0')
   first.set('ref','C1:C2')
   second.text=None
   data=ET.tostring(root)
  dst.writestr(key,data)`)
  await call('xlsx_recalculate', { input: 'shared.xlsx', output: 'verified.xlsx' })
  const result = await call('xlsx_read', { input: 'verified.xlsx', sheet: 'Sales', range: 'C1:C2' })
  assert.deepEqual(result.cached, [[40], [119]])
  assert.deepEqual(result.rows, [['=A1-B1'], ['=A2-B2']])
  await assert.rejects(call('xlsx_create', {
    sheets: { Bad: [['=WEBSERVICE("https://example.invalid")']] }, output: 'external.xlsx',
  }), /External formula refused/)
  py("import os; assert not os.path.exists('external.xlsx')")
})
