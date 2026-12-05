import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { ChannelPatchSchema, ChannelProfileSchema, publicChannel } from '../src/models/channel.schema.js';
import { ChannelStore } from '../src/server/channelStore.js';
import { parseCron, isCronDue, findDueCronSlot, ChannelScheduler } from '../src/server/channelScheduler.js';
import { evaluateTitleCandidates, brainstormGrowthIdeas, calculateOpportunityScore, calculatePerformanceEvidence, HOOK_FORMULAS, rankGrowthIdeas, scoreTitle, summarizeChannelPerformance } from '../src/services/youtubeGrowthService.js';
import { exportSrt, exportVtt } from '../src/pipeline/timeline.js';
import { ChannelDirectorService } from '../src/services/channelDirectorService.js';
import { YouTubePublisherService } from '../src/services/youtubePublisherService.js';
import { createChannelApiRouter } from '../src/server/channelApiRouter.js';
import { videoApiErrorHandler } from '../src/server/videoApiRouter.js';
import { importYouTubeAnalyticsCsv, parseCsv } from '../src/services/youtubeAnalyticsImportService.js';
import { generateVideoPackage } from '../src/services/thumbnailGenerator.js';
import { rebalancePortfolioStrategies, preferredFormatForDay } from '../src/services/channelStrategyPlanner.js';
import { generateSeoPackage, getGenreDirectingInstructions } from '../src/services/aiDirectorService.js';
import { CreateVideoRequestSchema } from '../src/server/videoApiSchemas.js';
import { calculateDurationBudget } from '../src/storyboard/durationBudget.js';
import { configureMediaBankDirectory, recordMediaInBank } from '../src/services/mediaBank.js';
import { searchImageBank } from '../src/services/imageBank.js';
import { localAssetProvider } from '../src/assets/providerRegistry.js';

const channel = (overrides = {}) => ChannelProfileSchema.parse({
  id: 'science-lab', name: 'Science Lab', niche: 'practical science', targetAudience: 'curious adults',
  audiencePainPoints: ['confusing explanations'], contentPillars: ['space', 'physics'],
  productionDefaults: {}, automation: {}, youtube: {},
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...overrides,
});

test('growth ideas are ranked by opportunity quality rather than recency or model order', () => {
  const ranked = rankGrowthIdeas([
    { id: 'newest-low', compositeScore: 18, retentionScore: 90, titleScore: 90, urgency: 'trending' },
    { id: 'best', compositeScore: 37, retentionScore: 82, titleScore: 80, urgency: 'evergreen' },
    { id: 'tie-break', compositeScore: 37, retentionScore: 79, titleScore: 99, urgency: 'trending' },
  ]);
  assert.deepEqual(ranked.map((idea) => idea.id), ['best', 'tie-break', 'newest-low']);
});

test('opportunity score is a deterministic sum of inspectable factors', () => {
  const breakdown = calculateOpportunityScore({
    idea: {
      searchVolumeTier: 'high', trendDirection: 'rising', competition: 'medium',
      durationSeconds: 240, contentPillar: 'physics', primaryKeyword: 'physics experiments',
    },
    titleScore: 80, retentionScore: 90, channel: channel(),
  });
  assert.deepEqual(breakdown, { demand: 10, clickPotential: 9, nicheFit: 8, feasibility: 9, total: 36 });
});

test('reliable first-party comparisons provide only a bounded idea-ranking tie breaker', () => {
  const reliable = (score) => ({ confidence: 'reliable', weightedCtr: score, weightedAverageViewedPercentage: score * 5, subscribersPerThousandViews: score });
  const summary = {
    formats: { shorts: reliable(8), landscape: reliable(4) },
    pillars: { physics: reliable(9), space: reliable(5) },
    hookFormulas: { information_gap: reliable(7), myth_buster: reliable(3) },
  };
  const evidence = calculatePerformanceEvidence({ format: 'shorts', contentPillar: 'physics', hookFormula: 'information_gap' }, summary);
  assert.equal(evidence.score, 3); assert.match(evidence.reason, /reliable within-channel comparison/);
  const ranked = rankGrowthIdeas([
    { id: 'control', compositeScore: 30, performanceEvidenceScore: 0, retentionScore: 80, titleScore: 80 },
    { id: 'supported', compositeScore: 30, performanceEvidenceScore: 3, retentionScore: 80, titleScore: 80 },
    { id: 'better-opportunity', compositeScore: 31, performanceEvidenceScore: 0, retentionScore: 70, titleScore: 70 },
  ]);
  assert.deepEqual(ranked.map((idea) => idea.id), ['better-opportunity', 'supported', 'control']);
});

test('channel contracts apply safe manual/private automation defaults and hide token ciphertext', () => {
  const parsed = channel({
    youtube: { connected: true, tokenCiphertext: 'secret' },
    productionDefaults: {
      imageSource: 'ai',
      imageModel: 'p-image-ideogram',
      imageQuality: 'high',
      supportedContentTypes: ['explainer', 'documentary'],
    },
  });
  assert.equal(parsed.automation.enabled, false);
  assert.equal(parsed.automation.approvalMode, 'manual_approval');
  assert.equal(parsed.automation.autoPublish, false);
  assert.equal(parsed.productionDefaults.imageModel, 'p-image-ideogram');
  assert.equal(parsed.productionDefaults.imageQuality, 'high');
  assert.deepEqual(parsed.productionDefaults.supportedContentTypes, ['explainer', 'documentary']);
  assert.deepEqual(parsed.productionDefaults.formats, ['landscape', 'shorts']);
  assert.equal(parsed.productionDefaults.durationMode, 'llm');
  assert.deepEqual(parsed.productionDefaults.durationRanges.shorts, { min: 20, max: 60 });
  assert.equal(publicChannel(parsed).youtube.tokenCiphertext, undefined);
  assert.equal(publicChannel(parsed).youtube.lastAnalyticsSyncAt, null);
});

test('channel patch contract never injects defaults for omitted fields', () => {
  assert.deepEqual(ChannelPatchSchema.parse({ automation: { enabled: true } }), { automation: { enabled: true } });
  assert.deepEqual(ChannelPatchSchema.parse({ productionDefaults: { durationRanges: { shorts: { min: 30 } } } }), {
    productionDefaults: { durationRanges: { shorts: { min: 30 } } },
  });
  assert.deepEqual(ChannelPatchSchema.parse({ productionDefaults: { contentType: 'psychology', supportedContentTypes: ['psychology', 'science'] } }), {
    productionDefaults: { contentType: 'psychology', supportedContentTypes: ['psychology', 'science'] },
  });
});

test('file channel store persists tenant-scoped channels and ideas', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root }); await store.init();
  await store.putChannel('acct-a', channel());
  assert.equal((await store.listChannels('acct-a')).length, 1);
  assert.equal((await store.listChannels('acct-b')).length, 0);
  const timestamp = new Date().toISOString();
  await store.putIdea('acct-a', { id: 'idea-one', channelId: 'science-lab', title: 'The Hidden Truth About Space', hookFormula: 'information_gap', spokenHook: 'One missing detail changes how space works.', narrativeArc: 'Open the question, demonstrate the mechanism, and resolve the practical consequence.', contentPillar: 'space', retentionScore: 88, titleScore: 90, status: 'draft', videoId: null, youtubeVideoId: null, publishAt: null, error: null, createdAt: timestamp, updatedAt: timestamp });
  assert.equal((await store.listIdeas('acct-a', 'science-lab')).length, 1);
  const slot = new Date('2026-11-05T12:00:00.000Z');
  assert.ok(await store.claimSchedule('acct-a', 'science-lab', slot));
  assert.equal(await store.claimSchedule('acct-a', 'science-lab', new Date('2026-11-05T12:00:30.000Z')), null);
  assert.equal(await store.deleteChannel('acct-a', 'science-lab'), true);
  assert.equal((await store.listIdeas('acct-a', 'science-lab')).length, 0);
});

test('growth engine exposes niche-aware formulas, scores titles, and generates unique offline ideas', async () => {
  assert.equal(HOOK_FORMULAS.length, 24);
  assert.ok(scoreTitle('The Hidden Truth About Time') > scoreTitle('An Overview of Time'));
  const ideas = await brainstormGrowthIdeas(channel(), { count: 5, useAi: false });
  assert.equal(ideas.length, 5);
  assert.equal(new Set(ideas.map((item) => item.title)).size, 5);
  assert.ok(ideas.every((item) => item.spokenHook && item.retentionScore >= 1));
  assert.ok(ideas.every((item) => !['present_moment_invitation', 'felt_need_validation', 'guided_outcome'].includes(item.hookFormula)));
  assert.deepEqual(new Set(ideas.map((item) => item.format)), new Set(['landscape', 'shorts']));
  assert.ok(ideas.every((item) => item.durationSeconds >= channel().productionDefaults.durationRanges[item.format].min));
  assert.ok(ideas.every((item) => item.durationSeconds <= channel().productionDefaults.durationRanges[item.format].max));
  assert.ok(ideas.every((item) => item.primaryKeyword && item.thumbnailConcept && item.compositeScore >= 4));
  assert.ok(ideas.every((item) => item.titleCandidates.length >= 3 && item.thumbnailCandidates.length >= 3));
  assert.ok(ideas.every((item) => item.marketEvidence.measuredDemand === false));
  assert.ok(ideas.every((item) => item.trafficStrategy !== 'trending' && item.trendDirection !== 'rising'), 'offline fallback must not fabricate current trends');
  const fullBatch = await brainstormGrowthIdeas(channel({ contentPillars: ['space'] }), { count: 20, useAi: false });
  assert.equal(fullBatch.length, 20, 'a single-pillar channel can still receive the maximum distinct batch');
});

test('meditation channels receive guided practices instead of generic clickbait ideas', async () => {
  const meditation = channel({
    niche: 'guided meditation and mindful breathing',
    audiencePainPoints: ['busy thoughts before sleep', 'stress during the workday'],
    contentPillars: ['sleep meditation', 'mindful breathing', 'body scan'],
    productionDefaults: { contentType: 'meditation' },
  });
  const ideas = await brainstormGrowthIdeas(meditation, { count: 6, useAi: false });
  assert.equal(ideas.length, 6);
  assert.ok(ideas.every((idea) => !/hidden truth|mistake|wrong|trap|warning|myth/i.test(idea.title)));
  assert.ok(ideas.every((idea) => ['present_moment_invitation', 'felt_need_validation', 'guided_outcome'].includes(idea.hookFormula)));
  assert.ok(ideas.every((idea) => /breathe|breath|settle|soften|comfortable|gently|mind|body/i.test(idea.spokenHook)));
  assert.ok(ideas.every((idea) => idea.narrativeArc.includes('silence')));
  assert.ok(ideas.every((idea) => idea.thumbnailCandidates.every((candidate) => !/WHY\?|BEFORE \/ AFTER/.test(candidate.overlayText))));
});

test('a mixed-format science channel is not forced into meditation ideation', async () => {
  const mixed = channel({
    niche: 'practical neuroscience and sleep science',
    contentPillars: ['memory', 'sleep research'],
    productionDefaults: { contentType: 'auto', supportedContentTypes: ['explainer', 'meditation'] },
  });
  const ideas = await brainstormGrowthIdeas(mixed, { count: 4, useAi: false });
  assert.ok(ideas.every((idea) => !['present_moment_invitation', 'felt_need_validation', 'guided_outcome'].includes(idea.hookFormula)));
  assert.ok(ideas.some((idea) => /truth|why|explained|system|question|understand/i.test(idea.title)));
});

