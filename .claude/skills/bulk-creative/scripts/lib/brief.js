'use strict';
// Heuristic brief parser + variation-axis generator.
// Used when no hand-written --axes file is supplied. Claude normally writes
// the axes JSON itself (better copy); this keeps the CLI usable standalone.

const AWARENESS = [
  ['most-aware', /\bmost[\s-]?aware\b/i],
  ['product-aware', /\bproduct[\s-]?aware\b/i],
  ['solution-aware', /\bsolution[\s-]?aware\b/i],
  ['problem-aware', /\bproblem[\s-]?aware\b/i],
  ['unaware', /\bunaware\b/i],
];

const OFFER_RE = /(\d+\s*%\s*(off|discount)?|\$\s*\d+\s*off|free\s+(shipping|trial|gift|sample)|bogo|buy\s+one\s+get\s+one|save\s+\$?\d+%?|\d+\s*for\s*\d+)/i;
const AUDIENCE_RE = /\b(women|woman|female|men|male|moms?|mothers?|dads?|fathers?|parents|gen\s?z|millennials|boomers|seniors|students|teens|professionals|founders|owners|athletes|runners|gamers|\d{2}\s*[-–+]\s*\d{0,2}|aged?\s+\d+)\b/i;
const TONE_WORDS = ['luxury', 'premium', 'playful', 'bold', 'minimal', 'clinical', 'friendly', 'urgent', 'calm', 'fun', 'natural', 'scientific', 'edgy', 'warm'];

// keyword -> { benefit, pain, proof }
const CATEGORY = [
  [/collagen/i, { benefit: 'firmer, glowing skin', pain: 'fine lines and dull skin', outcome: 'skin that bounces back' }],
  [/protein|whey/i, { benefit: 'faster recovery', pain: 'sore muscles and slow progress', outcome: 'stronger every week' }],
  [/sleep|melatonin|magnesium/i, { benefit: 'deeper sleep', pain: 'restless nights', outcome: 'waking up rested' }],
  [/serum|skincare|cream|moistur/i, { benefit: 'visibly smoother skin', pain: 'dry, tired-looking skin', outcome: 'a natural glow' }],
  [/coffee|energy/i, { benefit: 'clean, steady energy', pain: 'the 3pm crash', outcome: 'focus that lasts' }],
  [/hair/i, { benefit: 'thicker, shinier hair', pain: 'thinning hair', outcome: 'hair you love again' }],
  [/probiotic|gut|digest/i, { benefit: 'a calmer gut', pain: 'bloating', outcome: 'feeling light all day' }],
  [/vitamin|supplement|multi/i, { benefit: 'daily vitality', pain: 'feeling run-down', outcome: 'more energy every day' }],
];

function titleCase(s) {
  return s.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1));
}

function parseBrief(brief) {
  const raw = String(brief || '').trim();
  const segments = raw.split(/[,;|\n]+/).map((s) => s.trim()).filter(Boolean);
  const out = {
    raw,
    product: null,
    key_benefit: null,
    pain_point: null,
    outcome: null,
    offer: null,
    audience: null,
    awareness: 'problem-aware',
    tone: [],
    extra: [],
  };

  for (const [level, re] of AWARENESS) {
    if (re.test(raw)) { out.awareness = level; break; }
  }
  out.tone = TONE_WORDS.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(raw));

  for (const seg of segments) {
    const isAwareness = AWARENESS.some(([, re]) => re.test(seg)) && seg.split(/\s+/).length <= 3;
    if (isAwareness) continue;
    if (!out.offer && OFFER_RE.test(seg)) { out.offer = seg; continue; }
    if (!out.audience && AUDIENCE_RE.test(seg)) { out.audience = seg; continue; }
    if (TONE_WORDS.some((t) => seg.toLowerCase() === t)) continue;
    if (!out.product) { out.product = seg; continue; }
    out.extra.push(seg);
  }
  if (!out.product) out.product = 'Our product';

  const cat = (CATEGORY.find(([re]) => re.test(out.product)) || [null, {
    benefit: 'real results you can feel', pain: 'settling for less', outcome: 'a better everyday',
  }])[1];
  // Extra segments like "for joint pain" override the category guess.
  const benefitSeg = out.extra.find((s) => /\b(for|helps?|boosts?|reduces?|improves?)\b/i.test(s));
  out.key_benefit = benefitSeg || cat.benefit;
  out.pain_point = cat.pain;
  out.outcome = cat.outcome;
  return out;
}

function shortOffer(offer) {
  if (!offer) return null;
  const pct = offer.match(/(\d+)\s*%/);
  if (pct) return `${pct[1]}% Off`;
  const usd = offer.match(/\$\s*(\d+)/);
  if (usd) return `$${usd[1]} Off`;
  return titleCase(offer);
}

function audienceLabel(aud) {
  if (!aud) return null;
  let a = aud.replace(/\bfemale\b/i, 'women').replace(/\bmale\b/i, 'men');
  a = a.replace(/(\d{2})\s*[-–]\s*(\d{2})/, '$1–$2');
  return a;
}

function slug(s) {
  return String(s).toLowerCase().replace(/%/g, 'pct').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'x';
}

