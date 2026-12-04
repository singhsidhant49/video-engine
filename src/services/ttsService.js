import fs from 'node:fs/promises';
import path from 'node:path';
import wavefile from 'wavefile';
import { config } from '../config/index.js';
import { ttsCache } from '../core/cache/cacheManager.js';
import { normalizeTextForTts } from '../audio/ttsTextNormalizer.js';

export { normalizeTextForTts };

/**
 * Prepares normalized text specifically for Kokoro phonemization.
 * Kokoro Hindi silently drops Devanagari danda `।` without inserting a pause,
 * whereas `.` preserves natural sentence pause boundaries.
 */
export function formatKokoroSpeechInput(text, { language = 'en' } = {}) {
  const s = String(text || '').trim();
  if (!s) return '';
  const lang = String(language || 'en').trim().toLowerCase();
  if (lang === 'hi' || lang === 'hindi' || lang.startsWith('hi-')) {
    return s
      .replace(/।\s*/g, '. ')
      .replace(/\s+([.!?])/g, '$1')
      .replace(/\.{2,}/g, '.')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }
  return s;
}

const { WaveFile } = wavefile;
const TTS_CHUNK_CHARS = 2800;
const RETRYABLE_TTS_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const RETRYABLE_TTS_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function errorCode(error) {
  return error?.code || error?.cause?.code || error?.cause?.cause?.code || null;
}

export function isRetryableTtsError(error) {
  return RETRYABLE_TTS_ERROR_CODES.has(errorCode(error))
    || RETRYABLE_TTS_HTTP_STATUSES.has(Number(error?.status));
}

function waitForRetry(ms, signal) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('TTS generation cancelled'), { name: 'AbortError' }));
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(Object.assign(new Error('TTS generation cancelled'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Call Kokoro with bounded retries for transient DNS, connection, and provider
 * failures. A worker must survive a short container restart without discarding
 * an otherwise valid script and production plan.
 */
export async function requestKokoroSpeech({
  url,
  payload,
  signal,
  timeoutMs,
  fetchImpl = globalThis.fetch,
  attempts = Math.max(1, Number(process.env.KOKORO_RETRY_ATTEMPTS || 5)),
  retryBaseDelayMs = Math.max(0, Number(process.env.KOKORO_RETRY_BASE_DELAY_MS || 1000)),
}) {
  const maxAttempts = Number.isFinite(Number(attempts)) ? Math.max(1, Math.floor(Number(attempts))) : 5;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('TTS generation cancelled'), { name: 'AbortError' });
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    signal?.addEventListener('abort', abortFromCaller, { once: true });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer not-needed',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (response.ok) return response;
      const failure = Object.assign(
        new Error(`Kokoro TTS failed with HTTP ${response.status} ${response.statusText}`),
        { status: response.status }
      );
      if (!isRetryableTtsError(failure)) throw failure;
      lastError = failure;
    } catch (error) {
      if (signal?.aborted) throw Object.assign(new Error('TTS generation cancelled'), { name: 'AbortError' });
      const requestError = timedOut
        ? Object.assign(new Error(`Kokoro TTS request timed out after ${timeoutMs}ms`, { cause: error }), { code: 'ETIMEDOUT' })
        : error;
      lastError = requestError;
      if (!isRetryableTtsError(requestError)) throw requestError;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abortFromCaller);
    }

    if (attempt < maxAttempts) {
      const delayMs = Math.min(8000, retryBaseDelayMs * (2 ** (attempt - 1)));
      console.warn(`Kokoro unavailable (${errorCode(lastError) || lastError?.status || 'transient error'}); retrying ${attempt + 1}/${maxAttempts} in ${delayMs}ms...`);
      await waitForRetry(delayMs, signal);
    }
  }

  throw Object.assign(
    new Error(`Kokoro TTS is unavailable after ${maxAttempts} attempts: ${lastError?.message || 'connection failed'}`, { cause: lastError }),
    { code: 'TTS_UNAVAILABLE', resumeFrom: 'audio', retryable: true }
  );
}

/** Resolve Kokoro's word-timestamp endpoint (`/dev/captioned_speech`) from the speech URL. */
export function resolveKokoroCaptionedUrl(speechUrl = config.kokoro.url) {
  const override = String(process.env.KOKORO_CAPTIONED_SPEECH_URL || '').trim();
  if (override) {
    if (/^(false|off|disabled|none|0)$/i.test(override)) return null;
    return override;
  }
  const clean = String(speechUrl || '').trim();
  if (/\/v1\/audio\/speech\/?$/i.test(clean)) {
    return clean.replace(/\/v1\/audio\/speech\/?$/i, '/dev/captioned_speech');
  }
  return null;
}

