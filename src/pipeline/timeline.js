import crypto from 'node:crypto';
import { getStyle, buildPalette } from '../shared/styles.js';
import { buildCaptionChunks, tokenizeScript } from '../services/alignmentService.js';
import { resolveShotTiming } from './shotTimingResolver.js';
import { createPresentationMemory, realizeSceneShots } from './visualRealizationDirector.js';
import { generateDuckingEnvelope } from '../audio/duckingEngine.js';
import { authorSoundDesign } from '../audio/soundDesign.js';
import { compileSolvedMediaShot } from '../composition/compileSolvedMediaShot.js';
import { buildMediaCompositionDiagnostics } from '../qc/mediaCompositionDiagnostics.js';
import { createFormatLayoutContext } from '../composition/layout/formatContext.js';
import { continuityCompatibility } from '../qc/editorialVisualQualityGate.js';
import { resolveVisualPolicy } from '../config/visualMode.js';
import { getContentVisualProfile } from '../config/contentVisualProfiles.js';
import { createEditorialVisualBeat, createMediaShotPlan } from './mediaEditorialPlanner.js';
import { analyzeSubtitleContrast } from '../composition/mediaSceneSpec.js';

function computeHash(content) {
  if (!content) return 'none';
  const str = typeof content === 'string' ? content : JSON.stringify(content);
  return crypto.createHash('sha256').update(str).digest('hex').slice(0, 16);
}

/**
 * Timeline Director: plan + Visual Director specs + timed words + assets →
 * timeline (the edit decision list).
 *
 * The Visual Director has already chosen family, variant, camera language and
 * treatment per scene; this stage turns those decisions into frames:
 * absolute clip ranges (transition overlap compensated so picture and voice
 * never drift), camera paths per sub-shot, image sequences cut on phrase
 * boundaries, word-anchored reveal frames, caption chunks and when captions
 * yield, SFX placement and music ducking. Remotion just draws timeline.json.
 */

// Families that are drawn over a full-frame photograph when one is available.
// Families whose on-screen text is large enough that captions should step aside.
const CAPTION_YIELD = new Set(['statement', 'chapter', 'quote', 'stat', 'process', 'timeline', 'list', 'compare', 'code', 'ui', 'diagram', 'map', 'document']);

// The production edit vocabulary is deliberately limited to clean cuts and
// conventional 0.5-0.67 second cross dissolves (15-20 frames).
const TRANSITION_FRAMES = { cut: 0, dissolve: 16 };
function dissolveFramesFor(contentType, fps = 30) {
  const type = String(contentType || '').toLowerCase().trim();
  if (type === 'meditation') return Math.min(24, Math.max(18, Math.round(fps * 0.8)));
  if (['audiobook', 'story', 'documentary'].includes(type)) return Math.min(22, Math.max(16, Math.round(fps * 0.6)));
  return Math.min(20, Math.max(15, Math.round(fps * 0.53)));
}
const OVERLAY_TRANSITIONS = new Set();
const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'in', 'on', 'for', 'with', 'at', 'by', 'or', 'is', 'are', 'was', 'its', 'it', 'this', 'that']);

const TRANSITION_REASON = Object.freeze({
  NEW_IDEA: 'newIdea', NEW_EVIDENCE: 'newEvidence', NEW_ENTITY: 'newEntity', COMPARISON_PIVOT: 'comparisonPivot',
  REVEAL: 'reveal', SECTION_CHANGE: 'sectionChange', DETAIL_CHANGE: 'detailChange', CONTINUATION: 'continuation',
});

function transitionReasonFor(scene, previous) {
  if (!previous) return TRANSITION_REASON.NEW_IDEA;
  if (scene.section) return TRANSITION_REASON.SECTION_CHANGE;
  if (scene.purpose === 'evidence') return TRANSITION_REASON.NEW_EVIDENCE;
  if (scene.purpose === 'contrast' || scene.kind === 'comparison') return TRANSITION_REASON.COMPARISON_PIVOT;
  if (scene.purpose === 'reveal' || scene.purpose === 'payoff') return TRANSITION_REASON.REVEAL;
  const entity = scene.entity?.name, previousEntity = previous.entity?.name;
  if (entity && previousEntity && entity !== previousEntity) return TRANSITION_REASON.NEW_ENTITY;
  if (scene.continuity === 'continue') return TRANSITION_REASON.CONTINUATION;
  if (scene.sourceSceneIds?.some((id) => previous.sourceSceneIds?.includes(id))) return TRANSITION_REASON.DETAIL_CHANGE;
  return TRANSITION_REASON.NEW_IDEA;
}

function transitionAnchorFor(scene, previous) {
  if (!previous) return null;
  const entity = scene.entity?.name, previousEntity = previous.entity?.name;
  if (entity && entity === previousEntity) return { type: 'entity', value: entity };
  const currentSubjects = (scene.storyboardShots || []).map((shot) => String(shot.visualConcept || '').trim().toLowerCase()).filter(Boolean);
  const previousSubjects = (previous.storyboardShots || []).map((shot) => String(shot.visualConcept || '').trim().toLowerCase()).filter(Boolean);
  const exactSubject = previousSubjects.find((subject) => currentSubjects.includes(subject));
  if (exactSubject) return { type: 'subject', value: exactSubject };
  const currentConcepts = new Set((scene.storyboardShots || []).flatMap((shot) => significantTokens(shot.visualConcept || '')));
  const shared = (previous.storyboardShots || []).flatMap((shot) => significantTokens(shot.visualConcept || '')).find((token) => currentConcepts.has(token));
  return shared ? { type: 'concept', value: shared } : null;
}

function transitionPolicyFor(type, anchor) {
  return type === 'dissolve' ? 'SHORT_DISSOLVE' : 'CUT';
}

function imageBehaviorFor(shot, asset) {
  if (shot.family === 'montage') return 'MONTAGE';
  if (shot.family !== 'image') return null;
  if (asset?.type === 'video') return 'STATIC';
  const move = shot.presentation?.cameraMove || shot.move?.type || 'static';
  if (move === 'panLeft') return 'PAN_LEFT';
  if (move === 'panRight') return 'PAN_RIGHT';
  if (move === 'subtlePush' || move === 'push') return 'SUBTLE_PUSH';
  if (move === 'subtlePull' || move === 'pull') return 'SUBTLE_PULL';
  return 'STATIC';
}

const SOLVED_CAMERA_MOVE = Object.freeze({
  STATIC: 'static',
  SUBTLE_PUSH: 'subtlePush',
  SUBTLE_PULL: 'subtlePull',
  PAN_LEFT: 'panLeft',
  PAN_RIGHT: 'panRight',
});

/**
 * The directing pass records an intended camera move, but the media solver may
 * safely downgrade it (for example when an asset is low quality). Persist the
 * solved behavior as the renderer-facing truth so pacing/QC never reports
 * motion that is absent from the encoded video.
 */
export function resolvedCameraPresentation(presentation = {}, compiled, asset) {
  const path = compiled?.solvedScene?.cameraPaths?.media_primary;
  if (!path) return presentation;
  const authoredCameraMove = presentation.authoredCameraMove
    || presentation.cameraMove
    || 'static';
  const nativeMotion = asset?.type === 'video' && compiled.mediaSceneSpec?.assets?.[0]?.motionPresent !== false;
  const cameraMove = nativeMotion ? 'nativeMotion' : (SOLVED_CAMERA_MOVE[path.behavior] || 'static');
  const movementState = nativeMotion ? 'ACTIVE'
    : cameraMove === 'static' ? 'STATIC'
      : ['subtlePush', 'subtlePull', 'panLeft', 'panRight'].includes(cameraMove) ? 'SUBTLE' : 'ACTIVE';
  return {
    ...presentation,
    authoredCameraMove,
    cameraMove,
    movementState,
    cameraDowngraded: !nativeMotion && authoredCameraMove !== cameraMove,
  };
}

function applySolvedCameraTruth(timelineShot, compiled, asset) {
  timelineShot.presentation = resolvedCameraPresentation(timelineShot.presentation, compiled, asset);
}

