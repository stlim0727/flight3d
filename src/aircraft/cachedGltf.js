import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const defaultGltfLoad = GLTFLoader.prototype.load;
const gltfBufferCache = new WeakMap();

function cacheKeyForUrl(url) {
  const raw = String(url);
  try {
    if (typeof globalThis.location?.href === 'string') {
      return new URL(raw, globalThis.location.href).href;
    }
  } catch {
    // Fall back to the literal URL string when relative resolution fails.
  }
  return raw;
}

function resourcePathForUrl(url) {
  const raw = String(url);
  const slash = raw.lastIndexOf('/');
  return slash >= 0 ? raw.slice(0, slash + 1) : '';
}

/**
 * Fetch a GLB asset once per URL and return an isolated ArrayBuffer copy so
 * multiple consumers (e.g. player aircraft and parked airliners) can parse,
 * mutate, and dispose independent Three.js scenes without duplicate downloads.
 */
export async function fetchGltfArrayBuffer(url, { fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error(`GLB fetch unavailable for ${url}`);
  }
  const key = cacheKeyForUrl(url);
  let byUrl = gltfBufferCache.get(fetchImpl);
  if (!byUrl) {
    byUrl = new Map();
    gltfBufferCache.set(fetchImpl, byUrl);
  }
  let pending = byUrl.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetchImpl(url);
      if (!response?.ok) {
        throw new Error(`GLB fetch failed (${response?.status ?? 'network'}): ${url}`);
      }
      return response.arrayBuffer();
    })().catch(error => {
      if (byUrl.get(key) === pending) byUrl.delete(key);
      throw error;
    });
    byUrl.set(key, pending);
  }
  const buffer = await pending;
  return buffer.slice(0);
}

/**
 * Callback-based GLB loader backed by the shared ArrayBuffer cache.
 * If `GLTFLoader.prototype.load` has been mocked/overridden (e.g. in tests),
 * calls `loader.load(...)` synchronously so existing stubs continue to work.
 */
export function loadCachedGltf(url, onLoad, onProgress, onError, {
  fetchImpl = globalThis.fetch,
  LoaderClass = GLTFLoader,
} = {}) {
  const loader = new LoaderClass();
  if (loader.load !== defaultGltfLoad && (LoaderClass === GLTFLoader || typeof loader.parseAsync !== 'function')) {
    return loader.load(url, onLoad, onProgress, onError);
  }
  fetchGltfArrayBuffer(url, { fetchImpl })
    .then(buffer => loader.parseAsync(buffer, resourcePathForUrl(url)))
    .then(onLoad, onError);
  return undefined;
}

/**
 * Load and parse a GLB using the shared ArrayBuffer cache. Each call parses
 * into its own fresh GLTF scene graph.
 */
export function loadCachedGltfAsync(url, options = {}) {
  return new Promise((resolve, reject) => {
    loadCachedGltf(url, resolve, undefined, reject, options);
  });
}
