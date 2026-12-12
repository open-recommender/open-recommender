import react from '@astrojs/react'
import starlight from '@astrojs/starlight'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'astro/config'

export default defineConfig({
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
        { label: 'Quickstart', slug: 'docs' },
        { label: 'API reference', slug: 'docs/api' },
        { label: 'Try the demo', link: '/demo/' },
        { label: 'Benchmarks', link: '/benchmarks/' },
      ],
    }),
  ],
  vite: { plugins: [tailwindcss()] },
})
