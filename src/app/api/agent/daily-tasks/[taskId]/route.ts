import { NextRequest } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { updateAgentDailyTaskStatus } from "@/lib/agent/dailyTasks";
import { agentOk, handleAgentError, parseJsonBody } from "@/lib/agent/errors";
import { withRequestContext } from "@/lib/requestContext";

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ taskId: string }> }
) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    try {
      const { taskId } = await ctx.params;
      const body = await parseJsonBody(request);
      const result = await updateAgentDailyTaskStatus(taskId, body);
      return agentOk(result);
    } catch (error) {
      return handleAgentError(error, "PATCH /api/agent/daily-tasks/[taskId]");
    }
  });
}