test('performance feedback is summarized by format without inventing missing metrics', () => {
  const summary = summarizeChannelPerformance([
    { title: 'Short A', format: 'shorts', durationSeconds: 35, views: 1_000, impressions: 2_000, clickThroughRate: 5, averageViewPercentage: 80, retention30sPercentage: 70, subscribersGained: 10 },
    { title: 'Short B', format: 'shorts', durationSeconds: 45, views: 3_000, impressions: 5_000, clickThroughRate: 7, averageViewPercentage: 60, retention30sPercentage: null, subscribersGained: 5 },
  ]);
  assert.equal(summary.sampleSize, 2);
  assert.equal(summary.formats.shorts.averageCtr, 6);
  assert.equal(summary.formats.shorts.averageViewedPercentage, 70);
  assert.equal(summary.formats.shorts.averageRetention30s, 70);
  assert.equal(summary.formats.shorts.subscribersPerThousandViews, 3.75);
  const deduplicated = summarizeChannelPerformance([
    { videoId: 'vid-one', title: 'Old', format: 'shorts', capturedAt: '2026-01-01T00:00:00.000Z', views: 100, impressions: 1000, clickThroughRate: 2, subscribersGained: 1 },
    { videoId: 'vid-one', title: 'New', format: 'shorts', capturedAt: '2026-01-02T00:00:00.000Z', views: 500, impressions: 2000, clickThroughRate: 5, subscribersGained: 3 },
  ]);
  assert.equal(deduplicated.sampleSize, 1); assert.equal(deduplicated.topVideos[0].title, 'New');
});

test('YouTube Analytics CSV parsing is quoted-field safe, linked to ideas, and idempotent', () => {
  assert.deepEqual(parseCsv('Title,Views\n"Why Space, Matters",1200\n')[1], ['Why Space, Matters', '1200']);
  const csv = [
    'Video ID,Video title,Duration,Published date,Views,Impressions,Impressions click-through rate (%),Average view duration,Average percentage viewed (%),Subscribers gained,Watch time (hours)',
    'yt-123,"Why Space, Matters",0:42,2026-11-01,1200,5000,6.5%,0:31,73.8%,14,10.3',
  ].join('\n');
  const options = {
    channelId: 'science-lab', capturedAt: '2026-11-13T10:00:00.000Z',
    ideas: [{ id: 'idea-space', youtubeVideoId: 'yt-123', title: 'Why Space, Matters' }],
  };
  const firstImport = importYouTubeAnalyticsCsv(csv, options);
  const secondImport = importYouTubeAnalyticsCsv(csv, options);
  const thirdImport = importYouTubeAnalyticsCsv(csv, { ...options, capturedAt: '2026-11-14T10:00:00.000Z' });
  assert.equal(firstImport.errors.length, 0);
  assert.equal(firstImport.snapshots[0].id, secondImport.snapshots[0].id);
  assert.equal(firstImport.snapshots[0].id, thirdImport.snapshots[0].id, 'identical metrics must not duplicate when re-imported later');
  assert.equal(firstImport.snapshots[0].ideaId, 'idea-space');
  assert.equal(firstImport.snapshots[0].format, 'shorts');
  assert.equal(firstImport.snapshots[0].durationSeconds, 42);
  assert.equal(firstImport.snapshots[0].averageViewDurationSeconds, 31);
  assert.equal(firstImport.snapshots[0].averageViewPercentage, 73.8);
  assert.equal(firstImport.snapshots[0].publishedAt, '2026-11-01T00:00:00.000Z');
});

test('performance feedback connects results to content pillars and hook formulas', () => {
  const summary = summarizeChannelPerformance([
    { ideaId: 'idea-space', title: 'Space One', format: 'shorts', views: 1000, clickThroughRate: 6, averageViewPercentage: 70, subscribersGained: 10 },
    { ideaId: 'idea-space-two', title: 'Space Two', format: 'landscape', views: 3000, clickThroughRate: 8, averageViewPercentage: 50, subscribersGained: 20 },
  ], [
    { id: 'idea-space', contentPillar: 'space', hookFormula: 'information_gap' },
    { id: 'idea-space-two', contentPillar: 'space', hookFormula: 'information_gap' },
  ]);
  assert.equal(summary.pillars.space.samples, 2);
  assert.equal(summary.pillars.space.averageCtr, 7);
  assert.equal(summary.hookFormulas.information_gap.averageViewedPercentage, 60);
  assert.equal(summary.hookFormulas.information_gap.subscribersPerThousandViews, 7.5);
});

test('performance baselines weight exposure and label small samples honestly', () => {
  const snapshots = Array.from({ length: 3 }, (_, index) => ({
    ideaId: `idea-${index}`, title: `Video ${index}`, format: 'landscape', views: index === 0 ? 900 : 100,
    impressions: index === 0 ? 9000 : 500, clickThroughRate: index === 0 ? 8 : 2,
    averageViewPercentage: index === 0 ? 60 : 30, subscribersGained: 2,
  }));
  const ideas = snapshots.map((snapshot, index) => ({
    id: snapshot.ideaId, contentPillar: 'physics', hookFormula: 'information_gap',
    packagingExperiment: { titleAngle: index ? 'contrarian' : 'curiosity_gap', hookVariant: 'curiosity', thumbnailVariant: 'object_closeup' },
  }));
  const summary = summarizeChannelPerformance(snapshots, ideas);
  assert.equal(summary.formats.landscape.confidence, 'directional');
  assert.ok(summary.formats.landscape.weightedCtr > summary.formats.landscape.averageCtr);
  assert.equal(summary.experiments.thumbnailVariants.object_closeup.samples, 3);
  assert.equal(summary.experiments.titleAngles.contrarian.samples, 2);
  assert.equal(summary.guidance.evidenceLevel, 'directional');
  assert.ok(summary.guidance.directionalTests.length > 0);
});

test('cron parser supports lists, ranges and steps with timezone-aware due checks', () => {
  assert.deepEqual([...parseCron('*/15 9-10 * * 1,3,5')[0]], [0, 15, 30, 45]);
  const mondayNineUtc = new Date('2026-11-02T09:00:00.000Z');
  assert.equal(isCronDue('0 9 * * 1,3,5', mondayNineUtc, 'UTC'), true);
  assert.equal(isCronDue('0 9 * * 1,3,5', mondayNineUtc, 'UTC', mondayNineUtc.toISOString()), false);
  assert.equal(isCronDue('0 9 1 * 1', mondayNineUtc, 'UTC'), true, 'restricted month-day and week-day use standard OR semantics');
  assert.equal(isCronDue('0 9 * * 7', new Date('2026-11-01T09:00:00.000Z'), 'UTC'), true, '7 is accepted as Sunday');
  assert.equal(findDueCronSlot('0 9 * * *', new Date('2026-11-05T10:30:00.000Z'), 'UTC', '2026-11-04T09:00:00.000Z')?.toISOString(), '2026-11-05T09:00:00.000Z');
  assert.equal(findDueCronSlot('0 9 * * *', new Date('2026-11-05T10:30:00.000Z'), 'UTC', null), null, 'a new channel does not backfill an arbitrary old slot');
});

test('channel director produces an idempotent video request and links the idea', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'director-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const configuredChannel = channel({ productionDefaults: {
    imageSource: 'ai', imageProvider: 'replicate', imageModel: 'black-forest-labs/flux-schnell',
    imageQuality: 'high', imageStyle: 'watercolor', customStylePrompt: 'deep blue ink wash',
    contentType: 'documentary', voice: 'af_heart', music: 'auto', subtitles: false,
  } });
  const store = new ChannelStore({ rootDir: root }); await store.init(); await store.putChannel('acct-a', configuredChannel);
  const [idea] = await new ChannelDirectorService({ store, videoService: {} }).brainstorm('acct-a', 'science-lab', { count: 1, useAi: false });
  let captured;
  const videoService = { create: async (ownerId, request, key) => { captured = { ownerId, request, key }; return { job: { id: 'vid_test_123', status: 'queued' }, reused: false }; } };
  const result = await new ChannelDirectorService({ store, videoService }).produce('acct-a', 'science-lab', idea.id);
  assert.equal(result.idea.videoId, 'vid_test_123');
  assert.match(captured.request.prompt, /Opening spoken line/);
  assert.equal(captured.request.output.durationMode, 'auto');
  assert.equal(captured.request.output.durationSeconds, undefined);
  assert.deepEqual(captured.request.output.durationRange, configuredChannel.productionDefaults.durationRanges[idea.format]);
  assert.equal(captured.request.output.aspectRatio, idea.format === 'shorts' ? '9:16' : '16:9');
  assert.deepEqual(captured.request.creative, {
    contentType: 'documentary', tone: 'clear, compelling, and authoritative', audience: 'curious adults', pacing: 'auto',
    language: 'en',
    imageSource: 'ai', imageProvider: 'replicate', imageModel: 'black-forest-labs/flux-schnell',
    imageQuality: 'high', imageStyle: 'watercolor', customStylePrompt: 'deep blue ink wash',
  });
  assert.equal(captured.request.audio.voice, 'af_heart');
  assert.equal(captured.request.subtitles.enabled, false);
  assert.equal(captured.request.metadata.thumbnailConcept, idea.thumbnailConcept);
  assert.equal(captured.request.metadata.titleAngle, idea.packagingExperiment.titleAngle);
  assert.equal(captured.request.metadata.queuePriority, 'normal');
  assert.match(captured.key, /channel:science-lab:idea:/);
});

test('channel director preserves the calm meditation strategy through the script contract', async () => {
  const meditation = channel({
    niche: 'guided meditation and sleep', contentPillars: ['mindful breathing'],
    productionDefaults: { contentType: 'meditation' },
  });
  const [idea] = await brainstormGrowthIdeas(meditation, { count: 1, useAi: false });
  const request = new ChannelDirectorService({ store: {}, videoService: {} }).buildVideoRequest(meditation, idea);
  assert.match(request.prompt, /intentional silence/);
  assert.match(request.prompt, /Do not interrupt the practice with retention tricks/);
  assert.doesNotMatch(request.prompt, /Stakes at 15-30s|pattern interrupts around every 30 seconds/);
  assert.equal(request.metadata.thumbnailOverlayText, idea.thumbnailCandidates.find((candidate) => candidate.selected)?.overlayText || '');
});

test('channel director never borrows overlay copy from an unselected thumbnail experiment', async () => {
  const baseChannel = channel();
  const [idea] = await brainstormGrowthIdeas(baseChannel, { count: 1, useAi: false });
  idea.thumbnailCandidates = [
    { concept: 'clean object close-up', variant: 'object_closeup', overlayText: '', selected: true },
    { concept: 'alternative expressive face', variant: 'expressive_subject', overlayText: 'WHY?', selected: false },
  ];
  idea.thumbnailConcept = idea.thumbnailCandidates[0].concept;
  const request = new ChannelDirectorService({ store: {}, videoService: {} }).buildVideoRequest(baseChannel, idea);
  assert.equal(request.metadata.thumbnailOverlayText, '');
});

test('channel director retries the linked video job after a failed production', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'director-retry-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root }); await store.init(); await store.putChannel('acct-a', channel());
  const [idea] = await new ChannelDirectorService({ store, videoService: {} }).brainstorm('acct-a', 'science-lab', { count: 1, useAi: false });
  await store.putIdea('acct-a', { ...idea, status: 'failed', videoId: 'vid_failed_123', updatedAt: new Date().toISOString() });
  let retried = null;
  const result = await new ChannelDirectorService({ store, videoService: { retry: async (_owner, id) => { retried = id; return { job: { id, status: 'queued' }, reused: true }; } } }).produce('acct-a', 'science-lab', idea.id);
  assert.equal(retried, 'vid_failed_123');
  assert.equal(result.idea.status, 'queued');
});

test('automatic scheduler claims a due slot and enqueues one approved idea', async () => {
  const due = channel({ automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC' } });
  let produced = 0; let saved;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: due }], listIdeas: async () => [{ id: 'idea-ok', channelId: due.id, status: 'approved' }],
    putChannel: async (_owner, value) => { saved = value; }, putIdea: async () => {},
  };
  const scheduler = new ChannelScheduler({ store, director: { produce: async () => { produced++; } }, videoService: {} });
  await scheduler.tick(new Date('2026-11-05T09:00:00.000Z'));
  assert.equal(produced, 1);
  assert.ok(saved.automation.lastScheduledAt);
});

