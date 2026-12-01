import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

const REFRESH = "st:refresh";

/**
 * Fetches every list and figure on screen again, quietly: what's showing stays
 * put until the new data arrives, and nothing typed into a form is lost.
 * Resolves when all of it is back.
 *
 * The top bar's refresh button calls this, and so does auto-refresh
 * (lib/autoRefresh.ts) after anything happens in the business.
 */
export async function refreshAll(): Promise<void> {
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent(REFRESH, { detail: pending }));
  await Promise.allSettled(pending);
}

/**
 * For a screen that loads its own data by hand instead of through useApi:
 * `load` runs on every refreshAll(), so it stays current like everything else.
 */
export function useOnRefresh(load: () => unknown) {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const onRefresh = (e: Event) => { (e as CustomEvent<Promise<unknown>[]>).detail.push(Promise.resolve(latest.current())); };
    window.addEventListener(REFRESH, onRefresh);
    return () => window.removeEventListener(REFRESH, onRefresh);
  }, []);
}

/**
 * Tiny fetch-on-mount hook: data, loading, error, and a reload() for after
 * mutations. Re-fetches when the path changes (e.g. branch switch bumps a key),
 * and on refreshAll().
 *
 * A fetch that brings back exactly what's already showing changes nothing: the
 * same `data` object stays in place, so nothing re-renders and no form that
 * starts from this data is reset under someone mid-edit. That is what makes it
 * safe to refresh everything in the background all the time.
 */
export function useApi<T = any>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [error, setError] = useState<string>("");
  const seq = useRef(0);
  const shown = useRef<string>("");

  const fetchIt = useCallback(async (quiet: boolean) => {
    if (!path) return;
    const mySeq = ++seq.current;
    if (!quiet) setLoading(true);
    try {
      const result = await api<T>(path);
      if (mySeq === seq.current) {
        setError("");
        const json = JSON.stringify(result);
        if (json !== shown.current) { shown.current = json; setData(result); }
      }
    } catch (err: any) {
      // A background refresh that fails (a blip in the connection) must not replace good data with an error.
      if (mySeq === seq.current && !(quiet && shown.current)) setError(err.message || "Failed to load");
    } finally {
      if (mySeq === seq.current) setLoading(false);
    }
  }, [path, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(() => fetchIt(false), [fetchIt]);

  useEffect(() => {
    load();
  }, [load]);

  // Refresh (the button, or auto-refresh): fetch again in the background, keeping what's shown.
  useEffect(() => {
    const onRefresh = (e: Event) => { (e as CustomEvent<Promise<unknown>[]>).detail.push(fetchIt(true)); };
    window.addEventListener(REFRESH, onRefresh);
    return () => window.removeEventListener(REFRESH, onRefresh);
  }, [fetchIt]);

  return { data, loading, error, reload: load };
}
