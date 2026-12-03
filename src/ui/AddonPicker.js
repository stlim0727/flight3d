import { listAddons, loadAddonCatalog, resolveCatalogUrl, resolveSharedAddonPack } from '../addons/addonCatalogBrowser.js';
import { readProfileShareParams } from '../addons/regionPackBinding.js';
import { loadBaseAddonPrCatalog } from '../addons/baseAddonRegistry.js';
import {
  SAVED_ADDON_PROFILE_KEY,
  addSavedAddonPin, clearSavedAddonProfile, loadSavedAddonProfile,
  clearSavedPackMode, loadSavedPackMode, removeSavedAddonPin, saveAddonCatalogUrl,
} from '../addons/savedAddonProfile.js';
import { DEFAULT_EXCLUSIVE_PACKS, findRegisteredPack, resolvePackTarget } from '../addons/packRegistry.js';
import { serializeProfile } from '../addons/addonContract.js';

const LABELS = {
  title: '추가 콘텐츠',
  hint: '현재 플레이 팩, 기본 팩에 추가한 콘텐츠, 찾아보기와 공유 링크를 관리합니다.',
  catalogUrl: '카탈로그 URL',
  load: '불러오기',
  clearUrl: '주소 지우기',
  baseLoad: '기본 카탈로그',
  prNumber: 'PR 번호 (기본 레포)',
  prLoad: 'PR 불러오기',
  prStatusVerified: 'CI 검증 완료',
  urlCleared: '카탈로그 주소를 지웠습니다.',
  search: '검색',
  all: '전체',
  region: '지형',
  aircraft: '기체',
  scenario: '시나리오',
  currentTitle: '현재 적용 상태',
  baseMode: 'Flight3D 기본 팩',
  exclusiveMode: '교체 팩',
  baseModeActive: 'Flight3D 기본 팩 · 사용 중',
  packModeActive: '배타적 팩이 적용 중이며 기본 애드온은 사용되지 않습니다.',
  packModeSaved: '저장됨 — 기본 주소에서도 자동으로 적용됩니다.',
  packModeUrlOnly: '저장되지 않음 — 현재 주소에서만 적용됩니다.',
  packModeNameUnknown: '이름 없는 팩',
  switchPack: '팩 바꾸기',
  returnToBase: 'Flight3D 기본 팩으로 전환',
  returningToBase: 'Flight3D 기본 팩으로 전환 중…',
  returnToBaseReady: 'Flight3D 기본 팩으로 돌아왔습니다. 저장된 콘텐츠와 마지막 자유 비행 설정을 복원합니다.',
  returnToBaseError: 'Flight3D 기본 팩으로 전환하지 못했습니다.',
  basePackNotice: 'Flight3D 기본 팩으로 돌아가면 아래 콘텐츠를 사용할 수 있습니다.',
  advanced: '다른 카탈로그·PR 사용',
  compatible: '호환',
  incompatible: '미호환',
  empty: '표시할 애드온이 없습니다.',
  detailTitle: '상세',
  detailScopeBase: '기본 팩의 {kind} 선택 목록에 추가됩니다.',
  detailScopeExclusive: '이 팩은 현재 플레이 구성을 교체합니다. 활성화하면 기본 팩 기체와 자유 비행 대신 팩의 기체와 시나리오를 사용합니다.',
  detailBack: '뒤로',
  share: '선택 공유 링크 만들기',
  browse: '콘텐츠 찾아보기',
  openLink: '공유 링크로 열기',
  linkLabel: '받은 콘텐츠 링크를 붙여넣으세요.',
  preview: '미리보기',
  previewBadRequest: '링크를 확인할 수 없습니다. 주소가 올바른지 확인하세요.',
  previewNotFound: '링크에서 콘텐츠를 찾을 수 없습니다.',
  previewTemporary: '콘텐츠를 일시적으로 불러오지 못했습니다. 다시 시도하세요.',
  previewScope: '게임에서 바뀌는 내용',
  previewItems: '포함 항목',
  previewNoItems: '포함 항목 정보가 없습니다.',
  closePreview: '미리보기 닫기',
  apply: '기본 팩에 추가',
  adding: '추가 중…',
  applied: '추가됨',
  appliedWhileExclusive: '기본 팩에 추가했습니다. 기본 팩으로 돌아가면 사용할 수 있습니다.',
  savedTitle: '기본 팩에 추가한 콘텐츠',
  savedEmpty: '기본 팩에 추가한 콘텐츠가 없습니다.',
  savedRemove: '제거',
  removed: '{name}을 제거했습니다.',
  undo: '실행 취소',
  undoReady: '{name}을 다시 추가했습니다.',
  remove: '저장된 애드온 모두 제거',
  shareReady: '공유 링크가 준비되었습니다.',
  copy: '링크 복사',
  copied: '링크를 복사했습니다.',
  copyFailed: '링크를 복사하지 못했습니다. 주소를 직접 선택해 복사하세요.',
  applyReady: '선택한 애드온을 추가했습니다. 기본 주소에서도 적용됩니다.',
  applyError: '추가하지 못했습니다. 다시 시도하세요.',
  retry: '다시 시도',
  removeReady: '저장된 기본 애드온을 제거했습니다. 기본 주소에서 더 이상 사용하지 않습니다.',
  error: '애드온 카탈로그를 불러오지 못했습니다.',
  saveError: '선택한 애드온을 저장하지 못했습니다.',
  catalogGit: '카탈로그 커밋',
  catalogRef: '카탈로그 브랜치',
  addonSource: '소스',
  unknown: 'unknown',
  exclusivePackBadge: 'Exclusive Pack',
  exclusivePackActivate: '1942로 전환',
  exclusivePackActivating: '팩 불러오는 중…',
  exclusivePackReady: '배타적 팩을 활성화했습니다.',
  exclusivePackError: '배타적 팩을 활성화하지 못했습니다.',
  packUnknownNotice: '이 팩의 기체와 시나리오를 사용하며 자유 비행은 제공되지 않을 수 있습니다.',
  packCard: '{title} · 기체와 시나리오를 제공하는 교체 팩',
  developerCatalog: '카탈로그 (개발자 옵션)',
};

