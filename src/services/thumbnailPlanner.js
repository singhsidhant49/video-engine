import { config } from '../config/index.js';

const BANNED_GENERIC_THUMBNAIL_COPY = new Set([
  'why', 'would', 'before after', 'before / after', 'watch this', 'every night',
  'one decision', 'look closer', 'why it matters', 'wrong lesson', 'silence follows',
  'introduction', 'overview', 'explained', 'the truth',
  'डर है असली', 'काम पहाड़ बना', 'एक कदम काफ़ी',
  // Overused Hindi boilerplate phrases copied from prompt examples or generic defaults
  'दिमाग झूठ बोलता है', 'आलस नहीं डर है', 'यहीं गलती करते हो', 'यहीं फंसते हो', 'यहीं फँसते हो',
  'यहीं फंस जाते हो', 'यहीं फँस जाते हो', 'ज़िंदगी बर्बाद न हो', 'जिंदगी बर्बाद न हो',
  'यहीं चूक होती है', 'यही सच्चाई है', 'असली वजह जानिए', 'असली सच जानिए', 'यह गलती न करें',
  'रुकिए अभी कुछ होने वाला', 'अभी कुछ होने वाला है', 'कुछ होने वाला है', 'रुकिए अभी कुछ होने वाला है',
]);

const AWKWARD_HINDI_INVERTED_RE = /^(?:\S+\s+है\s+असली|\S+\s+(?:बना|हुआ)\s*|\S+\s+काफी)$/u;

const TRAILING_DANGLING_THUMBNAIL_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'from', 'by',
  'every', 'this', 'that', 'these', 'those', 'and', 'or', 'but', 'is', 'are', 'was',
  'about', 'going', 'want', 'trying', 'before', 'after', 'until', 'unless', 'while',
  'because', 'without', 'during', 'would', 'could', 'should', 'might', 'must',
  "don't", "won't", "can't", "they're", "you're",
  'का', 'की', 'के', 'में', 'से', 'को', 'पर', 'ने', 'तक', 'और', 'या', 'लेकिन',
  'वाला', 'वाली', 'वाले', 'होने', 'करने', 'जाने', 'देने', 'लेने',
  'रुक', 'बोल', 'बन', 'लग', 'सक', 'सकता', 'सकते', 'सकती', 'चाहिए',
  'करते', 'होते', 'जाते', 'करता', 'होता', 'करना', 'होना', 'जाना',
]);

