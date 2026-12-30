import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { acquireGuestImageReadSlot } from './guest-image-recovery';

type Eligibility = {
  near: boolean;
  visible: boolean;
  change: () => void;
};

// Two observers serve the whole wall, rather than creating an observer for
// each of the hundreds or thousands of cards.
const eligibility = new Map<Element, Eligibility>();
let nearObserver: IntersectionObserver | undefined;
let visibleObserver: IntersectionObserver | undefined;

function observeGuestImage(element: Element, state: Eligibility): () => void {
  if (!nearObserver) {
    const update = (
      entries: IntersectionObserverEntry[],
      key: 'near' | 'visible',
    ) => {
      for (const entry of entries) {
        const item = eligibility.get(entry.target);
        if (!item) continue;
        item[key] = entry.isIntersecting;
        item.change();
      }
    };
    nearObserver = new IntersectionObserver(
      (entries) => update(entries, 'near'),
      { rootMargin: '300px 0px', threshold: 0 },
    );
    visibleObserver = new IntersectionObserver(
      (entries) => update(entries, 'visible'),
      { threshold: 0 },
    );
  }
  eligibility.set(element, state);
  nearObserver.observe(element);
  visibleObserver?.observe(element);
  return () => {
    eligibility.delete(element);
    nearObserver?.unobserve(element);
    visibleObserver?.unobserve(element);
    if (eligibility.size === 0) {
      nearObserver?.disconnect();
      visibleObserver?.disconnect();
      nearObserver = undefined;
      visibleObserver = undefined;
    }
  };
}

// Only the initial guest-wall native image is admitted here. Recovery reads
// have their own bounded body-read lifecycle in the same shared pool.
export function useGuestWallImageAdmission(
  enabled: boolean,
  eager: boolean,
  onTimeout: () => void,
) {
  const [element, setElement] = useState<HTMLImageElement | null>(null);
  const [admitted, setAdmitted] = useState(false);
  const [settled, setSettled] = useState(false);
  const admittedRef = useRef(false);
  const settledRef = useRef(false);
  const eagerRef = useRef(eager);
  const timeoutHandler = useRef(onTimeout);
  const timerRef = useRef<number | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);
  const updateRef = useRef<(() => void) | null>(null);
  const priorityRef = useRef(eager ? 2 : 0);
  const priority = useCallback(() => priorityRef.current, []);

  const complete = useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    releaseRef.current?.();
    releaseRef.current = null;
    setSettled(true);
  }, []);

  useLayoutEffect(() => {
    eagerRef.current = eager;
    timeoutHandler.current = onTimeout;
    updateRef.current?.();
  }, [eager, onTimeout]);

  useEffect(() => {
    if (!enabled || !element || settledRef.current) return;
    let disposed = false;
    let waiting: AbortController | null = null;
    const state: Eligibility = {
      near: false,
      visible: false,
      change: evaluate,
    };
    function evaluate() {
      priorityRef.current = state.visible
        ? 3
        : eagerRef.current || state.near
          ? 2
          : 0;
      if (disposed || admittedRef.current || settledRef.current) return;
      if (!state.near && !state.visible && !eagerRef.current) {
        waiting?.abort();
        waiting = null;
        return;
      }
      if (waiting) return;
      const controller = new AbortController();
      waiting = controller;
      void acquireGuestImageReadSlot(controller.signal, priority)
        .then((release) => {
          if (disposed || controller.signal.aborted) {
            release();
            return;
          }
          waiting = null;
          admittedRef.current = true;
          releaseRef.current = release;
          setAdmitted(true);
          // A hung native request must not keep every later photo waiting.
          timerRef.current = window.setTimeout(() => {
            // Mark the timeout before removing src so a stale error event
            // cannot start a diagnostic retry for this cancelled request.
            timeoutHandler.current();
            settledRef.current = true;
            setSettled(true);
            timerRef.current = null;
            const release = releaseRef.current;
            releaseRef.current = null;
            element!.removeAttribute('src');
            // Give the browser a task boundary to cancel the native request
            // before admitting another stream. Normal load/error never waits.
            if (release) window.setTimeout(release, 32);
          }, 20000);
        })
        .catch(() => {
          if (waiting === controller) waiting = null;
        });
    }
    updateRef.current = evaluate;
    const unobserve = observeGuestImage(element, state);
    evaluate();
    return () => {
      disposed = true;
      waiting?.abort();
      unobserve();
      updateRef.current = null;
      priorityRef.current = 0;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      const release = releaseRef.current;
      releaseRef.current = null;
      if (release) {
        element.removeAttribute('src');
        window.setTimeout(release, 32);
      }
    };
  }, [enabled, element, priority]);

  return {
    setElement,
    admitted: !enabled || admitted,
    settled: !enabled || settled,
    complete,
    priority,
  };
}
