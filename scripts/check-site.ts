import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'site/dist'
assert.ok(!existsSync(join(root, 'demo.json')), 'Research data in public build')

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
