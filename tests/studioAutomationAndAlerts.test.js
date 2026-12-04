import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

import { ChannelProfileSchema } from '../src/models/channel.schema.js';
import { CreateVideoRequestSchema } from '../src/server/videoApiSchemas.js';
import { ChannelStore } from '../src/server/channelStore.js';
import { ChannelScheduler, findNextPublishSlot } from '../src/server/channelScheduler.js';
import { createChannelApiRouter } from '../src/server/channelApiRouter.js';
import { createVideoApiRouter, videoApiErrorHandler } from '../src/server/videoApiRouter.js';
import { FileJobStore } from '../src/server/fileJobStore.js';
import { VideoJobService, isAutomaticallyRetryableFailure } from '../src/server/videoJobService.js';
import { buildOwnerAlerts } from '../src/server/alertsService.js';
import { selectOptimalPackaging } from '../src/services/youtubeGrowthService.js';
import { YouTubePublisherService } from '../src/services/youtubePublisherService.js';
import { releaseRelevanceModels } from '../src/services/relevance.js';
import { releaseRunBundle } from '../src/tools/preview.js';
import { runRenderQc } from '../src/qc/renderQc.js';
import { StudioSettingsStore } from '../src/server/studioSettingsStore.js';
import { generateThumbnailHeroImage } from '../src/services/thumbnailImageService.js';
import { normalizeSelectedVoice, resolveProductionProfile } from '../src/config/videoBrief.js';
import { formatKokoroSpeechInput, normalizeTextForTts, splitTtsText } from '../src/services/ttsService.js';
import { simplifyComplexHindiProse } from '../src/audio/ttsTextNormalizer.js';
import { normalizeToken, tokenizeScript, estimateTimingFromSegments, buildCaptionChunks } from '../src/services/alignmentService.js';
import { resolveWhisperPolicy } from '../src/services/audioAnalysisService.js';
import { deterministicCompress, narrationCompletenessIssues, normalizePlan, validateContentQuality } from '../src/services/aiDirectorService.js';
import { conciseThumbnailText, scoreHookQuality } from '../src/services/creativeQuality.js';
import { classifyMeditationPause } from '../src/audio/meditationPacer.js';
import { isMeditationNarration, resolveNarrationProfile } from '../src/audio/narrationProfile.js';
import { buildVideoHashtags } from '../src/services/thumbnailGenerator.js';
import { brainstormGrowthIdeas } from '../src/services/youtubeGrowthService.js';
import { chooseTransitions, directSolvedShotTransitions } from '../src/pipeline/timeline.js';
import { planCrossfadeVideoLoop } from '../src/remotion/engine/crossfadeLoopPlan.js';

