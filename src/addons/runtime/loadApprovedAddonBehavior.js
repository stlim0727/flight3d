import { DEFAULT_EXCLUSIVE_PACKS } from '../packRegistry.js';
import { createAddonBehaviorWorker } from './addonBehaviorWorker.js';
import { MAX_BEHAVIOR_SOURCE_BYTES } from './behaviorLimits.js';
import { loadVerifiedAddonSource, readBoundedAddonText } from './loadVerifiedAddonSource.js';

const APPROVAL_URLS = DEFAULT_EXCLUSIVE_PACKS.map(pack => pack.behaviorApprovalsUrl).filter(Boolean);
const SHA256 = /^[a-f0-9]{64}$/;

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

/** Approval sources come from host configuration. The manifest supplies a pin. */
export async function loadApprovedAddonSource(descriptor, signal, {
  maxSourceBytes = MAX_BEHAVIOR_SOURCE_BYTES,
  fetchImpl,
  cryptoImpl,
} = {}) {
  if (descriptor?.abiVersion !== 1 || typeof descriptor.sha256 !== 'string'
    || !SHA256.test(descriptor.sha256)) throw new Error('unreviewed-module');

  const doFetch = fetchImpl ?? globalThis.fetch;
  const approvalSignal = requestSignal(signal);
  try {
    await Promise.any(APPROVAL_URLS.map(url => checkApproval(url, descriptor, approvalSignal, doFetch)));
  } catch {
    throw new Error('unreviewed-module');
  }
  const sourceSignal = requestSignal(signal);
  return loadVerifiedAddonSource(descriptor, {
    maxBytes: maxSourceBytes,
    cryptoImpl,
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