test('automatic scheduler produces the highest-ranked approved idea, not the newest row', async () => {
  const due = channel({ automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC' } });
  const produced = [];
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: due }],
    listIdeas: async () => [
      { id: 'new-low', channelId: due.id, status: 'approved', compositeScore: 14, retentionScore: 90, titleScore: 90 },
      { id: 'best', channelId: due.id, status: 'approved', compositeScore: 38, retentionScore: 80, titleScore: 80 },
    ],
    putChannel: async () => {}, putIdea: async () => {},
  };
  const scheduler = new ChannelScheduler({ store, director: { produce: async (_owner, _channel, id) => produced.push(id) }, videoService: {} });
  await scheduler.tick(new Date('2026-11-05T09:00:00.000Z'));
  assert.deepEqual(produced, ['best']);
});

test('scheduler isolates one channel sync failure and continues later channels', async () => {
  const first = channel({ id: 'first-channel', automation: { enabled: false } });
  const second = channel({ id: 'second-channel', automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC' } });
  const produced = [];
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: first }, { ownerId: 'acct-b', channel: second }],
    listIdeas: async (owner) => {
      if (owner === 'acct-a') throw new Error('temporary database read failure');
      return [{ id: 'second-idea', channelId: second.id, status: 'approved', compositeScore: 30 }];
    },
    putChannel: async () => {}, putIdea: async () => {},
  };
  const scheduler = new ChannelScheduler({ store, director: { produce: async (_owner, _channel, id) => produced.push(id) }, videoService: {} });
  await scheduler.tick(new Date('2026-11-05T09:00:00.000Z'));
  assert.deepEqual(produced, ['second-idea']);
});

test('scheduler backs off failed production instead of retrying every tick', async () => {
  const due = channel({ automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC' } });
  let attempts = 0;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: due }],
    listIdeas: async () => [{ id: 'idea-fails', channelId: due.id, status: 'approved', compositeScore: 30 }],
    putChannel: async (_owner, value) => { Object.assign(due, value); }, putIdea: async () => {},
  };
  const scheduler = new ChannelScheduler({ store, director: { produce: async () => { attempts++; throw new Error('provider unavailable'); } }, videoService: {} });
  await scheduler.tick(new Date('2026-11-05T09:00:00.000Z'));
  assert.equal(attempts, 1);
  assert.equal(due.automation.consecutiveFailures, 1);
  assert.equal(due.automation.nextRetryAt, '2026-11-05T09:00:30.000Z');
  await scheduler.tick(new Date('2026-11-05T09:00:10.000Z'));
  assert.equal(attempts, 1);
  await scheduler.tick(new Date('2026-11-05T09:00:30.000Z'));
  assert.equal(attempts, 2);
  assert.equal(due.automation.nextRetryAt, '2026-11-05T09:01:30.000Z');
});

test('automatic channel recovers a retryable failed video without human interaction', async () => {
  const automatic = channel({ automation: { enabled: true, approvalMode: 'automatic' } });
  const idea = { id: 'failed-idea', channelId: automatic.id, status: 'failed', videoId: 'vid-failed' };
  let retried = 0; let savedIdea = idea;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: automatic }],
    listIdeas: async () => [savedIdea],
    putIdea: async (_owner, value) => { savedIdea = value; },
  };
  const videoService = {
    get: async () => ({
      id: 'vid-failed', status: 'failed', retryCount: 0,
      error: { code: 'UNRESOLVED_PRODUCTION_MEDIA', message: 'One shot needs replacement', resumeFrom: 'assets' },
    }),
    retry: async (_owner, id, options) => {
      retried += 1;
      assert.equal(id, 'vid-failed');
      assert.equal(options.resumeFrom, 'assets');
      return { job: { id, status: 'queued', retryCount: 1 }, reused: true };
    },
  };
  const scheduler = new ChannelScheduler({ store, director: {}, videoService });
  await scheduler.tick(new Date('2026-11-05T09:01:00.000Z'));
  assert.equal(retried, 1);
  assert.equal(savedIdea.status, 'queued');
  assert.equal(savedIdea.error, null);
});

