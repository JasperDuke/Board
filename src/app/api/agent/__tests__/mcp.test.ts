import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentApiError } from "@/lib/agent/errors";

const mockListAgentUsers = vi.fn();
const mockCreateAgentTicket = vi.fn();
const mockListAgentTickets = vi.fn();
const mockGetAgentTicket = vi.fn();
const mockUpdateAgentTicketStatus = vi.fn();
const mockGetAgentDailyTasks = vi.fn();
const mockCreateAgentDailyTask = vi.fn();
const mockUpdateAgentDailyTaskStatus = vi.fn();
const mockGetAgentSprintOverview = vi.fn();
const mockListAgentSprints = vi.fn();
const mockGetAgentBlockers = vi.fn();
const mockGetAgentSprintDevSummary = vi.fn();

vi.mock("@/lib/agent/service", () => ({
  __esModule: true,
  listAgentUsers: (...args: unknown[]) => mockListAgentUsers(...args),
  createAgentTicket: (...args: unknown[]) => mockCreateAgentTicket(...args),
  listAgentTickets: (...args: unknown[]) => mockListAgentTickets(...args),
  getAgentTicket: (...args: unknown[]) => mockGetAgentTicket(...args),
  updateAgentTicketStatus: (...args: unknown[]) => mockUpdateAgentTicketStatus(...args),
}));

vi.mock("@/lib/agent/dailyTasks", () => ({
  __esModule: true,
  getAgentDailyTasks: (...args: unknown[]) => mockGetAgentDailyTasks(...args),
  createAgentDailyTask: (...args: unknown[]) => mockCreateAgentDailyTask(...args),
  updateAgentDailyTaskStatus: (...args: unknown[]) => mockUpdateAgentDailyTaskStatus(...args),
}));

vi.mock("@/lib/agent/sprints", () => ({
  __esModule: true,
  getAgentSprintOverview: (...args: unknown[]) => mockGetAgentSprintOverview(...args),
  listAgentSprints: (...args: unknown[]) => mockListAgentSprints(...args),
}));

vi.mock("@/lib/agent/reports", () => ({
  __esModule: true,
  getAgentBlockers: (...args: unknown[]) => mockGetAgentBlockers(...args),
  getAgentSprintDevSummary: (...args: unknown[]) => mockGetAgentSprintDevSummary(...args),
}));

const TEST_API_KEY = "test-mcp-secret";

