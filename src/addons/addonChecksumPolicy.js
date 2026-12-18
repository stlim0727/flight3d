const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Return true for local loopback dev server URLs (`localhost`, `127.0.0.1`, `[::1]`). */
export function isLoopbackAddonUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Return true for HTTPS URLs pinned to an immutable 40- or 64-char git commit SHA. */
export function isCommitPinnedAddonUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (host === 'raw.githubusercontent.com') {
      return parts.length >= 4 && COMMIT_SHA_RE.test(parts[2] ?? '');
    }
    if (host === 'cdn.jsdelivr.net') {
      if (parts[0] !== 'gh' || parts.length < 4) return false;
      const at = (parts[2] ?? '').lastIndexOf('@');
      return at > 0 && COMMIT_SHA_RE.test(parts[2].slice(at + 1));
    }
    return false;
  } catch {
    return false;
  }
}

/** Return true when an explicit `sha256` is optional (local loopback dev or commit-SHA-pinned URL). */
export function isChecksumOptionalUrl(rawUrl) {
  return isLoopbackAddonUrl(rawUrl) || isCommitPinnedAddonUrl(rawUrl);
}

/** Return true when runtime loading should enforce `declaredSha256` against fetched bytes. */
export function shouldVerifyAddonChecksum(rawUrl, declaredSha256) {
  if (isLoopbackAddonUrl(rawUrl)) return false;
  return typeof declaredSha256 === 'string' && declaredSha256.length > 0;
}