test('YouTube OAuth uses signed state and stores encrypted tokens', async () => {
  let stored = channel();
  const store = { getChannel: async () => stored, putChannel: async (_owner, value) => { stored = value; } };
  const env = {
    YOUTUBE_CLIENT_ID: 'client-id', YOUTUBE_CLIENT_SECRET: 'client-secret',
    YOUTUBE_REDIRECT_URI: 'https://video.example.com/oauth/youtube/callback',
    YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(40), YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(40),
  };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'plain-access-token', refresh_token: 'plain-refresh-token', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ items: [{ id: 'UC123', snippet: { title: 'Science Lab' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const publisher = new YouTubePublisherService({ store, videoService: {}, env, fetchImpl });
  const authorizationUrl = new URL(await publisher.authorizationUrl('acct-a', stored.id));
  const state = authorizationUrl.searchParams.get('state');
  await publisher.handleCallback({ code: 'one-time-code', state });
  assert.equal(stored.youtube.connected, true);
  assert.equal(stored.youtube.channelId, 'UC123');
  assert.ok(stored.youtube.tokenCiphertext.startsWith('v1.'));
  assert.equal(stored.youtube.tokenCiphertext.includes('plain-access-token'), false);
  await assert.rejects(() => publisher.handleCallback({ code: 'x', state: `${state}tampered` }), /Invalid YouTube OAuth state/);
  assert.equal(calls.length, 2);
});

test('YouTube Analytics sync merges activity, reach and metadata into linked snapshots', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'youtube-analytics-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root }); await store.init(); await store.putChannel('acct-a', channel());
  const env = {
    YOUTUBE_CLIENT_ID: 'client', YOUTUBE_CLIENT_SECRET: 'secret',
    YOUTUBE_REDIRECT_URI: 'https://video.example.com/oauth/youtube/callback',
    YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(32), YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(32),
  };
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'www.googleapis.com' && url.pathname.endsWith('/channels')) return new Response(JSON.stringify({ items: [{ id: 'UC123', snippet: { title: 'Science Lab' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'youtubeanalytics.googleapis.com') {
      const metrics = url.searchParams.get('metrics');
      const payload = metrics.includes('videoThumbnail')
        ? { columnHeaders: ['video', 'videoThumbnailImpressions', 'videoThumbnailImpressionsClickRate'].map((name) => ({ name })), rows: [['yt-analytics-1', 8000, 7.5]] }
        : { columnHeaders: ['video', 'creatorContentType', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'subscribersGained'].map((name) => ({ name })), rows: [['yt-analytics-1', 'VIDEO_ON_DEMAND', 2000, 300, 90, 55, 20]] };
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname.endsWith('/videos')) return new Response(JSON.stringify({ items: [{ id: 'yt-analytics-1', snippet: { title: 'Synced Physics', publishedAt: '2026-10-01T12:00:00.000Z' }, contentDetails: { duration: 'PT3M20S' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    throw new Error(`Unexpected request: ${url}`);
  };
  const publisher = new YouTubePublisherService({ store, videoService: {}, env, fetchImpl });
  const auth = new URL(await publisher.authorizationUrl('acct-a', 'science-lab'));
  await publisher.handleCallback({ code: 'code', state: auth.searchParams.get('state') });
  const director = new ChannelDirectorService({ store, videoService: {} });
  const [idea] = await director.brainstorm('acct-a', 'science-lab', { count: 1, useAi: false });
  await store.putIdea('acct-a', { ...idea, youtubeVideoId: 'yt-analytics-1', status: 'published', updatedAt: new Date().toISOString() });
  const result = await publisher.syncAnalytics('acct-a', 'science-lab', { days: 90 });
  assert.equal(result.imported, 1);
  assert.equal(result.snapshots[0].ideaId, idea.id);
  assert.equal(result.snapshots[0].impressions, 8000);
  assert.equal(result.snapshots[0].clickThroughRate, 7.5);
  assert.equal(result.snapshots[0].durationSeconds, 200);
  assert.equal(result.snapshots[0].watchTimeHours, 5);
  const stored = await store.getChannel('acct-a', 'science-lab');
  assert.ok(stored.youtube.lastAnalyticsSyncAt); assert.equal(stored.youtube.analyticsSyncError, null);
});

test('scheduler resumes autopublishing ideas that were already ready before restart', async () => {
  const readyIdea = { id: 'idea-ready', channelId: 'science-lab', status: 'ready', videoId: 'vid_ready' };
  let published = 0;
  const store = { listAllChannels: async () => [{ ownerId: 'acct-a', channel: channel({ automation: { autoPublish: true } }) }], listIdeas: async () => [readyIdea] };
  const scheduler = new ChannelScheduler({ store, director: {}, videoService: {}, publisher: { publishIdea: async () => { published++; } } });
  await scheduler.tick(new Date('2026-11-05T09:01:00.000Z'));
  assert.equal(published, 1);
});

test('analytics synchronization remains available while YouTube publishing is disabled', async () => {
  let published = 0; let synchronized = 0;
  const connected = channel({
    automation: { autoPublish: true },
    youtube: { connected: true, channelId: 'UC123', channelTitle: 'Science Lab', tokenCiphertext: 'encrypted' },
  });
  const readyIdea = { id: 'ready-idea', channelId: connected.id, status: 'ready', videoId: 'vid-ready' };
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: connected }],
    listIdeas: async () => [readyIdea],
  };
  const publisher = {
    publishIdea: async () => { published++; },
    syncAnalytics: async () => { synchronized++; },
  };
  const scheduler = new ChannelScheduler({ store, director: {}, videoService: {}, publisher, publishingEnabled: false });
  await scheduler.tick(new Date('2026-11-13T10:00:00.000Z'));
  assert.equal(published, 0); assert.equal(synchronized, 1);
});

test('YouTube publishing failure is persisted and not left as ready for an automatic retry loop', async () => {
  const timestamp = new Date().toISOString();
  let storedIdea = { id: 'idea-ready', channelId: 'science-lab', title: 'A Ready Video', hookFormula: 'information_gap', spokenHook: 'This opening creates a clear information gap.', narrativeArc: 'Open with a question, demonstrate the answer, and close the loop clearly.', contentPillar: 'space', retentionScore: 80, titleScore: 75, status: 'ready', videoId: 'vid_ready', youtubeVideoId: null, publishAt: null, error: null, createdAt: timestamp, updatedAt: timestamp };
  const connected = channel({ youtube: { connected: true, channelId: 'UC123', channelTitle: 'Science Lab', tokenCiphertext: 'invalid' } });
  const store = { getChannel: async () => connected, getIdea: async () => storedIdea, putIdea: async (_owner, value) => { storedIdea = value; } };
  const publisher = new YouTubePublisherService({ store, videoService: {}, env: {} });
  await assert.rejects(() => publisher.publishIdea('acct-a', connected.id, storedIdea.id), /YouTube OAuth requires/);
  assert.equal(storedIdea.status, 'publish_failed');
  assert.match(storedIdea.error, /YouTube OAuth requires/);
});

test('channel HTTP API validates schedules and completes CRUD plus brainstorming', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'channel-http-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root }); await store.init();
  const director = new ChannelDirectorService({ store, videoService: { create: async () => ({ job: { id: 'vid_http_123' }, reused: false }) } });
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.ownerId = 'acct-http'; next(); });
  app.use('/v1', createChannelApiRouter({ store, director, publisher: {} }));
  app.use('/disabled', createChannelApiRouter({ store, director, publisher: null })); app.use(videoApiErrorHandler);
  const server = app.listen(0); t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const invalid = await fetch(`${base}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bad schedule', niche: 'science', targetAudience: 'adults', contentPillars: ['physics'], automation: { scheduleCron: '99 99 * * *' } }) });
  assert.equal(invalid.status, 400); assert.equal((await invalid.json()).error.code, 'INVALID_SCHEDULE');
  const badRange = await fetch(`${base}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bad range', niche: 'science', targetAudience: 'adults', contentPillars: ['physics'], productionDefaults: { durationRanges: { shorts: { min: 70, max: 30 }, landscape: { min: 120, max: 600 } } } }) });
  assert.equal(badRange.status, 400); assert.equal((await badRange.json()).error.code, 'INVALID_DURATION_RANGE');
  const created = await fetch(`${base}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'api-channel', name: 'API Channel', niche: 'science', archetype: 'tutorial', positioning: 'Practical experiments', targetAudience: 'adults', contentPillars: ['physics'], automation: { scheduleCron: '15 9 * * 1', timezone: 'Asia/Calcutta' } }) });
  assert.equal(created.status, 201);
  const publishingDisabled = await fetch(`http://127.0.0.1:${server.address().port}/disabled/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'publishing-disabled', name: 'No Publisher', niche: 'science', targetAudience: 'adults', contentPillars: ['physics'], automation: { autoPublish: true } }) });
  assert.equal(publishingDisabled.status, 503); assert.equal((await publishingDisabled.json()).error.code, 'PUBLISHING_DISABLED');
  const patched = await fetch(`${base}/channels/api-channel`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ automation: { enabled: true } }) });
  const patchedBody = await patched.json();
  assert.equal(patched.status, 200); assert.equal(patchedBody.automation.enabled, true);
  assert.equal(patchedBody.automation.scheduleCron, '15 9 * * 1'); assert.equal(patchedBody.automation.timezone, 'Asia/Calcutta');
  assert.equal(patchedBody.archetype, 'tutorial'); assert.equal(patchedBody.positioning, 'Practical experiments');
  const performance = await fetch(`${base}/channels/api-channel/performance`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Physics Short', format: 'shorts', durationSeconds: 42, views: 1000, impressions: 4000, clickThroughRate: 6.5, averageViewPercentage: 72, subscribersGained: 12, source: 'manual' }) });
  assert.equal(performance.status, 201); assert.equal((await performance.json()).format, 'shorts');
  const csv = 'Video ID,Video title,Duration,Views,Impressions,Impressions click-through rate (%),Average percentage viewed (%)\nyt-api,API Landscape,3:20,2500,10000,7.2%,58%';
  const imported = await fetch(`${base}/channels/api-channel/performance/import`, { method: 'POST', headers: { 'content-type': 'text/csv' }, body: csv });
  const importedBody = await imported.json();
  assert.equal(imported.status, 201); assert.equal(importedBody.imported, 1); assert.equal(importedBody.snapshots[0].format, 'landscape');
  const repeatedImport = await fetch(`${base}/channels/api-channel/performance/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ csv, capturedAt: importedBody.snapshots[0].capturedAt }) });
  assert.equal(repeatedImport.status, 201); assert.equal((await repeatedImport.json()).snapshots[0].id, importedBody.snapshots[0].id);
  const performanceList = await fetch(`${base}/channels/api-channel/performance`);
  assert.equal((await performanceList.json()).snapshots.length, 2);
  const performanceSummary = await fetch(`${base}/channels/api-channel/performance/summary`);
  assert.equal(performanceSummary.status, 200); assert.equal((await performanceSummary.json()).sampleSize, 2);
  const brainstorm = await fetch(`${base}/channels/api-channel/ideas/brainstorm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ count: 2, useAi: false }) });
  assert.equal(brainstorm.status, 201); assert.equal((await brainstorm.json()).ideas.length, 2);
  const draftIdeas = await fetch(`${base}/channels/api-channel/ideas?status=draft`);
  assert.equal(draftIdeas.status, 200); assert.equal((await draftIdeas.json()).ideas.length, 2);
  const approvedIdeas = await fetch(`${base}/channels/api-channel/ideas?status=approved`);
  assert.equal(approvedIdeas.status, 200); assert.equal((await approvedIdeas.json()).ideas.length, 0);
  const invalidIdeaFilter = await fetch(`${base}/channels/api-channel/ideas?status=not-a-status`);
  assert.equal(invalidIdeaFilter.status, 400); assert.equal((await invalidIdeaFilter.json()).error.code, 'INVALID_STATUS_FILTER');
  const listed = await fetch(`${base}/channels`); assert.equal((await listed.json()).channels.length, 1);
  assert.equal((await fetch(`${base}/channels/api-channel`, { method: 'DELETE' })).status, 204);
});

test('Hindi growth ideation avoids untranslated English pillars, English title clones, and cross-script repeats', async () => {
  const hindiChannel = channel({
    id: 'minddecoded',
    name: 'MindDecoded',
    language: 'hi',
    niche: 'Psychology & Human Behavior',
    contentPillars: ['relationship psychology', 'emotional intelligence', 'cognitive biases'],
    audiencePainPoints: ['emotional control', 'overthinking'],
  });
  const history = [{
    id: 'idea-prev-1',
    channelId: hindiChannel.id,
    title: 'रात में अकेलापन ज़्यादा क्यों लगता है?',
    primaryKeyword: 'रात में अकेलापन',
    spokenHook: 'दिन में सब ठीक लगता है लेकिन रात को अकेलापन बढ़ जाता है।',
  }, {
    id: 'idea-prev-2',
    channelId: hindiChannel.id,
    title: 'Emotional control: reaction से पहले का 10 सेकंड',
    primaryKeyword: 'emotional control कैसे करें',
    spokenHook: 'गुस्से और प्रतिक्रिया के बीच सिर्फ 10 सेकंड होते हैं।',
  }];
  const offlineBatch = await brainstormGrowthIdeas(hindiChannel, { count: 4, history, useAi: false });
  assert.equal(offlineBatch.length, 4);
  for (const idea of offlineBatch) {
    assert.equal(/[A-Za-z]{4,}/.test(idea.title), false, `Hindi offline title should not leak raw English pillar: ${idea.title}`);
    assert.equal(idea.titleCandidates.some((c) => /Changes Everything|The Hidden .* Mistake/i.test(c.text)), false);
  }
});

test('channel director produce passes excludedTitles so it never reverts to an already-produced title', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'director-dedup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hindiChannel = channel({ id: 'hindi-psych', language: 'hi', contentPillars: ['emotional intelligence'] });
  const store = new ChannelStore({ rootDir: root }); await store.init(); await store.putChannel('acct-a', hindiChannel);
  const ts = new Date().toISOString();
  await store.putIdea('acct-a', {
    id: 'idea-existing', channelId: hindiChannel.id, title: 'रात में अकेलापन ज़्यादा क्यों लगता है?',
    hookFormula: 'information_gap', spokenHook: 'रात में अकेलापन बढ़ जाता है।',
    narrativeArc: 'शुरुआत, वजह और हल।', contentPillar: 'emotional intelligence',
    retentionScore: 85, titleScore: 83, status: 'ready', videoId: 'vid_done', youtubeVideoId: null,
    publishAt: null, error: null, createdAt: ts, updatedAt: ts,
  });
  await store.putIdea('acct-a', {
    id: 'idea-next', channelId: hindiChannel.id, title: 'दिन में ठीक, रात में मन भारी क्यों?',
    hookFormula: 'paradox_reveal', spokenHook: 'शाम के बाद दिमाग खाली जगह भरता है।',
    narrativeArc: 'कारण और 3 आसान कदम।', contentPillar: 'emotional intelligence',
    retentionScore: 85, titleScore: 83,
    titleCandidates: [
      { text: 'रात में अकेलापन ज़्यादा क्यों लगता है?', angle: 'acute_pain_point', score: 90, selected: false },
      { text: 'दिन में ठीक, रात में मन भारी क्यों?', angle: 'paradox_reveal', score: 83, selected: true },
    ],
    status: 'draft', videoId: null, youtubeVideoId: null, publishAt: null, error: null, createdAt: ts, updatedAt: ts,
  });
  const videoService = { create: async () => ({ job: { id: 'vid_new_unique', status: 'queued' }, reused: false }) };
  const result = await new ChannelDirectorService({ store, videoService }).produce('acct-a', hindiChannel.id, 'idea-next');
  assert.notEqual(result.idea.title, 'रात में अकेलापन ज़्यादा क्यों लगता है?');
  assert.equal(result.idea.title, 'दिन में ठीक, रात में मन भारी क्यों?');
});

test('YouTube publishIdea preserves Hindi hashtags, tags Shorts, compresses >2MB thumbnails to JPEG, and surfaces thumbnail errors', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-pub-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const videoPath = path.join(root, 'short.mp4');
  const thumbPath = path.join(root, 'big-thumb.png');
  await fs.writeFile(videoPath, 'fake-mp4-data');
  // Create a noisy >1.9MB uncompressed/complex PNG to trigger JPEG optimization
  const rawPixels = crypto.randomBytes(1280 * 720 * 3);
  await sharp(rawPixels, { raw: { width: 1280, height: 720, channels: 3 } }).png({ compressionLevel: 0 }).toFile(thumbPath);

  const env = {
    YOUTUBE_CLIENT_ID: 'client', YOUTUBE_CLIENT_SECRET: 'secret',
    YOUTUBE_REDIRECT_URI: 'https://video.example.com/oauth/youtube/callback',
    YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(40), YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(40),
  };
  let storedChannel = channel({ language: 'hi', niche: 'मनोविज्ञान और व्यवहार', contentPillars: ['इमोशनल समझ'] });
  let storedIdea = {
    id: 'idea-hi-short', channelId: storedChannel.id, title: 'गुस्से के 10 सेकंड', format: 'shorts',
    hookFormula: 'information_gap', spokenHook: 'पहला झटका रोकें।', narrativeArc: '10 सेकंड की तकनीक।',
    contentPillar: 'इमोशनल समझ', primaryKeyword: 'इमोशनल समझ',
    retentionScore: 85, titleScore: 80, status: 'ready', videoId: 'vid_hi_1', youtubeVideoId: null,
    publishAt: null, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  const store = {
    getChannel: async () => storedChannel,
    putChannel: async (_o, c) => { storedChannel = c; },
    getIdea: async () => storedIdea,
    putIdea: async (_o, i) => { storedIdea = i; },
  };
  const captured = {};
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'tok', refresh_token: 'ref', expires_in: 3600 }), { status: 200 });
    if (url.includes('/youtube/v3/channels')) return new Response(JSON.stringify({ items: [{ id: 'UC_HI', snippet: { title: 'Hindi Mind' } }] }), { status: 200 });
    if (url.includes('/upload/youtube/v3/videos?uploadType=resumable')) {
      captured.metadata = JSON.parse(init.body);
      return new Response(null, { status: 200, headers: { location: 'https://upload.example/resumable-1' } });
    }
    if (url === 'https://upload.example/resumable-1') return new Response(JSON.stringify({ id: 'yt_vid_999' }), { status: 200 });
    if (url.includes('/thumbnails/set')) {
      captured.thumbContentType = init.headers['Content-Type'];
      captured.thumbBytes = Number(init.headers['Content-Length']);
      return new Response('thumbnail quota error', { status: 403 });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const videoService = {
    download: async () => videoPath,
    thumbnail: async () => thumbPath,
  };
  const publisher = new YouTubePublisherService({ store, videoService, env, fetchImpl });
  const auth = new URL(await publisher.authorizationUrl('acct-a', storedChannel.id));
  await publisher.handleCallback({ code: 'abc', state: auth.searchParams.get('state') });
  const out = await publisher.publishIdea('acct-a', storedChannel.id, storedIdea.id);

  assert.equal(out.youtubeVideoId, 'yt_vid_999');
  assert.match(captured.metadata.snippet.description, /#इमोशनलसमझ/);
  assert.ok(captured.metadata.snippet.tags.includes('Shorts'));
  assert.equal(captured.metadata.snippet.defaultAudioLanguage, 'hi');
  assert.equal(captured.thumbContentType, 'image/jpeg');
  assert.ok(captured.thumbBytes <= 1_950_000);
  assert.match(out.thumbnailWarning || '', /403/);
  assert.match(storedIdea.error || '', /403/);

  const reused = await publisher.publishIdea('acct-a', storedChannel.id, storedIdea.id);
  assert.equal(reused.reused, true);
  assert.equal(reused.youtubeVideoId, 'yt_vid_999');

  const futurePublishAt = new Date(Date.now() + 3_600_000).toISOString();
  const reposted = await publisher.publishIdea('acct-a', storedChannel.id, storedIdea.id, { repost: true, publishAt: futurePublishAt });
  assert.equal(reposted.reused, false);
  assert.equal(reposted.scheduled, true);
  assert.equal(captured.metadata.status.privacyStatus, 'private');
  assert.equal(captured.metadata.status.publishAt, futurePublishAt);
  assert.equal(storedIdea.publishAt, futurePublishAt);
});

