import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { agentOk, handleAgentError } from "@/lib/agent/errors";
import { listAgentSprints } from "@/lib/agent/sprints";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { searchParams } = new URL(request.url);
      const result = await listAgentSprints({
        project: searchParams.get("project"),
        status: searchParams.get("status"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/sprints");
    }
  });
}
