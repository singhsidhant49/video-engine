import { config } from '../config/index.js';

export const THUMBNAIL_STYLE_CATALOG = Object.freeze({
  emotional: {
    id: 'emotional',
    label: 'Emotional Closeup',
    bestFor: 'psychology, relationships, human behavior, personal struggle',
    artDirection: 'Close-up expressive human face showing unmistakable emotion (loneliness, shock, fear, quiet relief), dramatic rim light separating hair and shoulders from shadowed background, shallow depth of field',
  },
  conceptual: {
    id: 'conceptual',
    label: 'Conceptual Visual Metaphor',
    bestFor: 'psychology facts, science, mindset, complex mechanisms',
    artDirection: 'Single powerful physical or surreal conceptual metaphor (cracked mask, glowing hourglass, glass barrier, shadowed doorway), dramatic directional lighting, crisp focal separation',
  },
  illustrated: {
    id: 'illustrated',
    label: 'Modern Editorial Illustration',
    bestFor: 'self-improvement, mental models, storytelling essays',
    artDirection: 'Sophisticated modern editorial character illustration with confident bold shape language, expressive posture, matte dark atmospheric background, minimal color palette with 1 luminous accent tone',
  },
  cinematic_documentary: {
    id: 'cinematic_documentary',
    label: 'Cinematic Documentary',
    bestFor: 'business stories, history, mystery, investigative analysis',
    artDirection: 'High-stakes 35mm investigative documentary frame, moody practical lighting, dramatic chiaroscuro shadows, real physical prop or tense human subject with sharp lens bokeh',
  },
  comparison: {
    id: 'comparison',
    label: 'Visual Contrast & Comparison',
    bestFor: 'before vs after, illusion vs reality, hidden truth vs common belief',
    artDirection: 'Dramatic single-frame dual contrast lighting — cool steel blue shadow on one side shifting to intense warm amber light on the other, contrasting serene exterior vs tense reality in one cohesive scene',
  },
  minimalist_bold: {
    id: 'minimalist_bold',
    label: 'Minimalist Bold Object',
    bestFor: 'high-conviction insights, discipline, focus, sharp hooks',
    artDirection: 'One razor-sharp iconic physical object isolated on deep clean obsidian negative space with a single bright rim beam, zero clutter, maximum mobile silhouette contrast',
  },
  calm_meditation: {
    id: 'calm_meditation',
    label: 'Calm Sanctuary & Sleep',
    bestFor: 'guided meditation, sleep journeys, breathwork, somatic calm, affirmations',
    artDirection: 'Serene tranquil twilight or warm candlelit atmosphere, still water or peaceful breathing silhouette in gentle rim light, generous open sky/shadow negative space, restful soothing color harmony',
  },
});

export function normalizeThumbnailStyle(value = '', { meditation = false, niche = '', title = '' } = {}) {
  if (meditation) return 'calm_meditation';
  const raw = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (THUMBNAIL_STYLE_CATALOG[raw]) return raw;
  if (/emotion|face|feel|lonely|anxi|fear/.test(raw)) return 'emotional';
  if (/concept|metaphor|mind|brain|abstract/.test(raw)) return 'conceptual';
  if (/illustrat|vector|cartoon|doodle|drawn/.test(raw)) return 'illustrated';
  if (/doc|cinematic|investig|history|business/.test(raw)) return 'cinematic_documentary';
  if (/compar|before|after|versus|vs|split/.test(raw)) return 'comparison';
  if (/minimal|object|bold|simple/.test(raw)) return 'minimalist_bold';
  const topicText = `${niche} ${title}`.toLowerCase();
  if (/business|startup|company|history|scandal|crime|case study/.test(topicText)) return 'cinematic_documentary';
  if (/vs|versus|before|after|illusion|myth|कम|या|अंतर/.test(topicText)) return 'comparison';
  if (/psycholog|habit|focus|overthink|mind|सोच|दिमाग|मन/.test(topicText)) return 'emotional';
  return 'conceptual';
}

const BANNED_GENERIC_THUMBNAIL_COPY = new Set([
  'why', 'would', 'before after', 'before / after', 'watch this', 'every night',
  'one decision', 'look closer', 'why it matters', 'wrong lesson', 'silence follows',
  'introduction', 'overview', 'explained', 'the truth',
  'डर है असली', 'काम पहाड़ बना', 'एक कदम काफ़ी',
  // Overused Hindi boilerplate phrases copied from prompt examples or generic defaults
  'दिमाग झूठ बोलता है', 'आलस नहीं डर है', 'यहीं गलती करते हो', 'यहीं फंसते हो', 'यहीं फँसते हो',
  'यहीं फंस जाते हो', 'यहीं फँस जाते हो', 'ज़िंदगी बर्बाद न हो', 'जिंदगी बर्बाद न हो',
  'यहीं चूक होती है', 'यही सच्चाई है', 'असली वजह जानिए', 'असली सच जानिए', 'यह गलती न करें',
  'रुकिए अभी कुछ होने वाला',
]);

const AWKWARD_HINDI_INVERTED_RE = /^(?:\S+\s+है\s+असली|\S+\s+(?:बना|हुआ)\s*|\S+\s+काफी)$/u;
// Subjectless / incomplete Hindi verb fragments (e.g., "दिल से क्यों लगती है?" missing what hurts the heart)
const INCOMPLETE_HINDI_SUBJECTLESS_RE = /^(?:दिल से क्यों लगती(?: है| हैं)?|दिमाग में अटक जाती(?: है)?|बहुत भारी पड़ता(?: है)?|सीधे असर करता(?: है)?|छोटा महसूस हो रहा)$/u;

const TRAILING_DANGLING_THUMBNAIL_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'from', 'by',
  'every', 'this', 'that', 'these', 'those', 'and', 'or', 'but', 'is', 'are', 'was',
  'about', 'going', 'want', 'trying', 'before', 'after', 'until', 'unless', 'while',
  'because', 'without', 'during', 'would', 'could', 'should', 'might', 'must',
  "don't", "won't", "can't", "they're", "you're",
  'का', 'की', 'के', 'में', 'से', 'को', 'पर', 'ने', 'तक', 'और', 'या', 'लेकिन',
  'वाला', 'वाली', 'वाले', 'रहा', 'रही', 'रहे', 'होने', 'करने', 'जाने', 'देने', 'लेने',
  'रुक', 'बोल', 'बन', 'लग', 'सक', 'सकता', 'सकते', 'सकती', 'पाता', 'पाती', 'पाते', 'चाहिए',
  'करते', 'होते', 'जाते', 'जाती', 'लगती', 'लगता', 'करता', 'होता', 'करना', 'होना', 'जाना',
]);

