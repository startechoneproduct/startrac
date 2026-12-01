import { api } from "./api";
import { refreshAll } from "./useApi";

/**
 * Auto-refresh: every screen stays current without anyone pressing refresh.
 *
 * Three things make the app refetch everything on screen, quietly (see
 * refreshAll in useApi.ts):
 *
 *   1. YOUR OWN ACTION. api() announces every successful write ("st:changed"),
 *      whichever business or screen made it, so a sale, a stock-in or an
 *      enrolment updates the dashboard, the lists and the alerts at once. No
 *      screen has to remember to reload.
 *   2. SOMEONE ELSE'S ACTION. Every few seconds, while the tab is in view, we
 *      ask the server one cheap question — "when did anything last change in
 *      this business?" (GET /api/changes) — and refetch only if the answer has
 *      moved. A sale on the till shows up on the manager's phone; a customer's
 *      online order appears on its own.
 *   3. COMING BACK. A tab that was hidden, or offline, catches up the moment
 *      it is visible or connected again.
 *
 * Refetching is safe to do this often because a fetch that returns what is
 * already showing changes nothing (useApi), so nothing flickers and nothing
 * typed into a form is lost.
 */
const POLL_MS = 10_000;     // how often a visible tab asks "has anything changed?"
const DEBOUNCE_MS = 350;    // a burst of actions (a sale touches several records) becomes one refresh
const MIN_GAP_MS = 2_000;   // never refresh more often than this, whatever is happening

/** Tells auto-refresh that something changed (api() does this after every successful write). */
export const CHANGED = "st:changed";

let seen: string | null | undefined; // the marker we last refreshed to; undefined until the first read
let running = false;
let again = false;
let lastRun = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

async function readMarker(): Promise<string | null> {
  try {
    return (await api<{ at: string | null }>("/changes")).at;
  } catch {
    return seen ?? null; // offline or a blip: treat as "no news"
  }
}

async function refreshNow() {
  if (running) { again = true; return; }
  running = true;
  try {
    // Read the marker BEFORE fetching, so a change that lands while we fetch
    // is still ahead of what we recorded and gets picked up on the next look.
    const at = await readMarker();
    await refreshAll();
    seen = at;
    lastRun = Date.now();
  } finally {
    running = false;
    if (again) { again = false; schedule(); }
  }
}

function schedule() {
  clearTimeout(timer);
  const wait = Math.max(DEBOUNCE_MS, MIN_GAP_MS - (Date.now() - lastRun));
  timer = setTimeout(refreshNow, wait);
}

async function look() {
  if (document.hidden || running) return;
  const at = await readMarker();
  if (seen === undefined) { seen = at; return; } // the first look is just the baseline
  if (at !== seen) schedule();                   // someone, maybe on another device, did something
}

/** Starts auto-refresh for the signed-in app; returns a function that stops it. */
export function startAutoRefresh(): () => void {
  seen = undefined;
  const onOwnAction = () => schedule();
  const onVisible = () => { if (!document.hidden) look(); };
  const onOnline = () => schedule();
  window.addEventListener(CHANGED, onOwnAction);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);
  const poll = setInterval(look, POLL_MS);
  look();
  return () => {
    window.removeEventListener(CHANGED, onOwnAction);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
    clearInterval(poll);
    clearTimeout(timer);
  };
}
