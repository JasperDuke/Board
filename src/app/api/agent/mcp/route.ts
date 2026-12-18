import { NextRequest, NextResponse } from "next/server";

import { requireAgentAuth } from "@/lib/agent/auth";
import { handleMcpMessage, type JsonRpcResponse } from "@/lib/agent/mcp";
import { withRequestContext } from "@/lib/requestContext";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return withRequestContext(request, async () => {
    const authError = requireAgentAuth(request);
    if (authError) return authError;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32700,
            message: "Parse error: request body must be valid JSON.",
          },
        },
        { status: 400 }
      );
    }

    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return NextResponse.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: "Invalid Request: batch array must not be empty.",
            },
          },
          { status: 400 }
        );
      }

      const responses = (await Promise.all(payload.map((item) => handleMcpMessage(item)))).filter(
        (res): res is JsonRpcResponse => res !== null
      );

      if (responses.length === 0) {
        return new NextResponse(null, { status: 202 });
      }

      return NextResponse.json(responses, { status: 200 });
    }

    const response = await handleMcpMessage(payload);

    if (response === null) {
      return new NextResponse(null, { status: 202 });
    }

    return NextResponse.json(response, { status: 200 });
  });
}

export async function GET() {
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: "Method Not Allowed. Send MCP JSON-RPC requests via POST.",
      },
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}

export async function DELETE() {
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: "Method Not Allowed. This MCP server is stateless and has no sessions to close.",
      },
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}
