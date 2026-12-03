const GENERIC_HOOK = /\b(?:have you ever wondered|in this video|today we(?:'ll| will)|welcome back|did you know(?: that)?|let(?:'s| us) (?:dive in|explore)|you won(?:'t| not) believe)\b|(?:इस वीडियो में|आज के इस वीडियो में|नमस्कार दोस्तों|क्या आपने कभी सोचा है)/i;
const EMPTY_HYPE = /\b(?:mind[- ]blowing|insane|crazy|shocking truth|game[- ]changer|revolutionary)\b|(?:दिमाग हिला दे|होश उड़ा दे|जादुई राज)/i;
const TENSION = /\b(?:but|yet|except|instead|despite|although|until|however|paradox|contradiction|hidden|missing|wrong|fails?|cost|risk|problem|changes?|because)\b|(?:लेकिन|मगर|पर|असली|गलती|छिपा|कमी|नुकसान|खतरा|सच्चाई|सच|उल्टा|बदल|बल्कि|क्योंकि)/i;
const STAKES = /\b(?:you|your|money|time|health|memory|career|life|future|risk|cost|lose|gain|protect|avoid|why it matters)\b|(?:आप|आपका|आपकी|आपके|लोग|पैसा|समय|दिमाग|नींद|जिंदगी|ज़िंदगी|सेहत|रिश्ते|नुकसान|फायदा|काम|असर)/i;
const OPEN_LOOP = /\?|\b(?:why|how|what if|the reason|one detail|what happened|until)\b|(?:क्यों|कैसे|क्या|कौन|कब|वजह|राज|तरीका|पहलू|नियम)/i;
const CONCRETE = /\b(?:\d+(?:\.\d+)?%?|seconds?|minutes?|days?|years?|brain|phone|bank|market|sleep|memory|company|city|machine|system|people|person|scientist|worker|child|house|car|computer|screen|camera)\b|(?:सेकंड|मिनट|दिन|साल|दिमाग|फोन|नींद|आदत|पैसे|लोग|घर|दफ्तर|काम)/i;

const words = (value) => String(value || '').trim().split(/\s+/).filter(Boolean);
const tokens = (value) => new Set(String(value || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.filter((token) => token.length > 2) || []);

const THUMBNAIL_STOP_WORDS = new Set([
  'a', 'an', 'and', 'about', 'after', 'are', 'before', 'for', 'from', 'get', 'gets',
  'how', 'into', 'most', 'of', 'the', 'this', 'that', 'to', 'video', 'what', 'when',
  'where', 'which', 'why', 'with', 'you', 'your', 'explained',
]);

export function scoreHookQuality(text, { topic = '' } = {}) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  const count = words(value).length;
  let score = 30;
  const strengths = [];
  const weaknesses = [];
  if (!value) return { score: 0, wordCount: 0, strengths, weaknesses: ['missing_hook'] };
  if (count >= 8 && count <= 28) { score += 15; strengths.push('spoken_length'); }
  else if (count < 5 || count > 42) { score -= 18; weaknesses.push('poor_spoken_length'); }
  if (TENSION.test(value)) { score += 18; strengths.push('tension'); } else weaknesses.push('no_tension');
  if (STAKES.test(value)) { score += 12; strengths.push('stakes'); } else weaknesses.push('unclear_stakes');
  if (OPEN_LOOP.test(value)) { score += 12; strengths.push('open_loop'); } else weaknesses.push('no_open_loop');
  if (CONCRETE.test(value)) { score += 8; strengths.push('concrete_language'); }
  const topicTokens = tokens(topic); const hookTokens = tokens(value);
  if ([...topicTokens].some((token) => hookTokens.has(token))) { score += 10; strengths.push('topic_specific'); }
  else if (topicTokens.size) weaknesses.push('weak_topic_connection');
  if (GENERIC_HOOK.test(value)) { score -= 35; weaknesses.push('generic_opener'); }
  if (EMPTY_HYPE.test(value)) { score -= 15; weaknesses.push('empty_hype'); }
  if (/!{2,}|\?{2,}/.test(value) || value === value.toUpperCase()) { score -= 8; weaknesses.push('overwritten_delivery'); }
  return { score: Math.max(0, Math.min(100, Math.round(score))), wordCount: count, strengths, weaknesses };
}

export function selectStrongestHook(candidates = [], options = {}) {
  return candidates
    .map((candidate, index) => {
      const narration = String(candidate?.narration || candidate?.hook || candidate || '').replace(/\s+/g, ' ').trim();
      return { narration, index, quality: scoreHookQuality(narration, options) };
    })
    .filter((candidate) => candidate.narration)
    .sort((left, right) => right.quality.score - left.quality.score || left.index - right.index)[0] || null;
}

export function conciseThumbnailText(value, { maxWords = 4, maxCharacters = 28 } = {}) {
  const cleanedWords = words(String(value || '')
    .normalize('NFKC')
    .replace(/[\u2010-\u2015]/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}%$\s'-]/gu, ' '))
    .map((word) => word.replace(/^[-']+|[-']+$/g, ''))
    .filter(Boolean);
  const meaningful = cleanedWords.filter((word) => !THUMBNAIL_STOP_WORDS.has(word.toLowerCase()));
  const source = meaningful.length ? meaningful : cleanedWords;
  const selected = [];
  for (const word of source) {
    if (selected.length >= maxWords) break;
    const candidate = [...selected, word].join(' ');
    if (candidate.length > maxCharacters) {
      // A visibly chopped word looks like a rendering bug. Skip an oversized
      // leading word when a later, meaningful word can carry the concept.
      if (!selected.length) continue;
      break;
    }
    selected.push(word);
  }
  const DANGLING_EXTRACT_END = new Set([
    'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'with',
    'का', 'की', 'के', 'में', 'से', 'को', 'पर', 'ने', 'और', 'या', 'वाला', 'वाली', 'वाले', 'रहा', 'रही', 'होने', 'करने',
  ]);
  while (selected.length > 2 && DANGLING_EXTRACT_END.has(selected.at(-1).toLowerCase())) {
    selected.pop();
  }
  return (selected.length ? selected.join(' ') : source[0] || '').toLocaleUpperCase('en-US');
}

/** Deterministically balances thumbnail copy into mobile-readable lines. */
export function splitThumbnailTextLines(value, { maxLines = 3, maxWords = 5 } = {}) {
  const items = words(value).slice(0, Math.max(1, maxWords));
  if (items.length <= 1) return items;
  if (items.length === 2 && maxLines >= 2 && items.join(' ').length >= 9) {
    return items;
  }
  const lineCount = Math.min(maxLines, items.length >= 4 ? 3 : 2);
  const totalCharacters = items.reduce((sum, item) => sum + item.length, 0);
  const target = totalCharacters / lineCount;
  const lines = [];
  let current = [];
  for (let index = 0; index < items.length; index++) {
    const remainingWords = items.length - index;
    const remainingLines = lineCount - lines.length;
    const nextLength = [...current, items[index]].join(' ').length;
    const forceThreeWordSplit = items.length === 3 && lineCount === 2 && current.length >= 2 && remainingWords === 1;
    if (current.length && ((remainingWords >= remainingLines && nextLength > target + 2) || forceThreeWordSplit)) {
      lines.push(current.join(' '));
      current = [];
    }
    current.push(items[index]);
  }
  if (current.length) lines.push(current.join(' '));
  while (lines.length > lineCount) {
    const tail = lines.pop();
    lines[lines.length - 1] = `${lines.at(-1)} ${tail}`;
  }
  return lines;
}
