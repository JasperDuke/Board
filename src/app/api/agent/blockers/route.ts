import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError } from "@/lib/agent/errors";
import { getAgentBlockers } from "@/lib/agent/reports";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { searchParams } = new URL(request.url);
      const includeDepsParam = searchParams.get("includeDependencies");
      const includeDependencies =
        includeDepsParam === null
          ? true
          : includeDepsParam.toLowerCase() !== "false";

      const result = await getAgentBlockers({
        project: searchParams.get("project"),
        username: searchParams.get("username") ?? searchParams.get("user"),
        date: searchParams.get("date"),
        from: searchParams.get("from"),
        to: searchParams.get("to"),
        days: searchParams.get("days"),
        includeDependencies,
        limit: searchParams.get("limit"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/blockers");
    }
  });
}