function restoreSavedProfile(saved, storage) {
  const target = storage === undefined ? globalThis.localStorage : storage;
  if (!target || !saved) return;
  try {
    target.setItem(SAVED_ADDON_PROFILE_KEY, serializeProfile(saved));
  } catch { /* Storage unavailable. */ }
}

function addonKindLabel(labels, id) {
  const kind = String(id ?? '').split('/')[1];
  return labels[kind] ?? labels.region ?? '콘텐츠';
}

function catalogGitInfo(catalog) {
  const info = catalog?.git;
  if (!info || typeof info !== 'object') return null;
  const commit = typeof info.commit === 'string' && /^[a-f0-9]{40}$/i.test(info.commit)
    ? info.commit
    : null;
  return {
    ref: typeof info.ref === 'string' && info.ref ? info.ref : null,
    revision: commit ? commit.slice(0, 7) : (typeof info.revision === 'string' && info.revision ? info.revision : null),
    href: commit && typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
      ? `${info.repository}/commit/${commit}`
      : null,
  };
}

function addonSourceInfo(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const raw = parsed.hostname === 'raw.githubusercontent.com'
      ? parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/)
      : null;
    if (raw) {
      const [, owner, repo, ref, filePath] = raw;
      return {
        title: `${owner}/${repo}@${ref}`,
        href: `https://github.com/${owner}/${repo}/blob/${ref}/${filePath}`,
      };
    }
    const pages = parsed.hostname.endsWith('.github.io')
      ? parsed.hostname.match(/^([^.]+)\.github\.io$/)
      : null;
    if (pages) {
      const owner = pages[1];
      const [, repo, filePath] = parsed.pathname.match(/^\/([^/]+)\/(.+)$/) ?? [];
      if (!repo || !filePath) return null;
      if (filePath.startsWith('previews/')) return null;
      return {
        title: `${owner}/${repo}@main`,
        href: `https://github.com/${owner}/${repo}/blob/main/${filePath}`,
      };
    }
    return null;
  } catch {
    return null;
  }
}


export class AddonPicker {
  constructor({ catalogUrl = '', defaultCatalogUrl = '', coreVersion, fetchImpl, validateCatalog, storage, prLoader, onApplied = () => {}, onActivateExclusivePack = null, onDeactivateExclusivePack = null, onActivatePackTarget = null, registeredPacks = [], activePack = null, labels = LABELS } = {}) {
    this.catalogUrl = catalogUrl;
    this.defaultCatalogUrl = defaultCatalogUrl;
    this.coreVersion = coreVersion;
    this.fetchImpl = fetchImpl;
    this.validateCatalog = validateCatalog;
    this.storage = storage;
    this.prLoader = prLoader ?? (prInput => loadBaseAddonPrCatalog(prInput, {
      fetchImpl: this.fetchImpl,
      coreVersion: this.coreVersion,
    }));
    this.onApplied = onApplied;
    this.onActivateExclusivePack = onActivateExclusivePack;
    this.onDeactivateExclusivePack = onDeactivateExclusivePack;
    this.onActivatePackTarget = onActivatePackTarget;
    this.registeredPacksOption = registeredPacks;
    this.registeredPackPresentation = new Map();
    this.activePack = activePack && typeof activePack === 'object' ? activePack : null;
    this.labels = labels;
    this.catalog = null;
    this.activePr = null;
    this.search = '';
    this.kind = 'all';
    this.selected = new Set();
    this.loadSeq = 0;
    this.root = null;
    this.screen = 'manage';
    this.detailEntry = null;
    this.preview = null;
    this.lastAction = null;
  }

