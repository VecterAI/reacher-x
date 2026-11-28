"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import { BaseComposer } from "./BaseComposer";
import {
  DM_COMPOSER_CONTENT_EDITABLE_CLASS,
  DM_COMPOSER_PLACEHOLDER_CLASS,
} from "../dmComposerClasses";

export type DmComposerProps = ComponentProps<typeof BaseComposer> & {
  /** Optional compact top hairline strip integrated inside the composer frame. */
  headerSlot?: ReactNode;
};

/** Keep the DM editor's appearance identical across live and local adapters. */
export function DmComposer({
  headerSlot,
  className,
  ...props
}: DmComposerProps) {
  const composer = (
    <BaseComposer
      placeholder="Type here."
      characterCountMode="raw"
      submitButtonText="Send"
      submitButtonVariant="icon"
      submitOnEnter
      submitMode="optimistic"
      toolbarPlacement="bottom"
      showIdentityHeader={false}
      showMediaDescription={false}
      showMediaUpload
      toolbarConfig={{
        showBold: false,
        showItalic: false,
        showEmoji: true,
        showMedia: true,
      }}
      showAvatar={false}
      editorAreaClassName="min-h-10 text-sm"
      contentEditableClassName={DM_COMPOSER_CONTENT_EDITABLE_CLASS}
      composerPlaceholderClassName={DM_COMPOSER_PLACEHOLDER_CLASS}
      className={
        headerSlot
          ? cn("rounded-none border-0 p-2", className)
          : cn("rounded-xl border p-2", className)
      }
      {...props}
    />
  );

  if (!headerSlot) {
    return composer;
  }

  return (
    <div className="bg-background border-border overflow-hidden rounded-xl border">
      <div className="border-border border-b px-1.5 py-1">{headerSlot}</div>
      {composer}
    </div>
  );
}

export function DmComposerFrame({ children }: { children: ReactNode }) {
  return (
    <div className="bg-background shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-xl">
      {children}
    </div>
  );
}
