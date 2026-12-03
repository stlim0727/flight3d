export const FLIGHT_UI_CONTROLLER_KIND = 'scenario-flight-ui';
export const FLIGHT_UI_CONTROLLER_ABI_VERSION = 1;
export const MAX_FLIGHT_UI_SOURCE_BYTES = 16 * 1024;
export const MAX_FLIGHT_UI_MESSAGE_BYTES = 4096;

export const MAX_PANEL_TITLE_LENGTH = 100;
export const MAX_PANEL_LINES = 6;
export const MAX_PANEL_LINE_LENGTH = 160;
export const MAX_PANEL_ACTIONS = 4;
export const MAX_PANEL_ACTION_LABEL_LENGTH = 48;

export const FLIGHT_UI_READ_CAPABILITIES = Object.freeze(['spectator.state.read']);
export const FLIGHT_UI_WRITE_CAPABILITIES = Object.freeze(['flightUi.panel.set']);
export const FLIGHT_UI_ACTION_CAPABILITIES = Object.freeze([
  'camera.follow.cycle',
  'control.takeover.followed',
  'scenario.restart',
  'raid.cover',
  'flow.returnToLobby',
]);
export const ALL_FLIGHT_UI_CAPABILITIES = Object.freeze([
  ...FLIGHT_UI_READ_CAPABILITIES,
  ...FLIGHT_UI_WRITE_CAPABILITIES,
  ...FLIGHT_UI_ACTION_CAPABILITIES,
]);

const ACTION_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const LOCALE_KEY_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const ACTION_KEYS = new Set(['id', 'label', 'capability', 'disabled', 'primary']);
const COMMAND_KEYS = new Set(['title', 'lines', 'foldable', 'essential', 'minWidth', 'actions']);
const ALL_CAPABILITY_SET = new Set(ALL_FLIGHT_UI_CAPABILITIES);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isLocalizedTextValue(value, maxLength) {
  if (typeof value === 'string') {
    return value.trim().length > 0 && value.length <= maxLength;
  }
  if (!isPlainObject(value)) return false;
  const entries = Object.entries(value);
  if (entries.length < 1 || entries.length > 8) return false;
  return entries.every(([lang, text]) => LOCALE_KEY_RE.test(lang)
    && typeof text === 'string' && text.trim().length > 0 && text.length <= maxLength);
}

export function resolveLocalizedText(value, locale = 'en') {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  if (typeof locale === 'string' && locale) {
    if (Object.hasOwn(value, locale) && typeof value[locale] === 'string') return value[locale];
    const base = locale.split('-')[0];
    if (base && Object.hasOwn(value, base) && typeof value[base] === 'string') return value[base];
  }
  if (Object.hasOwn(value, 'en') && typeof value.en === 'string') return value.en;
  for (const candidate of Object.values(value)) {
    if (typeof candidate === 'string') return candidate;
  }
  return '';
}

export function validateFlightUiActionDescriptor(
  action,
  errors,
  where,
  {
    allowedCapabilities = FLIGHT_UI_ACTION_CAPABILITIES,
    requireCapability = true,
    allowLocalized = true,
  } = {},
) {
  if (!isPlainObject(action)) {
    errors.push(`${where} must be an action object`);
    return;
  }
  for (const key of Object.keys(action)) {
    if (!ACTION_KEYS.has(key)) {
      errors.push(`${where}.${key} is not an allowed action field`);
    }
  }
  if (typeof action.id !== 'string' || !ACTION_ID_RE.test(action.id)) {
    errors.push(`${where}.id must be a valid action identifier`);
  }
  const labelValid = allowLocalized
    ? isLocalizedTextValue(action.label, MAX_PANEL_ACTION_LABEL_LENGTH)
    : (typeof action.label === 'string' && action.label.trim().length > 0 && action.label.length <= MAX_PANEL_ACTION_LABEL_LENGTH);
  if (!labelValid) {
    errors.push(`${where}.label must be non-empty text of at most ${MAX_PANEL_ACTION_LABEL_LENGTH} characters`);
  }
  if (action.capability !== undefined) {
    if (typeof action.capability !== 'string' || !allowedCapabilities.includes(action.capability)) {
      errors.push(`${where}.capability is not allowed`);
    }
  } else if (requireCapability) {
    errors.push(`${where}.capability is required`);
  }
  if (action.disabled !== undefined && typeof action.disabled !== 'boolean') {
    errors.push(`${where}.disabled must be a boolean`);
  }
  if (action.primary !== undefined && typeof action.primary !== 'boolean') {
    errors.push(`${where}.primary must be a boolean`);
  }
}