function buildHeadlines(b) {
  const prod = titleCase(b.product.replace(/^(a|an|the)\s+/i, ''));
  const offer = shortOffer(b.offer);
  const aud = audienceLabel(b.audience);
  const who = aud ? aud.replace(/\b(\d)/, 'aged $1') : 'people';
  const H = [];
  H.push({ type: 'problem', text: `Tired of ${b.pain_point}?`, sub: `${prod} helps you get ${b.key_benefit} — from the inside out.` });
  H.push({ type: 'problem', text: `It's not your routine. It's ${b.pain_point.split(' and ')[0]}.`, sub: `Fix the cause with ${prod}.` });
  H.push({ type: 'benefit', text: `${titleCase(b.key_benefit)}, made simple`, sub: `One daily habit. ${titleCase(b.outcome)}.` });
  H.push({ type: 'benefit', text: `Hello, ${b.outcome}`, sub: `${prod} delivers ${b.key_benefit} in weeks, not months.` });
  // Proof lines stay non-numeric: the brief gives no verified counts or ratings.
  H.push({ type: 'social-proof', text: `The ${prod.toLowerCase()} ${aud || 'customers'} reorder`, sub: `See why ${who} are switching to ${prod}.` });
  H.push({ type: 'social-proof', text: `"I wish I'd started sooner"`, sub: `What real ${aud ? aud.split(' ')[0] : 'customers'} say after 30 days.` });
  if (offer) {
    H.push({ type: 'offer', text: `${offer} ${prod} — today only`, sub: `Start your ${b.key_benefit} journey for less.` });
    H.push({ type: 'offer', text: `Your first order: ${offer}`, sub: `Risk-free. Cancel anytime.` });
  }
  H.push({ type: 'curiosity', text: `The 1 habit behind ${b.outcome}`, sub: `(Hint: it's not another cream.)` });
  H.push({ type: 'curiosity', text: `Why ${who} are quietly switching`, sub: `What they know about ${b.key_benefit}.` });

  // Awareness decides ordering + count: colder audiences get problem/curiosity first.
  const order = {
    unaware: ['curiosity', 'problem', 'benefit', 'social-proof', 'offer'],
    'problem-aware': ['problem', 'benefit', 'social-proof', 'curiosity', 'offer'],
    'solution-aware': ['benefit', 'social-proof', 'problem', 'offer', 'curiosity'],
    'product-aware': ['social-proof', 'offer', 'benefit', 'problem', 'curiosity'],
    'most-aware': ['offer', 'social-proof', 'benefit', 'curiosity', 'problem'],
  }[b.awareness];
  return H.sort((a, z) => order.indexOf(a.type) - order.indexOf(z.type));
}

function buildCtas(b) {
  const offer = shortOffer(b.offer);
  const ctas = [];
  if (offer) ctas.push(`Get ${offer}`);
  ctas.push('Shop Now');
  if (/free|trial/i.test(b.offer || '')) ctas.push('Try Free');
  if (['unaware', 'problem-aware'].includes(b.awareness)) ctas.push('Learn More');
  ctas.push('Start Today');
  return [...new Set(ctas)].slice(0, 5);
}

// Palettes: bg + accent (CTA button). Chosen for contrast with auto text color.
const PALETTES = {
  default: [
    { name: 'blush', bg: '#F6E1DA', accent: '#B23A48' },
    { name: 'cream', bg: '#FBF5EA', accent: '#1F3A5F' },
    { name: 'sage', bg: '#DDE7DA', accent: '#2F5D50' },
    { name: 'plum', bg: '#3B1F3A', accent: '#F2B880' },
    { name: 'ink', bg: '#14213D', accent: '#FCA311' },
  ],
  luxury: [
    { name: 'onyx', bg: '#111111', accent: '#C9A227' },
    { name: 'champagne', bg: '#F3E9DC', accent: '#5E3023' },
    { name: 'emerald', bg: '#0F3D3E', accent: '#E2C391' },
  ],
  playful: [
    { name: 'lemon', bg: '#FFE66D', accent: '#FF6B6B' },
    { name: 'mint', bg: '#C7F9CC', accent: '#22577A' },
    { name: 'coral', bg: '#FF8C61', accent: '#2E1F27' },
  ],
};

function buildColors(b) {
  if (b.tone.some((t) => ['luxury', 'premium'].includes(t))) return [...PALETTES.luxury, PALETTES.default[1], PALETTES.default[3]];
  if (b.tone.some((t) => ['playful', 'fun', 'bold'].includes(t))) return [...PALETTES.playful, PALETTES.default[4], PALETTES.default[0]];
  return PALETTES.default;
}

function buildAxes(brief, { seedHeadlines } = {}) {
  const b = parseBrief(brief);
  const headlines = seedHeadlines && seedHeadlines.length ? seedHeadlines : buildHeadlines(b).slice(0, 10);
  return {
    brief: b,
    brand: titleCase(b.product.split(/\s+/)[0]),
    badge: shortOffer(b.offer),
    headlines,
    ctas: buildCtas(b),
    colors: buildColors(b),
    image_positions: ['center', 'left', 'right'],
  };
}

module.exports = { parseBrief, buildAxes, slug, shortOffer };