  mount(parent) {
    if (!parent) return this.root;
    this.root = document.createElement('section');
    this.root.className = 'addon-picker';
    this.root.innerHTML = `
      <div class="addon-manage" data-addon-screen>
        <h4>${this.labels.currentTitle}</h4>
        <div class="addon-current-status" role="status" aria-live="polite"></div>
        <div class="addon-manage-actions">
          <button type="button" class="btn addon-switch-pack">${this.labels.switchPack}</button>
          <button type="button" class="btn addon-pack-deactivate" hidden>${this.labels.returnToBase}</button>
        </div>
        <div class="addon-base-notice" hidden>${this.labels.basePackNotice}</div>
        <h4 class="addon-saved-heading">${this.labels.savedTitle}</h4>
        <div class="addon-saved-list" role="list"></div>
        <button type="button" class="btn addon-browse">${this.labels.browse}</button>
        <details class="addon-link-section">
          <summary>${this.labels.openLink}</summary>
          <label><span>${this.labels.linkLabel}</span><input type="url" class="addon-link-input" placeholder="https://..."></label>
          <button type="button" class="btn addon-link-preview">${this.labels.preview}</button>
          <div class="addon-link-preview-detail" hidden></div>
        </details>
        <details class="addon-picker-advanced">
          <summary>${this.labels.developerCatalog}</summary>
          <p class="addon-picker-git" data-addon-git hidden></p>
          <div class="addon-picker-url">
            <label><span>${this.labels.catalogUrl}</span><input type="url" class="addon-catalog-url" placeholder="https://.../catalog.json"></label>
            <button type="button" class="btn addon-catalog-load">${this.labels.load}</button>
            <button type="button" class="btn addon-catalog-clear">${this.labels.clearUrl}</button>
          </div>
          <div class="addon-picker-pr">
            <label><span>${this.labels.prNumber}</span><input type="text" class="addon-pr-number" placeholder="#42"></label>
            <button type="button" class="btn addon-pr-load">${this.labels.prLoad}</button>
            ${this.defaultCatalogUrl ? `<button type="button" class="btn addon-base-load">${this.labels.baseLoad}</button>` : ''}
          </div>
        </details>
      </div>
      <div class="addon-detail" data-addon-screen hidden>
        <button type="button" class="btn addon-detail-back">${this.labels.detailBack}</button>
        <section class="addon-detail-body" role="region" aria-label="${this.labels.detailTitle}"></section>
      </div>
      <div class="addon-switch" data-addon-screen hidden>
        <button type="button" class="btn addon-switch-back">${this.labels.detailBack}</button>
        <div class="addon-switch-list" role="list"></div>
      </div>
      <div class="addon-browse-view" data-addon-screen hidden>
        <button type="button" class="btn addon-browse-back">${this.labels.detailBack}</button>
        <div class="addon-picker-filters">
          <input type="search" class="addon-search" placeholder="${this.labels.search}" aria-label="${this.labels.search}">
          <div class="addon-kind-buttons" role="group">
            ${['all', 'region', 'aircraft', 'scenario'].map(kind => `<button type="button" class="btn addon-kind" data-kind="${kind}" aria-pressed="${kind === 'all'}">${this.labels[kind]}</button>`).join('')}
          </div>
        </div>
        <div class="addon-list" role="list"></div>
      </div>
      <p class="addon-picker-status" role="status" aria-live="polite"></p>
      <div class="addon-undo" hidden>
        <span class="addon-undo-message"></span>
        <button type="button" class="btn addon-undo-btn">${this.labels.undo}</button>
      </div>`;

    parent.appendChild(this.root);
    this.urlInput = this.root.querySelector('.addon-catalog-url');
    this.urlInput.value = this.catalogUrl;
    this.gitInfo = this.root.querySelector('[data-addon-git]');
    this.prInput = this.root.querySelector('.addon-pr-number');
    this.prLoadBtn = this.root.querySelector('.addon-pr-load');
    this.baseLoadBtn = this.root.querySelector('.addon-base-load');
    this.filters = this.root.querySelector('.addon-picker-filters');
    this.currentStatus = this.root.querySelector('.addon-current-status');
    this.packDeactivateBtn = this.root.querySelector('.addon-pack-deactivate');
    this.switchPackBtn = this.root.querySelector('.addon-switch-pack');
    this.baseNotice = this.root.querySelector('.addon-base-notice');
    this.browseView = this.root.querySelector('.addon-browse-view');
    this.detailView = this.root.querySelector('.addon-detail');
    this.switchView = this.root.querySelector('.addon-switch');
    this.manageView = this.root.querySelector('.addon-manage');
    this.detailBody = this.root.querySelector('.addon-detail-body');
    this.switchList = this.root.querySelector('.addon-switch-list');
    this.linkInput = this.root.querySelector('.addon-link-input');
    this.linkPreview = this.root.querySelector('.addon-link-preview-detail');
    this.undoBar = this.root.querySelector('.addon-undo');
    this.undoMessage = this.root.querySelector('.addon-undo-message');
    this.undoBtn = this.root.querySelector('.addon-undo-btn');
    this.list = this.root.querySelector('.addon-list');
    this.savedList = this.root.querySelector('.addon-saved-list');
    this.status = this.root.querySelector('.addon-picker-status');
    this.syncRemoveButton();
    this.syncCurrentMode();

    this.switchPackBtn?.addEventListener('click', () => this.showSwitchPacks());
    this.packDeactivateBtn?.addEventListener('click', () => this.deactivateExclusivePack(this.packDeactivateBtn));
    this.root.querySelector('.addon-browse')?.addEventListener('click', () => this.showBrowse());
    this.root.querySelector('.addon-browse-back')?.addEventListener('click', () => this.showManage());
    this.root.querySelector('.addon-detail-back')?.addEventListener('click', () => this.showManage());
    this.root.querySelector('.addon-switch-back')?.addEventListener('click', () => this.showManage());
    this.root.querySelector('.addon-link-preview')?.addEventListener('click', () => this.previewLink());
    this.root.querySelector('.addon-catalog-load').addEventListener('click', () => this.load(resolveCatalogUrl(this.urlInput.value)));
    this.root.querySelector('.addon-catalog-clear').addEventListener('click', () => this.clearUrl());
    this.prLoadBtn?.addEventListener('click', () => this.loadPr(this.prInput?.value ?? ''));
    this.baseLoadBtn?.addEventListener('click', () => this.loadBase());
    this.root.querySelector('.addon-search').addEventListener('input', event => {
      this.search = event.target.value;
      this.render();
    });
    for (const button of this.root.querySelectorAll('.addon-kind')) {
      button.addEventListener('click', () => {
        this.kind = button.dataset.kind;
        for (const other of this.root.querySelectorAll('.addon-kind')) {
          other.setAttribute('aria-pressed', String(other === button));
        }
        this.render();
      });
    }
    this.undoBtn?.addEventListener('click', () => this.undoLastAction());
    if (this.catalogUrl) this.load(resolveCatalogUrl(this.catalogUrl)).catch(() => {});
    return this.root;
  }

