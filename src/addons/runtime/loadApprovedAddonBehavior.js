import { DEFAULT_EXCLUSIVE_PACKS } from '../packRegistry.js';
import { createAddonBehaviorWorker } from './addonBehaviorWorker.js';
import { MAX_BEHAVIOR_SOURCE_BYTES } from './behaviorLimits.js';
import { loadVerifiedAddonSource, readBoundedAddonText } from './loadVerifiedAddonSource.js';

const APPROVAL_URLS = DEFAULT_EXCLUSIVE_PACKS.map(pack => pack.behaviorApprovalsUrl).filter(Boolean);
const SHA256 = /^[a-f0-9]{64}$/;

async function checkApproval(url, descriptor, signal) {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' });
  if (!response.ok) throw new Error('behavior-approvals-unavailable');
  const policy = JSON.parse(await readBoundedAddonText(response, MAX_BEHAVIOR_SOURCE_BYTES));
  if (policy?.schemaVersion !== 1 || !Array.isArray(policy.approvals)
    || !policy.approvals.some(item => item?.kind === descriptor.kind
      && item.abiVersion === descriptor.abiVersion && item.sha256 === descriptor.sha256)) {
    throw new Error('unreviewed-module');
  }
}

/** Approval sources come from host configuration. The manifest supplies a pin. */
export async function loadApprovedAddonBehavior(descriptor, signal) {
  if (descriptor?.abiVersion !== 1 || typeof descriptor.sha256 !== 'string'
    || !SHA256.test(descriptor.sha256)) throw new Error('unreviewed-module');

  const timeout = AbortSignal.timeout(5000);
  const loadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    await Promise.any(APPROVAL_URLS.map(url => checkApproval(url, descriptor, loadSignal)));
  } catch {
    throw new Error('unreviewed-module');
  }
  const source = await loadVerifiedAddonSource(descriptor, {
    maxBytes: MAX_BEHAVIOR_SOURCE_BYTES,
    fetchImpl: url => fetch(url, { signal: loadSignal, credentials: 'omit' }),
  });
  return createAddonBehaviorWorker(source);
}
