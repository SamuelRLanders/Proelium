import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/**
 * Button handlers that run `action` once on press, then repeat (accelerating) while held.
 * Keyboard activation (Enter/Space) runs it once.
 */
export function useHoldRepeat(action: () => void) {
  const actionRef = useRef(action);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    actionRef.current = action;
  }, [action]);

  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  useEffect(() => stop, [stop]);

  const onPointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0) return;
      stop();
      actionRef.current();
      let delay = 380;
      const tick = () => {
        actionRef.current();
        delay = Math.max(35, delay * 0.82);
        timer.current = window.setTimeout(tick, delay);
      };
      timer.current = window.setTimeout(tick, delay);
      window.addEventListener("pointerup", stop, { once: true });
      window.addEventListener("pointercancel", stop, { once: true });
    },
    [stop],
  );

  const onClick = useCallback((e: MouseEvent) => {
    if (e.detail === 0) actionRef.current(); // keyboard "click"; pointer presses are handled above
  }, []);

  return { onPointerDown, onPointerLeave: stop, onClick };
}