  setScreen(screen) {
    this.screen = screen;
    for (const view of this.root?.querySelectorAll('[data-addon-screen]') ?? []) {
      view.hidden = view !== ({ manage: this.manageView, browse: this.browseView, detail: this.detailView, switch: this.switchView })[screen];
    }
  }

  showManage() {
    this.setScreen('manage');
    this.syncRemoveButton();
    this.syncCurrentMode();
    this.render();
  }

  showBrowse() {
    this.setScreen('browse');
    this.render();
  }

  showDetail(entry) {
    this.detailEntry = entry ?? null;
    this.setScreen('detail');
    this.renderDetail();
  }

  showSwitchPacks() {
    this.setScreen('switch');
    this.renderSwitchPacks();
    for (const pack of this.registeredPacks()) {
      if (!pack.catalogUrl || this.registeredPackPresentation.has(pack.catalogUrl)) continue;
      const entry = { catalog: null };
      this.registeredPackPresentation.set(pack.catalogUrl, entry);
      const fetchImpl = this.fetchImpl ?? globalThis.fetch;
      void loadAddonCatalog(pack.catalogUrl, {
        fetchImpl: url => fetchImpl(url, { signal: AbortSignal.timeout(5000) }),
        validate: this.validateCatalog,
      }).then(catalog => {
        if (catalog.pack?.id === pack.id) entry.catalog = catalog.pack;
        if (this.screen === 'switch') this.renderSwitchPacks();
      }).catch(() => { this.registeredPackPresentation.delete(pack.catalogUrl); });
    }
  }

  renderSwitchPacks() {
    if (!this.switchList) return;
    this.switchList.replaceChildren();
    const baseCard = document.createElement('div');
    baseCard.className = 'addon-switch-card';
    const baseTitle = document.createElement('strong');
    baseTitle.textContent = this.labels.baseMode;
    const baseAction = document.createElement('button');
    baseAction.type = 'button';
    baseAction.className = 'btn addon-switch-base';
    baseAction.textContent = this.labels.returnToBase;
    baseAction.hidden = !this.normalizedActivePack();
    baseAction.addEventListener('click', () => this.deactivateExclusivePack(baseAction));
    baseCard.append(baseTitle, baseAction);
    this.switchList.appendChild(baseCard);
    for (const pack of this.registeredPacks()) {
      const card = document.createElement('div');
      card.className = 'addon-switch-card';
      const title = document.createElement('strong');
      const presentation = this.registeredPackPresentation.get(pack.catalogUrl)?.catalog;
      title.textContent = presentation?.title ?? pack.title ?? this.labels.packModeNameUnknown;
      const description = document.createElement('p');
      description.textContent = presentation?.description ?? this.labels.packCard.replace('{title}', title.textContent);
      const notice = document.createElement('p');
      notice.textContent = presentation?.pickerNotice ?? this.labels.packUnknownNotice;
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'btn addon-switch-activate';
      action.textContent = `${title.textContent}로 전환`;
      action.addEventListener('click', () => this.activatePackTarget(pack, action));
      card.append(title, description, notice, action);
      this.switchList.appendChild(card);
    }
  }

  registeredPacks() {
    const result = this.registeredPacksOption ?? [];
    return Array.isArray(result) ? result : [];
  }

