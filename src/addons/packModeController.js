import { ADDON_API_VERSION } from './addonContract.js';
import {
  loadAddonCatalog,
  pinnedAddonAircraftList,
  resolveExclusivePackCatalog,
  resolveSharedAddonPack,
} from './addonCatalogBrowser.js';
import {
  loadDefaultBaseAddonCatalog,
  resolveCatalogAddons,
} from './baseAddonRegistry.js';
import {
  DEFAULT_EXCLUSIVE_PACKS,
  findRegisteredPack,
  loadExternalPackRegistry,
  parseExclusivePackParam,
  resolvePackTarget,
} from './packRegistry.js';
import { setBehaviorApprovalUrls } from './runtime/loadApprovedAddonBehavior.js';
import {
  hasExplicitAddonParams,
  loadSavedPackMode,
  resolveAddonSearch,
  savePackMode,
  savedAddonSearchParams,
} from './savedAddonProfile.js';

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Transactional controller for switching between Base Flight3D mode and
 * mutually exclusive total-conversion packs.
 *
 * Guarantees:
 * - Only one mode is active at a time (`base` or `exclusive`).
 * - A requested mode is resolved, verified, and staged before commit.
 * - Stale asynchronous transitions dispose their staged resources and never
 *   mutate active state or persistent storage.
 * - Failed transitions retain the previous working mode and dispose any
 *   partially staged resources.
 * - Saved Base additive profiles (`flight3d.addons.v1`) remain untouched and
 *   are restored when returning to Base.
 */
export class PackModeController {
  constructor({
    storage,
    fetchImpl = globalThis.fetch,
    addonApiVersion = ADDON_API_VERSION,
    coreVersion = addonApiVersion,
    registeredPacks = DEFAULT_EXCLUSIVE_PACKS,
    packRegistryUrl = null,
    packRegistrySha256 = null,
    verifyAsset = null,
    loadDefaultBaseCatalog = null,
    stageMode = null,
    disposeStaged = null,
    commitMode = null,
    disposeActive = null,
    onStateChange = null,
  } = {}) {
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.addonApiVersion = coreVersion;
    this.coreVersion = coreVersion;
    this.registeredPacks = registeredPacks;
    this.packRegistryUrl = packRegistryUrl;
    this.packRegistrySha256 = packRegistrySha256;
    this.verifyAsset = verifyAsset;
    this.loadDefaultBaseCatalog = loadDefaultBaseCatalog
      ?? (() => loadDefaultBaseAddonCatalog({ fetchImpl: this.fetchImpl }));
    this.stageMode = stageMode;
    this.disposeStaged = disposeStaged;
    this.commitMode = commitMode;
    this.disposeActive = disposeActive;
    this.onStateChange = onStateChange;

    this._seq = 0;
    this._active = null;
    this._activeStaged = null;
    this._loading = null;
    this._lastError = null;
    this._urlOverrideActive = false;
  }

  get activeState() {
    return this._active;
  }

  get mode() {
    return this._active?.mode ?? 'base';
  }

  get activePack() {
    return this._active?.mode === 'exclusive' ? this._active : null;
  }

  get loading() {
    return this._loading;
  }

  get lastError() {
    return this._lastError;
  }

  get isUrlOverride() {
    return this._urlOverrideActive;
  }

  _notify() {
    this.onStateChange?.({
      mode: this.mode,
      activeState: this._active,
      loading: this._loading,
      lastError: this._lastError,
      isUrlOverride: this._urlOverrideActive,
    });
  }

  async _safeDisposeStaged(staged) {
    if (!staged) return;
    try {
      await this.disposeStaged?.(staged);
    } catch {
      // Best-effort cleanup of partially staged resources.
    }
  }

