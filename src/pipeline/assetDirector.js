import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ffmpeg } from '../services/ffmpeg.js';
import { materialiseImage, materialiseVideo, mapLimit, hamming, searchStats, resetSearchStats } from '../services/freeMediaService.js';
import { recordImageInBank, recordMediaInBank, searchImageBank } from '../services/imageBank.js';
import { licenseAllowed } from '../shared/licensing.js';
import { contrastiveRelevance, relevanceEnabled } from '../services/relevance.js';
import { defaultAssetProviders, searchAssetProviderStage } from '../assets/providerRegistry.js';
import { analyzeAssetRequest } from '../assets/assetSearchContext.js';
import { compareCandidateScores, scoreAssetCandidate } from '../assets/assetIntelligenceScorer.js';
import { VideoAssetMemory } from '../assets/videoAssetMemory.js';
import { inspectVisualCandidate } from '../assets/visualInspectionService.js';
import { judgeAssetCandidate } from '../assets/visualEditorialJudge.js';
import { selectVideoWindow } from '../assets/videoWindowSelector.js';
import { getContentVisualProfile } from '../config/contentVisualProfiles.js';

async function computeFileSha256(filePath) {
  try {
    const buffer = await fs.readFile(filePath);
    return crypto.createHash('sha256').update(buffer).digest('hex');
  } catch {
    return 'none';
  }
}

async function evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords = {}, filePath = null, requirePixelInspection = false) {
  if (item.editorialJudgment && item.inspectedFilePath === filePath) return item.editorialJudgment;
  const visibleNeed = request.visibleNeed;
  const inspection = await inspectVisualCandidate(item.candidate, { filePath });
  item.visualInspection = inspection;
  if (filePath && item.candidate.type !== 'video' && !item.contrastive) {
    item.contrastive = await contrastiveRelevance(
      filePath,
      request.visualProposition?.positiveDescriptions || [request.concept],
      request.visualProposition?.negativeConfusers || request.exclusions || [],
    );
  }
  visualInspections[item.candidate.id] = inspection;
  const judgment = judgeAssetCandidate({
    candidate: item.candidate,
    inspection,
    visibleNeed,
    targetFormat: format,
    retrievalScore: item.score,
    editorialMode: visibleNeed?.editorialMode,
  });
  if (request.nativeMotionRequired && item.candidate.type !== 'video' && !item.candidate.isMotionFallback) {
    judgment.accepted = false;
    judgment.rejected = true;
    judgment.finalEditorialScore = 0;
    judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'native_motion_required'])];
    judgment.selectionReason = 'Rejected: this content beat requires authentic native motion, not a still image';
  }
  if (filePath && item.candidate.type === 'video') {
    item.videoWindowSelection = await selectVideoWindow({
      videoPath: filePath,
      requiredDurationSec: request.constraints?.durationHint || 3.5,
      visibleNeed,
      videoMetadata: item.candidate,
    });
    if (item.videoWindowSelection.isDarkOrBlank || (item.videoWindowSelection.hasBlackStart && item.videoWindowSelection.selectedStartTime === 0 && (item.videoWindowSelection.avgLuma < 15 || item.videoWindowSelection.windowScore < 0.25))) {
      judgment.accepted = false;
      judgment.rejected = true;
      judgment.finalEditorialScore = 0;
      judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'video_has_black_frames'])];
      judgment.selectionReason = 'Rejected: video asset contains black/blank frames or pitch black darkness';
    }
    const semanticMargin = item.videoWindowSelection.semanticEvidence?.margin;
    if (requirePixelInspection && (!item.videoWindowSelection.semanticEvidence?.available || semanticMargin <= 0)) {
      judgment.accepted = false;
      judgment.rejected = true;
      judgment.finalEditorialScore = 0;
      judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'video_window_semantic_evidence_failed'])];
    }
  }
  const isVideoWithPixels = item.candidate.type === 'video' && inspection.pixelInspected;
  const isSemanticallyInspected = inspection.semanticPixelInspected
    || (isVideoWithPixels && (item.videoWindowSelection?.semanticEvidence?.available !== false || inspection.confidence >= 0.35));
  if (requirePixelInspection && (!inspection.pixelInspected || !isSemanticallyInspected)) {
    judgment.accepted = false;
    judgment.rejected = true;
    judgment.finalEditorialScore = 0;
    judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'semantic_pixel_inspection_required'])];
    judgment.selectionReason = 'Rejected: production selection requires a semantic vision result from materialized pixels';
  }
  const directRequired = request.visualProposition?.literalness === 'DIRECT' || request.evidenceRequired;
  if (directRequired && judgment.classification !== 'DIRECT') {
    judgment.accepted = false;
    judgment.rejected = true;
    judgment.finalEditorialScore = 0;
    judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'direct_representation_required'])];
    judgment.selectionReason = `Rejected: ${judgment.classification} is insufficient for a DIRECT/evidence-required shot`;
  }
  if (directRequired && item.contrastive?.available && item.contrastive.margin <= 0) {
    judgment.accepted = false;
    judgment.rejected = true;
    judgment.finalEditorialScore = 0;
    judgment.rejectReasons = [...new Set([...(judgment.rejectReasons || []), 'contrastive_semantic_margin_not_positive'])];
    judgment.selectionReason = 'Rejected: visible pixels match a known confuser at least as strongly as the intended proposition';
  }
  const recordKey = `${request.storyboardShotId}:${item.candidate.id}`;
  editorialAssetJudgments[recordKey] = judgment;
  if (judgment.formatFitness) {
    formatFitnessEvaluations[recordKey] = judgment.formatFitness;
  }
  if (judgment.editorialUsefulness) {
    editorialUsefulnessRecords[recordKey] = {
      assetId: item.candidate.id || item.candidate.sourceUrl || 'candidate',
      assetHash: item.candidate.sha256ContentHash || item.hash || 'unhashed',
      shotId: request.storyboardShotId,
      matchClass: judgment.classification,
      viewerGain: judgment.editorialUsefulness.viewerGain,
      communicationValue: judgment.editorialUsefulness.communicationValue,
      specificity: judgment.editorialUsefulness.specificity,
      genericness: judgment.editorialUsefulness.genericness,
      distractionRisk: judgment.editorialUsefulness.distractionRisk,
      ambiguityRisk: judgment.editorialUsefulness.ambiguityRisk,
      usefulnessVerdict: judgment.editorialUsefulness.verdict,
      reasons: judgment.editorialUsefulness.reasons,
    };
  }
  if (judgment.rejected || !judgment.accepted) {
    item.score.resolutionStatus = 'unusable';
    item.score.qualityRank = 0;
    item.score.gates.push(...judgment.rejectReasons);
  } else {
    item.editorialJudgment = judgment;
    item.inspectedFilePath = filePath;
    if (judgment.finalEditorialScore > 0) {
      item.score.finalScore = judgment.finalEditorialScore;
    }
  }
  return judgment;
}

const acceptable = (item) => item.score.qualityRank >= 2 && item.score.resolutionStatus !== 'unusable';

