import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { wenshuSkills, sdk } from './runner.js'

export function nodeRuntime() {
  const PptxGenJS = createRequire(sdk)(sdk)
  return { executable: process.execPath, version: process.version, pptxgenjs: new PptxGenJS().version, sdk }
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
chart.set_categories(Reference(s, min_col=1, min_row=2, max_row=5))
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

export async function guide({ format }) {
  const { file } = wenshuSkills.find(skill => skill.format === format)
  const guidance = await readFile(file, 'utf8')
  return { format, guidance, workflow: 'Follow the included WenShu skill. No additional skill lookup is needed.' }
}
export const example = ({ format }) => ({
  format, runtime: format === 'pptx' ? 'node' : 'python',
  filename: format === 'pptx' ? 'build.cjs' : 'build.py', code: samples[format],
})
