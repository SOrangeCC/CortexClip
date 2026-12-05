// Refresh the React terminal inside the standalone page. The landing animation and its model live in index.html.
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const page = new URL('../index.html', import.meta.url)
const source = await readFile(page, 'utf8')
const slot = /(<script id="terminal-document" type="application\/json">)[\s\S]*?(<\/script>)/
if (!slot.test(source)) throw new Error('Missing terminal-document in index.html')

const bundle = await build({
  root,
  build: {
    write: false,
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rollupOptions: {
      input: fileURLToPath(new URL('../src/main.tsx', import.meta.url)),
      output: { format: 'iife', inlineDynamicImports: true },
    },
  },
})
const { output } = Array.isArray(bundle) ? bundle[0] : bundle
const entry = output.find(file => file.type === 'chunk' && file.isEntry)
const styles = output.filter(file => file.type === 'asset' && file.fileName.endsWith('.css'))
if (!entry || !styles.length) throw new Error('Incomplete terminal bundle')

const fontLicense = await readFile(new URL('../node_modules/@fontsource-variable/inter/LICENSE', import.meta.url), 'utf8')
const document = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>CortexClip · 记忆终端</title><script>try{var m=localStorage.getItem("cortexclip-theme");document.documentElement.classList.toggle("dark",m?m==="dark":matchMedia("(prefers-color-scheme: dark)").matches)}catch(e){}</script><style>/* Embedded Inter font license\n${fontLicense}\n*/\n${styles.map(file => file.source).join('\n')}</style></head><body><div id="root"></div><script>${entry.code.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
const payload = JSON.stringify(document).replace(/</g, '\\u003c')
await writeFile(page, source.replace(slot, (_, start, end) => start + payload + end))
