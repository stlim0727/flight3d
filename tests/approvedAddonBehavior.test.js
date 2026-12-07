import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setBehaviorApprovalUrls } from '../src/addons/runtime/loadApprovedAddonBehavior.js';
import { loadCarrierEffects } from '../src/arena/CarrierEffects.js';
import { loadCarrierVisualBehavior } from '../src/arena/CarrierVisualBehavior.js';

const policyUrl = 'https://packs.example/behavior-approvals.json';
test.beforeEach(() => setBehaviorApprovalUrls([policyUrl]));
test.after(() => setBehaviorApprovalUrls([]));
const source = 'export function create() { return {}; }';
const sha256 = createHash('sha256').update(source).digest('hex');
const descriptor = {
  kind: 'carrier-effects', abiVersion: 1, sha256, url: 'https://addons.example/guest.js',
};
const { kind, abiVersion } = descriptor;

test('a newly approved guest reaches source verification without a core digest entry', async t => {
  const approved = { schemaVersion: 1, approvals: [{ kind, abiVersion, sha256 }] };
  let guestSource = source;
  const fetch = t.mock.method(globalThis, 'fetch', async url => url === policyUrl
    ? Response.json(approved)
    : new Response(guestSource));

  const worker = await loadCarrierEffects(descriptor);
  assert.equal(typeof worker.create, 'function');
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [policyUrl, descriptor.url]);

  guestSource = 'modified source';
  await assert.rejects(loadCarrierEffects(descriptor), /checksum-mismatch/);
});

test('missing, oversized, malformed and mismatched approvals prevent source fetch', async t => {
  const replies = [
    () => new Response(null, { status: 404 }),
    () => new Response(' '.repeat(16 * 1024 + 1)),
    () => new Response('{'),
    () => Response.json({ schemaVersion: 2, approvals: [{ kind, abiVersion, sha256 }] }),
    () => Response.json({ schemaVersion: 1, approvals: [{ kind, abiVersion: 2, sha256 }] }),
    () => Response.json({ schemaVersion: 1, approvals: [{ kind, abiVersion, sha256: 'a'.repeat(64) }] }),
    () => Response.json({ schemaVersion: 1, approvals: [{ kind: 'carrier-deck-status-board', abiVersion, sha256 }] }),
  ];
  let replyIndex = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => replies[replyIndex++]());

  for (let i = 0; i < replies.length; i++) {
    await assert.rejects(loadCarrierEffects({ ...descriptor, behaviorApprovalsUrl: descriptor.url }), /unreviewed-module/);
  }
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), replies.map(() => policyUrl));
  await assert.rejects(loadCarrierVisualBehavior(descriptor), /unreviewed-module/);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), replies.map(() => policyUrl));

  setBehaviorApprovalUrls([]);
  await assert.rejects(loadCarrierEffects(descriptor), /unreviewed-module/);
});

test('source gets its own deadline and still follows mission cancellation', async t => {
  const approvalDeadline = new AbortController();
  const sourceDeadline = new AbortController();
  const mission = new AbortController();
  const deadlines = [approvalDeadline, sourceDeadline];
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadlines.shift().signal);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === policyUrl) {
      return Response.json({ schemaVersion: 1, approvals: [{ kind, abiVersion, sha256 }] });
    }
    approvalDeadline.abort();
    assert.equal(signal.aborted, false);
    mission.abort();
    assert.equal(signal.aborted, true);
    signal.throwIfAborted();
  });

  await assert.rejects(loadCarrierEffects(descriptor, mission.signal), { name: 'AbortError' });
  assert.equal(timeout.mock.callCount(), 2);
  assert.equal(fetch.mock.callCount(), 2);
});
