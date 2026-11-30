import { listAddons, loadAddonCatalog, buildAddonProfileUrl, resolveCatalogUrl } from '../addons/addonCatalogBrowser.js';
import { loadBaseAddonPrCatalog } from '../addons/baseAddonRegistry.js';
import {
  clearSavedAddonProfile, loadSavedAddonProfile, mergeSelectedAddons,
  clearSavedPackMode, loadSavedPackMode, removeSavedAddonPin, saveAddonCatalogUrl,
} from '../addons/savedAddonProfile.js';

const LABELS = {
  title: '애드온',
  hint: '기본 카탈로그, 커스텀 URL 또는 기본 레포 PR 번호(#123)로 애드온을 불러오세요. 저장하면 기본 주소에서도 적용됩니다.',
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
  region: '지역',
  aircraft: '기체',
  scenario: '시나리오',
  currentTitle: '현재 적용 상태',
  baseMode: '기본 모드',
  exclusiveMode: '배타적 팩',
  baseModeActive: '기본 모드가 적용 중입니다.',
  packModeActive: '배타적 팩이 적용 중이며 기본 애드온은 사용되지 않습니다.',
  packModeSaved: '저장됨 — 기본 주소에서도 자동으로 적용됩니다.',
  packModeUrlOnly: '저장되지 않음 — 현재 주소에서만 적용됩니다.',
  packModeNameUnknown: '이름 없는 팩',
  returnToBase: '기본 모드로 돌아가기',
  returningToBase: '기본 모드로 전환 중…',
  returnToBaseReady: '기본 모드로 돌아왔습니다. 저장된 기본 애드온이 적용됩니다.',
  returnToBaseError: '기본 모드로 돌아가지 못했습니다.',
  advanced: '다른 카탈로그·PR 사용',
  compatible: '호환',
  incompatible: '미호환',
  empty: '표시할 애드온이 없습니다.',
  share: '선택 공유 링크 만들기',
  apply: '선택 추가',
  savedTitle: '저장된 기본 애드온',
  savedEmpty: '저장된 기본 애드온이 없습니다. 기본 모드에서 선택추가 하면 여기에 표시됩니다.',
  savedRemove: '이 애드온만 제거',
  remove: '저장된 애드온 모두 제거',
  shareReady: '공유 링크가 준비되었습니다.',
  copy: '링크 복사',
  copied: '링크를 복사했습니다.',
  copyFailed: '링크를 복사하지 못했습니다. 주소를 직접 선택해 복사하세요.',
  applyReady: '선택한 애드온을 추가했습니다. 기본 주소에서도 적용됩니다.',
  removeReady: '저장된 기본 애드온을 제거했습니다. 기본 주소에서 더 이상 사용하지 않습니다.',
  error: '애드온 카탈로그를 불러오지 못했습니다.',
  saveError: '선택한 애드온을 저장하지 못했습니다.',
  catalogGit: '카탈로그 커밋',
  catalogRef: '카탈로그 브랜치',
  addonSource: '소스',
  unknown: 'unknown',
  exclusivePackBadge: 'Exclusive Pack',
  exclusivePackActivate: '이 팩 일괄 적용 (기존 베이스 OFF)',
  exclusivePackActivating: '팩 불러오는 중…',
  exclusivePackReady: '배타적 팩을 활성화했습니다.',
  exclusivePackError: '배타적 팩을 활성화하지 못했습니다.',
};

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
  constructor({ catalogUrl = '', defaultCatalogUrl = '', coreVersion, profileShareParams, fetchImpl, validateCatalog, storage, prLoader, onApplied = () => {}, onActivateExclusivePack = null, onDeactivateExclusivePack = null, activePack = null, labels = LABELS } = {}) {
    this.catalogUrl = catalogUrl;
    this.defaultCatalogUrl = defaultCatalogUrl;
    this.coreVersion = coreVersion;
    this.profileShareParams = profileShareParams;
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
    this.activePack = activePack && typeof activePack === 'object' ? activePack : null;
    this.labels = labels;
    this.catalog = null;
    this.activePr = null;
    this.search = '';
    this.kind = 'all';
    this.selected = new Set();
    this.loadSeq = 0;
    this.root = null;
  }

  mount(parent) {
    if (!parent) return this.root;
    this.root = document.createElement('section');
    this.root.className = 'addon-picker';
    this.root.innerHTML = `
      <h3>${this.labels.title}</h3>
      <p class="addon-picker-hint">${this.labels.hint}</p>
      <section class="addon-current" aria-label="${this.labels.currentTitle}">
        <h4>${this.labels.currentTitle}</h4>
        <div class="addon-current-status" role="status" aria-live="polite"></div>
        <button type="button" class="btn addon-pack-deactivate" hidden>${this.labels.returnToBase}</button>
      </section>
      <p class="addon-picker-git" data-addon-git hidden></p>
      <details class="addon-picker-advanced">
        <summary>${this.labels.advanced}</summary>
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
      <div class="addon-picker-filters" hidden>
        <input type="search" class="addon-search" placeholder="${this.labels.search}" aria-label="${this.labels.search}">
        <div class="addon-kind-buttons" role="group">
          ${['all', 'region', 'aircraft', 'scenario'].map(kind => `<button type="button" class="btn addon-kind" data-kind="${kind}" aria-pressed="${kind === 'all'}">${this.labels[kind]}</button>`).join('')}
        </div>
      </div>
      <div class="addon-saved">
        <h4>${this.labels.savedTitle}</h4>
        <div class="addon-saved-list" role="list"></div>
      </div>
      <div class="addon-list" role="list"></div>
      <p class="addon-picker-status" role="status" aria-live="polite"></p>
      <button type="button" class="btn addon-apply" hidden>${this.labels.apply}</button>
      <button type="button" class="btn addon-remove" hidden>${this.labels.remove}</button>
      <button type="button" class="btn addon-share" hidden>${this.labels.share}</button>
      <div class="addon-share-actions" hidden>
        <a class="addon-share-link" target="_blank" rel="noopener noreferrer"></a>
        <button type="button" class="btn addon-share-copy">${this.labels.copy}</button>
      </div>`;

    parent.appendChild(this.root);
    this.urlInput = this.root.querySelector('.addon-catalog-url');
    this.gitInfo = this.root.querySelector('[data-addon-git]');
    this.urlInput.value = this.catalogUrl;
    this.prInput = this.root.querySelector('.addon-pr-number');
    this.prLoadBtn = this.root.querySelector('.addon-pr-load');
    this.baseLoadBtn = this.root.querySelector('.addon-base-load');
    this.filters = this.root.querySelector('.addon-picker-filters');
    this.currentStatus = this.root.querySelector('.addon-current-status');
    this.packDeactivateBtn = this.root.querySelector('.addon-pack-deactivate');
    this.list = this.root.querySelector('.addon-list');
    this.savedList = this.root.querySelector('.addon-saved-list');
    this.status = this.root.querySelector('.addon-picker-status');
    this.applyBtn = this.root.querySelector('.addon-apply');
    this.removeBtn = this.root.querySelector('.addon-remove');
    this.shareBtn = this.root.querySelector('.addon-share');
    this.shareActions = this.root.querySelector('.addon-share-actions');
    this.shareLink = this.root.querySelector('.addon-share-link');
    this.shareCopyBtn = this.root.querySelector('.addon-share-copy');
    this.syncRemoveButton();
    this.syncCurrentMode();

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
    this.applyBtn.addEventListener('click', () => this.apply());
    this.removeBtn.addEventListener('click', () => this.remove());
    this.packDeactivateBtn?.addEventListener('click', () => this.deactivateExclusivePack(this.packDeactivateBtn));
    this.shareBtn.addEventListener('click', () => this.share());
    this.shareCopyBtn.addEventListener('click', () => this.copyShareLink());
    if (this.catalogUrl) this.load(resolveCatalogUrl(this.catalogUrl)).catch(() => {});
    return this.root;
  }

  hideShareLink() {
    if (!this.shareActions) return;
    this.shareActions.hidden = true;
    this.shareLink.removeAttribute('href');
    this.shareLink.textContent = '';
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
    this.filters.hidden = true;
    this.list.replaceChildren();
    this.applyBtn.hidden = true;
    this.shareBtn.hidden = true;
    this.hideShareLink();
    clearSavedAddonProfile(this.storage);
    saveAddonCatalogUrl('', { storage: this.storage });
    this.syncRemoveButton();
    this.syncCurrentMode();
    this.status.textContent = this.labels.urlCleared;
    this.onApplied?.();
  }

  async copyShareLink() {
    if (!this.shareLink?.href) return;
    try {
      await navigator.clipboard.writeText(this.shareLink.href);
      this.status.textContent = this.labels.copied;
    } catch {
      this.status.textContent = this.labels.copyFailed;
    }
  }

  syncRemoveButton() {
    const saved = loadSavedAddonProfile(this.storage);
    if (this.removeBtn) this.removeBtn.hidden = !saved;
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
      title.textContent = pack.title ?? this.labels.packModeNameUnknown;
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
    for (const pin of saved.pins) {
      const item = document.createElement('div');
      item.className = 'addon-saved-item';
      item.setAttribute('role', 'listitem');
      const body = document.createElement('span');
      body.className = 'addon-item-body';
      const title = document.createElement('strong');
      title.textContent = `${pin.id} · ${pin.version}`;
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
    try {
      removeSavedAddonPin(id, version, { storage: this.storage });
    } catch (error) {
      this.status.textContent = `${this.labels.saveError}: ${error.message}`;
      return false;
    }
    this.selected.delete(id);
    if (this.catalog) this.render();
    else this.syncRemoveButton();
    this.status.textContent = this.labels.removeReady;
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
    this.filters.hidden = isExclusive;
    this.status.textContent = status;
    this.render();
  }

  failCatalogLoad(error) {
    this.catalog = null;
    this.activePr = null;
    this.renderGitInfo(null);
    this.filters.hidden = true;
    this.list.replaceChildren();
    this.applyBtn.hidden = true;
    this.syncRemoveButton();
    this.shareBtn.hidden = true;
    this.status.textContent = `${this.labels.error}: ${error.message}`;
  }

  async load(url) {
    const seq = ++this.loadSeq;
    this.activePr = null;
    this.selected.clear();
    if (this.applyBtn) this.applyBtn.hidden = true;
    this.hideShareLink();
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
    if (this.applyBtn) this.applyBtn.hidden = true;
    this.hideShareLink();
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
      this.applyBtn.hidden = true;
      this.shareBtn.hidden = true;
      this.hideShareLink();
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
      const item = document.createElement('label');
      item.className = 'addon-item';
      item.setAttribute('role', 'listitem');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = entry.id;
      checkbox.checked = this.selected.has(entry.id);
      checkbox.disabled = !entry.compatible;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.selected.add(entry.id);
        else this.selected.delete(entry.id);
        this.applyBtn.hidden = this.selected.size === 0;
        this.shareBtn.hidden = this.selected.size === 0;
        this.hideShareLink();
      });
      const body = document.createElement('span');
      body.className = 'addon-item-body';
      const title = document.createElement('strong');
      title.textContent = `${entry.title} · ${entry.version}`;
      const meta = document.createElement('small');
      meta.textContent = `${this.labels[entry.kind]} · ${entry.publisher} · ${entry.compatible ? this.labels.compatible : this.labels.incompatible}`;
      body.append(title, meta);
      const source = addonSourceInfo(entry.url);
      if (source) {
        const link = document.createElement('a');
        link.className = 'addon-item-source';
        link.href = source.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = `${this.labels.addonSource}: ${source.title}`;
        body.append(link);
      }
      item.append(checkbox, body);
      this.list.appendChild(item);
    }
    this.applyBtn.hidden = this.selected.size === 0;
    this.syncRemoveButton();
    this.shareBtn.hidden = this.selected.size === 0;
  }

  async activateExclusivePack(button = null) {
    if (!this.catalog || this.catalog.pack?.mode !== 'exclusive') return false;
    if (typeof this.onActivateExclusivePack !== 'function') return false;
    if (button) button.disabled = true;
    const requestedCatalog = this.catalog;
    const requestedCatalogUrl = this.catalogUrl;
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
      this.close?.();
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
    if (!info?.ref && !info?.revision) {
      this.gitInfo.hidden = true;
      this.gitInfo.replaceChildren();
      return;
    }
    const text = [
      info.ref ? `${this.labels.catalogRef}: ${info.ref}` : null,
      info.revision ? `${this.labels.catalogGit}: ${info.revision}` : null,
    ].filter(Boolean).join(' · ');
    const span = document.createElement('span');
    span.textContent = text;
    this.gitInfo.replaceChildren(span);
    if (info.href) {
      const link = document.createElement('a');
      link.href = info.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = info.revision ?? this.labels.unknown;
      this.gitInfo.append(' ', link);
    }
    this.gitInfo.hidden = false;
  }

  apply() {
    if (!this.catalog || this.selected.size === 0) return false;
    try {
      mergeSelectedAddons(this.catalog, [...this.selected], {
        coreVersion: this.coreVersion ?? null,
        storage: this.storage,
      });
      if (this.catalogUrl) saveAddonCatalogUrl(this.catalogUrl, { storage: this.storage });
      this.status.textContent = this.labels.applyReady;
      this.render();
      this.onApplied?.();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.saveError}: ${error.message}`;
      return false;
    }
  }

  remove() {
    clearSavedAddonProfile(this.storage);
    this.status.textContent = this.labels.removeReady;
    this.syncRemoveButton();
    if (this.catalog) this.render();
    this.onApplied?.();
    return true;
  }

  share() {
    if (!this.catalog || this.selected.size === 0 || !this.profileShareParams) return '';
    const url = buildAddonProfileUrl(this.catalog, [...this.selected], {
      coreVersion: this.coreVersion ?? null,
      profileShareParams: this.profileShareParams,
      baseUrl: typeof location === 'undefined' ? '?' : `${location.origin}${location.pathname}?`,
    });
    this.shareLink.href = url;
    this.shareLink.textContent = url;
    this.shareActions.hidden = false;
    this.status.textContent = this.labels.shareReady;
    return url;
  }

  apply() {
    if (!this.catalog || this.selected.size === 0) return false;
    try {
      mergeSelectedAddons(this.catalog, [...this.selected], {
        coreVersion: this.coreVersion ?? null,
        storage: this.storage,
      });
      if (this.catalogUrl) saveAddonCatalogUrl(this.catalogUrl, { storage: this.storage });
      this.status.textContent = this.labels.applyReady;
      this.render();
      this.onApplied?.();
      return true;
    } catch (error) {
      this.status.textContent = `${this.labels.saveError}: ${error.message}`;
      return false;
    }
  }

  remove() {
    clearSavedAddonProfile(this.storage);
    this.status.textContent = this.labels.removeReady;
    this.syncRemoveButton();
    if (this.catalog) this.render();
    this.onApplied?.();
    return true;
  }

  share() {
    if (!this.catalog || this.selected.size === 0 || !this.profileShareParams) return '';
    const url = buildAddonProfileUrl(this.catalog, [...this.selected], {
      coreVersion: this.coreVersion ?? null,
      profileShareParams: this.profileShareParams,
      baseUrl: typeof location === 'undefined' ? '?' : `${location.origin}${location.pathname}?`,
    });
    this.shareLink.href = url;
    this.shareLink.textContent = url;
    this.shareActions.hidden = false;
    this.status.textContent = this.labels.shareReady;
    return url;
  }
}