const CLUTTER_VISUAL_RE = /\b(?:collage|split[- ]?screen grid|multiple charts|dashboard ui|tiny text|walls of text|stock office meeting|handshake|lightbulb icon|puzzle pieces|watermark|text overlay inside image)\b/i;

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
  const visualConcept = String(concept.visualConcept || concept.strategicBrief || concept.compositionTip || '').trim();
  const primarySubject = String(concept.primarySubject || concept.mainSubject || '').trim();
  const emotion = String(concept.emotion || '').trim();
  const composition = String(concept.composition || '').trim();
  const isHindi = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(`${title} ${hook}`);

  if (textMode !== 'none') {
    if (words.length < 2) {
      issues.push({ code: 'thumbnail_text_too_short', detail: `Thumbnail copy "${cleanText || rawText}" must be 2-5 meaningful words.` });
    }
    if (words.length > 5 || cleanText.length > 36) {
      issues.push({ code: 'thumbnail_text_too_long', detail: `Thumbnail copy "${cleanText}" is too long (${words.length} words, ${cleanText.length} chars); rewrite as a complete 2-4 word phrase (<=5 words, <=34 chars).` });
    }
    if (isHindi && /[A-Za-z]{2,}/.test(cleanText)) {
      issues.push({ code: 'thumbnail_hindi_mixed_english', detail: `Hindi thumbnail copy "${cleanText}" contains English letters; use clean Devanagari script only.` });
    }
    const lowerText = cleanText.toLowerCase().replace(/[,?!.।]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (BANNED_GENERIC_THUMBNAIL_COPY.has(lowerText)) {
      issues.push({ code: 'thumbnail_generic_copy', detail: `Thumbnail copy "${cleanText}" is generic boilerplate.` });
    }
    if (/[\u0900-\u097F]/.test(cleanText) && AWKWARD_HINDI_INVERTED_RE.test(lowerText)) {
      issues.push({ code: 'thumbnail_awkward_hindi_phrasing', detail: `Hindi thumbnail copy "${cleanText}" has awkward or incomplete phrasing; write a crisp complete conversational hook instead.` });
    }
    const lastWord = words.length ? words.at(-1).toLowerCase().replace(/[,?!.।]+$/g, '') : '';
    if (lastWord && TRAILING_DANGLING_THUMBNAIL_WORDS.has(lastWord)) {
      issues.push({ code: 'thumbnail_dangling_phrase', detail: `Thumbnail copy "${cleanText}" ends mid-phrase ("${words.at(-1)}"); write a complete grammatically finished 2-4 word phrase.` });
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
  if (CLUTTER_VISUAL_RE.test(`${visualConcept} ${composition}`)) {
    issues.push({ code: 'thumbnail_visual_clutter', detail: 'Visual concept requests collage/UI/clutter instead of one clean mobile-readable focal scene.' });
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

function deterministicFallbackConcepts({
  title = '',
  topic = '',
  hook = '',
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
      const words = candidate.split(/\s+/).filter(Boolean);
      const lower = normalizeLower(candidate);
      const lastWord = words.at(-1)?.toLowerCase().replace(/[,?!.।]+$/g, '') || '';
      if (words.length < 2 || words.length > 4 || candidate.length > 30 || BANNED_GENERIC_THUMBNAIL_COPY.has(lower)) return '';
      if (TRAILING_DANGLING_THUMBNAIL_WORDS.has(lastWord)) return '';
      if (/[A-Za-z]{2,}/.test(candidate)) return '';
      return candidate;
    };
    const safeBase0 = usableHindiCue(existing[0]?.overlayText);
    const hookClauses = String(hook || '').split(/[।?!.,]+/).map((s) => s.trim()).filter(Boolean);
    const painClauses = String(audiencePainDesire || '').split(/[;।?!.,]+/).map((s) => s.trim()).filter(Boolean);
    const candidatePool = [
      safeBase0,
      usableHindiCue(existing[1]?.overlayText),
      usableHindiCue(existing[2]?.overlayText),
      usableHindiCue(hookClauses[0]),
      usableHindiCue(hookClauses[1]),
      usableHindiCue(painClauses[0]),
      usableHindiCue(title),
    ].filter(Boolean);
    const pickDistinct = (usedSet, emergency) => {
      const match = candidatePool.find((text) => !usedSet.has(normalizeLower(text)));
      const chosen = match || emergency;
      usedSet.add(normalizeLower(chosen));
      return chosen;
    };
    const usedFallbackCopy = new Set();
    const text0 = pickDistinct(usedFallbackCopy, 'असली कारण समझें');
    const text1 = pickDistinct(usedFallbackCopy, 'असली फर्क देखें');
    const text2 = pickDistinct(usedFallbackCopy, 'सही रास्ता चुनें');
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

  return [
    {
      hook: hook || title,
      thumbnailText: !isWeakExisting ? baseText0 : 'WHAT REALLY HAPPENS',
      visualConcept: `Intense expressive close-up reaction directly illustrating ${subjectHint}, crisp studio key light + electric amber rim glow separating subject from deep clean bokeh background`,
      primarySubject: `expressive human subject reacting to ${subjectHint}`,
      emotion: emotionalAngle || 'curiosity',
      composition: '16:9 hero subject occupying right third with eye-line toward bold mobile text on clean dark left third',
      layout: 'text_left_subject_right',
      palette: { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
    },
    {
      hook: audiencePainDesire || hook || title,
      thumbnailText: 'THE HIDDEN COST',
      visualConcept: `High-contrast close physical proof of ${subjectHint} bathed in sharp dramatic spotlight against uncluttered deep background`,
      primarySubject: `dramatic focal object revealing stakes of ${subjectHint}`,
      emotion: 'tension',
      composition: 'Illuminated subject on left third, dark gradient negative space on right',
      layout: 'text_right_subject_left',
      palette: { background: '#0A0912', text: '#FFFFFF', accent: '#FF4D4D', highlight: '#FFD43B' },
    },
    {
      hook: `What changes the outcome for ${subjectHint}`,
      thumbnailText: 'IT CHANGES EVERYTHING',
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
    title, topic, hook, audiencePainDesire, emotionalAngle, language, meditation, existing,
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
      const cleaned = {
        hook: String(candidate.hook || hook || title).trim().slice(0, 200),
        thumbnailText: textMode === 'none'
          ? ''
          : normalizeCuratedThumbnailText(candidate.thumbnailText, { language }),
        visualConcept: String(candidate.visualConcept || fallbacks[out.length]?.visualConcept || '').trim().slice(0, 500),
        primarySubject: String(candidate.primarySubject || fallbacks[out.length]?.primarySubject || '').trim().slice(0, 200),
        emotion: String(candidate.emotion || emotionalAngle || 'curiosity').trim().slice(0, 80),
        composition: String(candidate.composition || fallbacks[out.length]?.composition || '16:9 rule-of-thirds hero subject with clean dark negative space opposite text').trim().slice(0, 300),
        layout,
        textMode,
        palette: fallbacks[out.length]?.palette || { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
      };
      const check = validateThumbnailConcept(cleaned, { title, topic, hook, language, existingConcepts: out });
      if (check.valid) {
        out.push({ ...cleaned, validation: check });
      } else {
        rejectedReasons.push(`"${cleaned.thumbnailText || '(empty)'}": ${check.issues.map((item) => item.detail).join('; ')}`);
      }
    }
    return { accepted: out, rejectedReasons };
  };

  let aiAccepted = [];
  if (llm) {
    const langInstruction = isHindi
      ? 'Write "hook" and "thumbnailText" in fresh, natural everyday spoken HINDI (Devanagari script only, ZERO English A-Z letters). Count words strictly: write a COMPLETE, grammatically finished 2 to 4 word phrase (NEVER exceed 4 words / 30 chars, NEVER drop the final verb like "है" or "रुकें", and NEVER end mid-clause on "वाला", "होने", "करने", or "रुक"). Every thumbnailText MUST be clearly about THIS video\'s exact subject—never reuse generic slogans or vague suspense lines across videos. Keep "visualConcept", "primarySubject", "emotion", and "composition" in concise ENGLISH for image generators.'
      : 'Write "hook" and "thumbnailText" in punchy everyday ENGLISH using a COMPLETE 2 to 4 word phrase (max 5 short words, <= 32 chars, never an incomplete trailing clause like "BEFORE YOU" or "GOING TO", e.g., "YOUR BRAIN WON\'T STOP", "THEY\'RE LOSING INTEREST", "$0 PROFIT SECRET"). Never reuse generic boilerplate across different videos.';

    prompt = `You are a top 0.1% YouTube Thumbnail Creative Director (like MrBeast / Veritasium / Johnny Harris / Ali Abdaal packaging teams).
Design 3 distinct high-CTR 16:9 YouTube thumbnail concepts for this video:

VIDEO INPUTS:
- Video topic: ${topic || title}
- Final Title: ${title}
- Main opening hook: ${hook || title}
- Audience pain / desire: ${audiencePainDesire || 'Want clear answers and transformation'}
- Niche: ${niche || 'general'}
- Strongest emotional angle: ${meditation ? 'deep relief, safety, calm trust (NEVER fear/shock)' : emotionalAngle}

STRICT RULES:
1. One single clear visual idea per concept — no collages, no clutter, no UI screenshots, no tiny unreadable charts.
2. ${langInstruction}
3. NEVER repeat the full video title as thumbnailText! Title and thumbnailText must complement each other (title tells WHAT, thumbnail hits WHY/FEELING/STAKES in 2-5 HUGE mobile-readable words).
4. NEVER emit generic weak text like "WHY", "BEFORE AFTER", "WATCH THIS", "EVERY NIGHT", "WOULD", "ONE DECISION".
5. BAD example: "Understanding The Psychology Of Overthinking" -> GOOD example: "YOUR BRAIN WON'T STOP"
   BAD example: "Why People Ignore You" -> GOOD example: "THEY'RE LOSING INTEREST"
   Do NOT use fake clickbait the video does not deliver.
6. Specify expressive human facial emotion, clear object focal point, dramatic directional rim light, vibrant subject/background separation, and explicit dark clean negative space on either left or right so the text pops at 168x94 mobile size.
7. Make the 3 concepts genuinely different angles (A: expressive reaction/curiosity gap, B: high-stakes consequence/contrast, C: unexpected proof/turning point).

Return JSON only:
{"concepts":[{"hook":string,"thumbnailText":string,"visualConcept":string,"primarySubject":string,"emotion":string,"composition":string,"layout":"text_left_subject_right"|"text_right_subject_left"}]}`;

    try {
      const result = await call(llm, [
        { role: 'system', content: 'You engineer high-CTR YouTube thumbnails with extreme mobile clarity, zero clutter, and psychological curiosity. Reply with valid JSON only.' },
        { role: 'user', content: prompt },
      ], { temperature: 0.65 });
      if (Array.isArray(result?.concepts) && result.concepts.length) {
        planned = result.concepts;
        const firstPass = normalizeAiList(planned);
        aiAccepted = firstPass.accepted;
        if (aiAccepted.length < 3 && firstPass.rejectedReasons.length) {
          try {
            const retryResult = await call(llm, [
              { role: 'system', content: 'You engineer high-CTR YouTube thumbnails with extreme mobile clarity, zero clutter, and psychological curiosity. Reply with valid JSON only.' },
              { role: 'user', content: prompt },
              { role: 'assistant', content: JSON.stringify({ concepts: planned }) },
              {
                role: 'user',
                content: `Some concepts were rejected because they were generic or overlapped the title:\n${firstPass.rejectedReasons.join('\n')}\nGenerate ${3 - aiAccepted.length} replacement concept(s) (or all 3 fresh) whose "thumbnailText" is 100% specific to THIS video's topic ("${title}"), NOT reusable boilerplate, and distinct from: ${aiAccepted.map((c) => `"${c.thumbnailText}"`).join(', ') || 'none'}. Return JSON only: {"concepts":[...]}.`,
              },
            ], { temperature: 0.7 });
            if (Array.isArray(retryResult?.concepts) && retryResult.concepts.length) {
              aiAccepted = normalizeAiList(retryResult.concepts, aiAccepted).accepted;
            }
          } catch (retryErr) {
            console.warn(`   ⚠️ AI thumbnail correction retry skipped (${retryErr.message}).`);
          }
        }
      }
    } catch (error) {
      console.warn(`   ⚠️ AI thumbnail concept planner failed (${error.message}); using validated fallback concepts.`);
    }
  }

  const accepted = [...aiAccepted];
  // Fill any remaining slots only if AI is disabled/unavailable or produced fewer than 3 valid concepts
  for (let i = 0; i < fallbacks.length && accepted.length < 3; i++) {
    const fb = fallbacks[i] || {};
    const textMode = (noTextMode && accepted.length === 0) ? 'none' : 'overlay';
    const layout = fb.layout === 'text_right_subject_left' ? 'text_right_subject_left' : (accepted.length === 1 ? 'text_right_subject_left' : 'text_left_subject_right');
    const cleaned = {
      ...fb,
      thumbnailText: textMode === 'none' ? '' : normalizeCuratedThumbnailText(fb.thumbnailText, { language }),
      layout,
      textMode,
      palette: fb.palette || { background: '#080C16', text: '#FFFFFF', accent: '#FFD43B', highlight: '#FF4D4D' },
    };
    const check = validateThumbnailConcept(cleaned, { title, topic, hook, language, existingConcepts: accepted });
    accepted.push({ ...cleaned, validation: check });
  }

  // Ensure always 3 distinct concepts
  while (accepted.length < 3) {
    const fb = fallbacks[accepted.length % fallbacks.length];
    const textMode = (noTextMode && accepted.length === 0) ? 'none' : 'overlay';
    const entry = {
      ...fb,
      thumbnailText: textMode === 'none' ? '' : normalizeCuratedThumbnailText(fb.thumbnailText, { language }),
      textMode,
    };
    entry.validation = validateThumbnailConcept(entry, { title, topic, hook, language, existingConcepts: accepted });
    accepted.push(entry);
  }

  return accepted;
}
