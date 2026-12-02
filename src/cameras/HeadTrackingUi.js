/**
 * HeadTrackingUi — minimal mobile-friendly panel for webcam head tracking.
 * Created lazily by FlightSimulator; no index.html changes required.
 */
export class HeadTrackingUi {
  constructor(controller, options = {}) {
    this.controller = controller;
    this.flightUi = options?.flightUi ?? null;
    this.collapsed = true;

    this.root = document.createElement('div');
    this.root.id = 'head-tracking-panel';
    // Follow the POV action row, which drops for demo guides and flight alerts,
    // so the panel never covers the toolbar or the gaze-exit button.
    this.root.style.cssText = 'position:fixed;'
      + 'top:calc(var(--flight-panels-top, calc(var(--edge-top, 8px) + 100px)) + var(--demo-guide-space, 0px) + var(--flight-alert-space, 0px) + 52px);'
      + 'left:max(var(--edge-left, 12px), env(safe-area-inset-left, 0px));z-index:60;display:flex;flex-direction:column;gap:6px;'
      + 'padding:8px 10px;background:var(--flight-control-surface, rgba(10, 22, 36, 0.5));backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,0.18);'
      + 'border-radius:8px;color:#e8eef7;font:12px/1.35 system-ui,sans-serif;max-width:min(280px,80vw);'
      + 'touch-action:manipulation;box-shadow:0 4px 16px rgba(0,0,0,0.35);';

    // Header bar with title and collapse toggle
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';

    const title = document.createElement('span');
    title.textContent = 'Head Look';
    title.style.cssText = 'font-weight:600;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;opacity:0.9;';
    header.appendChild(title);

    this.collapseButton = document.createElement('button');
    this.collapseButton.type = 'button';
    this.collapseButton.setAttribute('aria-label', 'Toggle head tracking panel');
    this.collapseButton.setAttribute('aria-expanded', 'false');
    this.collapseButton.textContent = '+';
    this.collapseButton.style.cssText = 'width:20px;height:20px;line-height:18px;text-align:center;padding:0;'
      + 'border:1px solid rgba(255,255,255,0.25);border-radius:4px;background:rgba(255,255,255,0.08);'
      + 'color:inherit;cursor:pointer;font:inherit;font-size:14px;';
    this.collapseButton.addEventListener('click', () => this.toggleCollapse());
    header.appendChild(this.collapseButton);

    this.root.appendChild(header);

    // Body container containing status and action buttons
    this.body = document.createElement('div');
    this.body.style.cssText = 'display:none;flex-direction:column;gap:6px;';

    this.status = document.createElement('div');
    this.status.textContent = 'Head tracking off';
    this.status.style.cssText = 'opacity:0.85;min-height:16px;';
    this.body.appendChild(this.status);

    const buttons = document.createElement('div');
    buttons.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
    this.toggleButton = this._button('Enable head look', () => this.controller.toggle());
    this.resetButton = this._button('Reset', () => this.controller.reset());
    this.calibrateButton = this._button('Calibrate', () => this.controller.calibrate());
    buttons.append(this.toggleButton, this.resetButton, this.calibrateButton);
    this.body.appendChild(buttons);

    this.root.appendChild(this.body);

    document.body.appendChild(this.root);
    this.flightUi?.setElements?.('head-tracking', [{
      id: 'head-tracking-panel',
      element: this.root,
      priority: 2200,
      preferredPosition: 'top-left',
      minWidth: 80,
      minHeight: 32,
      spill: 'never',
    }]);
    this.update(controller.getStatus());
  }

  toggleCollapse(force) {
    this.collapsed = typeof force === 'boolean' ? force : !this.collapsed;
    this.body.style.display = this.collapsed ? 'none' : 'flex';
    this.collapseButton.setAttribute('aria-expanded', String(!this.collapsed));
    this.collapseButton.textContent = this.collapsed ? '+' : '−';
    this.flightUi?.requestLayout?.();
  }

  _button(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'min-height:32px;padding:5px 9px;border:1px solid rgba(255,255,255,0.25);'
      + 'border-radius:5px;background:rgba(255,255,255,0.08);color:inherit;cursor:pointer;font:inherit;';
    button.addEventListener('click', onClick);
    return button;
  }

  update(status) {
    this.status.textContent = status.message || '';
    const active = status.state === 'active';
    this.toggleButton.textContent = active ? 'Disable head look' : 'Enable head look';
    this.resetButton.disabled = !active || !status.detected;
    this.calibrateButton.disabled = !active || !status.calibration || status.calibration.samples < 2;
    for (const button of [this.resetButton, this.calibrateButton]) {
      button.style.opacity = button.disabled ? '0.4' : '1';
    }
  }

  dispose() {
    this.flightUi?.setElements?.('head-tracking');
    this.root.remove();
  }
}

export default HeadTrackingUi;
