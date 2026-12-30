"use client";

import { useEffect, useMemo, useState } from "react";
import { useAction } from "convex/react";

import { api } from "@/convex/_generated/api";
import type { ProspectExportRequest } from "./useStartProspectExport";

type ReadyCountState = { status: "ready"; count: number; isPartial: boolean };

type CountState =
  | { status: "loading" }
  | ReadyCountState
  /** The count is unknown; exporting can still work. */
  | { status: "error" };

const LOADING: CountState = { status: "loading" };
const COUNT_CACHE_TTL_MS = 30_000;
const COUNT_CACHE_MAX_ENTRIES = 50;

const countCache = new Map<
  string,
  { state: ReadyCountState; cachedAt: number }
>();

function getCachedCount(key: string): ReadyCountState | undefined {
  const entry = countCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.cachedAt > COUNT_CACHE_TTL_MS) {
    countCache.delete(key);
    return undefined;
  }
  return entry.state;
}

function setCachedCount(key: string, state: ReadyCountState): void {
  if (countCache.size >= COUNT_CACHE_MAX_ENTRIES) {
    const oldestKey = countCache.keys().next().value;
    if (oldestKey !== undefined) {
      countCache.delete(oldestKey);
    }
  }
  countCache.set(key, { state, cachedAt: Date.now() });
}

/**
 * How many people an export would hold. Pass `knownCount` when the page
 * already has the number, so nothing is read again. Column choices are
 * excluded from the cache key since they never change the row count.
 */
export function useProspectExportCount(
  request: ProspectExportRequest,
  knownCount: number | undefined
): CountState {
  const countList = useAction(api.prospectExports.countProspectExport);
  const countSearch = useAction(
    api.prospectSearchUnified.countProspectSearchResults
  );
  const requestKey = useMemo(() => {
    const { columns: _columns, ...countArgs } = request;
    return JSON.stringify(countArgs);
  }, [request]);
  const [counted, setCounted] = useState<{ key: string; state: CountState }>({
    key: "",
    state: LOADING,
  });
  const isKnown = knownCount !== undefined;
  const cachedState = isKnown ? undefined : getCachedCount(requestKey);

  useEffect(() => {
    if (isKnown) return;
    const hit = getCachedCount(requestKey);
    if (hit) {
      setCounted({ key: requestKey, state: hit });
      return;
    }
    let cancelled = false;
    const { searchQuery, ...listArgs } = JSON.parse(requestKey) as Omit<
      ProspectExportRequest,
      "columns"
    >;
    const counting = searchQuery
      ? countSearch({ ...listArgs, searchQuery })
      : countList(listArgs);
    counting
      .then((result): CountState => {
        // 0 so far, with rows left to read, says nothing about the list.
        if (result.count === 0 && result.isPartial) {
          return { status: "error" };
        }
        const ready: ReadyCountState = { status: "ready", ...result };
        setCachedCount(requestKey, ready);
        return ready;
      })
      .catch((): CountState => ({ status: "error" }))
      .then((state) => {
        if (!cancelled) setCounted({ key: requestKey, state });
      });
    return () => {
      cancelled = true;
    };
  }, [countList, countSearch, isKnown, requestKey]);

  if (isKnown) {
    return { status: "ready", count: knownCount, isPartial: false };
  }
  if (cachedState) {
    return cachedState;
  }
  return counted.key === requestKey ? counted.state : LOADING;
}
