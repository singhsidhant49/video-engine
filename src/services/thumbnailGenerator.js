import { evaluateTitleCandidates, scoreTitle } from './youtubeGrowthService.js';
import { conciseThumbnailText } from './creativeQuality.js';
import { planThumbnailConcepts, sanitizeCuratedThumbnailText, validateThumbnailConcept } from './thumbnailPlanner.js';

/**
 * Thumbnail and Video Packaging Generator
 *
 * Implements Section 14 of the Production Roadmap:
 * 1. 3 High-CTR Thumbnail Concepts (single subject, 3-5 punchy words, high contrast).
 * 2. YouTube Metadata Package (Curiosity title, SEO description, Chapter timestamps, Evidence bibliography).
 */

function formatTimestamp(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const HASHTAG_STOP_WORDS = new Set([
  'about', 'after', 'before', 'complete', 'create', 'explained', 'guide', 'happened', 'into',
  'landscape', 'most', 'publishable', 'shorts', 'short', 'that', 'this', 'titled', 'truth',
  'using', 'video', 'what', 'when', 'where', 'which', 'with', 'your', 'youtube',
]);

function stripPromptWrapperForHashtags(value = '') {
  return String(value || '')
    .replace(/^create a complete,\s*publishable\s+(?:youtube\s+short|landscape\s+youtube\s+video)\s+titled\s+"[^"]+"/i, '')
    .split(/\bSCRIPT CONTRACT:/i)[0]
    .trim();
}

export function buildVideoHashtags({ title = '', topic = '', niche = '', primaryKeyword = '' } = {}) {
  const cleanTopic = stripPromptWrapperForHashtags(topic);
  const phrases = [primaryKeyword, niche, title, cleanTopic];
  const tags = [];
  for (const phrase of phrases) {
    const words = String(phrase).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)
      ?.filter((word) => word.length > 2 && !HASHTAG_STOP_WORDS.has(word)) || [];
    if (!words.length) continue;
    const candidate = `#${words.slice(0, 3).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('')}`;
    if (candidate.length <= 40 && !tags.some((tag) => tag.toLowerCase() === candidate.toLowerCase())) tags.push(candidate);
    if (tags.length >= 4) break;
  }
  return tags.length ? tags : ['#EducationalVideo'];
}

/**
 * Generate 3 high-CTR thumbnail concepts and a full YouTube distribution package.
 * @param {object} plan The editorial plan.json
 * @param {object} timeline The compiled timeline.json
 * @param {object} options
 * @returns {object} Full packaging bundle
 */
