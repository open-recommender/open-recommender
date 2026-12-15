import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'site/dist'
const origin = new URL(process.env['SITE_URL'] ?? 'http://localhost:4321').origin
const sitemap = readFileSync(join(root, 'sitemap-index.xml'), 'utf8')
assert.ok(sitemap.includes(`<loc>${origin}/sitemap-0.xml</loc>`), 'Unexpected sitemap origin')
assert.ok(!existsSync(join(root, 'demo.json')), 'Research data in public build')

const modules = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) =>
  file.endsWith('.wasm'),
)
const [modulePath] = modules
assert.ok(modulePath && modules.length === 1, 'Expected one recommendation engine')
assert.ok(
  readFileSync(join(root, modulePath)).equals(readFileSync('engine/dist/engine_bg.wasm')),
  'The demo engine differs from the server build',
)

for (const [lang, prefix] of [
  ['en', '/'],
  ['ko', '/ko/'],
] as const) {
  for (const route of ['', 'demo/', 'benchmarks/', 'docs/']) {
    const page = prefix + route
    const html = readFileSync(join(root, page, 'index.html'), 'utf8')
    assert.ok(html.includes('<html lang="' + lang + '"'), page)
    for (const [, path] of html.matchAll(/<a [^>]*href="(\/[^"#?]*)"/gu)) {
      assert.ok(path)
      assert.ok(existsSync(join(root, path, 'index.html')), page + ' links to ' + path)
    }
  }
}
