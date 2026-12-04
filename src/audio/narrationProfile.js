const DIRECT_MEDITATION_RE = /\b(?:meditat(?:e|ion|ive)?|mindfulness|body scan|breathing exercise|guided relaxation|sleep meditation|bedtime meditation|sleep story)\b|ध्यान|मेडिटेशन|प्राणायाम|गहरी नींद के लिए/i;
const CALM_CUE_RE = /\b(?:guided|gentle|calming|relax(?:ation|ing)?|bedtime|deep sleep)\b|शांत|सुकून|आराम|धीम|गाइडेड/i;
const REST_CUE_RE = /\b(?:sleep|breath(?:e|ing)?|rest|unwind)\b|नींद|सोने|सांस|विश्राम/i;
const WELLNESS_RE = /\b(?:wellness|meditation|relaxation|sleep channel)\b|ध्यान|शांति|नींद/i;

const finitePositive = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

export const CONTENT_TYPE_DEFAULT_SPEEDS = Object.freeze({
  meditation: 0.76,
  audiobook: 0.94,
  documentary: 1.0,
  investigative: 1.0,
  story: 1.0,
  explainer: 1.0,
  educational: 1.0,
  tutorial: 1.0,
  motivational: 1.0,
  business: 1.0,
  finance: 1.0,
  psychology: 1.0,
  science: 1.0,
  technology: 1.0,
  tech: 1.0,
  mystery: 1.0,
  horror: 1.0,
});

export function isMeditationNarration({ topic = '', niche = '', contentType = '' } = {}) {
  if (contentType === 'meditation') return true;
  if (contentType === 'audiobook') return false;
  const text = `${niche} ${topic}`;
  return DIRECT_MEDITATION_RE.test(text)
    || (CALM_CUE_RE.test(text) && REST_CUE_RE.test(text))
    || (WELLNESS_RE.test(niche) && REST_CUE_RE.test(topic));
}

/**
 * Detect meditation subprofile: guided (0.76x), sleep (0.76x), quick mindfulness (0.82x).
 */
export function resolveMeditationSubprofile({ topic = '', niche = '' } = {}) {
  const topicLower = String(topic || '').toLowerCase();
  const nicheLower = String(niche || '').toLowerCase();
  // 1. Give priority to explicit topic keywords:
  if (/\b(?:morning|wake\s*up|wake|energy|alert|daytime|work\s+break|focus|quick|micro|reset|5\s*min(?:ute)?)\b|सुबह|जाग|ऊर्जा|फोकस|तुरंत|ब्रेक/i.test(topicLower)) {
    return 'quick_mindfulness';
  }
  if (/\b(?:sleep|bedtime|deep\s+sleep|unwind|night|drift\s+off|insomnia)\b|नींद|सोने|रात|गहरी नींद/i.test(topicLower)) {
    return 'sleep';
  }
  // 2. Fall back to niche cues if the topic itself is neutral:
  if (/\b(?:sleep|bedtime|night|drift\s+off|insomnia)\b|नींद|सोने|रात/i.test(nicheLower)) {
    return 'sleep';
  }
  if (/\b(?:morning|daytime|quick|focus)\b|सुबह|फोकस/i.test(nicheLower)) {
    return 'quick_mindfulness';
  }
  return 'guided';
}

/** Resolve cadence before script budgeting and TTS so calm content is authored
 * for a slow delivery instead of being slowed only after duration QC fails. */
export function resolveNarrationProfile({
  topic = '',
  niche = '',
  contentType = '',
  format = 'landscape',
  language = 'en',
  baseSpeed = null,
  meditationSpeed = 0.76,
} = {}) {
  const isHindi = String(language || 'en').trim().toLowerCase().startsWith('hi');
  const isShorts = format === 'shorts';
  const defaultBaseSpeed = 1.0;
  const normalSpeed = finitePositive(baseSpeed, defaultBaseSpeed);
  const meditation = isMeditationNarration({ topic, niche, contentType });

  let speed;
  let minimumRepairSpeed;
  let id;
  let subprofile = null;

  if (meditation) {
    subprofile = resolveMeditationSubprofile({ topic, niche });
    id = subprofile === 'sleep' ? 'sleep_meditation' : (subprofile === 'quick_mindfulness' ? 'quick_mindfulness' : 'guided_meditation');
    
    // Default 0.76x for guided and sleep meditation, 0.82x for quick mindfulness
    let targetMedSpeed = meditationSpeed;
    if (isShorts) {
      targetMedSpeed = 0.96; // Calm and intelligible, while still compact enough for Shorts
    } else if (meditationSpeed === 0.76 || meditationSpeed === 0.80 || meditationSpeed === 0.58) {
      if (subprofile === 'sleep') targetMedSpeed = 0.76;
      else if (subprofile === 'quick_mindfulness') targetMedSpeed = 0.82;
      else targetMedSpeed = 0.76;
    }

    speed = Math.min(normalSpeed, finitePositive(targetMedSpeed, isShorts ? 1.02 : 0.76));
    // Articulation suffers below 0.72x on Kokoro; tranquility comes from silence pauses
    minimumRepairSpeed = isShorts ? 0.85 : 0.72;
  } else if (contentType && CONTENT_TYPE_DEFAULT_SPEEDS[contentType]) {
    id = contentType;
    const mapped = CONTENT_TYPE_DEFAULT_SPEEDS[contentType];
    speed = typeof mapped === 'function' ? mapped(format) : mapped;
    minimumRepairSpeed = isShorts ? 0.94 : 0.92;
  } else {
    id = 'standard';
    speed = normalSpeed;
    minimumRepairSpeed = isShorts ? 0.94 : 0.92;
  }

  // Content-aware speech budgeting calibrated at natural 1.0x cadence:
  // - Shorts: ~150-165 WPM (crisp, natural delivery without robotic rushing)
  // - Long-form/Landscape: ~150-159 WPM (smooth, conversational narration)
  // - Meditation: ~70-75 WPM (effective rate accounting for intentional silence pauses)
  const speechRateWps = meditation
    ? (isShorts ? Number((2.10 * speed).toFixed(2)) : Number((1.55 * speed).toFixed(2)))
    : isShorts
      ? Number(((isHindi ? 2.50 : 2.75) * speed).toFixed(2))
      : Number(((isHindi ? 2.65 : 2.50) * speed).toFixed(2));

  const targetLufs = meditation
    ? -18
    : ['audiobook', 'story', 'mystery', 'horror'].includes(contentType)
      ? -17
      : contentType === 'motivational'
        ? -15.5
        : -16;

  const maxPeakDb = meditation ? -2 : -1.5;

  const delivery = meditation
    ? 'soft_spacious'
    : ['documentary', 'investigative'].includes(contentType)
      ? 'measured_authoritative'
      : ['mystery', 'horror'].includes(contentType)
        ? 'tense_suspenseful'
        : contentType === 'motivational'
          ? (isShorts ? 'high_energy_punchy' : 'energetic_controlled')
          : ['story', 'audiobook'].includes(contentType)
            ? 'warm_narrative'
            : (isShorts ? 'energetic_engaging' : 'clear_conversational');

  return {
    id,
    meditation,
    subprofile,
    speed: Number(speed.toFixed(3)),
    minimumRepairSpeed,
    speechRateWps,
    targetLufs,
    maxPeakDb,
    delivery,
  };
}
