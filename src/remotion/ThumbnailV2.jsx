import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, staticFile, useVideoConfig } from 'remotion';
import { splitThumbnailTextLines } from '../services/creativeQuality.js';

const sourceFor = (value) => /^(?:data:|https?:|blob:)/.test(String(value || ''))
  ? value
  : staticFile(String(value || '').replace(/^[/\\]+/, ''));

export const ThumbnailComposition = ({ packageData, conceptIndex = 0 }) => {
  const { width, height } = useVideoConfig();
  const isVertical = height > width || packageData?.format === 'shorts';
  const concept = packageData?.thumbnails?.[conceptIndex] || {};
  const palette = concept.palette || {};
  const thumbnailStyle = String(concept.thumbnailStyle || concept.style || 'emotional').toLowerCase();
  const isCalmMeditation = thumbnailStyle === 'calm_meditation';
  const isComparison = thumbnailStyle === 'comparison';
  const isIllustrated = thumbnailStyle === 'illustrated';
  const isConceptual = thumbnailStyle === 'conceptual';
  const isDocumentary = thumbnailStyle === 'cinematic_documentary';
  const isMinimalist = thumbnailStyle === 'minimalist_bold';
  const accent = isCalmMeditation ? (palette.accent || '#7DD3FC') : (palette.accent || '#FFD43B');
  const highlight = isCalmMeditation ? (palette.highlight || '#FDE68A') : (palette.highlight || accent);
  const textColor = palette.text || '#FFFFFF';
  const background = palette.background || '#080C16';
  const textRight = !isVertical && concept.layout === 'text_right_subject_left';
  const noText = concept.textMode === 'none';
  const overlayText = String(concept.thumbnailText || concept.overlayText || '').trim();
  const titleHead = String(packageData?.title || '').split('|')[0]?.trim() || '';
  const fallbackText = titleHead || String(concept.primarySubject || concept.mainSubject || '').trim();
  const copy = overlayText || fallbackText;
  const hasIndic = /[\u0900-\u0D7F]/.test(copy);
  const textLines = noText ? [] : splitThumbnailTextLines(copy, { maxLines: 3, maxWords: 8 });
  const longestLine = Math.max(...textLines.map((line) => line.length), 1);
  const lineCount = textLines.length || 1;
  // Boost 9:16 text size significantly so vertical Shorts thumbs stay legible on mobile feeds
  const maxTextWidth = isVertical ? Math.round(width * 0.88) : Math.round((width * 0.56) - 64);
  const styleScaleMultiplier = isMinimalist ? 1.1 : isCalmMeditation ? 0.94 : 1.0;
  const rawBaseFontSize = isVertical
    ? (hasIndic
      ? (longestLine > 15 ? 102 : longestLine > 11 ? 124 : lineCount <= 2 ? 148 : 132)
      : (longestLine > 15 ? 104 : longestLine > 11 ? 126 : 154))
    : (hasIndic
      ? (longestLine > 18 ? 76 : longestLine > 13 ? 92 : lineCount <= 2 ? 110 : 98)
      : (longestLine > 17 ? 78 : longestLine > 13 ? 94 : longestLine > 9 ? 110 : 124));
  const baseFontSize = Math.round(rawBaseFontSize * styleScaleMultiplier);
  const glyphWidthFactor = isVertical
    ? (hasIndic ? 0.46 : 0.54)
    : (hasIndic ? 0.52 : 0.59);
  const widthCapSize = Math.floor(maxTextWidth / (Math.max(longestLine, 4) * glyphWidthFactor));
  const fontSize = Math.max(isVertical ? 76 : 52, Math.min(baseFontSize, widthCapSize));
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
              objectPosition: concept.focalPosition || (isVertical ? '50% 25%' : 'center'),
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
              objectPosition: concept.focalPosition || (isVertical ? '50% 25%' : 'center'),
              filter: noText ? 'contrast(1.04) saturate(1.06)' : 'contrast(1.08) saturate(1.14) brightness(1.04)',
            }}
          />
        )
      ) : (
        <AbsoluteFill style={{ background: `radial-gradient(circle at ${isVertical ? '50% 35%' : textRight ? '28% 45%' : '72% 45%'}, ${accent}55 0%, ${background} 58%, #03050A 100%)` }} />
      )}

      {/* Targeted readability scrim keeping the focal hero crisp and bright */}
      {!noText && (
        <AbsoluteFill
          style={{
            background: isVertical
              ? (isCalmMeditation
                ? 'linear-gradient(180deg, rgba(6,17,26,0) 0%, rgba(6,17,26,0.12) 48%, rgba(6,17,26,0.78) 76%, rgba(6,17,26,0.92) 100%)'
                : 'linear-gradient(180deg, rgba(4,7,14,0) 0%, rgba(4,7,14,0.12) 44%, rgba(4,7,14,0.84) 70%, rgba(4,7,14,0.97) 100%)')
              : textRight
                ? 'linear-gradient(90deg, rgba(4,7,14,0) 0%, rgba(4,7,14,0.1) 38%, rgba(4,7,14,0.78) 65%, rgba(4,7,14,0.96) 100%)'
                : 'linear-gradient(90deg, rgba(4,7,14,0.96) 0%, rgba(4,7,14,0.78) 35%, rgba(4,7,14,0.1) 62%, rgba(4,7,14,0) 100%)',
          }}
        />
      )}

      {/* Style-distinct atmospheric accent */}
      {!noText && isComparison && (
        <AbsoluteFill
          style={{
            background: isVertical
              ? 'linear-gradient(90deg, rgba(14,165,233,0.18) 0%, rgba(14,165,233,0) 48%, rgba(249,115,22,0) 52%, rgba(249,115,22,0.18) 100%)'
              : 'linear-gradient(90deg, rgba(14,165,233,0.16) 0%, transparent 45%, transparent 55%, rgba(249,115,22,0.16) 100%)',
          }}
        />
      )}
      {!noText && isDocumentary && (
        <AbsoluteFill
          style={{
            boxShadow: 'inset 0 0 110px rgba(0,0,0,0.68)',
          }}
        />
      )}
      {!noText && (
        <AbsoluteFill
          style={{
            background: `radial-gradient(circle at ${isVertical ? '50% 78%' : textRight ? '78% 50%' : '22% 50%'}, ${accent}${isCalmMeditation ? '18' : '24'} 0%, transparent 52%)`,
          }}
        />
      )}

      <div
        style={isVertical ? {
          position: 'absolute',
          left: 56,
          right: 56,
          bottom: isComparison ? 220 : 190,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'flex-end',
          textAlign: 'center',
        } : {
          position: 'absolute',
          top: 52,
          bottom: 72,
          left: textRight ? '42%' : 62,
          right: textRight ? 76 : '42%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: textRight ? 'flex-end' : 'flex-start',
          justifyContent: 'center',
          textAlign: textRight ? 'right' : 'left',
          paddingLeft: !textRight && isConceptual ? 24 : 0,
          paddingRight: textRight && isConceptual ? 24 : 0,
          borderLeft: !textRight && isConceptual ? `7px solid ${accent}` : 'none',
          borderRight: textRight && isConceptual ? `7px solid ${accent}` : 'none',
        }}
      >
        {!noText && (isDocumentary || isComparison) && (
          <div
            style={{
              width: isVertical ? 96 : 74,
              height: 6,
              borderRadius: 99,
              background: highlight,
              marginBottom: isVertical ? 18 : 14,
              alignSelf: isVertical ? 'center' : (textRight ? 'flex-end' : 'flex-start'),
            }}
          />
        )}
        {!noText && (
          <div
            style={{
              fontSize,
              lineHeight: hasIndic ? (isCalmMeditation ? 1.24 : 1.14) : 0.96,
              fontWeight: isCalmMeditation ? (hasIndic ? 700 : 700) : (hasIndic ? 800 : 950),
              letterSpacing: hasIndic ? 'normal' : (isCalmMeditation ? '0.02em' : '-0.03em'),
              textTransform: hasIndic ? 'none' : 'uppercase',
              textShadow: isIllustrated
                ? '0 6px 0 rgba(0,0,0,0.95), 0 10px 26px rgba(0,0,0,0.9)'
                : isCalmMeditation
                  ? '0 4px 20px rgba(0,0,0,0.72)'
                  : '0 8px 28px rgba(0,0,0,0.96), 0 3px 10px rgba(0,0,0,1)',
              WebkitTextStroke: hasIndic || isCalmMeditation ? '0px' : (isIllustrated ? '2px rgba(0,0,0,0.65)' : '2px rgba(0,0,0,0.42)'),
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
