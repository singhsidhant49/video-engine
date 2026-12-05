import { rankGrowthIdeas } from '../services/youtubeGrowthService.js';
import { getMaxDailyYouTubeUploads, preferredFormatForDay } from '../services/channelStrategyPlanner.js';
import { isAutomaticallyRetryableFailure } from './videoJobService.js';

function isRateLimitError(error) {
  const msg = String(error?.message || error || '');
  const code = String(error?.code || '');
  return /429|rate limit|too many requests|quotaExceeded|cooldown/i.test(`${code} ${msg}`);
}

function parseRetryDelayMs(error, fallbackMs = 15 * 60_000) {
  const explicit = Number(error?.retryAfterSeconds || error?.retryAfter || 0);
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(6 * 60 * 60_000, explicit * 1000);
  const match = String(error?.message || '').match(/(\d+)\s*(?:s|sec|second)/i);
  if (match) return Math.min(6 * 60 * 60_000, Math.max(30_000, Number(match[1]) * 1000));
  return fallbackMs;
}

const FIELD_RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

export function parseCronField(field, min, max) {
  const values = new Set();
  for (const segment of String(field).split(',')) {
    const [rangePart, stepPart] = segment.split('/');
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron step: ${segment}`);
    let start; let end;
    if (rangePart === '*') { start = min; end = max; }
    else if (rangePart.includes('-')) [start, end] = rangePart.split('-').map(Number);
    else start = end = Number(rangePart);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) throw new Error(`Invalid cron field: ${segment}`);
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

export function parseCron(expression) {
  const fields = String(expression).trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Cron must have exactly five fields: minute hour day month weekday');
  return fields.map((field, index) => {
    const values = parseCronField(field, ...FIELD_RANGES[index]);
    if (index === 4 && values.has(7)) { values.delete(7); values.add(0); }
    return values;
  });
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short',
  }).formatToParts(date).reduce((all, part) => ({ ...all, [part.type]: part.value }), {});
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return [Number(parts.minute), Number(parts.hour) % 24, Number(parts.day), Number(parts.month), weekdays[parts.weekday]];
}

function cronMatches(expression, date, timeZone) {
  const fields = String(expression).trim().split(/\s+/);
  const sets = parseCron(expression);
  const parts = zonedParts(date, timeZone);
  const baseMatches = sets[0].has(parts[0]) && sets[1].has(parts[1]) && sets[3].has(parts[3]);
  const dayOfMonthMatches = sets[2].has(parts[2]);
  const dayOfWeekMatches = sets[4].has(parts[4]);
  const dayMatches = fields[2] === '*' ? dayOfWeekMatches : (fields[4] === '*' ? dayOfMonthMatches : (dayOfMonthMatches || dayOfWeekMatches));
  return baseMatches && dayMatches;
}

export function isCronDue(expression, date = new Date(), timeZone = 'UTC', lastScheduledAt = null) {
  if (!cronMatches(expression, date, timeZone)) return false;
  if (!lastScheduledAt) return true;
  return Math.floor(new Date(lastScheduledAt).getTime() / 60_000) < Math.floor(date.getTime() / 60_000);
}

export function findDueCronSlot(expression, date = new Date(), timeZone = 'UTC', lastScheduledAt = null, maxLookbackMinutes = 10_080, firstRunGraceMinutes = 15) {
  const currentMinute = Math.floor(date.getTime() / 60_000);
  const lastMinute = lastScheduledAt ? Math.floor(new Date(lastScheduledAt).getTime() / 60_000) : null;
  if (cronMatches(expression, date, timeZone) && (lastMinute === null || lastMinute < currentMinute)) return new Date(currentMinute * 60_000);
  if (lastMinute === null || !Number.isFinite(lastMinute)) {
    const graceFloor = currentMinute - Math.max(0, Number(firstRunGraceMinutes) || 0);
    for (let minute = currentMinute - 1; minute >= graceFloor; minute--) {
      const candidate = new Date(minute * 60_000);
      if (cronMatches(expression, candidate, timeZone)) return candidate;
    }
    return null;
  }
  const floor = Math.max(lastMinute + 1, currentMinute - Math.max(1, maxLookbackMinutes));
  for (let minute = currentMinute - 1; minute >= floor; minute--) {
    const candidate = new Date(minute * 60_000);
    if (cronMatches(expression, candidate, timeZone)) return candidate;
  }
  return null;
}

/**
 * Find the next collision-free future calendar publish slot matching a channel's
 * cron expression and timezone.
 */
export function findNextPublishSlot({
  expression,
  timeZone = 'UTC',
  from = new Date(),
  minLeadMinutes = 60,
  occupiedIsoDates = [],
  maxLookaheadDays = 60,
} = {}) {
  const sets = parseCron(expression);
  const fields = String(expression).trim().split(/\s+/);
  const occupiedMinutes = occupiedIsoDates
    .map((value) => Date.parse(value))
    .filter(Number.isFinite)
    .map((ms) => Math.floor(ms / 60_000));
  const startMinute = Math.ceil((from.getTime() + (Math.max(5, Number(minLeadMinutes) || 60) * 60_000)) / 60_000);
  const maxMinute = startMinute + (Math.max(1, maxLookaheadDays) * 1440);
  const isOccupied = (minute) => occupiedMinutes.some((taken) => Math.abs(taken - minute) < 30);

  for (let minute = startMinute; minute <= maxMinute; minute++) {
    const candidate = new Date(minute * 60_000);
    const parts = zonedParts(candidate, timeZone);
    if (!sets[3].has(parts[3])) {
      minute += 23 * 60;
      continue;
    }
    const dayMatches = fields[2] === '*'
      ? sets[4].has(parts[4])
      : (fields[4] === '*' ? sets[2].has(parts[2]) : (sets[2].has(parts[2]) || sets[4].has(parts[4])));
    if (!dayMatches) {
      minute += 59;
      continue;
    }
    if (!sets[1].has(parts[1])) {
      minute += 59 - parts[0];
      continue;
    }
    if (!sets[0].has(parts[0])) continue;
    if (!isOccupied(minute)) return candidate.toISOString();
  }
  return new Date(startMinute * 60_000).toISOString();
}

export class ChannelScheduler {
  constructor({ store, director, videoService, publisher = null, publishingEnabled = Boolean(publisher), intervalMs = 30_000, maxDailyYouTubeUploads = getMaxDailyYouTubeUploads(), minProductionGapMs = Number(process.env.CHANNEL_MIN_PRODUCTION_GAP_MS ?? (process.env.NODE_ENV === 'test' ? 0 : 720_000)), minPublishGapMs = Number(process.env.CHANNEL_MIN_PUBLISH_GAP_MS ?? (process.env.NODE_ENV === 'test' ? 0 : 600_000)), settingsStore = null }) {
    this.store = store; this.director = director; this.videoService = videoService; this.publisher = publisher; this.publishingEnabled = publishingEnabled; this.intervalMs = intervalMs;
    this.settingsStore = settingsStore;
    this.maxDailyYouTubeUploads = maxDailyYouTubeUploads;
    this.minProductionGapMs = Math.max(0, Number(minProductionGapMs) || 0);
    this.minPublishGapMs = Math.max(0, Number(minPublishGapMs) || 0);
    this.lastProductionAt = 0;
    this.lastPublishedAt = 0;
    this.lastProducedChannelId = null;
    this.lastPublishedChannelId = null;
    this.rateLimitHoldUntil = 0;
    this.youtubeQuotaHoldUntil = 0;
    this.timer = null; this.running = false;
  }
  getStatus() {
    const now = Date.now();
    return {
      minProductionGapMs: this.minProductionGapMs,
      minPublishGapMs: this.minPublishGapMs,
      lastProductionAt: this.lastProductionAt ? new Date(this.lastProductionAt).toISOString() : null,
      nextProductionEligibleAt: this.lastProductionAt && this.minProductionGapMs
        ? new Date(Math.max(now, this.lastProductionAt + this.minProductionGapMs)).toISOString()
        : null,
      lastPublishedAt: this.lastPublishedAt ? new Date(this.lastPublishedAt).toISOString() : null,
      nextPublishEligibleAt: this.lastPublishedAt && this.minPublishGapMs
        ? new Date(Math.max(now, this.lastPublishedAt + this.minPublishGapMs)).toISOString()
        : null,
      lastProducedChannelId: this.lastProducedChannelId,
      lastPublishedChannelId: this.lastPublishedChannelId,
      rateLimitHoldUntil: this.rateLimitHoldUntil && this.rateLimitHoldUntil > now ? new Date(this.rateLimitHoldUntil).toISOString() : null,
      youtubeQuotaHoldUntil: this.youtubeQuotaHoldUntil && this.youtubeQuotaHoldUntil > now ? new Date(this.youtubeQuotaHoldUntil).toISOString() : null,
      maxDailyYouTubeUploads: this.maxDailyYouTubeUploads,
    };
  }
  start() { if (!this.timer) { this.timer = setInterval(() => void this.tick(), this.intervalMs); this.timer.unref?.(); void this.tick(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async tick(at = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const rawEntries = await this.store.listAllChannels();
      // Refresh portfolio pacing settings from StudioSettingsStore when configured
      if (this.settingsStore && typeof this.settingsStore.get === 'function' && rawEntries.length) {
        const primaryOwner = rawEntries[0].ownerId;
        const ownerSettings = await this.settingsStore.get(primaryOwner).catch(() => null);
        const autoCfg = ownerSettings?.automation;
        if (autoCfg) {
          if (Number.isFinite(autoCfg.minProductionGapMinutes) && process.env.CHANNEL_MIN_PRODUCTION_GAP_MS == null && process.env.NODE_ENV !== 'test') {
            this.minProductionGapMs = autoCfg.minProductionGapMinutes * 60_000;
          }
          if (Number.isFinite(autoCfg.minPublishGapMinutes) && process.env.CHANNEL_MIN_PUBLISH_GAP_MS == null && process.env.NODE_ENV !== 'test') {
            this.minPublishGapMs = autoCfg.minPublishGapMinutes * 60_000;
          }
          if (Number.isFinite(autoCfg.maxDailyYouTubeUploads) && process.env.YOUTUBE_MAX_DAILY_UPLOADS == null) {
            this.maxDailyYouTubeUploads = autoCfg.maxDailyYouTubeUploads;
          }
        }
      }
      // Restore lastProductionAt once on fresh server boot from persisted successful channel schedules
      if (!this.bootHydrated) {
        this.bootHydrated = true;
        if (!this.lastProductionAt && this.minProductionGapMs > 0 && rawEntries.length) {
          let latestMs = 0;
          let latestChId = null;
          for (const entry of rawEntries) {
            if (entry.channel.automation?.lastError) continue;
            const ts = entry.channel.automation?.lastScheduledAt ? Date.parse(entry.channel.automation.lastScheduledAt) : 0;
            if (Number.isFinite(ts) && ts > latestMs) {
              latestMs = ts;
              latestChId = entry.channel.id;
            }
          }
          if (latestMs && latestMs <= at.getTime()) {
            this.lastProductionAt = latestMs;
            this.lastProducedChannelId = latestChId;
          }
        }
      }
      const priorityRank = { high: 0, normal: 1, low: 2 };
      // Fair alternating rotation: least-recently-scheduled channel goes first, pushing the just-produced channel to the back.
      const allEntries = [...rawEntries].sort((a, b) => {
        const aJustRan = a.channel.id === this.lastProducedChannelId ? 1 : 0;
        const bJustRan = b.channel.id === this.lastProducedChannelId ? 1 : 0;
        if (aJustRan !== bJustRan) return aJustRan - bJustRan;
        const aTime = a.channel.automation?.lastScheduledAt ? Date.parse(a.channel.automation.lastScheduledAt) : 0;
        const bTime = b.channel.automation?.lastScheduledAt ? Date.parse(b.channel.automation.lastScheduledAt) : 0;
        if (aTime !== bTime) return aTime - bTime;
        return (priorityRank[a.channel.automation?.queuePriority || 'normal'] ?? 1)
          - (priorityRank[b.channel.automation?.queuePriority || 'normal'] ?? 1);
      });
      const todayKey = at.toISOString().slice(0, 10);
      const ownerUploadsToday = new Map();
      for (const { ownerId, channel } of allEntries) {
        if (this.publisher && this.publishingEnabled && channel.youtube?.connected) {
          const ideas = await this.store.listIdeas(ownerId, channel.id).catch(() => []);
          const count = ideas.filter((i) => i.status === 'published' && String(i.publishedAt || i.updatedAt || '').slice(0, 10) === todayKey).length;
          ownerUploadsToday.set(ownerId, (ownerUploadsToday.get(ownerId) || 0) + count);
        }
      }
      for (const { ownerId, channel } of allEntries) {
        try {
          await this.#syncIdeas(ownerId, channel, at, ownerUploadsToday);
        } catch (error) {
          console.error(`Channel status synchronization failed for ${channel.id}:`, error);
          continue;
        }
        try { await this.#syncAnalyticsIfDue(ownerId, channel, at); }
        catch (error) { console.error(`YouTube Analytics synchronization failed for ${channel.id}:`, error); }
        const automation = channel.automation;
        if (!automation.enabled) continue;
        if (this.rateLimitHoldUntil && at.getTime() < this.rateLimitHoldUntil) continue;
        if (this.minProductionGapMs && this.lastProductionAt && (at.getTime() - this.lastProductionAt) < this.minProductionGapMs) continue;
        try {
          const nextRetry = automation.nextRetryAt ? new Date(automation.nextRetryAt) : null;
          if (nextRetry && nextRetry > at) continue;
          const retryDue = Boolean(nextRetry && automation.retrySlotAt && nextRetry <= at);
          const dueSlot = retryDue
            ? new Date(automation.retrySlotAt)
            : findDueCronSlot(automation.scheduleCron, at, automation.timezone, automation.lastScheduledAt);
          if (!dueSlot) continue;
          const backlog = await this.store.listIdeas(ownerId, channel.id);
          const dayFormat = preferredFormatForDay(channel, dueSlot);
          const prioritizeByDayFormat = (list) => {
            if (!dayFormat) return list;
            const matching = list.filter((item) => item.format === dayFormat);
            const rest = list.filter((item) => item.format !== dayFormat);
            return [...matching, ...rest];
          };
          let ideas = prioritizeByDayFormat(rankGrowthIdeas(backlog.filter((idea) => idea.status === 'approved')));
          if (automation.approvalMode === 'manual_approval' && !ideas.length) {
            if (!backlog.some((idea) => idea.status === 'draft')) {
              const drafts = await this.director.brainstorm(ownerId, channel.id, { count: 3, autoApprove: false, preferredFormat: dayFormat });
              if (!drafts.length) throw new Error('No reviewable idea was available for this schedule');
            }
            continue;
          }
          // Claim this minute before enqueueing. The idempotency key in produce is the second line of defense.
          const claimed = retryDue
            ? channel
            : typeof this.store.claimSchedule === 'function'
              ? await this.store.claimSchedule(ownerId, channel.id, dueSlot)
              : { ...channel, automation: { ...automation, lastScheduledAt: dueSlot.toISOString(), lastError: null }, updatedAt: at.toISOString() };
          if (!claimed) continue;
          Object.assign(channel, claimed);
          if (typeof this.store.claimSchedule !== 'function') await this.store.putChannel(ownerId, channel);
          if (automation.approvalMode === 'manual_approval') {
            await this.director.produce(ownerId, channel.id, ideas[0].id);
            this.lastProductionAt = at.getTime();
            this.lastProducedChannelId = channel.id;
            await this.#markScheduleSuccess(ownerId, channel, at);
            continue;
          }
          if (!ideas.length) {
            const draft = prioritizeByDayFormat(rankGrowthIdeas(backlog.filter((idea) => idea.status === 'draft')))[0];
            if (draft) {
              const approved = { ...draft, status: 'approved', updatedAt: at.toISOString() };
              await this.store.putIdea(ownerId, approved); ideas = [approved];
            }
          }
          let freshIdeas = [];
          if (!ideas.length) {
            freshIdeas = prioritizeByDayFormat(rankGrowthIdeas(await this.director.brainstorm(ownerId, channel.id, { count: 3, autoApprove: true, preferredFormat: dayFormat })));
            ideas = freshIdeas;
          }
          if (!ideas[0]) throw new Error('No eligible idea was available for this schedule');
          let targetIdea = ideas[0];
          if (automation.autoScheduleCalendar !== false && !targetIdea.publishAt && typeof this.store.putIdea === 'function') {
            const occupiedIsoDates = [...backlog, ...freshIdeas]
              .filter((item) => item.id !== targetIdea.id && item.publishAt && item.status !== 'rejected')
              .map((item) => item.publishAt);
            const publishAt = findNextPublishSlot({
              expression: automation.publishScheduleCron || automation.scheduleCron,
              timeZone: automation.timezone,
              from: at,
              minLeadMinutes: automation.minLeadMinutes ?? 60,
              occupiedIsoDates,
            });
            targetIdea = { ...targetIdea, publishAt, updatedAt: at.toISOString() };
            await this.store.putIdea(ownerId, targetIdea);
          }
          await this.director.produce(ownerId, channel.id, targetIdea.id);
          this.lastProductionAt = at.getTime();
          this.lastProducedChannelId = channel.id;
          if (automation.autoReplenishIdeas !== false && typeof this.director.brainstorm === 'function') {
            const allKnown = new Map([...backlog, ...freshIdeas].map((item) => [item.id, item]));
            const remainingBacklog = [...allKnown.values()].filter((item) => item.id !== targetIdea.id && ['draft', 'approved'].includes(item.status)).length;
            if (remainingBacklog < 2) {
              await this.director.brainstorm(ownerId, channel.id, { count: 3, autoApprove: true }).catch(() => { });
            }
          }
          await this.#markScheduleSuccess(ownerId, channel, at);
        } catch (error) {
          await this.#markScheduleFailure(ownerId, channel, at, error);
          console.error(`Channel schedule failed for ${channel.id}:`, error);
        }
      }
    } finally { this.running = false; }
  }

  async #markScheduleSuccess(ownerId, channel, at) {
    if (!channel.automation.lastError && !channel.automation.nextRetryAt && !channel.automation.consecutiveFailures) return;
    channel.automation = {
      ...channel.automation,
      lastError: null,
      consecutiveFailures: 0,
      retrySlotAt: null,
      nextRetryAt: null,
    };
    channel.updatedAt = at.toISOString();
    await this.store.putChannel(ownerId, channel);
  }

  async #markScheduleFailure(ownerId, channel, at, error) {
    if (error?.code === 'OWNER_QUEUE_LIMIT_EXCEEDED' || error?.code === 'CHANNEL_QUEUE_LIMIT_EXCEEDED' || isRateLimitError(error)) {
      const holdMs = isRateLimitError(error) ? parseRetryDelayMs(error, 15 * 60_000) : 120_000;
      if (isRateLimitError(error)) this.rateLimitHoldUntil = Math.max(this.rateLimitHoldUntil, at.getTime() + holdMs);
      channel.automation = {
        ...channel.automation,
        lastError: String(error.message || error).slice(0, 1_000),
        retrySlotAt: channel.automation.retrySlotAt || channel.automation.lastScheduledAt || at.toISOString(),
        nextRetryAt: new Date(at.getTime() + holdMs).toISOString(),
      };
      channel.updatedAt = at.toISOString();
      await this.store.putChannel(ownerId, channel).catch(() => { });
      return;
    }
    const failures = Math.min(20, Number(channel.automation.consecutiveFailures || 0) + 1);
    const canRetry = failures < 5;
    const delayMs = Math.min(6 * 60 * 60_000, 30_000 * (2 ** (failures - 1)));
    channel.automation = {
      ...channel.automation,
      lastError: String(error.message || error).slice(0, 1_000),
      consecutiveFailures: failures,
      retrySlotAt: canRetry ? (channel.automation.retrySlotAt || channel.automation.lastScheduledAt || at.toISOString()) : null,
      nextRetryAt: canRetry ? new Date(at.getTime() + delayMs).toISOString() : null,
    };
    channel.updatedAt = at.toISOString();
    await this.store.putChannel(ownerId, channel).catch(() => { });
  }

  async #syncIdeas(ownerId, channel, at = new Date(), ownerUploadsToday = new Map()) {
    const tryAutoPublish = async (idea) => {
      if (!channel.automation.autoPublish || !this.publisher || !this.publishingEnabled) return;
      if (this.youtubeQuotaHoldUntil && at.getTime() < this.youtubeQuotaHoldUntil) return;
      if (this.minPublishGapMs && this.lastPublishedAt && (at.getTime() - this.lastPublishedAt) < this.minPublishGapMs) return;
      const usedToday = ownerUploadsToday.get(ownerId) || 0;
      if (usedToday >= this.maxDailyYouTubeUploads) {
        console.warn(`YouTube daily quota guard active (${usedToday}/${this.maxDailyYouTubeUploads} uploads today); holding ${idea.id} for next day.`);
        return;
      }
      try {
        await this.publisher.publishIdea(ownerId, channel.id, idea.id);
        this.lastPublishedAt = at.getTime();
        this.lastPublishedChannelId = channel.id;
        ownerUploadsToday.set(ownerId, usedToday + 1);
      } catch (error) {
        if (/quotaExceeded|429|rate limit/i.test(String(error?.message || ''))) {
          const nextUtcMidnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1, 0, 15, 0, 0);
          this.youtubeQuotaHoldUntil = nextUtcMidnight;
          console.warn(`YouTube API quota/rate limit reached; holding auto-publishes until ${new Date(nextUtcMidnight).toISOString()}`);
          return;
        }
        console.error(`Automatic YouTube publish failed for ${idea.id}:`, error);
      }
    };
    for (const idea of await this.store.listIdeas(ownerId, channel.id)) {
      if (idea.status === 'publishing') {
        const updatedMs = idea.updatedAt ? Date.parse(idea.updatedAt) : 0;
        if (updatedMs && (at.getTime() - updatedMs) > 45 * 60_000) {
          await this.store.putIdea(ownerId, {
            ...idea,
            status: 'publish_failed',
            error: 'YouTube upload was interrupted (server restart or timeout); ready to retry.',
            updatedAt: at.toISOString(),
          });
        }
        continue;
      }
      if (idea.status === 'ready') {
        await tryAutoPublish(idea);
        continue;
      }
      // Include persisted failures so an automatic channel can recover a job
      // that failed before an API restart or before this release was deployed.
      if (!idea.videoId || !['queued', 'producing', 'failed'].includes(idea.status)) continue;
      try {
        const video = await this.videoService.get(ownerId, idea.videoId);
        const automaticRetryLimit = Math.max(0, Number(process.env.VIDEO_AUTOMATIC_RETRY_LIMIT ?? 2));
        const shouldRecoverFailedProduction = channel.automation.enabled
          && channel.automation.approvalMode === 'automatic'
          && video.status === 'failed'
          && Number(video.retryCount || 0) < automaticRetryLimit
          && isAutomaticallyRetryableFailure(video.error);
        if (shouldRecoverFailedProduction && typeof this.videoService.retry === 'function') {
          const retried = await this.videoService.retry(ownerId, idea.videoId, { resumeFrom: video.error?.resumeFrom || null });
          await this.store.putIdea(ownerId, { ...idea, status: 'queued', error: null, updatedAt: new Date().toISOString() });
          console.warn(`Automatically retried failed production ${idea.videoId} for channel ${channel.id} (attempt ${retried.job?.retryCount || Number(video.retryCount || 0) + 1}).`);
          continue;
        }
        const status = video.status === 'completed' ? 'ready' : (video.status === 'failed' || video.status === 'cancelled' ? 'failed' : video.status === 'queued' ? 'queued' : 'producing');
        if (status !== idea.status) await this.store.putIdea(ownerId, { ...idea, status, error: video.error?.message || null, updatedAt: new Date().toISOString() });
        if (status === 'ready') {
          await tryAutoPublish(idea);
        }
      } catch (error) { if (error.status !== 404) throw error; }
    }
  }

  async #syncAnalyticsIfDue(ownerId, channel, at) {
    if (!channel.youtube?.connected || typeof this.publisher?.syncAnalytics !== 'function') return;
    const lastSuccess = channel.youtube.lastAnalyticsSyncAt ? new Date(channel.youtube.lastAnalyticsSyncAt).getTime() : 0;
    const lastAttempt = channel.youtube.lastAnalyticsSyncAttemptAt ? new Date(channel.youtube.lastAnalyticsSyncAttemptAt).getTime() : 0;
    const now = at.getTime();
    if (lastSuccess && now - lastSuccess < 24 * 60 * 60_000) return;
    if (lastAttempt && now - lastAttempt < 6 * 60 * 60_000) return;
    await this.publisher.syncAnalytics(ownerId, channel.id, { days: 90 });
  }
}
