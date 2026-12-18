import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AuditActorType,
  AuditEntityType,
  IssueHistoryField,
  IssuePriority,
  IssueStatus,
  IssueType,
  Role,
} from "@/lib/prismaEnums";

const mockPrisma = {
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  projectMember: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  sprint: { findFirst: vi.fn() },
  epic: { findFirst: vi.fn() },
  issue: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  issueHistory: { create: vi.fn() },
  $transaction: vi.fn(),
};

const mockSafeLogAudit = vi.fn();
const mockGetNextIssueKey = vi.fn();
const mockIsUniqueIssueKeyConflict = vi.fn();
const mockGetNextIssuePosition = vi.fn();
const mockSendAssigneeNotification = vi.fn();
const mockLogError = vi.fn();

vi.mock("@/lib/db", () => ({
  __esModule: true,
  default: mockPrisma,
  prisma: mockPrisma,
}));

vi.mock("@/lib/auditLogger", () => ({
  __esModule: true,
  safeLogAudit: (...args: unknown[]) => mockSafeLogAudit(...args),
}));

vi.mock("@/lib/issueKey", () => ({
  __esModule: true,
  getNextIssueKey: (...args: unknown[]) => mockGetNextIssueKey(...args),
  isUniqueIssueKeyConflict: (...args: unknown[]) => mockIsUniqueIssueKeyConflict(...args),
}));

vi.mock("@/lib/issuePosition", () => ({
  __esModule: true,
  getNextIssuePosition: (...args: unknown[]) => mockGetNextIssuePosition(...args),
}));

vi.mock("@/lib/issueNotifications", () => ({
  __esModule: true,
  sendAssigneeNotification: (...args: unknown[]) => mockSendAssigneeNotification(...args),
}));

vi.mock("@/lib/logger", () => ({
  __esModule: true,
  logError: (...args: unknown[]) => mockLogError(...args),
}));

const TEST_API_KEY = "test-agent-secret-key-123";

