// The width of an element the plugin draws, for layouts that depend on the
// panel bb gives them rather than on the window.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Measures the element `ref` points at with a `ResizeObserver` and reports its
 * content width in CSS pixels: `undefined` until the first measurement, and
 * always where `ResizeObserver` does not exist. A browser delivers the first
 * measurement before the first paint, so a layout chosen from it does not flash.
 */
export function usePanelWidth<Element extends HTMLElement>(): [
  RefObject<Element | null>,
  number | undefined,
] {
  const ref = useRef<Element | null>(null);
  const [width, setWidth] = useState<number | undefined>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
