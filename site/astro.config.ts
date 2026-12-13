import react from '@astrojs/react'
import starlight from '@astrojs/starlight'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'astro/config'
import starlightThemeBlack from 'starlight-theme-black'

const pages = process.env['DOCS_ONLY'] === '1'

function guide(name: string, label: string, ko: string) {
  const slug = pages ? name : ['docs', name].filter(Boolean).join('/')
  return { slug, label, translations: { ko } }
}

export default defineConfig({
  ...(pages && {
    site: 'https://open-recommender.github.io',
    base: '/open-recommender',
    trailingSlash: 'always',
  }),
  publicDir: './static',
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: 'OpenRecommender',
      locales: {
        root: { label: 'English', lang: 'en' },
        ko: { label: '한국어', lang: 'ko' },
      },
      logo: { src: './static/logo.svg' },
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
          translations: { ko: '시작하기' },
          items: [
            guide('', 'Quickstart', '빠른 시작'),
            guide('ranking', 'How it works', '추천 원리'),
          ],
        },
        {
          label: 'Integrate',
          translations: { ko: '연동하기' },
          items: [
            guide('sdk', 'TypeScript SDK', 'TypeScript SDK'),
            guide('api', 'API reference', 'API 참조'),
            guide('data', 'Evaluate and import', '평가와 가져오기'),
          ],
        },
        {
          label: 'Self-host',
          translations: { ko: '직접 운영하기' },
          items: [
            guide('operations', 'Operations', '운영과 복구'),
            guide('troubleshooting', 'Troubleshooting', '문제 해결'),
          ],
        },
        ...(pages
          ? []
          : [
              { label: 'Try the demo', translations: { ko: '데모 체험' }, link: '/demo/' },
              {
                label: 'Benchmarks',
                translations: { ko: '벤치마크' },
                link: '/benchmarks/',
              },
            ]),
      ],
    }),
  ],
  vite: { plugins: [tailwindcss()] },
})
