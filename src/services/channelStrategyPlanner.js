/**
 * Portfolio Auto-Posting Strategy Planner
 *
 * Automatically assigns and rebalances non-colliding production & YouTube release
 * schedules across 1 to 20+ channels while respecting:
 * - YouTube Data API daily upload quota (~1,650 units/upload; 10,000 default = max 5-6/day)
 * - Sequential off-peak rendering gaps so worker queues & stock/LLM APIs aren't slammed
 * - Format-per-day rotation (Shorts days vs. Long-form days)
 */

const PRODUCTION_SLOTS = [
  { hour: 0, minute: 15 },
  { hour: 1, minute: 45 },
  { hour: 3, minute: 15 },
  { hour: 4, minute: 45 },
  { hour: 6, minute: 15 },
  { hour: 7, minute: 45 },
  { hour: 9, minute: 15 },
  { hour: 10, minute: 45 },
  { hour: 20, minute: 15 },
  { hour: 21, minute: 45 },
  { hour: 23, minute: 0 },
  { hour: 14, minute: 30 },
];

const WAVE_DAY_PATTERNS = [
  [1, 3, 5, 0], // Wave A: Mon, Wed, Fri, Sun
  [2, 4, 6, 0], // Wave B: Tue, Thu, Sat, Sun
  [1, 3, 5],    // Wave C: Mon, Wed, Fri
  [2, 4, 6],    // Wave D: Tue, Thu, Sat
];

const COMPACT_DAY_PATTERNS = [
  [1, 4], // Mon, Thu
  [2, 5], // Tue, Fri
  [3, 6], // Wed, Sat
  [0, 3], // Sun, Wed
  [1, 5], // Mon, Fri
  [2, 6], // Tue, Sat
  [0, 4], // Sun, Thu
];

export function getMaxDailyYouTubeUploads(env = process.env) {
  const raw = Number(env?.YOUTUBE_MAX_DAILY_UPLOADS ?? 5);
  if (!Number.isFinite(raw) || raw < 1) return 5;
  return Math.min(100, Math.floor(raw));
}

function zonedWeekday(date, timeZone = 'UTC') {
  try {
    const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date);
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[wd] ?? date.getUTCDay();
  } catch {
    return date.getUTCDay();
  }
}

export function preferredFormatForDay(channel, date = new Date()) {
  const shortsDays = Array.isArray(channel?.automation?.shortsDays) ? channel.automation.shortsDays : [];
  const landscapeDays = Array.isArray(channel?.automation?.landscapeDays) ? channel.automation.landscapeDays : [];
  if (!shortsDays.length && !landscapeDays.length) return null;
  const dow = zonedWeekday(date, channel?.automation?.timezone || 'UTC');
  const isShort = shortsDays.includes(dow);
  const isLong = landscapeDays.includes(dow);
  if (isShort && !isLong) return 'shorts';
  if (isLong && !isShort) return 'landscape';
  return null;
}

function releaseTimeForChannel(channel, slotIndex) {
  const isMeditation = String(channel?.productionDefaults?.contentType || '').toLowerCase() === 'meditation'
    || /meditat|sleep|calm|ध्यान|नींद/i.test(`${channel?.niche || ''} ${channel?.name || ''}`);
  if (isMeditation) {
    return slotIndex % 2 === 0 ? { hour: 21, minute: 0 } : { hour: 22, minute: 0 };
  }
  const isHindi = String(channel?.language || '').toLowerCase().startsWith('hi');
  if (isHindi) {
    return slotIndex % 2 === 0 ? { hour: 19, minute: 30 } : { hour: 13, minute: 0 };
  }
  return slotIndex % 2 === 0 ? { hour: 11, minute: 0 } : { hour: 15, minute: 30 };
}

