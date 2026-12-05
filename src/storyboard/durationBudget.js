/**
 * Video Duration & Editorial Narration Budgeting.
 *
 * Defines and computes creative time and word budgets for videos,
 * translating --duration into actionable constraints for script generation,
 * section planning, shot holds, and pause budgets.
 */

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

export const DEFAULT_SPEECH_RATE_WPS = 2.60; // ~156 WPM (Kokoro default speed 1.0)

/**
 * Calculates complete duration and word budgets for a requested target duration.
 *
 * @param {object} options
 * @param {number} [options.targetDurationSec=75]
 * @param {'shorts'|'landscape'} [options.format='landscape']
 * @param {string} [options.style]
 * @param {number} [options.speechRateWps]
 * @returns {object} Full duration budget contract
 */
export function calculateDurationBudget({
  targetDurationSec = 75,
  format = 'landscape',
  style,
  speechRateWps = DEFAULT_SPEECH_RATE_WPS,
  durationRange = null,
} = {}) {
  const target = Math.max(15, Number(targetDurationSec) || 75);
  const toleranceRatio = 0.05; // ±5% target tolerance
  const hardToleranceRatio = 0.10; // ±10% hard QC boundary

  const hasRange = durationRange && Number.isFinite(Number(durationRange.min)) && Number.isFinite(Number(durationRange.max)) && Number(durationRange.min) <= Number(durationRange.max);
  const rangeMin = hasRange ? Math.max(15, Number(durationRange.min)) : null;
  const rangeMax = hasRange ? Math.max(rangeMin, Number(durationRange.max)) : null;

  const allowedMinDuration = hasRange
    ? Number(rangeMin.toFixed(2))
    : Number((target * (1 - toleranceRatio)).toFixed(2));
  const allowedMaxDuration = hasRange
    ? Number(rangeMax.toFixed(2))
    : Number((target * (1 + toleranceRatio)).toFixed(2));
  const hardMinDuration = hasRange
    ? Number((rangeMin * (1 - hardToleranceRatio)).toFixed(2))
    : Number((target * (1 - hardToleranceRatio)).toFixed(2));
  const hardMaxDuration = hasRange
    ? Number((rangeMax * (1 + hardToleranceRatio)).toFixed(2))
    : Number((target * (1 + hardToleranceRatio)).toFixed(2));

  // Breathing room reserve: opening pause, closing tail hold, and inter-beat pauses
  // YouTube Shorts uses tighter holds to immediately capture attention and loop seamlessly
  const isShorts = format === 'shorts';
  const openingHoldSec = isShorts ? 0.2 : 0.8;
  const closingHoldSec = isShorts ? 0.6 : 2.2;
  const pauseBudgetSec = Number(clamp(target * (isShorts ? 0.02 : 0.03), isShorts ? 0.5 : 1.0, isShorts ? 2.0 : 3.5).toFixed(2));
  const totalReserveSec = Number((openingHoldSec + closingHoldSec + pauseBudgetSec).toFixed(2));

  const targetNarrationSec = Number(Math.max(10, target - totalReserveSec).toFixed(2));
  const targetWords = Math.round(targetNarrationSec * speechRateWps);
  const minWords = hasRange
    ? Math.max(10, Math.round(Math.max(10, rangeMin - totalReserveSec) * speechRateWps))
    : (isShorts ? Math.max(10, Math.round(targetWords * 0.88)) : Math.round(targetWords * 0.93));
  const maxWords = hasRange
    ? Math.max(targetWords + 10, Math.round(Math.max(10, rangeMax - totalReserveSec) * speechRateWps))
    : (isShorts ? Math.max(Math.round(targetWords * 1.15), targetWords + 10) : Math.max(Math.round(targetWords * 1.05), targetWords + 8));

  // Target scene count: each scene is an authored Content Beat
  // Shorts: faster visual changes every 3.5-5.5s (higher beat density)
  // Landscape: 6–8s average hold for deep context and room to breathe
  const targetSceneCount = isShorts
    ? clamp(Math.round(target / 4.8), 5, 14)
    : clamp(Math.round(target / 7.5), 7, 13);

  // Section time allocations (proportional to narrative arc)
  const sectionBudgets = isShorts ? {
    hook: {
      name: 'Immediate Hook (0-2s)',
      targetSec: Number(clamp(target * 0.08, 1.5, 3.5).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.08, 1.5, 3.5) * speechRateWps),
    },
    why_it_matters: {
      name: 'Stakes / Curiosity Gap',
      targetSec: Number(clamp(target * 0.16, 3.5, 8.0).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.16, 3.5, 8.0) * speechRateWps),
    },
    core_explanation: {
      name: 'Fast Escalation / Core Truth',
      targetSec: Number(clamp(target * 0.42, 10.0, 25.0).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.42, 10.0, 25.0) * speechRateWps),
    },
    example_evidence: {
      name: 'Proof / Contrast / Reversal',
      targetSec: Number(clamp(target * 0.20, 5.0, 12.0).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.20, 5.0, 12.0) * speechRateWps),
    },
    payoff_conclusion: {
      name: 'Loopable Payoff & Punchline',
      targetSec: Number(clamp(target * 0.14, 3.0, 8.0).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.14, 3.0, 8.0) * speechRateWps),
    },
  } : {
    hook: {
      name: 'Hook',
      targetSec: Number(clamp(target * 0.10, 5, 9).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.10, 5, 9) * speechRateWps),
    },
    why_it_matters: {
      name: 'Why It Matters / Open Question',
      targetSec: Number(clamp(target * 0.14, 8, 13).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.14, 8, 13) * speechRateWps),
    },
    core_explanation: {
      name: 'Core Mechanism / Explanation',
      targetSec: Number(clamp(target * 0.38, 20, 35).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.38, 20, 35) * speechRateWps),
    },
    example_evidence: {
      name: 'Example / Contrast / Evidence',
      targetSec: Number(clamp(target * 0.20, 10, 18).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.20, 10, 18) * speechRateWps),
    },
    payoff_conclusion: {
      name: 'Payoff & Memorable Conclusion',
      targetSec: Number(clamp(target * 0.18, 9, 15).toFixed(1)),
      targetWords: Math.round(clamp(target * 0.18, 9, 15) * speechRateWps),
    },
  };

  return {
    targetDurationSec: target,
    durationRange: hasRange ? { min: rangeMin, max: rangeMax } : null,
    format,
    style,
    toleranceRatio,
    hardToleranceRatio,
    allowedMinDuration,
    allowedMaxDuration,
    hardMinDuration,
    hardMaxDuration,
    openingHoldSec,
    closingHoldSec,
    pauseBudgetSec,
    totalReserveSec,
    targetNarrationSec,
    speechRateWps,
    targetWords,
    minWords,
    maxWords,
    targetSceneCount,
    sectionBudgets,
  };
}

