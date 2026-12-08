/**
 * Smooth horizontal touch-drag + flick-inertia scroller for Touch Bar slots.
 *
 * Consumes `touch` events (`down` / `move` / `up` / `cancel`) from tb-slotsd
 * and computes natural 1:1 finger-tracked scroll offset with momentum coasting.
 */

const DRAG_THRESHOLD_PX = 10;
const FRICTION_PER_FRAME_60 = 0.92; // exponential decay per 16.67ms
const MIN_VELOCITY_PX_PER_MS = 0.04;
const MAX_VELOCITY_PX_PER_MS = 3.2;

export function clamp(val, min, max) {
  if (max <= min) return min;
  return Math.max(min, Math.min(max, val));
}

export class TouchScroller {
  constructor() {
    this.offset = 0;
    this.maxOffset = 0;

    this.dragging = false;
    this.wasDragging = false;
    this._startX = 0;
    this._lastX = 0;
    this._lastTs = 0;
    this.velocity = 0; // px/ms in scroll-offset direction (positive = scrolling right)
  }

  setMaxOffset(maxOffset) {
    this.maxOffset = Math.max(0, Number(maxOffset) || 0);
    this.offset = clamp(this.offset, 0, this.maxOffset);
    if (this.maxOffset === 0) {
      this.velocity = 0;
    }
  }

  get isCoasting() {
    return !this.dragging && Math.abs(this.velocity) >= MIN_VELOCITY_PX_PER_MS && this.maxOffset > 0;
  }

  /**
   * Handle a `touch` event from tb-slotsd.
   * Returns `{ moved: boolean, ended: boolean }`.
   */
  onTouch(ev, now = Date.now()) {
    const phase = ev?.phase;
    const x = Number(ev?.x);
    if (!Number.isFinite(x)) return { moved: false, ended: false };

    if (phase === "down") {
      this.dragging = true;
      this.wasDragging = false;
      this.velocity = 0;
      this._startX = x;
      this._lastX = x;
      this._lastTs = now;
      return { moved: false, ended: false };
    }

    if (phase === "move") {
      if (!this.dragging) {
        this.dragging = true;
        this._startX = x;
        this._lastX = x;
        this._lastTs = now;
        return { moved: false, ended: false };
      }

      const totalDx = x - this._startX;
      if (!this.wasDragging && Math.abs(totalDx) >= DRAG_THRESHOLD_PX) {
        this.wasDragging = true;
      }

      const dx = x - this._lastX;
      const dt = Math.max(1, now - this._lastTs);
      this._lastX = x;
      this._lastTs = now;

      if (!this.wasDragging || this.maxOffset <= 0) {
        return { moved: false, ended: false };
      }

      const prevOffset = this.offset;
      // Natural scroll: dragging finger left (dx < 0) increases offset
      this.offset = clamp(this.offset - dx, 0, this.maxOffset);

      // Exponential moving average for smooth flick velocity
      const instVel = clamp(-dx / dt, -MAX_VELOCITY_PX_PER_MS, MAX_VELOCITY_PX_PER_MS);
      this.velocity = this.velocity * 0.45 + instVel * 0.55;

      return { moved: this.offset !== prevOffset, ended: false };
    }

    if (phase === "up" || phase === "cancel") {
      this.dragging = false;
      // If finger paused > 120ms before lifting, kill residual velocity
      if (now - this._lastTs > 120 || !this.wasDragging) {
        this.velocity = 0;
      }
      return { moved: false, ended: true };
    }

    return { moved: false, ended: false };
  }

  /**
   * Advance momentum coasting by `dtMs` milliseconds.
   * Returns `true` if offset changed.
   */
  stepInertia(dtMs) {
    if (!this.isCoasting) {
      this.velocity = 0;
      return false;
    }
    const dt = Math.max(1, Math.min(100, dtMs));
    const prev = this.offset;
    this.offset = clamp(this.offset + this.velocity * dt, 0, this.maxOffset);

    // Hit an edge -> stop immediately
    if (this.offset <= 0 || this.offset >= this.maxOffset) {
      this.velocity = 0;
    } else {
      const decay = Math.pow(FRICTION_PER_FRAME_60, dt / 16.67);
      this.velocity *= decay;
      if (Math.abs(this.velocity) < MIN_VELOCITY_PX_PER_MS) {
        this.velocity = 0;
      }
    }
    return Math.abs(this.offset - prev) >= 0.25;
  }

  scrollBy(delta) {
    this.velocity = 0;
    const prev = this.offset;
    this.offset = clamp(this.offset + delta, 0, this.maxOffset);
    return this.offset !== prev;
  }

  /** Returns true if the last gesture was a drag (and clears the flag). */
  consumeDragFlag() {
    const dragged = this.wasDragging;
    this.wasDragging = false;
    return dragged;
  }
}
