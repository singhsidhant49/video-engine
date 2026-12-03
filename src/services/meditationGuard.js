/**
 * Shared guardrails for Meditation, Sleep Sanctuary, Breathwork, Somatic Relaxation,
 * and Guided Affirmation channels. Ensures automated pipelines never emit documentary,
 * mistake/secret clickbait, or retention-trick hooks when producing serene content.
 */

export const MEDITATION_HOOK_FORMULAS = Object.freeze([
  'present_moment_invitation',
  'felt_need_validation',
  'guided_outcome',
]);

export const NON_MEDITATION_CLICKBAIT_RE = /\b(mistake|mistakes|hidden|secret|secrets|wrong|why most people|nobody shows|nobody tells|changes everything|blueprint|three facts|contradiction|lie|lies|scam|trap|warning|shocking|exposed|dark truth|psychological trick|retention-engineered)\b/i;

export const NON_MEDITATION_HINDI_CLICKBAIT_RE = /(गलतियाँ|गलती|छिपा सच|असली सच|क्यों काम नहीं|धोखा|झूठ|तीन बातें|यहीं चूक|राज़)/;

export const NON_MEDITATION_HOOK_FORMULAS = new Set([
  'countdown_enigma',
  'system_blueprint',
  'before_after_contrast',
  'contrarian',
  'the_unspoken_rule',
  'curiosity_gap',
  'outcome_reveal',
  'threat_urgency',
]);

