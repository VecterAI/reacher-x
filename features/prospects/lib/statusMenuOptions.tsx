import type { ReactNode } from "react";
import type { Doc } from "@/convex/_generated/dataModel";
import {
  getWorkspaceStageActionLabel,
  type WorkspaceUseCaseKey,
} from "@/shared/lib/workspaceUseCases";
import {
  Archive,
  MessageSquareCheck,
  MessagesSquare,
  UserCheck,
  UserSquare2,
} from "lucide-react";

export type ProspectStatus = Doc<"prospects">["status"];

export type ProspectStatusMenuOption = {
  value: ProspectStatus;
  label: string;
  icon: ReactNode;
};

export const PROSPECT_STATUS_MENU_VALUES = [
  "new",
  "contacted",
  "in_progress",
  "converted",
] as const satisfies readonly ProspectStatus[];

const PROSPECT_STATUS_ICONS: Record<ProspectStatus, ReactNode> = {
  new: <UserSquare2 className="size-4" />,
  contacted: <MessageSquareCheck className="size-4" />,
  in_progress: <MessagesSquare className="size-4" />,
  converted: <UserCheck className="size-4" />,
  archived: <Archive className="size-4" />,
};

export function getProspectStatusMenuOptions(
  useCaseKey: WorkspaceUseCaseKey
): ProspectStatusMenuOption[] {
  return PROSPECT_STATUS_MENU_VALUES.map((value) => ({
    value,
    label: getWorkspaceStageActionLabel(useCaseKey, value),
    icon: PROSPECT_STATUS_ICONS[value],
  }));
}