export function computeChannelStrategy(channel, slotIndex, totalChannels, { maxDailyUploads = 5 } = {}) {
  const count = Math.max(1, Number(totalChannels) || 1);
  const weeklyBudget = Math.max(3, maxDailyUploads * 7);
  const targetDaysPerChannel = Math.max(2, Math.min(5, Math.floor(weeklyBudget / count)));

  let activeDays;
  if (targetDaysPerChannel >= 4 && count <= 5) {
    activeDays = WAVE_DAY_PATTERNS[slotIndex % 2];
  } else if (targetDaysPerChannel >= 3) {
    activeDays = WAVE_DAY_PATTERNS[(slotIndex % 2) + 2];
  } else {
    activeDays = COMPACT_DAY_PATTERNS[slotIndex % COMPACT_DAY_PATTERNS.length];
  }

  const formats = Array.isArray(channel?.productionDefaults?.formats) && channel.productionDefaults.formats.length
    ? channel.productionDefaults.formats
    : ['landscape', 'shorts'];
  const supportsShorts = formats.includes('shorts');
  const supportsLandscape = formats.includes('landscape');

  let shortsDays = [];
  let landscapeDays = [];
  if (supportsShorts && supportsLandscape) {
    // Dedicate 1 day per week to Long-form (rotating across channels) and remaining active days to Shorts
    const longDay = activeDays[slotIndex % activeDays.length];
    landscapeDays = [longDay];
    shortsDays = activeDays.filter((d) => d !== longDay);
    if (!shortsDays.length) shortsDays = [activeDays[0]];
  } else if (supportsShorts) {
    shortsDays = [...activeDays];
  } else {
    landscapeDays = [...activeDays];
  }

  const prodSlot = PRODUCTION_SLOTS[slotIndex % PRODUCTION_SLOTS.length];
  const dayList = [...new Set([...shortsDays, ...landscapeDays])].sort((a, b) => a - b).join(',');
  const relSlot = releaseTimeForChannel(channel, slotIndex);

  return {
    strategyMode: 'auto',
    scheduleCron: `${prodSlot.minute} ${prodSlot.hour} * * ${dayList || '*'}`,
    publishScheduleCron: `${relSlot.minute} ${relSlot.hour} * * ${dayList || '*'}`,
    shortsDays,
    landscapeDays,
    maxPendingJobs: Math.min(2, Math.max(1, Number(channel?.automation?.maxPendingJobs || 1))),
  };
}

export function rebalancePortfolioStrategies(channels = [], { maxDailyUploads = getMaxDailyYouTubeUploads() } = {}) {
  const sorted = [...channels].sort((a, b) => String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id)));
  const autoChannels = sorted.filter((ch) => (ch?.automation?.strategyMode || 'auto') === 'auto');
  const totalAuto = autoChannels.length;
  const updated = [];
  let autoIndex = 0;

  for (const ch of sorted) {
    if ((ch?.automation?.strategyMode || 'auto') === 'manual') continue;
    const plan = computeChannelStrategy(ch, autoIndex, totalAuto, { maxDailyUploads });
    autoIndex += 1;
    const nextAutomation = {
      ...(ch.automation || {}),
      ...plan,
    };
    const changed = JSON.stringify({
      strategyMode: ch.automation?.strategyMode,
      scheduleCron: ch.automation?.scheduleCron,
      publishScheduleCron: ch.automation?.publishScheduleCron,
      shortsDays: ch.automation?.shortsDays || [],
      landscapeDays: ch.automation?.landscapeDays || [],
    }) !== JSON.stringify({
      strategyMode: nextAutomation.strategyMode,
      scheduleCron: nextAutomation.scheduleCron,
      publishScheduleCron: nextAutomation.publishScheduleCron,
      shortsDays: nextAutomation.shortsDays,
      landscapeDays: nextAutomation.landscapeDays,
    });
    if (changed) {
      updated.push({
        ...ch,
        automation: nextAutomation,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return updated;
}

export function summarizePortfolioStrategy(channels = [], {
  maxDailyUploads = getMaxDailyYouTubeUploads(),
  todayUploads = 0,
  rateLimitHoldUntil = null,
  stockProviders = null,
} = {}) {
  const autoCount = channels.filter((ch) => (ch?.automation?.strategyMode || 'auto') === 'auto').length;
  const manualCount = channels.length - autoCount;
  const activeCount = channels.filter((ch) => ch?.automation?.enabled).length;
  return {
    totalChannels: channels.length,
    activeAutomationChannels: activeCount,
    autoStrategyChannels: autoCount,
    manualStrategyChannels: manualCount,
    youtubeDailyQuota: {
      usedUploadsToday: todayUploads,
      maxDailyUploads,
      remainingUploadsToday: Math.max(0, maxDailyUploads - todayUploads),
      estimatedDailyUnitsUsed: todayUploads * 1650,
      defaultDailyUnitsLimit: maxDailyUploads * 1650,
    },
    queueGuardrails: {
      rateLimitHoldUntil,
      stockProviders: stockProviders || {},
    },
  };
}
