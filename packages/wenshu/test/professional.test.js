import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fixture } from './client.js'

test('host runs SDK examples, validates originals and repairs stale formula caches', async t => {
  const { client, call, root, py } = await fixture(t)
  const tools = (await client.listTools()).tools.filter(t => t.name.startsWith('wenshu_'))
  assert.equal(tools.length, 4)
  assert.ok(tools.every(t => t.annotations.readOnlyHint))
  const env = await call('wenshu_runtime', {})
  assert.ok(env.python.packages.openpyxl && env.node.pptxgenjs)
  const validate = input => call('wenshu_validate', { input })
  for (const format of ['docx', 'xlsx', 'pptx', 'pdf']) {
    const { guidance } = await call('wenshu_guide', { format })
    assert.ok(guidance.includes('name: wenshu-' + format))
    assert.match(guidance, /wenshu_validate/)
    const { runtime, filename, code } = await call('wenshu_examples', { format })
    fs.writeFileSync(path.join(root, filename), code)
    execFileSync(env[runtime].executable, [filename], { cwd: root, timeout: 30000 })
    const input = 'review.' + format
    if (format === 'xlsx') {
      const draft = await validate('draft.xlsx')
      assert.equal(draft.valid, false)
      assert.match(draft.issues[0], /xlsx_recalculate/)
      await call('xlsx_recalculate', { input: 'draft.xlsx', output: input })
    }
    const file = path.join(root, input)
    const before = fs.readFileSync(file)
    const result = await validate(input)
    assert.ok(result.valid && result.pages > 0, JSON.stringify(result))
    assert.deepEqual(fs.readFileSync(file), before)
  }
  py(`from pptx import Presentation
from openpyxl import load_workbook
from docx import Document
assert len(Document('review.docx').tables)==1
s=load_workbook('review.xlsx').active
assert len(s._charts)==1 and s['A1'].font.bold and s['D2'].data_type=='f'
assert load_workbook('review.xlsx',data_only=True).active['D2'].value==40
p=Presentation('review.pptx')
assert any(s.has_chart for s in p.slides[0].shapes)
p.slides[0].shapes[0].left=-914400
p.save('outside.pptx')`)
  assert.match((await validate('outside.pptx')).issues[0], /outside slide/)
  fs.writeFileSync(path.join(root, 'bad.pdf'), 'not a PDF')
  await assert.rejects(validate('bad.pdf'))
  await call('xlsx_create', { sheets: { Data: [['=1/0']] }, draft: true, output: 'error.xlsx' })
  await assert.rejects(validate('error.xlsx'), /#DIV\/0!/)
  await assert.rejects(validate('../escape.pdf'))
  await assert.rejects(call('wenshu_runtime', { command: 'unexpected' }))
  await assert.rejects(call('wenshu_examples', { format: '../escape' }))
})
