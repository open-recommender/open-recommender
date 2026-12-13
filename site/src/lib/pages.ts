export function getStaticPaths() {
  return [{ params: { lang: undefined } }, { params: { lang: 'ko' } }]
}
