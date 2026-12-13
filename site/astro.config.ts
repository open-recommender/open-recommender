import react from '@astrojs/react'
import starlight from '@astrojs/starlight'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'astro/config'

const pages = process.env['DOCS_ONLY'] === '1'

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
      pagefind: false,
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/open-recommender/open-recommender',
        },
      ],
      sidebar: [
        { label: 'Quickstart', slug: pages ? '' : 'docs' },
        { label: 'API reference', slug: pages ? 'api' : 'docs/api' },
        { label: 'Operations', slug: pages ? 'operations' : 'docs/operations' },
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
