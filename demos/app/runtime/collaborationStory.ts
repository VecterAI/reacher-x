import { handleCollaborationAgentTurn } from "@/features/collaboration/lib/store";
import type { AgentServices } from "./agentServices";

/**
 * Wires workspace sharing, permissions, multi-account rules, group-chat
 * @Agent silence, Viewer Q&A, and draft approvals into `/agent`.
 */
export function registerCollaborationStory(agent: AgentServices) {
  agent.addResponder((request) => {
    const result = handleCollaborationAgentTurn({
      threadId: request.threadId,
      prompt: request.prompt,
    });
    if (!result.handled) {
      return false;
    }
    if (result.reply) {
      agent.append(request.threadId, "assistant", result.reply);
    }
    return true;
  });
}
