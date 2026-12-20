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
  site: pages
    ? 'https://open-recommender.github.io'
    : (process.env['SITE_URL'] ?? 'http://localhost:4321'),
  ...(pages && {
    base: '/open-recommender',
    trailingSlash: 'always',
  }),
  publicDir: './static',
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: 'OpenRecommender',
      components: { Search: './src/SdkSearch.astro' },
      head: [
        {
          tag: 'script',
          attrs: { type: 'module', src: pages ? '/open-recommender/tables.js' : '/tables.js' },
        },
      ],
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
            guide('training', 'Train a model', '모델 학습하기'),
            guide('embedded', 'Embedded SDK', '내장형 SDK'),
            guide('python', 'Python examples', 'Python 예제'),
            guide('ranking', 'How it works', '추천 원리'),
          ],
        },
        {
          label: 'Integrate',
          translations: { ko: '연동하기' },
          items: [
            guide('sdk', 'TypeScript SDK', 'TypeScript SDK'),
            guide('integration', 'Build an Up next row', '다음 영상 목록 만들기'),
            guide('api', 'API reference', 'API 참조'),
          ],
        },
        {
          label: 'Evaluate',
          translations: { ko: '추천 품질 확인하기' },
          items: [
            guide('results', 'Benchmarks', '벤치마크'),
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
        {
          label: 'Project',
          translations: { ko: '프로젝트' },
          items: [guide('project', 'Releases and contributing', '릴리스와 기여')],
        },
      ],
    }),
  ],
  vite: { plugins: [tailwindcss()] },
})
