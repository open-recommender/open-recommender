import react from '@astrojs/react'
import starlight from '@astrojs/starlight'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'astro/config'
import starlightThemeBlack from 'starlight-theme-black'

const pages = process.env['DOCS_ONLY'] === '1'

function guide(name: string) {
  return pages ? name : 'docs/' + name
}

export default defineConfig({
  ...(pages && {
    site: 'https://open-recommender.github.io',
    base: '/open-recommender',
    trailingSlash: 'always',
  }),
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: 'OpenRecommender',
      logo: { src: './public/logo.svg' },
      favicon: '/logo.svg',
      customCss: ['./src/styles/docs.css'],
      plugins: [starlightThemeBlack({ docs: { showMarkdownActions: false } })],
      expressiveCode: { defaultProps: { wrap: true, overridesByLang: { sh: { frame: 'none' } } } },
      pagefind: pages,
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/open-recommender/open-recommender',
        },
      ],
      sidebar: [
        {
          label: 'Get started',
          items: [
            { label: 'Quickstart', slug: pages ? '' : 'docs' },
            { label: 'How it works', slug: guide('ranking') },
          ],
        },
        {
          label: 'Integrate',
          items: [
            { label: 'TypeScript SDK', slug: guide('sdk') },
            { label: 'API reference', slug: guide('api') },
            { label: 'Evaluate and import', slug: guide('data') },
          ],
        },
        {
          label: 'Self-host',
          items: [
            { label: 'Operations', slug: guide('operations') },
            { label: 'Troubleshooting', slug: guide('troubleshooting') },
          ],
        },
        ...(pages
          ? []
          : [
              { label: 'Try the demo', link: '/demo/' },
              { label: 'Benchmarks', link: '/benchmarks/' },
            ]),
      ],
    }),
  ],
  vite: { plugins: [tailwindcss()] },
})
