import { NextResponse } from "next/server";

import { logError } from "../logger";

export type AgentErrorCode =
  | "UNAUTHORIZED"
  | "AGENT_API_NOT_CONFIGURED"
  | "INVALID_JSON"
  | "VALIDATION_ERROR"
  | "PROJECT_REQUIRED"
  | "PROJECT_NOT_FOUND"
  | "USER_NOT_FOUND"
  | "AMBIGUOUS_USER"
  | "USER_NOT_PROJECT_MEMBER"
  | "SPRINT_NOT_FOUND"
  | "EPIC_NOT_FOUND"
  | "TICKET_NOT_FOUND"
  | "AMBIGUOUS_TICKET"
  | "TASK_NOT_FOUND"
  | "AMBIGUOUS_TASK"
  | "INTERNAL_ERROR";

export class AgentApiError extends Error {
  readonly code: AgentErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: AgentErrorCode,
    message: string,
    status: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AgentApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function agentOk<T>(data: T, status: number = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function agentError(
  code: AgentErrorCode,
  message: string,
  status: number,
  details?: Record<string, unknown>
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    { status }
  );
}

export function handleAgentError(error: unknown, context: string): NextResponse {
  if (error instanceof AgentApiError) {
    return agentError(error.code, error.message, error.status, error.details);
  }

  logError(`Agent API error: ${context}`, error);
  return agentError("INTERNAL_ERROR", "An unexpected error occurred.", 500);
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    throw new AgentApiError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AgentApiError("VALIDATION_ERROR", "Request body must be a JSON object.", 400);
  }

  return body as Record<string, unknown>;
}