/** Re-encode Kokoro streaming WAV to standard RIFF bounds and sanitize returned word timestamps. */
export function normalizeKokoroWavAndTimestamps(rawBuffer, rawTimestamps = []) {
  const wav = new WaveFile(rawBuffer);
  wav.toBitDepth('32f');
  const decoded = wav.getSamples(false, Float32Array);
  const samples = Array.isArray(decoded) ? decoded[0] : decoded;
  const sampleRate = wav.fmt.sampleRate || 24000;
  const rawDuration = samples.length / sampleRate;

  const cleanWav = new WaveFile();
  cleanWav.fromScratch(1, sampleRate, '32f', samples);
  cleanWav.toBitDepth('16');

  const wordTimestamps = [];
  for (const item of Array.isArray(rawTimestamps) ? rawTimestamps : []) {
    const text = String(item?.word ?? item?.text ?? '').trim();
    const rawStart = Number(item?.start_time ?? item?.start);
    const rawEnd = Number(item?.end_time ?? item?.end);
    if (!text || !/[\p{L}\p{M}\p{N}]/u.test(text) || !Number.isFinite(rawStart)) continue;
    const prevEnd = wordTimestamps.length ? wordTimestamps[wordTimestamps.length - 1].end : 0;
    const start = Math.max(prevEnd, Math.max(0, Math.min(rawDuration, rawStart)));
    const end = Math.max(start + 0.01, Math.min(rawDuration, Number.isFinite(rawEnd) ? rawEnd : start + 0.25));
    wordTimestamps.push({
      text,
      start: Number(start.toFixed(4)),
      end: Number(end.toFixed(4)),
    });
  }

  return {
    rawBuffer: Buffer.from(cleanWav.toBuffer()),
    wordTimestamps,
    sampleRate,
    rawDuration,
  };
}

/** Request WAV audio + native word timestamps via `/dev/captioned_speech`, falling back to `/v1/audio/speech`. */
export async function requestKokoroCaptionedOrSpeech({
  url = config.kokoro.url,
  payload,
  signal,
  timeoutMs,
  fetchImpl = globalThis.fetch,
  withWordTimestamps = true,
}) {
  const captionedUrl = withWordTimestamps ? resolveKokoroCaptionedUrl(url) : null;
  if (captionedUrl) {
    try {
      const response = await requestKokoroSpeech({
        url: captionedUrl,
        signal,
        timeoutMs,
        fetchImpl,
        payload: {
          ...payload,
          response_format: 'wav',
          stream: false,
        },
      });
      const data = await response.json();
      if (typeof data?.audio === 'string' && data.audio.length > 0 && Array.isArray(data?.timestamps) && data.timestamps.length > 0) {
        const decoded = Buffer.from(data.audio, 'base64');
        const normalized = normalizeKokoroWavAndTimestamps(decoded, data.timestamps);
        if (normalized.wordTimestamps.length > 0) {
          return { rawBuffer: normalized.rawBuffer, wordTimestamps: normalized.wordTimestamps, captioned: true };
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw error;
      console.warn(`⚠️  Kokoro /dev/captioned_speech unavailable (${error.message}); falling back to /v1/audio/speech.`);
    }
  }

  const response = await requestKokoroSpeech({ url, signal, timeoutMs, fetchImpl, payload });
  const rawBuffer = Buffer.from(await response.arrayBuffer());
  return { rawBuffer, wordTimestamps: [], captioned: false };
}

/** Split long narration at paragraph/sentence boundaries for reliable TTS. */
export function splitTtsText(text, maxChars = TTS_CHUNK_CHARS) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean || clean.length <= maxChars) return clean ? [clean] : [];
  // Use lookbehind & lookahead so decimal numbers (e.g. 7.5) are never split across units
  const units = clean.match(/(?:[^.!?\u0964\n]|(?<=\d)\.(?=\d))+([.!?।\u0964]+|\n+|$)/g)?.map((part) => part.trim()).filter(Boolean) || [clean];
  const chunks = [];
  let current = '';
  for (const unit of units) {
    if (unit.length > maxChars) {
      if (current) chunks.push(current);
      current = '';
      // Never split a word/number by raw character offset. Pathologically long
      // tokens are kept intact as their own chunk rather than corrupting what
      // the narrator says.
      let wordChunk = '';
      for (const word of unit.split(/\s+/).filter(Boolean)) {
        const next = wordChunk ? `${wordChunk} ${word}` : word;
        if (wordChunk && next.length > maxChars) {
          chunks.push(wordChunk);
          wordChunk = word;
        } else {
          wordChunk = next;
        }
      }
      if (wordChunk) chunks.push(wordChunk);
      continue;
    }
    const next = current ? `${current} ${unit}` : unit;
    if (next.length > maxChars) {
      chunks.push(current);
      current = unit;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}

function detectSpeechSampleBounds(samples, sampleRate = 24000, threshold = 0.003) {
  if (!samples?.length) return { speechStartSec: 0, speechEndSec: 0, firstSample: 0, lastSample: 0 };
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < threshold) first++;
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < threshold) last--;
  const padSamples = Math.round(sampleRate * 0.045);
  first = Math.max(0, first - padSamples);
  last = Math.min(samples.length - 1, last + padSamples);
  return {
    firstSample: first,
    lastSample: last,
    speechStartSec: Number((first / sampleRate).toFixed(4)),
    speechEndSec: Number((Math.max(first + 1, last) / sampleRate).toFixed(4)),
  };
}