  async _prepareBaseState({ search = '' } = {}) {
    let addonPack = null;
    let startupError = null;
    const explicitLegacy = hasExplicitAddonParams(search) && !parseExclusivePackParam(search);

    if (explicitLegacy) {
      addonPack = await resolveSharedAddonPack(search, {
        coreVersion: this.coreVersion,
        fetchImpl: this.fetchImpl,
      });
    } else if (savedAddonSearchParams(this.storage)) {
      try {
        addonPack = await resolveSharedAddonPack(resolveAddonSearch(search, { storage: this.storage }), {
          coreVersion: this.coreVersion,
          fetchImpl: this.fetchImpl,
        });
      } catch (error) {
        startupError = errorMessage(error);
      }
    }

    const aircraftDescriptors = new Map();
    for (const descriptor of pinnedAddonAircraftList(addonPack)) {
      if (descriptor?.id) aircraftDescriptors.set(descriptor.id, descriptor);
    }

    if (!explicitLegacy) {
      try {
        const baseCatalog = await this.loadDefaultBaseCatalog();
        if (baseCatalog?.addons?.length) {
          if (!addonPack) {
            addonPack = await resolveCatalogAddons(baseCatalog, {
              coreVersion: this.coreVersion,
              fetchImpl: this.fetchImpl,
            });
            for (const descriptor of pinnedAddonAircraftList(addonPack)) {
              if (descriptor?.id) aircraftDescriptors.set(descriptor.id, descriptor);
            }
          } else {
            const aircraftEntries = baseCatalog.addons
              .filter(entry => entry.id?.includes('/aircraft/') && entry.compatible !== false);
            if (aircraftEntries.length > 0) {
              const baseAircraftPack = await resolveCatalogAddons(
                { schemaVersion: 1, addons: aircraftEntries },
                { coreVersion: this.coreVersion, fetchImpl: this.fetchImpl },
              );
              for (const descriptor of pinnedAddonAircraftList(baseAircraftPack)) {
                if (descriptor?.id && !aircraftDescriptors.has(descriptor.id)) {
                  aircraftDescriptors.set(descriptor.id, descriptor);
                }
              }
            }
          }
        }
      } catch {
        // Default base catalog is fail-open.
      }
    }

    return Object.freeze({
      mode: 'base',
      pack: null,
      catalog: null,
      catalogUrl: '',
      addonPack: addonPack ?? null,
      aircraftDescriptors,
      hud: Object.freeze({ preset: 'default' }),
      startupError,
    });
  }

  async _prepareExclusiveState(targetOrCatalog, { catalogUrl = '' } = {}) {
    if ((!this.registeredPacks || this.registeredPacks.length === 0) && this.packRegistryUrl) {
      this.registeredPacks = await loadExternalPackRegistry(this.packRegistryUrl, {
        fetchImpl: this.fetchImpl,
        expectedSha256: this.packRegistrySha256,
      });
    }
    let catalog;
    let resolvedUrl = catalogUrl;
    let registeredPack = null;
    if (targetOrCatalog && typeof targetOrCatalog === 'object' && Array.isArray(targetOrCatalog.addons)) {
      catalog = targetOrCatalog;
      resolvedUrl = resolvedUrl || '';
      registeredPack = resolvedUrl ? findRegisteredPack(resolvedUrl, this.registeredPacks) : null;
    } else {
      const target = resolvePackTarget(targetOrCatalog, { registeredPacks: this.registeredPacks });
      resolvedUrl = target.catalogUrl;
      registeredPack = target.registeredPack;
      catalog = await loadAddonCatalog(resolvedUrl, { fetchImpl: this.fetchImpl });
    }
    const resolved = await resolveExclusivePackCatalog(catalog, {
      catalogUrl: resolvedUrl,
      coreVersion: this.coreVersion,
      fetchImpl: this.fetchImpl,
      verifyAsset: this.verifyAsset,
    });
    const approvalUrls = [
      registeredPack?.behaviorApprovalsUrl,
      catalog?.pack?.behaviorApprovalsUrl,
      resolved?.pack?.behaviorApprovalsUrl,
    ].filter(Boolean);
    const aircraftDescriptors = new Map();
    for (const descriptor of resolved.aircrafts) {
      if (descriptor?.id) aircraftDescriptors.set(descriptor.id, descriptor);
    }
    return Object.freeze({
      ...resolved,
      approvalUrls: Object.freeze([...new Set(approvalUrls)]),
      aircraftDescriptors,
      hud: resolved.pack.hud,
    });
  }

  async _runTransition({ label, prepare, persist, persistValue, urlOverride = false }) {
    const seq = ++this._seq;
    this._loading = Object.freeze({ label, seq });
    this._lastError = null;
    this._notify();

    let prepared = null;
    let staged = null;
    try {
      prepared = await prepare();
      if (seq !== this._seq) {
        return { ok: false, stale: true };
      }
      if (typeof this.stageMode === 'function') {
        staged = await this.stageMode(prepared, {
          isStale: () => seq !== this._seq,
        });
      }
      if (seq !== this._seq) {
        await this._safeDisposeStaged(staged);
        return { ok: false, stale: true };
      }
      const previousActive = this._active;
      const previousStaged = this._activeStaged;
      if (previousActive && typeof this.disposeActive === 'function') {
        await this.disposeActive(previousActive, previousStaged);
      }
      await this.commitMode?.(prepared, staged, previousActive);
      setBehaviorApprovalUrls(prepared.mode === 'exclusive' ? (prepared.approvalUrls ?? []) : []);
      this._active = prepared;
      this._activeStaged = staged;
      this._loading = null;
      this._lastError = prepared.startupError ?? null;
      this._urlOverrideActive = Boolean(urlOverride);
      if (persist) {
        savePackMode(persistValue(prepared), { storage: this.storage });
      }
      this._notify();
      return { ok: true, mode: prepared.mode, state: prepared };
    } catch (error) {
      await this._safeDisposeStaged(staged);
      const message = errorMessage(error);
      if (seq !== this._seq) {
        return { ok: false, stale: true, error: message };
      }
      this._loading = null;
      this._lastError = message;
      this._notify();
      return { ok: false, stale: false, error: message };
    }
  }

