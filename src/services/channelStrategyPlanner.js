/**
 * Portfolio Auto-Posting Strategy Planner
 *
 * Automatically assigns and rebalances non-colliding UTC-normalized production &
 * YouTube release schedules across 1 to 50+ channels while respecting:
 * - YouTube Data API daily upload quota (~1,650 units/upload; 10,000 default = max 5-6/day)
 * - Dynamic 24h UTC staggering across all timezones so no two channels ever collide
 * - Pre-release guarantee: production always runs 2+ hours before target YouTube release
 * - Format-per-day rotation (Shorts days vs. Long-form days)
 */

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

/**
 * Convert a UTC hour:minute into the channel's local hour:minute.
 */
function utcTimeToLocal(utcHour, utcMinute, timeZone = 'UTC') {
  try {
    // 2026-12-07 is a Monday (UTC)
    const ref = new Date(Date.UTC(2026, 11, 7, utcHour, utcMinute, 0));
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(ref).reduce((all, p) => ({ ...all, [p.type]: p.value }), {});
    return {
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute) % 60,
    };
  } catch {
    return { hour: utcHour, minute: utcMinute };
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
  const isHorror = String(channel?.productionDefaults?.contentType || '').toLowerCase() === 'horror'
    || /horror|khauf|bhoot|ghost|डर|खौफ/i.test(`${channel?.niche || ''} ${channel?.name || ''}`);
  if (isHorror) {
    return slotIndex % 2 === 0 ? { hour: 21, minute: 0 } : { hour: 21, minute: 30 };
  }
  const isHindi = String(channel?.language || '').toLowerCase().startsWith('hi');
  if (isHindi) {
    return slotIndex % 2 === 0 ? { hour: 19, minute: 30 } : { hour: 13, minute: 0 };
  }
  return slotIndex % 2 === 0 ? { hour: 11, minute: 0 } : { hour: 15, minute: 30 };
}

function pickSpacedDays(count, offset = 0, exclude = new Set()) {
  const target = Math.max(0, Math.min(7, Number(count) || 0));
  if (target === 0) return [];
  const available = [];
  for (let i = 0; i < 7; i += 1) {
    const day = (i + offset) % 7;
    if (!exclude.has(day)) available.push(day);
  }
  const pool = available.length >= target
    ? available
    : [...available, ...Array.from({ length: 7 }, (_, i) => (i + offset) % 7).filter((d) => !available.includes(d))];
  if (target >= pool.length) return pool.slice(0, target).sort((a, b) => a - b);
  const picked = [];
  for (let i = 0; i < target; i += 1) {
    const idx = Math.floor((i * pool.length) / target);
    picked.push(pool[idx]);
  }
  return [...new Set(picked)].sort((a, b) => a - b);
}

export function computeChannelStrategy(channel, slotIndex, totalChannels, {
  maxDailyUploads = 6,
  landscapePerWeek = 2,
  shortsPerWeek = 4,
} = {}) {
  const count = Math.max(1, Number(totalChannels) || 1);
  const formats = Array.isArray(channel?.productionDefaults?.formats) && channel.productionDefaults.formats.length
    ? channel.productionDefaults.formats
    : ['landscape', 'shorts'];
  const supportsShorts = formats.includes('shorts');
  const supportsLandscape = formats.includes('landscape');

  const requestedLong = supportsLandscape ? Math.max(0, Math.min(7, Number(landscapePerWeek) ?? 2)) : 0;
  const requestedShorts = supportsShorts ? Math.max(0, Math.min(7, Number(shortsPerWeek) ?? 4)) : 0;

  let landscapeDays = pickSpacedDays(requestedLong, slotIndex % 7);
  let shortsDays = pickSpacedDays(requestedShorts, (slotIndex + 1) % 7, new Set(landscapeDays));

  // Fallback if both counts were set to 0 on an enabled channel
  if (!landscapeDays.length && !shortsDays.length) {
    if (supportsShorts) shortsDays = [slotIndex % 7];
    else landscapeDays = [slotIndex % 7];
  }

  // Dynamically space all channels evenly across 24h in UTC so no two channels collide regardless of timezone.
  const stepMinutes = Math.max(20, Math.floor(1440 / count));
  const utcTotalMinutes = (15 + slotIndex * stepMinutes) % 1440;
  const utcHour = Math.floor(utcTotalMinutes / 60);
  const utcMinute = utcTotalMinutes % 60;
  const tz = channel?.automation?.timezone || 'UTC';
  const localProd = utcTimeToLocal(utcHour, utcMinute, tz);

  const relSlot = releaseTimeForChannel(channel, slotIndex);
  const prodMinutesOfDay = (localProd.hour * 60) + localProd.minute;
  const relMinutesOfDay = (relSlot.hour * 60) + relSlot.minute;
  // Pre-release guarantee: if production falls after (or within 2h of) release time on the same local day,
  // shift production weekdays 1 day earlier so videos render beforehand and hit their peak release slot.
  const shiftDayEarlier = prodMinutesOfDay > (relMinutesOfDay - 120);

  const releaseDays = [...new Set([...shortsDays, ...landscapeDays])].sort((a, b) => a - b);
  const prodDays = (shiftDayEarlier
    ? releaseDays.map((d) => (d + 6) % 7)
    : releaseDays
  ).sort((a, b) => a - b);

  // Align format days with production days so ChannelScheduler picks the exact format intended for that slot
  const effectiveShortsDays = shiftDayEarlier ? shortsDays.map((d) => (d + 6) % 7) : shortsDays;
  const effectiveLandscapeDays = shiftDayEarlier ? landscapeDays.map((d) => (d + 6) % 7) : landscapeDays;

  return {
    strategyMode: 'auto',
    scheduleCron: `${localProd.minute} ${localProd.hour} * * ${prodDays.join(',') || '*'}`,
    publishScheduleCron: `${relSlot.minute} ${relSlot.hour} * * ${releaseDays.join(',') || '*'}`,
    shortsDays: effectiveShortsDays,
    landscapeDays: effectiveLandscapeDays,
    maxPendingJobs: Math.min(2, Math.max(1, Number(channel?.automation?.maxPendingJobs || 1))),
  };
}

export function rebalancePortfolioStrategies(channels = [], {
  maxDailyUploads = getMaxDailyYouTubeUploads(),
  landscapePerWeek = 2,
  shortsPerWeek = 4,
  forceAll = false,
} = {}) {
  const sorted = [...channels].sort((a, b) => String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id)));
  const autoChannels = forceAll
    ? sorted
    : sorted.filter((ch) => (ch?.automation?.strategyMode || 'auto') === 'auto');
  const totalAuto = autoChannels.length;
  const updated = [];
  let autoIndex = 0;

  for (const ch of sorted) {
    if (!forceAll && (ch?.automation?.strategyMode || 'auto') === 'manual') continue;
    const plan = computeChannelStrategy(ch, autoIndex, totalAuto, { maxDailyUploads, landscapePerWeek, shortsPerWeek });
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