test('automatic channel scheduler avoids double-brainstorming in one tick when replenishing empty backlog', async () => {
  const due = channel({ automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC', autoReplenishIdeas: true } });
  let ideasInStore = [];
  let brainstormCalls = 0;
  let producedId = null;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: due }],
    listIdeas: async () => ideasInStore,
    putChannel: async (_o, value) => { Object.assign(due, value); },
    putIdea: async (_o, idea) => {
      const idx = ideasInStore.findIndex((i) => i.id === idea.id);
      if (idx >= 0) ideasInStore[idx] = idea;
      else ideasInStore.push(idea);
    },
  };
  const director = {
    brainstorm: async (_o, _c, { count = 3, autoApprove = false } = {}) => {
      brainstormCalls += 1;
      const status = autoApprove ? 'approved' : 'draft';
      const batch = Array.from({ length: count }, (_, i) => ({
        id: `idea-auto-${brainstormCalls}-${i}`,
        channelId: due.id,
        title: `Unique Physics Idea ${brainstormCalls}-${i}`,
        compositeScore: 35 - i,
        status,
        publishAt: null,
      }));
      ideasInStore.push(...batch);
      return batch;
    },
    produce: async (_o, _c, ideaId) => { producedId = ideaId; },
  };
  const scheduler = new ChannelScheduler({ store, director, videoService: {} });
  await scheduler.tick(new Date('2026-11-05T09:00:00.000Z'));
  assert.equal(brainstormCalls, 1, 'should create 3 approved ideas once and keep 2 left in backlog without second brainstorm');
  assert.equal(producedId, 'idea-auto-1-0');
});

test('meditation channels repair legacy mistake/explainer drafts into serene guided meditation or affirmations', async () => {
  const sanctuary = channel({
    id: 'mind-sanctuary',
    niche: 'Mindfulness, Guided Meditation & Sleep Restoration',
    contentPillars: ['10-minute anxiety relief', 'morning breathwork', 'guided sleep journeys'],
    productionDefaults: {
      contentType: 'meditation',
      supportedContentTypes: ['explainer'],
    },
  });

  const legacyExplainerIdea = {
    id: 'idea-why-most-people-get-10-minute-anxie-102b701b',
    title: 'The Hidden 10-minute anxiety relief Mistake',
    hookFormula: 'countdown_enigma',
    spokenHook: 'Three facts explain 10-minute anxiety relief; the last one changes the first two.',
    narrativeArc: 'Open with a concrete contradiction about 10-minute anxiety relief.',
    contentPillar: '10-minute anxiety relief',
    primaryKeyword: '10-minute anxiety relief',
    format: 'shorts',
    durationSeconds: 44,
    durationRationale: 'Calm breathwork reset',
    trafficStrategy: 'browse_first',
    whyThisIdea: 'Restorative calm',
    evidenceSource: 'channel profile',
    titleCandidates: [
      { text: 'The Hidden 10-minute anxiety relief Mistake', angle: 'curiosity_gap', score: 91, selected: true },
      { text: 'Why Most People Get 10-minute anxiety relief Wrong', angle: 'contrarian', score: 84, selected: false },
    ],
    thumbnailCandidates: [
      { concept: 'Tired 30s professional in dark office with clock', variant: 'object_closeup', overlayText: '10 MINUTES WASTED', selected: true },
    ],
    packagingExperiment: { titleAngle: 'curiosity_gap', hookVariant: 'curiosity', thumbnailVariant: 'object_closeup' },
  };

  const request = new ChannelDirectorService({ store: {}, videoService: {} }).buildVideoRequest(sanctuary, legacyExplainerIdea);
  assert.equal(request.creative.contentType, 'meditation');
  assert.doesNotMatch(request.prompt, /Mistake|Three facts|retention-engineered|contradiction/i);
  assert.match(request.prompt, /guided meditation|calm/i);
  assert.doesNotMatch(request.metadata.title, /Mistake|Wrong|Hidden/i);
  assert.doesNotMatch(request.metadata.thumbnailOverlayText, /WASTED|WHY\?/i);

  const generatedIdeas = await brainstormGrowthIdeas(sanctuary, { count: 6, useAi: false });
  assert.ok(generatedIdeas.some((item) => /Affirmations/i.test(item.title)), 'should include guided affirmation sessions');
  assert.ok(generatedIdeas.every((item) => !/Morning Morning/i.test(item.title)), 'should collapse duplicate Morning Morning wording');
});

test('scheduler treats queue backpressure as a short retry without locking out channels', async () => {
  const due = channel({
    id: 'multi-ch-1',
    automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '* * * * *', timezone: 'UTC', lastScheduledAt: null, consecutiveFailures: 0 },
  });
  let savedChannel = null;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: due }],
    listIdeas: async () => [{ id: 'idea-q', channelId: due.id, status: 'approved', compositeScore: 35, publishAt: null }],
    putChannel: async (_o, value) => { savedChannel = value; Object.assign(due, value); },
    putIdea: async () => {},
  };
  const director = {
    produce: async () => { throw Object.assign(new Error('Too many videos are already pending for this API account'), { status: 429, code: 'OWNER_QUEUE_LIMIT_EXCEEDED' }); },
  };
  const scheduler = new ChannelScheduler({ store, director, videoService: {} });
  await scheduler.tick(new Date('2026-12-03T10:00:00.000Z'));
  assert.equal(savedChannel.automation.consecutiveFailures, 0);
  assert.ok(savedChannel.automation.nextRetryAt);
});

test('channel brainstorm deduplicates against sibling channels and meditation schema sets supportedContentTypes cleanly', async (t) => {
  const medChannel = channel({
    id: 'new-meditation-ch',
    niche: 'Meditation & Affirmations',
    productionDefaults: { contentType: 'meditation' },
  });
  assert.deepEqual(medChannel.productionDefaults.supportedContentTypes, ['meditation']);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-dedup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root });
  await store.init();
  const chA = channel({ id: 'psych-a', niche: 'Psychology', contentPillars: ['Overthinking', 'Habits'] });
  const chB = channel({ id: 'psych-b', niche: 'Psychology', contentPillars: ['Overthinking', 'Habits'] });
  await store.putChannel('acct-a', chA);
  await store.putChannel('acct-a', chB);

  const director = new ChannelDirectorService({ store, videoService: {} });
  const batchA = await director.brainstorm('acct-a', 'psych-a', { count: 4, useAi: false });
  const batchB = await director.brainstorm('acct-a', 'psych-b', { count: 4, useAi: false });
  const titlesA = new Set(batchA.map((i) => i.title.toLowerCase()));
  assert.ok(batchB.every((i) => !titlesA.has(i.title.toLowerCase())), 'Sibling channel brainstorm should not reuse exact titles from sibling channel');
});

test('Hindi video packaging creates bilingual Hindi + English title & SEO description for fast YouTube growth', () => {
  const pkg = generateVideoPackage({
    title: 'इमोशनल समझ को लेकर लोग यह गलती क्यों करते हैं?',
    topic: 'Emotional Intelligence Mistakes',
    niche: 'Psychology',
    language: 'hi',
    format: 'shorts',
    script: 'जब आप गुस्से में तुरंत जवाब देते हैं तो बात बिगड़ जाती है। सही तरीका है तीन सेकंड रुकना।',
    scenes: [
      { id: 's1', purpose: 'hook', narration: 'जब आप गुस्से में तुरंत जवाब देते हैं तो बात बिगड़ जाती है।', durationInFrames: 180 },
      { id: 's2', purpose: 'payoff', narration: 'सही तरीका है तीन सेकंड रुकना।', durationInFrames: 150 },
    ],
  }, { fps: 30, durationInFrames: 330, scenes: [] }, {
    format: 'shorts',
    metadata: { primaryKeyword: 'Emotional Intelligence', language: 'hi' },
  });

  assert.match(pkg.title, /[\u0900-\u097F]/);
  assert.ok(!pkg.title.includes(' | '), 'Hindi title should stay natural without forced pipe separator');
  assert.match(pkg.description, /[\u0900-\u097F]/);
  assert.ok(pkg.tags.some((t) => /Emotional Intelligence/i.test(t)));
  assert.match(pkg.description, /#Shorts/);
  assert.ok(scoreTitle(pkg.title) >= 60);
});

test('syncAnalytics queries reach with dimensions=video, converts CTR ratio to %, and feeds retention/CTR into video generation prompts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-analytics-fix-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root });
  await store.init();
  const storedChannel = await store.putChannel('acct-a', channel({ id: 'analytics-ch' }));
  const storedIdea = await store.putIdea('acct-a', {
    id: 'idea-yt-1',
    channelId: storedChannel.id,
    title: 'Why Smart People Overthink',
    titleCandidates: [{ text: 'Why Smart People Overthink', angle: 'curiosity_gap', score: 85, selected: true }],
    hookFormula: 'contradiction_claim',
    spokenHook: 'Smart brains loop on problems they cannot control.',
    narrativeArc: 'Hook -> Mechanism -> Fix',
    contentPillar: 'overthinking',
    retentionScore: 80,
    titleScore: 85,
    compositeScore: 34,
    format: 'shorts',
    durationSeconds: 45,
    durationRationale: 'Tight loop',
    trafficStrategy: 'browse_first',
    primaryKeyword: 'overthinking',
    thumbnailConcept: 'Focused portrait with glowing thought loop',
    thumbnailCandidates: [{ concept: 'Focused portrait with glowing thought loop', variant: 'expressive_subject', overlayText: 'STOP OVERTHINKING', selected: true }],
    packagingExperiment: { titleAngle: 'curiosity_gap', hookVariant: 'contradiction_claim', thumbnailVariant: 'expressive_subject', hypothesis: 'Curiosity gap boosts CTR' },
    whyThisIdea: 'High demand',
    evidenceSource: 'Channel input',
    status: 'published',
    youtubeVideoId: 'yt_abc_123',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const env = {
    YOUTUBE_CLIENT_ID: 'cid',
    YOUTUBE_CLIENT_SECRET: 'csec',
    YOUTUBE_REDIRECT_URI: 'https://studio.test/cb',
    YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(40),
    YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(40),
  };
  const queries = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    queries.push(u);
    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 3600 }), { status: 200 });
    }
    if (u.includes('/youtube/v3/channels')) {
      return new Response(JSON.stringify({ items: [{ id: 'UC123', snippet: { title: 'Analytics Ch' } }] }), { status: 200 });
    }
    if (u.includes('youtubeanalytics.googleapis.com/v2/reports') && u.includes('videoThumbnailImpressions')) {
      assert.ok(u.includes('dimensions=video&') || u.endsWith('dimensions=video'), 'Reach query must use dimensions=video');
      assert.equal(u.includes('creatorContentType'), false);
      return new Response(JSON.stringify({
        columnHeaders: [{ name: 'video' }, { name: 'videoThumbnailImpressions' }, { name: 'videoThumbnailImpressionsClickRate' }],
        rows: [['yt_abc_123', 12000, 0.064]],
      }), { status: 200 });
    }
    if (u.includes('youtubeanalytics.googleapis.com/v2/reports')) {
      return new Response(JSON.stringify({
        columnHeaders: [{ name: 'video' }, { name: 'creatorContentType' }, { name: 'views' }, { name: 'estimatedMinutesWatched' }, { name: 'averageViewDuration' }, { name: 'averageViewPercentage' }, { name: 'subscribersGained' }],
        rows: [['yt_abc_123', 'SHORTS', 850, 510, 36, 72.5, 14]],
      }), { status: 200 });
    }
    if (u.includes('/youtube/v3/videos')) {
      return new Response(JSON.stringify({
        items: [{ id: 'yt_abc_123', snippet: { title: 'Why Smart People Overthink', publishedAt: '2026-12-01T12:00:00.000Z' }, contentDetails: { duration: 'PT45S' } }],
      }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const publisher = new YouTubePublisherService({ store, videoService: {}, env, fetchImpl });
  const auth = new URL(await publisher.authorizationUrl('acct-a', storedChannel.id));
  await publisher.handleCallback({ code: 'code1', state: auth.searchParams.get('state') });
  const syncResult = await publisher.syncAnalytics('acct-a', storedChannel.id, { days: 30 });

  assert.equal(syncResult.imported, 1);
  assert.equal(syncResult.snapshots[0].clickThroughRate, 6.4);
  assert.equal(syncResult.snapshots[0].titleAngle, 'curiosity_gap');
  assert.equal(syncResult.snapshots[0].averageViewPercentage, 72.5);

  const director = new ChannelDirectorService({ store, videoService: {} });
  const req = director.buildVideoRequest(storedChannel, storedIdea, {
    performanceSummary: {
      sampleSize: 4,
      formats: { shorts: { weightedAverageViewedPercentage: 42.5, weightedCtr: 3.8 } },
      winningTitleAngle: 'curiosity_gap',
      winningHookFormula: 'contradiction_claim',
    },
  });
  assert.match(req.prompt, /CHANNEL ANALYTICS FEEDBACK \(4 measured videos\)/);
  assert.match(req.prompt, /42\.5%/);
  assert.match(req.prompt, /3\.8%/);
});

test('auto-posting strategy rebalances 12 channels without collisions and scheduler holds queue on rate limits & YouTube quota', async () => {
  const channels = Array.from({ length: 12 }, (_, idx) => channel({
    id: `ch-${idx + 1}`,
    name: `Channel ${idx + 1}`,
    language: idx % 2 === 0 ? 'hi' : 'en',
    createdAt: new Date(Date.UTC(2026, 11, 1, idx, 0, 0)).toISOString(),
    automation: { enabled: true, strategyMode: idx === 11 ? 'manual' : 'auto', scheduleCron: '0 12 * * *' },
  }));
  const updated = rebalancePortfolioStrategies(channels, { maxDailyUploads: 5 });
  assert.equal(updated.length, 11, 'Manual channel should remain untouched while 11 auto channels rebalance');
  const crons = new Set(updated.map((c) => c.automation.scheduleCron));
  assert.equal(crons.size, 11, 'Each auto channel gets a distinct staggered production cron');
  assert.ok(updated.every((c) => c.automation.shortsDays.length === 4 && c.automation.landscapeDays.length === 2));

  // Verify scheduler respects rate-limit hold without incrementing consecutiveFailures and enforces daily upload cap
  const dueCh = channel({
    id: 'rate-limit-ch',
    automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '0 9 * * *', timezone: 'UTC', autoPublish: true },
  });
  let savedCh = null;
  let publishAttempts = 0;
  const readyIdeas = [
    { id: 'idea-r1', channelId: dueCh.id, status: 'ready', format: 'shorts', compositeScore: 30, updatedAt: '2026-12-04T01:00:00.000Z' },
    { id: 'idea-r2', channelId: dueCh.id, status: 'ready', format: 'shorts', compositeScore: 28, updatedAt: '2026-12-04T02:00:00.000Z' },
    { id: 'idea-app', channelId: dueCh.id, status: 'approved', format: 'shorts', compositeScore: 35, updatedAt: '2026-12-04T02:00:00.000Z' },
  ];
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: dueCh }],
    listIdeas: async () => readyIdeas,
    putChannel: async (_o, value) => { savedCh = value; Object.assign(dueCh, value); },
    putIdea: async (_o, idea) => {
      const idx = readyIdeas.findIndex((x) => x.id === idea.id);
      if (idx >= 0) readyIdeas[idx] = idea;
    },
  };
  const director = {
    brainstorm: async () => [],
    produce: async () => {
      const err = new Error('Pixabay HTTP 429 rate limit exceeded; retry after 120s');
      err.retryAfterSeconds = 120;
      throw err;
    },
  };
  const publisher = {
    publishIdea: async (_o, _c, id) => {
      publishAttempts += 1;
      const target = readyIdeas.find((i) => i.id === id);
      target.status = 'published';
      target.updatedAt = '2026-12-04T09:00:00.000Z';
      return { youtubeVideoId: 'yt_1' };
    },
  };
  const scheduler = new ChannelScheduler({ store, director, videoService: {}, publisher, maxDailyYouTubeUploads: 1 });
  await scheduler.tick(new Date('2026-12-04T09:00:00.000Z'));

  assert.equal(publishAttempts, 1, 'Daily YouTube quota guard caps auto-publish at maxDailyYouTubeUploads=1');
  assert.equal(savedCh.automation.consecutiveFailures, 0, 'Rate limit hold must not count as a permanent failure');
  assert.ok(savedCh.automation.nextRetryAt, 'Scheduler sets nextRetryAt cooldown on rate limit');
  assert.equal(preferredFormatForDay({ automation: { timezone: 'UTC', shortsDays: [5], landscapeDays: [0] } }, new Date('2026-12-04T09:00:00.000Z')), 'shorts');
});

