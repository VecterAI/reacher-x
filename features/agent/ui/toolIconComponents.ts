import type { ComponentType } from "react";
import {
  ArrowUpDown,
  Brain,
  CheckCircle2,
  CirclePause,
  CircleUserRound,
  ClipboardCheck,
  Folder,
  Globe,
  Link2,
  MessageCircle,
  Paperclip,
  Pencil,
  RefreshCw,
  Route,
  Search,
  Settings,
  Triangle,
  User,
  Users,
  UserSquare2,
} from "lucide-react";
import type { ToolIconKey } from "@/features/agent/lib/toolPresentation";
import {
  DeleteIcon,
  LinkedinIcon,
  TwitterIcon,
} from "@/shared/ui/components/icons";

/** Shared icon map for agent tool trace rows across live and demo chats. */
export const TOOL_ICON_COMPONENTS: Record<
  ToolIconKey,
  ComponentType<{ className?: string }>
> = {
  account: CircleUserRound,
  attachment: Paperclip,
  brain: Brain,
  check: CheckCircle2,
  change: Triangle,
  cognition: Brain,
  delete: DeleteIcon,
  document: Route,
  draft: Route,
  edit: Pencil,
  factCheck: ClipboardCheck,
  folder: Folder,
  forum: MessageCircle,
  framePerson: UserSquare2,
  globe: Globe,
  group: Users,
  link: Link2,
  linkedin: LinkedinIcon,
  pause: CirclePause,
  person: User,
  refresh: RefreshCw,
  search: Search,
  searchActivity: Search,
  settings: Settings,
  swap: ArrowUpDown,
  twitter: TwitterIcon,
};
