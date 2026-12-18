import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError } from "@/lib/agent/errors";
import { getAgentTicket } from "@/lib/agent/service";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(
  request: NextRequest,
  ctx: { params: Promise<{ ticketId: string }> }
) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { ticketId } = await ctx.params;
      const { searchParams } = new URL(request.url);
      const result = await getAgentTicket(ticketId, {
        project: searchParams.get("project"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/tickets/[ticketId]");
    }
  });
}
