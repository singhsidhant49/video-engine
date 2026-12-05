import {
  wikipediaLeadImage, commonsSearch, pexelsSearch, braveImageSearch, pixabaySearch,
  pexelsVideoSearch, genericCandidates,
} from '../services/freeMediaService.js';
import { searchImageBank } from '../services/imageBank.js';
import { createProvider } from './providerAdapter.js';
import { searchCache } from '../core/cache/cacheManager.js';

const queries = (request, max = 5) => [...new Set(request.activeQueries || [
  ...request.stagedQueries.specific,
  ...request.stagedQueries.fallback,
])].slice(0, max);

const searchQueries = async (request, fn, providerId = 'default', max = 5) => {
  const queryList = queries(request, max);
  const results = await Promise.all(queryList.map(async (query) => {
    // Check search cache (Milestone 12)
    const cached = await searchCache.get({ provider: providerId, query });
    if (cached.hit && cached.data) {
      return cached.data.map((r) => ({ ...r, query, queryStage: request.activeQueryStage, cached: true }));
    }
    if (request.offline) {
      return [];
    }
    let fresh = [];
    try {
      fresh = (await fn(query)) || [];
    } catch {
      fresh = [];
    }
    if (fresh && fresh.length > 0) {
      await searchCache.set({ provider: providerId, query }, fresh);
    }
    return (fresh || []).map((result) => ({ ...result, query, queryStage: request.activeQueryStage }));
  }));
  return results.flat();
};

const mediaRequest = () => true;
const stillRequest = (request) => mediaRequest(request) && (request.preferredSource !== 'video' || request.allowImageFallback === true);

export const localAssetProvider = createProvider({
  id: 'local-bank',
  supports: mediaRequest,
  search: async (request) => {
    const mediaType = request.preferredSource === 'video' && request.allowImageFallback !== true ? 'video' : 'all';
    const orientation = request.constraints?.orientation || 'any';
    return searchQueries(request, (query) => searchImageBank(query, { limit: 2, mediaType, orientation }), 'local-bank');
  },
});

export const wikipediaProvider = createProvider({
  id: 'wikipedia',
  supports: (request) => stillRequest(request) && request.entities.length > 0,
  search: async (request) => searchQueries(request, wikipediaLeadImage, 'wikipedia', 3),
});

export const commonsProvider = createProvider({
  id: 'commons',
  supports: stillRequest,
  search: async (request) => searchQueries(request, (query) => commonsSearch(query, request.entities[0]), 'commons'),
});

export const pexelsImageProvider = createProvider({
  id: 'pexels-image',
  supports: stillRequest,
  search: async (request) => searchQueries(request, (query) => pexelsSearch(query, request.constraints.orientation), 'pexels-image', 4),
});

export const braveImageProvider = createProvider({
  id: 'brave-image',
  supports: stillRequest,
  search: async (request) => searchQueries(request, (query) => braveImageSearch(query, request.constraints.orientation), 'brave-image', 4),
});

export const pixabayImageProvider = createProvider({
  id: 'pixabay-image',
  supports: stillRequest,
  search: async (request) => searchQueries(request, (query) => pixabaySearch(query, request.constraints.orientation), 'pixabay-image', 4),
});

export const pexelsVideoProvider = createProvider({
  id: 'pexels-video',
  supports: (request) => mediaRequest(request) && ['video', 'auto'].includes(request.preferredSource),
  search: async (request) => searchQueries(request, (query) => pexelsVideoSearch(query, request.constraints.orientation, request.constraints.durationHint || 4), 'pexels-video', 3),
});

export const genericLibraryProvider = createProvider({
  id: 'generic-library',
  supports: (request) => stillRequest(request) && !request.entities.length && !request.evidenceRequired,
  search: async (request) => genericCandidates(request.concept, 0),
});