const CLUTTER_VISUAL_RE = /\b(?:collage|split[- ]?screen grid|multiple charts|dashboard ui|tiny text|walls of text|stock office meeting|handshake|lightbulb icon|puzzle pieces|watermark|text overlay inside image|speech bubble|thought bubble|chat bubble|word bubble|text bubble|floating words|written sign)\b/i;

export function sanitizeVisualConceptNoText(visualConcept = '') {
  return String(visualConcept || '')
    .replace(/\b(?:a\s+)?(?:faint\s+|small\s+|glowing\s+)?(?:speech|thought|chat|text|word|dialogue)\s+bubble[^,.;]*/gi, '')
    .replace(/\(in\s+[a-z]+\)/gi, '')
    .replace(/\b(?:with|showing)\s+(?:readable\s+|hindi\s+|english\s+)?(?:words|text|letters|caption|label|headline|subtitles?)\b[^,.;]*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;])/g, '$1')
    .replace(/([,.;]\s*){2,}/g, '. ')
    .trim();
}

export function detectThesisContradiction({ cleanText = '', title = '', topic = '', hook = '' } = {}) {
  const copy = String(cleanText || '').trim();
  if (!copy) return null;
  const reference = `${title} ${topic} ${hook}`;
  const lowerCopy = copy.toLowerCase();
  const lowerRef = reference.toLowerCase();

  // Catch myth-busting titles where thumbnail blindly affirms the myth
  const refBustsEyeLieMyth = /(?:आँख|आंख|eye|gaze)/iu.test(reference)
    && /(?:झूठ|lie|deceit)/iu.test(reference)
    && /(?:काम नहीं|नहीं पकड़|गलत|doesn'?t work|fails?|myth|beyond|आगे देख)/iu.test(reference);
  if (refBustsEyeLieMyth && /(?:आँखें झूठ नहीं बोलतीं|आँखें सच बोलती|eyes never lie|eyes don'?t lie|eyes tell the truth)/iu.test(copy)) {
    return `Thumbnail copy "${copy}" affirms the exact myth ("eyes don't lie") that the video title disproves.`;
  }

  // Generic myth-negation polarity check: "Why X Fails / Doesn't Work" vs "X Never Fails / Always Works"
  if (/\b(?:never works|doesn't work|won't fix|myth|fails?)\b/i.test(lowerRef)
    && /\b(?:always works|never lies|never fails|100% works)\b/i.test(lowerCopy)) {
    return `Thumbnail copy "${copy}" contradicts the skeptical/myth-busting premise of "${title}".`;
  }
  return null;
}

function llmConfig() {
  const deepseekKey = (config.deepseek?.apiKey || '').trim();
  const openaiKey = (config.openai?.apiKey || '').trim();
  if (deepseekKey) {
    return {
      key: deepseekKey,
      endpoint: `${config.deepseek.apiUrl}/chat/completions`,
      model: config.deepseek.model,
      name: 'DeepSeek',
    };
  }
  if (openaiKey) {
    return {
      key: openaiKey,
      endpoint: 'https://api.openai.com/v1/chat/completions',
      model: config.openai.model,
      name: 'OpenAI',
    };
  }
  return null;
}

async function callPlannerJson(llm, messages, { temperature = 0.5, timeoutMs = 30_000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(llm.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.key}` },
      body: JSON.stringify({ model: llm.model, messages, temperature, response_format: { type: 'json_object' } }),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`${llm.name} API ${res.status}`);
    const data = await res.json();
    const raw = (data.choices?.[0]?.message?.content || '').replace(/```json|```/g, '').trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    return JSON.parse(start !== -1 && end > start ? raw.slice(start, end + 1) : raw);
  } finally {
    clearTimeout(timer);
  }
}

const cleanWords = (value) => String(value || '')
  .normalize('NFKC')
  .replace(/[|•·—–/]+/g, ' ')
  .replace(/[^\p{L}\p{M}\p{N}%$₹?!.,'\-\s]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .split(/\s+/)
  .filter(Boolean);

/**
 * Normalizes thumbnail copy without truncating words, so oversized or incomplete
 * phrases are caught by validation instead of silently chopping off verbs.
 */
export function normalizeCuratedThumbnailText(value, { language = 'en' } = {}) {
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(String(value || ''));
  const tokens = cleanWords(value).map((token) => token.replace(/^[,.'"-]+|[,.:"-]+$/g, '')).filter(Boolean);
  if (!tokens.length) return '';
  const joined = tokens.join(' ').trim();
  return isHindi ? joined : joined.toLocaleUpperCase('en-US');
}

/**
 * Normalizes human-written or LLM-written 2–5 word YouTube thumbnail copy WITHOUT
 * stripping meaningful pronouns/negations ("YOUR", "THEY'RE", "DON'T", "WON'T", "नहीं").
 */
export function sanitizeCuratedThumbnailText(value, { maxWords = 5, maxCharacters = 34, language = 'en' } = {}) {
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(String(value || ''));
  let tokens = cleanWords(value).map((token) => token.replace(/^[,.'"-]+|[,.:"-]+$/g, '')).filter(Boolean);
  if (!tokens.length) return '';

  // Trim excess tokens while refusing to end on a dangling preposition/determiner
  while (tokens.length > maxWords) tokens.pop();
  while (tokens.join(' ').length > maxCharacters && tokens.length > 2) tokens.pop();
  while (tokens.length > 2 && TRAILING_DANGLING_THUMBNAIL_WORDS.has(tokens.at(-1).toLowerCase())) {
    tokens.pop();
  }
  const joined = tokens.join(' ').trim();
  return isHindi ? joined : joined.toLocaleUpperCase('en-US');
}

const meaningfulTokens = (value) => new Set(
  String(value || '')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu)
    ?.filter((token) => token.length > 2 && !TRAILING_DANGLING_THUMBNAIL_WORDS.has(token)) || [],
);

/**
 * Validates one planned YouTube thumbnail concept across text length, readability,
 * mobile legibility, topic relevance, clutter, and non-duplication.
 */
export function validateThumbnailConcept(concept = {}, {
  title = '',
  topic = '',
  hook = '',
  language = 'en',
  meditation = false,
  existingConcepts = [],
} = {}) {
  const issues = [];
  const warnings = [];
  const textMode = concept.textMode === 'none' ? 'none' : 'overlay';
  const rawText = String(concept.thumbnailText || concept.overlayText || '').trim();
  const cleanText = textMode === 'none'
    ? ''
    : normalizeCuratedThumbnailText(rawText, { language });
  const words = cleanText ? cleanText.split(/\s+/).filter(Boolean) : [];
  const visualConcept = sanitizeVisualConceptNoText(concept.visualConcept || concept.strategicBrief || concept.compositionTip || '');
  const primarySubject = String(concept.primarySubject || concept.mainSubject || '').trim();
  const emotion = String(concept.emotion || '').trim();
  const composition = String(concept.composition || '').trim();
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(`${title} ${hook}`);

  if (textMode !== 'none') {
    const hasNonLatinScript = /[^\u0000-\u024F\s\d%$₹?!.,'-]/u.test(cleanText);
    const maxAllowedWords = (isHindi || hasNonLatinScript) ? 7 : 5;
    const maxAllowedChars = (isHindi || hasNonLatinScript) ? 44 : 36;
    if (words.length < 2) {
      issues.push({ code: 'thumbnail_text_too_short', detail: `Thumbnail copy "${cleanText || rawText}" must be a complete, meaningful phrase (at least 2 words).` });
    }
    if (words.length > maxAllowedWords || cleanText.length > maxAllowedChars) {
      issues.push({ code: 'thumbnail_text_too_long', detail: `Thumbnail copy "${cleanText}" is too long (${words.length} words, ${cleanText.length} chars); rewrite as a complete punchy phrase (<=${maxAllowedWords} words, <=${maxAllowedChars} chars).` });
    }
    if (isHindi && /[A-Za-z]{2,}/.test(cleanText)) {
      issues.push({ code: 'thumbnail_hindi_mixed_english', detail: `Hindi thumbnail copy "${cleanText}" contains English letters; use clean Devanagari script only.` });
    }
    if (/\.\.\.|…$/.test(rawText)) {
      issues.push({ code: 'thumbnail_dangling_phrase', detail: `Thumbnail copy "${rawText}" trails off with an ellipsis; write a complete sentence.` });
    }
    const lowerText = cleanText.toLowerCase().replace(/[,?!.।]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (BANNED_GENERIC_THUMBNAIL_COPY.has(lowerText)) {
      issues.push({ code: 'thumbnail_generic_copy', detail: `Thumbnail copy "${cleanText}" is generic boilerplate.` });
    }
    if (/[\u0900-\u097F]/.test(cleanText) && (AWKWARD_HINDI_INVERTED_RE.test(lowerText) || INCOMPLETE_HINDI_SUBJECTLESS_RE.test(lowerText))) {
      issues.push({ code: 'thumbnail_awkward_hindi_phrasing', detail: `Hindi thumbnail copy "${cleanText}" is missing its subject or sounds incomplete; write a full natural question or statement (e.g., "बात दिल से क्यों लगती है?").` });
    }
    const lastWord = words.length ? words.at(-1).toLowerCase().replace(/[,?!.।]+$/g, '') : '';
    if (lastWord && TRAILING_DANGLING_THUMBNAIL_WORDS.has(lastWord)) {
      issues.push({ code: 'thumbnail_dangling_phrase', detail: `Thumbnail copy "${cleanText}" ends mid-phrase ("${words.at(-1)}"); finish the thought completely (including "है"/"हैं" or the closing noun/verb).` });
    }
    const contradiction = detectThesisContradiction({ cleanText, title, topic, hook });
    if (contradiction) {
      issues.push({ code: 'thumbnail_contradicts_title', detail: contradiction });
    }
    if (meditation && /\b(mistake|wasted|lies|wrong|scam|trap|warning|danger|disaster)\b|गलती|धोखा|खतरा/i.test(cleanText)) {
      issues.push({ code: 'thumbnail_meditation_tone_mismatch', detail: `Meditation thumbnail text "${cleanText}" uses harsh clickbait alarm tone instead of serene invitation.` });
    }
    const titleLower = String(title || '').trim().toLowerCase();
    if (titleLower) {
      const cleanTitleTokens = new Set(String(titleLower).match(/[\p{L}\p{M}\p{N}]+/gu)?.filter((tok) => tok.length > 1) || []);
      const copyTokens = String(lowerText).match(/[\p{L}\p{M}\p{N}]+/gu)?.filter((tok) => tok.length > 1 && !TRAILING_DANGLING_THUMBNAIL_WORDS.has(tok)) || [];
      const everyCopyWordInTitle = copyTokens.length > 0 && copyTokens.every((tok) => cleanTitleTokens.has(tok));
      if (lowerText === titleLower.replace(/[?!.।]/g, '').trim() || everyCopyWordInTitle) {
        issues.push({ code: 'thumbnail_repeats_title', detail: `Thumbnail copy "${cleanText}" merely repeats words already in the title ("${title}"); write a fresh complementary curiosity hook.` });
      }
    }
    if (/^\d+\s+[\p{L}\p{M}]+$/u.test(lowerText)) {
      issues.push({ code: 'thumbnail_weak_count_stub', detail: `Bare number-noun label "${cleanText}" lacks emotional tension or viewer stakes.` });
    }
  }

  if (!visualConcept || visualConcept.length < 18) {
    issues.push({ code: 'thumbnail_weak_visual_concept', detail: 'Thumbnail visualConcept is too vague to compose an expressive hero scene.' });
  }
  if (CLUTTER_VISUAL_RE.test(`${concept.visualConcept || ''} ${composition}`)) {
    issues.push({ code: 'thumbnail_visual_clutter', detail: 'Visual concept requests collage/speech bubbles/UI/clutter instead of one clean textless focal scene.' });
  }
  if (!primarySubject) {
    warnings.push({ code: 'thumbnail_missing_primary_subject', detail: 'Missing explicit primarySubject.' });
  }
  if (!emotion) {
    warnings.push({ code: 'thumbnail_missing_emotion', detail: 'Missing explicit emotional angle.' });
  }

  const referenceTokens = meaningfulTokens(`${title} ${topic} ${hook}`);
  const conceptTokens = meaningfulTokens(`${cleanText} ${visualConcept} ${primarySubject}`);
  const hasOverlap = !referenceTokens.size || [...referenceTokens].some((token) => conceptTokens.has(token));
  if (!hasOverlap && !/[\u0900-\u097F]/.test(cleanText)) {
    warnings.push({ code: 'thumbnail_weak_topic_relevance', detail: 'Thumbnail shares few explicit terms with the video title, topic, or hook.' });
  }

  for (const prev of existingConcepts) {
    const prevText = String(prev?.thumbnailText || prev?.overlayText || '').toLowerCase().trim();
    if (textMode !== 'none' && cleanText && prevText && cleanText.toLowerCase() === prevText) {
      issues.push({ code: 'thumbnail_duplicate_text', detail: `Duplicate thumbnail text "${cleanText}".` });
    }
    const prevVisual = String(prev?.visualConcept || prev?.mainSubject || '').toLowerCase().trim();
    if (visualConcept && prevVisual && visualConcept.toLowerCase() === prevVisual) {
      warnings.push({ code: 'thumbnail_duplicate_visual', detail: 'Visual concept duplicates another variant.' });
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    warnings,
    repairedText: cleanText,
  };
}

/**
 * Scores a thumbnail concept out of 100 across click appeal, visual composition,
 * mobile readability, emotional impact, relevance, and text quality:
 *   85-100: accept | 70-84: improve | <70: regenerate
 */
export function scoreThumbnailConcept(concept = {}, {
  title = '',
  topic = '',
  hook = '',
  language = 'en',
  meditation = false,
  existingConcepts = [],
} = {}) {
  const validation = concept.validation?.issues
    ? concept.validation
    : validateThumbnailConcept(concept, { title, topic, hook, language, meditation, existingConcepts });

  const cleanText = validation.repairedText ?? String(concept.thumbnailText || concept.overlayText || '').trim();
  const words = cleanText ? cleanText.split(/\s+/).filter(Boolean) : [];
  const visualConcept = sanitizeVisualConceptNoText(concept.visualConcept || concept.strategicBrief || '');
  const primarySubject = String(concept.primarySubject || concept.mainSubject || '').trim();
  const emotion = String(concept.emotion || '').trim();
  const composition = String(concept.composition || '').trim();
  const textMode = concept.textMode === 'none' ? 'none' : 'overlay';

  // 1. Curiosity & click appeal (25 pts)
  let curiosityClickAppeal = textMode === 'none' ? (meditation ? 21 : 10) : 20;
  if (!validation.issues.some((i) => i.code === 'thumbnail_repeats_title' || i.code === 'thumbnail_generic_copy')) {
    curiosityClickAppeal += (/[?!]|नहीं|क्यों|गलत|धोखा|ज़्यादा|रुक|छोड़|stop|trap|lies|never|won't|losing|peace|calm|rest/iu.test(cleanText) || words.length >= 2) ? 4 : 2;
  } else {
    curiosityClickAppeal = Math.min(curiosityClickAppeal, 8);
  }
  curiosityClickAppeal = Math.min(25, Math.max(0, curiosityClickAppeal));

  // 2. Visual quality & composition (20 pts)
  let visualQualityComposition = 10;
  if (visualConcept.length >= 45) visualQualityComposition += 4;
  else if (visualConcept.length >= 22) visualQualityComposition += 2;
  if (primarySubject.length >= 8) visualQualityComposition += 3;
  if (/negative space|rim light|bokeh|shadow|spotlight|separation|third|left|right|twilight|glow/i.test(`${visualConcept} ${composition}`)) visualQualityComposition += 3;
  if (validation.issues.some((i) => i.code === 'thumbnail_weak_visual_concept' || i.code === 'thumbnail_visual_clutter')) {
    visualQualityComposition = Math.min(visualQualityComposition, 8);
  }
  visualQualityComposition = Math.min(20, visualQualityComposition);

  // 3. Mobile readability (15 pts)
  let mobileReadability = textMode === 'none' ? 13 : 10;
  if (textMode === 'overlay') {
    const isIndicOrMultilingual = /[^\u0000-\u024F]/.test(cleanText);
    const idealMaxWords = isIndicOrMultilingual ? 7 : 4;
    const idealMaxChars = isIndicOrMultilingual ? 42 : 28;
    if (words.length >= 2 && words.length <= idealMaxWords && cleanText.length <= idealMaxChars) mobileReadability = 15;
    else if (words.length <= idealMaxWords + 1 && cleanText.length <= idealMaxChars + 4) mobileReadability = 12;
    else mobileReadability = 6;
  }

  // 4. Emotional impact (15 pts)
  let emotionalImpact = emotion.length >= 4 ? 14 : 9;
  if (/face|eyes|jaw|tears|smile|breath|calm|relief|anxi|lonel|tense|peace|surrender|stillness/i.test(`${emotion} ${visualConcept} ${primarySubject}`)) {
    emotionalImpact = 15;
  }
  if (validation.issues.some((i) => i.code === 'thumbnail_meditation_tone_mismatch')) emotionalImpact = 5;

  // 5. Relevance & accuracy (15 pts)
  let relevanceAccuracy = validation.issues.some((i) => i.code === 'thumbnail_contradicts_title') ? 0 : 14;
  if (relevanceAccuracy > 0 && validation.warnings.some((w) => w.code === 'thumbnail_weak_topic_relevance')) relevanceAccuracy = 10;
  else if (relevanceAccuracy > 0 && concept.hook) relevanceAccuracy = 15;

  // 6. Text quality (10 pts)
  const textIssueCodes = new Set([
    'thumbnail_text_too_short', 'thumbnail_text_too_long', 'thumbnail_hindi_mixed_english',
    'thumbnail_generic_copy', 'thumbnail_awkward_hindi_phrasing', 'thumbnail_dangling_phrase',
    'thumbnail_weak_count_stub', 'thumbnail_duplicate_text',
  ]);
  const textIssuesCount = validation.issues.filter((i) => textIssueCodes.has(i.code)).length;
  const textQuality = textIssuesCount === 0 ? 10 : Math.max(0, 10 - (textIssuesCount * 5));

  const total = Math.max(0, Math.min(100,
    curiosityClickAppeal + visualQualityComposition + mobileReadability + emotionalImpact + relevanceAccuracy + textQuality,
  ));
  const decision = !validation.valid || total < 70
    ? 'regenerate'
    : total >= 85
      ? 'accept'
      : 'improve';

  return {
    total,
    decision,
    breakdown: {
      curiosityClickAppeal,
      visualQualityComposition,
      mobileReadability,
      emotionalImpact,
      relevanceAccuracy,
      textQuality,
    },
  };
}

function deterministicFallbackConcepts({
  title = '',
  topic = '',
  hook = '',
  scriptSummary = '',
  audiencePainDesire = '',
  emotionalAngle = 'curiosity',
  language = 'en',
  meditation = false,
  existing = [],
} = {}) {
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(`${title} ${hook}`);
  const subjectHint = String(topic || title).trim().slice(0, 140);

  if (meditation) {
    const calmPresets = isHindi ? [
      {
        hook: hook || 'अपने कंधों और मन को आराम दें',
        thumbnailText: 'मन शांत करें',
        visualConcept: `Close peaceful portrait in soft warm golden bedside glow overlooking calm mist for ${subjectHint}, relaxed eyes softly resting, clean dark uncluttered space on the left`,
        primarySubject: 'serene resting person in warm twilight light',
        emotion: 'relief and deep stillness',
        composition: '16:9 rule-of-thirds portrait on right, soft atmospheric negative space on left, gentle teal-gold warmth, crystal clear at small mobile size',
        layout: 'text_left_subject_right',
        palette: { background: '#09151B', text: '#F8FAFC', accent: '#7DD3FC', highlight: '#FDE68A' },
      },
      {
        hook: 'रात की गहरी शांति और सुकून',
        thumbnailText: 'गहरी नींद पाएं',
        visualConcept: `Tranquil moonlight reflecting over still dark mountain water with soft warm lantern glow on left bank for ${subjectHint}, minimal calm focus`,
        primarySubject: 'still lantern-lit tranquil shoreline',
        emotion: 'peaceful surrender',
        composition: 'Subject glow anchored left, open night sky negative space right, high contrast softness',
        layout: 'text_right_subject_left',
        palette: { background: '#06111A', text: '#F1F5F9', accent: '#A7F3D0', highlight: '#93C5FD' },
      },
      {
        hook: 'तनाव छोड़ने का आसान पल',
        thumbnailText: 'गहरी सांस लें',
        visualConcept: `Soft close-up of calm seated breath practice in warm morning window light with hazy dark interior shadows for ${subjectHint}`,
        primarySubject: 'calm mindful breather in soft morning rim light',
        emotion: 'gentle calm',
        composition: 'Subject right, clean shadowed negative space left',
        layout: 'text_left_subject_right',
        palette: { background: '#0A131E', text: '#F8FAFC', accent: '#FCD34D', highlight: '#FDE68A' },
      },
    ] : [
      {
        hook: hook || 'Release mental noise before sleep',
        thumbnailText: 'QUIET YOUR MIND',
        visualConcept: `Close peaceful portrait in soft warm twilight bedside glow with serene mist and uncluttered dark negative space on left for ${subjectHint}`,
        primarySubject: 'calm resting person in warm rim light',
        emotion: 'relief',
        composition: '16:9 portrait right, soft clean negative space left, soothing blue-amber contrast',
        layout: 'text_left_subject_right',
        palette: { background: '#09151B', text: '#F8FAFC', accent: '#7DD3FC', highlight: '#FDE68A' },
      },
      {
        hook: 'Drift into deep rest tonight',
        thumbnailText: 'LET IT GO',
        visualConcept: `Still misty forest lake at dusk with single warm cabin light reflected on calm glass water for ${subjectHint}`,
        primarySubject: 'warm lakeside stillness at twilight',
        emotion: 'peace',
        composition: 'Single light focal point left, clean deep dusk negative space right',
        layout: 'text_right_subject_left',
        palette: { background: '#07111A', text: '#F8FAFC', accent: '#A7F3D0', highlight: '#93C5FD' },
      },
      {
        hook: 'Slow breathing reset in minutes',
        thumbnailText: 'BREATHE IN CALM',
        visualConcept: `Expressive relaxed face with softened shoulders catching warm sunrise rays against muted shadowed background for ${subjectHint}`,
        primarySubject: 'relaxed face in soft golden sunrise beam',
        emotion: 'calm focus',
        composition: 'Close expressive framing right, dark uncluttered shadow left',
        layout: 'text_left_subject_right',
        palette: { background: '#0D1321', text: '#FFFFFF', accent: '#FDE68A', highlight: '#FCD34D' },
      },
    ];
    return calmPresets;
  }

  // Extract concrete keyword cues from topic/hook without generic filler
  const baseText0 = sanitizeCuratedThumbnailText(existing[0]?.overlayText, { maxWords: 5, language });
  const isWeakExisting = !baseText0 || baseText0.split(/\s+/).length < 2 || BANNED_GENERIC_THUMBNAIL_COPY.has(baseText0.toLowerCase());

  if (isHindi) {
    const normalizeLower = (value) => String(value || '').toLowerCase().replace(/[,?!.।]+/g, ' ').replace(/\s+/g, ' ').trim();
    const usableHindiCue = (raw) => {
      const candidate = normalizeCuratedThumbnailText(raw, { language: 'hi' });
      const check = validateThumbnailConcept({ thumbnailText: candidate, visualConcept: subjectHint || 'dramatic portrait lighting' }, { title, topic, hook, language: 'hi' });
      if (!check.valid) return '';
      return candidate;
    };
    const safeBase0 = usableHindiCue(existing[0]?.overlayText);
    const hookClauses = String(hook || '').split(/[।?!.,]+/).map((s) => s.trim()).filter(Boolean);
    const scriptClauses = String(scriptSummary || '').split(/[।?!.,]+/).map((s) => s.trim()).filter(Boolean);
    const painClauses = String(audiencePainDesire || '').split(/[;।?!.,]+/).map((s) => s.trim()).filter(Boolean);
    const subjectSnippet = normalizeCuratedThumbnailText(subjectHint.split(/\s+/).slice(0, 3).join(' '), { language: 'hi' });
    const dynamicSubjectQuestion = /[\u0900-\u097F]/.test(subjectSnippet) && subjectSnippet.split(/\s+/).length >= 2
      ? `${subjectSnippet} क्यों होता है?`
      : '';
    const candidatePool = [
      safeBase0,
      usableHindiCue(existing[1]?.overlayText),
      usableHindiCue(existing[2]?.overlayText),
      usableHindiCue(hookClauses[0]),
      usableHindiCue(hookClauses[1]),
      usableHindiCue(scriptClauses[0]),
      usableHindiCue(scriptClauses[1]),
      usableHindiCue(painClauses[0]),
      usableHindiCue(dynamicSubjectQuestion),
      usableHindiCue(title),
    ].filter(Boolean);
    const pickDistinct = (usedSet, emergency) => {
      const match = candidatePool.find((text) => !usedSet.has(normalizeLower(text)));
      const chosen = match || emergency;
      usedSet.add(normalizeLower(chosen));
      return chosen;
    };
    const usedFallbackCopy = new Set();
    const topicWord = /[\u0900-\u097F]/.test(subjectSnippet) ? subjectSnippet.split(/\s+/)[0] : 'मन';
    const text0 = pickDistinct(usedFallbackCopy, `${topicWord} ऐसे क्यों सोचता है?`);
    const text1 = pickDistinct(usedFallbackCopy, `${topicWord} पर क्या असर होता है?`);
    const text2 = pickDistinct(usedFallbackCopy, `${topicWord} को कैसे समझें?`);
    return [
      {
        hook: hook || title,
        thumbnailText: text0,
        visualConcept: `Photorealistic dramatic close-up reaction showing tension and sudden realization tied directly to ${subjectHint}, vivid amber rim light separating subject sharply from blurred dark slate background`,
        primarySubject: `expressive central person confronting ${subjectHint}`,
        emotion: emotionalAngle || 'curiosity and realization',
        composition: '16:9 close-up subject on right third looking slightly toward headline zone, clean dark high-contrast negative space on left for bold mobile text',
        layout: 'text_left_subject_right',
        palette: { background: '#090D16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF5C5C' },
      },
      {
        hook: audiencePainDesire || title,
        thumbnailText: text1,
        visualConcept: `Stark photorealistic visual contrast around ${subjectHint}: one glowing focal warning object highlighted in crimson light inside an uncluttered moody frame`,
        primarySubject: `illuminated focal object showing hidden cost of ${subjectHint}`,
        emotion: 'urgency',
        composition: 'Glowing focal object anchored on left third, deep shadowed negative space on right for readable text',
        layout: 'text_right_subject_left',
        palette: { background: '#0A0B12', text: '#FFFFFF', accent: '#FF4D4D', highlight: '#FFD43B' },
      },
      {
        hook: `असली बदलाव कैसे आता है — ${subjectHint}`,
        thumbnailText: text2,
        visualConcept: `Crisp photorealistic symbolic real-world moment illustrating the breakthrough behind ${subjectHint}, warm key light, clean blurred depth background`,
        primarySubject: `clear physical detail proving ${subjectHint}`,
        emotion: 'intrigue',
        composition: 'Focal action framed right, clean uncluttered contrast zone left',
        layout: 'text_left_subject_right',
        palette: { background: '#08101C', text: '#FFFFFF', accent: '#38BDF8', highlight: '#FACC15' },
      },
    ];
  }

  const usableEnglishCue = (raw) => {
    const candidate = sanitizeCuratedThumbnailText(raw, { maxWords: 4, maxCharacters: 28, language: 'en' });
    const check = validateThumbnailConcept({ thumbnailText: candidate, visualConcept: subjectHint || 'dramatic spotlight portrait' }, { title, topic, hook, language: 'en' });
    return check.valid ? candidate : '';
  };
  const enPool = [
    !isWeakExisting ? baseText0 : '',
    usableEnglishCue(existing[1]?.overlayText),
    usableEnglishCue(existing[2]?.overlayText),
    ...String(hook || '').split(/[.?!,;:]+/).map(usableEnglishCue),
    ...String(scriptSummary || '').split(/[.?!,;:]+/).map(usableEnglishCue),
    ...String(audiencePainDesire || '').split(/[;.?!,]+/).map(usableEnglishCue),
  ].filter(Boolean);
  const usedEn = new Set();
  const topicWords = subjectHint.replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter((w) => w.length > 2).slice(0, 2);
  const topicLabel = (topicWords.join(' ') || 'THIS TOPIC').toUpperCase();
  const pickEn = (dynamicDefault) => {
    const found = enPool.find((text) => !usedEn.has(text.toLowerCase()));
    const chosen = found || dynamicDefault;
    usedEn.add(chosen.toLowerCase());
    return chosen;
  };
  const enText0 = pickEn(`WHY ${topicLabel} MATTERS`);
  const enText1 = pickEn(`${topicLabel} GOES WRONG`);
  const enText2 = pickEn(`BEYOND ${topicLabel}`);

  return [
    {
      hook: hook || title,
      thumbnailText: enText0,
      visualConcept: `Intense expressive close-up reaction directly illustrating ${subjectHint}, crisp studio key light + electric amber rim glow separating subject from deep clean bokeh background`,
      primarySubject: `expressive human subject reacting to ${subjectHint}`,
      emotion: emotionalAngle || 'curiosity',
      composition: '16:9 hero subject occupying right third with eye-line toward bold mobile text on clean dark left third',
      layout: 'text_left_subject_right',
      palette: { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
    },
    {
      hook: audiencePainDesire || hook || title,
      thumbnailText: enText1,
      visualConcept: `High-contrast close physical proof of ${subjectHint} bathed in sharp dramatic spotlight against uncluttered deep background`,
      primarySubject: `dramatic focal object revealing stakes of ${subjectHint}`,
      emotion: 'tension',
      composition: 'Illuminated subject on left third, dark gradient negative space on right',
      layout: 'text_right_subject_left',
      palette: { background: '#0A0912', text: '#FFFFFF', accent: '#FF4D4D', highlight: '#FFD43B' },
    },
    {
      hook: `What changes the outcome for ${subjectHint}`,
      thumbnailText: enText2,
      visualConcept: `Clear visual contrast moment depicting the hidden turning point behind ${subjectHint}, bold depth separation, vibrant highlight`,
      primarySubject: `sharp central focal detail for ${subjectHint}`,
      emotion: 'surprise',
      composition: 'Single uncluttered focal subject right, crisp high-contrast negative space left',
      layout: 'text_left_subject_right',
      palette: { background: '#08111F', text: '#FFFFFF', accent: '#38BDF8', highlight: '#FACC15' },
    },
  ];
}

/**
 * Generates and validates 3 distinct, curiosity-driven YouTube thumbnail concepts from:
 * video topic, title, main hook, audience pain/desire, and strongest emotional angle.
 */
export async function planThumbnailConcepts({
  title = '',
  topic = '',
  hook = '',
  scriptSummary = '',
  audiencePainDesire = '',
  emotionalAngle = 'curiosity',
  niche = '',
  language = 'en',
  meditation = false,
  metadata = {},
  existing = [],
  llm = llmConfig(),
  call = callPlannerJson,
} = {}) {
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(`${title} ${hook}`);
  const fallbacks = deterministicFallbackConcepts({
    title, topic, hook, scriptSummary, audiencePainDesire, emotionalAngle, language, meditation, existing,
  });

  let planned = null;
  let prompt = '';
  const noTextMode = meditation && metadata?.thumbnailTextMode === 'none';

  const normalizeAiList = (rawList, existingAccepted = []) => {
    const out = [...existingAccepted];
    const rejectedReasons = [];
    for (let i = 0; i < rawList.length && out.length < 3; i++) {
      const candidate = rawList[i] || {};
      const textMode = (noTextMode && out.length === 0) ? 'none' : 'overlay';
      const layout = candidate.layout === 'text_right_subject_left'
        ? 'text_right_subject_left'
        : (out.length === 1 ? 'text_right_subject_left' : 'text_left_subject_right');
      const thumbnailStyle = normalizeThumbnailStyle(candidate.thumbnailStyle || candidate.style, { meditation, niche, title });
      const visualConcept = sanitizeVisualConceptNoText(candidate.visualConcept || fallbacks[out.length]?.visualConcept || '').slice(0, 500);
      const cleaned = {
        thumbnailStyle,
        hook: String(candidate.hook || hook || title).trim().slice(0, 200),
        thumbnailText: textMode === 'none'
          ? ''
          : normalizeCuratedThumbnailText(candidate.thumbnailText, { language }),
        visualConcept,
        primarySubject: String(candidate.primarySubject || fallbacks[out.length]?.primarySubject || '').trim().slice(0, 200),
        emotion: String(candidate.emotion || emotionalAngle || 'curiosity').trim().slice(0, 80),
        composition: String(candidate.composition || fallbacks[out.length]?.composition || '16:9 rule-of-thirds hero subject with clean dark negative space opposite text').trim().slice(0, 300),
        layout,
        textMode,
        palette: fallbacks[out.length]?.palette || { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
      };
      const check = validateThumbnailConcept(
        { ...cleaned, visualConcept: candidate.visualConcept || visualConcept },
        { title, topic, hook, language, meditation, existingConcepts: out },
      );
      const qualityScore = scoreThumbnailConcept({ ...cleaned, validation: check }, { title, topic, hook, language, meditation, existingConcepts: out });
      if (check.valid && qualityScore.decision !== 'regenerate') {
        out.push({ ...cleaned, validation: check, qualityScore });
      } else {
        rejectedReasons.push(`"${cleaned.thumbnailText || '(empty)'}" (score ${qualityScore.total}/100): ${check.issues.map((item) => item.detail).join('; ') || qualityScore.decision}`);
      }
    }
    return { accepted: out, rejectedReasons };
  };

  let aiAccepted = [];
  if (llm) {
    const langInstruction = isHindi
      ? 'Write "hook" and "thumbnailText" in fresh, natural everyday spoken HINDI (Devanagari script only, ZERO English A-Z letters). Author every "thumbnailText" uniquely from THIS video\'s topic, hook, and script so it reads as a 100% GRAMMATICALLY COMPLETE standalone question or statement (3 to 7 words, <= 42 chars) that makes full sense by itself without reading the title. NEVER leave missing subjects or drop closing verbs/auxiliaries ("है", "हैं", "था", "हो रहा है"). Keep "visualConcept", "primarySubject", "emotion", and "composition" in concise ENGLISH.'
      : 'Write "hook" and "thumbnailText" in the target channel language authored uniquely from THIS video\'s topic, hook, and script so every "thumbnailText" reads as a 100% GRAMMATICALLY COMPLETE, standalone phrase or question (2 to 5 words in English, 3 to 7 words in non-Latin scripts, <= 42 chars). Never cut off mid-thought or drop closing verbs/nouns.';

    const styleChoices = meditation
      ? '"calm_meditation"'
      : '"emotional", "conceptual", "illustrated", "cinematic_documentary", "comparison", "minimalist_bold"';
    prompt = `You are a top 0.1% YouTube Thumbnail Creative Director (like MrBeast / Veritasium / Johnny Harris / Ali Abdaal packaging teams).
Design 3 distinct high-CTR YouTube thumbnail concepts tailored strictly to this specific video across genuinely DIFFERENT visual styles:

VIDEO INPUTS:
- Video topic: ${topic || title}
- Final Title: ${title}
- Main opening hook: ${hook || title}
${scriptSummary ? `- Script highlights & payoff: ${scriptSummary}\n` : ''}- Audience pain / desire: ${audiencePainDesire || 'Want clear answers and transformation'}
- Niche: ${niche || 'general'}
- Strongest emotional angle: ${meditation ? 'deep relief, safety, calm trust (NEVER fear/shock)' : emotionalAngle}

STRICT RULES:
1. One single clear focal subject or visual metaphor per concept — ZERO collages, ZERO grids, ZERO UI screenshots, ZERO speech bubbles, ZERO chat bubbles, ZERO floating text inside the image! (Typography is rendered separately; image artwork must stay 100% textless.)
2. ${langInstruction}
3. NEVER repeat the full video title verbatim AND NEVER contradict the video's thesis! If the title debunks a myth or says X fails, thumbnail copy must support the real truth/twist—not repeat the debunked claim as true. Title gives context; thumbnail delivers the scroll-stopping emotional curiosity hook, personal stakes, or counter-intuitive tension in complete, self-contained phrasing that makes a viewer immediately click.
4. Choose "thumbnailStyle" per concept from [${styleChoices}] so the 3 concepts vary meaningfully (${meditation ? 'calm sanctuary imagery only' : 'e.g., A: emotional or cinematic_documentary, B: conceptual or comparison, C: illustrated or minimalist_bold'}).
5. NEVER emit generic filler, vague cliffhangers without a complete verb/subject, truncated 4-word fragments, or subjectless sentence fragments. Every single word of thumbnailText must earn curiosity specifically for THIS video and read like a top 0.1% MrBeast / Veritasium / Dhruv Rathee thumbnail.
6. Specify expressive human emotion or strong conceptual object, dramatic directional rim light, vibrant subject/background separation, dark uncluttered negative space opposite the text zone, and leave the bottom-right corner uncluttered (YouTube duration pill sits there).

Return JSON only:
{"concepts":[{"thumbnailStyle":string,"hook":string,"thumbnailText":string,"visualConcept":string,"primarySubject":string,"emotion":string,"composition":string,"layout":"text_left_subject_right"|"text_right_subject_left"}]}`;

    try {
      const result = await call(llm, [
        { role: 'system', content: 'You engineer high-CTR YouTube thumbnails with extreme mobile clarity, zero clutter, complete grammatical phrasing, and psychological curiosity. Reply with valid JSON only.' },
        { role: 'user', content: prompt },
      ], { temperature: 0.65 });
      if (Array.isArray(result?.concepts) && result.concepts.length) {
        planned = result.concepts;
        const firstPass = normalizeAiList(planned);
        aiAccepted = firstPass.accepted;
        let lastRejected = firstPass.rejectedReasons;
        let lastPlanned = planned;
        for (let retryRound = 0; retryRound < 2 && aiAccepted.length < 3 && lastRejected.length; retryRound++) {
          try {
            const retryResult = await call(llm, [
              { role: 'system', content: 'You engineer high-CTR YouTube thumbnails with extreme mobile clarity, zero clutter, complete grammatical phrasing, and psychological curiosity. Reply with valid JSON only.' },
              { role: 'user', content: prompt },
              { role: 'assistant', content: JSON.stringify({ concepts: lastPlanned }) },
              {
                role: 'user',
                content: `Some concepts were rejected:\n${lastRejected.join('\n')}\nGenerate ${3 - aiAccepted.length} replacement concept(s) (or all 3 fresh) whose "thumbnailText" is authored freshly for THIS video ("${title}"), is 100% grammatically complete (full subject and closing verb), NEVER contradicts the title, NEVER requests speech bubbles or text in visualConcept, and is distinct from: ${aiAccepted.map((c) => `"${c.thumbnailText}"`).join(', ') || 'none'}. Return JSON only: {"concepts":[...]}.`,
              },
            ], { temperature: 0.7 });
            if (Array.isArray(retryResult?.concepts) && retryResult.concepts.length) {
              lastPlanned = retryResult.concepts;
              const pass = normalizeAiList(lastPlanned, aiAccepted);
              aiAccepted = pass.accepted;
              lastRejected = pass.rejectedReasons;
            } else {
              break;
            }
          } catch (retryErr) {
            console.warn(`   ⚠️ AI thumbnail correction retry skipped (${retryErr.message}).`);
            break;
          }
        }
        const needsImprove = aiAccepted.some((c) => c.qualityScore?.decision === 'improve');
        if (needsImprove && aiAccepted.length > 0) {
          try {
            const improveTargets = aiAccepted
              .filter((c) => c.qualityScore?.decision === 'improve')
              .map((c) => `"${c.thumbnailText}" (${c.qualityScore.total}/100, emotion="${c.emotion}", style="${c.thumbnailStyle}")`)
              .join('; ');
            const polishResult = await call(llm, [
              { role: 'system', content: 'You are a top YouTube packaging editor polishing decent concepts into >=85/100 high-CTR winners. Reply with valid JSON only.' },
              { role: 'user', content: `Upgrade these thumbnail concepts for "${title}" to score >=85/100 by sharpening emotional tension, vivid mobile visual storytelling, and distinct 2-4 word copy: ${improveTargets}. Do NOT alter clean concepts unnecessarily. Return JSON: {"concepts":[...]}` },
            ], { temperature: 0.55 });
            if (Array.isArray(polishResult?.concepts) && polishResult.concepts.length) {
              const polished = normalizeAiList(polishResult.concepts).accepted;
              for (const candidate of polished) {
                const targetIdx = aiAccepted.findIndex((c) => c.qualityScore?.decision === 'improve' && (candidate.qualityScore?.total || 0) > (c.qualityScore?.total || 0));
                if (targetIdx !== -1) aiAccepted[targetIdx] = candidate;
              }
            }
          } catch {
            // Keep validated 70-84 concepts if polish pass fails
          }
        }
      }
    } catch (error) {
      console.warn(`   ⚠️ AI thumbnail concept planner failed (${error.message}); using validated fallback concepts.`);
    }
  }

  const fallbackStyles = meditation
    ? ['calm_meditation', 'calm_meditation', 'calm_meditation']
    : ['emotional', 'conceptual', 'minimalist_bold'];
  const accepted = [...aiAccepted];
  // Fill any remaining slots only if AI is disabled/unavailable or produced fewer than 3 valid concepts
  for (let i = 0; i < fallbacks.length && accepted.length < 3; i++) {
    const fb = fallbacks[i] || {};
    const textMode = (noTextMode && accepted.length === 0) ? 'none' : 'overlay';
    const layout = fb.layout === 'text_right_subject_left' ? 'text_right_subject_left' : (accepted.length === 1 ? 'text_right_subject_left' : 'text_left_subject_right');
    const thumbnailStyle = normalizeThumbnailStyle(fb.thumbnailStyle || fallbackStyles[accepted.length], { meditation, niche, title });
    const cleaned = {
      ...fb,
      thumbnailStyle,
      thumbnailText: textMode === 'none' ? '' : normalizeCuratedThumbnailText(fb.thumbnailText, { language }),
      layout,
      textMode,
      palette: fb.palette || { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
    };
    const check = validateThumbnailConcept(cleaned, { title, topic, hook, language, meditation, existingConcepts: accepted });
    const qualityScore = scoreThumbnailConcept({ ...cleaned, validation: check }, { title, topic, hook, language, meditation, existingConcepts: accepted });
    accepted.push({ ...cleaned, validation: check, qualityScore });
  }

  // Ensure always 3 distinct concepts
  while (accepted.length < 3) {
    const fb = fallbacks[accepted.length % fallbacks.length];
    const textMode = (noTextMode && accepted.length === 0) ? 'none' : 'overlay';
    const thumbnailStyle = normalizeThumbnailStyle(fb.thumbnailStyle || fallbackStyles[accepted.length % fallbackStyles.length], { meditation, niche, title });
    const entry = {
      ...fb,
      thumbnailStyle,
      thumbnailText: textMode === 'none' ? '' : normalizeCuratedThumbnailText(fb.thumbnailText, { language }),
      textMode,
    };
    entry.validation = validateThumbnailConcept(entry, { title, topic, hook, language, meditation, existingConcepts: accepted });
    entry.qualityScore = scoreThumbnailConcept(entry, { title, topic, hook, language, meditation, existingConcepts: accepted });
    accepted.push(entry);
  }

  return accepted;
}
