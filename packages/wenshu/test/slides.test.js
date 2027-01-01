import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './client.js'

test('editable branded slides, selective edit and visual review', async (t) => {
  const { call, py, client } = await fixture(t)
  const input = 'brand.pptx'
  const slides = ['Product', 'Brand', 'Template'].map((heading) => ({
    heading,
    body: 'Sales 120   /   Cost 80   /   Margin 40',
  }))
  const deck = await call('pptx_create', {
    output: input,
    title: 'Northwind',
    slides,
    accent: '56DDC4',
  })
  assert.equal(deck.slides.length, 3)
  assert.ok(deck.slides.every((s) => s.texts.length >= 2 && !s.outside.length))
  const result = await call('pptx_replace', {
    input,
    output: 'launch.pptx',
    slide: 3,
    target: 'Template',
    replacement: 'Launch',
  })
  assert.equal(result.slides[2].texts[0], 'Launch')
  py(`from zipfile import ZipFile
a,b=ZipFile('brand.pptx'),ZipFile('launch.pptx')
assert a.namelist()==b.namelist()
assert [k for k in a.namelist() if a.read(k)!=b.read(k)]==['ppt/slides/slide3.xml']
assert any(b'Northwind' in b.read(k) for k in b.namelist() if k.startswith('ppt/slideLayouts/'))`)
  assert.equal(
    (
      await call('office_export', {
        input: 'launch.pptx',
        output: 'launch.pdf',
      })
    ).pages,
    3,
  )
  const pdf = await call('pdf_read', { input: 'launch.pdf', pages: [1, 2, 3] })
  for (const [index, heading] of ['Product', 'Brand', 'Launch'].entries()) {
    assert.match(pdf.results[index].text, /Northwind/)
    assert.ok(pdf.results[index].text.includes(heading))
  }
  const preview = await call('page_preview', {
    input: 'launch.pptx', page: 3, output: 'direct.png',
  })
  assert.equal(preview.pages, 3)
  for (const page of [1, 2, 3]) {
    const r = await client.callTool({
      name: 'page_preview',
      arguments: { input: 'launch.pdf', page, output: 'page' + page + '.png' },
    })
    assert.equal(r.content[1]?.type, 'image', r.content[0].text)
  }
})
