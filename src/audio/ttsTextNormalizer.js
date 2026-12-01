/**
 * TTS Text Normalization
 * 
 * Prepares written script text for Kokoro TTS synthesis:
 * - Converts decimal numbers ("7.5" -> "7 point 5") so Kokoro doesn't treat the dot as a sentence terminator.
 * - Normalizes currencies ("$7.5M" -> "7 point 5 million dollars", "$50" -> "50 dollars", "$19.99" -> "19 dollars and 99 cents").
 * - Normalizes percentages ("7.5%" -> "7 point 5 percent").
 * - Normalizes multipliers ("2.5x" -> "2 point 5 times").
 * - Normalizes number ranges ("5-10" -> "5 to 10").
 * - Expands common abbreviations containing periods ("U.S." -> "US", "Dr." -> "Doctor", "vs." -> "versus")
 *   so sentence chunking won't fragment phrases prematurely.
 * - Strips grouping commas from large numbers ("10,000" -> "10000").
 */

const ABBREVIATIONS = [
  [/\bU\.S\.A\.(?!\w)/gi, 'USA'],
  [/\bU\.S\.(?!\w)/gi, 'US'],
  [/\bU\.K\.(?!\w)/gi, 'UK'],
  [/\bDr\.(?!\w)\s*/gi, 'Doctor '],
  [/\bMr\.(?!\w)\s*/gi, 'Mister '],
  [/\bMrs\.(?!\w)\s*/gi, 'Missus '],
  [/\bMs\.(?!\w)\s*/gi, 'Ms '],
  [/\bProf\.(?!\w)\s*/gi, 'Professor '],
  [/\bvs\.(?!\w)\s*/gi, 'versus '],
  [/\bvs\b/gi, 'versus'],
  [/\be\.g\.,?(?!\w)\s*/gi, 'for example, '],
  [/\bi\.e\.,?(?!\w)\s*/gi, 'that is, '],
  [/\betc\.(?!\w)/gi, 'etcetera'],
  [/\bapprox\.(?!\w)\s*/gi, 'approximately '],
  [/\bdept\.(?!\w)\s*/gi, 'department '],
  [/\bavg\.(?!\w)\s*/gi, 'average '],
  [/\best\.(?!\w)\s*/gi, 'estimated '],
  [/\bNo\.(?!\w)\s*(\d+)/gi, 'number $1'],
  [/\bvol\.(?!\w)\s*(\d+)/gi, 'volume $1'],
  [/\bgen\.(?!\w)\s*(\d+)/gi, 'generation $1'],
];

const CURRENCY_SCALES = {
  t: 'trillion',
  trillion: 'trillion',
  b: 'billion',
  bn: 'billion',
  billion: 'billion',
  m: 'million',
  million: 'million',
  k: 'thousand',
  thousand: 'thousand',
};

const HINDI_ABBREVIATIONS = [
  [/\bU\.S\.A\.(?!\w)/gi, 'यू एस ए'],
  [/\bU\.S\.(?!\w)/gi, 'यू एस'],
  [/\bU\.K\.(?!\w)/gi, 'यू के'],
  [/\bDr\.(?!\w)\s*/gi, 'डॉक्टर '],
  [/\bMr\.(?!\w)\s*/gi, 'मिस्टर '],
  [/\bMrs\.(?!\w)\s*/gi, 'मिसेज़ '],
  [/\bProf\.(?!\w)\s*/gi, 'प्रोफेसर '],
  [/\bvs\.(?!\w)\s*/gi, ' बनाम '],
  [/\bvs\b/gi, 'बनाम'],
  [/\be\.g\.,?(?!\w)\s*/gi, 'उदाहरण के लिए, '],
  [/\bi\.e\.,?(?!\w)\s*/gi, 'यानी '],
  [/\betc\.(?!\w)/gi, 'वगैरह'],
];

