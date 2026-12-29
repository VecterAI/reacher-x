"use client";

import { useEffect, useState } from "react";
import { useAction } from "convex/react";

import { api } from "@/convex/_generated/api";
import type { ProspectExportRequest } from "./useStartProspectExport";

type CountState =
  | { status: "loading" }
  | { status: "ready"; count: number; isPartial: boolean }
  | { status: "error" };

const LOADING: CountState = { status: "loading" };

/**
 * How many people an export would hold. Pass `knownCount` when the page
 * already has the number, so nothing is read again.
 */
export function useProspectExportCount(
  request: ProspectExportRequest,
  knownCount: number | undefined
): CountState {
  const countList = useAction(api.prospectExports.countProspectExport);
  const countSearch = useAction(
    api.prospectSearchUnified.countProspectSearchResults
  );
  const requestKey = JSON.stringify(request);
  const [counted, setCounted] = useState<{ key: string; state: CountState }>({
    key: "",
    state: LOADING,
  });
  const isKnown = knownCount !== undefined;

  useEffect(() => {
    if (isKnown) return;
    let cancelled = false;
    const { searchQuery, ...listArgs } = JSON.parse(
      requestKey
    ) as ProspectExportRequest;
    const counting = searchQuery
      ? countSearch({ ...listArgs, searchQuery })
      : countList(listArgs);
    counting
      .then((result): CountState => ({ status: "ready", ...result }))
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
  return counted.key === requestKey ? counted.state : LOADING;
}