  /**
   * Prepare, stage, and commit an Exclusive Pack.
   * `targetOrCatalog` may be an alias (`pacific`), `owner/repo`, catalog URL,
   * or an already-fetched catalog document (with optional `catalogUrl`).
   */
  activateExclusivePack(targetOrCatalog, { catalogUrl = '', persist = true, urlOverride = false } = {}) {
    const label = typeof targetOrCatalog === 'string'
      ? targetOrCatalog
      : (targetOrCatalog?.pack?.title ?? targetOrCatalog?.pack?.id ?? 'exclusive-pack');
    return this._runTransition({
      label,
      persist,
      urlOverride,
      prepare: () => this._prepareExclusiveState(targetOrCatalog, { catalogUrl }),
      persistValue: prepared => ({
        mode: 'exclusive',
        packId: prepared.pack.id,
        alias: prepared.pack.alias ?? null,
        title: prepared.pack.title,
        catalogUrl: prepared.catalogUrl,
      }),
    });
  }

  /**
   * Prepare, stage, and commit a return to Base Flight3D mode, preserving and
   * reloading any saved Base additive addon profile.
   */
  activateBaseMode({ search = '', persist = true } = {}) {
    return this._runTransition({
      label: 'base',
      persist,
      urlOverride: false,
      prepare: () => this._prepareBaseState({ search }),
      persistValue: () => null,
    });
  }

  /**
   * Deterministic boot precedence:
   * 1. Explicit `?pack=<alias|repo|url>` (without legacy profile params) ->
   *    overrides saved mode for this page load ONLY (never writes storage).
   *    If invalid or failed, falls back to saved mode or Base with a visible error.
   * 2. Legacy explicit addon params (`?profile=`, `?addonManifest=`, `?addonPr=`) ->
   *    Base mode with those explicit addons.
   * 3. Saved Exclusive Pack mode -> boots into that pack; falls back to Base on error.
   * 4. Default Base mode (including any saved Base additive profile).
   */
  async boot(search = '') {
    const explicitPackParam = parseExclusivePackParam(search);
    if (explicitPackParam) {
      const attempt = await this.activateExclusivePack(explicitPackParam, {
        persist: false,
        urlOverride: true,
      });
      if (attempt.ok) return attempt;
      const overrideError = attempt.error;
      const savedPack = loadSavedPackMode(this.storage);
      if (savedPack) {
        const fallbackSaved = await this.activateExclusivePack(savedPack.catalogUrl, {
          persist: false,
          urlOverride: false,
        });
        if (fallbackSaved.ok) {
          this._lastError = overrideError;
          this._notify();
          return { ...fallbackSaved, fallback: true, error: overrideError };
        }
      }
      const fallbackBase = await this.activateBaseMode({ search: '', persist: false });
      this._lastError = overrideError;
      this._notify();
      return { ...fallbackBase, fallback: true, error: overrideError };
    }

    if (hasExplicitAddonParams(search)) {
      const legacyResult = await this.activateBaseMode({ search, persist: false });
      if (legacyResult.ok) return legacyResult;
      const legacyError = legacyResult.error;
      const fallbackBase = await this.activateBaseMode({ search: '', persist: false });
      this._lastError = legacyError;
      this._notify();
      return { ...fallbackBase, fallback: true, error: legacyError };
    }

    const savedPack = loadSavedPackMode(this.storage);
    if (savedPack) {
      const savedAttempt = await this.activateExclusivePack(savedPack.catalogUrl, {
        persist: false,
        urlOverride: false,
      });
      if (savedAttempt.ok) return savedAttempt;
      const savedError = savedAttempt.error;
      const fallbackBase = await this.activateBaseMode({ search: '', persist: false });
      this._lastError = savedError;
      this._notify();
      return { ...fallbackBase, fallback: true, error: savedError };
    }

    return this.activateBaseMode({ search: '', persist: false });
  }
}
