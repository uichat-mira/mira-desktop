import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { workspace } from './runner.js'

const file = extensions => z.string().regex(new RegExp('\\.(' + extensions + ')$'))
const word = file('docx')
const text = z.string().min(1)
const picture = file('png|jpg|jpeg')

export function createWenshuServer({root, python = process.env.WENSHU_PYTHON || 'python3'}) {
  const server = new McpServer({name:'wenshu-mcp', version:'0.1.0'})
  const run = workspace(root, python)
  const closed = new AbortController()
  const close = server.server.onclose
  server.server.onclose = () => { closed.abort(); close?.() }
  function tool(name,description,shape) {
    server.registerTool(name, {description, inputSchema:z.strictObject(shape)}, async (args,extra) => {
      const signal = AbortSignal.any([extra.signal, closed.signal, AbortSignal.timeout(120000)])
      const result = await run(name,args,signal)
      const content = [{type:'text',text:JSON.stringify(result)}]
      return {content,structuredContent:result}
    })
  }
  tool('docx_create','Create a Word report. Each section starts with a heading. Use a new workspace-relative output.',{
    output:word, title:text, sections:z.array(z.object({heading:text,body:text})).min(1),
    image:picture.optional(), contents:z.boolean().optional()
  })
  tool('docx_review','Comment on a unique phrase in a paragraph and optionally suggest a tracked replacement. Writes a copy.',{
    input:word,output:word,target:text,comment:text,replacement:text.optional(),author:text
  })
  tool('docx_read','Read visible body paragraphs and revision counts.',{input:word})
  const book=file('xlsx')
  const cell=z.union([z.string(),z.number(),z.boolean(),z.null()])
  tool('xlsx_create','Create worksheets from rows of values and Excel formulas starting with =. Recalculate separately.',{
    output:book,sheets:z.record(text,z.array(z.array(cell)))
  })
  tool('xlsx_read','Read a bounded A1 range with formulas, cached results and numeric summaries. Lists workbook sheets.',{
    input:book,sheet:text,range:text
  })
  tool('xlsx_fill','Copy one Excel formula across an A1 range, translating relative references. Preserves untouched OOXML parts.',{
    input:book,output:book,sheet:text,range:text,formula:z.string().startsWith('=')
  })
  tool('xlsx_recalculate','Run LibreOffice and verify formula caches on a new copy. Refuses missing results or errors.',{
    input:book,output:book
  })
  return server
}
