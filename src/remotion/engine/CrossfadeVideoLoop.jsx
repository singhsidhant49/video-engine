import React from 'react';
import { OffthreadVideo, Sequence, interpolate, useCurrentFrame } from 'remotion';
import { planCrossfadeVideoLoop } from './crossfadeLoopPlan.js';

function CrossfadeIteration({ src, trimBefore, playbackRate, fadeInFrames, style }) {
  const frame = useCurrentFrame();
  const opacity = fadeInFrames > 0
    ? interpolate(frame, [0, fadeInFrames], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
    : 1;
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', opacity }}>
      <OffthreadVideo
        src={src}
        muted
        trimBefore={trimBefore}
        playbackRate={playbackRate}
        style={style}
      />
    </div>
  );
}

/**
 * Plays a video clip smoothly across `totalFrames`, applying gentle slow-motion
 * when provided and cross-dissolving seamlessly across loop seams instead of
 * snapping back to frame 0 with a hard cut.
 */
export function CrossfadeVideoLoop({
  src,
  startSec = 0,
  fps = 30,
  sourceDurationFrames = 1,
  totalFrames = 1,
  playbackRate = 1,
  seamFrames = 24,
  style,
}) {
  const plan = planCrossfadeVideoLoop({
    startSec,
    fps,
    sourceDurationFrames,
    totalFrames,
    playbackRate,
    seamFrames,
  });

  if (!plan.needsLoop) {
    return (
      <OffthreadVideo
        src={src}
        muted
        trimBefore={plan.trimBefore}
        playbackRate={plan.playbackRate}
        style={style}
      />
    );
  }

  return (
    <>
      {plan.iterations.map((iter) => (
        <Sequence key={iter.index} from={iter.from} durationInFrames={iter.durationInFrames} layout="none">
          <CrossfadeIteration
            src={src}
            trimBefore={plan.trimBefore}
            playbackRate={plan.playbackRate}
            fadeInFrames={iter.fadeInFrames}
            style={style}
          />
        </Sequence>
      ))}
    </>
  );
}