const makeChannel = (overrides = {}) => ChannelProfileSchema.parse({
  id: 'auto-lab',
  name: 'Auto Lab',
  niche: 'practical science',
  targetAudience: 'curious adults',
  contentPillars: ['physics', 'space'],
  productionDefaults: {},
  automation: {},
  youtube: {},
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

test('selectOptimalPackaging selects highest-scoring non-fatigued title and thumbnail winners', () => {
  const idea = {
    title: 'An Overview of Physics',
    titleScore: 30,
    thumbnailConcept: 'Weak static chart',
    titleCandidates: [
      { text: 'An Overview of Physics', angle: 'overused', score: 30, selected: true },
      { text: 'Why Physics Breaks Everyday Logic', angle: 'contrarian', score: 88, selected: false },
    ],
    thumbnailCandidates: [
      { concept: 'Plain textbook page', variant: 'minimal_symbol', overlayText: 'MANY WORDS HERE TOO LONG', selected: true },
      { concept: 'High contrast floating magnet experiment', variant: 'object_closeup', overlayText: 'WHY?', selected: false },
    ],
    packagingExperiment: { titleAngle: 'overused', hookVariant: 'curiosity', thumbnailVariant: 'minimal_symbol', hypothesis: 'Test' },
  };
  const recentIdeas = Array.from({ length: 4 }, () => ({ packagingExperiment: { titleAngle: 'overused', thumbnailVariant: 'minimal_symbol' } }));
  const updated = selectOptimalPackaging(idea, {
    performanceSummary: { guidance: { reliableComparisons: { titleAngles: 'contrarian', thumbnailVariants: 'object_closeup' } } },
    recentIdeas,
  });
  assert.equal(updated.title, 'Why Physics Breaks Everyday Logic');
  assert.equal(updated.titleCandidates[1].selected, true);
  assert.equal(updated.titleCandidates[0].selected, false);
  assert.equal(updated.thumbnailConcept, 'High contrast floating magnet experiment');
  assert.equal(updated.thumbnailCandidates[1].selected, true);
});

test('findNextPublishSlot picks the next open future slot skipping occupied slots', () => {
  const from = new Date('2026-11-27T10:00:00.000Z');
  const first = findNextPublishSlot({
    expression: '0 12 * * *',
    timeZone: 'UTC',
    from,
    minLeadMinutes: 60,
    occupiedIsoDates: [],
  });
  assert.equal(first, '2026-11-27T12:00:00.000Z');
  const second = findNextPublishSlot({
    expression: '0 12 * * *',
    timeZone: 'UTC',
    from,
    minLeadMinutes: 60,
    occupiedIsoDates: ['2026-11-27T12:00:00.000Z'],
  });
  assert.equal(second, '2026-11-28T12:00:00.000Z');
});

test('billing and auth errors fail closed as non-retryable even without originalError', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vf-billing-fail-'));
  test.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new VideoJobService({
    store: new FileJobStore(path.join(root, 'store')),
    rendersDir: path.join(root, 'renders'),
    generator: async () => {
      throw new Error('Replicate API credit balance ran out (HTTP 402): Add credits on replicate.com');
    },
  });
  await service.init();
  const created = await service.create('acct-a', CreateVideoRequestSchema.parse({
    prompt: 'Explain dark energy cleanly',
    output: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 60 },
  }));
  for (let i = 0; i < 40; i++) {
    const job = await service.get('acct-a', created.job.id);
    if (job.status === 'failed') {
      assert.equal(job.error.code, 'PROVIDER_CREDITS_EXHAUSTED');
      assert.match(job.error.message, /Replicate credits exhausted/i);
      assert.equal(isAutomaticallyRetryableFailure(job.error), false);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail('Expected job to reach failed status');
});

test('automatic scheduler assigns calendar publishAt slot and replenishes backlog', async () => {
  const ch = makeChannel({
    automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 12 * * *', timezone: 'UTC' },
  });
  const savedIdeas = [];
  let brainstormed = 0;
  let producedId = null;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: ch }],
    listIdeas: async () => [{ id: 'idea-1', channelId: ch.id, status: 'approved', compositeScore: 35, publishAt: null }],
    putChannel: async () => {},
    putIdea: async (_owner, idea) => { savedIdeas.push(idea); },
  };
  const director = {
    produce: async (_owner, _ch, ideaId) => { producedId = ideaId; },
    brainstorm: async () => { brainstormed += 1; return []; },
  };
  const scheduler = new ChannelScheduler({ store, director, videoService: {} });
  await scheduler.tick(new Date('2026-11-27T12:00:00.000Z'));
  assert.equal(producedId, 'idea-1');
  assert.equal(savedIdeas[0].publishAt, '2026-11-28T12:00:00.000Z');
  assert.equal(brainstormed, 1);
});

