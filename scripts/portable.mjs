import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

// Bundle the same browser entry for opening directly from disk, with no fetch at startup.
const result = await build({
  configFile: false,
  base: './',
  plugins: [react(), tailwind()],
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  build: {
    license: { fileName: 'dependencies.LICENSE.txt' },
    write: false,
    assetsInlineLimit: Infinity,
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
})
const output = result.output
const js = output.filter((f) => f.type === 'chunk')
const css = output.filter((f) => f.fileName.endsWith('.css'))
if (js.length !== 1 || css.length !== 1) throw new Error('Unexpected portable bundle')
const template = await readFile('index.html', 'utf8')
let html = template
  .replace(
    '<script type="module" src="/src/main.tsx"></script>',
    () => '<script type="module">' + js[0].code.replace(/<\/script/gi, '<\\/script') + '</script>',
  )
  .replace('</head>', () => '<style>' + css[0].source + '</style></head>')
for (const [file, mime] of [
  ['pin.svg', 'image/svg+xml'],
  ['chest.webp', 'image/webp'],
]) {
  const encoded = (await readFile('public/' + file)).toString('base64')
  html = html.replaceAll('./' + file, 'data:' + mime + ';base64,' + encoded)
}
const licenses =
  (await readFile('public/liquid-glass.LICENSE.txt', 'utf8')) +
  '\n' +
  (await readFile('public/inter.LICENSE.txt', 'utf8'))
const notice = output.find((f) => f.fileName === 'dependencies.LICENSE.txt').source
const credits = (licenses + '\n' + notice).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
html = html.replace('</body>', () => '<template id="licenses">' + credits + '</template></body>')
await mkdir('release', { recursive: true })
await writeFile('release/NextPin.html', html)
console.log('release/NextPin.html')