function trimEdgeSilenceAndFade(samples, sampleRate = 24000) {
  if (!samples?.length) return { samples, trimmedStartSec: 0 };
  const { firstSample, lastSample } = detectSpeechSampleBounds(samples, sampleRate);
  if (lastSample <= firstSample) return { samples, trimmedStartSec: 0 };
  const sliced = new Float32Array(samples.subarray(firstSample, lastSample + 1));
  const fadeSamples = Math.min(Math.floor(sliced.length / 4), Math.round(sampleRate * 0.012));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
    sliced[i] *= gain;
    sliced[sliced.length - 1 - i] *= gain;
  }
  return {
    samples: sliced,
    trimmedStartSec: Number((firstSample / sampleRate).toFixed(4)),
  };
}

async function joinWavFiles(files, gapMs = 220, silenceMs = 500, texts = [], chunkWordTimestamps = []) {
  const tracks = [];
  let sampleRate = null;
  let totalSamples = 0;
  for (const file of files) {
    const wav = new WaveFile(await fs.readFile(file));
    wav.toBitDepth('32f');
    const decoded = wav.getSamples(false, Float32Array);
    const rawSamples = Array.isArray(decoded) ? decoded[0] : decoded;
    if (sampleRate == null) sampleRate = wav.fmt.sampleRate;
    if (wav.fmt.sampleRate !== sampleRate) throw new Error('Kokoro returned inconsistent sample rates across TTS chunks');
    // Trim Kokoro's variable leading/trailing silence and add a click-free fade
    // so every chunk join has the exact, clean, consistent breath cadence.
    const trimmed = trimEdgeSilenceAndFade(rawSamples, sampleRate);
    tracks.push(trimmed);
    totalSamples += trimmed.samples.length;
  }
  const gapSamples = Math.max(0, Math.round((sampleRate || 0) * gapMs / 1000));
  const joined = new Float32Array(totalSamples + gapSamples * Math.max(0, tracks.length - 1));
  const segments = [];
  const words = [];
  let offset = 0;
  for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
    const { samples, trimmedStartSec } = tracks[trackIndex];
    joined.set(samples, offset);
    const sr = sampleRate || 24000;
    const segStartSec = offset / sr;
    const segDurSec = samples.length / sr;
    const bounds = detectSpeechSampleBounds(samples, sr);
    segments.push({
      text: texts[trackIndex] || '',
      startSec: Number(segStartSec.toFixed(4)),
      endSec: Number((segStartSec + segDurSec).toFixed(4)),
      speechStartSec: Number((segStartSec + bounds.speechStartSec).toFixed(4)),
      speechEndSec: Number((segStartSec + bounds.speechEndSec).toFixed(4)),
    });
    const trackWords = Array.isArray(chunkWordTimestamps[trackIndex]) ? chunkWordTimestamps[trackIndex] : [];
    for (const w of trackWords) {
      const localStart = Math.max(0, Math.min(segDurSec - 0.01, Number(w.start) - trimmedStartSec));
      const localEnd = Math.max(localStart + 0.01, Math.min(segDurSec, Number(w.end) - trimmedStartSec));
      words.push({
        text: w.text,
        start: Number((segStartSec + localStart).toFixed(4)),
        end: Number((segStartSec + localEnd).toFixed(4)),
      });
    }
    offset += samples.length;
    if (trackIndex < tracks.length - 1) offset += gapSamples;
  }
  const output = new WaveFile();
  output.fromScratch(1, sampleRate, '32f', joined);
  output.toBitDepth('16');
  return { buffer: appendWavSilence(Buffer.from(output.toBuffer()), silenceMs), segments, words };
}