const makeRequest = (
  url: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    auth?: "bearer" | "header" | "none";
  } = {}
) => {
  const { method = "GET", body, headers = {}, auth = "bearer" } = options;
  const reqHeaders = new Headers(headers);

  if (auth === "bearer") {
    reqHeaders.set("authorization", `Bearer ${TEST_API_KEY}`);
  } else if (auth === "header") {
    reqHeaders.set("x-api-key", TEST_API_KEY);
  }

  if (body !== undefined) {
    reqHeaders.set("content-type", "application/json");
  }

  return new NextRequest(url, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
};

const sampleProject = {
  id: "proj-1",
  key: "AP",
  name: "Atenxion Project",
  settings: null,
};

const sampleUserJordan = {
  id: "user-1",
  name: "Hein Htet Aung (Jordan)",
  email: "jordan@example.com",
};

const sampleUserAlex = {
  id: "user-2",
  name: "Alex Chen",
  email: "alex@example.com",
};

const sampleUserSam = {
  id: "user-3",
  name: "Sam Lee",
  email: "sam@example.com",
};

const sampleIssueRecord = {
  id: "issue-1",
  projectId: "proj-1",
  key: "A-629",
  title: "Voice cannot call tools",
  description: "Steps to reproduce...",
  type: IssueType.BUG,
  status: IssueStatus.TODO,
  priority: IssuePriority.HIGH,
  storyPoints: 3,
  reporterId: "user-1",
  assigneeId: "user-2",
  secondaryAssigneeId: "user-3",
  sprintId: "sprint-36",
  epicId: null,
  project: { id: "proj-1", key: "AP", name: "Atenxion Project" },
  sprint: { id: "sprint-36", name: "Sprint 36", status: "ACTIVE" },
  epic: null,
  reporter: sampleUserJordan,
  assignee: sampleUserAlex,
  secondaryAssignee: sampleUserSam,
  createdAt: new Date("2026-11-17T06:00:00.000Z"),
  updatedAt: new Date("2026-11-17T06:24:48.000Z"),
};

describe("Agent API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AGENT_API_KEY = TEST_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;

    mockIsUniqueIssueKeyConflict.mockReturnValue(false);
    mockPrisma.$transaction.mockImplementation(async (cb: any) =>
      cb({
        issue: mockPrisma.issue,
        issueHistory: mockPrisma.issueHistory,
      })
    );
  });

  afterEach(() => {
    delete process.env.AGENT_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;
  });

  describe("authentication", () => {
    it("returns 503 when AGENT_API_KEY is not configured", async () => {
      delete process.env.AGENT_API_KEY;
      const { GET } = await import("../users/route");

      const res = await GET(makeRequest("http://localhost:3000/api/agent/users"));
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.error.code).toBe("AGENT_API_NOT_CONFIGURED");
    });

    it("returns 401 when API key is missing", async () => {
      const { GET } = await import("../users/route");

      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/users", { auth: "none" })
      );
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error.code).toBe("UNAUTHORIZED");
    });

    it("returns 401 when API key is invalid", async () => {
      const { GET } = await import("../users/route");

      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/users", {
          auth: "none",
          headers: { authorization: "Bearer wrong-key" },
        })
      );
      expect(res.status).toBe(401);
    });

    it("accepts x-api-key header", async () => {
      mockPrisma.user.findMany.mockResolvedValue([]);
      const { GET } = await import("../users/route");

      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/users", { auth: "header" })
      );
      expect(res.status).toBe(200);
    });
  });

  describe("GET /api/agent/users", () => {
    it("returns all users with safe fields when no project is specified", async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        { ...sampleUserJordan, role: Role.DEV },
        { ...sampleUserAlex, role: Role.QA },
      ]);
      const { GET } = await import("../users/route");

      const res = await GET(makeRequest("http://localhost:3000/api/agent/users"));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({
        users: [
          { ...sampleUserJordan, role: Role.DEV },
          { ...sampleUserAlex, role: Role.QA },
        ],
        total: 2,
      });
    });

    it("returns project members with projectRole when project is specified", async () => {
      mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
      mockPrisma.projectMember.findMany.mockResolvedValue([
        { role: Role.PO, user: { ...sampleUserJordan, role: Role.DEV } },
      ]);
      const { GET } = await import("../users/route");

      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/users?project=AP&search=jordan")
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({
        users: [{ ...sampleUserJordan, role: Role.DEV, projectRole: Role.PO }],
        total: 1,
      });
    });
  });

  describe("POST /api/agent/tickets", () => {
    it("creates a ticket with reporter, assignee, secondaryAssignee, and sprint", async () => {
      mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
      mockPrisma.user.findMany
        .mockResolvedValueOnce([sampleUserJordan]) // reporter exact
        .mockResolvedValueOnce([sampleUserAlex]) // assignee exact
        .mockResolvedValueOnce([sampleUserSam]); // secondaryAssignee exact
      mockPrisma.sprint.findFirst.mockResolvedValue({
        id: "sprint-36",
        name: "Sprint 36",
        status: "ACTIVE",
      });
      mockGetNextIssuePosition.mockResolvedValue(5);
      mockGetNextIssueKey.mockResolvedValue("A-629");
      mockPrisma.issue.create.mockResolvedValue(sampleIssueRecord);

      const { POST } = await import("../tickets/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/tickets", {
          method: "POST",
          body: {
            project: "AP",
            title: "Voice cannot call tools",
            description: "Steps to reproduce...",
            type: "bug",
            priority: "high",
            reporter: "jordan@example.com",
            assignee: "Alex Chen",
            secondaryAssignee: "user-3",
            sprint: "Sprint 36",
            storyPoints: 3,
          },
        })
      );

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.ticket).toMatchObject({
        id: "issue-1",
        key: "A-629",
        type: IssueType.BUG,
        status: IssueStatus.TODO,
        priority: IssuePriority.HIGH,
        reporter: sampleUserJordan,
        assignee: sampleUserAlex,
        secondaryAssignee: sampleUserSam,
      });
      expect(mockPrisma.issue.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            projectId: "proj-1",
            key: "A-629",
            reporterId: "user-1",
            assigneeId: "user-2",
            secondaryAssigneeId: "user-3",
            sprintId: "sprint-36",
            position: 5,
          }),
        })
      );
      expect(mockSafeLogAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: AuditActorType.AI,
          entityType: AuditEntityType.ISSUE,
          action: "ISSUE_CREATED",
        })
      );
      expect(mockSendAssigneeNotification).toHaveBeenCalledTimes(1);
    });

    it("returns 400 when title is missing", async () => {
      const { POST } = await import("../tickets/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/tickets", {
          method: "POST",
          body: { project: "AP" },
        })
      );

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when assignee is not a member of the project", async () => {
      mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
      mockPrisma.user.findMany
        .mockResolvedValueOnce([]) // member exact
        .mockResolvedValueOnce([]) // member contains
        .mockResolvedValueOnce([sampleUserAlex]); // global exact

      const { POST } = await import("../tickets/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/tickets", {
          method: "POST",
          body: {
            project: "AP",
            title: "Test ticket",
            assignee: "alex@example.com",
          },
        })
      );

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.code).toBe("USER_NOT_PROJECT_MEMBER");
    });

    it("uses single active project when project is omitted", async () => {
      mockPrisma.project.findMany.mockResolvedValue([sampleProject]);
      mockGetNextIssueKey.mockResolvedValue("A-630");
      mockPrisma.issue.create.mockResolvedValue({
        ...sampleIssueRecord,
        key: "A-630",
        type: IssueType.TASK,
        reporter: null,
        assignee: null,
        secondaryAssignee: null,
        sprint: null,
      });

      const { POST } = await import("../tickets/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/tickets", {
          method: "POST",
          body: { title: "Quick task" },
        })
      );

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.ticket.key).toBe("A-630");
      expect(data.ticket.type).toBe(IssueType.TASK);
    });
  });

  describe("GET /api/agent/tickets/[ticketId]", () => {
    it("gets a ticket by key", async () => {
      mockPrisma.issue.findUnique.mockResolvedValue(null);
      mockPrisma.issue.findMany.mockResolvedValue([sampleIssueRecord]);

      const { GET } = await import("../tickets/[ticketId]/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/tickets/A-629"),
        { params: Promise.resolve({ ticketId: "A-629" }) }
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.ticket.key).toBe("A-629");
      expect(data.ticket.assignee).toEqual(sampleUserAlex);
    });

    it("returns 404 when ticket is not found", async () => {
      mockPrisma.issue.findUnique.mockResolvedValue(null);
      mockPrisma.issue.findMany.mockResolvedValue([]);

      const { GET } = await import("../tickets/[ticketId]/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/tickets/A-9999"),
        { params: Promise.resolve({ ticketId: "A-9999" }) }
      );

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe("TICKET_NOT_FOUND");
    });

    it("returns 409 when key matches multiple projects", async () => {
      mockPrisma.issue.findUnique.mockResolvedValue(null);
      mockPrisma.issue.findMany.mockResolvedValue([
        sampleIssueRecord,
        {
          ...sampleIssueRecord,
          id: "issue-2",
          project: { id: "proj-2", key: "BP", name: "Beta Project" },
        },
      ]);

      const { GET } = await import("../tickets/[ticketId]/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/tickets/A-629"),
        { params: Promise.resolve({ ticketId: "A-629" }) }
      );

      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error.code).toBe("AMBIGUOUS_TICKET");
      expect(data.error.details.candidates).toHaveLength(2);
    });
  });

  describe("GET /api/agent/tickets", () => {
    it("filters by username, role, and multiple statuses", async () => {
      mockPrisma.user.findMany.mockResolvedValueOnce([sampleUserAlex]);
      mockPrisma.issue.findMany.mockResolvedValue([sampleIssueRecord]);
      mockPrisma.issue.count.mockResolvedValue(1);

      const { GET } = await import("../tickets/route");
      const res = await GET(
        makeRequest(
          "http://localhost:3000/api/agent/tickets?username=alex@example.com&role=assigned&status=todo,in%20review"
        )
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.total).toBe(1);
      expect(data.tickets).toHaveLength(1);
      expect(mockPrisma.issue.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { OR: [{ assigneeId: "user-2" }, { secondaryAssigneeId: "user-2" }] },
              { status: { in: [IssueStatus.TODO, IssueStatus.IN_REVIEW] } },
            ],
          },
          take: 50,
          skip: 0,
        })
      );
    });

    it("supports excludeStatus for remaining/open tickets", async () => {
      mockPrisma.user.findMany.mockResolvedValueOnce([sampleUserJordan]);
      mockPrisma.issue.findMany.mockResolvedValue([sampleIssueRecord]);
      mockPrisma.issue.count.mockResolvedValue(1);

      const { GET } = await import("../tickets/route");
      const res = await GET(
        makeRequest(
          "http://localhost:3000/api/agent/tickets?username=Jordan&excludeStatus=DONE&limit=10"
        )
      );

      expect(res.status).toBe(200);
      expect(mockPrisma.issue.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              {
                OR: [
                  { reporterId: "user-1" },
                  { assigneeId: "user-1" },
                  { secondaryAssigneeId: "user-1" },
                ],
              },
              { status: { notIn: [IssueStatus.DONE] } },
            ],
          },
          take: 10,
          skip: 0,
        })
      );
    });

    it("returns 409 when username is ambiguous", async () => {
      mockPrisma.user.findMany
        .mockResolvedValueOnce([]) // exact
        .mockResolvedValueOnce([sampleUserAlex, sampleUserSam]); // contains

      const { GET } = await import("../tickets/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/tickets?username=e")
      );

      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error.code).toBe("AMBIGUOUS_USER");
      expect(data.error.details.candidates).toHaveLength(2);
    });
  });

  describe("PATCH /api/agent/tickets/[ticketId]/status", () => {
    it("updates status, writes history and audit log", async () => {
      mockPrisma.issue.findUnique.mockResolvedValue(null);
      mockPrisma.issue.findMany.mockResolvedValue([sampleIssueRecord]);
      mockPrisma.user.findMany.mockResolvedValueOnce([sampleUserAlex]);
      mockPrisma.issue.update.mockResolvedValue({
        ...sampleIssueRecord,
        status: IssueStatus.IN_REVIEW,
      });
      mockPrisma.issueHistory.create.mockResolvedValue({ id: "hist-1" });

      const { PATCH } = await import("../tickets/[ticketId]/status/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/tickets/A-629/status", {
          method: "PATCH",
          body: { status: "in review", updatedBy: "alex@example.com" },
        }),
        { params: Promise.resolve({ ticketId: "A-629" }) }
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toMatchObject({
        previousStatus: IssueStatus.TODO,
        status: IssueStatus.IN_REVIEW,
        changed: true,
      });
      expect(mockPrisma.issueHistory.create).toHaveBeenCalledWith({
        data: {
          issueId: "issue-1",
          changedById: "user-2",
          field: IssueHistoryField.STATUS,
          oldValue: IssueStatus.TODO,
          newValue: IssueStatus.IN_REVIEW,
        },
      });
      expect(mockSafeLogAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: AuditActorType.AI,
          before: { status: IssueStatus.TODO },
          after: { status: IssueStatus.IN_REVIEW },
        })
      );
    });

    it("returns changed: false without writing when status is unchanged", async () => {
      mockPrisma.issue.findUnique.mockResolvedValue(sampleIssueRecord);

      const { PATCH } = await import("../tickets/[ticketId]/status/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/tickets/issue-1/status", {
          method: "PATCH",
          body: { status: "TODO" },
        }),
        { params: Promise.resolve({ ticketId: "issue-1" }) }
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.changed).toBe(false);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("returns 400 for an invalid status", async () => {
      const { PATCH } = await import("../tickets/[ticketId]/status/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/tickets/A-629/status", {
          method: "PATCH",
          body: { status: "CLOSED" },
        }),
        { params: Promise.resolve({ ticketId: "A-629" }) }
      );

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.code).toBe("VALIDATION_ERROR");
    });
  });
});
