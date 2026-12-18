import { createAddonBehaviorWorker } from './addonBehaviorWorker.js';
import { MAX_BEHAVIOR_SOURCE_BYTES } from './behaviorLimits.js';
import { loadVerifiedAddonSource, readBoundedAddonText } from './loadVerifiedAddonSource.js';

let registeredApprovalUrls = [];
const SHA256 = /^[a-f0-9]{64}$/;

export function setBehaviorApprovalUrls(urls = []) {
  registeredApprovalUrls = Array.isArray(urls)
    ? [...new Set(urls.filter(url => typeof url === 'string' && url.length > 0))]
    : [];
}

export function getBehaviorApprovalUrls() {
  return [...registeredApprovalUrls];
}

async function checkApproval(url, descriptor, signal, fetchImpl) {
  const response = await fetchImpl(url, { signal, redirect: 'error', credentials: 'omit' });
  if (!response.ok) throw new Error('behavior-approvals-unavailable');
  const policy = JSON.parse(await readBoundedAddonText(response, MAX_BEHAVIOR_SOURCE_BYTES));
  if (policy?.schemaVersion !== 1 || !Array.isArray(policy.approvals)
    || !policy.approvals.some(item => item?.kind === descriptor.kind
      && item.abiVersion === descriptor.abiVersion && item.sha256 === descriptor.sha256)) {
    throw new Error('unreviewed-module');
  }
}

function requestSignal(missionSignal) {
  const timeout = AbortSignal.timeout(5000);
  return missionSignal ? AbortSignal.any([missionSignal, timeout]) : timeout;
}

/** Approval sources come from host configuration or pinned pack metadata. The manifest supplies a pin. */
export async function loadApprovedAddonSource(descriptor, signal, {
  maxSourceBytes = MAX_BEHAVIOR_SOURCE_BYTES,
  fetchImpl,
  cryptoImpl,
  approvalUrls,
} = {}) {
  if (descriptor?.abiVersion !== 1 || typeof descriptor.sha256 !== 'string'
    || !SHA256.test(descriptor.sha256)) throw new Error('unreviewed-module');

  const urls = Array.isArray(approvalUrls) ? approvalUrls : registeredApprovalUrls;
  if (urls.length === 0) throw new Error('unreviewed-module');

  const doFetch = fetchImpl ?? globalThis.fetch;
  const approvalSignal = requestSignal(signal);
  try {
    await Promise.any(urls.map(url => checkApproval(url, descriptor, approvalSignal, doFetch)));
  } catch {
    throw new Error('unreviewed-module');
  }
  const sourceSignal = requestSignal(signal);
  return loadVerifiedAddonSource(descriptor, {
    maxBytes: maxSourceBytes,
    cryptoImpl,
    requireStrictPinning: true,
    fetchImpl: url => doFetch(url, { signal: sourceSignal, credentials: 'omit' }),
  });
}

export async function loadApprovedAddonBehavior(descriptor, signal, options = {}) {
  const source = await loadApprovedAddonSource(descriptor, signal, options);
  const { createWorker, maxSourceBytes, maxMessageBytes } = options;
  return createAddonBehaviorWorker(source, {
    ...(createWorker ? { createWorker } : {}),
    ...(maxSourceBytes !== undefined ? { maxSourceBytes } : {}),
    ...(maxMessageBytes !== undefined ? { maxMessageBytes } : {}),
  });
}
