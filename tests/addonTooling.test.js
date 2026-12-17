import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADDON_KINDS, buildAddonStarter } from '../src/addons/addonStarter.js';
import { validateAddonManifest, validateCatalog } from '../src/addons/addonContract.js';
import { lintAddonSet } from '../src/addons/lintAddonSet.js';
import { profileShareParams } from '../src/addons/regionPackBinding.js';
import { buildCatalog } from '../scripts/addon-tooling.mjs';
import { listAddons, buildAddonProfileUrl, resolveSharedAddonPack, resolveCatalogUrl } from '../src/addons/addonCatalogBrowser.js';
import { AddonPicker } from '../src/ui/AddonPicker.js';
import {
  SAVED_ADDON_PROFILE_KEY, clearSavedAddonProfile, loadSavedAddonProfile,
  hasExplicitAddonParams, mergeSelectedAddons, removeSavedAddonPin,
  resolveAddonSearch, saveSelectedAddons,
  SAVED_ADDON_CATALOG_KEY, loadSavedAddonCatalogUrl, saveAddonCatalogUrl,
  savePackMode,
} from '../src/addons/savedAddonProfile.js';
import { installAddonPicker } from '../src/ui/installAddonPicker.js';

function createFakeElement(tagName) {
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    className: '',
    type: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    dataset: {},
    children: [],
    _innerHTML: '',
    set innerHTML(html) { this._innerHTML = html; },
    get innerHTML() { return this._innerHTML; },
    attributes: new Map(),
    _href: '',
    set href(value) { this._href = String(value); this.attributes.set('href', String(value)); },
    get href() { return this._href; },
    setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'href') this._href = String(value); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    removeAttribute(name) { this.attributes.delete(name); if (name === 'href') this._href = ''; },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
      if (child.className) (el._childrenBySelector ??= {})[`.${child.className.split(' ').join('.')}`] = [child];
      return child;
    },
    append(...nodes) {
      for (const child of nodes) {
        el.appendChild(child);
      }
    },
    remove() {
      if (el.parentElement) el.parentElement.children = el.parentElement.children.filter(child => child !== el);
    },
    replaceChildren(...nodes) { el.children = [...nodes]; el._childrenBySelector = {}; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn({ target: el, ...event });
    },
    querySelector(selector) {
      return el._slots?.[selector] ?? el._childrenBySelector?.[selector]?.[0] ?? null;
    },
    querySelectorAll(selector) {
      return el._slotLists?.[selector] ?? [];
    },
  };
  return el;
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

function withFakeDocument(fn) {
  const prevDocument = globalThis.document;
  const screens = ['addon-manage', 'addon-browse-view', 'addon-detail', 'addon-switch'].map(className => {
    const el = createFakeElement('div');
    el.className = className;
    return el;
  });
  const slots = {
    '.addon-manage': screens[0],
    '.addon-browse-view': screens[1],
    '.addon-detail': screens[2],
    '.addon-switch': screens[3],
    '.addon-switch-pack': createFakeElement('button'),
    '.addon-switch-list': createFakeElement('div'),
    '.addon-detail-body': createFakeElement('div'),
    '.addon-browse': createFakeElement('button'),
    '.addon-browse-back': createFakeElement('button'),
    '.addon-detail-back': createFakeElement('button'),
    '.addon-switch-back': createFakeElement('button'),
    '.addon-link-input': createFakeElement('input'),
    '.addon-link-preview': createFakeElement('button'),
    '.addon-link-preview-detail': createFakeElement('div'),
    '.addon-undo': createFakeElement('div'),
    '.addon-undo-message': createFakeElement('span'),
    '.addon-undo-btn': createFakeElement('button'),
    '.addon-base-notice': createFakeElement('div'),
    '.addon-catalog-url': createFakeElement('input'),
    '.addon-catalog-load': createFakeElement('button'),
    '.addon-catalog-clear': createFakeElement('button'),
    '.addon-picker-filters': createFakeElement('div'),
    '.addon-current-status': createFakeElement('div'),
    '.addon-pack-deactivate': createFakeElement('button'),
    '.addon-search': createFakeElement('input'),
    '.addon-list': createFakeElement('div'),
    '.addon-picker-status': createFakeElement('p'),
    '[data-addon-git]': createFakeElement('p'),
    '.addon-apply': createFakeElement('button'),
    '.addon-remove': createFakeElement('button'),
    '.addon-share': createFakeElement('button'),
    '.addon-share-actions': createFakeElement('div'),
    '.addon-share-link': createFakeElement('a'),
    '.addon-share-copy': createFakeElement('button'),
  };
  const kindButtons = ['all', 'region', 'aircraft', 'scenario'].map(kind => {
    const btn = createFakeElement('button');
    btn.dataset.kind = kind;
    return btn;
  });
  globalThis.document = {
    getElementById: () => null,
    createElement(tag) {
      const node = createFakeElement(tag);
      if (tag === 'section') {
        node._slots = slots;
        node._slotLists = { '.addon-kind': kindButtons, '[data-addon-screen]': screens };
      }
      return node;
    },
  };
  return Promise.resolve().then(() => fn({ parent: createFakeElement('div'), slots }))
    .finally(() => { globalThis.document = prevDocument; });
}

test('scaffolding creates a starter addon with catalog and CI workflow', () => {
  const result = buildAddonStarter({
    publisher: 'demo', name: 'santorini-sky', kind: 'region',
    version: '1.2.0', coreVersion: '1.8.0', title: 'Santorini sky',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.files).sort(), ['.github/workflows/validate-addon.yml', 'README.md', 'addon.json', 'catalog.json']);
  assert.equal(result.files['addon.json'].id, 'demo/region/santorini-sky');
  assert.equal(result.files['addon.json'].addonApiRange.min, '1.8.0');
  assert.match(result.files['.github/workflows/validate-addon.yml'], /validate addon\.json --api-version 1\.8\.0/);
});

test('scaffolding rejects invalid identifiers and kinds', () => {
  const result = buildAddonStarter({ publisher: 'Bad Name', name: 'x', kind: 'magic', version: '1.0.0', coreVersion: '1.8.0' });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /publisher/);
  assert.match(result.errors.join(' '), /kind/);
});

test('catalog command computes the manifest checksum and exact URL', async () => {
  const dir = await mkdtemp(join(process.env.FLIGHT3D_TEST_TMP ?? tmpdir(), 'addon-tooling-'));
  const manifestPath = join(dir, 'addon.json');
  const manifest = { id: 'demo/region/sky', version: '1.0.0' };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const catalog = await buildCatalog(manifestPath, 'https://packs.example/demo/region/sky/');
  assert.equal(catalog.addons[0].url, 'https://packs.example/demo/region/sky/addon.json');
  const digest = createHash('sha256').update(await readFile(manifestPath)).digest('hex');
  assert.equal(catalog.addons[0].sha256, digest);
});

