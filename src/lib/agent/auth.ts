import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";

import { agentError } from "./errors";

const AGENT_API_KEY_ENV = "AGENT_API_KEY";

const extractApiKey = (request: NextRequest): string | null => {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  const headerKey = request.headers.get("x-api-key")?.trim();
  if (headerKey) {
    return headerKey;
  }

  return null;
};

const safeEquals = (provided: string, expected: string): boolean => {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
};

export const requireAgentAuth = (request: NextRequest): NextResponse | null => {
  const configuredKey = process.env[AGENT_API_KEY_ENV]?.trim();

  if (!configuredKey) {
    return agentError(
      "AGENT_API_NOT_CONFIGURED",
      "Agent API is not configured. Set AGENT_API_KEY in the server environment.",
      503
    );
  }

  const providedKey = extractApiKey(request);

  if (!providedKey) {
    return agentError(
      "UNAUTHORIZED",
      "Missing API key. Provide it via Authorization: Bearer <key> or x-api-key header.",
      401
    );
  }

  if (!safeEquals(providedKey, configuredKey)) {
    return agentError("UNAUTHORIZED", "Invalid API key.", 401);
  }

  return null;
};