/**
 * Estimates narration duration from word count and pause metadata.
 */
export function estimateScriptDuration(text = '', pauseAfterTotalSec = 0, speechRateWps = DEFAULT_SPEECH_RATE_WPS) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const estimatedSpeechSec = Number((wordCount / speechRateWps).toFixed(2));
  const estimatedTotalSec = Number((estimatedSpeechSec + Number(pauseAfterTotalSec || 0)).toFixed(2));

  return {
    wordCount,
    speechRateWps,
    estimatedSpeechSec,
    pauseAfterTotalSec: Number(pauseAfterTotalSec || 0),
    estimatedTotalSec,
  };
}

/**
 * Select a TTS speed for narration that landed below the publishable duration
 * range. Aim slightly inside the accepted range instead of exactly at its
 * lower boundary, since synthesis duration varies by a few tenths of a second.
 */
export function calculateNarrationRepairSpeed({
  currentSpeed,
  actualDurationSec,
  budget,
  minimumSpeed = 0.7,
  maximumSpeed = 1.15,
} = {}) {
  const speed = Number(currentSpeed);
  const actual = Number(actualDurationSec);
  if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(actual) || actual <= 0) return speed;

  const safetyMarginSec = Math.max(0.75, Number(budget?.targetDurationSec || 0) * 0.005);
  const repairTargetSec = Math.max(
    Number(budget?.targetNarrationSec || 0),
    Number(budget?.allowedMinDuration || 0) + safetyMarginSec,
  );
  if (!(repairTargetSec > 0)) return speed;

  return Number(clamp(speed * actual / repairTargetSec, minimumSpeed, maximumSpeed).toFixed(3));
}

/**
 * Plan a transparent final tempo correction for a narration that narrowly
 * missed its accepted duration band after bounded script/TTS repair. This is
 * intentionally limited to 3% so it cannot hide a materially wrong script.
 */
export function calculateNarrationTempoRepair({ actualDurationSec, budget, maxCorrectionRatio = 0.06 } = {}) {
  const actual = Number(actualDurationSec);
  const minimum = Number(budget?.allowedMinDuration);
  const maximum = Number(budget?.allowedMaxDuration);
  const targetDuration = Number(budget?.targetDurationSec || budget?.targetNarrationSec || 0);
  if (![actual, minimum, maximum].every(Number.isFinite) || actual <= 0 || minimum <= 0 || maximum < minimum) return null;
  if (actual >= minimum && actual <= maximum) return null;

  const margin = Math.max(0.25, Math.min(0.6, targetDuration * 0.005));
  const desired = actual < minimum
    ? Math.min(maximum, minimum + margin)
    : Math.max(minimum, maximum - margin);
  const tempo = actual / desired;
  const correctionRatio = Math.abs(1 - tempo);
  if (!Number.isFinite(tempo) || tempo < 0.5 || tempo > 2 || correctionRatio > Math.max(0, Number(maxCorrectionRatio) || 0)) return null;
  return {
    tempo: Number(tempo.toFixed(6)),
    expectedDurationSec: Number(desired.toFixed(3)),
    correctionRatio: Number(correctionRatio.toFixed(6)),
    reason: actual < minimum ? 'narrow_shortfall' : 'narrow_overrun',
  };
}

