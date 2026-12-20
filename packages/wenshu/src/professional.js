import { createRequire } from 'node:module'
import { sdk } from './runner.js'

export function nodeRuntime() {
  const PptxGenJS = createRequire(sdk)(sdk)
  return { executable: process.execPath, version: process.version, pptxgenjs: new PptxGenJS().version, sdk }
}

const guides = {
  docx: 'Use python-docx Document(path) for existing work. Set styles before adding headings, sections and tables. Keep column widths within page width minus margins. Use add_picture with one dimension to retain aspect ratio. Edit run.text to preserve formatting, or docx_review for tracked changes. Check page breaks and table wrapping.',
  xlsx: 'Use openpyxl Workbook or load_workbook(data_only=False). Separate assumptions from formulas. Use number_format, PatternFill, conditional_formatting and native chart.Reference ranges. Quote sheet names. Never save a data_only workbook over formulas. Save a draft, then xlsx_recalculate to a NEW file, xlsx_read the cached totals and check independently. Validate the recalculated file.',
  pptx: 'For custom slides use PptxGenJS from the absolute SDK path, CommonJS .cjs, LAYOUT_WIDE (13.333 × 7.5 inches). Compose editable addText, addShape, addImage, addTable and addChart. Use fresh options objects. Keep titles clear of chart labels and use contrasting colors. For existing decks use python-pptx Presentation(path), changing individual runs. Check bounds and inspect rendered pages for overlaps.',
  pdf: 'Use ReportLab Platypus for flowing text and tables, Canvas for custom graphics (points, origin bottom left). Register a suitable font for non-Latin text. Use pypdf for pages/forms and pdfplumber for tables. Check page count, text and margins. Preserve editable source for corrections.',
}

const samples = {
  docx: `from docx import Document
from docx.shared import RGBColor
doc = Document()
doc.add_heading("Quarterly review", level=1)
table = doc.add_table(rows=0, cols=2)
table.style = "Table Grid"
for label, value in [("Sales", 120), ("Cost", 80), ("Profit", 40)]:
    a, b = table.add_row().cells
    a.text = label
    run = b.paragraphs[0].add_run(str(value))
    run.bold = True
    run.font.color.rgb = RGBColor.from_string("146C5B")
with open("review.docx", "xb") as output:
    doc.save(output)`,
  xlsx: `from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import PatternFill, Font
w = Workbook()
s = w.active
s.title = "Sales"
s.append(["Quarter", "Sales", "Cost", "Profit"])
for cell in s[1]:
    cell.fill = PatternFill("solid", fgColor="163D58")
    cell.font = Font(color="FFFFFF", bold=True)
for i, revenue in enumerate([120, 165, 190, 215], 2):
    s.append([f"Q{i-1}", revenue, 80, f"=B{i}-C{i}"])
    s[f"D{i}"].number_format = "#,##0.00"
chart = BarChart()
chart.title = "Quarterly profit"
chart.add_data(Reference(s, min_col=4, min_row=2, max_row=5))
s.add_chart(chart, "F2")
with open("draft.xlsx", "xb") as output:
    w.save(output)`,
  pptx: `const PptxGenJS = require(${JSON.stringify(sdk)})
const fs = require('node:fs')
const deck = new PptxGenJS()
deck.layout = 'LAYOUT_WIDE'
const slide = deck.addSlide()
slide.addText('Quarterly revenue', { x: 0.7, y: 0.4, w: 12, h: 0.7, fontSize: 32, color: '163D58', bold: true })
slide.addChart(deck.ChartType.bar, [
  { name: 'Revenue', labels: ['Q1','Q2','Q3','Q4'], values: [120,165,190,215] }
], { x: 0.7, y: 1.5, w: 11.8, h: 5.4, chartColors: ['146C5B'], showValue: true })
deck.write({ outputType: 'nodebuffer' }).then(bytes => fs.writeFileSync('review.pptx', bytes, { flag: 'wx' }))`,
  pdf: `from reportlab.platypus import SimpleDocTemplate, Table, TableStyle
from reportlab.lib import colors
table = Table([["Quarter", "Revenue"], ["Q1", "120"], ["Q2", "165"]], colWidths=[170,120], repeatRows=1)
table.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#163D58")), ("TEXTCOLOR",(0,0),(-1,0),colors.white), ("ALIGN",(1,0),(1,-1),"RIGHT")]))
with open("review.pdf","xb") as output:
    SimpleDocTemplate(output).build([table])`,
}

export const guide = ({ format }) => ({
  format, guidance: guides[format],
  workflow: 'Use wenshu_runtime and wenshu_examples. Run your own script only through authorized host tools in the workspace. Use new names. Check with wenshu_validate, correct the source and rerun before delivery. Inspect page_preview when vision is available. Without image input report visual review as pending, never infer it from structure.',
})
export const example = ({ format }) => ({
  format, runtime: format === 'pptx' ? 'node' : 'python',
  filename: format === 'pptx' ? 'build.cjs' : 'build.py', code: samples[format],
})