test('catalog browser filters and builds a share URL from selected pins', () => {
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', title: 'Sky', publisher: 'demo', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
    { id: 'demo/aircraft/jet', version: '2.0.0', title: 'Jet', publisher: 'demo', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  assert.deepEqual(listAddons(catalog, { kind: 'aircraft' }).map(entry => entry.id), ['demo/aircraft/jet']);
  assert.deepEqual(listAddons(catalog, { search: 'sky' }).map(entry => entry.id), ['demo/region/sky']);
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  const url = buildAddonProfileUrl(catalog, ['demo/region/sky'], { baseUrl: 'https://flight.example/?' });
  const params = new URL(url).searchParams;
  assert.equal(params.get('pack'), 'demo/region/sky');
  assert.equal(params.get('version'), '1.0.0');
  assert.ok(params.get('profile'));
});

test('scaffolding produces valid manifests and catalogs for every addon kind and core version', () => {
  for (const kind of ADDON_KINDS) {
    for (const coreVersion of ['1.8.0', '2.0.0']) {
      const result = buildAddonStarter({
        publisher: 'demo', name: `sample-${kind}`, kind,
        version: '1.0.0', coreVersion, title: `Sample ${kind}`,
      });
      assert.equal(result.ok, true, `${kind}@${coreVersion}: ${result.errors.join('; ')}`);
      const manifestCheck = validateAddonManifest(result.files['addon.json'], { coreVersion });
      assert.equal(manifestCheck.ok, true, `${kind}@${coreVersion} manifest invalid: ${manifestCheck.errors.join('; ')}`);
      const lintCheck = lintAddonSet([result.files['addon.json']], { coreVersion });
      assert.equal(lintCheck.ok, true, `${kind}@${coreVersion} lint failed: ${lintCheck.errors.join('; ')}`);
      const catalogCheck = validateCatalog(result.files['catalog.json'], { allowPlaceholderHashes: true });
      assert.equal(catalogCheck.ok, true, `${kind}@${coreVersion} catalog invalid: ${catalogCheck.errors.join('; ')}`);
      assert.match(result.files['README.md'], /scripts\/addon-dev\.mjs catalog/);
      assert.doesNotMatch(result.files['README.md'], /scripts\/addon-contract\.mjs catalog/);
      assert.match(result.files['.github/workflows/validate-addon.yml'], /repository: stlim0727\/flight3d/);
      const usesLines = result.files['.github/workflows/validate-addon.yml']
        .split('\n')
        .map(line => line.match(/uses:\s*([^\s#]+)/)?.[1])
        .filter(Boolean);
      assert.ok(usesLines.length > 0);
      for (const ref of usesLines) {
        assert.match(ref, /^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/, `unpinned workflow action: ${ref}`);
      }
    }
  }
});

test('AddonPicker shows catalog Git info and clears it on failed reload', async () => {
  const commit = 'a'.repeat(40);
  const catalog = {
    schemaVersion: 1,
    git: {
      repository: 'https://github.com/stlim0727/flight3d-pacific-war',
      ref: 'fix/branch',
      commit,
      revision: commit.slice(0, 7),
    },
    addons: [{ id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) }],
  };
  const responses = new Map([
    ['https://packs.example/git.json', { ok: true, json: async () => catalog }],
    ['https://packs.example/bad.json', { ok: false, status: 404 }],
  ]);

  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      profileShareParams,
      validateCatalog,
      fetchImpl: async url => responses.get(url) ?? { ok: false, status: 404 },
    });
    picker.mount(parent);
    await picker.load('https://packs.example/git.json');
    const info = slots['[data-addon-git]'];
    assert.equal(info.hidden, false);
    const renderedText = () => [info.textContent, ...info.children.map(child => typeof child === 'string' ? child : `${child.textContent} ${child.children?.map(nested => nested.textContent ?? '').join(' ') ?? ''}`)].filter(Boolean).join(' ');
    assert.match(renderedText(), /fix\/branch/);
    assert.match(renderedText(), /aaaaaaa/);
    assert.equal(info.children.find(child => child.tagName === 'A')?.href, `https://github.com/stlim0727/flight3d-pacific-war/commit/${commit}`);

    await picker.load('https://packs.example/bad.json');
    assert.equal(info.hidden, true);
    assert.equal(info.children.length, 0);
  });
});

test('AddonPicker clears stale browse state on reload or failure and avoids innerHTML injection', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  const catalogA = {
    schemaVersion: 1,
    addons: [{ id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) }],
  };
  const catalogB = {
    schemaVersion: 1,
    addons: [{ id: 'demo/aircraft/jet', version: '2.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) }],
  };
  const responses = new Map([
    ['https://packs.example/a.json', { ok: true, json: async () => catalogA }],
    ['https://packs.example/b.json', { ok: true, json: async () => catalogB }],
    ['https://packs.example/bad.json', { ok: false, status: 404 }],
  ]);

  await withFakeDocument(async ({ parent, slots }) => {
    const trickyUrl = 'https://packs.example/a.json" data-injected="1';
    const picker = new AddonPicker({
      catalogUrl: trickyUrl,
      validateCatalog,
      fetchImpl: async url => responses.get(url) ?? { ok: false, status: 404 },
    });
    const root = picker.mount(parent);
    assert.doesNotMatch(root.innerHTML, /data-injected/);
    assert.equal(slots['.addon-catalog-url'].value, trickyUrl);

    await picker.load('https://packs.example/a.json');
    picker.selected.add('demo/region/sky');

    await picker.load('https://packs.example/b.json');
    assert.equal(picker.selected.size, 0);

    picker.selected.add('demo/aircraft/jet');
    await picker.load('https://packs.example/bad.json');
    assert.equal(picker.selected.size, 0);
  });
});

test('AddonPicker clear button removes the URL and saved addons', async () => {
  const catalog = {
    schemaVersion: 1,
    addons: [{ id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) }],
  };
  await withFakeDocument(async ({ parent, slots }) => {
    const storage = memoryStorage();
    saveSelectedAddons(catalog, ['demo/region/sky'], { storage });
    const picker = new AddonPicker({
      catalogUrl: 'https://packs.example/wrong-long-url.json',
      validateCatalog,
      storage,
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
    });
    picker.mount(parent);
    await picker.load('https://packs.example/a.json');
    assert.equal(loadSavedAddonProfile(storage)?.pins.length, 1);

    slots['.addon-catalog-clear'].dispatch('click');
    assert.equal(slots['.addon-catalog-url'].value, '');
    assert.equal(picker.catalog, null);
    assert.equal(picker.selected.size, 0);
    assert.equal(loadSavedAddonProfile(storage), null);
    assert.equal(storage.getItem(SAVED_ADDON_PROFILE_KEY), null);
    assert.equal(slots['.addon-picker-status'].textContent, picker.labels.urlCleared);
  });
});

