/**
 * Builds the two client bundles (zero / query) into dist/. Minified production
 * builds so JS size and parse cost match a real deploy.
 */
import { rmSync, writeFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname
rmSync(`${root}dist`, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: [`${root}src/client/zero-app.tsx`, `${root}src/client/query-app.tsx`],
  outdir: `${root}dist`,
  target: 'browser',
  format: 'esm',
  minify: true,
  splitting: false,
  naming: '[name].js',
  define: { 'process.env.NODE_ENV': '"production"' },
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}
// Rename to the bundle names the server shell expects.
const { renameSync } = await import('node:fs')
renameSync(`${root}dist/zero-app.js`, `${root}dist/zero.js`)
renameSync(`${root}dist/query-app.js`, `${root}dist/query.js`)

writeFileSync(
  `${root}dist/app.css`,
  `*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,sans-serif}
.shell{display:flex;height:100vh}.sidebar{width:300px;overflow:auto;border-right:1px solid #ddd}
.sidebar ul{list-style:none;margin:0;padding:4px}.thread-link{display:block;padding:6px 8px;color:#222;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.thread-link.active{background:#eef}.main{flex:1;overflow:auto;padding:16px}.muted{color:#888;padding:8px}
.msg{white-space:pre-wrap;padding:12px;margin:8px 0;border-radius:8px}.msg.user{background:#f3f3f3}`,
)

for (const out of ['zero.js', 'query.js']) {
  const file = Bun.file(`${root}dist/${out}`)
  const gz = Bun.gzipSync(new Uint8Array(await file.arrayBuffer())).length
  console.log(`${out}: ${(file.size / 1024).toFixed(0)} KB (${(gz / 1024).toFixed(0)} KB gzip)`)
}
