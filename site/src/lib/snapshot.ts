import type { DemoData, Video } from './demo.ts'

// Display labels only. Ranking sees the original external IDs.
const labels: Record<string, string> = {
  IT·기기: 'Tech',
  MOBA: 'Arena games',
  TV드라마: 'TV drama',
  가족: 'Family',
  가족극: 'Family drama',
  건강: 'Health',
  게임: 'Gaming',
  격투스포츠: 'Martial arts',
  경제: 'Economics',
  공예: 'Crafts',
  과학: 'Science',
  과학·법: 'Science & law',
  관계: 'Relationships',
  교육: 'Education',
  구기종목: 'Ball sports',
  국방: 'Defense',
  그림: 'Drawing',
  기타: 'Other',
  노래: 'Singing',
  농촌: 'Country life',
  댄스: 'Dance',
  도시극: 'City drama',
  독서: 'Reading',
  맛집: 'Dining',
  메이크업: 'Makeup',
  반려동물: 'Pets',
  배틀로얄: 'Battle royale',
  별자리: 'Astrology',
  뷰티: 'Beauty',
  사진: 'Photography',
  사회: 'Society',
  상황극: 'Sketches',
  샌드박스: 'Sandbox games',
  생활뉴스: 'Local news',
  서예: 'Calligraphy',
  셀카: 'Selfies',
  숏드라마: 'Short drama',
  슈팅게임: 'Shooter games',
  스타일링: 'Styling',
  스포츠: 'Sports',
  시사: 'Current affairs',
  애니·만화: 'Comics',
  애니메이션: 'Animation',
  액션RPG: 'Action RPG',
  야외요리: 'Outdoor cooking',
  여행: 'Travel',
  여행지: 'Destinations',
  여행팁: 'Travel tips',
  역사: 'History',
  연예: 'Entertainment',
  연예소식: 'Showbiz',
  영화: 'Film',
  영화·방송: 'Film & TV',
  예술: 'Art',
  요리법: 'Cooking',
  육아: 'Parenting',
  음식: 'Food',
  음식기록: 'Food diaries',
  음악: 'Music',
  음악리뷰: 'Music reviews',
  이색영상: 'Curiosities',
  인문: 'Humanities',
  인물: 'People',
  일러스트: 'Illustration',
  일상: 'Daily life',
  자동차: 'Cars',
  전자기기: 'Electronics',
  집·인테리어: 'Home design',
  차고르기: 'Car reviews',
  춤연습: 'Dance practice',
  코미디: 'Comedy',
  코믹더빙: 'Dubbing',
  테마사진: 'Portraits',
  패션: 'Fashion',
  피트니스: 'Fitness',
  학교극: 'School drama',
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid snapshot')
  return Object.fromEntries(Object.entries(value))
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Missing snapshot data')
  return value
}

function finite(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid number')
  return value
}

function parseVideo(value: unknown, ko: boolean): Video {
  const [id, topic, seconds, count] = list(value)
  if (finite(count) < 5) throw new Error('Insufficient watches for a demo video')
  if (typeof topic !== 'string' || !Object.hasOwn(labels, topic))
    throw new Error('Unknown video category')
  return {
    id: String(finite(id)),
    title: ko ? topic : (labels[topic] ?? 'Other'),
    seconds: finite(seconds),
  }
}

export function readSnapshot(value: unknown, ko = false): DemoData {
  const snapshot = record(value)
  const metadata = record(snapshot['meta'])
  const rows = record(snapshot['rows'])
  const catalog = new Map<string, Video>()
  const index = new Map<number, string>()
  for (const number of list(snapshot['order']).map(finite)) {
    const item = parseVideo(metadata[number], ko)
    catalog.set(item.id, item)
    index.set(number, item.id)
  }

  const links: DemoData['links'] = new Map()
  for (const [key, id] of index) {
    const edges = list(rows[key] ?? []).map((raw) => {
      const [to, score, viewers] = list(raw)
      const target = index.get(finite(to))
      if (!target || finite(viewers) < 5) throw new Error('Invalid demo link')
      return { target, score: finite(score), viewers: finite(viewers) }
    })
    if (edges.length) links.set(id, edges)
  }
  const kernels = record(snapshot['kernels'])
  const weights = Array.from({ length: 21 }, (_, i) => (i ? list(kernels[i]).map(finite) : []))
  const starters = ['3273', '3310', '4650', '6504', '3000', '4631', '4108', '140'].filter((id) =>
    links.has(id),
  )
  return { catalog, links, weights, starters }
}
