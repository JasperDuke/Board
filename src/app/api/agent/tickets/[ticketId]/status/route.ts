import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError, parseJsonBody } from "@/lib/agent/errors";
import { updateAgentTicketStatus } from "@/lib/agent/service";
import { withRequestContext } from "@/lib/requestContext";

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ ticketId: string }> }
) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { ticketId } = await ctx.params;
      const { searchParams } = new URL(request.url);
      const body = await parseJsonBody(request);
      const result = await updateAgentTicketStatus(ticketId, body, {
        project: searchParams.get("project"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "PATCH /api/agent/tickets/[ticketId]/status");
    }
  });
}
