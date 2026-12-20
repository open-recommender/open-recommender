import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

const root = 'dist/docs'
const site = new URL('https://open-recommender.github.io/open-recommender/')
const guides = [
  '',
  'training/',
  'embedded/',
  'ranking/',
  'sdk/',
  'python/',
  'api/',
  'data/',
  'operations/',
  'troubleshooting/',
  'integration/',
  'results/',
  'project/',
]
const pages = [
  ...guides.flatMap((guide) => [guide + 'index.html', 'ko/' + guide + 'index.html']),
  '404.html',
]
const expected = [
  ...pages,
  'logo.svg',
  'tables.js',
  'openapi.yaml',
  'llms.txt',
  'SKILL.md',
  'sitemap-index.xml',
  'sitemap-0.xml',
  'pagefind/pagefind-entry.json',
  'pagefind/pagefind.js',
  'pagefind/wasm.en.pagefind',
  'pagefind/wasm.unknown.pagefind',
]
const assets = [
  /^_astro\/[\w.-]+\.(css|js|svg)$/u,
  /^_astro\/engine_bg\.[\w-]+\.wasm$/u,
  /^_astro\/posters\.[\w-]+\.webp$/u,
  /^_astro\/fonts\/[\da-f]+\.woff2$/u,
  /^pagefind\/pagefind-(?:component-ui|modular-ui|ui|highlight|worker)\.(css|js)$/u,
  /^pagefind\/pagefind\.(en|ko)_[\da-f]+\.pf_meta$/u,
  /^pagefind\/(?:index\/(en|ko)_[\da-f]+\.pf_index|fragment\/(en|ko)_[\da-f]+\.pf_fragment)$/u,
]
const files = new Set<string>()
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue
  assert.ok(entry.isFile(), 'Only regular files can be published')
  const file = posix.relative(root, join(entry.parentPath, entry.name))
  assert.ok(expected.includes(file) || assets.some((pattern) => pattern.test(file)), file)
  files.add(file)
}
const engines = [...files].filter((file) => file.endsWith('.wasm'))
const [engine] = engines
assert.ok(engine && engines.length === 1)
assert.deepEqual(readFileSync(join(root, engine)), readFileSync('engine/dist/engine_bg.wasm'))
for (const file of expected) assert.ok(files.has(file), file)
for (const lang of ['en', 'ko']) {
  const prefix = (path: string) =>
    [...files].filter((file) => file.startsWith('pagefind/' + path + lang + '_'))
  assert.equal(prefix('fragment/').length, guides.length, lang + ' search pages')
  assert.ok(prefix('index/').length, lang + ' search index')
  assert.equal(prefix('pagefind.').length, 1, lang + ' search metadata')
}
assert.deepEqual(readFileSync(join(root, 'openapi.yaml')), readFileSync('openapi.yaml'))

for (const source of ['site/llms.txt', 'skills/open-recommender/SKILL.md']) {
  const target = join(root, posix.basename(source))
  const text = readFileSync(target, 'utf8')
  assert.equal(text, readFileSync(source, 'utf8'))
  for (const [, link] of text.matchAll(/\]\((https:\/\/open-recommender\.github\.io\/[^)]+)\)/gu)) {
    assert.ok(link && link.startsWith(site.href))
    const path = link.slice(site.href.length)
    assert.ok(files.has(path === '' || path.endsWith('/') ? path + 'index.html' : path), link)
  }
}

// Translated guides must keep the same examples, reference tables and diagrams.
function content(page: string) {
  const html = readFileSync(join(root, page), 'utf8')
  const snippets = [...html.matchAll(/ data-code="([^"]*)"/gu)].map((match) => match[1])
  // Localized prompts share API terms. Executable snippets must match byte for byte.
  if (page === 'index.html' || page === 'ko/index.html') {
    const prompt = snippets.shift()
    for (const term of [
      'OpenRecommender',
      'API_KEY',
      'ADMIN_KEY',
      'film-A',
      'film-B',
      'film-C',
      'u7',
      'u9',
    ]) {
      assert.ok(prompt?.includes(term), page + ' prompt needs ' + term)
    }
  }
  if (page.endsWith('api/index.html')) {
    const prompt = snippets.pop()
    for (const term of ['openapi.yaml', 'POST /v1/events', 'POST /v1/recommendations', 'film-A']) {
      assert.ok(prompt?.includes(term), page + ' prompt needs ' + term)
    }
  }
  if (page.endsWith('troubleshooting/index.html')) {
    assert.ok(snippets.pop()?.includes('OpenRecommender'), page + ' needs a diagnostic prompt')
  }
  return {
    snippets,
    rows: html.match(/<tr[ >]/gu)?.length,
    diagrams: html.match(/<figure class="guide-figure /gu)?.length,
  }
}
for (const guide of guides) {
  const page = guide + 'index.html'
  assert.deepEqual(content('ko/' + page), content(page), page + ' translation')
}

// Check the generated HTML, including navigation and assets added by Starlight.
for (const page of pages) {
  const html = readFileSync(join(root, page), 'utf8')
  const lang = page.startsWith('ko/') ? 'ko' : 'en'
  assert.ok(html.includes('<html lang="' + lang + '"'), page)
  for (const sdk of ['node', 'python', 'rust', 'go', 'java']) {
    assert.ok(html.includes(`data-pick="${sdk}"`), page + ' needs ' + sdk)
    if (page.endsWith('embedded/index.html') || page.endsWith('training/index.html')) {
      const count = html.split(`data-sdk="${sdk}"`).length - 1
      assert.ok(
        count >= (page.endsWith('embedded/index.html') ? 3 : 1),
        page + ' examples for ' + sdk,
      )
    }
  }
  // Each integration guide must include its own optional server setup.
  if (/^(?:ko\/)?(?:api|data|sdk|operations|integration|training)\/index\.html$/u.test(page)) {
    assert.ok(html.includes('data-local-server'), page + ' needs a local server example')
  }
  const current = new URL(page.replace(/index\.html$/u, ''), site)
  for (const [, link] of html.matchAll(/\s(?:href|src)="([^"]+)"/gu)) {
    assert.ok(link)
    const url = new URL(link, current)
    if (url.origin !== site.origin) continue
    assert.ok(url.pathname.startsWith(site.pathname), link)
    // Astro emits a canonical /404/ URL for the static error page.
    if (
      page === '404.html' &&
      ['404/', 'ko/404/'].some((path) => url.href === new URL(path, site).href)
    )
      continue
    const target =
      url.pathname.slice(site.pathname.length) + (url.pathname.endsWith('/') ? 'index.html' : '')
    assert.ok(files.has(target), page + ' links to ' + link)
    if (url.hash) {
      const id = decodeURIComponent(url.hash.slice(1))
      assert.ok(readFileSync(join(root, target), 'utf8').includes('id="' + id + '"'), link)
    }
  }
}