test('bulk video delete purges files, DB jobs, and unlinks ideas', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vf-bulk-delete-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const rendersDir = path.join(root, 'renders');
  const channelStore = new ChannelStore({ rootDir: path.join(root, 'channels') });
  await channelStore.init();
  await channelStore.putChannel('acct-a', makeChannel());
  const nowIso = new Date().toISOString();
  await channelStore.putIdea('acct-a', {
    id: 'idea-linked', channelId: 'auto-lab', title: 'Linked Video Idea', hookFormula: 'information_gap',
    spokenHook: 'One overlooked detail explains this.', narrativeArc: 'Open the gap, show evidence, resolve clearly.',
    contentPillar: 'physics', retentionScore: 80, titleScore: 80, status: 'ready', videoId: 'vid_del_1',
    createdAt: nowIso, updatedAt: nowIso,
  });

  const jobStore = new FileJobStore(path.join(root, 'jobs'));
  await jobStore.init();
  for (const id of ['vid_del_1', 'vid_del_2']) {
    const runDir = path.join(rendersDir, 'runs', id);
    await fs.mkdir(runDir, { recursive: true });
    await fs.writeFile(path.join(runDir, 'plan.json'), '{}');
    await fs.writeFile(path.join(rendersDir, `${id}-landscape.mp4`), 'video');
    await jobStore.putJob({ id, ownerId: 'acct-a', status: 'completed', stage: 'completed', progress: 100, createdAt: nowIso, updatedAt: nowIso, result: { outputPath: path.join(rendersDir, `${id}-landscape.mp4`) } });
  }

  const service = new VideoJobService({
    store: jobStore,
    rendersDir,
    onVideoDeleted: (job) => channelStore.unlinkDeletedVideo(job.ownerId, job.id),
  });
  await service.init();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.ownerId = 'acct-a'; next(); });
  app.use('/v1', createVideoApiRouter({ service }));
  app.use(videoApiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));

  const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/videos/bulk-delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: ['vid_del_1', 'vid_del_2'] }),
  });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.requested, 2);
  assert.equal(body.operations.length, 2);

  for (let i = 0; i < 40; i++) {
    const j1 = await jobStore.getJob('vid_del_1');
    const j2 = await jobStore.getJob('vid_del_2');
    if (!j1 && !j2) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(await jobStore.getJob('vid_del_1'), null);
  assert.equal(await jobStore.getJob('vid_del_2'), null);
  await assert.rejects(fs.access(path.join(rendersDir, `${'vid_del_1'}-landscape.mp4`)));
  const updatedIdea = await channelStore.getIdea('acct-a', 'idea-linked');
  assert.equal(updatedIdea.videoId, null);
  assert.equal(updatedIdea.status, 'draft');
});

