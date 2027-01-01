import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './client.js'

test('PDF reports, editable forms, split, merge, tables and rendering', async (t) => {
  const { call, py } = await fixture(t)
  py(`from reportlab.pdfgen import canvas
from reportlab.platypus import Table
from reportlab.lib import colors
c=canvas.Canvas('form.pdf')
c.drawString(72,760,'Customer')
c.acroForm.textfield(name='customer',x=72,y=716,width=110,height=24,fontSize=14,maxlen=60)
c.showPage()
c.save()
c=canvas.Canvas('table.pdf')
for i in range(2):
 t=Table([['Region','Q'+str(i+1),''],['','Sales','Cost'],['North',120+i,80],['South',50,40]],colWidths=[110]*3,rowHeights=28)
 t.setStyle([('SPAN',(1,0),(2,0)),('SPAN',(0,0),(0,1)),('GRID',(0,0),(-1,-1),1,colors.black)])
 t.wrapOn(c,340,200)
 t.drawOn(c,60,600)
 c.showPage()
c.save()`)
  await call('pdf_create', {
    output: 'report.pdf',
    title: 'Northwind',
    paragraphs: ['Sales 120, cost 80, margin 40.'],
  })
  const fields = { customer: 'Northwind Trading Company' }
  for (const fontSize of [14, 7]) {
    const output = 'form' + fontSize + '.pdf'
    await call('pdf_fill', { input: 'form.pdf', output, fields, fontSize })
    await call('page_preview', {
      input: output,
      page: 1,
      output: output + '.png',
    })
  }
  const merged = await call('pdf_merge', {
    inputs: ['form7.pdf', 'report.pdf'],
    output: 'pack.pdf',
  })
  assert.deepEqual(merged.fields, fields)
  assert.equal(merged.pages, 2)
  await assert.rejects(
    call('pdf_merge', { inputs: ['form7.pdf', 'form.pdf'], output: 'bad.pdf' }),
  )
  await call('pdf_split', { input: 'pack.pdf', pages: [2], output: 'part.pdf' })
  assert.match(
    (await call('pdf_read', { input: 'part.pdf', pages: [1] })).results[0].text,
    /margin 40/,
  )
  const { results } = await call('pdf_read', {
    input: 'table.pdf',
    pages: [1, 2],
  })
  assert.deepEqual(
    results.map((p) => p.tables[0][2][1]),
    ['120', '121'],
  )
  py(
    "from pypdf import PdfReader;assert not PdfReader('form.pdf').get_fields()['customer']['/V']",
  )
})
