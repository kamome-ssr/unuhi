// Run by Electron from scripts/guide.mjs: lays out guide/pages.cjs, checks it and prints the PDF.
const { app, BrowserWindow } = require('electron')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const root = resolve(__dirname, '..'),
  out = join(root, '.build/guide'),
  json = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'))
app.setPath('userData', join(out, 'print'))
app.dock?.hide()
const measure = `(async () => {
  await document.fonts.ready
  const images = [...document.images]
  await Promise.all(images.map((i) => i.decode().catch(() => 0)))
  return {
    broken: images.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src')),
    over: [...document.querySelectorAll('section')].flatMap((s, i) => {
      const area = s.getBoundingClientRect(), foot = s.querySelector('footer')?.getBoundingClientRect().top ?? area.bottom
      const parts = [...s.querySelectorAll('.right > *, .left > *, .faq > *, .toc > *')].map((e) => e.getBoundingClientRect())
      return parts.some((b) => b.bottom > foot - 8 || b.top < area.top + 60 || b.right > area.right - 30) ? [i + 1] : []
    }),
  }
})()`
app
  .whenReady()
  .then(async () => {
    mkdirSync(out, { recursive: true })
    const prompt = readFileSync(join(root, 'docs/translate-prompt.md'), 'utf8').match(
      /```text\n([\s\S]+?)\n```/,
    )?.[1]
    if (!prompt) throw Error('docs/translate-prompt.md に ```text の部分がありません')
    const { html, count, used } = require('./pages.cjs')({
      rects: json('guide/shots/rects.json'),
      version: json('package.json').version,
      base: pathToFileURL(root + '/').href,
      prompt,
    })
    const file = join(out, 'guide.html')
    writeFileSync(file, html)
    const win = new BrowserWindow({ show: false, width: 1280, height: 720 })
    await win.loadFile(file)
    const { broken, over } = await win.webContents.executeJavaScript(measure)
    if (broken.length) throw Error('画像を読み込めません: ' + broken.join('、'))
    if (over.length)
      throw Error(`文がはみ出しています: ${over.join('、')}ページ。guide/pages.cjs の文を短くしてください。`)
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      generateTaggedPDF: true,
    })
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length
    if (pages !== count) throw Error(`PDF のページ数が違います: ${pages}（正しくは ${count}）`)
    writeFileSync(join(out, 'guide.pdf'), pdf)
    writeFileSync(join(out, 'report.json'), JSON.stringify({ count, used }))
    app.exit(0)
  })
  .catch((e) => {
    console.error(e.message)
    app.exit(1)
  })
