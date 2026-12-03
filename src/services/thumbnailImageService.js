import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/index.js';
import { generateIdeogramImage } from './ideogramService.js';
import { generateFluxImage } from './replicateService.js';
import {
  THUMBNAIL_STYLE_CATALOG,
  normalizeThumbnailStyle,
  sanitizeVisualConceptNoText,
} from './thumbnailPlanner.js';

export function isIdeogramFallbackEligibleError(error) {
  const message = String(error?.message || error || '');
  return /credit balance ran out|insufficient[_ ]funds|payment required|HTTP 402|\(402\)|IDEOGRAM_API_KEY is not configured|authentication failed|HTTP 401|HTTP 429|rate limit|timeout|timed out|Ideogram API error/i.test(message);
}

/**
 * Crafts a high-CTR YouTube thumbnail composition prompt tailored to the
 * concept's visual layout (leaving clean negative space when overlay text is used).
 */
export function buildThumbnailHeroPrompt({
  concept = {},
  title = '',
  topic = '',
  niche = '',
  format = 'landscape',
  meditation = false,
} = {}) {
  const rawVisualConcept = String(concept.visualConcept || concept.strategicBrief || concept.mainSubject || topic || title).trim();
  const visualConcept = sanitizeVisualConceptNoText(rawVisualConcept) || String(concept.primarySubject || concept.mainSubject || topic || 'expressive focal subject').trim();
  const primarySubject = String(concept.primarySubject || concept.mainSubject || '').trim();
  const emotion = String(concept.emotion || (meditation ? 'peaceful calm and gentle relief' : 'curiosity and intense realization')).trim();
  const composition = sanitizeVisualConceptNoText(String(concept.composition || '').trim());
  const textSide = concept.layout === 'text_right_subject_left' ? 'right' : 'left';
  const subjectSide = textSide === 'left' ? 'right' : 'left';
  const noText = concept.textMode === 'none';
  const isShorts = format === 'shorts';
  const thumbnailStyle = normalizeThumbnailStyle(concept.thumbnailStyle || concept.style, { meditation, niche, title });
  const stylePreset = THUMBNAIL_STYLE_CATALOG[thumbnailStyle] || THUMBNAIL_STYLE_CATALOG.emotional;

  const framing = isShorts
    ? (noText
      ? 'Vertical 9:16 portrait YouTube Shorts cover framing with one dominant vibrant focal subject centered cleanly'
      : `Vertical 9:16 YouTube Shorts thumbnail composition: position ${primarySubject || 'the dominant focal subject'} crisply in the upper half with bright key lighting and expressive emotion (${emotion}), while keeping clean atmospheric dark negative space across the lower-middle band so bold mobile headline text stands out clearly`)
    : (noText
      ? 'Full-bleed 16:9 high-CTR YouTube thumbnail centerpiece photography/visual with one dominant vibrant focal subject centered cleanly'
      : `16:9 YouTube thumbnail framing: position ${primarySubject || 'the dominant focal subject'} sharply in the ${subjectSide} half with crisp bright key lighting and expressive emotion (${emotion}), while keeping clean, soft, low-clutter darker negative space in the ${textSide} half for bold large mobile headline placement and leaving the bottom-right corner uncluttered`);

  return [
    `High-CTR clickable ${isShorts ? '9:16 vertical Shorts' : '16:9 landscape'} textless YouTube thumbnail artwork for a ${niche || 'creator'} channel video`,
    `Visual style direction (${stylePreset.label}): ${stylePreset.artDirection}`,
    `Single clear visual idea showing pure imagery (${emotion}): ${visualConcept}`,
    primarySubject ? `Dominant unmistakable hero subject (zero text inside scene): ${primarySubject}` : '',
    isShorts ? framing : (composition || framing),
    noText || isShorts ? '' : framing,
    thumbnailStyle === 'calm_meditation'
      ? 'Restful atmospheric color harmony, serene rim lighting separating subject from soft mist or dusk background, peaceful eye clarity — never harsh neon red or chaotic clutter'
      : 'Vibrant color separation, bright eye contact or unmistakable hero focal silhouette at 168x94 mobile feed size, crisp rim lighting separating subject from soft bokeh background, cinematic polish — never dark muddy grey, never a multi-panel collage, never a busy screenshot or generic office stock',
    'PURE TEXTLESS ARTWORK ONLY — zero baked-in text, zero letters, zero words, zero numbers, zero speech bubbles, zero thought bubbles, zero watermarks, zero logos, zero borders',
  ].filter(Boolean).join('. ');
}

export async function inspectHeroImageForTextArtifacts({ filePath } = {}) {
  const apiKey = String(config.openai?.apiKey || '').trim();
  if (!apiKey || !filePath) return { checked: false, hasTextArtifacts: false };
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size < 1024) return { checked: false, hasTextArtifacts: false };
    const buffer = await fs.readFile(filePath);
    const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12_000);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Inspect this thumbnail background image. Does it contain ANY visible baked-in letters, words, gibberish text, speech bubbles, chat bubbles, watermarks, or multi-panel grids? Reply JSON only: {"hasTextArtifacts": boolean, "reason": string}.' },
                { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
              ],
            },
          ],
        }),
        signal: ctl.signal,
      });
      if (!res.ok) return { checked: false, hasTextArtifacts: false };
      const payload = await res.json();
      const raw = String(payload?.choices?.[0]?.message?.content || '').replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(raw);
      return {
        checked: true,
        hasTextArtifacts: Boolean(parsed?.hasTextArtifacts),
        reason: String(parsed?.reason || ''),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { checked: false, hasTextArtifacts: false };
  }
}