test('alerts service and calendar router expose aggregated diagnostics and YouTube account chooser', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vf-alerts-calendar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root });
  await store.init();
  await store.putChannel('acct-a', makeChannel({
    automation: { enabled: true, lastError: 'Schedule failed once', consecutiveFailures: 3 },
  }));
  const nowIso = new Date().toISOString();
  await store.putIdea('acct-a', {
    id: 'idea-cal-1', channelId: 'auto-lab', title: 'Scheduled Science Video', hookFormula: 'information_gap',
    spokenHook: 'Wait until you see this.', narrativeArc: 'Explain mechanism with clear evidence and conclusion.',
    contentPillar: 'physics', retentionScore: 84, titleScore: 82, status: 'ready', videoId: 'vid_ready_1',
    publishAt: '2026-12-01T12:00:00.000Z', createdAt: nowIso, updatedAt: nowIso,
  });

  const alerts = await buildOwnerAlerts({
    ownerId: 'acct-a',
    channelStore: store,
    videoService: {
      listPage: async () => ({
        videos: [{ id: 'vid_fail_1', channelId: 'auto-lab', status: 'failed', stage: 'assets', error: { code: 'PROVIDER_CREDITS_EXHAUSTED', message: 'Replicate credits exhausted' }, createdAt: nowIso }],
      }),
      summary: async () => ({ storageBytes: 1024 }),
    },
    readiness: { storage: { healthy: true }, queue: { healthy: true, workerCount: 1 } },
    preflight: { required: { tts: { healthy: true } } },
  });
  assert.equal(alerts.counts.critical, 2);
  assert.equal(alerts.alerts[0].severity, 'critical');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.ownerId = 'acct-a'; next(); });
  app.use('/v1', createChannelApiRouter({
    store,
    director: {},
    videoService: { get: async () => ({ id: 'vid_ready_1', status: 'completed', progress: 100 }) },
    publishingEnabled: false,
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const calRes = await fetch(`http://127.0.0.1:${server.address().port}/v1/calendar`);
  assert.equal(calRes.status, 200);
  const calBody = await calRes.json();
  assert.equal(calBody.items.length, 1);
  assert.equal(calBody.items[0].channelName, 'Auto Lab');
  assert.equal(calBody.items[0].video.status, 'completed');

  const publisher = new YouTubePublisherService({
    store,
    videoService: {},
    env: {
      YOUTUBE_CLIENT_ID: 'cid',
      YOUTUBE_CLIENT_SECRET: 'csec',
      YOUTUBE_REDIRECT_URI: 'https://video.example.com/oauth/youtube/callback',
      YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(40),
      YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(40),
    },
  });
  const authUrl = new URL(await publisher.authorizationUrl('acct-a', 'auto-lab'));
  assert.equal(authUrl.searchParams.get('prompt'), 'consent select_account');
  await releaseRelevanceModels();

  const bundleRunDir = path.join(root, 'run-bundle-test');
  await fs.mkdir(path.join(bundleRunDir, 'remotion-bundle', 'public'), { recursive: true });
  await fs.writeFile(path.join(bundleRunDir, 'remotion-bundle', 'index.html'), '<html></html>');
  await releaseRunBundle(bundleRunDir);
  await assert.rejects(fs.access(path.join(bundleRunDir, 'remotion-bundle')));

  const missingRenderQc = await runRenderQc(path.join(root, 'does-not-exist.mp4'), {
    fps: 30, width: 1920, height: 1080, durationInFrames: 90, motionPlans: {
      m1: { durationInFrames: 90, tracks: [{ property: 'cameraScale', from: 1, to: 1.04 }] },
    }, clips: [{
      from: 0, shots: [{ id: 'shot_1', from: 0, durationInFrames: 90, motionPlanId: 'm1', asset: { type: 'image', src: 'a.jpg' } }],
    }],
  }).catch(() => null);
  assert.equal(missingRenderQc, null);
});

test('thumbnail settings persist per owner and Ideogram falls back to FLUX when credits run out', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vf-thumb-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const settingsStore = new StudioSettingsStore({ file: path.join(root, 'studio_settings.json'), connectionString: null });
  await settingsStore.init();
  const initial = await settingsStore.get('acct-a');
  assert.equal(initial.thumbnail.provider, 'ideogram');
  assert.equal(initial.thumbnail.model, 'p-image-ideogram');
  assert.equal(initial.thumbnail.fallbackToFlux, true);

  const updated = await settingsStore.update('acct-a', {
    thumbnail: { provider: 'ideogram', model: 'ideogram-4-5', quality: 'high', fallbackToFlux: true, fallbackModel: 'black-forest-labs/flux-dev' },
  });
  assert.equal(updated.thumbnail.model, 'ideogram-4-5');
  assert.equal((await settingsStore.get('acct-a')).thumbnail.fallbackModel, 'black-forest-labs/flux-dev');

  const sourcePng = path.join(root, 'mock-flux.png');
  await fs.writeFile(sourcePng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
  const runDir = path.join(root, 'run');
  await fs.mkdir(runDir, { recursive: true });

  let fluxCalledModel = null;
  const result = await generateThumbnailHeroImage({
    concept: { overlayText: 'STOP THIS TRAP', mainSubject: 'Person staring at chess clock', layout: 'text_left_subject_right', strategicBrief: 'Dramatic chess clock moment' },
    title: 'Why You Sabotage Good Things',
    topic: 'self sabotage psychology',
    niche: 'psychology',
    runDir,
    thumbnailSettings: updated.thumbnail,
    generateIdeogram: async () => {
      throw new Error('Ideogram API credit balance ran out (HTTP 402): Add credits at https://ideogram.ai/manage-api to resume generation.');
    },
    generateFlux: async ({ model }) => {
      fluxCalledModel = model;
      return { localPath: sourcePng, model, provider: 'replicate' };
    },
  });

  assert.equal(fluxCalledModel, 'black-forest-labs/flux-dev');
  assert.equal(result.provider, 'replicate');
  assert.equal(result.fallbackUsed, true);
  assert.ok(result.dataUrl.startsWith('data:image/png;base64,'));

  let passedThumbSettings = null;
  const service = new VideoJobService({
    store: new FileJobStore(path.join(root, 'jobs')),
    rendersDir: path.join(root, 'renders'),
    settingsStore,
    generator: async ({ thumbnailSettings }) => {
      passedThumbSettings = thumbnailSettings;
      return { outputPath: sourcePng, outputFilename: 'out.mp4', durationSeconds: 30, title: 'T', runDir };
    },
  });
  await service.init();
  const created = await service.create('acct-a', CreateVideoRequestSchema.parse({
    prompt: 'Test thumbnail settings forwarding cleanly',
    output: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 30 },
  }));
  for (let i = 0; i < 40; i++) {
    const job = await service.get('acct-a', created.job.id);
    if (job.status === 'completed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(passedThumbSettings?.model, 'ideogram-4-5');
  assert.equal(passedThumbSettings?.fallbackToFlux, true);
});

test('Hindi pipeline support preserves Devanagari scripts, voices, alignment, and English visuals cleanly', async () => {
  assert.equal(normalizeSelectedVoice('auto', 'documentary', { language: 'hi' }), 'hm_omega');
  assert.equal(normalizeSelectedVoice('hf_alpha', 'explainer', { language: 'hi' }), 'hf_alpha');
  assert.equal(normalizeSelectedVoice('af_bella', 'explainer', { language: 'hi' }), 'hf_beta');
  assert.equal(normalizeSelectedVoice('af_bella', 'explainer', { language: 'en' }), 'af_bella');

  const hiProfile = resolveProductionProfile({
    topic: 'नींद क्यों खराब होती है',
    channelProfile: { language: 'hi', contentType: 'psychology', voice: 'auto' },
  });
  assert.equal(hiProfile.language, 'hi');
  assert.equal(hiProfile.voice, 'hf_beta');

  assert.equal(normalizeTextForTts('यह 25% बदलाव $10 में हुआ।', { language: 'hi' }), 'यह 25 प्रतिशत बदलाव 10 डॉलर में हुआ।');
  assert.deepEqual(splitTtsText('पहला वाक्य यहाँ खत्म होता है। दूसरा वाक्य यहाँ शुरू होता है।', 40), [
    'पहला वाक्य यहाँ खत्म होता है।',
    'दूसरा वाक्य यहाँ शुरू होता है।',
  ]);

  assert.deepEqual(normalizeToken('हिन्दी।'), ['हिन्दी']);
  const tokens = tokenizeScript('दिमाग ऐसे काम करता है। ध्यान से समझें।');
  assert.equal(tokens[4].endsSentence, true);
  assert.equal(tokens.at(-1).endsSentence, true);

  const whisperPolicy = resolveWhisperPolicy(30, { WHISPER_ENABLED: 'auto', WHISPER_MODEL: 'Xenova/whisper-base.en' }, { language: 'hi' });
  assert.equal(whisperPolicy.useWhisper, false);

  const issues = narrationCompletenessIssues([{ narration: 'असली कारण आपके सामने है।' }]);
  assert.equal(issues.length, 0);
  const normalizedPlan = normalizePlan({
    title: 'सफलता का असली सच',
    style: 'minimal_premium',
    scenes: [{ kind: 'subject', narration: 'यह आदत चुपचाप समय बर्बाद करती है।', visual: 'Close up clock in dim studio' }],
  });
  assert.equal(normalizedPlan.scenes[0].narration, 'यह आदत चुपचाप समय बर्बाद करती है।');

  assert.equal(conciseThumbnailText('असली सच जानिए'), 'असली सच जानिए');
  const tags = buildVideoHashtags({ title: 'दिमाग का रहस्य', primaryKeyword: 'मनोविज्ञान' });
  assert.ok(tags.some((t) => /मनोविज्ञान|दिमाग/.test(t)));

  const hiChannel = makeChannel({ language: 'hi', niche: 'मनोविज्ञान', contentPillars: ['आदतें', 'नींद'] });
  const hiIdeas = await brainstormGrowthIdeas(hiChannel, { count: 2, useAi: false });
  assert.equal(hiIdeas.length, 2);
  assert.match(hiIdeas[0].title, /[\u0900-\u097F]/);
  assert.match(hiIdeas[0].thumbnailConcept, /[a-zA-Z]/);

  // Hindi pronunciation normalization: decimals, em-dash pauses, Devanagari hyphens, and English loanwords
  assert.equal(
    normalizeTextForTts('सेल्फ-अवेयरनेस और motivation 7.5 गुना जरूरी है—समझें।', { language: 'hi' }),
    'सेल्फ अवेयरनेस और मोटिवेशन 7 दशमलव 5 गुना जरूरी है, समझें।',
  );
  assert.equal(
    formatKokoroSpeechInput('पहला वाक्य खत्म होता है। दूसरा वाक्य शुरू होता है।', { language: 'hi' }),
    'पहला वाक्य खत्म होता है. दूसरा वाक्य शुरू होता है.',
  );

  // Hindi sentence-safe compression never slices mid-sentence at a comma or manufactures broken fragments
  const hiOverlong = {
    language: 'hi',
    scenes: [
      { id: 's1', purpose: 'hook', importance: 5, narration: 'क्या आप जानते हैं कि बदलाव कैसे शुरू होता है?' },
      { id: 's2', purpose: 'explain', importance: 1, narration: 'पहला वाक्य पूरा यहां खत्म होता है। इमोशनल इंटेलिजेंस की शुरुआत दूसरों से नहीं, बल्कि खुद को समझने से होती है।' },
      { id: 's3', purpose: 'payoff', importance: 5, narration: 'यही आसान रास्ता काम आता है।' },
    ],
  };
  const hiCompressed = deterministicCompress(hiOverlong, 20);
  assert.equal(narrationCompletenessIssues(hiCompressed.scenes).length, 0);
  assert.equal(hiCompressed.script.includes('दूसरों से नहीं.'), false);
  assert.equal(narrationCompletenessIssues([{ narration: 'इमोशनल इंटेलिजेंस की शुरुआत दूसरों से नहीं.' }]).length, 1);

  // Hindi meditation fallback produces pure Devanagari meditation ideas
  const hiMedChannel = makeChannel({
    language: 'hi',
    niche: 'गहरी नींद और शांति के लिए ध्यान',
    contentPillars: ['सांस का अभ्यास'],
    productionDefaults: { contentType: 'meditation', formats: ['landscape'] },
  });
  const hiMedIdeas = await brainstormGrowthIdeas(hiMedChannel, { count: 1, useAi: false });
  assert.match(hiMedIdeas[0].spokenHook, /[\u0900-\u097F]/);
  assert.doesNotMatch(hiMedIdeas[0].spokenHook, /[a-zA-Z]/);

  // Hindi hook scorer recognizes Devanagari tension, stakes, open loop, and flags generic Hindi filler
  const strongHiHook = scoreHookQuality('क्या आप जानते हैं कि आपकी एक छोटी गलती दिमाग और नींद पर कितना बड़ा असर डालती है?', { topic: 'नींद और दिमाग' });
  const weakHiHook = scoreHookQuality('आज के इस वीडियो में हम बात करेंगे।', { topic: 'नींद और दिमाग' });
  assert.ok(strongHiHook.score >= 75, `expected strong Hindi hook >= 75, got ${strongHiHook.score}`);
  assert.ok(weakHiHook.score < 40, `expected weak Hindi hook < 40, got ${weakHiHook.score}`);

  // Hindi meditation cue detection & semantic breath pauses
  assert.equal(isMeditationNarration({ topic: 'गहरी नींद के लिए ध्यान' }), true);
  assert.equal(classifyMeditationPause('अब धीरे से गहरी सांस अंदर लें।'), 'BREATH_IN');
  assert.equal(classifyMeditationPause('अपने कंधों को पूरी तरह ढीला छोड़ दें।'), 'BODY_SCAN');

  // Segment-timed alignment locks each sentence's words into its real spoken window without long-form drift
  const segScript = tokenizeScript('पहला छोटा वाक्य। यह आत्म-विनाश नहीं, दूसरा वाक्य यहाँ आता है।');
  const segWords = estimateTimingFromSegments(segScript, [
    { text: 'पहला छोटा वाक्य।', startSec: 0, speechStartSec: 0.1, speechEndSec: 1.4, endSec: 1.5 },
    { text: 'यह आत्म विनाश नहीं, दूसरा वाक्य यहाँ आता है।', startSec: 1.62, speechStartSec: 1.7, speechEndSec: 4.9, endSec: 5.0 },
  ], 5.5);
  assert.ok(segWords[0].start >= 0.09 && segWords[2].end <= 1.5);
  assert.ok(segWords[3].start >= 1.69 && segWords.at(-1).end <= 4.95);

  // Hindi caption chunking never leaves a lonely 1-word "हैं।" trailing chunk after a full clause
  const hiChunkScript = tokenizeScript('तो हम ही उसे खराब कर देते हैं।');
  hiChunkScript.forEach((w, idx) => {
    w.start = idx * 0.25;
    w.end = idx * 0.25 + 0.22;
  });
  const hiChunks = buildCaptionChunks(hiChunkScript, 30, { maxWords: 7, maxChars: 42 });
  assert.equal(hiChunks.length, 1);
  assert.equal(hiChunks[0].words.at(-1).text, 'हैं।');

  // Single-sentence Hindi deterministic compression strips optional discourse lead-in filler safely
  const singleSentenceHindi = {
    language: 'hi',
    scenes: [
      { id: 's1', purpose: 'hook', importance: 5, narration: 'क्या आप यह बात जानते हैं?' },
      { id: 's2', purpose: 'explain', importance: 2, narration: 'लेकिन सबसे बड़ी बात यह है कि आपकी अपनी हालत ही तय करती है कि आप दूसरों को कैसे देखते हैं।' },
      { id: 's3', purpose: 'payoff', importance: 5, narration: 'अपनी हालत शांत रखें।' },
    ],
  };
  const trimmedHindi = deterministicCompress(singleSentenceHindi, 20);
  assert.equal(narrationCompletenessIssues(trimmedHindi.scenes).length, 0);
  assert.equal(trimmedHindi.scenes[1].narration.startsWith('आपकी अपनी हालत'), true);

  // Hindi landscape profile uses calibrated faster particle word rate & detects filler across later scenes
  const hiNarrationProfile = resolveNarrationProfile({ contentType: 'psychology', format: 'landscape', language: 'hi' });
  assert.ok(hiNarrationProfile.speechRateWps >= 2.55);
  assert.equal(hiNarrationProfile.speed, 0.94);

  // Everyday Hindi simplification removes academic Sanskritized words cleanly
  assert.equal(
    simplifyComplexHindiProse('संज्ञानात्मक पूर्वाग्रह से पैसों की हानि होती है।'),
    'दिमाग का भ्रम से पैसे का नुकसान होता है।',
  );
  assert.match(normalizeTextForTts('cognitive biases और जागरूकता', { language: 'hi' }), /दिमाग के भ्रम और सही समझ/);

  const laterFillerQc = validateContentQuality({
    scenes: [
      { id: 's1', narration: 'क्या आप काम टालते हैं क्योंकि अंदर एक डर छुपा होता है?' },
      { id: 's2', narration: 'इस वीडियो में हम जानेंगे कि यह डर कैसे काम करता है।' },
    ],
  });
  assert.ok(laterFillerQc.issues.some((i) => i.type === 'generic_filler_narration'));
});

test('transitions keep scene boundaries synchronized and short videos crossfade smoothly across seams', () => {
  const scenes = Array.from({ length: 6 }, (_, i) => ({
    id: `med_${i}`, purpose: 'context', tone: 'reflective', intensity: 2,
    storyboardShots: [{ id: `s_${i}`, visualConcept: `calm ${i}` }],
  }));
  const sharedAssets = {
    med_0: { primary: { src: 'a.mp4' } },
    med_1: { primary: { src: 'a.mp4' } },
    med_2: { primary: { src: 'b.mp4' } },
  };
  const chosen = chooseTransitions(
    { scenes }, scenes.map(() => ({ family: 'image' })), { transitions: { perMinute: 3 } },
    30, 1800, { useMediaEditorial: true }, { contentType: 'meditation' }, sharedAssets,
  );
  assert.equal(chosen[1], 'cut');

  const shotA = { id: 's1', storyboardShotId: 's1', sceneId: 'med_0', asset: { type: 'video', src: 'a.mp4' }, enter: { type: 'cut', frames: 0 }, exit: { type: 'cut', frames: 0 }, durationInFrames: 240, from: 0 };
  const shotB = { id: 's2', storyboardShotId: 's2', sceneId: 'med_1', asset: { type: 'video', src: 'a.mp4' }, enter: { type: 'dissolve', frames: 24 }, exit: { type: 'cut', frames: 0 }, durationInFrames: 240, from: 0 };
  const clips = [
    { id: 'c01', enter: { type: 'cut', frames: 0 }, exit: { type: 'dissolve', frames: 24 }, shots: [shotA] },
    { id: 'c02', enter: { type: 'dissolve', frames: 24 }, exit: { type: 'cut', frames: 0 }, transitionPolicy: 'SHORT_DISSOLVE', shots: [shotB] },
  ];
  directSolvedShotTransitions({ clips, scenes: [scenes[0], scenes[1]], fps: 30, productionProfile: { contentType: 'meditation' } });
  assert.deepEqual(clips[0].exit, clips[1].enter);
  assert.deepEqual(shotA.exit, shotB.enter);

  const slowedSinglePass = planCrossfadeVideoLoop({
    fps: 30,
    sourceDurationFrames: 330,
    totalFrames: 450,
    playbackRate: 0.72,
    seamFrames: 28,
  });
  assert.equal(slowedSinglePass.needsLoop, false);

  const crossfadePlan = planCrossfadeVideoLoop({
    fps: 30,
    sourceDurationFrames: 240,
    totalFrames: 600,
    playbackRate: 0.68,
    seamFrames: 28,
  });
  assert.equal(crossfadePlan.needsLoop, true);
  assert.ok(crossfadePlan.iterations.length >= 2);
  assert.equal(crossfadePlan.iterations[0].fadeInFrames, 0);
  assert.equal(crossfadePlan.iterations[1].fadeInFrames, 28);
  assert.ok(crossfadePlan.iterations[1].from < crossfadePlan.iterations[0].durationInFrames);
});
