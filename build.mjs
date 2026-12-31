import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { exportCsv, exportJson, exportPrint, sampleReport } from './report.mjs'

const input = name => readFile(new URL(name, import.meta.url), 'utf8')
const output = new URL('./dist/', import.meta.url)
const modules = ['base', 'analysis', 'checkout', 'report', 'app']
const sources = await Promise.all(modules.map(name => input(name + '.mjs')))
const script = sources.map(source => source.replace(/^import \{[^\n]+\} from '\.\/\w+\.mjs'\n/gm, '').replace(/^export /gm, '')).join('\n')
const style = await input('style.css')
const hash = content => createHash('sha256').update(content).digest('base64')
if (/<\/script/i.test(script) || /<\/style/i.test(style) || /^(import|export) /m.test(script)) {
  throw new Error('Cannot inline the supplied source safely.')
}
const html = (await input('shell.html'))
  .replace('__SCRIPT_HASH__', hash(script))
  .replace('__STYLE_HASH__', hash(style))
  .replace('__STYLE__', () => style)
  .replace('__APP__', () => script)
const example = sampleReport(Date.parse('2026-12-30T00:00:00Z') / 1000)
await mkdir(output, { recursive: true })
const files = {
  'Tillday.html': html,
  'sample.csv': exportCsv(example),
  'sample.html': exportPrint(example),
  'sample.json': exportJson(example)
}
const sums = []
for (const [name, content] of Object.entries(files)) {
  await writeFile(new URL(name, output), content)
  sums.push(createHash('sha256').update(content).digest('hex') + '  ' + name)
}
await writeFile(new URL('SHA256SUMS', output), sums.join('\n') + '\n')
console.log(sums.join('\n'))