function captionPolicyFor(shot, captionGeometry, viewport) {
  const integrated = shot.renderMode === 'solved' && shot.family === 'process';
  const lowerSubject = shot.family === 'image' && (shot.asset?.focal?.y ?? 0) > 0.6;
  const busy = ['diagram', 'chart', 'stat', 'compare', 'timeline', 'ui', 'code', 'map', 'document'].includes(shot.family);
  const mode = integrated ? 'INTEGRATED' : busy ? 'COMPACT' : 'NORMAL';
  const raised = lowerSubject || busy;
  let raisedY = captionGeometry.y - Math.round(captionGeometry.height * 0.72);
  if (lowerSubject) raisedY = Math.min(raisedY, shot.asset.focal.y * viewport.height - captionGeometry.height - 24);
  const geometry = raised ? { ...captionGeometry, y: Math.max(0, Math.round(raisedY)) } : captionGeometry;
  return {
    mode, geometry, equivalentOnScreenText: integrated, reason: integrated
      ? 'Process labels and support copy express the narrated semantic stages.'
      : busy ? 'Compact subtitles preserve narration without covering dense visual content.'
        : lowerSubject ? 'Caption raised to avoid a lower-frame focal subject.' : 'Standard phrase subtitle.'
  };
}

const SOLVED_COMPILERS = Object.freeze({ media: compileSolvedMediaShot });

function solvedRepresentationFor() { return 'media'; }

function solvedFamilyEnabled(representation) {
  if (process.env.USE_SOLVED_COMPOSITION === 'false') return false;
  return representation === 'media' && process.env.USE_SOLVED_MEDIA_COMPOSITION !== 'false';
}

function backgroundForSolvedFamily(representation, recent) {
  const choices = ['charcoal', 'neutralDark'];
  return recent.slice(-2).every((item) => item === choices[0]) ? choices[1] : choices[0];
}

