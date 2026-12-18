import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IssuePriority,
  IssueStatus,
  IssueType,
  SprintStatus,
} from "@/lib/prismaEnums";

const mockPrisma = {
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  sprint: { findFirst: vi.fn(), findMany: vi.fn() },
  issue: { findMany: vi.fn() },
};

const mockLogError = vi.fn();

vi.mock("@/lib/db", () => ({
  __esModule: true,
  default: mockPrisma,
  prisma: mockPrisma,
}));

vi.mock("@/lib/logger", () => ({
  __esModule: true,
  logError: (...args: unknown[]) => mockLogError(...args),
}));

const TEST_API_KEY = "test-sprint-key";

const makeRequest = (url: string) =>
  new NextRequest(url, {
    headers: { authorization: `Bearer ${TEST_API_KEY}` },
  });

const sampleProject = {
  id: "proj-1",
  key: "AP",
  name: "Atenxion Project",
};

describe("Agent Sprint API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AGENT_API_KEY = TEST_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;
    mockPrisma.project.findMany.mockResolvedValue([sampleProject]);
    mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
  });

  afterEach(() => {
    delete process.env.AGENT_API_KEY;
  });

  describe("GET /api/agent/sprint-overview", () => {
    it("returns active sprint metrics, bug rate, close date, and backlog totals", async () => {
      const tomorrow = new Date();
      tomorrow.setHours(0, 0, 0, 0);
      tomorrow.setDate(tomorrow.getDate() + 3);

      mockPrisma.sprint.findFirst.mockResolvedValue({
        id: "sprint-36",
        name: "Sprint 36",
        goal: "Ship agent API",
        status: SprintStatus.ACTIVE,
        startDate: new Date(2026, 11, 7),
        endDate: tomorrow,
      });

      mockPrisma.issue.findMany
        .mockResolvedValueOnce([
          { status: IssueStatus.DONE, type: IssueType.STORY, priority: IssuePriority.HIGH, storyPoints: 5 },
          { status: IssueStatus.IN_REVIEW, type: IssueType.TASK, priority: IssuePriority.MEDIUM, storyPoints: 3 },
          { status: IssueStatus.TODO, type: IssueType.BUG, priority: IssuePriority.CRITICAL, storyPoints: 2 },
          { status: IssueStatus.DONE, type: IssueType.BUG, priority: IssuePriority.LOW, storyPoints: 1 },
        ])
        .mockResolvedValueOnce([
          { status: IssueStatus.TODO, type: IssueType.STORY, priority: IssuePriority.MEDIUM, storyPoints: 8 },
          { status: IssueStatus.TODO, type: IssueType.BUG, priority: IssuePriority.HIGH, storyPoints: null },
        ]);

      const { GET } = await import("../sprint-overview/route");
      const res = await GET(makeRequest("http://localhost:3000/api/agent/sprint-overview"));

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.sprint).toMatchObject({
        id: "sprint-36",
        name: "Sprint 36",
        status: SprintStatus.ACTIVE,
        daysRemaining: 3,
        isOverdue: false,
      });
      expect(data.sprintMetrics).toMatchObject({
        totalTickets: 4,
        bugCount: 2,
        openBugCount: 1,
        doneBugCount: 1,
        bugRatePercent: 50,
        completionRatePercent: 50,
        totalStoryPoints: 11,
        completedStoryPoints: 6,
      });
      expect(data.backlog).toMatchObject({
        totalTickets: 2,
        bugCount: 1,
        openBugCount: 1,
        totalStoryPoints: 8,
      });
    });

    it("returns null sprint and still returns backlog when no active sprint exists", async () => {
      mockPrisma.sprint.findFirst.mockResolvedValue(null);
      mockPrisma.issue.findMany.mockResolvedValueOnce([
        { status: IssueStatus.TODO, type: IssueType.TASK, priority: IssuePriority.LOW, storyPoints: 1 },
      ]);

      const { GET } = await import("../sprint-overview/route");
      const res = await GET(makeRequest("http://localhost:3000/api/agent/sprint-overview"));

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.sprint).toBeNull();
      expect(data.sprintMetrics).toBeNull();
      expect(data.backlog.totalTickets).toBe(1);
    });

    it("returns 404 when a requested sprint name does not exist", async () => {
      mockPrisma.sprint.findFirst.mockResolvedValue(null);

      const { GET } = await import("../sprint-overview/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/sprint-overview?sprint=Sprint%20999")
      );

      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("SPRINT_NOT_FOUND");
    });
  });

  describe("GET /api/agent/sprints", () => {
    it("lists sprints with ticket counts", async () => {
      mockPrisma.sprint.findMany.mockResolvedValue([
        {
          id: "s1",
          name: "Sprint 36",
          goal: null,
          status: SprintStatus.ACTIVE,
          startDate: new Date(2026, 11, 7),
          endDate: new Date(2026, 11, 21),
          _count: { issues: 12 },
        },
      ]);

      const { GET } = await import("../sprints/route");
      const res = await GET(makeRequest("http://localhost:3000/api/agent/sprints?status=ACTIVE"));

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.total).toBe(1);
      expect(data.sprints[0]).toMatchObject({
        name: "Sprint 36",
        status: SprintStatus.ACTIVE,
        endDate: "2026-12-21",
        ticketCount: 12,
      });
    });

    it("returns 400 for invalid sprint status", async () => {
      const { GET } = await import("../sprints/route");
      const res = await GET(makeRequest("http://localhost:3000/api/agent/sprints?status=INVALID"));
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });
  });
});
