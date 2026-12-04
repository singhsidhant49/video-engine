/**
 * Plans seamless overlapping cross-dissolve loop segments and slow-motion
 * playback stretching so short source clips never snap back to frame 0 cleanly.
 */
export function planCrossfadeVideoLoop({
  startSec = 0,
  fps = 30,
  sourceDurationFrames = 1,
  totalFrames = 1,
  playbackRate = 1,
  seamFrames = 24,
} = {}) {
  const rate = Math.max(0.5, Math.min(2, Number(playbackRate) || 1));
  const trimBefore = Math.max(0, Math.round(Number(startSec || 0) * fps));
  const rawFrames = Math.max(1, Math.round(Number(sourceDurationFrames) || 1));
  const renderedSourceFrames = Math.max(1, Math.round(rawFrames / rate));
  const targetFrames = Math.max(1, Math.round(Number(totalFrames) || 1));

  if (renderedSourceFrames >= targetFrames) {
    return {
      needsLoop: false,
      playbackRate: rate,
      trimBefore,
      renderedSourceFrames,
      targetFrames,
      fadeFrames: 0,
      iterations: [{ index: 0, from: 0, durationInFrames: targetFrames, fadeInFrames: 0 }],
    };
  }

  const fadeFrames = Math.min(
    Math.max(8, Math.round(Number(seamFrames) || 24)),
    Math.max(1, Math.floor(renderedSourceFrames * 0.25)),
  );
  const stride = Math.max(1, renderedSourceFrames - fadeFrames);
  const iterationCount = Math.max(1, Math.ceil((targetFrames - fadeFrames) / stride));
  const iterations = [];
  for (let index = 0; index < iterationCount; index += 1) {
    const from = index * stride;
    const remaining = targetFrames - from;
    if (remaining <= 0) break;
    const durationInFrames = Math.min(renderedSourceFrames, remaining);
    iterations.push({
      index,
      from,
      durationInFrames,
      fadeInFrames: index > 0 ? Math.min(fadeFrames, durationInFrames) : 0,
    });
  }

  return {
    needsLoop: true,
    playbackRate: rate,
    trimBefore,
    renderedSourceFrames,
    targetFrames,
    fadeFrames,
    iterations,
  };
}
