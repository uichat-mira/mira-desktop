import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { wenshuSkills, workspace } from './runner.js'
export { runtimeDirectory, checkWenshu, wenshuSkills } from './runner.js'
import { example, guide, nodeRuntime } from './professional.js'

const file = (extensions) =>
  z.string().regex(new RegExp('\\.(' + extensions + ')$'))
const word = file('docx')
const text = z.string().min(1)
const picture = file('png|jpg|jpeg')

export function createWenshuServer({
  root,
  python = process.env.WENSHU_PYTHON || 'python3',
}) {
  const server = new McpServer({ name: 'wenshu-mcp', version: '0.1.0' })
  const run =
    typeof root === 'function'
      ? (name, args, signal) => workspace(root(), python)(name, args, signal)
      : workspace(root, python)
  const closed = new AbortController()
  const close = server.server.onclose
  server.server.onclose = () => {
    closed.abort()
    close?.()
  }
  function tool(name, description, shape, handle = run) {
    server.registerTool(
      name,
      {
        description: shape.output
          ? description + ' Output must be a new relative path. Never overwrite the input.'
          : description,
        inputSchema: z.strictObject(shape),
        annotations: {
          readOnlyHint: !shape.output,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      async (args, extra) => {
        const signal = AbortSignal.any([
          extra.signal,
          closed.signal,
          AbortSignal.timeout(120000),
        ])
        const { image, ...result } = await handle(name, args, signal)
        const content = [{ type: 'text', text: JSON.stringify(result) }]
        if (image)
          content.push({ type: 'image', mimeType: 'image/png', data: image })
        return { content, structuredContent: result }
      },
    )
  }
  const format = z.enum(wenshuSkills.map(skill => skill.format))
  tool('wenshu_runtime',
    'Discover local Python and Node SDKs for professional Office files, editable charts, custom layouts and styling. Use host-authorized script execution only. No installation or execution of user code here.',
    {}, async (name, args, signal) => ({
      node: nodeRuntime(),
      python: await run(name, args, signal),
      usage: 'Use wenshu_guide and wenshu_examples by format. Run a workspace script using the returned executable via authorized host tools. If unavailable, report that limitation.',
    }))
  tool('wenshu_guide', 'Read professional SDK and verification guidance for one document format.',
    { format }, (_, args) => guide(args))
  tool('wenshu_examples', 'Get a runnable workspace script for a styled table, native Excel or PowerPoint chart, or PDF.',
    { format }, (_, args) => example(args))
  tool('wenshu_validate', 'Check structure, recalculated formulas, slide bounds and page rendering without changing the file. Inspect page_preview separately.',
    { input: file('docx|xlsx|pptx|pdf') })
  tool(
    'docx_create',
    'Create a Word report. Each section starts with a heading. Use a new workspace-relative output.',
    {
      output: word,
      title: text,
      sections: z.array(z.object({ heading: text, body: text })).min(1),
      image: picture.optional(),
      contents: z.boolean().optional(),
    },
  )
  tool(
    'docx_review',
    'Comment on a unique phrase in a paragraph and optionally suggest a tracked replacement. Writes a copy.',
    {
      input: word,
      output: word,
      target: text,
      comment: text,
      replacement: text.optional(),
      author: text,
    },
  )
  tool('docx_read', 'Read visible body paragraphs and revision counts.', {
    input: word,
  })
  const book = file('xlsx')
  const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])
  tool(
    'xlsx_create',
    'Create a workbook. Leading = always means a formula. Use cell references like =B2-B3, never labels. Formula results are verified via IronCalc before saving.',
    {
      output: book,
      sheets: z.record(text, z.array(z.array(cell))),
      draft: z.boolean().optional().describe('Only for an explicitly requested uncalculated draft. Omit for delivery.'),
    },
  )
  tool(
    'xlsx_read',
    'Read a bounded A1 range with formulas, cached results and numeric summaries. Lists workbook sheets.',
    {
      input: book,
      sheet: text,
      range: text,
    },
  )
  tool(
    'xlsx_fill',
    'Copy one Excel formula across an A1 range, translating relative references. Preserves untouched OOXML parts.',
    {
      input: book,
      output: book,
      sheet: text,
      range: text,
      formula: z.string().startsWith('='),
    },
  )
  tool(
    'xlsx_recalculate',
    'Run IronCalc and verify formula caches on a new copy. Refuses missing results or errors.',
    {
      input: book,
      output: book,
    },
  )
  const deck = file('pptx')
  tool(
    'pptx_create',
    'Create editable widescreen slides with a shared master and optional brand color.',
    {
      output: deck,
      title: text,
      accent: z
        .string()
        .regex(/^[0-9A-Fa-f]{6}$/)
        .optional(),
      slides: z
        .array(z.object({ heading: text, body: text }))
        .min(1)
        .max(200),
    },
  )
  tool(
    'pptx_replace',
    'Replace one unique text fragment in a slide run while retaining master and unrelated parts.',
    {
      input: deck,
      output: deck,
      slide: z.number().int().positive(),
      target: text,
      replacement: text,
    },
  )
  tool(
    'pptx_read',
    'Inspect slide text, editable objects and off-slide bounds.',
    { input: deck },
  )
  tool(
    'office_export',
    'Render DOCX, XLSX or PPTX to PDF locally with office2pdf.',
    { input: file('pptx|xlsx|docx'), output: file('pdf') },
  )
  tool(
    'page_preview',
    'Render a 1-based document page as a PNG for visual review.',
    {
      input: file('pptx|xlsx|docx|pdf'),
      page: z.number().int().positive(),
      output: file('png'),
    },
  )
  const pdf = file('pdf')
  const pages = z.array(z.number().int().positive()).min(1).max(200)
  tool(
    'pdf_create',
    'Compose a flowing PDF report with a title and paragraphs.',
    {
      output: pdf,
      title: text,
      paragraphs: z.array(text).min(1),
    },
  )
  tool(
    'pdf_read',
    'Extract text, table grids and form fields from selected 1-based PDF pages.',
    { input: pdf, pages },
  )
  tool(
    'pdf_fill',
    'Fill named text fields, preserving editable form controls. Inspect with page_preview.',
    {
      input: pdf,
      output: pdf,
      fields: z
        .record(text, z.string())
        .refine((f) => Object.keys(f).length > 0),
      fontSize: z.number().min(4).max(72).optional(),
    },
  )
  tool('pdf_merge', 'Combine PDFs without colliding field names.', {
    inputs: z.array(pdf).min(2).max(50),
    output: pdf,
  })
  tool('pdf_split', 'Extract selected pages in order to a new PDF.', {
    input: pdf,
    pages,
    output: pdf,
  })
  return server
}