  async activatePackTarget(pack, button = null) {
    if (button) button.disabled = true;
    this.status.textContent = this.labels.exclusivePackActivating;
    try {
      const result = await this.onActivatePackTarget?.(pack);
      if (result?.ok === false) {
        this.status.textContent = `${this.labels.exclusivePackError}: ${result.error ?? this.labels.unknown}`;
        return false;
      }
      this.status.textContent = this.labels.exclusivePackReady;
      this.setActivePack(result?.activePack ?? { pack, catalogUrl: pack.catalogUrl });
      this.showManage();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.exclusivePackError}: ${error.message}`;
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  renderDetail() {
    if (!this.detailBody) return;
    this.detailBody.replaceChildren();
    const entry = this.detailEntry;
    if (!entry) return;
    const title = document.createElement('strong');
    title.textContent = `${entry.title} · ${addonKindLabel(this.labels, entry.id)}`;
    const meta = document.createElement('p');
    meta.textContent = `${entry.id} · ${entry.version}`;
    const scope = document.createElement('p');
    scope.textContent = this.labels.detailScopeBase.replace('{kind}', addonKindLabel(this.labels, entry.id));
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn addon-detail-add';
    const isSaved = this.isSaved(entry.id, entry.version);
    addBtn.textContent = isSaved ? this.labels.applied : this.labels.apply;
    addBtn.disabled = isSaved;
    addBtn.addEventListener('click', () => this.addEntry(entry, addBtn));
    this.detailBody.append(title, meta, scope, addBtn);
  }

  isSaved(id, version = null) {
    const pin = this.savedPin(id);
    return Boolean(pin && (version === null || pin.version === version));
  }

  savedPin(id) {
    return loadSavedAddonProfile(this.storage)?.pins?.find(pin => pin.id === id) ?? null;
  }

  async addEntry(entry, button = null) {
    return this.addEntries(entry ? [entry] : [], button);
  }

  async addEntries(entries, button = null) {
    const validEntries = (entries ?? []).filter(entry => entry?.id);
    if (!this.catalog || validEntries.length === 0) return false;
    const incompatible = validEntries.find(entry => entry.compatible === false);
    if (incompatible) {
      this.status.textContent = `${this.labels.incompatible}: ${incompatible.title ?? incompatible.id}`;
      return false;
    }
    const knownEntries = validEntries
      .map(entry => {
        const known = this.catalog.addons.find(item => item.id === entry.id);
        if (!known) return null;
        return entry.url && entry.sha256 ? { ...known, url: entry.url, sha256: entry.sha256 } : known;
      })
      .filter(Boolean);
    if (knownEntries.length === 0) {
      this.status.textContent = `${this.labels.applyError} ${validEntries[0].id}`;
      return false;
    }
    if (knownEntries.every(entry => this.isSaved(entry.id, entry.version))) {
      if (button) {
        button.textContent = this.labels.applied;
        button.disabled = true;
      }
      return false;
    }
    if (button) {
      button.disabled = true;
      button.textContent = this.labels.adding;
    }
    try {
      const savedBeforeAdd = loadSavedAddonProfile(this.storage);
      const sourceCatalog = { schemaVersion: 1, addons: knownEntries };
      for (const entry of knownEntries) addSavedAddonPin(sourceCatalog, entry.id, {
        coreVersion: this.coreVersion ?? null,
        storage: this.storage,
      });
      if (this.catalogUrl) saveAddonCatalogUrl(this.catalogUrl, { storage: this.storage });
      this.onApplied?.();
      this.status.textContent = this.normalizedActivePack()
        ? this.labels.appliedWhileExclusive
        : this.labels.applied;
      if (button) {
        button.textContent = this.labels.applied;
        button.disabled = true;
      }
      this.lastAction = {
        entry: knownEntries.length === 1
          ? { id: knownEntries[0].id, title: knownEntries[0].title ?? knownEntries[0].id }
          : { ids: knownEntries.map(entry => entry.id), title: knownEntries.map(entry => entry.title ?? entry.id).join(', ') },
        saved: savedBeforeAdd,
      };
      this.syncUndoBar(this.labels.applied);
      this.syncRemoveButton();
      return true;
    } catch (error) {
      if (button) {
        button.textContent = this.labels.apply;
        button.disabled = false;
      }
      this.status.textContent = `${this.labels.applyError} ${error.message}`;
      const retry = this.makeRetryButton(() => this.addEntries(knownEntries, button));
      this.status.appendChild(retry);
      return false;
    }
  }

  syncUndoBar(message) {
    if (!this.undoBar) return;
    this.undoMessage.textContent = message;
    this.undoBar.hidden = false;
  }

  makeRetryButton(action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn addon-retry';
    button.textContent = this.labels.retry;
    button.addEventListener('click', () => {
      button.remove();
      action();
    });
    return button;
  }

  async previewLink() {
    if (!this.linkInput || !this.linkPreview) return null;
    const input = this.linkInput.value.trim();
    this.linkPreview.replaceChildren();
    this.linkPreview.hidden = false;
    if (!input) {
      this.linkPreview.textContent = this.labels.previewBadRequest;
      return null;
    }
    try {
      const url = new URL(input, typeof location === 'undefined' ? 'https://flight3d.local/' : location.href);
      if (!/^https?:$/.test(url.protocol)) {
        this.linkPreview.textContent = this.labels.previewBadRequest;
        return null;
      }
      const hasProfile = readProfileShareParams(url.search);
      const packParam = url.searchParams.get('pack');
      if (hasProfile || (packParam && !/\.json(?:$|\?)/i.test(url.pathname))) {
        try {
          const resolved = await resolveSharedAddonPack(url.search, {
            coreVersion: this.coreVersion ?? null,
            fetchImpl: this.fetchImpl ?? globalThis.fetch,
          });
          const resolvedEntries = (resolved.profile?.pins ?? []).map(pin => ({
            id: pin.id,
            version: pin.version,
            url: pin.url,
            sha256: pin.sha256,
            title: pin.id.split('/').at(-1),
            kind: pin.id.split('/')[1],
            compatible: true,
          }));
          const resolvedPack = resolved.pack ? { ...resolved.pack, mode: 'exclusive' } : null;
          const catalog = { schemaVersion: 1, pack: resolvedPack, addons: resolvedEntries };
          this.linkPreview.replaceChildren();
          const title = document.createElement('strong');
          title.textContent = resolvedPack?.title ?? resolvedEntries[0]?.title ?? packParam ?? input;
          const scope = document.createElement('p');
          scope.textContent = resolvedPack ? this.labels.detailScopeExclusive : this.labels.detailScopeBase.replace('{kind}', addonKindLabel(this.labels, resolvedEntries[0]?.id));
          const itemsTitle = document.createElement('p');
          itemsTitle.textContent = this.labels.previewItems;
          const items = document.createElement('ul');
          for (const entry of resolvedEntries) {
            const item = document.createElement('li');
            item.textContent = `${entry.title} · ${addonKindLabel(this.labels, entry.id)}`;
            items.appendChild(item);
          }
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'btn addon-preview-action';
          action.textContent = resolvedPack ? `${title.textContent}로 전환` : this.labels.apply;
          const everySaved = resolvedEntries.length > 0 && resolvedEntries.every(entry => this.isSaved(entry.id, entry.version));
          action.disabled = !resolvedPack && everySaved;
          if (everySaved) action.textContent = this.labels.applied;
          action.addEventListener('click', async () => {
            action.disabled = true;
            if (resolvedPack) await this.activatePackTarget(resolvedPack, action);
            else {
              this.catalog = catalog;
              this.catalogUrl = '';
              await this.addEntries(resolvedEntries, action);
            }
          });
          this.linkPreview.append(title, scope, itemsTitle, items, action);
          this.status.textContent = '';
          return { catalog, catalogUrl: '', pack: resolvedPack, entries: resolvedEntries };
        } catch (error) {
          const message = /fetch|network|timeout/i.test(error.message) ? this.labels.previewTemporary : this.labels.previewNotFound;
          this.linkPreview.textContent = `${message} ${error.message}`;
          return null;
        }
      }
      const target = resolveCatalogUrl(input);
      const catalog = await loadAddonCatalog(target, {
        fetchImpl: this.fetchImpl,
        validate: this.validateCatalog,
      });
      const entries = (catalog.addons ?? []).filter(entry => entry.compatible !== false).map(entry => ({
        id: entry.id,
        version: entry.version,
        title: entry.title ?? entry.id,
        kind: entry.id.split('/')[1],
        compatible: entry.compatible !== false,
      }));
      const pack = catalog.pack?.mode === 'exclusive' ? catalog.pack : null;
      const title = document.createElement('strong');
      title.textContent = pack?.title ?? entries[0]?.title ?? input;
      const scope = document.createElement('p');
      scope.textContent = pack ? this.labels.detailScopeExclusive : this.labels.detailScopeBase.replace('{kind}', addonKindLabel(this.labels, entries[0]?.id));
      const itemsTitle = document.createElement('p');
      itemsTitle.textContent = this.labels.previewItems;
      const items = document.createElement('ul');
      for (const entry of entries) {
        const item = document.createElement('li');
        item.textContent = `${entry.title} · ${addonKindLabel(this.labels, entry.id)}`;
        items.appendChild(item);
      }
      if (entries.length === 0) items.textContent = this.labels.previewNoItems;
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'btn addon-preview-action';
      const everySaved = entries.length > 0 && entries.every(entry => this.isSaved(entry.id, entry.version));
      action.textContent = pack ? `${pack.title}로 전환` : (everySaved ? this.labels.applied : this.labels.apply);
      action.disabled = !pack && (entries.length === 0 || everySaved);
      action.addEventListener('click', async () => {
        action.disabled = true;
        if (pack) await this.activateExclusivePack(action, catalog, target);
        else {
          this.catalog = catalog;
          this.catalogUrl = target;
          await this.addEntries(entries, action);
        }
      });
      this.linkPreview.append(title, scope, itemsTitle, items, action);
      this.previewEntry = entries.length === 1 ? entries[0] : null;
      this.status.textContent = '';
      return { catalog, catalogUrl: target, pack, entries };
    } catch (error) {
      const message = /fetch|network|timeout/i.test(error.message) ? this.labels.previewTemporary : this.labels.previewNotFound;
      this.linkPreview.textContent = `${message} ${error.message}`;
      const retry = this.makeRetryButton(() => this.previewLink());
      this.linkPreview.appendChild(retry);
      return null;
    }
  }

  undoLastAction() {
    if (!this.lastAction) return false;
    const action = this.lastAction;
    try {
      const name = action.entry?.title ?? '';
      const label = this.labels.undoReady.replace('{name}', name);
      if (action.saved) {
        restoreSavedProfile(action.saved, this.storage);
      } else {
        const saved = loadSavedAddonProfile(this.storage);
        if (saved) {
          const removedIds = action.entry?.ids ?? [action.entry?.id].filter(Boolean);
          const pins = saved.pins.filter(pin => !removedIds.includes(pin.id));
          if (pins.length) restoreSavedProfile({ ...saved, pins }, this.storage);
          else clearSavedAddonProfile(this.storage);
        }
      }
      this.lastAction = null;
      this.onApplied?.();
      this.status.textContent = label;
      this.syncRemoveButton();
      if (this.undoBar) this.undoBar.hidden = true;
      this.refreshAddButtons();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.applyError} ${error.message}`;
      return false;
    }
  }

  refreshAddButtons() {
    const entry = this.detailEntry?.id ? this.detailEntry : this.previewEntry;
    if (!entry?.id) return;
    const saved = this.isSaved(entry.id, entry.version);
    const containers = [this.detailBody, this.linkPreview];
    for (const container of containers) {
      for (const button of container?.children ?? []) {
        if (!['addon-detail-add', 'addon-preview-action'].some(className => button.className?.includes(className))) continue;
        button.disabled = saved;
        button.textContent = saved ? this.labels.applied : this.labels.apply;
      }
    }
  }

  clearUrl() {
    this.loadSeq += 1;
    this.urlInput.value = '';
    if (this.prInput) this.prInput.value = '';
    this.catalogUrl = '';
    this.catalog = null;
    this.activePr = null;
    this.selected.clear();
    this.search = '';
    this.kind = 'all';
    this.list.replaceChildren();
    clearSavedAddonProfile(this.storage);
    saveAddonCatalogUrl('', { storage: this.storage });
    this.syncRemoveButton();
    this.syncCurrentMode();
    this.status.textContent = this.labels.urlCleared;
    this.onApplied?.();
  }

  syncRemoveButton() {
    const saved = loadSavedAddonProfile(this.storage);
    this.renderSaved(saved);
  }

  syncCurrentMode() {
    if (!this.currentStatus) return;
    this.currentStatus.replaceChildren();
    const pack = this.normalizedActivePack();
    const mode = document.createElement('strong');
    mode.textContent = pack ? this.labels.exclusiveMode : this.labels.baseMode;
    const detail = document.createElement('span');
    if (pack) {
      const title = document.createElement('strong');
      const presentation = this.registeredPackPresentation.get(pack.catalogUrl)?.catalog;
      title.textContent = presentation?.title ?? pack.title ?? this.labels.packModeNameUnknown;
      const saved = loadSavedPackMode(this.storage);
      const isSaved = Boolean(saved && (pack.id && saved.packId === pack.id
        || pack.alias && saved.alias === pack.alias
        || pack.catalogUrl && saved.catalogUrl === pack.catalogUrl));
      const description = document.createElement('span');
      description.textContent = `${this.labels.packModeActive} ${isSaved ? this.labels.packModeSaved : this.labels.packModeUrlOnly}`;
      detail.append(title, description);
    } else {
      detail.textContent = this.labels.baseModeActive;
    }
    this.currentStatus.append(mode, detail);
    if (this.packDeactivateBtn) this.packDeactivateBtn.hidden = !pack;
    if (this.baseNotice) this.baseNotice.hidden = !pack;
  }

  normalizedActivePack() {
    const pack = this.activePack;
    if (!pack) return null;
    return {
      id: pack.pack?.id ?? pack.id ?? null,
      alias: pack.pack?.alias ?? pack.alias ?? null,
      title: pack.pack?.title ?? pack.title ?? null,
      catalogUrl: pack.catalogUrl ?? null,
    };
  }

  setActivePack(pack) {
    this.activePack = pack && typeof pack === 'object' ? pack : null;
    this.syncCurrentMode();
    if (this.screen === 'switch') this.renderSwitchPacks();
  }

  async deactivateExclusivePack(button = null) {
    if (button) button.disabled = true;
    this.status.textContent = this.labels.returningToBase;
    try {
      let result = { ok: true };
      if (typeof this.onDeactivateExclusivePack === 'function') {
        result = await this.onDeactivateExclusivePack();
      } else {
        clearSavedPackMode(this.storage);
        if (typeof location !== 'undefined') {
          const url = new URL(location.href);
          url.searchParams.delete('pack');
          location.href = url.toString();
        }
      }
      if (result?.ok === false) {
        this.status.textContent = `${this.labels.returnToBaseError}: ${result.error ?? this.labels.unknown}`;
        return false;
      }
      this.activePack = null;
      this.syncCurrentMode();
      this.syncRemoveButton();
      this.status.textContent = this.labels.returnToBaseReady;
      this.showManage();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.returnToBaseError}: ${error.message}`;
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  renderSaved(saved = loadSavedAddonProfile(this.storage)) {
    if (!this.savedList) return;
    this.savedList.replaceChildren();
    if (!saved?.pins?.length) {
      const empty = document.createElement('p');
      empty.textContent = this.labels.savedEmpty;
      this.savedList.appendChild(empty);
      return;
    }
    const entries = new Map((this.catalog?.addons ?? []).map(entry => [entry.id, entry]));
    for (const pin of saved.pins) {
      if (!entries.has(pin.id)) entries.set(pin.id, { title: pin.id, version: pin.version });
    }
    for (const pin of saved.pins) {
      const item = document.createElement('div');
      item.className = 'addon-saved-item';
      item.setAttribute('role', 'listitem');
      const body = document.createElement('span');
      body.className = 'addon-item-body';
      const title = document.createElement('strong');
      const entry = entries.get(pin.id);
      title.textContent = `${entry?.title ?? pin.id} · ${addonKindLabel(this.labels, pin.id)}`;
      body.appendChild(title);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn addon-saved-remove';
      remove.textContent = this.labels.savedRemove;
      remove.addEventListener('click', () => this.removePin(pin.id, pin.version));
      item.append(body, remove);
      this.savedList.appendChild(item);
    }
  }

  removePin(id, version) {
    const previous = loadSavedAddonProfile(this.storage);
    const pin = previous?.pins?.find(item => item.id === id && item.version === version);
    try {
      removeSavedAddonPin(id, version, { storage: this.storage });
    } catch (error) {
      this.status.textContent = `${this.labels.saveError}: ${error.message}`;
      return false;
    }
    this.selected.delete(id);
    if (this.catalog) this.render();
    else this.syncRemoveButton();
    this.status.textContent = this.labels.removed.replace('{name}', pin?.title ?? this.catalog?.addons?.find(entry => entry.id === id)?.title ?? id);
    if (this.undoBar) {
      this.undoBar.hidden = false;
      this.undoMessage.textContent = this.status.textContent;
    }
    this.lastAction = {
      entry: { id, title: pin?.title ?? id },
      saved: previous,
    };
    this.onApplied?.();
    return true;
  }

  applyCatalog(catalog, { catalogUrl = '', activePr = null, status = '' } = {}) {
    this.catalog = catalog;
    this.catalogUrl = catalogUrl;
    this.renderGitInfo(catalog);
    this.activePr = activePr;
    const isExclusive = catalog?.pack?.mode === 'exclusive';
    if (!isExclusive) {
      const saved = loadSavedAddonProfile(this.storage);
      if (saved) {
        for (const pin of saved.pins) {
          if (catalog.addons.some(entry => entry.id === pin.id && entry.version === pin.version
            && entry.compatible !== false)) this.selected.add(pin.id);
        }
      }
    }
    this.status.textContent = status;
    this.render();
  }

  failCatalogLoad(error) {
    this.catalog = null;
    this.activePr = null;
    this.renderGitInfo(null);
    this.list.replaceChildren();
    this.syncRemoveButton();
    this.status.textContent = `${this.labels.error}: ${error.message}`;
  }

  async load(url) {
    const seq = ++this.loadSeq;
    this.activePr = null;
    this.selected.clear();
    this.renderGitInfo(null);
    try {
      const catalog = await loadAddonCatalog(url, {
        fetchImpl: this.fetchImpl,
        validate: this.validateCatalog,
      });
      if (seq !== this.loadSeq) return;
      this.applyCatalog(catalog, { catalogUrl: resolveCatalogUrl(url) });
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.failCatalogLoad(error);
    }
  }

  async loadBase() {
    if (!this.defaultCatalogUrl) return null;
    if (this.urlInput) this.urlInput.value = this.defaultCatalogUrl;
    if (this.prInput) this.prInput.value = '';
    return this.load(this.defaultCatalogUrl);
  }

  async loadPr(prInput) {
    const seq = ++this.loadSeq;
    this.activePr = null;
    this.selected.clear();
    this.renderGitInfo(null);
    try {
      const preview = await this.prLoader(prInput);
      if (seq !== this.loadSeq) return null;
      this.applyCatalog(preview.catalog, {
        catalogUrl: '',
        activePr: {
          prNumber: preview.prNumber,
          headSha: preview.headSha,
          checkName: preview.checkName,
        },
        status: `PR #${preview.prNumber} (${this.labels.prStatusVerified} · ${preview.headSha.slice(0, 7)})`,
      });
      return preview;
    } catch (error) {
      if (seq !== this.loadSeq) return null;
      this.failCatalogLoad(error);
      return null;
    }
  }

  render() {
    if (!this.catalog || !this.list) return;
    this.list.replaceChildren();
    if (this.catalog.pack?.mode === 'exclusive') {
      const pack = this.catalog.pack;
      const card = document.createElement('div');
      card.className = 'addon-exclusive-pack-card';
      card.setAttribute('role', 'region');
      const badge = document.createElement('small');
      badge.className = 'addon-exclusive-badge';
      badge.textContent = this.labels.exclusivePackBadge ?? 'Exclusive Pack';
      const title = document.createElement('strong');
      title.textContent = pack.title;
      const meta = document.createElement('p');
      meta.textContent = [pack.subtitle, `${this.catalog.addons.length} addons`].filter(Boolean).join(' · ');
      const activateBtn = document.createElement('button');
      activateBtn.type = 'button';
      activateBtn.className = 'btn addon-activate-pack';
      activateBtn.textContent = this.labels.exclusivePackActivate ?? 'Activate Exclusive Pack';
      activateBtn.addEventListener('click', () => this.activateExclusivePack(activateBtn));
      card.append(badge, title, meta, activateBtn);
      this.list.appendChild(card);
      this.syncRemoveButton();
      return;
    }
    const entries = listAddons(this.catalog, { search: this.search, kind: this.kind });
    if (entries.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = this.labels.empty;
      this.list.appendChild(empty);
    }
    for (const entry of entries) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'addon-item';
      item.setAttribute('role', 'listitem');
      item.disabled = !entry.compatible;
      item.addEventListener('click', () => this.showDetail(entry));
      const body = document.createElement('span');
      body.className = 'addon-item-body';
      const title = document.createElement('strong');
      title.textContent = `${entry.title} · ${addonKindLabel(this.labels, entry.id)}`;
      const meta = document.createElement('small');
      meta.textContent = `${entry.publisher} · ${entry.compatible ? this.labels.compatible : this.labels.incompatible}`;
      body.append(title, meta);
      const source = addonSourceInfo(entry.url);
      if (source) {
        const link = document.createElement('a');
        link.className = 'addon-item-source';
        link.href = source.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.addEventListener('click', event => event.stopPropagation());
        link.textContent = `${this.labels.addonSource}: ${source.title}`;
        body.append(link);
      }
      item.append(body);
      this.list.appendChild(item);
    }
    this.syncRemoveButton();
  }

  async activateExclusivePack(button = null, catalog = this.catalog, catalogUrl = this.catalogUrl) {
    if (!catalog || catalog.pack?.mode !== 'exclusive') return false;
    if (typeof this.onActivateExclusivePack !== 'function') return false;
    if (button) button.disabled = true;
    const requestedCatalog = catalog;
    const requestedCatalogUrl = catalogUrl;
    this.status.textContent = this.labels.exclusivePackActivating ?? 'Loading pack…';
    try {
      const result = await this.onActivateExclusivePack(requestedCatalog, {
        catalogUrl: requestedCatalogUrl,
      });
      if (result?.ok === false) {
        this.status.textContent = `${this.labels.exclusivePackError ?? 'Pack activation failed'}: ${result.error ?? 'unknown error'}`;
        return false;
      }
      this.status.textContent = this.labels.exclusivePackReady ?? 'Exclusive pack activated.';
      this.setActivePack({
        pack: requestedCatalog.pack,
        catalogUrl: requestedCatalogUrl,
      });
      this.showManage();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.exclusivePackError ?? 'Pack activation failed'}: ${error.message}`;
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  renderGitInfo(catalog) {
    if (!this.gitInfo) return;
    const info = catalogGitInfo(catalog);
    this.gitInfo.replaceChildren();
    if (!info?.ref && !info?.revision) {
      this.gitInfo.textContent = '';
      this.gitInfo.hidden = true;
      return;
    }
    this.gitInfo.textContent = '';
    this.gitInfo.hidden = false;
    const text = [
      info.ref ? `${this.labels.catalogRef}: ${info.ref}` : null,
      info.revision ? `${this.labels.catalogGit}: ${info.revision}` : null,
    ].filter(Boolean).join(' · ');
    const span = document.createElement('span');
    span.textContent = text;
    this.gitInfo.appendChild(span);
    if (info.href) {
      const link = document.createElement('a');
      link.href = info.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = info.revision ?? this.labels.unknown;
      this.gitInfo.appendChild(link);
    }
  }

}