const HINDI_LOANWORD_PHONETICS = [
  [/\bcognitive biases\b/gi, 'दिमाग के भ्रम'],
  [/\bcognitive bias\b/gi, 'दिमाग का भ्रम'],
  [/\bconfirmation bias\b/gi, 'कन्फर्मेशन बायस'],
  [/\bnegativity bias\b/gi, 'नेगेटिविटी बायस'],
  [/\banchoring bias\b/gi, 'एंकरिंग बायस'],
  [/\bemotional control\b/gi, 'इमोशनल कंट्रोल'],
  [/\bemotional intelligence\b/gi, 'इमोशनल इंटेलिजेंस'],
  [/\bself[- ]awareness\b/gi, 'सेल्फ अवेयरनेस'],
  [/\bmental health\b/gi, 'मेंटल हेल्थ'],
  [/\bpersonality\b/gi, 'पर्सनैलिटी'],
  [/\bidentity\b/gi, 'आइडेंटिटी'],
  [/\bmotivation\b/gi, 'मोटिवेशन'],
  [/\bdiscipline\b/gi, 'डिसिप्लिन'],
  [/\bpsychology\b/gi, 'साइकोलॉजी'],
  [/\bneuroscience\b/gi, 'न्यूरोसाइंस'],
  [/\bproductivity\b/gi, 'प्रोडक्टिविटी'],
  [/\bmeditation\b/gi, 'मेडिटेशन'],
  [/\bbreathwork\b/gi, 'ब्रेथवर्क'],
  [/\bmindset\b/gi, 'माइंडसेट'],
  [/\bdopamine\b/gi, 'डोपामीन'],
  [/\banxiety\b/gi, 'एंग्ज़ायटी'],
  [/\bhabits\b/gi, 'हैबिट्स'],
  [/\bhabit\b/gi, 'हैबिट'],
  [/\broutine\b/gi, 'रूटीन'],
  [/\breward\b/gi, 'रिवॉर्ड'],
  [/\bfocus\b/gi, 'फोकस'],
  [/\bstress\b/gi, 'स्ट्रेस'],
  [/\bsleep\b/gi, 'स्लीप'],
  [/\bbrain\b/gi, 'ब्रेन'],
  [/\bfollow\b/gi, 'फॉलो'],
  [/\bsystem\b/gi, 'सिस्टम'],
  [/\bscience\b/gi, 'साइंस'],
  [/\bresearch\b/gi, 'रिसर्च'],
  [/\bclarity\b/gi, 'क्लैरिटी'],
  [/\bcue\b/gi, 'क्यू'],
];

const COMPLEX_HINDI_REPLACEMENTS = [
  [/संज्ञानात्मक\s+पूर्वाग्रहों/gu, 'दिमाग के भ्रम'],
  [/संज्ञानात्मक\s+पूर्वाग्रह/gu, 'दिमाग का भ्रम'],
  [/पूर्वाग्रहों/gu, 'पुरानी सोच'],
  [/पूर्वाग्रह/gu, 'गलत सोच'],
  [/पैसों\s+की\s+हानि\s+होती/gu, 'पैसे का नुकसान होता'],
  [/पैसों\s+की\s+हानि/gu, 'पैसे का नुकसान'],
  [/अमिग्डाला/gu, 'दिमाग का डर वाला हिस्सा'],
  [/स्वचालित\s+प्रतिक्रिया/gu, 'अपने आप होने वाला रिएक्शन'],
  [/प्रतिक्रिया\s+देता\s+है/gu, 'तुरंत रिएक्ट करता है'],
  [/प्रतिक्रिया\s+देते\s+हैं/gu, 'तुरंत रिएक्ट करते हैं'],
  [/प्रतिक्रिया/gu, 'जवाब'],
  [/जागरूकता/gu, 'सही समझ'],
  [/विश्लेषण/gu, 'जांच'],
  [/निष्कर्ष/gu, 'सीधी बात'],
  [/सहानुभूति/gu, 'हमदर्दी'],
  [/दृष्टिकोण/gu, 'नजरिया'],
];

/**
 * Converts heavy textbook/Sanskritized Hindi phrases into everyday conversational
 * Hindi so spoken voiceover and subtitles sound clear and human.
 */
export function simplifyComplexHindiProse(text) {
  let s = String(text || '');
  if (!/[\u0900-\u097F]/.test(s)) return s;
  for (const [regex, replacement] of COMPLEX_HINDI_REPLACEMENTS) {
    s = s.replace(regex, replacement);
  }
  return s.replace(/[ \t]+/g, ' ').trim();
}