test('installAddonPicker fetches an initial catalogUrl only once', async () => {
  let fetchCount = 0;
  const catalog = {
    schemaVersion: 1,
    addons: [{ id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) }],
  };
  await withFakeDocument(async ({ parent }) => {
    installAddonPicker(parent, {
      catalogUrl: 'https://packs.example/catalog.json',
      fetchImpl: async () => {
        fetchCount += 1;
        return { ok: true, json: async () => catalog };
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(fetchCount, 1);
  });
});

test('installAddonPicker surfaces a saved-addon startup failure in its status', async () => {
  const previous = globalThis.window?.addonStartupError;
  globalThis.window ??= {};
  globalThis.window.addonStartupError = 'checksum mismatch for demo/aircraft/skyhawk@1.0.0';
  try {
    await withFakeDocument(async ({ parent }) => {
      const picker = installAddonPicker(parent);
      assert.match(picker.status.textContent, /checksum mismatch/);
      assert.equal(picker.status.dataset.addonStartupError,
        'checksum mismatch for demo/aircraft/skyhawk@1.0.0');
    });
  } finally {
    if (previous === undefined) delete globalThis.window.addonStartupError;
    else globalThis.window.addonStartupError = previous;
  }
});

test('installAddonPicker opens and closes the separate detail dialog', async () => {
  await withFakeDocument(async ({ parent }) => {
    const dialog = createFakeElement('dialog');
    dialog.open = false;
    let shown = 0;
    let closed = 0;
    dialog.showModal = () => { dialog.open = true; shown += 1; };
    dialog.close = () => { dialog.open = false; closed += 1; };
    const openButton = createFakeElement('button');
    const closeButton = createFakeElement('button');
    const picker = installAddonPicker(parent, { dialog, openButton, closeButton });

    openButton.dispatch('click');
    assert.equal(dialog.open, true);
    assert.equal(shown, 1);
    closeButton.dispatch('click');
    assert.equal(dialog.open, false);
    assert.equal(closed, 1);

    picker.open();
    dialog.dispatch('click', { target: dialog });
    assert.equal(dialog.open, false);
    assert.equal(closed, 2);
  });
});

test('share URL round-trips through resolveSharedAddonPack for profile and legacy addonManifest links', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const regionManifest = buildAddonStarter({
    publisher: 'demo', name: 'sky', kind: 'region',
    version: '1.0.0', coreVersion: '1.8.0', title: 'Sky',
  }).files['addon.json'];
  const aircraftManifest = buildAddonStarter({
    publisher: 'demo', name: 'jet', kind: 'aircraft',
    version: '2.0.0', coreVersion: '1.8.0', title: 'Jet',
  }).files['addon.json'];

  const regionBytes = Buffer.from(JSON.stringify(regionManifest), 'utf8');
  const regionSha = createHash('sha256').update(regionBytes).digest('hex');
  const aircraftBytes = Buffer.from(JSON.stringify(aircraftManifest), 'utf8');
  const aircraftSha = createHash('sha256').update(aircraftBytes).digest('hex');

  const catalog = {
    schemaVersion: 1,
    addons: [
      { id: regionManifest.id, version: regionManifest.version, url: 'https://packs.example/sky.json', sha256: regionSha },
      { id: aircraftManifest.id, version: aircraftManifest.version, url: 'https://packs.example/jet.json', sha256: aircraftSha },
    ],
  };

  const fetchImpl = async url => {
    if (url === 'https://packs.example/sky.json') return { ok: true, arrayBuffer: async () => regionBytes };
    if (url === 'https://packs.example/jet.json') return { ok: true, arrayBuffer: async () => aircraftBytes };
    return { ok: false, status: 404 };
  };

  const shareUrl = buildAddonProfileUrl(catalog, [regionManifest.id], {
    baseUrl: 'https://flight.example/?',
    coreVersion: '1.8.0',
  });
  const boundPack = await resolveSharedAddonPack(new URL(shareUrl).search, { fetchImpl });
  assert.equal(boundPack.id, 'demo/region/sky');
  assert.equal(boundPack.version, '1.0.0');
  assert.equal(boundPack.sha256, regionSha);
  assert.match(boundPack.urlTemplate, /https:\/\/packs\.example\/demo\/sky\/1\.0\.0\/\{z\}\/\{y\}\/\{x\}\.png/);

  const aircraftUrl = buildAddonProfileUrl(catalog, [aircraftManifest.id], {
    baseUrl: 'https://flight.example/?',
    coreVersion: '1.8.0',
  });
  const boundAircraft = await resolveSharedAddonPack(new URL(aircraftUrl).search, { fetchImpl });
  assert.equal(boundAircraft.id, 'demo/aircraft/jet');
  assert.equal(boundAircraft.profile.pins.length, 1);

  await assert.rejects(
    resolveSharedAddonPack(new URL(shareUrl).search, {
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Buffer.from('{}') }),
    }),
    /checksum mismatch/,
  );

  const encodedLegacy = regionBytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const legacyPack = await resolveSharedAddonPack(
    `?addonManifest=${encodedLegacy}&addonSha256=${regionSha}`,
    { coreVersion: '1.8.0' },
  );
  assert.equal(legacyPack.id, 'demo/region/sky');
  assert.equal(await resolveSharedAddonPack(''), null);
});


test('owner/repo catalog shorthand resolves without altering raw picker input', async () => {
  assert.equal(resolveCatalogUrl('owner/repo'), 'https://raw.githubusercontent.com/owner/repo/main/catalog.json');
  await withFakeDocument(async ({ parent, slots }) => {
    const requested = [];
    const catalog = { schemaVersion: 1, addons: [] };
    const picker = new AddonPicker({
      fetchImpl: async url => { requested.push(url); return { ok: true, json: async () => catalog }; },
      validateCatalog,
    });
    picker.mount(parent);
    slots['.addon-catalog-url'].value = 'owner/repo';
    slots['.addon-catalog-load'].dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(slots['.addon-catalog-url'].value, 'owner/repo');
    assert.deepEqual(requested, ['https://raw.githubusercontent.com/owner/repo/main/catalog.json']);
    assert.equal(picker.catalogUrl, 'https://raw.githubusercontent.com/owner/repo/main/catalog.json');
  });
});

test('saved addon profile applies selected pins to a plain URL and loads again', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const regionManifest = buildAddonStarter({
    publisher: 'demo', name: 'sky', kind: 'region',
    version: '1.0.0', coreVersion: '1.8.0', title: 'Sky',
  }).files['addon.json'];
  const aircraftManifest = buildAddonStarter({
    publisher: 'demo', name: 'jet', kind: 'aircraft',
    version: '1.0.0', coreVersion: '1.8.0', title: 'Jet',
  }).files['addon.json'];
  const bytes = new Map([
    ['https://packs.example/sky.json', Buffer.from(JSON.stringify(regionManifest), 'utf8')],
    ['https://packs.example/jet.json', Buffer.from(JSON.stringify(aircraftManifest), 'utf8')],
  ]);
  const catalog = { schemaVersion: 1, addons: [
    { id: regionManifest.id, version: regionManifest.version, url: 'https://packs.example/sky.json', sha256: createHash('sha256').update(bytes.get('https://packs.example/sky.json')).digest('hex') },
    { id: aircraftManifest.id, version: aircraftManifest.version, url: 'https://packs.example/jet.json', sha256: createHash('sha256').update(bytes.get('https://packs.example/jet.json')).digest('hex') },
  ] };
  const storage = memoryStorage();
  saveSelectedAddons(catalog, [regionManifest.id, aircraftManifest.id], { coreVersion: '1.8.0', storage });
  assert.equal(loadSavedAddonProfile(storage).pins.length, 2);

  const search = resolveAddonSearch('?quality=high', { storage });
  assert.equal(new URLSearchParams(search).get('quality'), 'high');
  assert.equal(new URLSearchParams(search).get('pack'), regionManifest.id);
  const bound = await resolveSharedAddonPack(search, {
    coreVersion: '1.8.0',
    fetchImpl: async url => ({ ok: bytes.has(url), arrayBuffer: async () => bytes.get(url) }),
  });
  assert.equal(bound.id, regionManifest.id);
  assert.equal(bound.version, regionManifest.version);
  assert.match(bound.urlTemplate, /https:\/\/packs\.example/);

  clearSavedAddonProfile(storage);
  assert.equal(storage.getItem(SAVED_ADDON_PROFILE_KEY), null);
  assert.equal(resolveAddonSearch('?quality=high', { storage }), '?quality=high');
  assert.equal(resolveAddonSearch('?pack=other%2Fregion%2Ftown', { storage }), '?pack=other%2Fregion%2Ftown');
  assert.equal(hasExplicitAddonParams('?pack=other%2Fregion%2Ftown'), true);
  assert.equal(hasExplicitAddonParams('?airport=jeju'), false);
});

test('saveSelectedAddons rejects unavailable storage and empty selection', () => {
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
  ] };
  assert.throws(() => saveSelectedAddons(catalog, ['demo/region/sky'], { storage: null }), /local storage unavailable/);
  assert.throws(() => saveSelectedAddons(catalog, [], { storage: memoryStorage() }), /select at least one addon/);
});