export function generateVideoPackage(plan, timeline, options = {}) {
  const topic = plan.topic || 'Unknown Topic';
  const metadata = options.metadata || {};
  const seoPackage = options.seoPackage || null;
  const format = options.format || plan.format || metadata.format || 'landscape';
  const rawTitleInputs = [
    ...(metadata.source === 'channel-director' && metadata.title ? [{ text: metadata.title, angle: metadata.titleAngle || 'channel_selected' }] : []),
    ...(plan.title ? [{ text: plan.title, angle: 'plan_primary' }] : []),
    ...(metadata.titleOptions || []).map((t) => ({ text: t, angle: 'metadata_option' })),
    ...(plan.titleOptions || []).map((t) => ({ text: t, angle: 'plan_option' })),
  ];
  const titleEval = evaluateTitleCandidates(rawTitleInputs, {
    primaryKeyword: metadata.primaryKeyword || '',
    format,
    thumbnailOverlayText: metadata.thumbnailOverlayText || '',
    niche: plan.niche || '',
    contentType: metadata.contentType || plan.contentType || '',
  });
  const titleCandidates = titleEval.evaluated.map((item) => ({ value: item.text, score: item.score, angle: item.angle }));
  let title = (metadata.source === 'channel-director' && metadata.title)
    ? String(metadata.title).replace(/\s+/g, ' ').trim().slice(0, 100)
    : (titleEval.primary?.text || plan.title || topic).slice(0, 100);
  const style = plan.style || 'cinematic_dark';

  const hook = plan.scenes?.[0] || {};
  const payoff = [...(plan.scenes || [])].reverse().find((scene) => ['payoff', 'reveal', 'conclusion'].includes(scene.purpose)) || plan.scenes?.at(-1) || {};
  const statistic = plan.scenes?.find((scene) => scene.kind === 'statistic' && scene.data?.value);
  const isHindi = String(plan.language || metadata.language || 'en').toLowerCase().startsWith('hi')
    || /[\u0900-\u097F]/.test(`${title} ${hook.narration || ''}`);
  const hashtags = buildVideoHashtags({ title, topic, niche: plan.niche || '', primaryKeyword: metadata.primaryKeyword || '' });
  const heroSubject = hook.entity?.name || hook.focus || hook.visual || metadata.thumbnailConcept || topic;
  const meditation = Boolean(plan.style === 'meditation' || /meditat|breath|sleep|ध्यान|नींद/i.test(`${plan.niche || ''} ${topic}`));
  const selectedThumbnailHasNoText = meditation && metadata.thumbnailTextMode === 'none';
  const suppliedOverlayCopy = [metadata.thumbnailOverlayText, ...(metadata.thumbnailCandidates || plan.thumbnailCandidates || [])]
    .map((candidate) => conciseThumbnailText(typeof candidate === 'string' ? candidate : candidate?.overlayText))
    .filter(Boolean);
  const hookText = suppliedOverlayCopy[0]
    || conciseThumbnailText(hook.text?.headline || hook.emphasis || title)
    || conciseThumbnailText(topic)
    || '';
  const tensionCandidate = suppliedOverlayCopy.find((copy) => copy !== hookText)
    || conciseThumbnailText(hook.narration || title)
    || conciseThumbnailText(topic);
  const tensionText = tensionCandidate && tensionCandidate !== hookText
    ? tensionCandidate
    : conciseThumbnailText(topic, { maxWords: 4 }) || hookText;
  const payoffText = statistic
    ? conciseThumbnailText(`${statistic.data.value}${statistic.data.suffix || ''} ${statistic.data.label || ''}`, { maxWords: 4 })
    : conciseThumbnailText(payoff.text?.headline || payoff.emphasis || payoff.narration || title, { maxWords: 4 });
  const resolvedPayoffText = payoffText || conciseThumbnailText(topic, { maxWords: 4 }) || hookText;

  // 1. Generate 3 High-CTR Thumbnail Concepts with structured fields + validation
  const baseHook = hook.narration || metadata.spokenHook || title;
  const rawConcepts = [
    {
      conceptId: 'A_high_contrast_statement',
      style: 'bold_editorial',
      hook: baseHook,
      thumbnailText: selectedThumbnailHasNoText ? '' : hookText,
      overlayText: selectedThumbnailHasNoText ? '' : hookText,
      textMode: selectedThumbnailHasNoText ? 'none' : 'overlay',
      visualConcept: metadata.thumbnailConcept || hook.visual || `Dramatic close-up reaction showing the real stakes of ${heroSubject}, clean negative space`,
      primarySubject: heroSubject,
      mainSubject: heroSubject,
      emotion: hook.tone || 'curiosity',
      composition: '16:9 rule-of-thirds subject right, bold mobile-readable text in dark negative space left',
      layout: 'text_left_subject_right',
      palette: {
        background: '#080C16',
        text: '#FFFFFF',
        accent: '#FFD43B',
      },
      compositionTip: 'Use one dramatic focal subject on the right with crisp rim lighting and 2-5 punchy words on clean dark left space.',
      strategicBrief: metadata.thumbnailConcept || null,
    },
    {
      conceptId: 'B_tension_closeup',
      style: 'tension_closeup',
      hook: payoff.narration || baseHook,
      thumbnailText: tensionText,
      overlayText: tensionText,
      textMode: 'overlay',
      visualConcept: `High-contrast spotlight detail of ${heroSubject} revealing sudden tension and emotional urgency`,
      primarySubject: heroSubject,
      mainSubject: heroSubject,
      emotion: 'tension',
      composition: '16:9 intense focal subject left, dark uncluttered contrast negative space right',
      layout: 'text_right_subject_left',
      palette: {
        background: '#080912',
        text: '#FFFFFF',
        accent: '#FF4D4D',
      },
      compositionTip: 'Crop tightly around the most expressive subject or story-critical object; place concise text in clean negative space.',
    },
    {
      conceptId: 'C_payoff_proof',
      style: 'payoff_proof',
      hook: payoff.narration || topic,
      thumbnailText: resolvedPayoffText,
      overlayText: resolvedPayoffText,
      textMode: 'overlay',
      visualConcept: `Clear single physical proof or turning-point moment around ${payoff.entity?.name || payoff.visual || heroSubject}`,
      primarySubject: payoff.entity?.name || payoff.focus || payoff.visual || heroSubject,
      mainSubject: payoff.entity?.name || payoff.focus || payoff.visual || heroSubject,
      emotion: 'intrigue',
      composition: '16:9 dominant focal object right, clean dark high-contrast text column left',
      layout: 'text_left_subject_right',
      palette: {
        background: '#08111F',
        text: '#FFFFFF',
        accent: '#38BDF8',
      },
      compositionTip: 'Use the clearest evidence or payoff frame with one visual focal point; never add fake charts, interface mockups, or decorative clutter.',
    },
  ];
  const thumbnailConcepts = rawConcepts.map((item, idx) => ({
    ...item,
    validation: validateThumbnailConcept(item, {
      title,
      topic,
      hook: baseHook,
      language: isHindi ? 'hi' : 'en',
      existingConcepts: rawConcepts.slice(0, idx),
    }),
  }));

  // 2. Generate Chapters from Timeline Scenes
  const fps = timeline.fps || 30;
  const chapters = [];

  const timelineScenes = timeline.clips || timeline.scenes || [];
  const planScenes = plan.scenes || [];
  let priorSectionId = null;
  timelineScenes.forEach((scene, index) => {
    const authored = planScenes.find((item) => item.id === scene.sceneId || item.id === scene.id) || planScenes[index] || {};
    const sectionId = scene.sectionId || authored.sectionId || null;
    const startsSection = index === 0
      || authored.section === true
      || authored.startsSection === true
      || authored.kind === 'chapter'
      || (sectionId != null && sectionId !== priorSectionId);
    priorSectionId = sectionId;
    if (!startsSection) return;
    const sceneStartSec = Number.isFinite(scene.from) ? scene.from / fps : 0;
    let chapterTitle = authored.data?.title || authored.text?.headline || authored.title || '';
    if (index === 0) {
      chapterTitle = meditation
        ? (isHindi ? 'शुरुआत और गहरी साँस' : 'Arrival & Breath')
        : (isHindi ? 'शुरुआत' : 'Introduction');
    } else if (!chapterTitle && authored.narration) {
      chapterTitle = authored.narration.split(/[.!?।]/)[0].split(/\s+/).slice(0, 7).join(' ');
    }
    if (!chapterTitle) chapterTitle = isHindi ? `अध्याय ${chapters.length + 1}` : `Section ${chapters.length + 1}`;

    chapters.push({
      time: formatTimestamp(sceneStartSec),
      seconds: Number(sceneStartSec.toFixed(1)),
      title: chapterTitle.charAt(0).toUpperCase() + chapterTitle.slice(1),
    });
  });

  // 3. Evidence Sources List
  const evidenceSources = (plan.scenes || [])
    .filter((s) => s.source?.url || s.entity?.wikipedia || s.data?.source || (s.kind === 'quote' && s.data?.author))
    .map((s) => {
      if (s.source?.url) {
        return { type: 'reference', name: s.source.label || 'Source', reference: s.source.url };
      }
      if (s.entity?.wikipedia) {
        return { type: 'entity', name: s.entity.name, reference: `https://en.wikipedia.org/wiki/${encodeURIComponent(s.entity.wikipedia)}` };
      }
      if (s.data?.source) {
        return { type: 'evidence', claim: s.narration, source: s.data.source };
      }
      if (s.kind === 'quote' && s.data?.author) {
        return { type: 'quote', speaker: s.data.author, context: s.data.quote };
      }
      return null;
    })
    .filter(Boolean);

  // 4. Clean viewer-facing SEO description (never cut mid-word or leak debug disclaimers)
  const sentences = String(plan.script || '')
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let openingSummary = '';
  for (const sentence of sentences) {
    if (openingSummary && (openingSummary.length + sentence.length + 1) > 280) break;
    openingSummary = openingSummary ? `${openingSummary} ${sentence}` : sentence;
    if (openingSummary.length >= 120) break;
  }
  if (!openingSummary && plan.script) {
    openingSummary = String(plan.script).trim().slice(0, 220).replace(/\s+\S*$/, '');
  }

  const includeShortsHashtag = options.includeShortsHashtag !== undefined
    ? Boolean(options.includeShortsHashtag)
    : metadata.includeShortsHashtag !== false;
  const finalHashtags = format === 'shorts' && includeShortsHashtag && !hashtags.some((tag) => /^#shorts$/i.test(tag))
    ? ['#Shorts', ...hashtags].slice(0, 5)
    : hashtags;
  const englishSearchTerms = [...new Set([
    metadata.primaryKeyword,
    plan.niche,
    ...String(topic || '').replace(/[^\x20-\x7E]+/g, ' ').trim().split(/\s+/).filter((w) => w.length > 3).slice(0, 4),
  ].map((v) => String(v || '').replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 4);
  const bilingualBlock = isHindi
    ? (seoPackage?.bilingualSummary
      ? `\n${seoPackage.bilingualSummary}`
      : (englishSearchTerms.length
        ? `\n${englishSearchTerms.join(' — ')} explained in Hindi.`
        : null))
    : null;
  const isSleepListening = meditation || /sleep|bedtime|insomnia|नींद/i.test(`${plan.niche || ''} ${topic}`);
  const ctaLine = seoPackage?.ctaLine !== undefined
    ? seoPackage.ctaLine
    : (isSleepListening
      ? ''
      : (isHindi
        ? '💬 कमेंट में अपनी राय बताएं, और ऐसे ही वीडियो के लिए सब्सक्राइब करें।'
        : '💬 Share your thoughts below and subscribe for more.'));
  const contextDisclaimer = seoPackage?.disclaimer
    || (/finance|invest|money|stock|crypto|tax/i.test(`${plan.niche || ''} ${topic}`)
      ? 'Disclaimer: Educational content only, not financial or investment advice.'
      : /health|medical|symptom|diet|nutrition|therapy/i.test(`${plan.niche || ''} ${topic}`)
        ? 'Disclaimer: Educational information only, not medical advice.'
        : /book\s*summar/i.test(`${plan.niche || ''}`)
          ? 'Note: Independent educational commentary & summary.'
          : '');

  // YouTube Key Moments require >= 3 chapters starting at 00:00 and >= 10s apart
  const spacedChapters = [];
  for (const ch of chapters) {
    if (spacedChapters.length === 0 || (ch.seconds - spacedChapters.at(-1).seconds) >= 10) {
      spacedChapters.push(ch);
    }
  }
  const formattedChapters = spacedChapters.map((c, idx) => {
    const label = idx === 0 && /^(introduction|शुरुआत)$/i.test(c.title) && metadata.primaryKeyword
      ? metadata.primaryKeyword.charAt(0).toUpperCase() + metadata.primaryKeyword.slice(1)
      : c.title;
    return `${c.time} - ${label}`;
  });

  const openingLine = seoPackage?.seoHook || openingSummary || title;
  const takeawayBlock = format !== 'shorts' && Array.isArray(seoPackage?.keyTakeaways) && seoPackage.keyTakeaways.length
    ? ['', isHindi ? '📌 इस वीडियो में जानें:' : '📌 What You Will Discover:', ...seoPackage.keyTakeaways.map((t) => `• ${t}`)].join('\n')
    : null;

  const descriptionParts = [
    openingLine,
    takeawayBlock,
    bilingualBlock,
    ...(format !== 'shorts' && spacedChapters.length >= 3
      ? ['', '⏱️ CHAPTERS:', formattedChapters.join('\n')]
      : []),
    ...(evidenceSources.length
      ? ['', '🔍 SOURCES & REFERENCES:', evidenceSources.map((e) => `- ${e.name || e.claim || e.speaker}: ${e.reference || e.source || ''}`).join('\n')]
      : []),
    ...(contextDisclaimer ? ['', contextDisclaimer] : []),
    ...(ctaLine ? ['', ctaLine] : []),
    ...(finalHashtags.length ? [finalHashtags.join(' ')] : []),
  ].filter((part) => part !== null && part !== undefined && part !== false && part !== '');

  const description = descriptionParts.join('\n').trim();
  const sceneEntities = (plan.scenes || []).map((s) => s.entity?.name).filter(Boolean);
  const tags = [...new Set([
    ...(format === 'shorts' && includeShortsHashtag ? ['Shorts'] : []),
    ...(Array.isArray(seoPackage?.seoTags) ? seoPackage.seoTags : []),
    metadata.primaryKeyword,
    plan.niche,
    ...sceneEntities,
  ].map((tag) => String(tag || '').trim().slice(0, 30)).filter(Boolean))].slice(0, 15);

  return {
    metadataVersion: 2,
    title,
    titleAlternatives: titleEval.alternatives.map((a) => a.text),
    titleEvaluation: titleEval,
    format,
    titleOptions: titleCandidates.slice(0, 5).map((item) => item.value),
    titleScores: titleCandidates.slice(0, 5),
    topic,
    thumbnails: thumbnailConcepts,
    chapters,
    evidenceSources,
    description,
    tags,
    pinnedComment: seoPackage?.pinnedComment || '',
    strategy: {
      trafficStrategy: metadata.trafficStrategy || null,
      primaryKeyword: metadata.primaryKeyword || null,
      thumbnailConcept: metadata.thumbnailConcept || null,
      hashtags: finalHashtags,
    },
  };
}

/**
 * Upgrades videoPackage thumbnails right before rendering using the AI
 * Thumbnail Concept Planner & validator so text is 2–5 curiosity words,
 * visuals have one strong focal subject, and generic boilerplate is rejected.
 */
export async function enhanceVideoPackageWithThumbnails({
  videoPackage,
  plan = {},
  metadata = {},
  channelProfile = {},
  llm,
  call,
} = {}) {
  if (!videoPackage) return videoPackage;
  const title = videoPackage.title || plan.title || plan.topic || '';
  const topic = plan.topic || videoPackage.topic || title;
  const hook = plan.scenes?.[0]?.narration || metadata.spokenHook || '';
  const language = plan.language || channelProfile?.language || 'en';
  const meditation = Boolean(
    channelProfile?.productionDefaults?.contentType === 'meditation'
    || channelProfile?.contentType === 'meditation'
    || plan.style === 'meditation'
    || /meditat|breath|sleep|ध्यान|नींद/i.test(`${plan.niche || ''} ${topic}`),
  );
  const audiencePainDesire = (Array.isArray(channelProfile?.audiencePainPoints) ? channelProfile.audiencePainPoints.join('; ') : '')
    || channelProfile?.targetAudience
    || '';
  const emotionalAngle = meditation
    ? 'deep calm relief and safety'
    : (plan.scenes?.[0]?.tone || metadata.titleAngle || 'curiosity and immediate stakes');

  const scriptSummary = (plan.scenes || []).map((s) => s.narration).filter(Boolean).slice(0, 4).join(' ').slice(0, 500);
  const planned = await planThumbnailConcepts({
    title,
    topic,
    hook,
    scriptSummary,
    audiencePainDesire,
    emotionalAngle,
    niche: plan.niche || channelProfile?.niche || '',
    language,
    meditation,
    metadata,
    existing: videoPackage.thumbnails || [],
    ...(llm !== undefined ? { llm } : {}),
    ...(call !== undefined ? { call } : {}),
  });

  // Only keep explicit manual/user-edited custom overlayText when the user
  // deliberately edited packaging AND it satisfies strict click/curiosity rules.
  const isHindiManual = String(language || 'en').toLowerCase().startsWith('hi') || /[\u0900-\u097F]/.test(`${title} ${metadata.thumbnailOverlayText || ''}`);
  const manualOverride = metadata.packagingEdited && metadata.thumbnailOverlayText
    ? sanitizeCuratedThumbnailText(metadata.thumbnailOverlayText, { maxWords: isHindiManual ? 7 : 5, maxCharacters: isHindiManual ? 44 : 34, language })
    : '';
  const manualOverrideCheck = manualOverride
    ? validateThumbnailConcept({ ...planned[0], thumbnailText: manualOverride, overlayText: manualOverride }, { title, topic, hook, language, meditation })
    : null;

  const merged = planned.map((concept, index) => {
    const existing = videoPackage.thumbnails?.[index] || {};
    const useManual = index === 0 && manualOverrideCheck?.valid;
    const text = concept.textMode === 'none'
      ? ''
      : (useManual ? manualOverride : concept.thumbnailText);
    return {
      ...existing,
      conceptId: existing.conceptId || ['A_high_contrast_statement', 'B_tension_closeup', 'C_payoff_proof'][index],
      style: existing.style || ['bold_editorial', 'tension_closeup', 'payoff_proof'][index],
      thumbnailStyle: concept.thumbnailStyle || existing.thumbnailStyle || (meditation ? 'calm_meditation' : ['emotional', 'conceptual', 'minimalist_bold'][index]),
      hook: concept.hook,
      thumbnailText: text,
      overlayText: text,
      textMode: concept.textMode,
      visualConcept: concept.visualConcept,
      strategicBrief: concept.visualConcept,
      primarySubject: concept.primarySubject,
      mainSubject: concept.primarySubject,
      emotion: concept.emotion,
      composition: concept.composition,
      layout: concept.layout,
      palette: concept.palette || existing.palette,
      compositionTip: concept.composition,
      validation: concept.validation,
      qualityScore: concept.qualityScore || null,
    };
  });

  return {
    ...videoPackage,
    format: videoPackage.format || plan.format || metadata.format || 'landscape',
    thumbnails: merged,
    strategy: {
      ...(videoPackage.strategy || {}),
      thumbnailConcept: merged[0]?.visualConcept || videoPackage.strategy?.thumbnailConcept || null,
    },
  };
}
