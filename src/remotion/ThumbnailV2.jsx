import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, staticFile } from 'remotion';
import { splitThumbnailTextLines } from '../services/creativeQuality.js';

const sourceFor = (value) => /^(?:data:|https?:|blob:)/.test(String(value || ''))
  ? value
  : staticFile(String(value || '').replace(/^[/\\]+/, ''));

export const ThumbnailComposition = ({ packageData, conceptIndex = 0 }) => {
  const concept = packageData?.thumbnails?.[conceptIndex] || {};
  const palette = concept.palette || {};
  const accent = palette.accent || '#FFD43B';
  const highlight = palette.highlight || accent;
  const textColor = palette.text || '#FFFFFF';
  const background = palette.background || '#080C16';
  const textRight = concept.layout === 'text_right_subject_left';
  const noText = concept.textMode === 'none';
  const overlayText = String(concept.thumbnailText || concept.overlayText || '').trim().split(/\s+/).slice(0, 5).join(' ');
  const fallbackText = String(concept.primarySubject || concept.mainSubject || packageData?.title || 'STOP MISSING THIS').split(/\s+/).slice(0, 4).join(' ');
  const copy = overlayText || fallbackText;
  const hasIndic = /[\u0900-\u0D7F]/.test(copy);
  const textLines = noText ? [] : splitThumbnailTextLines(copy, { maxLines: 3, maxWords: 5 });
  const longestLine = Math.max(...textLines.map((line) => line.length), 1);
  const lineCount = textLines.length || 1;
  const fontSize = hasIndic
    ? (longestLine > 20 ? 70 : longestLine > 14 ? 86 : lineCount <= 2 ? 104 : 92)
    : (longestLine > 18 ? 72 : longestLine > 13 ? 88 : longestLine > 9 ? 104 : 118);
  const heroImage = concept.heroImage;
  const heroSrc = heroImage ? sourceFor(heroImage) : null;
  const isVideo = typeof heroImage === 'string' && /\.mp4(?:$|\?)/i.test(heroImage);

  return (
    <AbsoluteFill
      style={{
        background,
        fontFamily: hasIndic
          ? "'Noto Sans Devanagari', 'Kohinoor Devanagari', 'Outfit', sans-serif"
          : "'Outfit', 'Inter', 'Arial Black', 'Noto Sans Devanagari', sans-serif",
        overflow: 'hidden',
      }}
    >
      {heroSrc ? (
        isVideo ? (
          <OffthreadVideo
            src={heroSrc}
            muted
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: concept.focalPosition || 'center',
              filter: noText ? 'contrast(1.04) saturate(1.06)' : 'contrast(1.08) saturate(1.14) brightness(1.04)',
            }}
          />
        ) : (
          <Img
            src={heroSrc}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: concept.focalPosition || 'center',
              filter: noText ? 'contrast(1.04) saturate(1.06)' : 'contrast(1.08) saturate(1.14) brightness(1.04)',
            }}
          />
        )
      ) : (
        <AbsoluteFill style={{ background: `radial-gradient(circle at ${textRight ? '28%' : '72%'} 45%, ${accent}55 0%, ${background} 58%, #03050A 100%)` }} />
      )}

      {/* Targeted text-side readability scrim that keeps the focal subject bright and separated */}
      {!noText && (
        <AbsoluteFill
          style={{
            background: textRight
              ? 'linear-gradient(90deg, rgba(4,7,14,0) 0%, rgba(4,7,14,0.08) 40%, rgba(4,7,14,0.72) 66%, rgba(4,7,14,0.94) 100%)'
              : 'linear-gradient(90deg, rgba(4,7,14,0.94) 0%, rgba(4,7,14,0.72) 34%, rgba(4,7,14,0.08) 60%, rgba(4,7,14,0) 100%)',
          }}
        />
      )}

      {/* Subtle accent spotlight behind text zone for visual pop without clutter */}
      {!noText && (
        <AbsoluteFill
          style={{
            background: `radial-gradient(circle at ${textRight ? '78%' : '22%'} 52%, ${accent}1F 0%, transparent 48%)`,
          }}
        />
      )}

      <div
        style={{
          position: 'absolute',
          top: 56,
          bottom: 56,
          left: textRight ? '42%' : 62,
          right: textRight ? 62 : '42%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: textRight ? 'flex-end' : 'flex-start',
          justifyContent: 'center',
          textAlign: textRight ? 'right' : 'left',
        }}
      >
        {!noText && (
          <div
            style={{
              fontSize,
              lineHeight: hasIndic ? 1.15 : 0.96,
              fontWeight: hasIndic ? 800 : 950,
              letterSpacing: hasIndic ? 'normal' : '-0.03em',
              textTransform: hasIndic ? 'none' : 'uppercase',
              textShadow: '0 8px 28px rgba(0,0,0,0.96), 0 3px 10px rgba(0,0,0,1)',
              WebkitTextStroke: hasIndic ? '0px' : '2px rgba(0,0,0,0.42)',
            }}
          >
            {textLines.map((line, index) => {
              const isPowerLine = textLines.length > 1 && index === textLines.length - 1;
              if (textLines.length === 1) {
                const lineWords = line.split(/\s+/).filter(Boolean);
                if (lineWords.length >= 2) {
                  const head = lineWords.slice(0, -1).join(' ');
                  const tail = lineWords.at(-1);
                  return (
                    <div key={`${index}-${line}`} style={{ whiteSpace: 'nowrap' }}>
                      <span style={{ color: textColor }}>{head} </span>
                      <span style={{ color: highlight }}>{tail}</span>
                    </div>
                  );
                }
              }
              return (
                <div
                  key={`${index}-${line}`}
                  style={{
                    whiteSpace: 'nowrap',
                    color: isPowerLine ? highlight : textColor,
                    marginTop: index > 0 ? (hasIndic ? 8 : 4) : 0,
                  }}
                >
                  {line}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};