test('saved addon profile ignores corrupt and unreadable storage', () => {
  const corrupt = memoryStorage();
  corrupt.setItem(SAVED_ADDON_PROFILE_KEY, '{not json');
  assert.equal(loadSavedAddonProfile(corrupt), null);
  assert.equal(resolveAddonSearch('', { storage: corrupt }), '');

  const unreadable = {
    getItem() { throw new Error('storage blocked'); },
    setItem() { throw new Error('storage blocked'); },
    removeItem() { throw new Error('storage blocked'); },
  };
  assert.equal(loadSavedAddonProfile(unreadable), null);
  assert.equal(resolveAddonSearch('?airport=jeju', { storage: unreadable }), '?airport=jeju');
  assert.doesNotThrow(() => clearSavedAddonProfile(unreadable));
});

test('AddonPicker saves, restores, and removes the default-flight addons', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
    { id: 'demo/aircraft/jet', version: '1.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  const storage = memoryStorage();
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      validateCatalog,
      storage,
    });
    picker.mount(parent);
    await picker.load('https://packs.example/catalog.json');
    assert.equal(loadSavedAddonProfile(storage), null);

    const skyEntry = { id: 'demo/region/sky', title: 'Sky', version: '1.0.0' };
    assert.equal(await picker.addEntry(skyEntry), true);
    assert.match(slots['.addon-picker-status'].textContent, /추가됨/);
    assert.equal(loadSavedAddonProfile(storage)?.pins.length, 1);
    slots['.addon-undo-btn'].dispatch('click');
    assert.equal(loadSavedAddonProfile(storage), null);
    assert.equal(await picker.addEntry(skyEntry), true);

    const reopened = new AddonPicker({
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      validateCatalog,
      storage,
    });
    reopened.mount(parent);
    await reopened.load('https://packs.example/catalog.json');
    assert.deepEqual(loadSavedAddonProfile(storage)?.pins.map(pin => pin.id), ['demo/region/sky']);
    assert.equal(reopened.isSaved('demo/region/sky'), true);

    const savedBeforeRemove = loadSavedAddonProfile(storage);
    reopened.lastAction = { entry: { id: 'demo/region/sky', title: 'Sky' } };
    assert.equal(reopened.removePin('demo/region/sky', '1.0.0'), true);
    assert.equal(loadSavedAddonProfile(storage), null);
    assert.equal(slots['.addon-undo'].hidden, false);
    assert.equal(reopened.undoLastAction(), true);
    assert.deepEqual(loadSavedAddonProfile(storage)?.pins, savedBeforeRemove.pins);
    assert.equal(slots['.addon-undo'].hidden, true);
  });
});

test('AddonPicker notifies the caller after add and remove', async () => {
  const catalog = { schemaVersion: 1, addons: [
    { id: 'med/region/island', version: '1.0.0', url: 'https://packs.example/island.json', sha256: 'a'.repeat(64) },
  ] };
  const storage = memoryStorage();
  let applied = 0;
  await withFakeDocument(async ({ parent }) => {
    const picker = new AddonPicker({
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      validateCatalog,
      storage,
      onApplied: () => { applied += 1; },
    });
    picker.mount(parent);
    await picker.load('https://packs.example/catalog.json');
    assert.equal(await picker.addEntry({ id: 'med/region/island', title: 'Island' }), true);
    assert.equal(picker.removePin('med/region/island', '1.0.0'), true);
  });
  assert.equal(applied, 2);
});

test('incompatible saved pins are not restored into the picker', async () => {
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64), compatible: false },
  ] };
  const storage = memoryStorage();
  saveSelectedAddons(catalog, ['demo/region/sky'], { storage });
  await withFakeDocument(async ({ parent }) => {
    const picker = new AddonPicker({
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      validateCatalog,
      storage,
    });
    picker.mount(parent);
    await picker.load('https://packs.example/catalog.json');
    assert.equal(picker.selected.size, 0);
  });
});

test('GitHub repository URL resolves to the catalog raw URL', () => {
  const raw = 'https://raw.githubusercontent.com/stlim0727/flight3d-skyhawk-addon/main/catalog.json';
  assert.equal(
    resolveCatalogUrl('https://github.com/stlim0727/flight3d-skyhawk-addon'),
    raw,
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/stlim0727/flight3d-skyhawk-addon/'),
    raw,
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/stlim0727/flight3d-skyhawk-addon/tree/main'),
    raw,
  );
  assert.equal(
    resolveCatalogUrl('https://raw.githubusercontent.com/owner/repo/main/catalog.json'),
    'https://raw.githubusercontent.com/owner/repo/main/catalog.json',
  );
});

test('GitHub branch and blob URLs preserve slash-separated refs', () => {
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/tree/feat/addons'),
    'https://raw.githubusercontent.com/owner/repo/feat/addons/catalog.json',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/blob/feat/addons/catalog.json'),
    'https://raw.githubusercontent.com/owner/repo/feat/addons/catalog.json',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/blob/main/docs/catalog.json'),
    'https://raw.githubusercontent.com/owner/repo/main/docs/catalog.json',
  );
});

test('removing one saved addon keeps the remaining pin and selection', async () => {
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
    { id: 'demo/aircraft/jet', version: '2.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  const storage = memoryStorage();
  saveSelectedAddons(catalog, ['demo/region/sky', 'demo/aircraft/jet'], { coreVersion: '1.8.0', storage });
  await withFakeDocument(async ({ parent, slots }) => {
    slots['.addon-saved-list'] = createFakeElement('div');
    slots['.addon-saved-remove'] = createFakeElement('button');
    let fetchCount = 0;
    const picker = new AddonPicker({
      fetchImpl: async () => {
        fetchCount += 1;
        return { ok: true, json: async () => catalog };
      },
      validateCatalog,
      storage,
    });
    picker.mount(parent);
    await picker.load('https://packs.example/catalog.json');
    assert.deepEqual([...picker.selected], ['demo/region/sky', 'demo/aircraft/jet']);
    assert.equal(slots['.addon-saved-list'].children.length, 2);

    const firstRemove = slots['.addon-saved-list'].children[0].children[1];
    firstRemove.dispatch('click');
    const saved = loadSavedAddonProfile(storage);
    assert.equal(saved?.coreVersion, '1.8.0');
    assert.deepEqual(saved?.pins, [{
      id: 'demo/aircraft/jet', version: '2.0.0',
      url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64),
    }]);
    assert.deepEqual([...picker.selected], ['demo/aircraft/jet']);
    assert.equal(slots['.addon-saved-list'].children.length, 1);
    assert.equal(slots['.addon-remove'].hidden, false);
    assert.equal(fetchCount, 1);
  });
});

