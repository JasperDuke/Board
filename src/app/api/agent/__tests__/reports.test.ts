import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IssueStatus, IssueType, SprintStatus } from "@/lib/prismaEnums";

const mockPrisma = {
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  sprint: { findFirst: vi.fn() },
  dailyStandupEntry: { findMany: vi.fn() },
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

const TEST_API_KEY = "test-reports-key";

const makeRequest = (url: string) =>
  new NextRequest(url, {
    headers: { authorization: `Bearer ${TEST_API_KEY}` },
  });

const sampleProject = { id: "proj-1", key: "AP", name: "Atenxion Project" };
const jordan = { id: "u1", name: "Jordan", email: "jordan@example.com" };
const alex = { id: "u2", name: "Alex", email: "alex@example.com" };

describe("Agent Reports API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AGENT_API_KEY = TEST_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;
    mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
    mockPrisma.project.findMany.mockResolvedValue([sampleProject]);
  });

  afterEach(() => {
    delete process.env.AGENT_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;
  });

  describe("GET /api/agent/blockers", () => {
    it("resolves project by partial name and filters out empty/placeholder blockers", async () => {
      mockPrisma.project.findFirst.mockResolvedValueOnce(null);
      mockPrisma.project.findMany.mockResolvedValueOnce([sampleProject]);
      mockPrisma.dailyStandupEntry.findMany.mockResolvedValue([
        {
          date: new Date(2026, 11, 18),
          blockers: "Waiting on staging API key",
          dependencies: "N/A",
          project: sampleProject,
          user: jordan,
          issues: [
            { issue: { id: "i1", key: "A-629", title: "Voice bug", status: IssueStatus.IN_PROGRESS } },
          ],
        },
        {
          date: new Date(2026, 11, 17),
          blockers: "None",
          dependencies: "   ",
          project: sampleProject,
          user: alex,
          issues: [],
        },
        {
          date: new Date(2026, 11, 16),
          blockers: "no blockers",
          dependencies: "Need design sign-off",
          project: sampleProject,
          user: alex,
          issues: [],
        },
      ]);

      const { GET } = await import("../blockers/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/blockers?project=Atenxion&days=7")
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.project).toEqual(sampleProject);
      expect(data.total).toBe(2);
      expect(data.blockers[0]).toMatchObject({
        date: "2026-12-18",
        user: jordan,
        blockers: "Waiting on staging API key",
        dependencies: null,
      });
      expect(data.blockers[0].linkedTickets).toHaveLength(1);
      expect(data.blockers[1]).toMatchObject({
        date: "2026-12-16",
        user: alex,
        blockers: null,
        dependencies: "Need design sign-off",
      });
    });

    it("returns 400 when 'to' is before 'from'", async () => {
      const { GET } = await import("../blockers/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/blockers?from=2026-12-20&to=2026-12-10")
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("GET /api/agent/sprint-dev-summary", () => {
    it("summarizes tickets per developer including secondary assignees and unassigned without double counting totals", async () => {
      mockPrisma.sprint.findFirst.mockResolvedValue({
        id: "s36",
        name: "Sprint 36",
        status: SprintStatus.COMPLETED,
        startDate: new Date(2026, 11, 1),
        endDate: new Date(2026, 11, 14),
      });
      mockPrisma.issue.findMany.mockResolvedValue([
        {
          status: IssueStatus.DONE,
          type: IssueType.STORY,
          storyPoints: 5,
          assignee: jordan,
          secondaryAssignee: alex,
        },
        {
          status: IssueStatus.DONE,
          type: IssueType.BUG,
          storyPoints: 2,
          assignee: jordan,
          secondaryAssignee: null,
        },
        {
          status: IssueStatus.IN_REVIEW,
          type: IssueType.TASK,
          storyPoints: 3,
          assignee: alex,
          secondaryAssignee: null,
        },
        {
          status: IssueStatus.TODO,
          type: IssueType.BUG,
          storyPoints: 1,
          assignee: null,
          secondaryAssignee: null,
        },
      ]);

      const { GET } = await import("../sprint-dev-summary/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/sprint-dev-summary?sprint=Sprint%2036")
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.totals).toEqual({
        totalTickets: 4,
        doneTickets: 2,
        completionRatePercent: 50,
        totalStoryPoints: 11,
        completedStoryPoints: 7,
      });
      expect(data.developers[0]).toMatchObject({
        user: jordan,
        totalAssigned: 2,
        byStatus: { TODO: 0, IN_PROGRESS: 0, IN_REVIEW: 0, DONE: 2 },
        completedByType: { STORY: 1, BUG: 1, TASK: 0 },
        completedStoryPoints: 7,
        completionRatePercent: 100,
        secondaryAssigned: { total: 0, done: 0 },
      });
      expect(data.developers[1]).toMatchObject({
        user: alex,
        totalAssigned: 1,
        byStatus: { TODO: 0, IN_PROGRESS: 0, IN_REVIEW: 1, DONE: 0 },
        completionRatePercent: 0,
        secondaryAssigned: { total: 1, done: 1 },
      });
      expect(data.unassigned).toMatchObject({
        total: 1,
        totalStoryPoints: 1,
      });
    });

    it("returns 404 when no active sprint exists and sprint is omitted", async () => {
      mockPrisma.sprint.findFirst.mockResolvedValue(null);

      const { GET } = await import("../sprint-dev-summary/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/sprint-dev-summary")
      );

      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("SPRINT_NOT_FOUND");
    });
  });
});
