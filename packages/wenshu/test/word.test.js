import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fixture, connect } from './client.js'

test('stdio discovery, illustrated report, tracked cross-run review and refusal paths', async (t) => {
  const { root, client, call, py } = await fixture(t)
  assert.ok(
    (await client.listTools()).tools.some((x) => x.name === 'docx_review'),
  )
  py(`from docx import Document
from PIL import Image
Image.new('RGB',(80,30),'navy').save('logo.png')
d=Document()
p=d.add_paragraph('Invoice due in ')
p.add_run('30').bold=True
p.add_run(' days after receipt.')
d.save('source.docx')`)
  const source = path.join(root, 'source.docx')
  const original = fs.readFileSync(source)
  const report = {
    title: 'Income 经营简报',
    sections: [{ heading: 'Sales', body: '120' }],
    image: 'logo.png',
    contents: true,
    output: 'report.docx',
  }
  assert.equal((await call('docx_create', report)).pictures, 1)
  if (process.env.WENSHU_SOFFICE) {
    await call('office_export', { input: 'report.docx', output: 'report.pdf' })
    const pdf = await call('pdf_read', { input: 'report.pdf', pages: [1] })
    assert.match(pdf.results[0].text, /经营简报/)
    assert.equal(pdf.results[0].text.match(/Sales/g)?.length, 2)
  }
  const review = {
    input: 'source.docx',
    output: 'copy.docx',
    target: '30 days',
    replacement: '45 days',
    comment: 'Confirm',
    author: 'WS',
  }
  const r = await call('docx_review', review)
  assert.deepEqual([r.comments, r.deletions, r.insertions], [1, 1, 1])
  assert.deepEqual(
    (await call('docx_read', { input: 'copy.docx' })).paragraphs,
    ['Invoice due in 45 days after receipt.'],
  )
  py(`from zipfile import ZipFile
from lxml import etree as E
assert b'TOC' in ZipFile('report.docx').read('word/document.xml')
r=E.fromstring(ZipFile('copy.docx').read('word/document.xml'))
assert ''.join(r.xpath('//*[local-name()="delText"]/text()'))=='30 days'`)
  for (const change of [
    { output: 'source.docx' },
    { input: '../other.docx' },
    { output: '../escape.docx' },
    { output: 'bad.docx', target: 'missing' },
  ])
    await assert.rejects(call('docx_review', { ...review, ...change }))
  assert.deepEqual(fs.readFileSync(source), original)
  assert.equal(fs.existsSync(path.join(root, 'bad.docx')), false)
  assert.ok(!fs.readdirSync(root).some((f) => f.startsWith('.wenshu-')))
  const missing = await connect(root, {
    WENSHU_PYTHON: path.join(root, 'absent'),
  })
  try {
    assert.ok(
      (
        await missing.callTool({
          name: 'docx_read',
          arguments: { input: 'copy.docx' },
        })
      ).isError,
    )
  } finally {
    await missing.close()
  }
})