const postMcp = async (body: unknown, auth: boolean = true) => {
  const { POST } = await import("../mcp/route");
  const headers = new Headers({ "content-type": "application/json" });
  if (auth) {
    headers.set("authorization", `Bearer ${TEST_API_KEY}`);
  }
  const req = new NextRequest("http://localhost:3000/api/agent/mcp", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return POST(req);
};

describe("MCP endpoint (/api/agent/mcp)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AGENT_API_KEY = TEST_API_KEY;
  });

  afterEach(() => {
    delete process.env.AGENT_API_KEY;
  });

  it("rejects unauthorized requests with 401", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 1, method: "initialize" }, false);
    expect(res.status).toBe(401);
  });

  it("handles initialize and echoes supported protocol version", async () => {
    const res = await postMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "bboard-agent-mcp", version: "1.0.0" },
      },
    });
  });

  it("returns 202 for notifications", async () => {
    const res = await postMcp({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(res.status).toBe(202);
  });

  it("lists all 12 tools via tools/list", async () => {
    const res = await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(res.status).toBe(200);
    const data = await res.json();
    const names = data.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual([
      "list_users",
      "create_ticket",
      "list_tickets",
      "get_ticket",
      "update_ticket_status",
      "get_daily_tasks",
      "create_daily_task",
      "update_daily_task_status",
      "get_sprint_overview",
      "list_sprints",
      "get_blockers",
      "get_sprint_dev_summary",
    ]);
  });

  it("dispatches tools/call for list_users", async () => {
    mockListAgentUsers.mockResolvedValue({
      users: [{ id: "u1", name: "Jordan", email: "j@example.com", role: "DEV" }],
      total: 1,
    });

    const res = await postMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_users", arguments: { project: "AP" } },
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.result.isError).toBe(false);
    expect(JSON.parse(data.result.content[0].text).total).toBe(1);
    expect(mockListAgentUsers).toHaveBeenCalledWith({ project: "AP", search: null });
  });

  it("dispatches tools/call for create_ticket, list_tickets, get_ticket, update_ticket_status", async () => {
    mockCreateAgentTicket.mockResolvedValue({ ticket: { id: "t1", key: "A-1" } });
    mockListAgentTickets.mockResolvedValue({ tickets: [], total: 0, limit: 10, offset: 0 });
    mockGetAgentTicket.mockResolvedValue({ ticket: { id: "t1", key: "A-1" } });
    mockUpdateAgentTicketStatus.mockResolvedValue({
      ticket: { id: "t1", key: "A-1" },
      previousStatus: "TODO",
      status: "IN_REVIEW",
      changed: true,
    });

    const res = await postMcp([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_ticket", arguments: { title: "Bug", reporter: "Jordan" } },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_tickets", arguments: { username: "Jordan", limit: 10 } },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_ticket", arguments: { ticketId: "A-1" } },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "update_ticket_status",
          arguments: { ticketId: "A-1", status: "IN_REVIEW" },
        },
      },
    ]);

    expect(res.status).toBe(200);
    const batch = await res.json();
    expect(batch).toHaveLength(4);
    expect(mockCreateAgentTicket).toHaveBeenCalledWith({ title: "Bug", reporter: "Jordan" });
    expect(mockListAgentTickets).toHaveBeenCalledWith(
      expect.objectContaining({ username: "Jordan", limit: "10" })
    );
    expect(mockGetAgentTicket).toHaveBeenCalledWith("A-1", { project: null });
    expect(mockUpdateAgentTicketStatus).toHaveBeenCalledWith(
      "A-1",
      { ticketId: "A-1", status: "IN_REVIEW" },
      { project: null }
    );
  });

  it("returns isError: true when a tool throws AgentApiError", async () => {
    mockGetAgentTicket.mockRejectedValue(
      new AgentApiError("TICKET_NOT_FOUND", 'Ticket "A-999" was not found.', 404)
    );

    const res = await postMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_ticket", arguments: { ticketId: "A-999" } },
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.result.isError).toBe(true);
    expect(JSON.parse(data.result.content[0].text)).toEqual({
      error: { code: "TICKET_NOT_FOUND", message: 'Ticket "A-999" was not found.' },
    });
  });

  it("returns -32602 for unknown tool and -32601 for unknown method", async () => {
    const unknownTool = await (
      await postMcp({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "delete_everything" },
      })
    ).json();
    expect(unknownTool.error.code).toBe(-32602);

    const unknownMethod = await (
      await postMcp({ jsonrpc: "2.0", id: 7, method: "resources/list" })
    ).json();
    expect(unknownMethod.error.code).toBe(-32601);
  });

  it("returns 400 with -32700 on invalid JSON and 405 on GET/DELETE", async () => {
    const badJson = await postMcp("{not-json");
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error.code).toBe(-32700);

    const { GET, DELETE } = await import("../mcp/route");
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
  });

  it("dispatches tools/call for daily task tools", async () => {
    mockGetAgentDailyTasks.mockResolvedValue({ date: "2026-12-18", tasks: [] });
    mockCreateAgentDailyTask.mockResolvedValue({
      date: "2026-12-19",
      task: { id: "dt-1", text: "Deploy", done: false },
    });
    mockUpdateAgentDailyTaskStatus.mockResolvedValue({
      date: "2026-12-18",
      task: { id: "dt-1", text: "Deploy", done: true },
      done: true,
      changed: true,
    });

    const res = await postMcp([
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "get_daily_tasks", arguments: { username: "Jordan", date: "today" } },
      },
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "create_daily_task",
          arguments: { username: "Jordan", text: "Deploy", date: "2026-12-19" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "update_daily_task_status",
          arguments: { username: "Jordan", taskId: "dt-1", done: true },
        },
      },
    ]);

    expect(res.status).toBe(200);
    expect(mockGetAgentDailyTasks).toHaveBeenCalledWith({
      username: "Jordan",
      date: "today",
      project: null,
    });
    expect(mockCreateAgentDailyTask).toHaveBeenCalledWith({
      username: "Jordan",
      text: "Deploy",
      date: "2026-12-19",
    });
    expect(mockUpdateAgentDailyTaskStatus).toHaveBeenCalledWith("dt-1", {
      username: "Jordan",
      taskId: "dt-1",
      done: true,
    });
  });

  it("dispatches tools/call for sprint tools", async () => {
    mockGetAgentSprintOverview.mockResolvedValue({ sprint: { name: "Sprint 36" } });
    mockListAgentSprints.mockResolvedValue({ sprints: [], total: 0 });

    const res = await postMcp([
      {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "get_sprint_overview", arguments: { project: "AP" } },
      },
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "list_sprints", arguments: { status: "ACTIVE" } },
      },
    ]);

    expect(res.status).toBe(200);
    expect(mockGetAgentSprintOverview).toHaveBeenCalledWith({ project: "AP", sprint: null });
    expect(mockListAgentSprints).toHaveBeenCalledWith({ project: null, status: "ACTIVE" });
  });

  it("dispatches tools/call for report tools", async () => {
    mockGetAgentBlockers.mockResolvedValue({ total: 1, blockers: [] });
    mockGetAgentSprintDevSummary.mockResolvedValue({ developers: [] });

    const res = await postMcp([
      {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: {
          name: "get_blockers",
          arguments: { project: "Atenxion", days: 14, includeDependencies: false },
        },
      },
      {
        jsonrpc: "2.0",
        id: 31,
        method: "tools/call",
        params: { name: "get_sprint_dev_summary", arguments: { sprint: "Sprint 36" } },
      },
    ]);

    expect(res.status).toBe(200);
    expect(mockGetAgentBlockers).toHaveBeenCalledWith(
      expect.objectContaining({
        project: "Atenxion",
        days: "14",
        includeDependencies: false,
      })
    );
    expect(mockGetAgentSprintDevSummary).toHaveBeenCalledWith({
      project: null,
      sprint: "Sprint 36",
      username: null,
    });
  });
});