export function rngFrom(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  let s = h >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Map each scene to its [firstWord, lastWord] index range in the full script word list. */
export function sceneWordRanges(scenes) {
  const ranges = [];
  let cursor = 0;
  for (const s of scenes) {
    const n = tokenizeScript(s.narration).length;
    ranges.push([cursor, cursor + n - 1]);
    cursor += n;
  }
  return ranges;
}

function significantTokens(text) {
  return tokenizeScript(text).flatMap((w) => w.norm).filter((t) => !STOPWORDS.has(t));
}

/** Frame (absolute) at which `text` starts being spoken inside `words`, searching from `afterIndex`. */
function anchorFrame(words, text, afterIndex = 0) {
  const target = significantTokens(text);
  if (!target.length) return null;
  for (let i = afterIndex; i < words.length; i++) {
    const toks = words[i].norm;
    if (toks.some((t) => target.slice(0, 2).includes(t))) return { frame: words[i].startFrame, index: i };
  }
  return null;
}

// ─── Camera paths ──────────────────────────────────────────────────────────

/**
 * A move is a focus path through the image (normalised image coords) plus a
 * zoom curve. The renderer keeps the focus point centred (clamped so the
 * image always covers the frame), so pans genuinely travel across the photo.
 */

// ─── Bed (A-roll) shots inside one clip ────────────────────────────────────

/* Legacy scene-level bed splitting is intentionally disabled by Milestone 3.
function planBedShots({ clipFrom, clipDur, words, assets, spec, style, rng, state, fps, splitAt = null }) {
  const primary = assets?.primary;
  if (!primary) return null;
  const pool = [primary, ...(assets.alternates || [])];
  const maxHold = Math.round(style.pacing.maxHoldSec * fps);
  const minShot = Math.round(style.pacing.minShotSec * fps);
  // Motion footage holds longer than a still before it needs a cut.
  const hold = primary.type === 'video' ? maxHold * 1.6 : maxHold;
  const count = splitAt ? 1 : Math.max(1, Math.min(4, Math.ceil(clipDur / hold)));

  // Cut points snapped to word starts near even divisions, preferring phrase ends.
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const ideal = clipFrom + (clipDur * k) / count;
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const f = words[i].startFrame;
      if (f - clipFrom < minShot || clipFrom + clipDur - f < minShot) continue;
      const cost = Math.abs(f - ideal) - (words[i - 1].endsPhrase ? fps * 0.6 : 0);
      if (!best || cost < best.cost) best = { f, cost };
    }
    if (best && (!cuts.length || best.f - cuts[cuts.length - 1] >= minShot)) cuts.push(best.f - 2);
  }
  const bounds = [clipFrom, ...cuts, clipFrom + clipDur];

  const shots = [];
  const used = new Map(); // asset index → seconds of footage already used
  for (let k = 0; k < bounds.length - 1; k++) {
    const dur = bounds[k + 1] - bounds[k];
    // Image sequence: cycle through distinct assets; with a single still, later shots are reframes.
    const idx = k % pool.length;
    const asset = pool[idx];
    const repeat = k >= pool.length;
    let type;
    if (asset.type === 'video') type = 'push';
    else if (repeat) type = 'reframe';
    else {
      const moves = spec.camera.moves;
      type = moves[(state.moveCursor++) % moves.length];
      if (type === state.lastMove && moves.length > 1) type = moves[(state.moveCursor++) % moves.length];
      // Honour the requested behaviour, but never the same move three times running.
      const h = state.history || [];
      if (h.length >= 2 && h[h.length - 1] === type && h[h.length - 2] === type) {
        const alt = style.motion.moves.find((m) => m !== type) || 'drift';
        type = type === 'push' ? (alt === 'pull' ? 'drift' : alt) : alt;
      }
    }
    state.history = [...(state.history || []), type].slice(-4);
    if (type === 'pan' || type === 'tilt' || type === 'drift') state.flip = !state.flip;
    state.lastMove = type;
    const shot = {
      from: bounds[k] - clipFrom,
      durationInFrames: dur,
      type: asset.type || 'image',
      src: asset.src,
      width: asset.width,
      height: asset.height,
      source: asset.source,
      tier: asset.tier,
      generic: asset.generic,
      focal: asset.focal,
      focusBox: asset.focusBox || null,
      move: asset.type === 'video'
        ? { type: 'push', scale: [1.0, +(1 + spec.camera.magnitude * 0.5).toFixed(4)], focus: [[0.5, 0.5], [0.5, 0.48]] }
        : cameraMove(type, asset.focal, spec.camera.magnitude, rng, state.flip, spec.camera.baseScale),
    };
    if (asset.type === 'video') {
      const offset = used.get(idx) || 0;
      const room = Math.max(0, asset.duration - dur / fps - 0.2);
      shot.clipStart = +Math.min(offset, room).toFixed(3);
      used.set(idx, shot.clipStart + dur / fps);
    }
    shots.push(shot);
  }
  return shots;
}
*/

// ─── Family-specific overlay props (reveal frames relative to clip start) ──

function overlayFor(_family, scene, ctx) {
  const { words, clipFrom, clipDur, fps } = ctx;
  const rel = (absoluteFrame) => Math.max(0, Math.min(clipDur - 1, absoluteFrame - clipFrom));
  const emphasisAt = scene.emphasis ? anchorFrame(words, scene.emphasis) : null;
  const focusAt = scene.focus ? anchorFrame(words, scene.focus) : null;
  const settle = Math.round(fps * 0.35);
  const entityLabel = scene.entity?.name && scene.kind === 'subject' ? scene.entity.name : null;
  return {
    variant: ctx.spec.variant,
    kicker: scene.text?.kicker || entityLabel || null,
    headline: ctx.spec.treatment === 'quiet' ? null : scene.text?.headline || null,
    kickerAt: settle,
    headlineAt: emphasisAt ? rel(emphasisAt.frame) : settle + 8,
    label: ctx.spec.label,
    annotateAt: focusAt ? rel(focusAt.frame) : settle + Math.round(fps * 0.5),
    secondAt: Math.round(clipDur * 0.42),
    stackAts: [settle, ...[0.34, 0.62].map((fraction) => Math.round(clipDur * fraction))],
  };
}
/** Typographic recast of a photo scene that had no acceptable image. */
function titleOverlay(scene) {
  const text = scene.text?.headline || scene.entity?.name || scene.text?.kicker || scene.emphasis || '';
  const words = text.split(/\s+/).slice(0, 6);
  return { words, ats: words.map((_, k) => 8 + k * 4), kicker: scene.text?.headline && scene.entity?.name ? scene.entity.name : scene.text?.kicker && scene.text?.kicker !== text ? scene.text.kicker : null };
}

// ─── Transitions ───────────────────────────────────────────────────────────

export function chooseTransitions(plan, specs, style, fps, totalFrames, visualPolicy, productionProfile = null, assets = null) {
  const isShorts = plan?.format === 'shorts' || visualPolicy?.format === 'shorts';
  const minutes = totalFrames / fps / 60;
  const semanticRate = isShorts ? 4.5 : 4.0;
  let budget = Math.max(1, Math.ceil(Math.min(6.0, style?.transitions?.perMinute ?? semanticRate, semanticRate) * Math.max(minutes, 0.5)));
  const transitionProfile = productionProfile?.contentType
    ? getContentVisualProfile(productionProfile.contentType).dissolveShare
    : { min: 0, target: 0.22, max: 0.25 };
  const designedShare = transitionProfile.target;
  const isMeditation = productionProfile?.contentType === 'meditation';
  const minimumDissolves = isMeditation && plan.scenes?.length > 1
    ? Math.floor((plan.scenes.length - 1) * transitionProfile.min)
    : 0;
  const targetDissolves = Math.max(1, Math.floor(Math.max(1, (plan.scenes?.length || 1) - 1) * designedShare));
  budget = isMeditation
    ? Math.max(minimumDissolves, targetDissolves)
    : Math.min(budget, targetDissolves);
  const out = plan.scenes.map(() => 'cut');
  let consecutiveDissolves = 0;
  let scenesSinceDissolve = 99;
  const minScenesBetweenDissolves = isMeditation ? 0 : 2;
  const maxConsecutive = isMeditation ? 3 : 1;
  plan.scenes.forEach((scene, index) => {
    if (index === 0) return;
    const previous = plan.scenes[index - 1];
    const prevAssetSrc = assets?.[previous.id]?.primary?.src;
    const currAssetSrc = assets?.[scene.id]?.primary?.src;
    const sameSceneAsset = Boolean(prevAssetSrc && currAssetSrc && prevAssetSrc === currAssetSrc);
    const reason = transitionReasonFor(scene, previous);
    const softTone = ['somber', 'reflective', 'hopeful'].includes(scene.tone) || scene.treatment === 'quiet';
    const isSectionBreak = scene.section || reason === TRANSITION_REASON.SECTION_CHANGE;
    const isMajorPayoff = (scene.purpose === 'payoff' || reason === TRANSITION_REASON.REVEAL) && scene.intensity <= 4;
    const naturalProgression = plan.scenes.length >= 4 && scenesSinceDissolve >= minScenesBetweenDissolves && scene.intensity <= 4;
    const semanticPause = isMeditation || isSectionBreak || isMajorPayoff
      || (softTone && [TRANSITION_REASON.CONTINUATION, TRANSITION_REASON.REVEAL].includes(reason))
      || (naturalProgression && [TRANSITION_REASON.CONTINUATION, TRANSITION_REASON.NEW_IDEA].includes(reason));
    if (!sameSceneAsset && budget > 0 && semanticPause && consecutiveDissolves < maxConsecutive && (isMeditation || scenesSinceDissolve >= minScenesBetweenDissolves)) {
      out[index] = 'dissolve';
      budget--;
      consecutiveDissolves++;
      scenesSinceDissolve = 0;
    } else {
      consecutiveDissolves = 0;
      scenesSinceDissolve++;
    }
  });
  let currentDissolves = out.slice(1).filter((t) => t === 'dissolve').length;
  if (isMeditation && currentDissolves < minimumDissolves) {
    for (let i = 1; i < plan.scenes.length && currentDissolves < minimumDissolves; i++) {
      const prevAssetSrc = assets?.[plan.scenes[i - 1]?.id]?.primary?.src;
      const currAssetSrc = assets?.[plan.scenes[i]?.id]?.primary?.src;
      if (prevAssetSrc && currAssetSrc && prevAssetSrc === currAssetSrc) continue;
      if (out[i] !== 'dissolve') {
        const recentDissolves = (out[i - 1] === 'dissolve' ? 1 : 0) + (i >= 2 && out[i - 2] === 'dissolve' ? 1 : 0) + (i >= 3 && out[i - 3] === 'dissolve' ? 1 : 0);
        if (recentDissolves >= maxConsecutive) continue;
        out[i] = 'dissolve';
        currentDissolves++;
      }
    }
  }
  return out;
}

// ─── Main ──────────────────────────────────────────────────────────────────

const SHOT_REASON_TO_BEAT_REASON = Object.freeze({
  newIdea: 'NEW_IDEA', newEvidence: 'NEW_EVIDENCE', newEntity: 'NEW_ENTITY', comparisonPivot: 'NEW_IDEA',
  reveal: 'EMOTIONAL_SHIFT', sectionChange: 'CHAPTER_CHANGE', detailChange: 'DETAIL_SHIFT', continuation: 'CONTINUATION',
});

const SHOT_POLICY_TO_PLAN_TYPE = Object.freeze({
  CUT: 'CUT', SHORT_DISSOLVE: 'SHORT_DISSOLVE',
});

const normalizedConcept = (shot) => String(shot?.visualConcept || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const shotFocal = (shot) => shot?.asset?.focalPoint || shot?.asset?.focal || { x: .5, y: .5 };
const cameraDirection = (shot) => ({ panLeft: 'left', panRight: 'right' })[shot?.presentation?.cameraMove] || null;

function actualTransitionAnchor(previous, shot) {
  const previousConcept = normalizedConcept(previous), concept = normalizedConcept(shot);
  if (concept && concept === previousConcept) return { type: 'subject', value: concept };
  if (previous?.asset?.src && previous.asset.src === shot?.asset?.src) return { type: 'detail', value: String(shot.asset.src) };
  const previousDirection = cameraDirection(previous), direction = cameraDirection(shot);
  const a = shotFocal(previous), b = shotFocal(shot);
  if (direction && direction === previousDirection && Math.hypot(a.x - b.x, a.y - b.y) <= .18) {
    return { type: 'screen_region', value: `${direction}:${Math.round(b.x * 10)}:${Math.round(b.y * 10)}` };
  }
  return null;
}

function synchronizeShotTransition(shot, previous, { type, frames, policy, reason, anchor }, mediaSceneSpecs, mediaShotPlans) {
  shot.enter = { type, frames };
  shot.transitionPolicy = policy;
  shot.transitionReason = reason;
  shot.transitionAnchor = anchor;
  if (previous) previous.exit = { type, frames };

  const spec = mediaSceneSpecs?.[shot.mediaSceneSpecId || shot.storyboardShotId];
  if (spec) spec.transitionIntent = { ...spec.transitionIntent, entry: policy, anchor };
  const plan = mediaShotPlans?.[shot.storyboardShotId];
  if (plan) {
    const planType = SHOT_POLICY_TO_PLAN_TYPE[policy] || 'CUT';
    const planReason = SHOT_REASON_TO_BEAT_REASON[reason] || 'NEW_IDEA';
    plan.transitionIn = { type: planType, durationInFrames: frames, reason: planReason, anchor };
    plan.visualChangeReason = planReason;
    plan.transitionAnchor = anchor;
    const previousPlan = previous && mediaShotPlans?.[previous.storyboardShotId];
    if (previousPlan) previousPlan.transitionOut = { type: planType, durationInFrames: frames, reason: planReason, anchor };
  }
}

/** Direct every visual boundary after assets, focal points, and camera paths exist. */
export function directSolvedShotTransitions({ clips, scenes = [], fps = 30, mediaSceneSpecs = {}, mediaShotPlans = {}, visualPolicy = null, productionProfile = null, style = null, totalFrames = 0 }) {
  const sceneById = new Map(scenes.map((scene) => [scene.id, scene]));
  const entries = clips.flatMap((clip, clipIndex) => (clip.shots || []).map((shot, shotIndex) => ({ clip, clipIndex, shot, shotIndex })));
  const isShorts = visualPolicy?.format === 'shorts';
  const isAi = visualPolicy?.imageSource === 'ai';
  const isMeditation = productionProfile?.contentType === 'meditation';
  const baseProfile = productionProfile?.contentType
    ? getContentVisualProfile(productionProfile.contentType).dissolveShare
    : { min: 0, target: 0.22, max: 0.25 };
  const transitionProfile = baseProfile;
  const boundaryCount = Math.max(0, entries.length - 1);
  // Most formats use dissolves only when semantics call for them. Meditation
  // is the exception: its production QC requires a restrained alternating
  // dissolve cadence, and leaving the minimum at zero made otherwise valid
  // neutral-toned sleep edits fail after all assets had already been created.
  const minimumDissolves = isMeditation
    ? Math.floor(boundaryCount * transitionProfile.min)
    : 0;
  const rawMaxDissolves = productionProfile?.contentType
    ? Math.max(minimumDissolves, Math.floor(boundaryCount * transitionProfile.max))
    : Math.max(1, Math.floor(boundaryCount * transitionProfile.max));
  const perMinuteLimit = !isMeditation && style?.transitions?.perMinute && totalFrames > 0
    ? Math.ceil(style.transitions.perMinute * Math.max(0.5, totalFrames / fps / 60)) + 1
    : rawMaxDissolves;
  const maximumDissolves = Math.max(minimumDissolves, Math.min(rawMaxDissolves, perMinuteLimit));
  let remainingDissolves = maximumDissolves;
  let consecutiveDissolves = 0;
  let previousWasDissolve = false;
  let shotsSinceDissolve = 99;
  const minShotsBetweenDissolves = isMeditation ? 0 : 2;
  const maxConsecutive = isMeditation ? 3 : 1;
  const dissolveFrames = dissolveFramesFor(productionProfile?.contentType, fps);

  entries.forEach((entry, index) => {
    const { shot, clip } = entry;
    shot.enter = { type: 'cut', frames: 0 };
    shot.exit = { type: 'cut', frames: 0 };
    shot.transitionPolicy = 'CUT';
    shot.transitionAnchor = null;
    if (index === 0) {
      clip.enter = { type: 'cut', frames: 0 };
      clip.transitionPolicy = 'CUT';
      return;
    }
    const previousEntry = entries[index - 1];
    const previous = previousEntry.shot;
    const scene = sceneById.get(shot.sceneId) || scenes[entry.clipIndex] || {};
    const spec = mediaSceneSpecs?.[shot.mediaSceneSpecId || shot.storyboardShotId];
    const canDissolveMedia = true;
    const calm = ['reflective', 'somber', 'hopeful'].includes(scene.tone) || scene.treatment === 'quiet';
    const isSameAsset = Boolean(previous.asset?.src && shot.asset?.src && previous.asset.src === shot.asset.src);
    const detailChange = shot.role === 'detail' || spec?.imageChangeReason === 'newDetail' || isSameAsset;
    const sceneBoundary = entry.clipIndex !== previousEntry.clipIndex;
    const reason = sceneBoundary
      ? clip.transitionReason || transitionReasonFor(scene, sceneById.get(previous.sceneId) || {})
      : detailChange ? TRANSITION_REASON.DETAIL_CHANGE
        : shot.role === 'subject' ? TRANSITION_REASON.NEW_ENTITY : TRANSITION_REASON.NEW_IDEA;
    const semanticDissolve = sceneBoundary
      ? clip.enter?.type === 'dissolve' || reason === TRANSITION_REASON.SECTION_CHANGE || (calm && reason === TRANSITION_REASON.CONTINUATION)
      : canDissolveMedia && (detailChange || calm || isMeditation);
    // Keep scene-boundary clips strictly aligned with the pre-allocated edit
    // handle (`clip.from` / `clip.cutAt` / `previousClip.exit`) so incoming clips
    // never snap on top of an outgoing dissolve mid-overlap.
    const allocatedSceneDissolve = sceneBoundary && clip.enter?.type === 'dissolve' && clip.enter.frames > 0;
    const canUseInternal = remainingDissolves > 0 && consecutiveDissolves < maxConsecutive && (isMeditation || shotsSinceDissolve >= minShotsBetweenDissolves) && semanticDissolve;
    const useDissolve = sceneBoundary
      ? allocatedSceneDissolve
      : (!isSameAsset && canUseInternal);
    const appliedFrames = useDissolve && sceneBoundary ? clip.enter.frames : useDissolve ? dissolveFrames : 0;
    const decision = useDissolve
      ? { type: 'dissolve', frames: appliedFrames, policy: 'SHORT_DISSOLVE', reason, anchor: null }
      : { type: 'cut', frames: 0, policy: 'CUT', reason, anchor: null };
    synchronizeShotTransition(shot, previous, decision, mediaSceneSpecs, mediaShotPlans);
    if (sceneBoundary) {
      clip.enter = { type: decision.type, frames: decision.frames };
      clip.transitionPolicy = decision.policy;
      clip.transitionAnchor = null;
      if (previousEntry.clip) {
        previousEntry.clip.exit = { type: decision.type, frames: decision.frames };
      }
    }
    if (useDissolve) {
      remainingDissolves--;
      consecutiveDissolves++;
      shotsSinceDissolve = 0;
    } else {
      consecutiveDissolves = 0;
      shotsSinceDissolve++;
    }
    previousWasDissolve = useDissolve;
  });
  let usedDissolves = entries.slice(1).filter(({ shot }) => shot.enter?.type === 'dissolve').length;
  if (usedDissolves < minimumDissolves) {
    const candidates = entries.map((entry, index) => ({ entry, index })).filter(({ entry, index }) => {
      if (index === 0 || entry.shot.enter?.type === 'dissolve') return false;
      const previousEntry = entries[index - 1];
      const sceneBoundary = entry.clipIndex !== previousEntry.clipIndex;
      const canDissolveMedia = isMeditation || (previousEntry.shot.asset?.type !== 'video' && entry.shot.asset?.type !== 'video');
      const sameAsset = previousEntry.shot.asset?.src && previousEntry.shot.asset.src === entry.shot.asset?.src;
      // A new scene cannot acquire a dissolve after clip positions are fixed.
      return !sameAsset && (sceneBoundary ? entry.clip.enter?.type === 'dissolve' : canDissolveMedia);
    });
    for (const { entry, index } of candidates) {
      if (usedDissolves >= minimumDissolves || usedDissolves >= maximumDissolves) break;
      const previousEntry = entries[index - 1];
      const prevPrevIsDissolve = index >= 2 && entries[index - 2]?.shot.enter?.type === 'dissolve';
      const prevIsDissolve = entries[index - 1]?.shot.enter?.type === 'dissolve';
      const nextIsDissolve = entries[index + 1]?.shot.enter?.type === 'dissolve';
      const nextNextIsDissolve = index + 2 < entries.length && entries[index + 2]?.shot.enter?.type === 'dissolve';
      if ((prevIsDissolve && prevPrevIsDissolve) || (nextIsDissolve && nextNextIsDissolve) || (prevIsDissolve && nextIsDissolve)) continue;
      const sceneBoundary = entry.clipIndex !== previousEntry.clipIndex;
      const reason = sceneBoundary ? TRANSITION_REASON.SECTION_CHANGE : TRANSITION_REASON.CONTINUATION;
      synchronizeShotTransition(entry.shot, previousEntry.shot, {
        type: 'dissolve', frames: dissolveFrames, policy: 'SHORT_DISSOLVE', reason, anchor: null,
      }, mediaSceneSpecs, mediaShotPlans);
      if (sceneBoundary) {
        entry.clip.enter = { type: 'dissolve', frames: dissolveFrames };
        entry.clip.transitionPolicy = 'SHORT_DISSOLVE';
      }
      usedDissolves++;
    }
  }
  return clips;
}

/**
 * Preserve camera continuity when editorially necessary reuse places the same
 * still in adjacent shots. Without this pass each compiled shot starts at its
 * own frame-zero state, which looks like the image snaps backwards and begins
 * animating again. Only compatible full-frame reframes are stitched; deliberate
 * detail crops remain independent and should be separated by a clean cut.
 */
export function stitchRepeatedAssetMotion({ clips = [], solvedScenes = {}, motionPlans = {}, mediaSceneSpecs = {}, fps = 30 } = {}) {
  const shots = clips.flatMap((clip) => clip.shots || []);
  for (let index = 1; index < shots.length; index++) {
    const previous = shots[index - 1], current = shots[index];
    if (!previous.asset?.src || previous.asset.src !== current.asset?.src) continue;
    const previousScene = solvedScenes[previous.solvedSceneId], currentScene = solvedScenes[current.solvedSceneId];
    const previousPlan = motionPlans[previous.motionPlanId], currentPlan = motionPlans[current.motionPlanId];
    const previousGeometry = previousScene?.mediaGeometry?.media_primary;
    const currentGeometry = currentScene?.mediaGeometry?.media_primary;

    // Consecutive shots using the same video must continue through the source
    // instead of restarting the approved window. A restart creates a visible
    // jump at the edit even though both shots reference identical footage.
    if (previous.asset.type === 'video' && current.asset.type === 'video') {
      const previousStart = Number(previous.asset.videoTrim?.startTime || 0);
      const previousPlayback = Number(previous.durationInFrames || 0) / Math.max(1, fps);
      const currentPlayback = Number(current.durationInFrames || 0) / Math.max(1, fps);
      const sourceDuration = Number(current.asset.duration || previous.asset.duration || 0);
      const continuedStart = previousStart + previousPlayback;
      const continuedEnd = continuedStart + currentPlayback + 0.1;
      if (sourceDuration > 0 && continuedEnd <= sourceDuration + 0.001) {
        const videoTrim = {
          ...(current.asset.videoTrim || {}),
          startTime: Number(continuedStart.toFixed(3)),
          endTime: Number(Math.min(sourceDuration, continuedEnd).toFixed(3)),
          reason: `Continuous playback after ${previous.id}`,
        };
        current.asset.videoTrim = videoTrim;
        if (currentGeometry) currentGeometry.videoTrim = { ...videoTrim };
        const mediaSpec = mediaSceneSpecs[current.mediaSceneSpecId];
        const specAsset = mediaSpec?.assets?.find((asset) => asset.src === current.asset.src) || mediaSpec?.assets?.[0];
        if (specAsset) specAsset.videoTrim = { ...videoTrim };
        current.videoContinuity = {
          continuedFromShotId: previous.id,
          assetSrc: current.asset.src,
          startTime: videoTrim.startTime,
        };
      }
      continue;
    }

    const previousPath = previousScene?.cameraPaths?.media_primary;
    const currentPath = currentScene?.cameraPaths?.media_primary;
    if (!previousGeometry || !currentGeometry || !previousPath || !currentPath || !previousPlan || !currentPlan) continue;
    const rectDelta = Math.max(
      Math.abs(previousGeometry.rect.x - currentGeometry.rect.x) / Math.max(1, currentGeometry.rect.width),
      Math.abs(previousGeometry.rect.y - currentGeometry.rect.y) / Math.max(1, currentGeometry.rect.height),
      Math.abs(previousGeometry.rect.width - currentGeometry.rect.width) / Math.max(1, currentGeometry.rect.width),
      Math.abs(previousGeometry.rect.height - currentGeometry.rect.height) / Math.max(1, currentGeometry.rect.height),
    );
    const scaleDelta = Math.abs(previousPath.end.scale - currentPath.start.scale);
    if (rectDelta > .08 || scaleDelta > .08) continue;

    const stitched = {
      scale: previousPath.end.scale,
      focusX: previousPath.end.focusX,
      focusY: previousPath.end.focusY,
    };
    currentPath.start = { ...stitched };
    currentPlan.frame0State.media_primary = {
      ...(currentPlan.frame0State.media_primary || {}),
      cameraScale: stitched.scale,
      cameraFocusX: stitched.focusX,
      cameraFocusY: stitched.focusY,
    };
    const values = { cameraScale: stitched.scale, cameraFocusX: stitched.focusX, cameraFocusY: stitched.focusY };
    for (const track of currentPlan.tracks) {
      if (track.targetId === 'media_primary' && Object.hasOwn(values, track.property)) track.from = values[track.property];
    }
    current.cameraContinuity = { stitchedFromShotId: previous.id, assetSrc: current.asset.src };
  }
  return clips;
}

function formatSubtitleTimestamp(seconds, separator = ',') {
  const safe = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${separator}${String(ms % 1000).padStart(3, '0')}`;
}

export function exportSrt(chunks = [], fps = 30) {
  return (chunks || []).map((c, idx) => {
    const start = formatSubtitleTimestamp((c.startFrame || 0) / fps, ',');
    const end = formatSubtitleTimestamp((c.endFrame || 0) / fps, ',');
    const text = c.text || (c.words || []).map((w) => w.text || w.word).join(' ').trim();
    return `${idx + 1}\n${start} --> ${end}\n${text}`;
  }).join('\n\n').trim();
}

export function exportVtt(chunks = [], fps = 30) {
  const body = (chunks || []).map((c) => {
    const start = formatSubtitleTimestamp((c.startFrame || 0) / fps, '.');
    const end = formatSubtitleTimestamp((c.endFrame || 0) / fps, '.');
    const text = c.text || (c.words || []).map((w) => w.text || w.word).join(' ').trim();
    return `${start} --> ${end}\n${text}`;
  }).join('\n\n').trim();
  return body ? `WEBVTT\n\n${body}` : 'WEBVTT\n';
}

export function buildTimeline({ plan, specs, narration, assets, sfx, bgm, videoId, format, fps, audioSrc, coveragePlan = [], editorialVisualPlan = [], visualPolicy: suppliedVisualPolicy = null, productionProfile = null }) {
  const timelineStartedAt = performance.now();
  // Direct compiler callers retain the regression-compatible path; the production
  // pipeline always passes its centrally resolved (MEDIA_EDITORIAL by default) policy.
  const visualPolicy = suppliedVisualPolicy || resolveVisualPolicy({ visualMode: '' });
  const style = getStyle(plan.style);
  const palette = buildPalette(plan.style, plan.hue);
  const durationSec = narration.durationInSeconds ?? narration.duration ?? narration.durationSec ?? (narration.words?.[narration.words.length - 1]?.end || 0);
  const totalFrames = narration.totalFrames ?? Math.ceil(durationSec * fps);
  const width = format === 'shorts' ? 1080 : 1920;
  const height = format === 'shorts' ? 1920 : 1080;
  const isBedtimeListening = /meditat|sleep|bedtime|insomnia|नींद|ध्यान/i.test(`${productionProfile?.contentType || ''} ${plan.niche || ''} ${plan.topic || ''}`);
  const captionsEnabled = productionProfile?.captions !== 'none' && !isBedtimeListening;
  const formatLayout = createFormatLayoutContext({ width, height, format, captionsEnabled });
  const coverageByShot = new Map(coveragePlan.map((item) => [item.shotId, item]));
  const editorialByShot = new Map(editorialVisualPlan.map((item) => [item.shotId, item]));
  const sceneCompositions = {};
  const mediaSceneSpecs = {};
  const editorialVisualBeats = {};
  const mediaShotPlans = {};
  const solvedScenes = {};
  const motionPlans = {};
  const visualQualityReviews = {};
  const frameStatePreflight = {};
  const compositionFallbacks = [];
  const mediaPerformance = [];
  const recentSolvedBackgrounds = [];
  const words = narration.words;
  const ranges = sceneWordRanges(plan.scenes);
  if (ranges.length && ranges[ranges.length - 1][1] !== words.length - 1) {
    throw new Error(`Script/word mismatch: scenes cover ${ranges[ranges.length - 1][1] + 1} words, narration has ${words.length}`);
  }

  // Cut points: in the pause before each sentence, a few frames before the voice starts.
  const cuts = plan.scenes.map((_, i) => {
    if (i === 0) return 0;
    const prevEnd = words[ranges[i - 1][1]].endFrame;
    const nextStart = words[ranges[i][0]].startFrame;
    return Math.max(prevEnd, Math.min(nextStart - 3, Math.round((prevEnd + nextStart) / 2)));
  });
  cuts.push(totalFrames);

  const transitions = chooseTransitions(plan, specs, style, fps, totalFrames, visualPolicy, productionProfile, assets);
  const transitionQuality = transitions.map((type, index) => {
    const reason = transitionReasonFor(plan.scenes[index], plan.scenes[index - 1]);
    const anchor = transitionAnchorFor(plan.scenes[index], plan.scenes[index - 1]);
    const policy = transitionPolicyFor(type, anchor);
    const duration = TRANSITION_FRAMES[type] || 0;
    const anchorRequired = ['MATCH_MOVE', 'PUSH'].includes(policy);
    const valid = type === 'cut' || (Boolean(reason) && (!anchorRequired || Boolean(anchor)) && duration >= 6 && duration <= 24);
    if (!valid) transitions[index] = 'cut';
    return {
      requested: type.toUpperCase(), applied: valid ? policy : 'CUT', semanticReason: reason,
      anchor, durationInFrames: valid ? duration : 0, importantTextStable: true, captionStable: true,
      motionDirectionCompatible: valid, passed: valid, replacedWithCut: !valid,
      warnings: valid ? [] : [anchorRequired && !anchor ? 'missing_transition_anchor' : 'transition_quality_failure'],
    };
  });
  const presentationMemory = createPresentationMemory();
  const clips = [];
  const cutOverlays = [];

  plan.scenes.forEach((scene, i) => {
    const spec = specs[i];
    const tin = transitions[i];
    const tout = transitions[i + 1] || 'cut';
    const styleDissolveFrames = dissolveFramesFor(productionProfile?.contentType, fps);
    const transitionFrameLookup = { cut: 0, dissolve: styleDissolveFrames };
    const overlapIn = OVERLAY_TRANSITIONS.has(tin) ? 0 : (transitionFrameLookup[tin] ?? TRANSITION_FRAMES[tin] ?? 0);
    const overlapOut = OVERLAY_TRANSITIONS.has(tout) ? 0 : (transitionFrameLookup[tout] ?? TRANSITION_FRAMES[tout] ?? 0);
    const from = cuts[i] - Math.floor(overlapIn / 2);
    const to = cuts[i + 1] + Math.ceil(overlapOut / 2);
    const clipDur = Math.max(1, Math.min(totalFrames, to) - Math.max(0, from));
    const clipFrom = Math.max(0, from);
    const sceneWords = words.slice(ranges[i][0], ranges[i][1] + 1);
    const sceneAssets = assets[scene.id] || { primary: null, alternates: [] };
    const transitionReason = transitionReasonFor(scene, plan.scenes[i - 1]);
    const transitionAnchor = transitionAnchorFor(scene, plan.scenes[i - 1]);
    const transitionPolicy = transitionPolicyFor(tin, transitionAnchor);

    const authoredShots = scene.storyboardShots || [];
    const timings = resolveShotTiming({
      scene,
      shots: authoredShots,
      alignedWords: sceneWords,
      sceneStart: clipFrom,
      sceneEnd: clipFrom + clipDur,
      fps,
    });
    const realized = realizeSceneShots({
      scene,
      spec,
      sceneAssets,
      timings,
      sectionId: scene.sectionId,
      memory: presentationMemory,
      coverageByShot,
      visualPolicy,
      format,
      fps,
    });
    const texture = sceneAssets?.primary ? {
      src: sceneAssets.primary.src,
      type: sceneAssets.primary.type,
      width: sceneAssets.primary.width,
      height: sceneAssets.primary.height,
      focal: sceneAssets.primary.focal,
    } : null;
    const shots = realized.map((realizedShot) => {
      let { presentation, timing, asset } = realizedShot;
      const shotWords = sceneWords.filter((word) => word.startFrame < timing.endFrame && word.endFrame > timing.startFrame);
      const overlay = presentation.overlayMode === 'none'
        ? {}
        : presentation.family === 'statement' && presentation.variant === 'title'
          ? titleOverlay(scene)
          : overlayFor(presentation.family, scene, {
            words: shotWords.length ? shotWords : sceneWords,
            clipFrom: timing.startFrame,
            clipDur: timing.durationInFrames,
            fps,
            assets: sceneAssets,
            spec: { ...spec, variant: presentation.variant },
          });
      if (asset?.type === 'video') {
        asset = { ...asset };
        const shotDurationSec = timing.durationInFrames / fps;
        const startTime = Number(asset.videoTrim?.startTime || 0);
        const endTime = Number(asset.videoTrim?.endTime || 0);
        const sourceDur = Number(asset.duration) || 0;
        const currentTrimDur = endTime - startTime;
        if (currentTrimDur < shotDurationSec) {
          if (sourceDur > 0 && sourceDur >= shotDurationSec) {
            const newStartTime = Math.min(startTime, Math.max(0, sourceDur - shotDurationSec));
            const newEndTime = Math.min(sourceDur, newStartTime + shotDurationSec + 0.1);
            asset.videoTrim = {
              ...(asset.videoTrim || {}),
              startTime: Number(newStartTime.toFixed(3)),
              endTime: Number(newEndTime.toFixed(3)),
            };
          } else if (sourceDur > 0 && sourceDur < shotDurationSec) {
            const fullEnd = sourceDur;
            asset.videoTrim = {
              ...(asset.videoTrim || {}),
              startTime: 0,
              endTime: Number(fullEnd.toFixed(3)),
            };
            const isCalm = ['meditation', 'audiobook'].includes(productionProfile?.contentType);
            const minRate = isCalm ? 0.68 : 0.78;
            const idealRate = sourceDur / Math.max(0.5, shotDurationSec * 1.02);
            const playbackRate = Number(Math.max(minRate, Math.min(1, idealRate)).toFixed(3));
            asset.playbackRate = playbackRate;
            const effectiveDurationSec = sourceDur / playbackRate;
            if (shotDurationSec > effectiveDurationSec + 0.05) {
              asset.loopSafe = true;
              asset.loopTransitionFrames = isCalm ? 28 : 20;
            }
          }
        }
      }
      const timelineShot = {
        id: realizedShot.storyboardShotId,
        storyboardShotId: realizedShot.storyboardShotId,
        sceneId: realizedShot.sceneId,
        sectionId: realizedShot.sectionId,
        from: timing.startFrame - clipFrom,
        startFrame: timing.startFrame,
        endFrame: timing.endFrame,
        durationInFrames: timing.durationInFrames,
        role: realizedShot.role,
        visualIntent: realizedShot.visualIntent,
        visualConcept: realizedShot.visualConcept,
        mediaPreference: realizedShot.mediaPreference,
        evidenceRequirement: realizedShot.evidenceRequirement,
        family: presentation.family,
        variant: presentation.variant,
        layout: presentation.layout,
        presentation,
        asset: asset ? { ...asset } : null,
        assets: realizedShot.assets,
        move: realizedShot.move,
        overlay,
        renderMode: 'mediaFallback',
        solvedSceneId: null,
        motionPlanId: null,
        visualQualityReviewId: null,
        mediaSceneSpecId: null,
        compositionFallback: null,
        transitionReason,
        transitionAnchor,
        transitionPolicy,
        enter: { type: 'cut', frames: 0 },
        exit: { type: 'cut', frames: 0 },
        imageBehavior: null,
        captionPolicy: null,
        continuityCompatibility: null,
      };
      const editorialPlan = editorialByShot.get(realizedShot.storyboardShotId);
      const requiresMediaAsset = editorialPlan?.selectedRepresentation === 'media'
        || realizedShot.presentation?.representationDecision?.selectedRepresentation === 'media'
        || (!editorialPlan && ['image', 'montage'].includes(presentation.family));
      const visualBeat = visualPolicy.useMediaEditorial ? createEditorialVisualBeat({ shot: { ...timelineShot, entities: authoredShots.find((item) => item.id === timelineShot.storyboardShotId)?.entities || [] }, scene, timing, alignedWords: shotWords, visualChangeReason: transitionReason }) : null;
      if (visualBeat) editorialVisualBeats[visualBeat.id] = visualBeat;
      if (visualPolicy.useMediaEditorial && requiresMediaAsset && !asset) {
        timelineShot.unresolvedMedia = true;
        asset = {
          type: 'image',
          src: 'assets/unresolved_media.png',
          width,
          height,
          focal: { x: 0.5, y: 0.5 },
          label: `[UNRESOLVED_MEDIA] ${timelineShot.visualConcept || timelineShot.storyboardShotId}`,
          unresolved: true,
          tier: 'unresolved',
        };
        timelineShot.asset = asset;
      }

      // Assert assetIdentityChain and content hash consistency (Sections 45, 60)
      if (asset?.assetIdentityChain) {
        if (asset.assetIdentityChain.timelineAssetId && asset.assetIdentityChain.timelineAssetId !== timelineShot.storyboardShotId) {
          throw new Error(`asset_identity_drift: Asset identity chain mismatch for shot ${timelineShot.storyboardShotId}. Expected timelineAssetId ${timelineShot.storyboardShotId}, found ${asset.assetIdentityChain.timelineAssetId}`);
        }
        if (asset.sha256ContentHash && asset.assetIdentityChain.sha256ContentHash && asset.sha256ContentHash !== asset.assetIdentityChain.sha256ContentHash) {
          throw new Error(`asset_identity_drift: Asset content hash mismatch for shot ${timelineShot.storyboardShotId}. Expected ${asset.assetIdentityChain.sha256ContentHash}, found ${asset.sha256ContentHash}`);
        }
      }

      const judgment = asset?.editorialJudgment;
      const visibleNeed = asset?.visibleNeed || timelineShot.visibleNeed;
      const editorialApproval = {
        classification: judgment?.classification || (timelineShot.unresolvedMedia ? 'UNRESOLVED' : 'DIRECT'),
        confidence: judgment?.confidence ?? (timelineShot.unresolvedMedia ? 0 : 0.85),
        semanticDistance: judgment?.semanticDistance ?? (timelineShot.unresolvedMedia ? 1.0 : 0.15),
        judgeVersion: '2.0.0-editorial-hardened',
        visibleNeedHash: computeHash(visibleNeed),
        assetHash: asset?.sha256ContentHash || asset?.hash || computeHash(asset?.src || 'none'),
        approved: !timelineShot.unresolvedMedia && judgment?.accepted !== false && judgment?.classification !== 'WRONG' && judgment?.classification !== 'ACCIDENTAL',
        selectionReason: judgment?.selectionReason || (timelineShot.unresolvedMedia ? 'Unresolved media' : 'Approved standard timeline asset'),
      };
      timelineShot.editorialApproval = editorialApproval;
      const solvedRepresentation = solvedRepresentationFor(presentation, editorialPlan, visualPolicy);
      if (solvedRepresentation && solvedFamilyEnabled(solvedRepresentation) && (editorialPlan || solvedRepresentation === 'media')) {
        const compiler = SOLVED_COMPILERS[solvedRepresentation];
        let failureStage = `${solvedRepresentation}_compile`;
        try {
          const compiled = compiler({
            editorialPlan,
            overlay,
            alignedWords: shotWords.length ? shotWords : sceneWords,
            timing,
            format,
            width,
            height,
            styleId: plan.style,
            captionsEnabled,
            shot: timelineShot,
            asset,
            supportingAssets: realizedShot.assets || [],
            visualPolicy,
          });
          if (compiled.performance) mediaPerformance.push(compiled.performance);
          failureStage = 'frame_state_preflight';
          compiled.solvedScene.backgroundSelection = backgroundForSolvedFamily(solvedRepresentation, recentSolvedBackgrounds);
          recentSolvedBackgrounds.push(compiled.solvedScene.backgroundSelection);
          sceneCompositions[compiled.composition.shotId] = compiled.composition;
          if (compiled.mediaSceneSpec) mediaSceneSpecs[compiled.mediaSceneSpec.shotId] = compiled.mediaSceneSpec;
          solvedScenes[compiled.solvedScene.id] = compiled.solvedScene;
          motionPlans[compiled.motionPlan.id] = compiled.motionPlan;
          const qualityId = compiled.visualQuality ? `quality_${compiled.solvedScene.id}` : null;
          if (qualityId) visualQualityReviews[qualityId] = compiled.visualQuality;
          frameStatePreflight[compiled.preflight.shotId] = { ...compiled.preflight, visualQualityReviewId: qualityId, measurementCache: compiled.measurementCache };
          const qualityPassed = !compiled.visualQuality || compiled.visualQuality.publishable;
          if (compiled.preflight.passed && qualityPassed) {
            timelineShot.renderMode = 'solved';
            timelineShot.solvedSceneId = compiled.solvedScene.id;
            timelineShot.motionPlanId = compiled.motionPlan.id;
            timelineShot.visualQualityReviewId = qualityId;
            timelineShot.mediaSceneSpecId = compiled.mediaSceneSpec?.shotId || null;
            applySolvedCameraTruth(timelineShot, compiled, asset);
            if (visualBeat && compiled.mediaSceneSpec) {
              const mediaShotPlan = createMediaShotPlan({ beat: visualBeat, mediaSceneSpec: compiled.mediaSceneSpec, solvedScene: compiled.solvedScene, shot: timelineShot, rejectedAlternatives: realizedShot.rejectedAlternatives, visualQuality: compiled.visualQuality });
              mediaShotPlans[mediaShotPlan.shotId] = mediaShotPlan;
            }
          } else {
            const first = compiled.preflight.hardFailures[0] || compiled.visualQuality?.warnings[0] || { code: 'unknown_preflight_failure' };
            failureStage = compiled.preflight.passed ? 'visual_quality_gate' : 'frame_state_preflight';
            const fallback = {
              shotId: realizedShot.storyboardShotId,
              representation: solvedRepresentation,
              failureStage,
              constraint: first.code,
              fallbackRenderer: 'PhotoShot',
              reason: first.detail || (compiled.preflight.passed
                ? `Solved ${solvedRepresentation} failed editorial publishability: ${first.code}`
                : `Solved ${solvedRepresentation} failed hard preflight: ${first.code}`),
            };
            timelineShot.compositionFallback = fallback;
            compositionFallbacks.push(fallback);
            frameStatePreflight[compiled.preflight.shotId].mediaFallbackUsed = true;
            if (visualPolicy.useMediaEditorial && requiresMediaAsset) {
              if (!asset || asset.unresolved) {
                timelineShot.unresolvedMedia = true;
              }
              timelineShot.renderMode = 'solved';
              timelineShot.solvedSceneId = compiled.solvedScene.id;
              timelineShot.motionPlanId = compiled.motionPlan.id;
              timelineShot.visualQualityReviewId = qualityId;
              timelineShot.mediaSceneSpecId = compiled.mediaSceneSpec?.shotId || null;
              applySolvedCameraTruth(timelineShot, compiled, asset);
            }
          }
        } catch (error) {
          const fallback = {
            shotId: realizedShot.storyboardShotId,
            representation: solvedRepresentation,
            failureStage,
            constraint: error?.issues?.[0]?.path?.join('.') || 'composition_compile_failure',
            fallbackRenderer: 'PhotoShot',
            reason: error.message,
          };
          timelineShot.compositionFallback = fallback;
          compositionFallbacks.push(fallback);
          frameStatePreflight[realizedShot.storyboardShotId] = {
            shotId: realizedShot.storyboardShotId,
            passed: false,
            hardFailures: [{ code: 'composition_compile_failure', severity: 'hard', detail: error.message }],
            issues: [{ code: 'composition_compile_failure', severity: 'hard', detail: error.message }],
            mediaFallbackUsed: true,
            fallback,
          };
          if (visualPolicy.useMediaEditorial && requiresMediaAsset && (!asset || asset.unresolved)) {
            timelineShot.unresolvedMedia = true;
          }
        }
      }
      timelineShot.imageBehavior = imageBehaviorFor(timelineShot, asset);
      timelineShot.captionPolicy = captionPolicyFor(timelineShot, formatLayout.captionRegion, { width, height });
      if (timelineShot.renderMode === 'solved' && timelineShot.mediaSceneSpecId) {
        const solvedCaption = solvedScenes[timelineShot.solvedSceneId].captionBox;
        const spec = mediaSceneSpecs[timelineShot.mediaSceneSpecId];
        const contrastStyle = spec ? analyzeSubtitleContrast(spec.assets?.[0], format) : (format === 'landscape' ? 'CLEAN_TEXT' : 'CLEAN_TEXT');
        timelineShot.captionPolicy = {
          ...timelineShot.captionPolicy,
          style: contrastStyle,
          mode: contrastStyle === 'COMPACT_CAPSULE' ? 'COMPACT' : 'NORMAL',
          geometry: solvedCaption,
          reason: 'Solved media caption geometry avoids protected subject and Shorts UI regions.'
        };
      }
      return timelineShot;
    });
    const firstShot = shots[0];

    const layoutConstraints = {
      caption: {
        allowedRegions: format === 'shorts' ? ['bottom_center', 'bottom_left'] : ['bottom_left', 'bottom_center'],
        avoidRegions: format === 'shorts' ? ['center'] : ['center_right'],
        maxWidth: format === 'shorts' ? 920 : 1500,
      },
      headline: {
        allowedRegions: format === 'shorts' ? ['top_center', 'center'] : ['top_left', 'center_left'],
        maxLines: 2,
        maxCharactersPerLine: format === 'shorts' ? 18 : 28,
      },
    };

    clips.push({
      id: `c${String(i + 1).padStart(2, '0')}`,
      sceneId: scene.id,
      sectionId: scene.sectionId,
      kind: scene.kind,
      family: firstShot.family,
      variant: firstShot.variant,
      treatment: spec.treatment,
      recasts: spec.recasts,
      accents: spec.accents,
      stack: null,
      intensity: scene.intensity,
      from: clipFrom,
      durationInFrames: clipDur,
      cutAt: cuts[i] - clipFrom,
      enter: { type: overlapIn ? tin : 'cut', frames: overlapIn },
      exit: { type: overlapOut ? tout : 'cut', frames: overlapOut },
      transitionReason,
      transitionAnchor,
      transitionPolicy,
      bed: null,
      bedB: null,
      texture,
      overlay: firstShot.overlay,
      shots,
      layoutConstraints,
      narration: scene.narration,
      transitionQuality: transitionQuality[i],
    });
  });

  if (visualPolicy.useMediaEditorial) {
    directSolvedShotTransitions({ clips, scenes: plan.scenes, fps, mediaSceneSpecs, mediaShotPlans, visualPolicy, productionProfile, style, totalFrames });
    stitchRepeatedAssetMotion({ clips, solvedScenes, motionPlans, mediaSceneSpecs, fps });
  }
  const allRealizedShots = clips.flatMap((clip) => clip.shots);
  allRealizedShots.forEach((shot, index) => {
    shot.continuityCompatibility = continuityCompatibility(allRealizedShots[index - 1], shot, { solvedScenes, motionPlans });
  });

  // Captions.
  const captionMode = !captionsEnabled ? 'none' : visualPolicy.useMediaEditorial ? 'phrase' : format === 'landscape' && style.captions.mode === 'highlight' ? 'phrase' : style.captions.mode;
  const captionEmphasisMode = format === 'shorts' ? (style.captions?.emphasis || 'KEYWORD') : (style.captions?.emphasis || 'NONE');
  const capLimits = format === 'shorts'
    ? (captionMode === 'highlight' || captionEmphasisMode === 'ACTIVE_WORD' ? { maxWords: 3, maxChars: 22 } : { maxWords: 4, maxChars: 26 })
    : { maxWords: 7, maxChars: 42 };
  const chunks = captionsEnabled ? buildCaptionChunks(words, fps, capLimits).map((c) => ({ ...c, endFrame: Math.min(c.endFrame, totalFrames) })) : [];
  const captionPolicies = clips.flatMap((clip) => clip.shots.map((shot) => ({
    shotId: shot.storyboardShotId,
    startFrame: clip.from + shot.from,
    endFrame: clip.from + shot.from + shot.durationInFrames,
    ...shot.captionPolicy,
  })));
  const captionsHidden = clips.flatMap((clip) => clip.shots
    .filter((shot) => ['INTEGRATED', 'HIDDEN'].includes(shot.captionPolicy?.mode))
    .map((shot) => [clip.from + shot.from, clip.from + shot.from + shot.durationInFrames]));

  // ─── Milestone 9 Dynamic BGM Ducking & Sound Design ───
  const bgmConfig = bgm ? {
    src: bgm.src,
    synthetic: bgm.synthetic,
    base: bgm.baseVolume ?? (bgm.synthetic ? 0.12 : 0.18),
    ducked: bgm.duckedVolume ?? (bgm.synthetic ? 0.04 : 0.06),
    title: bgm.title,
    artist: bgm.artist,
    category: bgm.category,
  } : null;

  const duckingResult = generateDuckingEnvelope({
    words,
    clips,
    totalFrames,
    fps,
    bgm: bgmConfig || undefined,
  });

  const soundDesignResult = authorSoundDesign({
    clips,
    transitions,
    sfxPaths: sfx,
    fps,
    format,
  });

  // Speech intervals for backward compatibility / fallback
  const speech = [];
  for (const w of words) {
    const last = speech[speech.length - 1];
    if (last && w.startFrame - last[1] < fps * 0.5) last[1] = w.endFrame;
    else speech.push([w.startFrame, w.endFrame]);
  }

  const timeline = {
    version: 3,
    videoId,
    title: plan.title,
    format,
    imageSource: plan.imageSource || visualPolicy?.imageSource || 'stock',
    fps,
    width,
    height,
    durationInFrames: totalFrames,
    style: plan.style,
    palette,
    visualMode: visualPolicy.visualMode,
    visualPolicy,
    productionProfile,
    artDirection: {
      palette,
      typeSystem: { display: style.fonts.display, text: style.fonts.text, mono: style.fonts.mono, displayWeight: style.display.weight, labelWeight: style.label.weight },
      spacing: formatLayout.spacingScale,
      surfaceTreatment: 'flat-editorial-fields',
      ruleStyle: { color: palette.line, accent: palette.accent, weight: style.chart?.stroke || 3 },
      accentBehavior: 'single-semantic-accent',
      backgroundLanguage: ['neutralDark', 'softRadial', 'subtleTexture', 'charcoal'],
      motionTemperament: { energy: style.motion.energy, reveal: style.motion.reveal, density: 'LOW_TO_MEDIUM' },
      captionStyle: { mode: style.captions.mode, weight: style.captions.weight, scale: style.captions.scale },
      typography: { display: style.fonts.display, text: style.fonts.text, mono: style.fonts.mono },
      accent: palette.accent,
      baseTone: palette.bg,
      textTreatment: 'minimal-over-media',
      chapterStyle: 'media-background-simple-type',
      annotationStyle: 'direct-evidence-pointer',
      transitionTemperament: 'cuts-first',
      mediaTreatment: 'natural-minimal-normalization',
    },
    clips,
    realizedShots: allRealizedShots,
    solvedScenes,
    motionPlans,
    visualQualityReviews,
    mediaSceneSpecs,
    editorialVisualBeats,
    mediaShotPlans,
    cutOverlays,
    captions: { mode: captionMode, emphasisMode: captionEmphasisMode, chunks, hidden: captionsHidden, policies: captionPolicies, geometry: formatLayout.captionRegion },
    audio: {
      narration: audioSrc,
      bgm: bgmConfig,
      duckingEnvelope: duckingResult.envelope,
      sfx: soundDesignResult.events,
      speech,
      pauses: duckingResult.pauses,
      duckingDiagnostics: duckingResult.diagnostics,
      sfxDiagnostics: soundDesignResult.diagnostics,
    },
    compositionDiagnostics: {
      solvedProcessShotCount: Object.values(solvedScenes).filter((scene) => scene.topology === 'horizontal' || scene.topology === 'vertical').length,
      solvedComparisonCount: Object.values(solvedScenes).filter((scene) => ['dual-field', 'shared-baseline', 'spectrum', 'before-after', 'two-column-editorial', 'stacked-vertical'].includes(scene.topology)).length,
      solvedChartCount: Object.values(solvedScenes).filter((scene) => scene.chartCoordinateSystem != null).length,
      solvedMediaCount: Object.values(solvedScenes).filter((scene) => Object.keys(scene.mediaGeometry || {}).length > 0).length,
      legacyProcessFallbackCount: compositionFallbacks.filter((item) => item.representation === 'process').length,
      legacyComparisonFallbackCount: compositionFallbacks.filter((item) => item.representation === 'comparison').length,
      legacyChartFallbackCount: compositionFallbacks.filter((item) => item.representation === 'chart').length,
      legacyMediaFallbackCount: compositionFallbacks.filter((item) => item.representation === 'media').length,
      fallbackReasons: compositionFallbacks,
    },
    mediaCompositionDiagnostics: buildMediaCompositionDiagnostics({ shots: allRealizedShots, mediaSceneSpecs, visualQualityReviews, compositionFallbacks }),
    performance: {
      planningTimeMs: Number((performance.now() - timelineStartedAt).toFixed(3)),
      mediaSolveTimeMs: Number(mediaPerformance.reduce((sum, item) => sum + item.mediaSolveMs, 0).toFixed(3)),
      cameraSolveTimeMs: Number(mediaPerformance.reduce((sum, item) => sum + item.cameraSolveMs, 0).toFixed(3)),
      preflightTimeMs: Number(mediaPerformance.reduce((sum, item) => sum + item.preflightMs, 0).toFixed(3)),
      renderOverheadMs: null,
    },
  };
  Object.defineProperty(timeline, '_compositionArtifacts', {
    enumerable: false,
    value: { sceneCompositions, mediaSceneSpecs, editorialVisualBeats, mediaShotPlans, solvedScenes, motionPlans, visualQualityReviews, frameStatePreflight, compositionFallbacks, mediaCompositionDiagnostics: timeline.mediaCompositionDiagnostics },
  });
  return timeline;
}
