import assert from 'node:assert/strict';
import test from 'node:test';
import wavefile from 'wavefile';
import {
  isRetryableTtsError,
  requestKokoroCaptionedOrSpeech,
  requestKokoroSpeech,
  resolveKokoroCaptionedUrl,
} from '../src/services/ttsService.js';

test('Kokoro retries transient Docker DNS failures and returns the recovered response', async () => {
  let calls = 0;
  const response = await requestKokoroSpeech({
    url: 'http://kokoro:8880/v1/audio/speech',
    payload: { input: 'test' },
    timeoutMs: 1000,
    attempts: 3,
    retryBaseDelayMs: 1,
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    },
  });
  assert.equal(calls, 3);
  assert.equal(response.status, 200);
});

test('Kokoro exposes an audio-resumable failure after bounded connection retries', async () => {
  await assert.rejects(
    requestKokoroSpeech({
      url: 'http://kokoro:8880/v1/audio/speech',
      payload: { input: 'test' },
      timeoutMs: 1000,
      attempts: 2,
      retryBaseDelayMs: 1,
      fetchImpl: async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      },
    }),
    (error) => error.code === 'TTS_UNAVAILABLE' && error.resumeFrom === 'audio' && error.retryable === true
  );
});

test('Kokoro does not retry permanent client errors', async () => {
  let calls = 0;
  await assert.rejects(
    requestKokoroSpeech({
      url: 'http://kokoro:8880/v1/audio/speech',
      payload: { input: 'test' },
      timeoutMs: 1000,
      attempts: 5,
      retryBaseDelayMs: 1,
      fetchImpl: async () => {
        calls += 1;
        return new Response('bad voice', { status: 400, statusText: 'Bad Request' });
      },
    }),
    /HTTP 400/
  );
  assert.equal(calls, 1);
  assert.equal(isRetryableTtsError({ status: 400 }), false);
});

test('Kokoro captioned speech parses native word timestamps and falls back to /v1/audio/speech cleanly', async () => {
  assert.equal(resolveKokoroCaptionedUrl('http://kokoro:8880/v1/audio/speech'), 'http://kokoro:8880/dev/captioned_speech');

  const wav = new wavefile.WaveFile();
  wav.fromScratch(1, 24000, '16', new Int16Array(24000));
  const rawWavBuf = Buffer.from(wav.toBuffer());

  const captionedResult = await requestKokoroCaptionedOrSpeech({
    url: 'http://kokoro:8880/v1/audio/speech',
    payload: { input: 'hello world' },
    timeoutMs: 1000,
    fetchImpl: async (reqUrl) => {
      assert.match(reqUrl, /\/dev\/captioned_speech$/);
      return new Response(JSON.stringify({
        audio: rawWavBuf.toString('base64'),
        timestamps: [
          { word: 'hello', start_time: 0.05, end_time: 0.35 },
          { word: 'world', start_time: 0.40, end_time: 0.85 },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(captionedResult.captioned, true);
  assert.equal(captionedResult.wordTimestamps.length, 2);
  assert.equal(captionedResult.wordTimestamps[1].text, 'world');

  const fallbackUrls = [];
  const fallbackResult = await requestKokoroCaptionedOrSpeech({
    url: 'http://kokoro:8880/v1/audio/speech',
    payload: { input: 'hello world' },
    timeoutMs: 1000,
    fetchImpl: async (reqUrl) => {
      fallbackUrls.push(reqUrl);
      if (reqUrl.endsWith('/dev/captioned_speech')) {
        return new Response('Not Found', { status: 404, statusText: 'Not Found' });
      }
      return new Response(rawWavBuf, { status: 200 });
    },
  });
  assert.equal(fallbackResult.captioned, false);
  assert.equal(fallbackResult.wordTimestamps.length, 0);
  assert.deepEqual(fallbackUrls, [
    'http://kokoro:8880/dev/captioned_speech',
    'http://kokoro:8880/v1/audio/speech',
  ]);
});