test('channel voiceSpeed passes through schema & director for any selected voice and horror/story Shorts keep narrative arcs', () => {
  const hindiHorrorChannel = channel({
    id: 'hindi-horror-ch',
    language: 'hi',
    niche: 'Hindi Horror Stories',
    productionDefaults: { contentType: 'horror', voice: 'hf_beta', voiceSpeed: 0.9, formats: ['shorts', 'landscape'] },
  });
  assert.equal(hindiHorrorChannel.productionDefaults.voiceSpeed, 0.9);
  const director = new ChannelDirectorService({ store: {}, videoService: {} });
  const req = CreateVideoRequestSchema.parse(director.buildVideoRequest(hindiHorrorChannel, {
    id: 'idea-horror-1',
    channelId: hindiHorrorChannel.id,
    title: 'रात के दो बजे का कमरा | Midnight Horror Story',
    format: 'shorts',
    durationSeconds: 58,
    durationRationale: 'Tight horror story',
    trafficStrategy: 'browse_first',
    primaryKeyword: 'hindi horror story',
    spokenHook: 'रात के दो बजे मेरे कमरे के बाहर किसी ने धीरे से दस्तक दी।',
    narrativeArc: 'Setup -> Escalation -> Chilling Reveal',
    contentPillar: 'Horror',
    thumbnailConcept: 'Dark hallway door slightly ajar with warm rim light',
    packagingExperiment: { titleAngle: 'curiosity_gap', hookVariant: 'in_medias_res', thumbnailVariant: 'expressive_subject', hypothesis: 'Horror suspense lifts watch time' },
    whyThisIdea: 'High retention horror story',
    evidenceSource: 'Channel profile',
  }));
  assert.equal(req.audio.voice, 'hf_beta');
  assert.equal(req.audio.speed, 0.9);

  const horrorShorts = getGenreDirectingInstructions('horror', 'shorts');
  assert.match(horrorShorts.roleDescription, /horror/i);
  assert.match(horrorShorts.structureGuidance, /Escalating Dread/i);

  const storyShorts = getGenreDirectingInstructions('story', 'shorts');
  assert.match(storyShorts.roleDescription, /storyteller/i);
  assert.match(storyShorts.structureGuidance, /Complication & Choice/i);
});

test('scheduler rotates channels alternately and spaces productions & YouTube publishes with cooldown gaps', async () => {
  const chA = channel({ id: 'rot-a', name: 'Channel A', automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '* * * * *', timezone: 'UTC', autoPublish: true } });
  const chB = channel({ id: 'rot-b', name: 'Channel B', automation: { enabled: true, approvalMode: 'automatic', scheduleCron: '* * * * *', timezone: 'UTC', autoPublish: true } });
  const ideasByChannel = {
    'rot-a': [
      { id: 'idea-a-ready', channelId: 'rot-a', status: 'ready', format: 'shorts', compositeScore: 30 },
      { id: 'idea-a-app', channelId: 'rot-a', status: 'approved', format: 'shorts', compositeScore: 32 },
    ],
    'rot-b': [
      { id: 'idea-b-ready', channelId: 'rot-b', status: 'ready', format: 'shorts', compositeScore: 30 },
      { id: 'idea-b-app', channelId: 'rot-b', status: 'approved', format: 'shorts', compositeScore: 32 },
    ],
  };
  const producedOrder = [];
  const publishedOrder = [];
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: chA }, { ownerId: 'acct-a', channel: chB }],
    listIdeas: async (_o, cid) => ideasByChannel[cid] || [],
    putChannel: async (_o, value) => {
      if (value.id === 'rot-a') Object.assign(chA, value);
      else Object.assign(chB, value);
    },
    putIdea: async (_o, idea) => {
      const list = ideasByChannel[idea.channelId];
      const idx = list.findIndex((i) => i.id === idea.id);
      if (idx >= 0) list[idx] = idea;
    },
  };
  const director = {
    brainstorm: async () => [],
    produce: async (_o, cid) => { producedOrder.push(cid); },
  };
  const publisher = {
    publishIdea: async (_o, cid, id) => {
      publishedOrder.push(cid);
      const item = ideasByChannel[cid].find((i) => i.id === id);
      item.status = 'published';
      item.updatedAt = new Date().toISOString();
      return { youtubeVideoId: `yt_${cid}` };
    },
  };
  const scheduler = new ChannelScheduler({
    store, director, videoService: {}, publisher,
    minProductionGapMs: 60_000, minPublishGapMs: 60_000, maxDailyYouTubeUploads: 5,
  });

  // Tick 1 at 10:00: produces rot-a and publishes rot-a (rot-b waits for cooldown gap)
  await scheduler.tick(new Date('2026-12-04T10:00:00.000Z'));
  assert.deepEqual(producedOrder, ['rot-a']);
  assert.deepEqual(publishedOrder, ['rot-a']);

  // Tick 2 at 10:00:30 (inside 60s gap): holds queue cleanly
  await scheduler.tick(new Date('2026-12-04T10:00:30.000Z'));
  assert.deepEqual(producedOrder, ['rot-a']);
  assert.deepEqual(publishedOrder, ['rot-a']);

  // Tick 3 at 10:01:05 (after 60s gap): alternates to rot-b!
  await scheduler.tick(new Date('2026-12-04T10:01:05.000Z'));
  assert.deepEqual(producedOrder, ['rot-a', 'rot-b']);
  assert.deepEqual(publishedOrder, ['rot-a', 'rot-b']);
  assert.equal(scheduler.getStatus().lastProducedChannelId, 'rot-b');
  assert.equal(scheduler.getStatus().lastPublishedChannelId, 'rot-b');
});

