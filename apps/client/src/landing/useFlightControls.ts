import { useEffect, useRef, type RefObject } from "react";

export interface FlightInput {
  /** Movement gathered since the last frame; the scene consumes and resets it. */
  dragX: number;
  dragY: number;
  wheel: number;
  pinch: number;
  keys: Set<string>;
  /** Mouse position from -1 to 1, for camera tilt. */
  tiltX: number;
  tiltY: number;
  /** True if the last press moved far enough to be a drag, so it is not a click. */
  dragged: boolean;
}

const DRAG_THRESHOLD = 6;
const FLIGHT_KEYS = new Set(["arrowup", "arrowdown", "arrowleft", "arrowright", "w", "a", "s", "d"]);

export function useFlightControls(target: RefObject<HTMLElement>, enabled: boolean): FlightInput {
  const input = useRef<FlightInput>({
    dragX: 0,
    dragY: 0,
    wheel: 0,
    pinch: 0,
    keys: new Set(),
    tiltX: 0,
    tiltY: 0,
    dragged: false,
  }).current;

  useEffect(() => {
    const element = target.current;
    if (!element || !enabled) return;

    const pointers = new Map<number, { x: number; y: number }>();
    let travelled = 0;

    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };

    const onDown = (e: PointerEvent) => {
      if (pointers.size === 0) {
        travelled = 0;
        input.dragged = false;
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size > 1) input.dragged = true;
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        input.tiltX = (e.clientX / window.innerWidth) * 2 - 1;
        input.tiltY = (e.clientY / window.innerHeight) * 2 - 1;
      }
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      const before = pointers.size === 2 ? spread() : 0;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        input.pinch += spread() - before;
        return;
      }
      travelled += Math.hypot(dx, dy);
      if (travelled > DRAG_THRESHOLD) input.dragged = true;
      if (input.dragged) {
        input.dragX += dx;
        input.dragY += dy;
      }
    };

    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : 1; // lines or pixels
      input.wheel += Math.max(-200, Math.min(200, e.deltaY * unit));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (!FLIGHT_KEYS.has(key) || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      input.keys.add(key);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      input.keys.delete(e.key.toLowerCase());
    };
    const release = () => {
      input.keys.clear();
      pointers.clear();
    };

    element.addEventListener("pointerdown", onDown);
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    return () => {
      release();
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
    };
  }, [target, enabled, input]);

  return input;
}
