/** Shared ownership of flight controls for demo and mission autopilots.
 *
 * Both the DemoFlightDirector and Pilot Arena missions drive the same virtual
 * control axes. Keeping acquire/apply/release here makes takeover semantics —
 * saved input flags, autopilot disengagement and virtual-input cleanup — one
 * behavior instead of two subtly different implementations.
 */
export const PILOT_CONTROL_AXES = Object.freeze(['elevator', 'aileron', 'rudder', 'throttle', 'brakes']);

const MIN_VALUE = axis => (axis === 'throttle' || axis === 'brakes' ? 0 : -1);

export class AutopilotControlSession {
  constructor(controls, autopilot = null) {
    if (!controls || typeof controls.setVirtualInput !== 'function') {
      throw new TypeError('invalid pilot controls');
    }
    this.controls = controls;
    this.autopilot = autopilot;
    this.savedFlags = null;
    this.human = false;
    this.acquired = false;
  }

  acquire({ human = false, blockInput = true } = {}) {
    if (this.acquired) throw new Error('pilot controls already acquired');
    const { controls } = this;
    this.savedFlags = { disabled: Boolean(controls.aircraftControlsDisabled), blocked: Boolean(controls.inputBlocked) };
    this.human = Boolean(human);
    controls.setAircraftControlsDisabled?.(!this.human);
    controls.aircraftControlsDisabled = !this.human;
    if (blockInput && !this.human) controls.inputBlocked = true;
    this.autopilot?.disengage?.();
    this.acquired = true;
    return { ...this.savedFlags };
  }

  apply(command) {
    if (!this.acquired) throw new Error('pilot controls not acquired');
    for (const axis of PILOT_CONTROL_AXES) {
      const value = command?.[axis];
      if (!Number.isFinite(value) || value < MIN_VALUE(axis) || value > 1) {
        throw new Error(`invalid-command: ${axis}`);
      }
    }
    for (const axis of PILOT_CONTROL_AXES) this.controls.setVirtualInput(axis, command[axis]);
  }

  release() {
    if (!this.acquired) return false;
    const { controls } = this;
    controls.clearVirtualInputs?.();
    controls.virtualBrakes = null;
    controls.brakes = 0;
    controls.setAircraftControlsDisabled?.(this.savedFlags.disabled);
    controls.aircraftControlsDisabled = this.savedFlags.disabled;
    controls.inputBlocked = this.savedFlags.blocked;
    this.acquired = false;
    this.savedFlags = null;
    this.human = false;
    return true;
  }
}
