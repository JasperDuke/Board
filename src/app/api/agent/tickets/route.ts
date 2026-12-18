import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError, parseJsonBody } from "@/lib/agent/errors";
import { createAgentTicket, listAgentTickets } from "@/lib/agent/service";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { searchParams } = new URL(request.url);
      const result = await listAgentTickets({
        username: searchParams.get("username") ?? searchParams.get("user"),
        role: searchParams.get("role"),
        reporter: searchParams.get("reporter"),
        assignee: searchParams.get("assignee"),
        secondaryAssignee: searchParams.get("secondaryAssignee"),
        status: searchParams.get("status"),
        excludeStatus: searchParams.get("excludeStatus"),
        type: searchParams.get("type"),
        priority: searchParams.get("priority"),
        project: searchParams.get("project"),
        sprint: searchParams.get("sprint"),
        search: searchParams.get("search"),
        limit: searchParams.get("limit"),
        offset: searchParams.get("offset"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/tickets");
    }
  });
}

export async function POST(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const body = await parseJsonBody(request);
      const result = await createAgentTicket(body);
      return agentOk(result, 201);
    } catch (error) {
      return handleAgentError(error, "POST /api/agent/tickets");
    }
  });
}
