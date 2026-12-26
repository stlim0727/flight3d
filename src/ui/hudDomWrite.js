/**
 * Dirty-checking DOM write helpers and lightweight element cache for per-frame
 * HUD updates. Skipping redundant writes prevents unnecessary style/layout
 * invalidations and observer wakeups during 60+ fps flight.
 */

export function setTextIfChanged(element, value) {
  if (!element) return false;
  const text = String(value);
  if (element.textContent === text) return false;
  element.textContent = text;
  return true;
}

export function setAttrIfChanged(element, name, value) {
  if (!element) return false;
  const str = String(value);
  if (typeof element.getAttribute === 'function' && element.getAttribute(name) === str) {
    return false;
  }
  element.setAttribute?.(name, str);
  return true;
}

export function setHiddenIfChanged(element, hidden) {
  if (!element) return false;
  const next = Boolean(hidden);
  if (element.hidden === next) return false;
  element.hidden = next;
  return true;
}

export function setDisabledIfChanged(element, disabled) {
  if (!element) return false;
  const next = Boolean(disabled);
  if (element.disabled === next) return false;
  element.disabled = next;
  return true;
}

export function setClassNameIfChanged(element, className) {
  if (!element) return false;
  if (element.className === className) return false;
  element.className = className;
  return true;
}

export function toggleClassIfChanged(element, className, force) {
  const classList = element?.classList;
  if (!classList) return false;
  const next = Boolean(force);
  if (typeof classList.contains === 'function' && classList.contains(className) === next) {
    return false;
  }
  classList.toggle?.(className, next);
  return true;
}

export function setStylePropIfChanged(element, prop, value) {
  const style = element?.style;
  if (!style) return false;
  if (style[prop] === value) return false;
  style[prop] = value;
  return true;
}

export function setCssVarIfChanged(element, name, value, cache = null) {
  const style = element?.style;
  if (!style?.setProperty) return false;
  if (cache) {
    if (cache.get(name) === value) return false;
    style.setProperty(name, value);
    cache.set(name, value);
    return true;
  }
  if (typeof style.getPropertyValue === 'function' && style.getPropertyValue(name) === value) {
    return false;
  }
  style.setProperty(name, value);
  return true;
}

export function setValueIfChanged(element, value) {
  if (!element) return false;
  const str = String(value);
  if (element.value === str) return false;
  element.value = str;
  return true;
}

export function setTitleIfChanged(element, value) {
  if (!element) return false;
  const str = String(value);
  if (element.title === str) return false;
  element.title = str;
  return true;
}

/**
 * Cache `document.getElementById` lookups for the active document.
 * Automatically re-resolves when the document object changes or when a cached
 * node becomes detached (`isConnected === false`).
 */
export function createHudElementCache(getDoc = () => (typeof document === 'undefined' ? null : document)) {
  let lastDoc = null;
  const byId = new Map();
  return {
    get(id) {
      const doc = getDoc();
      if (!doc || typeof doc.getElementById !== 'function') return null;
      if (doc !== lastDoc) {
        lastDoc = doc;
        byId.clear();
      }
      let el = byId.get(id);
      if (el && el.isConnected !== false) return el;
      el = doc.getElementById(id) ?? null;
      if (el) byId.set(id, el);
      else byId.delete(id);
      return el;
    },
    clear() {
      byId.clear();
      lastDoc = null;
    },
  };
}
