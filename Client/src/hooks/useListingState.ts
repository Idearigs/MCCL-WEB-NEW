import { Fragment, createElement, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/**
 * Listing pages remember what the customer was looking at, so Back from a product page returns
 * them to the same filters, sort, number of products shown and scroll position.
 *
 * Everything is saved per history entry (react-router's location.key) in sessionStorage. Coming
 * back to that entry (browser Back or Forward, or a reload) brings it back; any new visit (a menu
 * link, a breadcrumb, a typed address) starts clean, apart from what its own link asks for
 * (e.g. /rings?availability=live).
 *
 * Use:
 *   - wrap the page's route element in <ListingVisit> (App.tsx), so each visit is its own instance;
 *   - swap useState for useListingState("name", initial) for anything worth keeping;
 *   - skip URL "seed" filters when useListingRestored() is true (the customer may have removed them);
 *   - call useScrollRestore(ready) with ready = the products are on the page.
 */

const PREFIX = "mcc:listing:";
const KEEP = 40; // visits remembered per browser tab

interface Saved { path: string; at: number; state: Record<string, unknown>; y?: number }

const slot = (key: string) => PREFIX + key;

const read = (key: string): Saved | null => {
  try {
    const raw = sessionStorage.getItem(slot(key));
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch { return null; }
};

const prune = () => {
  const all: [string, number][] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i);
    if (!k || !k.startsWith(PREFIX)) continue;
    let at = 0;
    try { at = (JSON.parse(sessionStorage.getItem(k) || "{}") as Saved).at || 0; } catch { /* unreadable: oldest */ }
    all.push([k, at]);
  }
  all.sort((a, b) => b[1] - a[1]).slice(KEEP).forEach(([k]) => sessionStorage.removeItem(k));
};

const write = (key: string, path: string, change: (s: Saved) => void) => {
  try {
    const cur = read(key);
    const s: Saved = cur && cur.path === path ? cur : { path, at: 0, state: {} };
    change(s);
    s.at = Date.now();
    sessionStorage.setItem(slot(key), JSON.stringify(s));
    if (!cur) prune();
  } catch { /* storage full or blocked: the page is simply not remembered */ }
};

// react-router names the first history entry of every page load "default". After a fresh load
// (a typed address, a link from another site) that entry is new, so anything saved under the
// name belongs to an earlier one and must not be restored. A reload or a Back into the site
// keeps it. Nothing from this page load has been saved yet when this module first runs.
try {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (!nav || nav.type === "navigate") sessionStorage.removeItem(slot("default"));
} catch { /* ignore */ }

interface Visit { key: string; path: string; saved: Saved | null }

// This visit's history entry, and what was saved for it when the customer is coming back to it.
const useVisit = (): Visit => {
  const location = useLocation();
  const navType = useNavigationType();
  const [visit] = useState<Visit>(() => {
    const path = location.pathname + location.search;
    const saved = navType === "POP" ? read(location.key) : null;
    return { key: location.key, path, saved: saved && saved.path === path ? saved : null };
  });
  return visit;
};

/** Gives each visit to a listing page its own instance, so it starts from that visit's own saved state. */
export const ListingVisit = ({ children }: { children: ReactNode }) => {
  const { key } = useLocation();
  return createElement(Fragment, { key }, children);
};

/** useState that is remembered for this visit: coming back to it (Back, Forward, reload) starts from the saved value. */
export function useListingState<T>(name: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const visit = useVisit();
  const [value, setValue] = useState<T>(() =>
    visit.saved && Object.prototype.hasOwnProperty.call(visit.saved.state, name)
      ? (visit.saved.state[name] as T)
      : typeof initial === "function" ? (initial as () => T)() : initial);
  useEffect(() => { write(visit.key, visit.path, s => { s.state[name] = value; }); }, [visit, name, value]);
  return [value, setValue];
}

/** True when the customer is coming back to a page they had already set up (so URL seed filters are not re-applied). */
export function useListingRestored(): boolean {
  return !!useVisit().saved;
}

/**
 * Runs `fn` when one of `deps` changes, but not when the page first appears, so a restored value
 * (say, 48 products shown) is not reset by the "a new filter starts again from the top" rule.
 */
export function useChangeEffect(fn: () => void, deps: unknown[]): void {
  const last = useRef(deps);
  useEffect(() => {
    if (deps.length === last.current.length && deps.every((d, i) => Object.is(d, last.current[i]))) return;
    last.current = deps;
    fn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

// Listing answers already fetched in this tab (the promise of the parsed JSON), newest last.
const responses = new Map<string, Promise<any>>();

/**
 * GET a listing's JSON. On a return visit (`reuse`, i.e. useListingRestored()) the answer this tab
 * already has is used again, so the page redraws at once with exactly the products the customer
 * left and the scroll can go straight back; a new visit always asks the server.
 */
export function fetchListingJson<T = any>(url: string, reuse: boolean): Promise<T> {
  const had = responses.get(url);
  if (reuse && had) return had;
  const p = fetch(url).then(r => r.json());
  responses.delete(url);
  responses.set(url, p);
  p.catch(() => { if (responses.get(url) === p) responses.delete(url); });
  if (responses.size > 16) responses.delete(responses.keys().next().value as string);
  return p;
}

const historyKey = () => (window.history.state && window.history.state.key) || "default";
const jump = (y: number) => window.scrollTo({ top: y, left: 0, behavior: "instant" as ScrollBehavior });

/**
 * Keeps the window's scroll position for this visit, and puts it back when the customer returns.
 * `ready` is true once the products are on the page: the position is only restored then, and
 * held for a few frames while late layout settles, unless the customer scrolls first.
 */
export function useScrollRestore(ready: boolean): void {
  const visit = useVisit();
  const target = useRef<number | null>(visit.saved?.y && visit.saved.y > 0 ? visit.saved.y : null);

  // Every visit opens at the top; a returning one moves down once its products are there,
  // unless the customer has started scrolling or typing by then.
  useEffect(() => {
    jump(0);
    if (target.current == null) return;
    const inputs = ["wheel", "touchstart", "keydown", "mousedown"];
    const cancel = () => { target.current = null; stop(); };
    const stop = () => inputs.forEach(e => window.removeEventListener(e, cancel));
    inputs.forEach(e => window.addEventListener(e, cancel, { passive: true }));
    return stop;
  }, []);

  // Remember the position as the customer scrolls: not while a restore is waiting, and not once
  // they have moved on (the new page's own scrolling belongs to its own history entry).
  useEffect(() => {
    let frame = 0;
    let last = -1;
    const save = () => {
      frame = 0;
      if (target.current != null || historyKey() !== visit.key) return;
      const y = Math.round(window.scrollY);
      if (y === last) return;
      last = y;
      write(visit.key, visit.path, s => { s.y = y; });
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(save); };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [visit]);

  useEffect(() => {
    if (!ready || target.current == null) return;
    const y = target.current;
    let frame = 0, tries = 0, held = 0;
    const step = () => {
      if (target.current == null) return; // the customer took over
      tries++;
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (room >= y - 1) {
        if (Math.abs(window.scrollY - y) > 1) jump(y);
        held++;
      }
      // Hold the place for ~10 frames once reached; give up after ~4s if the page never gets that tall.
      if (held >= 10) { target.current = null; return; }
      if (tries > 240) { jump(Math.min(y, Math.max(0, room))); target.current = null; return; }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [ready]);
}