test('saved catalog URL restores selected addons in the picker after reload', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
  ] };
  const otherCatalog = { schemaVersion: 1, addons: [
    { id: 'demo/aircraft/jet', version: '1.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  const catalogUrl = 'https://packs.example/catalog.json';
  const otherCatalogUrl = 'https://other.example/catalog.json';
  const fetchImpl = async url => {
    if (url === catalogUrl) return { ok: true, json: async () => catalog };
    if (url === otherCatalogUrl) return { ok: true, json: async () => otherCatalog };
    return { ok: false, status: 404 };
  };
  const storage = memoryStorage();

  await withFakeDocument(async ({ parent }) => {
    const initial = installAddonPicker(parent, { storage, fetchImpl });
    await initial.load(catalogUrl);
    assert.equal(loadSavedAddonCatalogUrl(storage), null);
    assert.equal(await initial.addEntry({ id: 'demo/region/sky', title: 'Sky' }), true);
    assert.equal(loadSavedAddonCatalogUrl(storage), catalogUrl);

    // Previewing another catalog without applying must not overwrite the saved catalog URL.
    await initial.load(otherCatalogUrl);
    assert.equal(loadSavedAddonCatalogUrl(storage), catalogUrl);
  });

  await withFakeDocument(async ({ parent, slots }) => {
    const reloaded = installAddonPicker(parent, { storage, fetchImpl });
    assert.equal(slots['.addon-catalog-url'].value, catalogUrl);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual([...reloaded.selected], ['demo/region/sky']);
    assert.equal(reloaded.isSaved('demo/region/sky'), true);

    slots['.addon-catalog-clear'].dispatch('click');
    assert.equal(storage.getItem(SAVED_ADDON_PROFILE_KEY), null);
    assert.equal(storage.getItem(SAVED_ADDON_CATALOG_KEY), null);
  });

  storage.setItem(SAVED_ADDON_CATALOG_KEY, 'javascript:alert(1)');
  assert.equal(loadSavedAddonCatalogUrl(storage), null);

  const blocked = {
    getItem() { throw new Error('storage blocked'); },
    setItem() { throw new Error('storage blocked'); },
    removeItem() { throw new Error('storage blocked'); },
  };
  assert.equal(loadSavedAddonCatalogUrl(blocked), null);
  assert.doesNotThrow(() => saveAddonCatalogUrl(catalogUrl, { storage: blocked }));
  assert.doesNotThrow(() => saveAddonCatalogUrl('', { storage: blocked }));
});

test('AddonPicker.removePin uses globalThis.localStorage when storage option is omitted', async () => {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const ls = memoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: ls });
  try {
    const catalog = {
      schemaVersion: 1,
      addons: [
        { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
        { id: 'demo/aircraft/jet', version: '2.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
      ],
    };
    saveSelectedAddons(catalog, ['demo/region/sky', 'demo/aircraft/jet'], { coreVersion: '1.8.0' });
    await withFakeDocument(async ({ parent, slots }) => {
      slots['.addon-saved-list'] = createFakeElement('div');
      const picker = installAddonPicker(parent, {
        fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      });
      await picker.load('https://packs.example/catalog.json');
      assert.equal(slots['.addon-saved-list'].children.length, 2);

      const firstRemove = slots['.addon-saved-list'].children[0].children[1];
      firstRemove.dispatch('click');
      assert.deepEqual(loadSavedAddonProfile()?.pins.map(pin => pin.id), ['demo/aircraft/jet']);
      assert.deepEqual([...picker.selected], ['demo/aircraft/jet']);

      assert.equal(picker.removePin('demo/aircraft/jet', '2.0.0'), true);
      assert.equal(loadSavedAddonProfile(), null);
      assert.equal(picker.selected.size, 0);
    });

    saveSelectedAddons(catalog, ['demo/region/sky', 'demo/aircraft/jet']);
    const remaining = removeSavedAddonPin('demo/region/sky', '1.0.0');
    assert.deepEqual(remaining.map(pin => pin.id), ['demo/aircraft/jet']);
    assert.equal(removeSavedAddonPin('demo/aircraft/jet', '2.0.0'), null);
    assert.equal(loadSavedAddonProfile(), null);
  } finally {
    if (prevDesc) Object.defineProperty(globalThis, 'localStorage', prevDesc);
    else delete globalThis.localStorage;
  }
});

test('AddonPicker shows an active Exclusive Pack with saved status and returns to base', async () => {
  const storage = memoryStorage();
  savePackMode({
    mode: 'exclusive',
    packId: 'pacific-war-1942',
    alias: 'pacific',
    title: 'Pacific War 1942',
    catalogUrl: 'https://packs.example/pacific/catalog.json',
  }, { storage });

  let deactivated = 0;
  let applied = 0;
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage,
      activePack: {
        pack: { id: 'pacific-war-1942', alias: 'pacific', title: 'Pacific War 1942' },
        catalogUrl: 'https://packs.example/pacific/catalog.json',
      },
      onDeactivateExclusivePack: async () => {
        deactivated += 1;
        savePackMode(null, { storage });
        return { ok: true };
      },
      onApplied: () => { applied += 1; },
    });
    picker.mount(parent);

    assert.equal(slots['.addon-pack-deactivate'].hidden, false);
    assert.match(slots['.addon-current-status'].children[0].textContent, /교체 팩/);
    assert.match(slots['.addon-current-status'].children[1].children[0].textContent, /Pacific War 1942/);
    assert.match(slots['.addon-current-status'].children[1].children[1].textContent, /자동으로 적용/);

    await picker.deactivateExclusivePack(slots['.addon-pack-deactivate']);
    assert.equal(deactivated, 1);
    assert.equal(slots['.addon-pack-deactivate'].hidden, true);
    assert.match(slots['.addon-current-status'].children[0].textContent, /Flight3D 기본 팩/);
    assert.match(slots['.addon-picker-status'].textContent, /Flight3D 기본 팩으로 돌아왔습니다/);
    assert.equal(applied, 0);
  });
});

test('AddonPicker activation status uses the requested catalog if browsing changes during activation', async () => {
  const packCatalog = {
    schemaVersion: 1,
    pack: { id: 'pacific-war-1942', title: 'Pacific War 1942', mode: 'exclusive' },
    addons: [],
  };
  const browseCatalog = {
    schemaVersion: 1,
    addons: [{ id: 'demo/region/bay', version: '1.0.0', url: 'https://packs.example/bay.json', sha256: 'b'.repeat(64) }],
  };
  let finishActivation;
  const activationGate = new Promise(resolve => { finishActivation = resolve; });
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage: memoryStorage(),
      onActivateExclusivePack: () => activationGate,
    });
    picker.mount(parent);
    picker.applyCatalog(packCatalog, { catalogUrl: 'https://packs.example/pacific/catalog.json' });

    const activating = picker.activateExclusivePack(createFakeElement('button'));
    picker.applyCatalog(browseCatalog, { catalogUrl: 'https://packs.example/other/catalog.json' });
    finishActivation({ ok: true });
    assert.equal(await activating, true);
    assert.match(slots['.addon-current-status'].children[1].children[0].textContent, /Pacific War 1942/);
    assert.equal(picker.activePack.catalogUrl, 'https://packs.example/pacific/catalog.json');
  });
});

test('AddonPicker labels a URL-only Exclusive Pack as not saved', async () => {
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage: memoryStorage(),
      activePack: {
        pack: { id: 'pacific-war-1942', alias: 'pacific', title: 'Pacific War 1942' },
        catalogUrl: 'https://packs.example/pacific/catalog.json',
      },
    });
    picker.mount(parent);
    assert.match(slots['.addon-current-status'].children[1].children[1].textContent, /저장되지 않음/);
  });
});

test('AddonPicker ignores stale load responses after clearUrl or a newer load', async () => {
  const catalogA = {
    schemaVersion: 1,
    addons: [{ id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) }],
  };
  const catalogB = {
    schemaVersion: 1,
    addons: [{ id: 'demo/aircraft/jet', version: '2.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) }],
  };
  const deferred = new Map();
  const fetchImpl = url => new Promise((resolve, reject) => deferred.set(url, { resolve, reject }));

  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ fetchImpl, validateCatalog, storage: memoryStorage() });
    picker.mount(parent);

    const pendingCleared = picker.load('https://packs.example/slow-clear.json');
    picker.clearUrl();
    deferred.get('https://packs.example/slow-clear.json').resolve({ ok: true, json: async () => catalogA });
    await pendingCleared;
    assert.equal(picker.catalog, null);
    assert.equal(picker.selected.size, 0);
    assert.equal(slots['.addon-picker-status'].textContent, picker.labels.urlCleared);

    const slowLoad = picker.load('https://packs.example/slow.json');
    const fastLoad = picker.load('https://packs.example/fast.json');
    deferred.get('https://packs.example/fast.json').resolve({ ok: true, json: async () => catalogB });
    await fastLoad;
    deferred.get('https://packs.example/slow.json').reject(new Error('network timeout'));
    await slowLoad;
    assert.equal(picker.catalog, catalogB);
    assert.equal(picker.catalogUrl, 'https://packs.example/fast.json');
    assert.equal(slots['.addon-picker-status'].textContent, '');
  });
});