/**
 * Scale an overlong measured narration toward the requested final duration.
 * The final timeline follows measured narration length, so using the smaller
 * speech-only budget here can over-compress and make the next pass too short.
 */
export function calculateNarrationCompressionTargetWords({
  currentWords,
  actualDurationSec,
  budget,
} = {}) {
  const words = Math.max(1, Number(currentWords) || 1);
  const actual = Number(actualDurationSec);
  const target = Number(budget?.targetDurationSec);
  if (!Number.isFinite(actual) || actual <= 0 || !Number.isFinite(target) || target <= 0) {
    return Math.max(10, Math.round(words));
  }
  return Math.max(10, Math.round(words * target / actual));
}

/**
 * Build a strict word range for a measured-duration repair pass. The normal
 * editor tolerance must never include the current word count or a retry can
 * return the identical script and reuse the identical cached audio forever.
 */
export function calculateNarrationCompressionLimits({
  currentWords,
  actualDurationSec,
  budget,
} = {}) {
  const words = Math.max(1, Math.round(Number(currentWords) || 1));
  const targetWords = Math.min(
    Math.max(10, words - 1),
    calculateNarrationCompressionTargetWords({ currentWords: words, actualDurationSec, budget }),
  );
  const maxWords = Math.max(10, Math.min(words - 1, Math.ceil(targetWords * 1.02)));
  return { targetWords, maxWords };
}

/** Increase cadence only when safe text compression cannot make progress. */
export function calculateOverlongNarrationRepairSpeed({
  currentSpeed,
  actualDurationSec,
  budget,
  maximumSpeed = 1.08,
} = {}) {
  const speed = Number(currentSpeed);
  const actual = Number(actualDurationSec);
  if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(actual) || actual <= 0) return speed;

  const allowedMax = Number(budget?.allowedMaxDuration);
  const requested = Number(budget?.targetDurationSec);
  const safetyMarginSec = Math.max(0.25, requested * 0.005);
  const repairTargetSec = Math.min(requested, allowedMax - safetyMarginSec);
  if (!(repairTargetSec > 0) || actual <= allowedMax) return speed;

  return Number(clamp(speed * actual / repairTargetSec, speed, maximumSpeed).toFixed(3));
}

/**
 * Formats a duration diagnostic summary payload for persistence.
 */
export function buildDurationDiagnostics({
  budget,
  plan,
  narration,
  timeline,
  compressionPasses = 0,
  expansionPasses = 0,
}) {
  const words = (plan?.script || '').trim().split(/\s+/).filter(Boolean);
  const actualWordCount = words.length;
  const estimatedNarrationDuration = Number((actualWordCount / (budget?.speechRateWps || DEFAULT_SPEECH_RATE_WPS)).toFixed(2));
  const rawDuration = narration?.durationInSeconds ?? narration?.duration ?? narration?.durationSec;
  const actualNarrationDuration = rawDuration != null ? Number(Number(rawDuration).toFixed(2)) : estimatedNarrationDuration;
  const fps = timeline?.fps || 30;
  const finalVideoDuration = timeline ? Number((timeline.durationInFrames / fps).toFixed(2)) : actualNarrationDuration;

  let totalPauses = 0;
  for (const s of (plan?.scenes || [])) {
    if (s.pauseAfterSec) totalPauses += Number(s.pauseAfterSec);
  }

  const durationVarianceSec = Number((finalVideoDuration - (budget?.targetDurationSec || 75)).toFixed(2));
  const durationVariancePercent = Number(((durationVarianceSec / (budget?.targetDurationSec || 75)) * 100).toFixed(2));

  const frameTolerance = 1 / fps + 0.01;
  const isWithinTolerance = finalVideoDuration >= ((budget?.allowedMinDuration || 0) - frameTolerance)
    && finalVideoDuration <= ((budget?.allowedMaxDuration || 9999) + frameTolerance);
  const isWithinHardBounds = finalVideoDuration >= ((budget?.hardMinDuration || 0) - frameTolerance)
    && finalVideoDuration <= ((budget?.hardMaxDuration || 9999) + frameTolerance);

  return {
    requestedDuration: budget?.targetDurationSec || 75,
    allowedRange: {
      min: budget?.allowedMinDuration || 71.25,
      max: budget?.allowedMaxDuration || 78.75,
    },
    hardLimits: {
      min: budget?.hardMinDuration || 67.5,
      max: budget?.hardMaxDuration || 82.5,
    },
    finalVideoDuration,
    actualNarrationDuration,
    estimatedNarrationDuration,
    durationVarianceSec,
    durationVariancePercent,
    isWithinTolerance,
    isWithinHardBounds,
    scriptWordBudget: {
      target: budget?.targetWords || 180,
      min: budget?.minWords || 165,
      max: budget?.maxWords || 195,
      actual: actualWordCount,
    },
    pauseBudget: {
      budgetedSec: budget?.pauseBudgetSec || 2.0,
      actualSec: Number(totalPauses.toFixed(2)),
    },
    sectionBudgets: budget?.sectionBudgets || {},
    compressionPasses,
    expansionPasses,
  };
}