test('Shorts upload automatically links latest published Long-form video and repackagePublishedIdea updates YouTube title', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-funnel-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const videoPath = path.join(root, 'short.mp4');
  const thumbPath = path.join(root, 'thumb.png');
  await fs.writeFile(videoPath, 'mp4');
  await sharp({ create: { width: 720, height: 1280, channels: 3, background: '#111' } }).png().toFile(thumbPath);

  const env = {
    YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 'csec',
    YOUTUBE_REDIRECT_URI: 'https://studio.test/cb',
    YOUTUBE_OAUTH_STATE_SECRET: 's'.repeat(40), YOUTUBE_TOKEN_ENCRYPTION_KEY: 'e'.repeat(40),
  };
  let storedChannel = channel({ id: 'funnel-ch', language: 'hi', niche: 'Horror' });
  const ideas = [
    { id: 'idea-long-1', channelId: storedChannel.id, title: 'हवेली का असली सच | Full Story', format: 'landscape', status: 'published', youtubeVideoId: 'yt_long_777', publishedAt: '2026-12-03T18:00:00.000Z', updatedAt: '2026-12-03T18:00:00.000Z' },
    {
      id: 'idea-short-1', channelId: storedChannel.id, title: 'रात 2 बजे दरवाज़ा खुला | Horror Short',
      titleCandidates: [
        { text: 'रात 2 बजे दरवाज़ा खुला | Horror Short', angle: 'hook', score: 85, selected: true },
        { text: 'उस कमरे में क्या था? | Hindi Horror', angle: 'curiosity_gap', score: 88, selected: false },
      ],
      format: 'shorts', hookFormula: 'in_medias_res', spokenHook: 'रात दो बजे आवाज आई।', narrativeArc: 'Short terror',
      contentPillar: 'Horror', primaryKeyword: 'hindi horror', status: 'ready', videoId: 'vid_s1', youtubeVideoId: null,
      publishAt: null, error: null, createdAt: '2026-12-04T10:00:00.000Z', updatedAt: '2026-12-04T10:00:00.000Z',
    },
  ];
  const store = {
    getChannel: async () => storedChannel,
    putChannel: async (_o, ch) => { storedChannel = ch; },
    listIdeas: async () => ideas,
    getIdea: async (_o, id) => ideas.find((i) => i.id === id),
    putIdea: async (_o, idea) => {
      const idx = ideas.findIndex((i) => i.id === idea.id);
      if (idx >= 0) ideas[idx] = idea;
      return idea;
    },
  };
  let capturedDesc = '';
  let rescuedTitle = '';
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok', refresh_token: 'ref', expires_in: 3600 }), { status: 200 });
    if (u.includes('/youtube/v3/channels')) return new Response(JSON.stringify({ items: [{ id: 'UC_FUN', snippet: { title: 'Funnel' } }] }), { status: 200 });
    if (u.includes('uploadType=resumable')) {
      capturedDesc = JSON.parse(init.body).snippet.description;
      return new Response('', { status: 200, headers: { location: 'https://upload.example.com/put' } });
    }
    if (u.startsWith('https://upload.example.com/put')) return new Response(JSON.stringify({ id: 'yt_short_888' }), { status: 200 });
    if (u.includes('/thumbnails/set')) return new Response('{}', { status: 200 });
    if (u.includes('/youtube/v3/videos?part=snippet&id=')) return new Response(JSON.stringify({ items: [{ id: 'yt_short_888', snippet: { title: 'Old', categoryId: '27' } }] }), { status: 200 });
    if (u.includes('/youtube/v3/videos?part=snippet') && init.method === 'PUT') {
      rescuedTitle = JSON.parse(init.body).snippet.title;
      return new Response(JSON.stringify({ id: 'yt_short_888' }), { status: 200 });
    }
    throw new Error(`Unexpected ${u}`);
  };
  const publisher = new YouTubePublisherService({ store, videoService: { download: async () => videoPath, thumbnail: async () => thumbPath }, env, fetchImpl });
  const auth = new URL(await publisher.authorizationUrl('acct-a', storedChannel.id));
  await publisher.handleCallback({ code: 'c1', state: auth.searchParams.get('state') });

  const pub = await publisher.publishIdea('acct-a', storedChannel.id, 'idea-short-1');
  assert.equal(pub.youtubeVideoId, 'yt_short_888');
  assert.equal(pub.relatedVideo?.youtubeVideoId, 'yt_long_777');
  assert.doesNotMatch(capturedDesc, /youtube\.com\/watch\?v=yt_long_777/);
  assert.ok(ideas[1].publishedAt);

  const rescued = await publisher.repackagePublishedIdea('acct-a', storedChannel.id, 'idea-short-1');
  assert.equal(rescued.updated, true);
  assert.equal(rescuedTitle, 'उस कमरे में क्या था? | Hindi Horror');
});

test('fetched videos saved via recordMediaInBank are indexed and reused by video-only scene queries', async (t) => {
  const bankDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vid-bank-test-'));
  const srcVideo = path.join(bankDir, 'fetched-clip.mp4');
  await fs.writeFile(srcVideo, 'fake-mp4-bytes-for-bank-reuse');
  configureMediaBankDirectory(bankDir);
  t.after(async () => {
    configureMediaBankDirectory();
    await fs.rm(bankDir, { recursive: true, force: true });
  });

  const saved = await recordMediaInBank({
    filePath: srcVideo,
    type: 'video',
    description: 'Dark misty forest hallway at midnight',
    query: 'dark haunted forest night',
    source: 'pexels',
    label: 'Dark forest clip',
    width: 1080,
    height: 1920,
    inspection: { pixelInspected: true, visibleObjects: ['forest', 'trees'] },
    candidate: { durationSeconds: 8, tags: ['horror', 'night'] },
  });
  assert.ok(saved);
  assert.equal(saved.type, 'video');
  assert.equal(saved.orientation, 'portrait');
  assert.equal(saved.durationSeconds, 8);

  const directHits = await searchImageBank('dark haunted forest midnight', { mediaType: 'video', orientation: 'portrait', limit: 2 });
  assert.equal(directHits.length, 1);
  assert.equal(directHits[0].type, 'video');
  assert.equal(directHits[0].id, `media-bank_${saved.id}`);

  const providerHits = await localAssetProvider.search({
    preferredSource: 'video',
    allowImageFallback: false,
    activeQueries: ['dark haunted forest midnight'],
    activeQueryStage: 'SPECIFIC_VARIANT',
    stagedQueries: { specific: ['dark haunted forest midnight'], fallback: [] },
    constraints: { orientation: 'portrait' },
  });
  assert.equal(providerHits.length, 1);
  assert.equal(providerHits[0].type, 'video');
});

test('cron grace window catches new channels within 15m, manual_approval preserves slot when no approved idea exists, and drafts match day format', async () => {
  // 15-minute grace window on first run (lastScheduledAt === null)
  assert.equal(
    findDueCronSlot('0 9 * * *', new Date('2026-12-05T09:05:00.000Z'), 'UTC', null)?.toISOString(),
    '2026-12-05T09:00:00.000Z',
  );
  assert.equal(
    findDueCronSlot('0 9 * * *', new Date('2026-12-05T10:30:00.000Z'), 'UTC', null),
    null,
  );

  // manual_approval with 0 approved ideas brainstorms without claiming lastScheduledAt, then produces when approved
  const manualCh = channel({
    id: 'manual-grace-ch',
    automation: { enabled: true, approvalMode: 'manual_approval', scheduleCron: '0 9 * * *', timezone: 'UTC' },
  });
  const manualIdeas = [];
  let producedId = null;
  const store = {
    listAllChannels: async () => [{ ownerId: 'acct-a', channel: manualCh }],
    listIdeas: async () => manualIdeas,
    putChannel: async (_o, value) => Object.assign(manualCh, value),
    putIdea: async (_o, idea) => manualIdeas.push(idea),
  };
  const director = {
    brainstorm: async (_o, _c, { autoApprove }) => {
      const draft = { id: 'draft-1', channelId: manualCh.id, status: autoApprove ? 'approved' : 'draft', format: 'shorts', compositeScore: 30 };
      manualIdeas.push(draft);
      return [draft];
    },
    produce: async (_o, _c, id) => { producedId = id; },
  };
  const scheduler = new ChannelScheduler({ store, director, videoService: {}, minProductionGapMs: 60_000 });
  await scheduler.tick(new Date('2026-12-05T09:02:00.000Z'));
  assert.equal(manualIdeas.length, 1);
  assert.equal(manualCh.automation.lastScheduledAt, null, 'Slot must not be consumed before an idea is approved');
  assert.equal(producedId, null);

  manualIdeas[0].status = 'approved';
  await scheduler.tick(new Date('2026-12-05T09:04:00.000Z'));
  assert.equal(producedId, 'draft-1');
  assert.equal(scheduler.getStatus().lastProducedChannelId, manualCh.id);
  assert.ok(scheduler.getStatus().lastProductionAt);
});

test('UTC-normalized dynamic strategy planner scales past 12 channels across mixed timezones with pre-release alignment', () => {
  const zones = ['Asia/Calcutta', 'America/New_York', 'UTC', 'Europe/London'];
  const channels = Array.from({ length: 16 }, (_, idx) => channel({
    id: `scale-ch-${idx + 1}`,
    name: `Scale ${idx + 1}`,
    language: idx % 2 === 0 ? 'hi' : 'en',
    createdAt: new Date(Date.UTC(2026, 11, 1, idx, 0, 0)).toISOString(),
    automation: { enabled: true, timezone: zones[idx % zones.length], strategyMode: idx === 0 ? 'manual' : 'auto', scheduleCron: '0 12 * * *' },
  }));

  const synced = rebalancePortfolioStrategies(channels, { maxDailyUploads: 5, forceAll: true });
  assert.equal(synced.length, 16, 'forceAll re-syncs all 16 channels including previously manual channels');
  assert.ok(synced.every((ch) => ch.automation.strategyMode === 'auto'));
  // Every channel should have a valid 5-field cron and non-empty format days
  for (const ch of synced) {
    assert.equal(ch.automation.scheduleCron.split(/\s+/).length, 5);
    assert.ok(ch.automation.publishScheduleCron);
    assert.ok(ch.automation.shortsDays.length + ch.automation.landscapeDays.length >= 2);
  }
});

test('channel range mode passes durationRange without stretching toward max and fixed mode preserves exact duration', () => {
  const director = new ChannelDirectorService({ store: {}, videoService: {} });
  const rangeChannel = channel({
    productionDefaults: {
      durationMode: 'llm',
      durationRanges: { shorts: { min: 25, max: 60 }, landscape: { min: 120, max: 600 } },
    },
  });
  const fixedChannel = channel({
    productionDefaults: {
      durationMode: 'fixed',
      durationSeconds: 180,
    },
  });
  const idea = {
    id: 'idea-range-1',
    title: 'Why Bridges Hum In High Wind',
    format: 'landscape',
    durationSeconds: 340,
    hookFormula: 'hidden_mechanism',
    spokenHook: 'A bridge does not need an earthquake to tear itself apart.',
    narrativeArc: 'Hook -> Mechanism -> Proof -> Payoff',
    thumbnailConcept: 'Bridge deck vibrating in fog',
    whyThisIdea: 'Strong curiosity gap.',
    trafficStrategy: 'search_first',
    primaryKeyword: 'bridge resonance',
    packagingExperiment: { titleAngle: 'curiosity_gap', hookVariant: 'hidden_mechanism', thumbnailVariant: 'object_closeup', hypothesis: 'test' },
  };

  const autoReq = CreateVideoRequestSchema.parse(director.buildVideoRequest(rangeChannel, idea));
  assert.equal(autoReq.output.durationMode, 'auto');
  assert.equal(autoReq.output.durationSeconds, undefined);
  assert.deepEqual(autoReq.output.durationRange, { min: 120, max: 600 });

  const fixedReq = CreateVideoRequestSchema.parse(director.buildVideoRequest(fixedChannel, idea));
  assert.equal(fixedReq.output.durationMode, 'exact');
  assert.equal(fixedReq.output.durationSeconds, 180);

  // Range budget allows any natural story >= range.min without forcing expansion up to target*0.95
  const budget = calculateDurationBudget({
    targetDurationSec: 340,
    format: 'landscape',
    durationRange: { min: 120, max: 600 },
  });
  assert.equal(budget.allowedMinDuration, 120);
  assert.equal(budget.allowedMaxDuration, 600);
  assert.ok(budget.minWords < budget.targetWords, 'minWords should reflect range.min rather than forcing expansion to target');
});