async function gather(request, providers) {
  const context = analyzeAssetRequest(request);
  if (request.preferredSource === 'generated') {
    return { request, context, candidates: [], providerCalls: [], resolutionStatus: 'unresolved', failureReason: 'generated_provider_disabled' };
  }

  const candidates = [];
  const providerCalls = [];
  const seen = new Set();
  for (const stage of context.queryLadder) {
    const result = await searchAssetProviderStage(request, context, stage, providers);
    providerCalls.push(...result.calls);
    for (const candidate of result.candidates) {
      const key = `${candidate.providerId}:${candidate.sourceUrl || candidate.localPath || candidate.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
    }
    const licensePolicy = request.contentType === 'documentary'
      ? (process.env.DOCUMENTARY_LICENSE_POLICY || 'editorial')
      : (process.env.LICENSE_POLICY || 'commercial');
    const scored = candidates
      .filter((candidate) => licenseAllowed(candidate.license, licensePolicy).ok)
      .map((candidate) => ({ candidate, score: scoreAssetCandidate(candidate, request, context) }));
    const threshold = context.specificity >= 0.65 ? 3 : 2;
    const isVideoRequest = request.preferredSource === 'video' || request.preferredMediaType === 'video' || request.nativeMotionRequired;
    if (!isVideoRequest && hasReliableSearchResult(scored, threshold)) break;
    const strongVideos = scored.filter((item) => item.candidate.type === 'video' && item.score.qualityRank >= threshold && !item.score.gates.length);
    if (isVideoRequest && strongVideos.length >= 8) break;
  }
  return { request, context, candidates, providerCalls };
}

export function hasReliableSearchResult(scored, threshold) {
  const strong = scored.filter((item) => item.score.qualityRank >= threshold && !item.score.gates.length);
  if (!strong.length) return false;
  // Brave indexes third-party thumbnails whose origin commonly rejects direct
  // downloads. Do not stop the query ladder on Brave metadata alone.
  return strong.some((item) => item.candidate.providerId !== 'brave-image')
    || new Set(strong.map((item) => item.candidate.providerId)).size > 1;
}

function scoredCandidates(pool, memory, usedIdentities) {
  const licensePolicy = pool.request?.contentType === 'documentary'
    ? (process.env.DOCUMENTARY_LICENSE_POLICY || 'editorial')
    : (process.env.LICENSE_POLICY || 'commercial');
  return pool.candidates.map((candidate) => {
    const verdict = licenseAllowed(candidate.license, licensePolicy);
    const score = scoreAssetCandidate(candidate, pool.request, pool.context, memory);
    const identity = candidate.sourceUrl || candidate.localPath || candidate.id;
    if (!verdict.ok) {
      score.resolutionStatus = 'unusable';
      score.qualityRank = 0;
      score.gates.push(`license: ${verdict.why}`);
    }
    if (usedIdentities.has(identity)) {
      score.resolutionStatus = 'unusable';
      score.qualityRank = 0;
      score.gates.push('exact_asset_reuse');
    }
    if (pool.request.nativeMotionRequired && candidate.type !== 'video' && !candidate.isMotionFallback) {
      score.resolutionStatus = 'unusable';
      score.qualityRank = 0;
      score.gates.push('native_motion_required');
    }
    return { candidate, score };
  }).sort(compareCandidateScores);
}

/**
 * Keep quality ordering while ensuring a broken host cannot consume the whole
 * materialization budget. Search metadata can look excellent even when every
 * URL returned by one provider is hotlink-blocked or not an image.
 */
export function buildMaterializationQueue(ranked, maxAttempts = 10, { preferVideo = false } = {}) {
  const parsedLimit = Number(maxAttempts);
  const attemptLimit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(50, Math.floor(parsedLimit)))
    : 10;
  const rawViable = ranked.filter(acceptable);
  const viable = preferVideo
    ? [...rawViable].sort((a, b) => Number(b.candidate.type === 'video') - Number(a.candidate.type === 'video'))
    : rawViable;
  const queue = viable.slice(0, Math.min(4, attemptLimit));
  const represented = new Set(queue.map((item) => item.candidate.providerId));

  const hasVideo = queue.some((item) => item.candidate.type === 'video');
  if (!hasVideo) {
    const topVideo = viable.find((item) => item.candidate.type === 'video');
    if (topVideo && !queue.includes(topVideo)) {
      queue.splice(Math.min(1, queue.length), 0, topVideo);
    }
  }

  for (const item of viable) {
    if (queue.length >= attemptLimit) break;
    if (!represented.has(item.candidate.providerId)) {
      queue.push(item);
      represented.add(item.candidate.providerId);
    }
  }
  for (const item of viable) {
    if (queue.length >= attemptLimit) break;
    if (!queue.includes(item)) queue.push(item);
  }
  return queue;
}

function boundedAttemptCount(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

export function resolveMaterializationAttemptLimits(env = process.env) {
  return {
    primary: boundedAttemptCount(env.ASSET_PRIMARY_MATERIALIZATION_ATTEMPTS, 6, 3, 12),
    emergency: boundedAttemptCount(env.ASSET_EMERGENCY_MATERIALIZATION_ATTEMPTS, 3, 0, 6),
  };
}

export function shouldPreferVideoForCoverage({
  request,
  currentVideoDuration = 0,
  totalPlannedDuration = 1,
  minVideoShare = 0,
  consecutiveImageSelections = 0,
  maxPhotoRun = 10,
} = {}) {
  const explicitImage = request?.preferredMediaType === 'image';
  if (request?.nativeMotionRequired || request?.preferredMediaType === 'video') return true;
  if (explicitImage) return false;
  const videoShare = Number(currentVideoDuration) / Math.max(1, Number(totalPlannedDuration));
  const videoShareDeficit = videoShare < (Number(minVideoShare) - 0.001);
  const photoRunNeedsMotion = Number(consecutiveImageSelections) >= Math.max(1, Number(maxPhotoRun) || 10) - 1;
  return videoShareDeficit || photoRunNeedsMotion;
}

async function materializeCandidate(item, request, dir, publicDir, sequence, usedHashes) {
  const candidate = item.candidate;
  const isVideoCandidate = candidate.type === 'video'
    || candidate.mediaType === 'video'
    || /\.(mp4|mov|webm|m4v)(?:$|\?)/i.test(String(candidate.localPath || candidate.sourceUrl || ''));
  const ext = isVideoCandidate ? 'mp4' : 'jpg';
  const suffix = sequence < 26 ? String.fromCharCode(97 + sequence) : `cand_${sequence}`;
  const file = path.join(dir, `${request.storyboardShotId}_${suffix}.${ext}`);

  if (candidate.isDeliberateReuse && candidate.localPath) {
    try {
      await fs.copyFile(candidate.localPath, file);
      const sha256ContentHash = await computeFileSha256(file);
      const assetType = isVideoCandidate ? 'video' : 'image';
      const durationValue = Number(candidate.durationSeconds ?? candidate.duration);
      return {
        file,
        hash: candidate.hash || sha256ContentHash,
        sha256ContentHash,
        clipSimilarity: 0.85,
        asset: {
          type: assetType,
          width: candidate.width || 1920,
          height: candidate.height || 1080,
          ...(assetType === 'video' && Number.isFinite(durationValue) && durationValue > 0 ? { duration: durationValue } : {}),
          focal: candidate.focal || { x: 0.5, y: assetType === 'video' ? 0.45 : 0.5 },
          isDeliberateReuse: true,
          sha256ContentHash,
          src: path.relative(publicDir, file).split(path.sep).join('/'),
          source: candidate.providerId || 'local-bank',
          tier: 'verified',
          generic: false,
          label: candidate.label || null,
          license: candidate.license || null,
          relevance: 0.85,
          assetRequestId: request.id,
          storyboardShotId: request.storyboardShotId,
          providerCandidateId: candidate.id,
          sourceUrl: candidate.sourceUrl || candidate.url || candidate.license?.page || null,
          query: candidate.query || null,
          queryStage: candidate.queryStage || null,
        },
      };
    } catch {
      // fall through to materialise
    }
  }

  const sourceCandidate = { ...candidate, url: candidate.sourceUrl, duration: candidate.durationSeconds, source: candidate.providerId,
    minimumShortSide: request.assetIntent === 'data' ? 540 : undefined };
  try {
    const info = candidate.type === 'video'
      ? await materialiseVideo(sourceCandidate, file)
      : await materialiseImage(sourceCandidate, file);
    const { minWidth, minHeight } = materializedMinimums(request, info);
    // The composition preflight permits at most ~28% source upscaling. Apply
    // the same boundary to the real downloaded file because search indexes
    // often advertise dimensions larger than the retrievable thumbnail.
    const belowStandard = (minWidth && info.width < minWidth * .72) || (minHeight && info.height < minHeight * .72);
    const usableFallback = (info.width >= minWidth * .45 && info.height >= minHeight * .45 && Math.min(info.width, info.height) >= 360)
      || (request.assetIntent === 'data' && info.width >= minWidth * .45 && info.height >= minHeight * .5);
    if (belowStandard && !usableFallback) {
      await fs.rm(file, { force: true });
      return { rejected: `materialized_resolution_below_minimum:${info.width}x${info.height}` };
    }
    if (info.hash && usedHashes.some((hash) => hamming(hash, info.hash) <= 10)) {
      await fs.rm(file, { force: true });
      return { rejected: 'visual_duplicate' };
    }
    if (candidate.type === 'video' && info.duration < Math.min(request.constraints?.durationHint || 3, 3)) {
      await fs.rm(file, { force: true });
      return { rejected: 'clip_too_short' };
    }
    const contrastive = candidate.type === 'image' && relevanceEnabled()
      ? await contrastiveRelevance(
        file,
        request.visualProposition?.positiveDescriptions || [request.concept],
        request.visualProposition?.negativeConfusers || request.exclusions || [],
      )
      : { available: false, positiveScore: null, negativeScore: null, margin: null };
    const clipSimilarity = contrastive.positiveScore;
    const { hash, ...media } = info;
    const sha256ContentHash = await computeFileSha256(file);
    return {
      file,
      hash,
      sha256ContentHash,
      clipSimilarity,
      contrastive,
      asset: {
        ...media,
        sha256ContentHash,
        src: path.relative(publicDir, file).split(path.sep).join('/'),
        source: candidate.providerId,
        tier: belowStandard ? 'fallback' : candidate.tier,
        generic: candidate.generic,
        label: candidate.label || null,
        license: candidate.license || null,
        relevance: clipSimilarity,
        assetRequestId: request.id,
        storyboardShotId: request.storyboardShotId,
        providerCandidateId: candidate.id,
        sourceUrl: candidate.sourceUrl || candidate.url || candidate.license?.page || null,
        query: candidate.query || null,
        queryStage: candidate.queryStage || null,
      },
    };
  } catch (error) {
    return { rejected: error.message };
  }
}

export function materializedMinimums(request, media) {
  let minWidth = request.constraints?.minWidth || 0;
  const minHeight = request.constraints?.minHeight || 0;
  // Portrait sources in a landscape edit are intentionally placed in the
  // half-width layered treatment, so they do not need full-canvas width.
  if (request.constraints?.orientation === 'landscape' && media.height > media.width * 1.15) minWidth *= .5;
  return { minWidth, minHeight };
}

function buildAssetQualityDiagnostics({ assetRequests, requestReports, pools, memory }) {
  let excellent = 0;
  let good = 0;
  let acceptableCount = 0;
  let weak = 0;
  let unresolved = 0;

  let totalSemantic = 0;
  let totalPresentation = 0;
  let resolvedCount = 0;

  let subjectMismatchCount = 0;
  let entityMismatchCount = 0;
  let portraitFalseMatchCount = 0;
  let logoFalseMatchCount = 0;
  let buildingFalseMatchCount = 0;
  let clichePenaltyCount = 0;

  const queryStageUsage = { EXACT: 0, SPECIFIC_VARIANT: 0, ENTITY_SUBJECT: 0, CONCEPTUAL_FALLBACK: 0 };
  const mediaDistribution = { image: 0, video: 0 };
  const providerDistribution = {};
  const providerCandidateCounts = {};
  let providerCalls = 0;

  for (const pool of pools) {
    for (const call of pool.providerCalls || []) {
      providerCalls++;
      providerCandidateCounts[call.providerId] = (providerCandidateCounts[call.providerId] || 0) + call.candidateCount;
    }
  }

  for (const report of requestReports) {
    const status = report.resolutionStatus;
    if (status === 'excellent') excellent++;
    else if (status === 'good') good++;
    else if (status === 'acceptable') acceptableCount++;
    else if (status === 'media_reuse') acceptableCount++;
    else if (status === 'weak') weak++;
    else unresolved++;

    if (report.selectedCandidate) {
      const sel = report.selectedCandidate;
      resolvedCount++;
      totalSemantic += sel.scores?.semantic?.overall || 0;
      totalPresentation += sel.scores?.presentation?.overall || 0;
      if (sel.queryStage && queryStageUsage[sel.queryStage] !== undefined) {
        queryStageUsage[sel.queryStage]++;
      }
      mediaDistribution[sel.mediaType] = (mediaDistribution[sel.mediaType] || 0) + 1;
      providerDistribution[sel.provider] = (providerDistribution[sel.provider] || 0) + 1;
    }

    for (const rej of report.rejectedTopCandidates || []) {
      const gates = rej.gates || [];
      if (gates.includes('subject_mismatch')) subjectMismatchCount++;
      if (gates.includes('entity_mismatch')) entityMismatchCount++;
      if (gates.includes('portrait_false_match')) portraitFalseMatchCount++;
      if (gates.includes('logo_false_match')) logoFalseMatchCount++;
      if (gates.includes('building_false_match')) buildingFalseMatchCount++;
      if (rej.penalties?.cliche > 0) clichePenaltyCount++;
    }
  }

  let exactReuseCount = 0;
  let conceptReuseCount = 0;
  for (const sel of memory.selections || []) {
    if (sel.usageCount > 1) exactReuseCount++;
  }
  for (const count of memory.concepts.values()) {
    if (count > 1) conceptReuseCount += (count - 1);
  }

  return {
    requestsTotal: assetRequests.length,
    excellent,
    good,
    acceptable: acceptableCount,
    weak,
    unresolved,
    providerCalls,
    providerCandidateCounts,
    queryStageUsage,
    averageSemanticScores: resolvedCount ? Number((totalSemantic / resolvedCount).toFixed(3)) : 0,
    averagePresentationScores: resolvedCount ? Number((totalPresentation / resolvedCount).toFixed(3)) : 0,
    subjectMismatchCount,
    entityMismatchCount,
    portraitFalseMatchCount,
    logoFalseMatchCount,
    buildingFalseMatchCount,
    clichePenaltyCount,
    exactReuseCount,
    conceptReuseCount,
    mediaDistribution,
    providerDistribution,
  };
}

/** Reuse approved media when a request cannot produce another acceptable asset. */
export function applyMediaOnlyReuseFallbacks({ assets, requestReports, assetRequests, sceneIds = [], format = 'landscape' }) {
  const sceneIndex = new Map(sceneIds.map((id, index) => [id, index]));
  const requestByShot = new Map(assetRequests.map((request) => [request.storyboardShotId, request]));
  const approved = [];
  const reuseCounts = new Map();

  for (const [sceneId, sceneAssets] of Object.entries(assets)) {
    for (const [shotId, asset] of Object.entries(sceneAssets.byShot || {})) {
      if (asset && !asset.unresolved && ['image', 'video'].includes(asset.type)) {
        approved.push({ sceneId, shotId, asset, index: sceneIndex.get(sceneId) ?? Number.MAX_SAFE_INTEGER });
        reuseCounts.set(asset.src, (reuseCounts.get(asset.src) || 0) + 1);
      }
    }
  }
  if (!approved.length) return {};

  // For YouTube production quality, strictly limit reuse to at most 2 occurrences
  // (1 original + 1 reuse). Never allow a single asset to dominate an 8-minute video.
  const maxReuseCount = 2;

  const fallbacks = {};
  for (const report of requestReports) {
    if (!['unresolved', 'weak'].includes(report.resolutionStatus)) continue;
    const request = requestByShot.get(report.storyboardShotId);
    const target = assets[report.sceneId];
    if (!request || !target) continue;
    const targetIndex = sceneIndex.get(report.sceneId) ?? Number.MAX_SAFE_INTEGER;
    const evaluatedSources = approved.filter((source) => (reuseCounts.get(source.asset.src) || 0) < maxReuseCount).map((source) => {
      const judgment = judgeAssetCandidate({
        candidate: {
          ...source.asset,
          isDeliberateReuse: true,
          id: source.asset.id || source.asset.providerCandidateId || source.asset.src,
          label: source.asset.label || source.asset.visibleMeaning || '',
          description: source.asset.visualInspection?.sceneSummary || '',
        },
        inspection: source.asset.visualInspection || {},
        visibleNeed: request.visibleNeed,
        targetFormat: format,
        retrievalScore: { finalScore: source.asset.finalEditorialScore || 0.5 },
        editorialMode: request.visibleNeed?.editorialMode,
      });
      const directRequired = request.visualProposition?.literalness === 'DIRECT' || request.evidenceRequired;
      const sameSceneContinuity = source.sceneId === report.sceneId
        && !directRequired
        && judgment.classification !== 'ACCIDENTAL'
        && !judgment.comparison?.foreignEntityConflict;
      const valid = (judgment.accepted
        && !judgment.rejected
        && !['WRONG', 'ACCIDENTAL'].includes(judgment.classification)
        && (!directRequired || judgment.classification === 'DIRECT'))
        || sameSceneContinuity;
      const effectiveJudgment = sameSceneContinuity && (judgment.rejected || !judgment.accepted)
        ? {
          ...judgment,
          accepted: true,
          rejected: false,
          classification: judgment.classification === 'WRONG' ? 'CONTEXTUAL' : judgment.classification,
          finalEditorialScore: Math.max(0.55, judgment.finalEditorialScore || 0.55),
          rejectReasons: [],
        }
        : judgment;
      return { source, judgment: effectiveJudgment, valid };
    }).filter((item) => item.valid)
      .sort((a, b) => {
        const aCount = reuseCounts.get(a.source.asset.src) || 0;
        const bCount = reuseCounts.get(b.source.asset.src) || 0;
        if (aCount !== bCount) return aCount - bCount;
        const aAdjacent = Math.abs(a.source.index - targetIndex) <= 1 ? 1 : 0;
        const bAdjacent = Math.abs(b.source.index - targetIndex) <= 1 ? 1 : 0;
        if (aAdjacent !== bAdjacent) return aAdjacent - bAdjacent;
        return (b.judgment.finalEditorialScore || 0) - (a.judgment.finalEditorialScore || 0)
          || Math.abs(a.source.index - targetIndex) - Math.abs(b.source.index - targetIndex);
      });
    const evaluated = evaluatedSources[0];
    // Never fill an unresolved production shot with the nearest unrelated
    // asset. Missing coverage must remain unresolved so production fails with
    // an actionable media error instead of publishing misleading imagery.
    if (!evaluated) continue;
    const { source, judgment } = evaluated;

    const reuseReason = `No new approved media was available; reused nearest approved ${source.asset.type} from ${source.sceneId}.`;
    const reusedAsset = {
      ...source.asset,
      isDeliberateReuse: true,
      storyboardShotId: report.storyboardShotId,
      deliberateReuseReason: reuseReason,
      reusedFromShotId: source.shotId,
      visibleNeed: request.visibleNeed || null,
      editorialJudgment: { ...judgment, selectionReason: reuseReason },
      assetIdentityChain: source.asset.assetIdentityChain ? {
        ...source.asset.assetIdentityChain,
        solvedSceneAssetId: `${report.sceneId}:${report.storyboardShotId}`,
        timelineAssetId: report.storyboardShotId,
      } : undefined,
    };
    target.byShot[report.storyboardShotId] = reusedAsset;
    reuseCounts.set(reusedAsset.src, (reuseCounts.get(reusedAsset.src) || 0) + 1);
    if (!target.primary || target.primary.unresolved) target.primary = reusedAsset;
    else if (!target.alternates.some((asset) => asset?.src === reusedAsset.src)) target.alternates.push(reusedAsset);

    report.resolutionStatus = 'media_reuse';
    report.editorialRetryReason = 'approved_media_reuse';
    report.selectedCandidate = {
      provider: reusedAsset.providerId || reusedAsset.provider || reusedAsset.source || 'approved-reuse',
      sourceId: reusedAsset.id || reusedAsset.assetId || reusedAsset.src,
      candidateId: `reuse:${source.shotId}`,
      query: request.concept,
      queryStage: 'APPROVED_MEDIA_REUSE',
      label: reusedAsset.label,
      mediaType: reusedAsset.type,
      scores: { semantic: { overall: 0.5 }, presentation: { overall: 0.8 } },
      selectionReasons: [reuseReason],
    };
    report.fallbackAuditTraces = [...(report.fallbackAuditTraces || []), {
      fallbackType: 'approved_media_reuse',
      whyTriggered: 'All new media candidates failed production gates',
      candidateBefore: report.rejectedTopCandidates?.[0]?.candidateId || null,
      candidateAfter: source.asset.id || source.asset.src,
      representationAfter: 'media',
    }];
    fallbacks[report.storyboardShotId] = { fromShotId: source.shotId, assetSrc: reusedAsset.src, reason: reuseReason };
  }
  return fallbacks;
}

/** Resolve shot requests through staged providers, semantic gates, and video-level memory. */
export async function directAssets(plan, specs, {
  publicDir,
  format,
  assetRequests,
  providers = defaultAssetProviders,
  allowGenerated = false,
  unresolvedMediaMode = 'FAIL_PRODUCTION_RENDER',
  publishMode = 'PRODUCTION_RENDER',
  offline = false,
  signal = null,
}) {
  const throwIfAborted = () => {
    if (!signal?.aborted) return;
    const reason = signal.reason instanceof Error ? signal.reason : new Error('Asset resolution cancelled');
    if (!reason.name) reason.name = 'AbortError';
    throw reason;
  };
  throwIfAborted();
  if (allowGenerated) throw new Error('Generated media providers are disabled for V1');
  if (!assetRequests?.length) throw new Error('directAssets requires canonical-shot AssetRequest objects');
  resetSearchStats();
  const dir = path.join(publicDir, 'assets');
  await fs.mkdir(dir, { recursive: true });
  const activeProviders = offline
    ? providers.filter((provider) => ['local-bank', 'local-assets'].includes(provider.id))
    : providers;
  const pools = await mapLimit(assetRequests, 3, (request) => gather(request, activeProviders));
  throwIfAborted();
  const memory = new VideoAssetMemory();
  const usedIdentities = new Set();
  const usedHashes = [];
  const assets = Object.fromEntries(plan.scenes.map((scene) => [scene.id, { primary: null, alternates: [], byShot: {} }]));
  const requestReports = [];
  const editorialAssetJudgments = {};
  const editorialUsefulnessRecords = {};
  const queryQualityFeedback = [];
  const visualInspections = {};
  const videoWindowSelections = {};
  const formatFitnessEvaluations = {};

  const totalPlannedDuration = assetRequests.reduce((sum, r) => sum + (Number(r.constraints?.durationHint) || 3.5), 0) || 45;
  const targetContentType = assetRequests[0]?.contentType || 'explainer';
  const targetProfile = getContentVisualProfile(targetContentType);
  const minVideoShare = targetProfile?.minVideoShare || 0.10;
  const maxPhotoRun = targetProfile?.maxPhotoRun || 10;
  let consecutiveImageSelections = 0;

  for (const pool of pools) {
    throwIfAborted();
    const { request, context } = pool;
    console.log(`   [Shot ${request.storyboardShotId}] resolving "${request.concept}" (${request.preferredMediaType || 'any'})...`);
    const fallbackAuditTraces = [];
    const ranked = scoredCandidates(pool, memory, usedIdentities);

    const currentVideoDuration = assetRequests
      .filter((r) => assets[r.sceneId]?.byShot[r.storyboardShotId]?.type === 'video')
      .reduce((sum, r) => sum + (Number(r.constraints?.durationHint) || 3.5), 0);
    const preferVideo = shouldPreferVideoForCoverage({
      request,
      currentVideoDuration,
      totalPlannedDuration,
      minVideoShare,
      consecutiveImageSelections,
      maxPhotoRun,
    });

    // Search metadata ranks the download shortlist only. It is not semantic proof.
    const {
      primary: maxPrimaryAttempts,
      emergency: maxEmergencyAttempts,
    } = resolveMaterializationAttemptLimits();
    const viable = buildMaterializationQueue(ranked, maxPrimaryAttempts, { preferVideo });
    const materialized = [];
    const materializationRejects = [];
    for (let index = 0; index < viable.length; index++) {
      throwIfAborted();
      const item = viable[index];
      const result = await materializeCandidate(item, request, dir, publicDir, index, usedHashes);
      throwIfAborted();
      if (result.asset) {
        const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
        if (judgment.accepted && !judgment.rejected) materialized.push({ ...item, ...result });
        else {
          await fs.rm(result.file, { force: true });
          materializationRejects.push({ candidateId: item.candidate.id, reason: judgment.rejectReasons.join('; ') });
        }
      } else materializationRejects.push({ candidateId: item.candidate.id, reason: result.rejected });
      const hasApprovedVideo = materialized.some((m) => m.candidate.type === 'video');
      if (materialized.length >= 2 && (!preferVideo || hasApprovedVideo)) break;
    }

    const primaryHasApprovedVideo = materialized.some((item) => item.candidate.type === 'video');
    if (!materialized.length || (preferVideo && !primaryHasApprovedVideo)) {
      const emergencyCandidates = ranked
        .filter((item) => !viable.includes(item) && item.score.qualityRank >= 1)
        .sort((a, b) => {
          if (!preferVideo) return 0;
          return Number(b.candidate.type === 'video') - Number(a.candidate.type === 'video');
        })
        .slice(0, maxEmergencyAttempts);
      for (let index = 0; index < emergencyCandidates.length; index++) {
        throwIfAborted();
        const item = emergencyCandidates[index];
        const result = await materializeCandidate(item, request, dir, publicDir, viable.length + index, usedHashes);
        throwIfAborted();
        if (result.asset) {
          const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
          if (judgment.rejected || !judgment.accepted) {
            await fs.rm(result.file, { force: true });
            materializationRejects.push({ candidateId: item.candidate.id, reason: judgment.rejectReasons.join('; ') });
            continue;
          }
          fallbackAuditTraces.push({
            fallbackType: 'emergency_candidate',
            whyTriggered: preferVideo && !primaryHasApprovedVideo
              ? 'Primary candidates produced no approved motion asset before the photo-run limit'
              : 'Top viable candidates failed materialization',
            candidateBefore: viable[0]?.candidate?.id || null,
            candidateAfter: item.candidate.id,
            semanticClassBefore: viable[0]?.editorialJudgment?.classification || null,
            semanticClassAfter: judgment.classification,
          });
          materialized.push({ ...item, ...result });
          if (!preferVideo || item.candidate.type === 'video') break;
        } else {
          materializationRejects.push({ candidateId: item.candidate.id, reason: result.rejected });
        }
      }
    }

    const hasApprovedVideoAfterEmergency = materialized.some((item) => item.candidate.type === 'video');
    if (!materialized.length || (preferVideo && !hasApprovedVideoAfterEmergency)) {
      const fallbackQuery = context.targetSubject.join(' ') || request.concept;

      // Step 5a: If video candidates failed Gate 2 or photo-run breaking needs motion, query simplified video queries first
      const isVideoPreferred = preferVideo || request.preferredSource === 'video' || request.preferredMediaType === 'video' || request.nativeMotionRequired;
      if (isVideoPreferred) {
        const simplifiedVideoQueries = [
          context.targetSubject.slice(0, 3).join(' '),
          context.targetSubject.slice(0, 2).join(' '),
        ].filter((q) => q && q.length > 3 && q !== request.concept);

        for (const query of simplifiedVideoQueries) {
          try {
            const videoResults = await searchAssetProviderStage(
              { ...request, activeQueries: [query], activeQueryStage: 'SIMPLIFIED_VIDEO_FALLBACK' },
              context,
              { id: 'SIMPLIFIED_VIDEO_FALLBACK', queries: [query] },
              providers.filter((p) => p.id === 'pexels-video')
            );
            for (let i = 0; i < videoResults.candidates.length; i++) {
              const candidate = videoResults.candidates[i];
              const score = scoreAssetCandidate(candidate, request, context, memory);
              if (score.qualityRank < 1) continue;
              const item = { candidate, score };
              const result = await materializeCandidate(item, request, dir, publicDir, viable.length + materialized.length + 20, usedHashes);
              if (result.asset) {
                const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
                if (judgment.accepted && !judgment.rejected) {
                  result.asset.tier = 'fallback';
                  fallbackAuditTraces.push({
                    fallbackType: 'simplified_video',
                    whyTriggered: 'Specific video query failed Gate 2; simplified video query succeeded',
                    candidateBefore: ranked[0]?.candidate?.id || null,
                    candidateAfter: candidate.id,
                    semanticClassBefore: ranked[0]?.editorialJudgment?.classification || null,
                    semanticClassAfter: judgment.classification,
                  });
                  materialized.push({ ...item, ...result });
                  break;
                } else {
                  await fs.rm(result.file, { force: true });
                }
              }
            }
            if (materialized.some((m) => m.candidate.type === 'video')) break;
          } catch {}
        }
      }

      // Step 5b: If primary query stage candidates were rejected at Gate 2, search untried queryLadder stages
      // and concrete visual searchExperiments before falling back to generic targetSubject or reuse.
      if (!materialized.length) {
        const alreadyTried = new Set(
          (pool.providerCalls || []).flatMap((c) => c.queries || []).map((q) => String(q || '').toLowerCase().trim()),
        );
        const directRequired = request.visualProposition?.literalness === 'DIRECT' || request.evidenceRequired;
        const untriedQueries = [...new Set([
          ...context.queryLadder.flatMap((stage) => stage.queries || []),
          ...(!directRequired ? (request.visibleNeed?.searchExperiments || []) : []),
          fallbackQuery,
        ].map((q) => String(q || '').trim()).filter(Boolean))].filter((q) => !alreadyTried.has(q.toLowerCase()));

        if (!untriedQueries.length && fallbackQuery) untriedQueries.push(fallbackQuery);

        for (const q of untriedQueries.slice(0, 4)) {
          const bankResults = await searchImageBank(q, { limit: 3 });
          let onlineResults = [];
          try {
            const onlineBatch = await searchAssetProviderStage(
              { ...request, activeQueries: [q], activeQueryStage: 'LADDER_EXPERIMENT_FALLBACK', allowImageFallback: true },
              context,
              { id: 'LADDER_EXPERIMENT_FALLBACK', queries: [q] },
              activeProviders,
            );
            onlineResults = onlineBatch.candidates || [];
          } catch {}

          const fallbackCandidates = [
            ...bankResults.map((r) => ({ ...r, providerId: 'local-bank', tier: 'fallback' })),
            ...onlineResults.slice(0, 6),
          ];

          for (let index = 0; index < fallbackCandidates.length; index++) {
            const rawCand = fallbackCandidates[index];
            const identity = rawCand.sourceUrl || rawCand.localPath || rawCand.id;
            if (usedIdentities.has(identity)) continue;
            const candidate = {
              ...rawCand,
              query: q,
              queryStage: rawCand.providerId === 'local-bank' ? 'MOTION_IMAGE_FALLBACK' : 'LADDER_EXPERIMENT_FALLBACK',
              isMotionFallback: rawCand.type !== 'video',
            };
            const score = scoreAssetCandidate(candidate, request, context, memory);
            if (score.resolutionStatus === 'unusable') continue;
            const item = { candidate, score };
            const result = await materializeCandidate(item, request, dir, publicDir, viable.length + materialized.length + index + 30, usedHashes);
            if (result.asset) {
              const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
              if (judgment.rejected || !judgment.accepted) {
                await fs.rm(result.file, { force: true });
                materializationRejects.push({ candidateId: candidate.id, reason: judgment.rejectReasons.join('; ') });
                continue;
              }
              result.asset.tier = 'fallback';
              if (candidate.type !== 'video') result.asset.isMotionFallback = true;
              fallbackAuditTraces.push({
                fallbackType: 'ladder_experiment_fallback',
                whyTriggered: `Initial stage candidates failed editorial gates; resolved via fallback query "${q}"`,
                candidateBefore: ranked[0]?.candidate?.id || null,
                candidateAfter: candidate.id,
                semanticClassBefore: ranked[0]?.editorialJudgment?.classification || null,
                semanticClassAfter: judgment.classification,
              });
              materialized.push({ ...item, ...result });
              console.log(`   ℹ [Shot ${request.storyboardShotId}] Resolved via fallback query "${q}": ${result.asset.label || result.asset.src}`);
              break;
            }
          }
          if (materialized.length) break;
        }
      }
    }

    // Step 6 of Unresolved Media Repair Ladder: Deliberate asset reuse with detail crop
    if (!materialized.length && memory.selections?.length > 0) {
      let matchingPrevious = memory.selections.find((sel) => {
        const isSameEntity = context.primaryEntity && sel.concept?.toLowerCase().includes(context.primaryEntity.toLowerCase());
        const isSameConcept = sel.concept?.toLowerCase() === request.concept?.toLowerCase();
        return (isSameEntity || isSameConcept) && sel.usageCount < 2;
      });
      // Cross-concept reuse is forbidden. Only the same entity/concept may be
      // reframed, and the editorial judge still revalidates it for this shot.
      if (matchingPrevious && matchingPrevious.candidate) {
        const reusedCandidate = {
          ...matchingPrevious.candidate,
          isDeliberateReuse: true,
          deliberateReuseReason: `Continuing narrative continuity: reusing verified visual for "${request.concept}" with detail crop`,
        };
        const score = scoreAssetCandidate(reusedCandidate, request, context, memory);
        const item = { candidate: reusedCandidate, score };
        const result = await materializeCandidate(item, request, dir, publicDir, 99, usedHashes);
        if (result.asset) {
          const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
          if (judgment.classification !== 'ACCIDENTAL' && judgment.classification !== 'WRONG' && judgment.accepted && editorialUsefulnessRecords[`${request.storyboardShotId}:${reusedCandidate.id}`]?.distractionRisk < 0.60) {
            result.asset.deliberateReuseReason = reusedCandidate.deliberateReuseReason;
            fallbackAuditTraces.push({
              fallbackType: 'deliberate_reuse',
              whyTriggered: 'Search candidates exhausted or unapproved',
              candidateBefore: ranked[0]?.candidate?.id || null,
              candidateAfter: reusedCandidate.id,
              semanticClassBefore: ranked[0]?.editorialJudgment?.classification || null,
              semanticClassAfter: judgment.classification,
            });
            materialized.push({ ...item, ...result });
          } else {
            await fs.rm(result.file, { force: true });
          }
        }
      }
    }

    // CLIP is a secondary tiebreaker only; metadata quality and semantic gates remain first.
    materialized.sort((a, b) => compareCandidateScores(a, b, request.constraints?.orientation)
      || (b.clipSimilarity ?? -1) - (a.clipSimilarity ?? -1));

    // Enforce Gate 2: only select candidates that passed Gate 2!
    const validApproved = materialized.filter((item) => item.editorialJudgment && item.editorialJudgment.accepted && !item.editorialJudgment.rejected);
    let selected = validApproved[0] || null;
    if (preferVideo && validApproved.length > 1) {
      const videoCandidate = validApproved.find((item) => item.candidate.type === 'video');
      if (videoCandidate) selected = videoCandidate;
    }

    // Step 6 of Unresolved Media Repair Ladder: Deliberate asset reuse if search candidates were unapproved
    if (!selected && memory.selections?.length > 0) {
      let matchingPrevious = memory.selections.find((sel) => {
        const isSameEntity = context.primaryEntity && sel.concept?.toLowerCase().includes(context.primaryEntity.toLowerCase());
        const isSameConcept = sel.concept?.toLowerCase() === request.concept?.toLowerCase();
        return (isSameEntity || isSameConcept) && sel.usageCount < 2;
      });
      if (!matchingPrevious) {
        // Fallback reuse is strictly restricted to same-scene continuity (e.g. detail crop of wide establishing)
        matchingPrevious = memory.selections.find((sel) => sel.lastUsedScene === request.sceneId && sel.usageCount < 2 && sel.candidate && !sel.candidate.unresolved);
      }
      if (matchingPrevious && matchingPrevious.candidate) {
        const prevAsset = assets[matchingPrevious.lastUsedScene]?.byShot[matchingPrevious.lastUsedShot] || assets[matchingPrevious.lastUsedScene]?.primary;
        const prevLocalPath = prevAsset?.src ? path.join(publicDir, prevAsset.src) : (matchingPrevious.candidate.localPath || matchingPrevious.candidate.file);
        const reusedCandidate = {
          ...matchingPrevious.candidate,
          type: prevAsset?.type || matchingPrevious.candidate.type,
          width: prevAsset?.width || matchingPrevious.candidate.width,
          height: prevAsset?.height || matchingPrevious.candidate.height,
          durationSeconds: prevAsset?.duration ?? matchingPrevious.candidate.durationSeconds,
          focal: prevAsset?.focal || matchingPrevious.candidate.focal,
          localPath: prevLocalPath,
          isDeliberateReuse: true,
          deliberateReuseReason: `Continuing narrative continuity: reusing verified visual for "${request.concept}" with detail crop`,
        };
        const score = scoreAssetCandidate(reusedCandidate, request, context, memory);
        const item = { candidate: reusedCandidate, score };
        const result = await materializeCandidate(item, request, dir, publicDir, 99, usedHashes);
        if (result.asset) {
          const judgment = await evaluateAndJudgeCandidate(item, request, format, visualInspections, editorialAssetJudgments, formatFitnessEvaluations, editorialUsefulnessRecords, result.file, publishMode === 'PRODUCTION_RENDER');
          const directRequired = request.visualProposition?.literalness === 'DIRECT' || request.evidenceRequired;
          const sameSceneContinuity = matchingPrevious.lastUsedScene === request.sceneId
            && !directRequired
            && judgment.classification !== 'ACCIDENTAL'
            && !judgment.comparison?.foreignEntityConflict
            && !judgment.rejectReasons?.some((r) => r.includes('pixel_inspection') || r.includes('black'));
          if ((judgment.classification !== 'ACCIDENTAL' && judgment.classification !== 'WRONG' && judgment.accepted && editorialUsefulnessRecords[`${request.storyboardShotId}:${reusedCandidate.id}`]?.distractionRisk < 0.60) || sameSceneContinuity) {
            if (sameSceneContinuity && (judgment.rejected || !judgment.accepted)) {
              const promoted = {
                ...judgment,
                accepted: true,
                rejected: false,
                classification: judgment.classification === 'WRONG' ? 'CONTEXTUAL' : judgment.classification,
                finalEditorialScore: Math.max(0.55, judgment.finalEditorialScore || 0.55),
                rejectReasons: [],
                selectionReason: reusedCandidate.deliberateReuseReason,
              };
              item.editorialJudgment = promoted;
              item.score.resolutionStatus = 'resolved';
              item.score.qualityRank = Math.max(2, item.score.qualityRank || 0);
              editorialAssetJudgments[`${request.storyboardShotId}:${reusedCandidate.id}`] = promoted;
            }
            result.asset.deliberateReuseReason = reusedCandidate.deliberateReuseReason;
            fallbackAuditTraces.push({
              fallbackType: sameSceneContinuity && !judgment.accepted ? 'same_scene_continuity_reuse' : 'deliberate_reuse',
              whyTriggered: sameSceneContinuity && !judgment.accepted
                ? 'Secondary shot query exhausted; continuing verified visual from the same scene'
                : 'Search candidates unapproved or failed Gate 2',
              candidateBefore: ranked[0]?.candidate?.id || null,
              candidateAfter: reusedCandidate.id,
              semanticClassBefore: ranked[0]?.editorialJudgment?.classification || null,
              semanticClassAfter: item.editorialJudgment?.classification || judgment.classification,
            });
            selected = { ...item, ...result };
          } else {
            await fs.rm(result.file, { force: true });
          }
        }
      }
    }

    for (const loser of materialized.filter((item) => item !== selected)) await fs.rm(loser.file, { force: true });

    if (selected) {
      consecutiveImageSelections = selected.candidate.type === 'video'
        ? 0
        : consecutiveImageSelections + 1;
      const ext = selected.candidate.type === 'video' ? 'mp4' : 'jpg';
      const canonicalFile = path.join(dir, `${request.storyboardShotId}_a.${ext}`);
      if (selected.file !== canonicalFile) {
        try {
          await fs.rename(selected.file, canonicalFile);
          selected.file = canonicalFile;
          selected.asset.src = path.relative(publicDir, canonicalFile).split(path.sep).join('/');
        } catch {}
      }

      const finalSha256 = await computeFileSha256(selected.file);
      selected.sha256ContentHash = finalSha256;
      selected.asset.sha256ContentHash = finalSha256;
      selected.asset.assetIdentityChain = {
        candidateId: selected.candidate.id || selected.candidate.sourceUrl || selected.candidate.localPath || 'candidate',
        materializedAssetId: path.basename(selected.file),
        solvedSceneAssetId: `${request.sceneId}:${request.storyboardShotId}`,
        timelineAssetId: request.storyboardShotId,
        rendererAssetId: selected.asset.src,
        sha256ContentHash: finalSha256,
      };

      // Attach selection explainability & editorial judgment (Requirement 16 & 59)
      if (selected.editorialJudgment) {
        selected.asset.editorialJudgment = selected.editorialJudgment;
        selected.asset.selectionReason = selected.editorialJudgment.selectionReason;
        selected.asset.visibleMeaning = selected.editorialJudgment.visibleMeaning;
        selected.asset.whyItMatchesNarration = selected.editorialJudgment.whyItMatchesNarration;
        selected.asset.finalEditorialScore = selected.editorialJudgment.finalEditorialScore;
      }
      selected.asset.visualInspection = selected.visualInspection || null;
      selected.asset.contrastiveRelevance = selected.contrastive || null;
      if (request.visibleNeed) {
        selected.asset.visibleNeed = request.visibleNeed;
      }

      // Video window trim selection
      if (selected.candidate.type === 'video') {
        const windowResult = selected.videoWindowSelection || await selectVideoWindow({
          videoPath: selected.file,
          requiredDurationSec: request.constraints?.durationHint || 3.5,
          visibleNeed: request.visibleNeed,
          videoMetadata: selected.asset,
        });
        videoWindowSelections[request.storyboardShotId] = windowResult;
        selected.asset.videoTrim = {
          startTime: windowResult.selectedStartTime,
          endTime: windowResult.selectedEndTime,
          score: windowResult.windowScore,
          reason: windowResult.selectionReason,
        };
      }

      const identity = selected.candidate.sourceUrl || selected.candidate.localPath || selected.candidate.id;
      usedIdentities.add(identity);
      if (selected.hash) usedHashes.push(selected.hash);
      memory.remember(selected.candidate, request, context, request.storyboardShotId, request.sceneId, selected.hash);
      const sceneAssets = assets[request.sceneId];
      sceneAssets.byShot[request.storyboardShotId] = selected.asset;
      if (!sceneAssets.primary) sceneAssets.primary = selected.asset;
      else sceneAssets.alternates.push(selected.asset);
      if (selected.asset.type === 'image') {
        await recordImageInBank({
          filePath: path.join(publicDir, selected.asset.src),
          description: selected.visualInspection?.sceneSummary || '',
          query: selected.candidate.query || request.concept,
          source: selected.asset.source,
          label: selected.asset.label || '',
          license: selected.asset.license,
          width: selected.asset.width || 1920,
          height: selected.asset.height || 1080,
          inspection: selected.visualInspection,
          category: request.category || context?.niche,
          candidate: { ...selected.candidate, durationSeconds: selected.asset.durationSeconds || selected.candidate?.duration || null },
        });
      } else {
        await recordMediaInBank({
          filePath: path.join(publicDir, selected.asset.src),
          type: selected.asset.type,
          description: selected.visualInspection?.sceneSummary || '',
          query: selected.candidate.query || request.concept,
          source: selected.asset.source,
          label: selected.asset.label || '',
          license: selected.asset.license,
          width: selected.asset.width || 1920,
          height: selected.asset.height || 1080,
          inspection: selected.visualInspection,
          category: request.category || context?.niche,
          candidate: { ...selected.candidate, durationSeconds: selected.asset.durationSeconds || selected.candidate?.duration || null },
        });
      }
      console.log(`   ✓ [Shot ${request.storyboardShotId}] selected ${selected.asset.type}: ${selected.asset.label || selected.asset.src}`);
    } else if (publishMode !== 'PRODUCTION_RENDER' && unresolvedMediaMode === 'ALLOW_DEV_PLACEHOLDER') {
      consecutiveImageSelections += 1;
      // Step 8: Unresolved media placeholder & audit tracking
      // Let publishability quality gates (timelineQc.js / mediaVisualQualityGate.js) enforce production policy
      const unresolvedFile = path.join(dir, `${request.storyboardShotId}_unresolved.jpg`);
      try {
        await ffmpeg(['-y', '-f', 'lavfi', '-i', `color=c=0x111827:s=${request.constraints?.minWidth || 1920}x${request.constraints?.minHeight || 1080}`, '-frames:v', '1', unresolvedFile]);
      } catch {
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
        await fs.writeFile(unresolvedFile, png1x1).catch(() => {});
      }
      const unresolvedSha256 = await computeFileSha256(unresolvedFile);
      const unresolvedAsset = {
        type: 'image',
        src: path.relative(publicDir, unresolvedFile).split(path.sep).join('/'),
        width: request.constraints?.minWidth || 1920,
        height: request.constraints?.minHeight || 1080,
        source: 'unresolved',
        tier: 'unresolved',
        unresolved: true,
        generic: false,
        label: `[UNRESOLVED_MEDIA] ${request.concept || request.storyboardShotId}`,
        license: { name: 'Unresolved Media Placeholder', nonFree: false },
        selectionReason: 'Unresolved media placeholder created under development mode',
        visibleMeaning: 'Unresolved placeholder',
        whyItMatchesNarration: 'Placeholder awaiting asset resolution',
        sha256ContentHash: unresolvedSha256,
        assetIdentityChain: {
          candidateId: 'UNRESOLVED_MEDIA',
          materializedAssetId: path.basename(unresolvedFile),
          solvedSceneAssetId: `${request.sceneId}:${request.storyboardShotId}`,
          timelineAssetId: request.storyboardShotId,
          rendererAssetId: path.relative(publicDir, unresolvedFile).split(path.sep).join('/'),
          sha256ContentHash: unresolvedSha256,
        },
      };
      const sceneAssets = assets[request.sceneId];
      sceneAssets.byShot[request.storyboardShotId] = unresolvedAsset;
      if (!sceneAssets.primary) sceneAssets.primary = unresolvedAsset;
    } else {
      // An unresolved request does not break the preceding photo run.
      consecutiveImageSelections += 1;
      console.log(`   ✗ [Shot ${request.storyboardShotId}] unresolved (0 approved candidates)`);
    }

    const top = ranked[0];
    const resolutionStatus = selected?.score.resolutionStatus
      || (top?.score.qualityRank === 1 ? 'weak' : 'unresolved');

    // Query Quality Feedback & Yield Tracking (Sections 32, 33)
    const poolJudgments = pool.candidates.map((c) => editorialAssetJudgments[`${request.storyboardShotId}:${c.id}`]).filter(Boolean);
    const candidateCount = pool.candidates.length;
    const semanticValidCount = poolJudgments.filter((j) => j.accepted && j.classification !== 'ACCIDENTAL' && j.classification !== 'WRONG').length;
    const editoriallyUsefulCount = poolJudgments.filter((j) => j.editorialUsefulness && j.editorialUsefulness.verdict !== 'WEAK' && j.editorialUsefulness.verdict !== 'DISTRACTING').length;
    const queryEditorialYield = Number((editoriallyUsefulCount / Math.max(1, candidateCount)).toFixed(2));

    let editorialRetryReason = null;
    if (ranked[0] && (ranked[0].editorialJudgment?.rejected || !ranked[0].editorialJudgment?.accepted)) {
      const rej = ranked[0].editorialJudgment?.rejectReasons || [];
      if (rej.some((r) => r.includes('specificity'))) editorialRetryReason = 'low_specificity';
      else if (rej.some((r) => r.includes('distraction'))) editorialRetryReason = 'high_distraction';
      else if (rej.some((r) => r.includes('generic'))) editorialRetryReason = 'generic_stock';
      else if (rej.some((r) => r.includes('foreign_entity') || r.includes('brand'))) editorialRetryReason = 'unrelated_brand';
      else if (rej.some((r) => r.includes('unrelated_visible_text'))) editorialRetryReason = 'unrelated_visible_text';
      else if (rej.some((r) => r.includes('metaphor'))) editorialRetryReason = 'metaphor_for_direct_role';
      else if (rej.some((r) => r.includes('weak_search_hit') || r.includes('viewerGain'))) editorialRetryReason = 'weak_viewer_gain';
      else editorialRetryReason = 'low_communication_value';
    }

    const queryFeedbackItem = {
      shotId: request.storyboardShotId,
      query: request.concept,
      candidateCount,
      semanticValidCount,
      editoriallyUsefulCount,
      selectedCount: selected ? 1 : 0,
      queryEditorialYield,
      editorialRetryReason,
    };
    queryQualityFeedback.push(queryFeedbackItem);

    requestReports.push({
      requestId: request.id,
      storyboardShotId: request.storyboardShotId,
      sceneId: request.sceneId,
      concept: request.concept,
      requestClass: context.requestClass,
      specificity: context.specificity,
      searchContext: {
        primaryEntity: context.primaryEntity,
        targetSubject: context.targetSubject,
        modifiers: context.modifiers,
        aliases: context.aliases,
        excludedSubjects: context.excludedSubjects,
      },
      queryLadder: context.queryLadder,
      requestQualityWarnings: context.requestQualityWarnings,
      status: selected ? 'resolved' : 'unresolved',
      resolutionStatus,
      queryEditorialYield,
      editorialRetryReason,
      providerCalls: pool.providerCalls,
      selectedCandidate: selected ? {
        provider: selected.candidate.providerId,
        sourceId: selected.candidate.providerAssetId || selected.candidate.id,
        candidateId: selected.candidate.id,
        query: selected.candidate.query,
        queryStage: selected.candidate.queryStage,
        label: selected.candidate.label,
        mediaType: selected.candidate.type,
        scores: selected.score,
        clipSimilarity: selected.clipSimilarity,
        selectionReasons: selected.score.selectionReasons,
      } : null,
      rejectedTopCandidates: ranked.filter((item) => !selected || item.candidate.id !== selected.candidate.id).slice(0, 5).map((item) => ({
        candidateId: item.candidate.id,
        provider: item.candidate.providerId,
        label: item.candidate.label,
        query: item.candidate.query,
        queryStage: item.candidate.queryStage,
        resolutionStatus: item.score.resolutionStatus,
        semantic: item.score.semantic,
        gates: item.score.gates,
        penalties: item.score.penalties,
      })),
      materializationRejects,
      fallbackAuditTraces,
    });
  }

  const mediaReuseFallbacks = publishMode === 'PRODUCTION_RENDER'
    ? applyMediaOnlyReuseFallbacks({
      assets,
      requestReports,
      assetRequests,
      sceneIds: plan.scenes.map((scene) => scene.id),
      format,
    })
    : {};

  const diagnostics = buildAssetQualityDiagnostics({ assetRequests, requestReports, pools, memory });

  const report = plan.scenes.map((scene, index) => {
    const sceneAssets = assets[scene.id] || { byShot: {}, alternates: [] };
    const p = sceneAssets.primary || Object.values(sceneAssets.byShot || {})[0];
    const requests = requestReports.filter((item) => item.sceneId === scene.id);
    const rawLicense = p?.license;
    const licenseName = rawLicense
      ? (typeof rawLicense === 'string'
        ? rawLicense
        : rawLicense.name || rawLicense.license_name || rawLicense.type || rawLicense.source || (rawLicense.commercial_use ? `Commercial (${rawLicense.commercial_use})` : 'Curated / Owned'))
      : null;
    return {
      sceneId: scene.id,
      role: specs[index].need.role,
      tier: p?.tier || (Object.keys(sceneAssets.byShot || {}).length ? 'approved' : 'none'),
      type: p?.type || null,
      source: p?.source || null,
      label: p?.label || null,
      license: licenseName,
      relevance: p?.relevance ?? null,
      count: Object.keys(sceneAssets.byShot || {}).length,
      requests,
      rejected: requests.flatMap((item) => item.materializationRejects || []).slice(0, 10),
    };
  });
  report.search = { ...searchStats, failures: [...new Set(searchStats.failures)] };
  report.requests = requestReports;
  report.memory = memory.selections;
  report.diagnostics = diagnostics;
  report.queryQualityFeedback = queryQualityFeedback;

  const unresolvedRequests = requestReports.filter((item) => item.resolutionStatus === 'unresolved' || item.resolutionStatus === 'weak');
  if (publishMode === 'PRODUCTION_RENDER' && unresolvedRequests.length) {
    const failure = {
      code: 'UNRESOLVED_PRODUCTION_MEDIA',
      message: 'Production rendering requires every media-routed shot to have an approved pixel-inspected asset.',
      runDir: path.dirname(publicDir),
      unresolvedRequests,
      generatedAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(path.dirname(publicDir), 'asset-resolution-failure.json'), JSON.stringify(failure, null, 2)).catch(() => {});
    const error = new Error(`${failure.message} Unresolved shots: ${unresolvedRequests.map((item) => item.storyboardShotId).join(', ')}`);
    error.code = failure.code;
    error.details = failure;
    throw error;
  }

  return {
    assets,
    report,
    diagnostics,
    requestReports,
    memory: memory.selections,
    editorialAssetJudgments,
    editorialUsefulnessRecords,
    queryQualityFeedback,
    visualInspections,
    videoWindowSelections,
    formatFitnessEvaluations,
    mediaReuseFallbacks,
  };
}