test('AddonPicker.addEntry keeps saved pins from another catalog while adding current catalog pins', async () => {
  const catalogA = {
    schemaVersion: 1,
    addons: [
      { id: 'demo/region/sky', version: '1.0.0', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
      { id: 'demo/region/bay', version: '1.0.0', url: 'https://packs.example/bay.json', sha256: 'c'.repeat(64) },
    ],
  };
  const catalogB = {
    schemaVersion: 1,
    addons: [
      { id: 'demo/aircraft/jet', version: '2.0.0', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
    ],
  };
  const urlA = 'https://packs.example/a/catalog.json';
  const urlB = 'https://packs.example/b/catalog.json';
  const storage = memoryStorage();
  const fetchImpl = async url => {
    if (url === urlA) return { ok: true, json: async () => catalogA };
    if (url === urlB) return { ok: true, json: async () => catalogB };
    return { ok: false, status: 404 };
  };

  await withFakeDocument(async ({ parent, slots }) => {
    slots['.addon-saved-list'] = createFakeElement('div');
    const picker = new AddonPicker({ fetchImpl, validateCatalog, storage, coreVersion: '1.8.0' });
    picker.mount(parent);

    await picker.load(urlA);
    assert.equal(await picker.addEntry({ id: 'demo/region/sky', version: '1.0.0', title: 'Sky' }), true);
    assert.equal(await picker.addEntry({ id: 'demo/region/bay', version: '1.0.0', title: 'Bay' }), true);
    assert.deepEqual(
      loadSavedAddonProfile(storage)?.pins.map(pin => pin.id).sort(),
      ['demo/region/bay', 'demo/region/sky'],
    );

    await picker.load(urlB);
    assert.equal(await picker.addEntry({ id: 'demo/aircraft/jet', version: '2.0.0', title: 'Jet' }), true);
    assert.deepEqual(
      loadSavedAddonProfile(storage)?.pins.map(pin => pin.id).sort(),
      ['demo/aircraft/jet', 'demo/region/bay', 'demo/region/sky'],
    );
    assert.equal(slots['.addon-saved-list'].children.length, 3);

    assert.equal(picker.removePin('demo/region/bay', '1.0.0'), true);
    assert.deepEqual(
      loadSavedAddonProfile(storage)?.pins.map(pin => pin.id).sort(),
      ['demo/aircraft/jet', 'demo/region/sky'],
    );
  });

  const merged = mergeSelectedAddons(catalogB, ['demo/aircraft/jet'], { storage });
  assert.deepEqual(merged.pins.map(pin => pin.id).sort(), ['demo/aircraft/jet', 'demo/region/sky']);
});

test('resolveSharedAddonPack preserves region and aircraft pins together and supports aircraft and scenario addonManifest links', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const regionManifest = buildAddonStarter({
    publisher: 'demo', name: 'sky', kind: 'region',
    version: '1.0.0', coreVersion: '1.8.0', title: 'Sky',
  }).files['addon.json'];
  const aircraftManifest = buildAddonStarter({
    publisher: 'demo', name: 'jet', kind: 'aircraft',
    version: '2.0.0', coreVersion: '1.8.0', title: 'Jet',
  }).files['addon.json'];
  const scenarioManifest = buildAddonStarter({
    publisher: 'demo', name: 'tour', kind: 'scenario',
    version: '1.1.0', coreVersion: '1.8.0', title: 'Tour',
  }).files['addon.json'];

  const regionBytes = Buffer.from(JSON.stringify(regionManifest), 'utf8');
  const regionSha = createHash('sha256').update(regionBytes).digest('hex');
  const aircraftBytes = Buffer.from(JSON.stringify(aircraftManifest), 'utf8');
  const aircraftSha = createHash('sha256').update(aircraftBytes).digest('hex');
  const scenarioBytes = Buffer.from(JSON.stringify(scenarioManifest), 'utf8');
  const scenarioSha = createHash('sha256').update(scenarioBytes).digest('hex');

  const catalog = {
    schemaVersion: 1,
    addons: [
      { id: regionManifest.id, version: regionManifest.version, url: 'https://packs.example/sky.json', sha256: regionSha },
      { id: aircraftManifest.id, version: aircraftManifest.version, url: 'https://packs.example/jet.json', sha256: aircraftSha },
    ],
  };
  const fetchImpl = async url => {
    if (url === 'https://packs.example/sky.json') return { ok: true, arrayBuffer: async () => regionBytes };
    if (url === 'https://packs.example/jet.json') return { ok: true, arrayBuffer: async () => aircraftBytes };
    return { ok: false, status: 404 };
  };

  const combinedUrl = buildAddonProfileUrl(catalog, [regionManifest.id, aircraftManifest.id], {
    baseUrl: 'https://flight.example/?',
    coreVersion: '1.8.0',
  });
  const combined = await resolveSharedAddonPack(new URL(combinedUrl).search, { fetchImpl });
  assert.equal(combined.id, regionManifest.id);
  assert.match(combined.urlTemplate, /https:\/\/packs\.example\/demo\/sky\/1\.0\.0\/\{z\}\/\{y\}\/\{x\}\.png/);
  assert.equal(combined.profile.pins.length, 2);
  assert.equal(combined.aircraft.packId, aircraftManifest.id);
  assert.equal(combined.aircrafts.length, 1);
  assert.equal(combined.aircrafts[0].id, aircraftManifest.aircraft.id);

  const encodeManifest = bytes => bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const aircraftLegacy = await resolveSharedAddonPack(
    `?addonManifest=${encodeManifest(aircraftBytes)}&addonSha256=${aircraftSha}`,
    { coreVersion: '1.8.0' },
  );
  assert.equal(aircraftLegacy.id, aircraftManifest.id);
  assert.equal(aircraftLegacy.version, aircraftManifest.version);
  assert.equal(aircraftLegacy.sha256, aircraftSha);
  assert.equal(aircraftLegacy.aircraft.packId, aircraftManifest.id);
  assert.equal(aircraftLegacy.aircrafts.length, 1);

  const scenarioLegacy = await resolveSharedAddonPack(
    `?addonManifest=${encodeManifest(scenarioBytes)}&addonSha256=${scenarioSha}`,
    { coreVersion: '1.8.0' },
  );
  assert.equal(scenarioLegacy.id, scenarioManifest.id);
  assert.equal(scenarioLegacy.version, scenarioManifest.version);
  assert.equal(scenarioLegacy.sha256, scenarioSha);
});

test('resolveCatalogUrl handles .git suffix and leaves non-catalog GitHub paths unchanged', () => {
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo.git'),
    'https://raw.githubusercontent.com/owner/repo/main/catalog.json',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo.git/tree/main'),
    'https://raw.githubusercontent.com/owner/repo/main/catalog.json',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/issues/1'),
    'https://github.com/owner/repo/issues/1',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/pull/2'),
    'https://github.com/owner/repo/pull/2',
  );
  assert.equal(
    resolveCatalogUrl('https://github.com/owner/repo/blob/main/addon.json'),
    'https://github.com/owner/repo/blob/main/addon.json',
  );
});