// Generated media is an architectural extension point only. No generated
// provider is registered for V1 Milestone 4.
export const defaultAssetProviders = [
  localAssetProvider,
  wikipediaProvider,
  commonsProvider,
  pexelsImageProvider,
  braveImageProvider,
  pixabayImageProvider,
  pexelsVideoProvider,
  genericLibraryProvider,
];

const ROUTES = {
  ENTITY: ['wikipedia', 'commons', 'brave-image', 'pexels-image', 'pixabay-image', 'local-bank', 'pexels-video'],
  PRODUCT: ['commons', 'wikipedia', 'brave-image', 'pexels-image', 'pixabay-image', 'local-bank'],
  HISTORICAL: ['commons', 'wikipedia', 'brave-image', 'pexels-image', 'pixabay-image', 'local-bank', 'pexels-video'],
  LOCATION: ['wikipedia', 'commons', 'brave-image', 'pexels-image', 'pixabay-image', 'local-bank', 'pexels-video'],
  EVIDENCE: ['commons', 'wikipedia', 'pexels-image', 'brave-image', 'pixabay-image', 'local-bank'],
  INTERFACE: ['brave-image', 'commons', 'pexels-image', 'pixabay-image', 'local-bank', 'generic-library'],
  ACTION: ['pexels-video', 'pexels-image', 'pixabay-image', 'brave-image', 'local-bank'],
  CONCEPT: ['pexels-image', 'pexels-video', 'commons', 'brave-image', 'pixabay-image', 'local-bank', 'generic-library'],
  ATMOSPHERE: ['pexels-video', 'pexels-image', 'pixabay-image', 'brave-image', 'local-bank', 'generic-library'],
  // Data-oriented narration still requires concrete searchable media. In
  // Media-only mode may deliberately change these shots to `auto`; hybrid
  // production routes explanatory data to a structured representation.
  DATA: ['commons', 'brave-image', 'pexels-image', 'pixabay-image', 'local-bank', 'generic-library'],
};

export function routeAssetProviders(request, context, providers = defaultAssetProviders, queryStage = 'EXACT') {
  if (request.representationDecision?.searchable === false) return [];
  const route = ROUTES[context.requestClass] || ROUTES.CONCEPT;
  const eligible = providers.filter((provider) => provider.supports(request));
  return route
    .filter((id) => queryStage === 'CONCEPTUAL_FALLBACK' || id !== 'generic-library')
    .map((id, priority) => ({ provider: eligible.find((item) => item.id === id), priority: priority + 1 }))
    .filter((item) => item.provider);
}

export async function searchAssetProviderStage(request, context, stage, providers = defaultAssetProviders) {
  const routed = routeAssetProviders(request, context, providers, stage.id);
  const activeRequest = { ...request, activeQueries: stage.queries, activeQueryStage: stage.id };
  const batches = await Promise.all(routed.map(async ({ provider, priority }) => {
    const started = Date.now();
    try {
      const found = await provider.search(activeRequest);
      return {
        candidates: found.map((candidate) => ({ ...candidate, providerPriority: priority })),
        call: { providerId: provider.id, priority, queryStage: stage.id, queries: stage.queries, candidateCount: found.length, durationMs: Date.now() - started, status: 'ok' },
      };
    } catch (error) {
      return {
        candidates: [],
        call: { providerId: provider.id, priority, queryStage: stage.id, queries: stage.queries, candidateCount: 0, durationMs: Date.now() - started, status: 'error', error: error.message },
      };
    }
  }));
  return { candidates: batches.flatMap((batch) => batch.candidates), calls: batches.map((batch) => batch.call) };
}

export async function searchAssetProviders(request, providers = defaultAssetProviders) {
  const eligible = providers.filter((provider) => provider.supports(request));
  const batches = await Promise.all(eligible.map(async (provider) => ({
    providerId: provider.id,
    candidates: await provider.search(request),
  })));
  return {
    providerIds: eligible.map((provider) => provider.id),
    candidates: batches.flatMap((batch) => batch.candidates),
  };
}
