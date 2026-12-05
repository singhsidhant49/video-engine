import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config/index.js';
import { createConfiguredVideoJobService } from './serviceFactory.js';

import { loadMediaBankCatalog } from '../services/mediaBank.js';
import { pruneDownloads, pruneRuns } from './runPruner.js';
import { cleanCache } from '../core/cache/cacheManager.js';

/** Remove leftover Remotion / QC temporary directories left in /tmp after a crash. */
async function cleanupOrphanedTmp() {
  try {
    const tmpRoot = os.tmpdir();
    const entries = await fs.readdir(tmpRoot);
    let removed = 0;
    for (const name of entries) {
      if (name.startsWith('remotion-webpack-bundle-') || name.startsWith('rqc-') || name.startsWith('remotion-v4-')) {
        await fs.rm(path.join(tmpRoot, name), { recursive: true, force: true }).catch(() => {});
        removed += 1;
      }
    }
    if (removed > 0) console.log(`🧹 [Worker Startup] Removed ${removed} orphaned temp director${removed === 1 ? 'y' : 'ies'} from ${tmpRoot}.`);
  } catch (err) {
    console.warn('[Worker Startup] Temp cleanup warning:', err?.message);
  }
}

await cleanupOrphanedTmp();
const service = createConfiguredVideoJobService({ role: 'worker' });
await service.init();
await loadMediaBankCatalog().catch(() => {});
console.log(`Video worker ready (concurrency ${config.server.workerConcurrency}).`);

// Daily background maintenance: compact completed runs, prune old downloads/cache, and remove orphan /tmp bundles
const retentionDays = Number(process.env.RUNS_RETENTION_DAYS ?? 1);
const downloadsRetentionDays = Number(process.env.DOWNLOADS_RETENTION_DAYS ?? 7);
const cleanupIntervalHours = Number(process.env.RUNS_CLEANUP_INTERVAL_HOURS ?? 24);
const cleanupIntervalMs = Math.max(1, cleanupIntervalHours) * 60 * 60 * 1000;

async function runWorkerPruner() {
  try {
    await cleanupOrphanedTmp();
    const [res, downloads, cache] = await Promise.all([
      pruneRuns({ olderThanDays: retentionDays, keepOutputs: true }),
      pruneDownloads({ olderThanDays: downloadsRetentionDays }),
      cleanCache({ olderThanDays: Number(process.env.CACHE_RETENTION_DAYS ?? 7) }),
    ]);
    if (res.pruned > 0) {
      console.log(`🧹 [Daily Pruner] Compacted ${res.pruned} runs (${res.freedMb} MB freed).`);
    }
    if (downloads.pruned > 0) {
      console.log(`🧹 [Daily Pruner] Removed ${downloads.pruned} old download MP4s (${downloads.freedMb} MB freed).`);
    }
    if (cache.removedCount > 0) console.log(`🧹 [Daily Pruner] Cleaned ${cache.removedCount} cache files (${cache.freedMb} MB freed).`);
  } catch (err) {
    console.warn(`[Daily Pruner] Run cleanup error:`, err?.message);
  }
}

// Initial prune shortly after startup, then on regular interval
const initialPruneTimer = setTimeout(() => void runWorkerPruner(), 10_000);
const periodicPruneTimer = setInterval(() => void runWorkerPruner(), cleanupIntervalMs);

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearTimeout(initialPruneTimer);
  clearInterval(periodicPruneTimer);
  console.log(`${signal} received; draining video worker...`);
  await service.shutdown({ timeoutMs: config.server.shutdownTimeoutMs });
  console.log('Video worker shutdown complete.');
}

process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('SIGINT', () => { void shutdown('SIGINT'); });
