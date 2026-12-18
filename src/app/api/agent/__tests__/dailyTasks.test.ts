import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = {
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  dailyStandupEntry: { findUnique: vi.fn(), upsert: vi.fn() },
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

const TEST_API_KEY = "test-daily-key";

const makeRequest = (
  url: string,
  options: { method?: string; body?: unknown } = {}
) => {
  const { method = "GET", body } = options;
  const headers = new Headers({ authorization: `Bearer ${TEST_API_KEY}` });
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
};

const sampleProject = {
  id: "proj-1",
  key: "AP",
  name: "Atenxion Project",
  settings: { standupWeekendDisabled: false },
};

const sampleUser = {
  id: "user-1",
  name: "Hein Htet Aung (Jordan)",
  email: "jordan@example.com",
};

describe("Agent Daily Tasks API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AGENT_API_KEY = TEST_API_KEY;
    delete process.env.AGENT_DEFAULT_PROJECT;

    mockPrisma.project.findMany.mockResolvedValue([sampleProject]);
    mockPrisma.project.findFirst.mockResolvedValue(sampleProject);
    mockPrisma.user.findMany.mockResolvedValue([sampleUser]);
  });

  afterEach(() => {
    delete process.env.AGENT_API_KEY;
  });

  describe("GET /api/agent/daily-tasks", () => {
    it("returns tasks for the requested date including unfinished rolled tasks from previous day", async () => {
      const todayEntry = {
        id: "entry-today",
        date: new Date(2026, 11, 18),
        todayTasks: [
          {
            id: "task-2",
            text: "Review PR",
            deadline: "2026-12-18",
            done: true,
            carriedFrom: null,
            sortOrder: 1,
          },
        ],
        summaryToday: "- [x] Review PR",
        skippedRollTaskIds: null,
      };
      const yesterdayEntry = {
        date: new Date(2026, 11, 17),
        summaryToday: "- Finish MCP",
        todayTasks: [
          {
            id: "task-1",
            text: "Finish MCP",
            deadline: null,
            done: false,
            carriedFrom: null,
            sortOrder: 0,
          },
        ],
        progressSinceYesterday: null,
      };

      mockPrisma.dailyStandupEntry.findUnique
        .mockResolvedValueOnce(todayEntry)
        .mockResolvedValueOnce(yesterdayEntry);

      const { GET } = await import("../daily-tasks/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/daily-tasks?username=Jordan&date=2026-12-18")
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.date).toBe("2026-12-18");
      expect(data.yesterdayDate).toBe("2026-12-17");
      expect(data.tasks).toHaveLength(2);
      expect(data.tasks[0]).toMatchObject({
        id: "task-1",
        text: "Finish MCP",
        done: false,
        carriedFrom: "2026-12-17",
      });
      expect(data.tasks[1]).toMatchObject({
        id: "task-2",
        text: "Review PR",
        done: true,
      });
      expect(data.summary).toEqual({ total: 2, done: 1, remaining: 1 });
    });

    it("returns 400 when username is missing", async () => {
      const { GET } = await import("../daily-tasks/route");
      const res = await GET(makeRequest("http://localhost:3000/api/agent/daily-tasks"));
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 for an invalid date", async () => {
      const { GET } = await import("../daily-tasks/route");
      const res = await GET(
        makeRequest("http://localhost:3000/api/agent/daily-tasks?username=Jordan&date=not-a-date")
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("POST /api/agent/daily-tasks", () => {
    it("creates a new daily task for a specific day while preserving existing tasks", async () => {
      const existingEntry = {
        id: "entry-1",
        date: new Date(2026, 11, 21),
        todayTasks: [
          {
            id: "existing-1",
            text: "Standup call",
            deadline: null,
            done: false,
            carriedFrom: null,
            sortOrder: 0,
          },
        ],
        summaryToday: "- Standup call",
        skippedRollTaskIds: null,
      };
      mockPrisma.dailyStandupEntry.findUnique
        .mockResolvedValueOnce(existingEntry)
        .mockResolvedValueOnce(null);
      mockPrisma.dailyStandupEntry.upsert.mockResolvedValue(existingEntry);

      const { POST } = await import("../daily-tasks/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/daily-tasks", {
          method: "POST",
          body: {
            username: "Jordan",
            text: "Ship release v2",
            date: "2026-12-21",
            deadline: "2026-12-22",
          },
        })
      );

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.date).toBe("2026-12-21");
      expect(data.task).toMatchObject({
        text: "Ship release v2",
        deadline: "2026-12-22",
        done: false,
      });
      expect(data.tasks).toHaveLength(2);
      expect(data.summary).toEqual({ total: 2, done: 0, remaining: 2 });
      expect(mockPrisma.dailyStandupEntry.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            todayTasks: expect.arrayContaining([
              expect.objectContaining({ id: "existing-1" }),
              expect.objectContaining({ text: "Ship release v2", deadline: "2026-12-22" }),
            ]),
          }),
        })
      );
    });

    it("returns 400 when text is missing", async () => {
      const { POST } = await import("../daily-tasks/route");
      const res = await POST(
        makeRequest("http://localhost:3000/api/agent/daily-tasks", {
          method: "POST",
          body: { username: "Jordan", date: "2026-12-21" },
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("PATCH /api/agent/daily-tasks/[taskId]", () => {
    it("marks a task finished by matching text and defaults done to true", async () => {
      const entry = {
        id: "entry-today",
        date: new Date(2026, 11, 18),
        todayTasks: [
          {
            id: "task-uuid-1",
            text: "Write unit tests",
            deadline: null,
            done: false,
            carriedFrom: null,
            sortOrder: 0,
          },
        ],
        summaryToday: "- Write unit tests",
        skippedRollTaskIds: null,
      };
      mockPrisma.dailyStandupEntry.findUnique
        .mockResolvedValueOnce(entry)
        .mockResolvedValueOnce(null);
      mockPrisma.dailyStandupEntry.upsert.mockResolvedValue(entry);

      const { PATCH } = await import("../daily-tasks/[taskId]/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/daily-tasks/unit%20tests", {
          method: "PATCH",
          body: { username: "Jordan", date: "2026-12-18" },
        }),
        { params: Promise.resolve({ taskId: "unit tests" }) }
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toMatchObject({
        date: "2026-12-18",
        previousDone: false,
        done: true,
        changed: true,
        summary: { total: 1, done: 1, remaining: 0 },
      });
      expect(mockPrisma.dailyStandupEntry.upsert).toHaveBeenCalledTimes(1);
    });

    it("returns 404 when task is not found", async () => {
      mockPrisma.dailyStandupEntry.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);

      const { PATCH } = await import("../daily-tasks/[taskId]/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/daily-tasks/missing", {
          method: "PATCH",
          body: { username: "Jordan", date: "2026-12-18" },
        }),
        { params: Promise.resolve({ taskId: "missing" }) }
      );

      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("TASK_NOT_FOUND");
    });

    it("returns 409 when multiple tasks match partial text", async () => {
      const entry = {
        id: "entry-today",
        date: new Date(2026, 11, 18),
        todayTasks: [
          { id: "t1", text: "Review API PR", deadline: null, done: false, carriedFrom: null, sortOrder: 0 },
          { id: "t2", text: "Review UI PR", deadline: null, done: false, carriedFrom: null, sortOrder: 1 },
        ],
        summaryToday: "",
        skippedRollTaskIds: null,
      };
      mockPrisma.dailyStandupEntry.findUnique
        .mockResolvedValueOnce(entry)
        .mockResolvedValueOnce(null);

      const { PATCH } = await import("../daily-tasks/[taskId]/route");
      const res = await PATCH(
        makeRequest("http://localhost:3000/api/agent/daily-tasks/Review", {
          method: "PATCH",
          body: { username: "Jordan", date: "2026-12-18" },
        }),
        { params: Promise.resolve({ taskId: "Review" }) }
      );

      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error.code).toBe("AMBIGUOUS_TASK");
      expect(data.error.details.candidates).toHaveLength(2);
    });
  });
});