/**
 * Generates an AI hero background image for the YouTube thumbnail using the
 * configured provider/model (default: Ideogram) and automatically falls back
 * to FLUX (Replicate) if Ideogram fails or runs out of credits.
 */
export async function generateThumbnailHeroImage({
  concept = {},
  index = 0,
  title = '',
  topic = '',
  niche = '',
  format = 'landscape',
  styleId = 'cinematic_documentary',
  customStylePrompt = '',
  runDir,
  seed = null,
  meditation = false,
  thumbnailSettings = null,
  generateIdeogram = generateIdeogramImage,
  generateFlux = generateFluxImage,
  inspectImage = inspectHeroImageForTextArtifacts,
} = {}) {
  const settings = thumbnailSettings || {};
  if (settings.enabled === false) return null;

  const primaryProvider = settings.provider || 'ideogram';
  const primaryModel = settings.model || (primaryProvider === 'replicate' ? 'black-forest-labs/flux-schnell' : 'p-image-ideogram');
  const fallbackToFlux = settings.fallbackToFlux !== false;
  const fallbackModel = settings.fallbackModel || 'black-forest-labs/flux-schnell';
  const quality = settings.quality || 'medium';
  const cacheDir = config.mediaBankDir ? path.join(config.mediaBankDir, 'ai') : path.join(config.publicDir, 'media-bank', 'ai');
  const resolvedFormat = format === 'shorts' ? 'shorts' : 'landscape';
  const thumbnailStyle = normalizeThumbnailStyle(concept.thumbnailStyle || concept.style, { meditation, niche, title });
  const stylePreset = THUMBNAIL_STYLE_CATALOG[thumbnailStyle];
  const prompt = buildThumbnailHeroPrompt({ concept, title, topic, niche, format: resolvedFormat, meditation });
  const effectiveStyleId = thumbnailStyle === 'illustrated'
    ? 'editorial_vector'
    : (thumbnailStyle === 'calm_meditation' ? 'cinematic_documentary' : styleId);
  const effectiveCustomStylePrompt = customStylePrompt || (stylePreset ? stylePreset.artDirection : '');

  let generated = null;
  let usedProvider = primaryProvider;
  let usedModel = primaryModel;
  let fallbackUsed = false;

  const runIdeogram = (overrideSeed = seed) => generateIdeogram({
    prompt,
    styleId: effectiveStyleId,
    customStylePrompt: effectiveCustomStylePrompt,
    format: resolvedFormat,
    seed: overrideSeed,
    cacheDir,
    model: primaryProvider === 'ideogram' ? primaryModel : 'p-image-ideogram',
    quality,
  });

  const runFlux = (modelName, overrideSeed = seed) => generateFlux({
    prompt,
    styleId: effectiveStyleId,
    customStylePrompt: effectiveCustomStylePrompt,
    format: resolvedFormat,
    seed: overrideSeed,
    cacheDir,
    model: modelName,
    quality,
  });

  if (primaryProvider === 'replicate') {
    generated = await runFlux(primaryModel);
  } else {
    try {
      generated = await runIdeogram();
    } catch (error) {
      const hasFluxKey = Boolean((config.replicate?.apiToken || '').trim());
      if (!fallbackToFlux || !isIdeogramFallbackEligibleError(error) || (generateFlux === generateFluxImage && !hasFluxKey)) {
        throw error;
      }
      console.warn(`   ⚠️ Ideogram thumbnail generation unavailable (${error.message}); falling back to FLUX (${fallbackModel})`);
      generated = await runFlux(fallbackModel);
      usedProvider = 'replicate';
      usedModel = generated?.model || fallbackModel;
      fallbackUsed = true;
    }
  }

  if (!generated?.localPath) return null;

  // Reject images with baked-in text / speech-bubble gibberish and regenerate once cleanly
  const artifactCheck = await inspectImage({ filePath: generated.localPath }).catch(() => ({ hasTextArtifacts: false }));
  if (artifactCheck?.hasTextArtifacts) {
    console.warn(`   ⚠️ Thumbnail hero contained baked-in text/artifacts (${artifactCheck.reason || 'detected'}); regenerating cleanly.`);
    const retrySeed = Number(seed || 1) + 97;
    try {
      const retryImg = (config.replicate?.apiToken || '').trim() || primaryProvider === 'replicate'
        ? await runFlux(fallbackModel, retrySeed)
        : await runIdeogram(retrySeed);
      if (retryImg?.localPath) {
        generated = retryImg;
        if ((config.replicate?.apiToken || '').trim() && primaryProvider !== 'replicate') {
          usedProvider = 'replicate';
          usedModel = retryImg?.model || fallbackModel;
        }
      }
    } catch {
      // Keep best available image if regeneration provider fails
    }
  }

  const targetPath = path.join(runDir, `thumbnail-ai-hero-${index + 1}.png`);
  await fs.copyFile(generated.localPath, targetPath);
  const dataUrl = `data:image/png;base64,${(await fs.readFile(targetPath)).toString('base64')}`;
  return {
    path: targetPath,
    dataUrl,
    provider: usedProvider,
    model: usedModel,
    fallbackUsed,
    thumbnailStyle,
  };
}
