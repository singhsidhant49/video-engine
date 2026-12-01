import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/index.js';
import { generateIdeogramImage } from './ideogramService.js';
import { generateFluxImage } from './replicateService.js';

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
} = {}) {
  const visualConcept = String(concept.visualConcept || concept.strategicBrief || concept.mainSubject || title || topic).trim();
  const primarySubject = String(concept.primarySubject || concept.mainSubject || '').trim();
  const emotion = String(concept.emotion || 'curiosity and intense realization').trim();
  const composition = String(concept.composition || '').trim();
  const hook = String(concept.thumbnailText || concept.overlayText || concept.hook || '').trim();
  const textSide = concept.layout === 'text_right_subject_left' ? 'right' : 'left';
  const subjectSide = textSide === 'left' ? 'right' : 'left';
  const noText = concept.textMode === 'none';
  const isShorts = format === 'shorts';

  const framing = isShorts
    ? (noText
      ? 'Vertical 9:16 portrait YouTube Shorts cover framing with one dominant vibrant focal subject centered cleanly'
      : `Vertical 9:16 YouTube Shorts thumbnail composition: position ${primarySubject || 'the dominant focal subject'} crisply in the upper half with bright key lighting and expressive emotion (${emotion}), while keeping clean atmospheric dark negative space across the lower-middle band so bold mobile headline text stands out clearly`)
    : (noText
      ? 'Full-bleed 16:9 high-CTR YouTube thumbnail centerpiece photography/visual with one dominant vibrant focal subject centered cleanly'
      : `16:9 YouTube thumbnail framing: position ${primarySubject || 'the dominant focal subject'} sharply in the ${subjectSide} half with crisp bright key lighting and expressive emotion (${emotion}), while keeping clean, soft, low-clutter darker negative space in the ${textSide} half for bold large mobile headline placement`);

  return [
    `High-CTR clickable ${isShorts ? '9:16 vertical Shorts' : '16:9 landscape'} YouTube thumbnail visual for ${niche ? `a ${niche} channel video` : 'a video'} titled "${title || topic}"`,
    `Single clear visual idea${hook ? ` reinforcing "${hook}"` : ''}: ${visualConcept}`,
    isShorts ? framing : (composition || framing),
    noText || isShorts ? '' : framing,
    'Vibrant color separation, bright eye contact or unmistakable hero focal silhouette at 168x94 mobile feed size, crisp rim lighting separating subject from soft bokeh background, cinematic polish — never dark muddy grey, never a multi-panel collage, never a busy screenshot or generic office stock',
    'Pure artwork/photography ONLY — zero baked-in text, zero letters, zero words, zero numbers, zero logos, zero borders',
  ].filter(Boolean).join('. ');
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
  thumbnailSettings = null,
  generateIdeogram = generateIdeogramImage,
  generateFlux = generateFluxImage,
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
  const prompt = buildThumbnailHeroPrompt({ concept, title, topic, niche, format: resolvedFormat });

  let generated = null;
  let usedProvider = primaryProvider;
  let usedModel = primaryModel;
  let fallbackUsed = false;

  const runIdeogram = () => generateIdeogram({
    prompt,
    styleId,
    customStylePrompt,
    format: resolvedFormat,
    seed,
    cacheDir,
    model: primaryProvider === 'ideogram' ? primaryModel : 'p-image-ideogram',
    quality,
  });

  const runFlux = (modelName) => generateFlux({
    prompt,
    styleId,
    customStylePrompt,
    format: resolvedFormat,
    seed,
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
  const targetPath = path.join(runDir, `thumbnail-ai-hero-${index + 1}.png`);
  await fs.copyFile(generated.localPath, targetPath);
  const dataUrl = `data:image/png;base64,${(await fs.readFile(targetPath)).toString('base64')}`;
  return {
    path: targetPath,
    dataUrl,
    provider: usedProvider,
    model: usedModel,
    fallbackUsed,
  };
}
