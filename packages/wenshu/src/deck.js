import fs from 'node:fs'
import PptxGenJS from './pptx-sdk.cjs'

const { data } = JSON.parse(fs.readFileSync(0, 'utf8'))
const deck = new PptxGenJS()
deck.layout = 'LAYOUT_WIDE'
deck.title = data.title
const accent = data.accent || '56DDC4'
deck.defineSlideMaster({
  title: 'Brand',
  background: { color: '102742' },
  objects: [
    {
      text: {
        text: data.title,
        options: {
          x: 0.85,
          y: 0.65,
          w: 11.7,
          h: 0.6,
          fontSize: 18,
          bold: true,
          color: accent,
          fit: 'shrink',
        },
      },
    },
  ],
  slideNumber: { x: 11.9, y: 6.7, color: accent, fontSize: 14 },
})
for (const { heading, body } of data.slides) {
  const slide = deck.addSlide({ masterName: 'Brand' })
  const box = { x: 0.85, w: 11.6, fit: 'shrink', valign: 'top' }
  slide.addText(heading, {
    ...box,
    y: 1.8,
    h: 1.6,
    fontSize: 42,
    color: 'FFFFFF',
    bold: true,
  })
  slide.addText(body, {
    ...box,
    y: 3.75,
    h: 2.65,
    fontSize: 24,
    color: 'DFEBF7',
  })
}
deck.writeFile({ fileName: data.output }).then(() => console.log('{}'))
