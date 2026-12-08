import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { sha256Hex } from '../addons/addonContract.js';

const HEX_SHA256 = /^[0-9a-f]{64}$/i;
let defaultLoaderClass = null;

export function setDefaultVerifiedGltfLoader(loaderClass) {
  defaultLoaderClass = loaderClass;
}

export function getDefaultVerifiedGltfLoader() {
  return defaultLoaderClass;
}

/**
 * Load a pinned GLB once, verify it, then hand the same bytes to three.js.
 *
 * GLTFLoader.load() downloads before callers can inspect the bytes, so packing
 * the check into the loader avoids both an eager pack-wide verification pass
 * and a duplicate download for verification. Errors use the loader's onError
 * callback, matching ordinary load failures.
 */
export function createVerifiedGltfLoader(verifyAsset = null, { fetchImpl = globalThis.fetch } = {}) {
  if (typeof verifyAsset !== 'function') return null;
  const verified = new Map();

  // `verifyAsset` may be a getter returning the active pack's verifier, so a
  // single loader class can survive pack switches without a stale cache.
  const currentVerifier = () => (typeof verifyAsset === 'function' ? verifyAsset() : verifyAsset);
  const verifyAssetWithBytes = async asset => {
    const verifier = currentVerifier();
    if (typeof verifier !== 'function') throw new Error('asset verification unavailable');
    const result = await verifier(asset);
    if (result instanceof ArrayBuffer) return result;
    // Legacy verifiers only confirmed the digest, so fetch the bytes once more.
    const response = await fetchImpl(asset.url, { redirect: 'error', credentials: 'omit' });
    if (!response?.ok) throw new Error(`asset fetch failed (${response?.status ?? 'network'}): ${asset.url}`);
    return response.arrayBuffer();
  };

  function verify(asset) {
    const url = asset?.url;
    const sha256 = asset?.sha256;
    if (!url || !HEX_SHA256.test(sha256 ?? '')) {
      return Promise.reject(new Error('asset verification requires url and sha256'));
    }
    const key = `${url}#${sha256}`;
    if (verified.has(key)) return verified.get(key);

    const pending = (async () => {
      const buffer = await verifyAssetWithBytes(asset);
      if (await sha256Hex(buffer) !== sha256.toLowerCase()) {
        throw new Error(`asset sha256 mismatch for ${url}`);
      }
      return buffer;
    })().catch(error => {
      verified.delete(key);
      throw error;
    });
    verified.set(key, pending);
    return pending;
  }

  return class VerifiedGltfLoader extends GLTFLoader {
    load(url, onLoad, onProgress, onError) {
      const asset = this.assetForUrl?.(url) ?? null;
      if (!asset) {
        // Addons without a declared pin (built-in/base mode or tests using
        // stub descriptors) use three.js's ordinary loader.
        return super.load(url, onLoad, onProgress, onError);
      }
      const fail = error => {
        if (onError) onError(error);
        else console.error(error);
      };
      verify(asset).then(buffer => {
        const resourcePath = this.resourcePath || this.path || '';
        try {
          this.parse(buffer, resourcePath, onLoad, fail);
        } catch (error) {
          fail(error);
        }
      }, fail);
      return undefined;
    }
  };
}
