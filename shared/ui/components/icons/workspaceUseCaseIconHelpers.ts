import type { LucideIcon } from "lucide-react";
import {
  FlaskConical,
  Handshake,
  Landmark,
  MessageCircle,
  Mic,
  Sparkles,
  UserSearch,
  Users,
} from "lucide-react";
import type { WorkspaceUseCaseKey } from "@/shared/lib/workspaceUseCases";

export const workspaceUseCaseIcons: Record<WorkspaceUseCaseKey, LucideIcon> = {
  customer_prospecting: Users,
  recruiting: UserSearch,
  partnership_outreach: Handshake,
  investor_outreach: Landmark,
  user_research_recruitment: FlaskConical,
  creator_outreach: Sparkles,
  community_growth: MessageCircle,
  podcast_speaker_sourcing: Mic,
  general_outreach: Users,
};
