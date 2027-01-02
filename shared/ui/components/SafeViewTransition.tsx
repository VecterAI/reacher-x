"use client";

import * as React from "react";

/**
 * Runtime-safe wrapper around React 19.3's `<ViewTransition>`.
 * Next.js 16 App Router bundles React canary with `ViewTransition`, while unit
 * test environments (Vitest) run the stable React package where it is absent.
 */
export function SafeViewTransition(props: React.ViewTransitionProps) {
  const ViewTransitionComponent = React.ViewTransition;
  if (!ViewTransitionComponent) {
    return <>{props.children}</>;
  }
  return <ViewTransitionComponent {...props} />;
}

/**
 * Runs a state update inside `React.startTransition` tagged with a transition
 * type when the runtime supports `React.addTransitionType`.
 */
export function startLayoutTransition(type: string, update: () => void) {
  React.startTransition(() => {
    if (typeof React.addTransitionType === "function") {
      React.addTransitionType(type);
    }
    update();
  });
}