test('AddonPicker shows a separate source link for each catalog addon', async () => {
  const catalog = {
    schemaVersion: 1,
    addons: [
      {
        id: 'demo/region/sky',
        version: '1.0.0',
        url: 'https://raw.githubusercontent.com/demo/sky-addon/main/addons/region/sky/addon.json',
        sha256: 'a'.repeat(64),
      },
      {
        id: 'demo/aircraft/jet',
        version: '1.0.0',
        url: 'https://stlim0727.github.io/flight3d-addons/addons/demo/aircraft/jet/addon.json',
        sha256: 'b'.repeat(64),
      },
    ],
  };
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage: memoryStorage(), validateCatalog, fetchImpl: async () => ({ ok: false }) });
    picker.mount(parent);
    picker.applyCatalog(catalog);
    const items = slots['.addon-list'].children;
    assert.equal(items.length, 2);
    const rawLink = items[0].children[0].children.find(child => child.tagName === 'A');
    assert.equal(rawLink.tagName, 'A');
    assert.match(rawLink.textContent, /소스: demo\/sky-addon@main/);
    assert.equal(rawLink.href, 'https://github.com/demo/sky-addon/blob/main/addons/region/sky/addon.json');
    const pagesLink = items[1].children[0].children.find(child => child.tagName === 'A');
    assert.equal(pagesLink.href, 'https://github.com/stlim0727/flight3d-addons/blob/main/addons/demo/aircraft/jet/addon.json');

    picker.applyCatalog({
      schemaVersion: 1,
      addons: [{
        id: 'demo/aircraft/preview',
        version: '1.0.0',
        url: 'https://stlim0727.github.io/flight3d-addons/previews/pr-77/prcraft.json',
        sha256: 'c'.repeat(64),
      }],
    });
    assert.equal(slots['.addon-list'].children[0].children[0].children.find(child => child.tagName === 'A'), undefined);
  });
});

test('AddonPicker pack switch displays the catalog notice and switches through the caller', async () => {
  const storage = memoryStorage();
  const pack = {
    id: 'pacific-war-1942',
    alias: 'pacific',
    title: 'Pacific War 1942',
    catalogUrl: 'https://packs.example/pacific/catalog.json',
  };
  let activated = null;
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage,
      registeredPacks: [pack],
      validateCatalog: () => ({ ok: true }),
      fetchImpl: async url => {
        assert.equal(url, pack.catalogUrl);
        return Response.json({ pack: { ...pack, pickerNotice: 'Read the catalog-specific briefing.' }, addons: [] });
      },
      onActivatePackTarget: async target => {
        activated = target;
        return { ok: true, activePack: { pack, catalogUrl: pack.catalogUrl } };
      },
    });
    picker.mount(parent);
    slots['.addon-switch-pack'].dispatch('click');
    assert.equal(picker.screen, 'switch');
    await new Promise(resolve => setImmediate(resolve));
    const card = slots['.addon-switch-list'].children.find(child => child.className === 'addon-switch-card' && child.children.length === 4);
    const notice = card.children[2].textContent;
    assert.equal(notice, 'Read the catalog-specific briefing.');
    const activate = card.children[3];
    assert.match(activate.textContent, /1942로 전환/);
    activate.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(activated, pack);
    assert.equal(picker.screen, 'manage');
    assert.match(slots['.addon-current-status'].children[1].children[0].textContent, /Pacific War 1942/);
  });
});

test('AddonPicker shared-link preview leaves saved content and active pack unchanged', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/aircraft/jet', version: '1.0.0', title: 'P-38 Lightning', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage,
      validateCatalog,
      fetchImpl: async () => ({ ok: true, json: async () => catalog }),
      activePack: { pack: { id: 'pacific-war-1942', title: 'Pacific War 1942' }, catalogUrl: 'https://packs.example/pacific/catalog.json' },
    });
    picker.mount(parent);
    slots['.addon-link-input'].value = 'https://packs.example/catalog.json';
    const preview = await picker.previewLink();
    assert.equal(preview.entries.length, 1);
    assert.match(slots['.addon-link-preview-detail'].children[1].textContent, /기체 선택 목록/);
    assert.equal(loadSavedAddonProfile(storage), null);
    assert.match(slots['.addon-current-status'].children[0].textContent, /교체 팩/);

    const action = slots['.addon-link-preview-detail'].children.find(child => child.className === 'btn addon-preview-action');
    action.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(loadSavedAddonProfile(storage)?.pins.length, 1);
    assert.match(slots['.addon-picker-status'].textContent, /기본 팩으로 돌아가면 사용할 수 있습니다/);
    assert.match(slots['.addon-current-status'].children[0].textContent, /교체 팩/);
  });
});

test('AddonPicker installs every entry shown in a shared catalog preview', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', title: 'Sky', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
    { id: 'demo/aircraft/jet', version: '2.0.0', title: 'Jet', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    slots['.addon-link-input'].value = 'https://packs.example/catalog.json';
    const preview = await picker.previewLink();
    assert.equal(preview.entries.length, 2);
    const action = slots['.addon-link-preview-detail'].children.find(child => child.className === 'btn addon-preview-action');
    action.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(loadSavedAddonProfile(storage)?.pins.map(pin => pin.id).sort(), ['demo/aircraft/jet', 'demo/region/sky']);
    assert.equal(slots['.addon-undo-btn'].hidden, false);
  });
});

test('AddonPicker enables the add button when a newer version is available', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '2.0.0', title: 'Sky', url: 'https://packs.example/sky2.json', sha256: 'c'.repeat(64) },
  ] };
  saveSelectedAddons({ schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', title: 'Sky', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64) },
  ] }, ['demo/region/sky'], { storage });
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    picker.applyCatalog(catalog);
    picker.showDetail({ id: 'demo/region/sky', version: '2.0.0', title: 'Sky', kind: 'region' });
    const add = slots['.addon-detail-body'].children.find(child => child.className === 'btn addon-detail-add');
    assert.equal(add.disabled, false);
    assert.equal(add.textContent, picker.labels.apply);
    assert.equal(await picker.addEntry({ id: 'demo/region/sky', version: '2.0.0', title: 'Sky' }), true);
    assert.equal(loadSavedAddonProfile(storage)?.pins[0].version, '2.0.0');
  });
});

test('AddonPicker replaces the displayed undo action after adding new content', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/a', version: '1.0.0', title: 'A', url: 'https://packs.example/a.json', sha256: 'a'.repeat(64) },
    { id: 'demo/region/b', version: '1.0.0', title: 'B', url: 'https://packs.example/b.json', sha256: 'b'.repeat(64) },
  ] };
  saveSelectedAddons(catalog, ['demo/region/a', 'demo/region/b'], { storage });
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    picker.applyCatalog(catalog);
    assert.equal(picker.removePin('demo/region/a', '1.0.0'), true);
    assert.match(slots['.addon-undo-message'].textContent, /A을 제거했습니다/);
    assert.equal(await picker.addEntry({ id: 'demo/region/a', version: '1.0.0', title: 'A' }), true);
    assert.match(slots['.addon-undo-message'].textContent, /추가됨/);
  });
});

