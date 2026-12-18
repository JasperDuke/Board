import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { createAgentDailyTask, getAgentDailyTasks } from "@/lib/agent/dailyTasks";
import { agentOk, handleAgentError, parseJsonBody } from "@/lib/agent/errors";
import { withRequestContext } from "@/lib/requestContext";

export async function GET(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { searchParams } = new URL(request.url);
      const result = await getAgentDailyTasks({
        username: searchParams.get("username") ?? searchParams.get("user"),
        date: searchParams.get("date"),
        project: searchParams.get("project"),
      });

      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "GET /api/agent/daily-tasks");
    }
  });
}

export async function POST(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const body = await parseJsonBody(request);
      const result = await createAgentDailyTask(body);
      return agentOk(result, 201);
    } catch (error) {
      return handleAgentError(error, "POST /api/agent/daily-tasks");
    }
  });
}