export function collapseAdjacentRepeatedWords(value = '') {
  return String(value || '')
    .replace(/\b([A-Za-z\u0900-\u097F]+)(?:\s+\1)+\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanMeditationTopicPhrase(value, fallback = 'deep calm') {
  const cleaned = collapseAdjacentRepeatedWords(String(value || '')
    .replace(/^(?:the\s+)?(?:hidden|secret)\s+/i, '')
    .replace(/\b(mistakes?|secrets?|blueprints?|truth|lies|wrong|why most people get)\b/gi, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' '))
    .trim();
  return cleaned || fallback;
}

export function isNonMeditationClickbait(value = '') {
  const text = String(value || '').trim();
  if (!text) return false;
  return NON_MEDITATION_CLICKBAIT_RE.test(text) || NON_MEDITATION_HINDI_CLICKBAIT_RE.test(text);
}

export function detectMeditationPracticeKind(text = '') {
  const value = String(text || '').toLowerCase();
  if (/(affirmation|affirmations|self[- ]worth|gratitude|confidence|inner peace|अफर्मेशन|सकारात्मक)/.test(value)) {
    return 'affirmation';
  }
  if (/(sleep|insomnia|bedtime|slumber|night|rest|dream|नींद|अनिद्रा|सोने)/.test(value)) {
    return 'sleep';
  }
  if (/(breath|breathing|breathwork|pranayama|inhale|exhale|साँस|प्राणायाम)/.test(value)) {
    return 'breathwork';
  }
  if (/(body scan|somatic|muscle|unwind|unclench|tension|रिलैक्स|शरीर)/.test(value)) {
    return 'body_scan';
  }
  return 'guided_meditation';
}

function toTitleCasePhrase(text = '') {
  const minor = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'with']);
  return String(text || '')
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      if (!word) return '';
      const lower = word.toLowerCase();
      if (index > 0 && minor.has(lower)) return lower;
      if (/^[0-9]+-/.test(word)) {
        return word.split('-').map((part, pIdx) => (pIdx === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())).join('-');
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .filter(Boolean)
    .join(' ');
}

export function buildSereneMeditationPackaging({
  topic = '',
  pillar = '',
  primaryKeyword = '',
  durationSeconds = 60,
  isHindi = false,
  variantIndex = 0,
} = {}) {
  const rawFocus = cleanMeditationTopicPhrase(pillar || primaryKeyword || topic, isHindi ? 'गहरी शांति' : 'inner calm');
  const displayFocus = isHindi ? rawFocus : toTitleCasePhrase(rawFocus);
  const practiceKind = detectMeditationPracticeKind(`${pillar} ${primaryKeyword} ${topic}`);
  const mins = Math.max(1, Math.round(Number(durationSeconds || 60) / 60));

  if (isHindi) {
    const hindiTitles = practiceKind === 'affirmation'
      ? [
          `${rawFocus} के लिए शांत पॉजिटिव अफर्मेशन`,
          'मन शांत करने वाले गहरे सकारात्मक विचार',
          'सुकून और आत्म-शांति का छोटा ध्यान सत्र',
        ]
      : practiceKind === 'sleep'
        ? [
            `${rawFocus}: गहरी नींद का शांत ध्यान`,
            'सोने से पहले मन को शांत करने का गाइडेड मेडिटेशन',
            'रात की गहरी शांति और सुकून भरी नींद',
          ]
        : [
            `${rawFocus} के लिए गाइडेड मेडिटेशन और साँस अभ्यास`,
            'भीतर की शांति महसूस करने का शांत ध्यान सत्र',
            'तनाव छोड़ें: धीमी साँस और सुकून का अभ्यास',
          ];

    const selectedTitle = hindiTitles[variantIndex % hindiTitles.length];
    return {
      practiceKind,
      title: selectedTitle,
      hookFormula: MEDITATION_HOOK_FORMULAS[variantIndex % MEDITATION_HOOK_FORMULAS.length],
      spokenHook: practiceKind === 'affirmation'
        ? 'आराम से बैठ जाएँ या लेट जाएँ, कंधों को ढीला छोड़ें, और मेरे साथ यह शांत वाक्य दोहराएँ: मैं इस पल में सुरक्षित और शांत हूँ।'
        : 'अगर सहज लगे तो आँखें बंद करें, कंधों को ढीला छोड़ें, और नाक से एक धीमी गहरी साँस अंदर लें।',
      narrativeArc: 'शरीर को आराम से स्थिर करना -> धीमी साँस और सकारात्मक ध्यान अभ्यास -> बीच-बीच में सहज मौन (intentional silence) -> कोमल समापन और शांति।',
      titleCandidates: hindiTitles.map((text, idx) => ({
        text,
        angle: idx === 0 ? 'guided_invitation' : idx === 1 ? 'affirmation_calm' : 'sleep_restoration',
        score: 88 - idx * 2,
        selected: idx === 0,
      })),
      thumbnailCandidates: [
        {
          concept: 'Warm golden twilight horizon over still reflective water, tranquil minimalist sanctuary mood with serene negative space.',
          variant: 'calm_meditation',
          overlayText: 'गहरी शांति पाएं',
          selected: true,
        },
        {
          concept: 'Gentle candlelight glow in a peaceful dusk meditation room, soft mist and quiet warmth.',
          variant: 'calm_meditation',
          overlayText: 'धीमी साँस लें',
          selected: false,
        },
        {
          concept: 'Peaceful person seated in serene forest morning light, eyes softly closed, gentle rim glow.',
          variant: 'calm_meditation',
          overlayText: 'मन को शांत करें',
          selected: false,
        },
      ],
    };
  }

  const timeTag = durationSeconds >= 120 ? `${mins}-Minute ` : '';
  const enTitles = practiceKind === 'affirmation'
    ? [
        `${timeTag}Calming Affirmations for ${displayFocus}`,
        `Guided Affirmations to Soften Overwhelm & Restore Calm`,
        `Gentle Daily Affirmations for Nervous System Peace`,
      ]
    : practiceKind === 'sleep'
      ? [
          `${timeTag}Guided Sleep Meditation for Deep Rest`,
          `Soft Rain & Guided Body Scan for Peaceful Sleep`,
          `Let Go of the Day: Calm Bedtime Sleep Sanctuary`,
        ]
      : practiceKind === 'breathwork'
        ? [
            `${timeTag}Guided Breathwork Reset for ${displayFocus}`,
            `Slow Exhales: A Gentle Guided Breathing Practice`,
            `Calm Your Nervous System: Guided Breath & Stillness`,
          ]
        : [
            `${timeTag}Guided Meditation for ${displayFocus}`,
            `Guided Breath & Affirmations to Quiet a Busy Mind`,
            `Soften Tension: A Peaceful Mindfulness & Body Scan`,
          ];

  const selectedTitle = enTitles[variantIndex % enTitles.length];
  const spokenHook = practiceKind === 'affirmation'
    ? 'Allow your shoulders to soften, take one unhurried breath in, and gently let these calming affirmations settle: I am safe, grounded, and allowed to rest.'
    : 'If it feels comfortable, let your eyes rest closed, soften your jaw and shoulders, and follow one slow gentle breath in through your nose.';

  return {
    practiceKind,
    title: selectedTitle,
    hookFormula: MEDITATION_HOOK_FORMULAS[variantIndex % MEDITATION_HOOK_FORMULAS.length],
    spokenHook,
    narrativeArc: 'Unhurried arrival and physical softening -> gentle guided breathing, affirmations, or somatic body scan -> spacious intentional silence -> soft closing stillness.',
    titleCandidates: enTitles.map((text, idx) => ({
      text,
      angle: idx === 0 ? 'guided_invitation' : idx === 1 ? 'affirmation_calm' : 'somatic_sanctuary',
      score: 90 - idx * 2,
      selected: idx === 0,
    })),
    thumbnailCandidates: [
      {
        concept: `Serene twilight water reflections and warm candle glow in a tranquil meditation sanctuary representing ${rawFocus}, calm spacious composition.`,
        variant: 'calm_meditation',
        overlayText: practiceKind === 'sleep' ? 'PEACEFUL SLEEP' : practiceKind === 'affirmation' ? 'I AM AT PEACE' : 'BREATHE & REST',
        selected: true,
      },
      {
        concept: 'Peaceful silhouette seated in soft golden dawn mist beneath gentle trees, tranquil serene lighting.',
        variant: 'calm_meditation',
        overlayText: 'QUIET YOUR MIND',
        selected: false,
      },
      {
        concept: 'Soft moonlit lake horizon in deep twilight indigo, calm stillness, zero visual clutter.',
        variant: 'calm_meditation',
        overlayText: 'DEEP STILLNESS',
        selected: false,
      },
    ],
  };
}

export function sanitizeMeditationIdea(idea = {}, { channel = {}, isHindi = false } = {}) {
  if (!idea || typeof idea !== 'object') return idea;
  const fallbackPkg = buildSereneMeditationPackaging({
    topic: idea.title || idea.primaryKeyword || idea.contentPillar,
    pillar: idea.contentPillar,
    primaryKeyword: idea.primaryKeyword,
    durationSeconds: idea.durationSeconds,
    isHindi,
  });

  const needsTitleRepair = !idea.title || isNonMeditationClickbait(idea.title);
  const needsHookRepair = !idea.spokenHook || isNonMeditationClickbait(idea.spokenHook) || !/(breathe|breath|settle|soften|comfortable|gently|mind|body|stillness|affirmation|safe|साँस|शांत|आराम|सुरक्षित)/i.test(idea.spokenHook);
  const needsArcRepair = !idea.narrativeArc || isNonMeditationClickbait(idea.narrativeArc) || !/silence|stillness|मौन/i.test(idea.narrativeArc);
  const needsThumbRepair = !idea.thumbnailConcept || isNonMeditationClickbait(idea.thumbnailConcept) || /clock|angry|furious|frustrated|mistake|office at night/i.test(idea.thumbnailConcept);

  const safeTitleCandidates = Array.isArray(idea.titleCandidates)
    ? idea.titleCandidates
        .map((c) => ({ ...c, text: collapseAdjacentRepeatedWords(c.text) }))
        .filter((c) => c.text && !isNonMeditationClickbait(c.text))
    : [];
  const finalTitleCandidates = safeTitleCandidates.length
    ? safeTitleCandidates
    : fallbackPkg.titleCandidates;

  let nextTitle = collapseAdjacentRepeatedWords(idea.title || '');
  if (needsTitleRepair) {
    const cleanSelected = finalTitleCandidates.find((c) => c.selected)?.text || finalTitleCandidates[0]?.text;
    nextTitle = cleanSelected || fallbackPkg.title;
  }

  const preserveBlankManualThumb = Boolean(idea.packagingEdited)
    && Array.isArray(idea.thumbnailCandidates)
    && idea.thumbnailCandidates.some((c) => c.selected && !String(c.overlayText || '').trim());

  const existingSafeThumbs = Array.isArray(idea.thumbnailCandidates)
    ? idea.thumbnailCandidates.filter((c) => (
        !isNonMeditationClickbait(c.overlayText)
        && !isNonMeditationClickbait(c.concept)
        && !/^(?:WHY\?|BEFORE \/ AFTER|10 MINUTES WASTED|THE MISSING STEP)$/i.test(String(c.overlayText || '').trim())
      ))
    : [];

  const nextThumbnailCandidates = preserveBlankManualThumb
    ? idea.thumbnailCandidates
    : (existingSafeThumbs.length && !needsThumbRepair ? existingSafeThumbs : fallbackPkg.thumbnailCandidates);

  const selectedThumb = nextThumbnailCandidates.find((c) => c.selected) || nextThumbnailCandidates[0];
  const hookFormula = NON_MEDITATION_HOOK_FORMULAS.has(idea.hookFormula) || !MEDITATION_HOOK_FORMULAS.includes(idea.hookFormula)
    ? fallbackPkg.hookFormula
    : idea.hookFormula;

  return {
    ...idea,
    title: nextTitle,
    hookFormula,
    spokenHook: needsHookRepair ? fallbackPkg.spokenHook : collapseAdjacentRepeatedWords(idea.spokenHook),
    narrativeArc: needsArcRepair ? fallbackPkg.narrativeArc : idea.narrativeArc,
    primaryKeyword: cleanMeditationTopicPhrase(idea.primaryKeyword || idea.contentPillar || nextTitle, fallbackPkg.title),
    contentPillar: collapseAdjacentRepeatedWords(idea.contentPillar || channel?.contentPillars?.[0] || 'guided meditation'),
    thumbnailConcept: needsThumbRepair ? (selectedThumb?.concept || fallbackPkg.thumbnailCandidates[0].concept) : idea.thumbnailConcept,
    titleCandidates: finalTitleCandidates.map((c, idx) => ({
      ...c,
      selected: c.text === nextTitle || (idx === 0 && !finalTitleCandidates.some((x) => x.text === nextTitle)),
    })),
    thumbnailCandidates: nextThumbnailCandidates.map((c, idx) => ({
      ...c,
      selected: selectedThumb ? c === selectedThumb : idx === 0,
    })),
    packagingExperiment: {
      ...(idea.packagingExperiment || {}),
      titleAngle: idea.packagingExperiment?.titleAngle && !NON_MEDITATION_HOOK_FORMULAS.has(idea.packagingExperiment.titleAngle)
        ? idea.packagingExperiment.titleAngle
        : 'guided_invitation',
      hookVariant: hookFormula,
      thumbnailVariant: preserveBlankManualThumb ? (selectedThumb?.variant || 'calm_meditation') : 'calm_meditation',
    },
  };
}
