// Dev helper: paste into DevTools (or load with ?mock) to exercise every scene kind
// without an AI key.  Usage: mock('chart'), mock('ideas') …, mockTopics(4) or mockAll().
window.MOCK_SCENES = {
  chart: { kind: 'chart', title: 'Revenue Growth', type: 'bar', unit: '$M', series: [{ label: '2022', value: 2 }, { label: '2023', value: 3.5 }, { label: '2024', value: 6 }], note: 'Tripled in two years' },
  line: { kind: 'chart', title: 'Monthly Active Users', type: 'line', unit: 'k', series: [{ label: 'Jan', value: 12 }, { label: 'Feb', value: 15 }, { label: 'Mar', value: 14 }, { label: 'Apr', value: 22 }, { label: 'May', value: 31 }] },
  share: { kind: 'chart', title: 'Where Traffic Comes From', type: 'share', unit: '%', series: [{ label: 'Mobile', value: 60 }, { label: 'Desktop', value: 30 }, { label: 'Tablet', value: 10 }] },
  calc: { kind: 'calculation', title: '200 Shares of Apple', question: 'What is the position worth?', variables: [{ name: 'shares', label: 'Shares', value: 200, format: 'integer' }, { name: 'price', label: 'AAPL price', value: 231.4, format: 'currency' }, { name: 'cost', label: 'Bought at', value: 120, format: 'currency' }], steps: [{ label: 'Cost basis', expr: 'shares * cost', format: 'currency' }, { label: 'Gain', expr: 'shares * (price - cost)', format: 'currency' }, { label: 'Position value', expr: 'shares * price', format: 'currency' }], result: 'Position value' },
  market: { kind: 'market', title: 'Bitcoin', symbol: 'BTC', range: '1mo' },
  ideas: { kind: 'ideas', title: 'Faster Onboarding', topic: 'Cutting onboarding time', ideas: [{ title: 'Guided checklist', note: 'Five steps, visible progress, skippable' }, { title: 'Demo workspace', note: 'Pre-filled sample data to explore safely' }, { title: 'Invite-a-teammate nudge', note: 'Collaboration early drives retention', suggested: true }], prior_art: [{ name: 'Notion templates', note: 'Start from a filled page, not a blank one' }, { name: 'Duolingo placement test', note: 'Skip what you already know' }], image_prompt: 'A winding path straightened into a single bright line' },
  cmp: { kind: 'comparison', title: 'iPhone vs Pixel', items: ['iPhone 17', 'Pixel 10'], rows: [{ label: 'Price', values: ['$799', '$699'] }, { label: 'Chip', values: ['A19', 'Tensor G5'] }, { label: 'Display', values: ['6.3"', '6.3"'] }], bars: { label: 'Battery life', unit: 'h', values: [22, 24] } },
  tl: { kind: 'timeline', title: 'Road to the Moon', events: [{ when: '1957', what: 'Sputnik reaches orbit' }, { when: '1961', what: 'Gagarin orbits Earth' }, { when: '1965', what: 'First spacewalk' }, { when: '1968', what: 'Apollo 8 circles the Moon' }, { when: '1969', what: 'Apollo 11 lands' }] },
  concept: { kind: 'concept', title: 'Photosynthesis', wiki: 'Photosynthesis', kicker: 'Biology', summary: 'Plants turn sunlight, water and carbon dioxide into sugar, releasing oxygen as a by-product.', points: ['Happens in chloroplasts', 'Driven by chlorophyll absorbing light', 'Source of nearly all the oxygen we breathe'] },
  stmt: { kind: 'statement', title: 'The best interface is the one the audience never notices.', attribution: 'Speaker' },
  gallery: { kind: 'gallery', title: 'Northern Lights', query: 'aurora borealis' },
  place: { kind: 'place', title: 'Lisbon', wiki: 'Lisbon', facts: [{ label: 'Country', value: 'Portugal' }, { label: 'Founded', value: '~1200 BC' }] },
  weather: { kind: 'weather', title: 'Weather in Tokyo', location: 'Tokyo, Japan', focus: 'now' },
};
// Several topics from one sentence, the way the director returns them.
window.MOCK_TOPICS = [
  { trigger: "Singapore's", scene: { kind: 'place', title: 'Singapore', wiki: 'Singapore', kicker: 'City-state · Southeast Asia', facts: [{ label: 'Land area', value: '735 km²' }] } },
  { trigger: 'politics', scene: { kind: 'concept', title: 'Parliamentary Republic', kicker: 'System of government', summary: 'A Westminster-style system: voters elect Parliament, the majority party forms the government, and the Prime Minister leads it.', points: ['Prime Minister heads the government', 'President is head of state', 'Parliament is elected every five years'] } },
  { trigger: 'PAP', scene: { kind: 'chart', title: "People's Action Party", type: 'share', unit: 'seats', series: [{ label: 'PAP', value: 87 }, { label: "Workers' Party", value: 10 }], note: 'Seats won at GE2025' } },
  { trigger: 'lowest corruption rates', scene: { kind: 'statement', title: 'One of the least corrupt countries in the world.' } },
];
window.mockTopics = (n = 4) => window.app._onDecision({ action: 'show', topics: structuredClone(window.MOCK_TOPICS.slice(0, n)) });
window.mock = (k, action = 'show') => window.app._onDecision({ action, trigger: '', scene: structuredClone(window.MOCK_SCENES[k]) });
window.mockAll = async (ms = 2500) => { for (const k of Object.keys(window.MOCK_SCENES)) { window.mock(k); await new Promise(r => setTimeout(r, ms)); } };