export function validateFlightUiCapabilities(capabilities) {
  if (!Array.isArray(capabilities) || capabilities.length === 0) return false;
  if (new Set(capabilities).size !== capabilities.length) return false;
  if (!capabilities.every(capability => typeof capability === 'string' && ALL_CAPABILITY_SET.has(capability))) {
    return false;
  }
  return capabilities.includes('flightUi.panel.set');
}

export function validateFlightUiPanelCommand(command, declaredCapabilities = []) {
  if (command === null) return { ok: true, command: null };
  if (!isPlainObject(command)) {
    return { ok: false, error: 'panel command must be null or a plain object' };
  }
  for (const key of Object.keys(command)) {
    if (!COMMAND_KEYS.has(key)) {
      return { ok: false, error: `disallowed panel field: ${key}` };
    }
  }
  if (typeof command.title !== 'string' || !command.title.trim() || command.title.length > MAX_PANEL_TITLE_LENGTH) {
    return { ok: false, error: `title must be non-empty text of at most ${MAX_PANEL_TITLE_LENGTH} characters` };
  }
  if (command.lines !== undefined) {
    if (!Array.isArray(command.lines) || command.lines.length > MAX_PANEL_LINES) {
      return { ok: false, error: `lines must be an array of at most ${MAX_PANEL_LINES} strings` };
    }
    for (const line of command.lines) {
      if (typeof line !== 'string' || !line.trim() || line.length > MAX_PANEL_LINE_LENGTH) {
        return { ok: false, error: `each line must be non-empty text of at most ${MAX_PANEL_LINE_LENGTH} characters` };
      }
    }
  }
  if (command.foldable !== undefined && typeof command.foldable !== 'boolean') {
    return { ok: false, error: 'foldable must be a boolean' };
  }
  if (command.essential !== undefined && typeof command.essential !== 'boolean') {
    return { ok: false, error: 'essential must be a boolean' };
  }
  if (command.minWidth !== undefined
    && (!Number.isInteger(command.minWidth) || command.minWidth < 160 || command.minWidth > 480)) {
    return { ok: false, error: 'minWidth must be an integer between 160 and 480' };
  }
  const declared = declaredCapabilities instanceof Set
    ? declaredCapabilities
    : new Set(declaredCapabilities ?? []);
  const allowedActionCapabilities = FLIGHT_UI_ACTION_CAPABILITIES.filter(cap => declared.has(cap));
  if (command.actions !== undefined) {
    if (!Array.isArray(command.actions) || command.actions.length > MAX_PANEL_ACTIONS) {
      return { ok: false, error: `actions must be an array of at most ${MAX_PANEL_ACTIONS} items` };
    }
    const actionIds = new Set();
    const errors = [];
    command.actions.forEach((action, index) => {
      const where = `actions[${index}]`;
      validateFlightUiActionDescriptor(action, errors, where, {
        allowedCapabilities: allowedActionCapabilities,
        requireCapability: false,
        allowLocalized: false,
      });
      if (typeof action?.id === 'string') {
        if (actionIds.has(action.id)) errors.push(`${where}.id must be unique`);
        actionIds.add(action.id);
      }
    });
    if (errors.length > 0) {
      return { ok: false, error: errors[0] };
    }
  }
  return {
    ok: true,
    command: {
      title: command.title,
      lines: command.lines ? [...command.lines] : [],
      foldable: command.foldable !== false,
      essential: command.essential === true,
      minWidth: command.minWidth ?? 240,
      actions: (command.actions ?? []).map(action => ({
        id: action.id,
        label: action.label,
        ...(action.capability !== undefined ? { capability: action.capability } : {}),
        ...(action.disabled !== undefined ? { disabled: action.disabled } : {}),
        ...(action.primary !== undefined ? { primary: action.primary } : {}),
      })),
    },
  };
}