/**
 * Appends safe clean silence to the end of a WAV buffer to prevent player audio truncation.
 * Shorts use a tighter 200-250ms tail to enable seamless looping, whereas long-form uses ~500ms.
 */
export function appendWavSilence(buffer, silenceMs = 500) {
  try {
    const wav = new WaveFile(buffer);
    wav.toBitDepth('32f');
    const decoded = wav.getSamples(false, Float32Array);
    const samples = Array.isArray(decoded) ? decoded[0] : decoded;
    const sampleRate = wav.fmt.sampleRate || 24000;
    const padSamples = Math.round(sampleRate * (silenceMs / 1000));
    if (padSamples <= 0) return buffer;
    const padded = new Float32Array(samples.length + padSamples);
    padded.set(samples, 0);
    const output = new WaveFile();
    output.fromScratch(1, sampleRate, '32f', padded);
    output.toBitDepth('16');
    return Buffer.from(output.toBuffer());
  } catch {
    return buffer;
  }
}

/**
 * Generate speech audio file using local Kokoro TTS container.
 * 
 * @param {Object} options
 * @param {string} options.text - The text to speak
 * @param {string} options.outputFile - Target destination file path (.mp3)
 * @param {string} [options.voice] - Voice ID (e.g. af_bella, am_adam, af_sarah)
 * @param {number} [options.speed] - Speech speed (e.g. 0.9, 1.0)
 * @param {AbortSignal} [options.signal] - optional cancellation signal
 * @returns {Promise<{ filePath: string, wavPath: string, success: boolean, cached?: boolean }>}
 */