test('AddonPicker previews a shared app URL without fetching its page as a catalog', async () => {
  const storage = memoryStorage();
  globalThis.atob ??= value => Buffer.from(value, 'base64').toString('binary');
  globalThis.btoa ??= value => Buffer.from(value, 'binary').toString('base64');
  const manifest = buildAddonStarter({
    publisher: 'demo', name: 'jet', kind: 'aircraft',
    version: '1.2.0', coreVersion: '1.0.0', title: 'Jet',
  }).files['addon.json'];
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const manifestSha = createHash('sha256').update(manifestBytes).digest('hex');
  const encodedManifest = bytes => bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const profile = { schemaVersion: 1, coreVersion: '1.0.0', pins: [
    { id: 'demo/aircraft/jet', version: '1.2.0', url: encodedManifest(manifestBytes), sha256: manifestSha },
  ] };
  const encoded = Buffer.from(JSON.stringify(profile)).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const sharedUrl = `https://flight.example/?pack=demo%2Faircraft%2Fjet&version=1.2.0&profile=${encoded}`;
  let fetched = 0;
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({
      storage,
      validateCatalog,
      fetchImpl: async () => { fetched += 1; return { ok: true, arrayBuffer: async () => manifestBytes }; },
    });
    picker.mount(parent);
    slots['.addon-link-input'].value = sharedUrl;
    const preview = await picker.previewLink();
    assert.equal(preview.entries.length, 1);
    assert.equal(preview.entries[0].id, 'demo/aircraft/jet');
    assert.equal(fetched, 1);
    assert.equal(loadSavedAddonProfile(storage), null);
  });
});

test('AddonPicker shared-link add preserves pin URL and checksum', async () => {
  const storage = memoryStorage();
  globalThis.atob ??= value => Buffer.from(value, 'base64').toString('binary');
  globalThis.btoa ??= value => Buffer.from(value, 'binary').toString('base64');
  const manifest = buildAddonStarter({ publisher: 'demo', name: 'jet', kind: 'aircraft', version: '1.2.0', coreVersion: '1.0.0', title: 'Jet' }).files['addon.json'];
  const bytes = Buffer.from(JSON.stringify(manifest));
  const manifestSha = createHash('sha256').update(bytes).digest('hex');
  const encodedManifest = bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const profile = { schemaVersion: 1, coreVersion: '1.0.0', pins: [
    { id: 'demo/aircraft/jet', version: '1.2.0', url: encodedManifest, sha256: manifestSha },
  ] };
  const encodedProfile = Buffer.from(JSON.stringify(profile)).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => bytes }) });
    picker.mount(parent);
    slots['.addon-link-input'].value = `https://flight.example/?pack=demo%2Faircraft%2Fjet&version=1.2.0&profile=${encodedProfile}`;
    await picker.previewLink();
    const action = slots['.addon-link-preview-detail'].children.find(child => child.className === 'btn addon-preview-action');
    action.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    const saved = loadSavedAddonProfile(storage);
    assert.equal(saved?.pins[0].sha256, manifestSha);
    assert.equal(saved?.pins[0].url, encodedManifest);
  });
});

test('AddonPicker undo after add restores the previous saved profile exactly', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/a', version: '1.0.0', title: 'A', url: 'https://packs.example/a.json', sha256: 'a'.repeat(64) },
    { id: 'demo/region/b', version: '1.0.0', title: 'B', url: 'https://packs.example/b.json', sha256: 'b'.repeat(64) },
  ] };
  saveSelectedAddons(catalog, ['demo/region/a'], { storage });
  const before = loadSavedAddonProfile(storage);
  await withFakeDocument(async ({ parent }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    picker.applyCatalog(catalog);
    assert.equal(await picker.addEntry({ id: 'demo/region/b', version: '1.0.0', title: 'B' }), true);
    assert.equal(picker.undoLastAction(), true);
    assert.deepEqual(loadSavedAddonProfile(storage), before);
  });
});

test('AddonPicker link preview refuses incompatible catalog entries', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/region/sky', version: '1.0.0', title: 'Sky', url: 'https://packs.example/sky.json', sha256: 'a'.repeat(64), compatible: false },
  ] };
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    slots['.addon-link-input'].value = 'https://packs.example/catalog.json';
    const preview = await picker.previewLink();
    assert.equal(preview.entries.length, 0);
    const action = slots['.addon-link-preview-detail'].children.find(child => child.className === 'btn addon-preview-action');
    assert.equal(action.disabled, true);
    await action.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(loadSavedAddonProfile(storage), null);
  });
});

test('AddonPicker undo reenables the visible add button', async () => {
  const storage = memoryStorage();
  const catalog = { schemaVersion: 1, addons: [
    { id: 'demo/aircraft/jet', version: '1.0.0', title: 'Jet', url: 'https://packs.example/jet.json', sha256: 'b'.repeat(64) },
  ] };
  await withFakeDocument(async ({ parent, slots }) => {
    const picker = new AddonPicker({ storage, validateCatalog, fetchImpl: async () => ({ ok: true, json: async () => catalog }) });
    picker.mount(parent);
    picker.applyCatalog(catalog);
    const entry = { id: 'demo/aircraft/jet', version: '1.0.0', title: 'Jet', kind: 'aircraft' };
    picker.showDetail(entry);
    const button = slots['.addon-detail-body'].children.find(child => child.className === 'btn addon-detail-add');
    await picker.addEntry(entry, button);
    assert.equal(button.disabled, true);
    assert.equal(picker.undoLastAction(), true);
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, picker.labels.apply);
  });
});

test('saved profile pins recover from a regenerated catalog while shared links stay strict', async () => {
  globalThis.btoa ??= binary => Buffer.from(binary, 'binary').toString('base64');
  globalThis.atob ??= b64 => Buffer.from(b64, 'base64').toString('binary');
  const manifest = buildAddonStarter({
    publisher: 'demo', name: 'jet', kind: 'aircraft',
    version: '1.0.0', coreVersion: '1.8.0', title: 'Jet',
  }).files['addon.json'];
  const bytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const updatedSha = createHash('sha256').update(bytes).digest('hex');
  const staleSha = 'a'.repeat(64);
  const catalogUrl = 'https://packs.example/catalog.json';
  const manifestUrl = 'https://packs.example/jet.json';
  const catalog = {
    schemaVersion: 1,
    addons: [{ id: manifest.id, version: manifest.version, url: manifestUrl, sha256: updatedSha, title: 'Jet' }],
  };
  const profile = {
    schemaVersion: 1,
    coreVersion: '1.8.0',
    pins: [{ id: manifest.id, version: manifest.version, url: manifestUrl, sha256: staleSha }],
  };
  const search = `?${profileShareParams(profile, { packId: manifest.id })}`;
  const catalogRequests = [];
  const fetchImpl = async (url, options) => {
    if (url === catalogUrl) {
      catalogRequests.push(options);
      return { ok: true, json: async () => catalog };
    }
    if (url === manifestUrl) return { ok: true, arrayBuffer: async () => bytes };
    return { ok: false, status: 404 };
  };

  await assert.rejects(resolveSharedAddonPack(search, { fetchImpl }), /checksum mismatch/);
  const pack = await resolveSharedAddonPack(search, {
    fetchImpl,
    allowCatalogRefresh: true,
    catalogRefreshUrl: catalogUrl,
  });
  assert.equal(pack.id, manifest.id);
  assert.equal(pack.sha256, updatedSha);
  assert.deepEqual(catalogRequests, [{ cache: 'no-store' }]);

  const map = new Map([['flight3d.addons.v1', JSON.stringify(profile)]]);
  globalThis.localStorage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  };
  try {
    await resolveSharedAddonPack(search, {
      fetchImpl,
      allowCatalogRefresh: true,
      catalogRefreshUrl: catalogUrl,
    });
    assert.equal(JSON.parse(map.get('flight3d.addons.v1')).pins[0].sha256, updatedSha);
  } finally {
    delete globalThis.localStorage;
  }
});