function normalizeHindiTextForTts(input) {
  let s = simplifyComplexHindiProse(input);
  for (const [regex, replacement] of HINDI_ABBREVIATIONS) {
    s = s.replace(regex, replacement);
  }
  s = s.replace(/(?<=\b\d+),(?=\d+\b)/g, '');
  s = s.replace(/₹(\d+(?:\.\d+)?)\b/g, '$1 रुपये');
  s = s.replace(/\$(\d+(?:\.\d+)?)\b/g, '$1 डॉलर');
  s = s.replace(/£(\d+(?:\.\d+)?)\b/g, '$1 पाउंड');
  s = s.replace(/€(\d+(?:\.\d+)?)\b/g, '$1 यूरो');
  s = s.replace(/(?<!\d\.)\b(\d+)\.(\d+)(?!\.\d)/g, '$1 दशमलव $2');
  s = s.replace(/(\b\d+(?:\s*दशमलव\s*\d+)?)\s*%/g, '$1 प्रतिशत');
  s = s.replace(/(\b\d+(?:\s*दशमलव\s*\d+)?)\s*[xX]\b/g, '$1 गुना');
  s = s.replace(/(\b\d+(?:\s*दशमलव\s*\d+)?)\s*[-–—]\s*(\d+(?:\s*दशमलव\s*\d+)?)\b/g, '$1 से $2');
  s = s.replace(/\s*[—–]+\s*/g, ', ');
  s = s.replace(/(?<=[\u0900-\u097F])-(?=[\u0900-\u097F])/g, ' ');
  for (const [regex, replacement] of HINDI_LOANWORD_PHONETICS) {
    s = s.replace(regex, replacement);
  }
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Normalizes script text into a pronunciation-friendly string for TTS synthesis.
 * 
 * @param {string} text Raw script text
 * @returns {string} Normalized text ready for Kokoro TTS
 */
export function normalizeTextForTts(text, { language = 'en' } = {}) {
  let s = String(text || '').trim();
  if (!s) return '';

  const lang = String(language || 'en').trim().toLowerCase();
  if (lang === 'hi' || lang === 'hindi' || lang.startsWith('hi-')) {
    return normalizeHindiTextForTts(s);
  }

  // 1. Expand common period-bearing abbreviations first so subsequent logic doesn't mistake them for sentences
  for (const [regex, replacement] of ABBREVIATIONS) {
    s = s.replace(regex, replacement);
  }

  // 2. Remove commas inside numbers: e.g. "10,000" -> "10000", "1,500,000" -> "1500000"
  s = s.replace(/(?<=\b\d+),(?=\d+\b)/g, '');

  // 3. Normalise currencies with scale words or letters:
  // e.g. "$7.5 million" -> "7 point 5 million dollars"
  // e.g. "$7.5M" / "$7.5b" -> "7 point 5 million dollars" / "7 point 5 billion dollars"
  // e.g. "$100" -> "100 dollars"
  // e.g. "$19.99" -> "19 dollars and 99 cents"
  s = s.replace(/\$(\d+)\.(\d{2})\b(?!\s*(?:million|billion|trillion|thousand|[kmbt]\b))/gi, '$1 dollars and $2 cents');
  s = s.replace(/\$(\d+(?:\.\d+)?)\s*(trillion|billion|bn|million|thousand|[tbmk])\b/gi, (match, num, unit) => {
    const scale = CURRENCY_SCALES[unit.toLowerCase()] || unit;
    return `${num} ${scale} dollars`;
  });
  s = s.replace(/\$(\d+(?:\.\d+)?)\b/g, '$1 dollars');

  // Also support British pounds and Euros
  s = s.replace(/£(\d+(?:\.\d+)?)\s*(trillion|billion|bn|million|thousand|[tbmk])\b/gi, (match, num, unit) => {
    const scale = CURRENCY_SCALES[unit.toLowerCase()] || unit;
    return `${num} ${scale} pounds`;
  });
  s = s.replace(/£(\d+(?:\.\d+)?)\b/g, '$1 pounds');
  s = s.replace(/€(\d+(?:\.\d+)?)\s*(trillion|billion|bn|million|thousand|[tbmk])\b/gi, (match, num, unit) => {
    const scale = CURRENCY_SCALES[unit.toLowerCase()] || unit;
    return `${num} ${scale} euros`;
  });
  s = s.replace(/€(\d+(?:\.\d+)?)\b/g, '$1 euros');

  // 4. Normalise decimals: "7.5" -> "7 point 5", "0.05" -> "0 point 05", "2.5x" -> "2 point 5x"
  // Guard against IP addresses or version numbers (e.g. 1.2.3) by checking boundary
  s = s.replace(/(?<!\d\.)\b(\d+)\.(\d+)(?!\.\d)/g, '$1 point $2');

  // 5. Normalise percentages: "7.5%" or "7 point 5%" or "15%" -> "... percent"
  s = s.replace(/(\b\d+(?:\s*point\s*\d+)?)\s*%/g, '$1 percent');

  // 6. Normalise multipliers: "2.5x" / "10X" -> "2 point 5 times" / "10 times"
  s = s.replace(/(\b\d+(?:\s*point\s*\d+)?)\s*[xX]\b/g, '$1 times');

  // 7. Normalise number ranges: "5-10" / "10 - 20" -> "5 to 10" / "10 to 20"
  s = s.replace(/(\b\d+(?:\s*point\s*\d+)?)\s*[-–—]\s*(\d+(?:\s*point\s*\d+)?)\b/g, '$1 to $2');

  // 8. Normalise negative numbers: "-5 degrees" / "-2.5%" -> "minus 5 degrees" / "minus 2 point 5 percent"
  s = s.replace(/(?<=\s|^)-(\d+(?:\s*point\s*\d+)?)\b/g, 'minus $1');

  // 9. Clean up multiple spaces
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  return s;
}
