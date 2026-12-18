import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError } from "@/lib/agent/errors";
import { getAgentSprintDevSummary } from "@/lib/agent/reports";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { searchParams } = new URL(request.url);
      const result = await getAgentSprintDevSummary({
        project: searchParams.get("project"),
        sprint: searchParams.get("sprint"),
        username: searchParams.get("username") ?? searchParams.get("user"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/sprint-dev-summary");
    }
  });
}