test('SEO packaging optimizes English & Hindi titles, descriptions, chapters, tags, and pinned comments', async () => {
  // 1. Keyword front-loading & thumbnail anti-duplication in scoreTitle
  const frontLoaded = scoreTitle('Dopamine Detox: Why Your Brain Resists Focus', {
    primaryKeyword: 'dopamine detox',
    format: 'landscape',
    thumbnailOverlayText: 'YOUR BRAIN RESISTS',
  });
  const duplicated = scoreTitle('YOUR BRAIN RESISTS', {
    primaryKeyword: 'dopamine detox',
    format: 'shorts',
    thumbnailOverlayText: 'YOUR BRAIN RESISTS',
  });
  assert.ok(frontLoaded > duplicated);

  // 2. Graceful null when offline/unconfigured
  assert.equal(await generateSeoPackage({ title: 'Test' }, { llm: null }), null);

  // 3. LLM SEO package for bilingual Hindi video
  const seoPackage = await generateSeoPackage(
    {
      title: 'दिमाग एक ही गलती बार-बार क्यों करता है? | Brain Habits',
      topic: 'Why your brain repeats habits',
      niche: 'Psychology',
      language: 'hi',
      scenes: [{ narration: 'हमारा दिमाग ऑटोपायलट पर चलने के लिए बना है।' }],
    },
    {
      format: 'landscape',
      metadata: { primaryKeyword: 'brain habits psychology' },
      llm: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'test' },
      call: async () => ({
        seoHook: 'Understand brain habits psychology and why your mind repeats the exact same mistakes on autopilot.',
        keyTakeaways: ['How basal ganglia locks habits', 'Why willpower fails under stress', 'The 3-step cue reset'],
        bilingualSummary: 'Learn brain habits psychology and habit loop science explained simply in Hindi and Hinglish.',
        seoTags: ['brain habits psychology', 'dimag kaise kaam karta hai', 'मनोविज्ञान हिंदी', 'habit loop'],
        pinnedComment: 'आपकी कौन-सी आदत सबसे ज़्यादा रिपीट होती है? नीचे बताएं!',
        ctaLine: 'ऐसे ही विज्ञान और मनोविज्ञान वीडियो के लिए सब्सक्राइब करें! | Subscribe for more!',
      }),
    },
  );
  assert.ok(seoPackage);
  assert.equal(seoPackage.keyTakeaways.length, 3);
  assert.ok(seoPackage.seoTags.includes('dimag kaise kaam karta hai'));

  // 4. generateVideoPackage preserves channel-director title, formats >=3 spaced chapters, and omits robotic labels
  const pkg = generateVideoPackage(
    {
      title: 'Fallback Plan Title That Should Not Override',
      topic: 'Why your brain repeats habits',
      niche: 'Psychology',
      language: 'hi',
      script: 'हमारा दिमाग ऑटोपायलट पर चलता है।',
      scenes: [
        { id: 's1', narration: 'Intro', section: true },
        { id: 's2', narration: 'Too close beat', section: true },
        { id: 's3', title: 'Habit Loop Trigger', narration: 'Cue and routine.', section: true },
        { id: 's4', title: 'Resetting The Cue', narration: 'How to break it.', section: true },
      ],
    },
    {
      fps: 30,
      clips: [
        { sceneId: 's1', from: 0 },
        { sceneId: 's2', from: 150 }, // 5s (<10s from 0s, filtered out of chapter block)
        { sceneId: 's3', from: 450 }, // 15s
        { sceneId: 's4', from: 1200 }, // 40s
      ],
    },
    {
      format: 'landscape',
      metadata: {
        source: 'channel-director',
        title: 'दिमाग एक ही गलती बार-बार क्यों करता है? | Brain Habits',
        primaryKeyword: 'brain habits psychology',
      },
      seoPackage,
    },
  );

  assert.equal(pkg.title, 'दिमाग एक ही गलती बार-बार क्यों करता है? | Brain Habits');
  assert.doesNotMatch(pkg.description, /🔎 Topic:/);
  assert.match(pkg.description, /📌 इस वीडियो में जानें:/);
  assert.match(pkg.description, /00:00 - Brain habits psychology/);
  assert.match(pkg.description, /00:15 - Habit Loop Trigger/);
  assert.doesNotMatch(pkg.description, /00:05 -/);
  assert.ok(pkg.tags.includes('dimag kaise kaam karta hai'));
  assert.ok(pkg.pinnedComment.length > 0);
});

test('portfolio strategy defaults to 2 long videos and 4 shorts per week and scales when cadence increases', () => {
  const channels = Array.from({ length: 4 }, (_, idx) => channel({
    id: `cadence-ch-${idx + 1}`,
    name: `Cadence ${idx + 1}`,
    createdAt: new Date(Date.UTC(2026, 11, 1, idx, 0, 0)).toISOString(),
    automation: { enabled: true, strategyMode: 'auto', scheduleCron: '0 12 * * *' },
  }));

  const defaultPlan = rebalancePortfolioStrategies(channels, { forceAll: true });
  assert.equal(defaultPlan.length, 4);
  for (const ch of defaultPlan) {
    assert.equal(ch.automation.landscapeDays.length, 2);
    assert.equal(ch.automation.shortsDays.length, 4);
    const overlap = ch.automation.landscapeDays.filter((d) => ch.automation.shortsDays.includes(d));
    assert.equal(overlap.length, 0, '2 long + 4 shorts should occupy 6 distinct days without overlap');
  }

  const boostedPlan = rebalancePortfolioStrategies(defaultPlan, {
    landscapePerWeek: 3,
    shortsPerWeek: 4,
    forceAll: true,
  });
  assert.equal(boostedPlan.length, 4);
  for (const ch of boostedPlan) {
    assert.equal(ch.automation.landscapeDays.length, 3);
    assert.equal(ch.automation.shortsDays.length, 4);
  }
});

test('schedule overview returns recent channel video production invocations with job timestamps', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sched-inv-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ChannelStore({ rootDir: root });
  await store.init();
  await store.putChannel('acct-a', channel({ id: 'ch-inv-1', name: 'Science Channel' }));
  await store.putIdea('acct-a', {
    id: 'idea-inv-1',
    channelId: 'ch-inv-1',
    title: 'Why Ice Floats',
    format: 'shorts',
    durationSeconds: 35,
    hookFormula: 'contradiction_claim',
    spokenHook: 'Ice should sink, yet it floats.',
    narrativeArc: 'Hook -> Mechanism -> Payoff',
    contentPillar: 'physics',
    retentionScore: 85,
    titleScore: 82,
    status: 'producing',
    videoId: 'vid-inv-1',
    createdAt: '2026-12-05T09:55:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.ownerId = 'acct-a'; next(); });
  app.use('/v1', createChannelApiRouter({
    store,
    director: {},
    videoService: {
      get: async (_owner, id) => (id === 'vid-inv-1' ? { id, status: 'processing', currentStage: 'tts', createdAt: '2026-12-05T10:02:15.000Z' } : null),
    },
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const res = await fetch(`${base}/schedule/overview`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.invocations.length, 1);
  assert.equal(body.invocations[0].channelName, 'Science Channel');
  assert.equal(body.invocations[0].invokedAt, '2026-12-05T10:02:15.000Z');
  assert.equal(body.invocations[0].currentStage, 'tts');
});

test('representative 10-niche metadata generation produces natural titles, descriptions, tags, thumbnails, and SRT/VTT exports', async () => {
  const niches = [
    { id: 'en-psych', name: 'Mind Mechanics', niche: 'psychology and human behavior', language: 'en', contentType: 'psychology', format: 'landscape', topic: 'Why your brain replays awkward memories at night', primaryKeyword: 'intrusive memory loops' },
    { id: 'hi-psych', name: 'Manas Lab', niche: 'Hindi psychology and habits', language: 'hi', contentType: 'psychology', format: 'landscape', topic: 'रात को पुरानी बातें बार-बार क्यों याद आती हैं', primaryKeyword: 'overthinking psychology hindi', forcedHindiTitle: 'रात को पुरानी बातें बार-बार क्यों याद आती हैं?' },
    { id: 'hi-horror', name: 'Raat Ki Kahani', niche: 'Hindi horror stories', language: 'hi', contentType: 'horror', format: 'shorts', topic: 'पुणे के पुराने बंगले की आख़िरी रात', primaryKeyword: 'hindi horror story', forcedHindiTitle: 'पुणे के पुराने बंगले की आख़िरी रात' },
    { id: 'finance', name: 'Compound Path', niche: 'personal finance and investing', language: 'en', contentType: 'finance', format: 'landscape', topic: 'Why index funds beat most active traders over 20 years', primaryKeyword: 'index fund investing' },
    { id: 'science', name: 'Cosmos Brief', niche: 'science and physics', language: 'en', contentType: 'science', format: 'landscape', topic: 'Why neutron stars spin hundreds of times per second', primaryKeyword: 'neutron star physics' },
    { id: 'health', name: 'Body Signals', niche: 'evidence-based health', language: 'en', contentType: 'explainer', format: 'landscape', topic: 'What afternoon fatigue reveals about circadian rhythm', primaryKeyword: 'afternoon fatigue circadian' },
    { id: 'sleep-history', name: 'Quiet Centuries', niche: 'history for sleep and bedtime', language: 'en', contentType: 'meditation', format: 'landscape', topic: 'A quiet walk through ancient Alexandria libraries', primaryKeyword: 'history for sleep alexandria' },
    { id: 'philosophy', name: 'First Principles', niche: 'philosophy', language: 'en', contentType: 'explainer', format: 'landscape', topic: 'What Plato meant by the shadow on the cave wall', primaryKeyword: 'plato allegory of the cave' },
    { id: 'stoicism', name: 'Daily Stoa', niche: 'Stoicism and resilience', language: 'en', contentType: 'motivational', format: 'shorts', topic: 'Marcus Aurelius on controlling your morning reaction', primaryKeyword: 'marcus aurelius stoicism' },
    { id: 'books', name: 'Page Distilled', niche: 'book summaries', language: 'en', contentType: 'explainer', format: 'landscape', topic: 'Core mental models from Thinking Fast and Slow', primaryKeyword: 'thinking fast and slow summary' },
  ];

  for (const cfg of niches) {
    const ch = channel({
      id: cfg.id,
      name: cfg.name,
      niche: cfg.niche,
      language: cfg.language,
      contentPillars: [cfg.primaryKeyword],
      productionDefaults: { contentType: cfg.contentType, formats: [cfg.format] },
    });
    const [idea] = await brainstormGrowthIdeas(ch, { count: 1, useAi: false, preferredFormat: cfg.format });
    const chosenTitle = cfg.forcedHindiTitle || idea.title;
    const pkg = generateVideoPackage({
      title: chosenTitle,
      topic: cfg.topic,
      niche: cfg.niche,
      language: cfg.language,
      contentType: cfg.contentType,
      script: cfg.language === 'hi'
        ? `${cfg.topic}। यह कहानी हमें सोचने पर मजबूर करती है कि हमारा मन कैसे काम करता है।`
        : `${cfg.topic}. A focused breakdown exploring the mechanism and real-world evidence.`,
      scenes: [
        { id: 's1', narration: 'Opening scene.', section: true },
        { id: 's2', title: 'Core Mechanism', narration: 'Middle scene.', section: true },
        { id: 's3', title: 'Final Takeaway', narration: 'Closing scene.', section: true, purpose: 'payoff' },
      ],
    }, {
      fps: 30,
      clips: [
        { sceneId: 's1', from: 0 },
        { sceneId: 's2', from: 450 },
        { sceneId: 's3', from: 1050 },
      ],
    }, {
      format: cfg.format,
      metadata: {
        source: 'channel-director',
        title: chosenTitle,
        primaryKeyword: cfg.primaryKeyword,
        contentType: cfg.contentType,
        thumbnailOverlayText: cfg.contentType === 'meditation' ? '' : undefined,
        thumbnailTextMode: cfg.contentType === 'meditation' ? 'none' : 'overlay',
      },
    });

    assert.ok(pkg.title.length <= 100, `${cfg.id} title must obey 100-char YouTube limit`);
    assert.ok(pkg.description.length > 20, `${cfg.id} description must be populated`);
    assert.doesNotMatch(pkg.description, /🔎 Topic:/, `${cfg.id} must not leak robotic Topic label`);
    if (cfg.forcedHindiTitle) {
      assert.ok(!pkg.title.includes(' | '), `${cfg.id} should not force English pipe suffix`);
      assert.match(pkg.description, /[A-Za-z]{4,}/, `${cfg.id} description should still carry English searchability`);
    }
    if (cfg.id === 'finance' || cfg.id === 'health') {
      assert.match(pkg.description, /Disclaimer:/i);
    }
    if (cfg.id === 'sleep-history') {
      assert.equal(pkg.thumbnails[0].overlayText, '');
    }
  }

  const srt = exportSrt([{ startFrame: 0, endFrame: 45, text: 'Hello world' }], 30);
  const vtt = exportVtt([{ startFrame: 0, endFrame: 45, text: 'Hello world' }], 30);
  assert.match(srt, /00:00:00,000 --> 00:00:01,500/);
  assert.match(vtt, /^WEBVTT[\s\S]*00:00:00\.000 --> 00:00:01\.500/);
});