export async function generateSpeech({
  text,
  outputFile,
  voice = config.kokoro.defaultVoice,
  speed = config.kokoro.speed,
  format = 'landscape',
  language = 'en',
  silenceMs = null,
  gapMs = null,
  segmentTiming = false,
  signal,
}) {
  if (signal?.aborted) throw Object.assign(new Error('TTS generation cancelled'), { name: 'AbortError' });
  const effectiveSilenceMs = silenceMs != null ? silenceMs : (format === 'shorts' ? 220 : 500);
  const effectiveGapMs = gapMs != null ? gapMs : (format === 'shorts' ? 240 : 340);
  const spokenText = normalizeTextForTts(text, { language });

  // Ensure target directory exists
  const dir = path.dirname(outputFile);
  await fs.mkdir(dir, { recursive: true });
  const wavFile = outputFile.replace(/\.mp3$/i, '.wav');
  const segmentsSidecar = `${wavFile}.segments.json`;
  const wordsSidecar = `${wavFile}.words.json`;
  // Synthesize in natural paragraph-scale chunks (~950 chars) so Shorts render in 1 continuous
  // voice pass and long-form retains smooth human prosody while /dev/captioned_speech supplies word timings.
  const chunkMaxChars = segmentTiming ? 950 : TTS_CHUNK_CHARS;

  // Check TTS Cache (Milestone 12) keyed on normalized spoken text
  const cached = await ttsCache.get({ text: spokenText, voice, speed });
  if (cached.hit && cached.wavPath) {
    let copiedSegments = false;
    let copiedWords = false;
    try {
      await fs.copyFile(`${cached.wavPath}.words.json`, wordsSidecar);
      copiedWords = true;
    } catch {}
    if (segmentTiming) {
      const cachedSegPath = `${cached.wavPath}.segments.json`;
      try {
        await fs.copyFile(cachedSegPath, segmentsSidecar);
        copiedSegments = true;
      } catch {}
    }
    const isMultiChunk = splitTtsText(spokenText, chunkMaxChars).length > 1;
    if (copiedWords || !segmentTiming || (copiedSegments && !isMultiChunk) || !isMultiChunk) {
      await fs.copyFile(cached.wavPath, wavFile);
      await fs.copyFile(cached.wavPath, outputFile);
      let cachedWords = [];
      if (copiedWords) {
        try { cachedWords = JSON.parse(await fs.readFile(wordsSidecar, 'utf8')); } catch {}
      }
      console.log(`⚡ Reused cached Kokoro TTS audio (${(cached.size / 1024).toFixed(1)} KB) -> ${outputFile}`);
      return { filePath: outputFile, wavPath: wavFile, words: cachedWords, wordsFile: copiedWords ? wordsSidecar : null, success: true, cached: true };
    }
  }

  // Keep segments large enough (~360 chars = 2-4 coherent sentences) for smooth
  // human prosody & intonation while locking every group to exact WAV timestamps.
  const chunks = splitTtsText(spokenText, chunkMaxChars);
  if (chunks.length > 1) {
    console.log(`Long-form narration: generating ${chunks.length} bounded TTS chunks...`);
    const chunkFiles = [];
    const chunkWavFiles = [];
    const chunkWordTimestamps = [];
    try {
      for (let index = 0; index < chunks.length; index++) {
        const chunkFile = path.join(dir, `.tts-chunk-${String(index + 1).padStart(4, '0')}.mp3`);
        const generated = await generateSpeech({
          text: chunks[index], outputFile: chunkFile, voice, speed, format, language,
          silenceMs: 0, segmentTiming: false, signal,
        });
        chunkFiles.push(chunkFile, generated.wavPath, ...(generated.wordsFile ? [generated.wordsFile] : []));
        chunkWavFiles.push(generated.wavPath);
        chunkWordTimestamps.push(Array.isArray(generated.words) ? generated.words : []);
      }
      const { buffer, segments, words } = await joinWavFiles(chunkWavFiles, effectiveGapMs, effectiveSilenceMs, chunks, chunkWordTimestamps);
      await fs.writeFile(wavFile, buffer);
      await fs.writeFile(outputFile, buffer);
      if (words.length > 0) {
        await fs.writeFile(wordsSidecar, JSON.stringify(words, null, 2));
      }
      if (segmentTiming) {
        await fs.writeFile(segmentsSidecar, JSON.stringify(segments, null, 2));
      }
      const cachedWavPath = await ttsCache.set({ text: spokenText, voice, speed }, buffer);
      if (cachedWavPath) {
        if (words.length > 0) {
          await fs.writeFile(`${cachedWavPath}.words.json`, JSON.stringify(words, null, 2)).catch(() => {});
        }
        if (segmentTiming) {
          await fs.writeFile(`${cachedWavPath}.segments.json`, JSON.stringify(segments, null, 2)).catch(() => {});
        }
      }
      console.log(`Joined ${chunks.length} narration chunks (${(buffer.length / 1024 / 1024).toFixed(1)} MB) -> ${outputFile}`);
      return { filePath: outputFile, wavPath: wavFile, segments, segmentsFile: segmentTiming ? segmentsSidecar : null, words, wordsFile: words.length > 0 ? wordsSidecar : null, success: true, cached: false, chunks: chunks.length };
    } finally {
      await Promise.all([...new Set(chunkFiles)].map((file) => fs.rm(file, { force: true }).catch(() => {})));
    }
  }

  console.log(`🗣️  Generating Kokoro TTS audio (Voice: ${voice}, Speed: ${speed})...`);

  try {
    const kokoroInput = formatKokoroSpeechInput(spokenText, { language });
    const timeoutMs = Math.min(15 * 60_000, Math.max(120_000, kokoroInput.length * 45));
    // Fetch raw WAV + exact word timestamps from Kokoro when /dev/captioned_speech is available.
    const { rawBuffer, wordTimestamps } = await requestKokoroCaptionedOrSpeech({
      url: config.kokoro.url,
      signal,
      timeoutMs,
      payload: {
        model: 'kokoro',
        input: kokoroInput,
        voice: voice,
        response_format: 'wav',
        speed: speed,
      },
    });

    const buffer = appendWavSilence(rawBuffer, effectiveSilenceMs);

    await fs.writeFile(wavFile, buffer);
    // Also save MP3 destination (or write buffer)
    await fs.writeFile(outputFile, buffer);
    if (wordTimestamps.length > 0) {
      await fs.writeFile(wordsSidecar, JSON.stringify(wordTimestamps, null, 2));
    }
    
    // Cache for future runs
    const cachedWavPath = await ttsCache.set({ text: spokenText, voice, speed }, buffer);
    if (cachedWavPath && wordTimestamps.length > 0) {
      await fs.writeFile(`${cachedWavPath}.words.json`, JSON.stringify(wordTimestamps, null, 2)).catch(() => {});
    }

    console.log(`🔊 Voiceover saved successfully (${(buffer.length / 1024).toFixed(1)} KB) -> ${outputFile}`);

    return { filePath: outputFile, wavPath: wavFile, words: wordTimestamps, wordsFile: wordTimestamps.length > 0 ? wordsSidecar : null, success: true, cached: false };
  } catch (error) {
    console.error('❌ Kokoro TTS error:', error.message);
    throw error;
  }
}
