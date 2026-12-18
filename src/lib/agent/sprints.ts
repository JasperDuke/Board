import prisma from "../db";
import {
  IssuePriority,
  IssueStatus,
  IssueType,
  SprintStatus,
} from "../prismaEnums";
import { parseDateOnly, toDateInputValue } from "../standupWindow";
import { AgentApiError } from "./errors";
import { resolveProject } from "./resolvers";

type IssueCountsRow = {
  status: string;
  type: string;
  priority: string;
  storyPoints: number | null;
};

type BreakdownCounts = {
  totalTickets: number;
  byStatus: Record<IssueStatus, number>;
  byType: Record<IssueType, number>;
  byPriority: Record<IssuePriority, number>;
  bugCount: number;
  openBugCount: number;
  doneBugCount: number;
  totalStoryPoints: number;
  completedStoryPoints: number;
};

const roundOneDecimal = (value: number): number =>
  Math.round(value * 10) / 10;

const formatDateKey = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  const formatted = toDateInputValue(value);
  return formatted || null;
};

const computeDaysRemaining = (endDate: Date | null): number | null => {
  if (!endDate) return null;
  const end = parseDateOnly(endDate);
  const today = parseDateOnly(new Date());
  if (!end || !today) return null;
  return Math.round((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
};

const aggregateIssues = (rows: IssueCountsRow[]): BreakdownCounts => {
  const byStatus: Record<IssueStatus, number> = {
    [IssueStatus.TODO]: 0,
    [IssueStatus.IN_PROGRESS]: 0,
    [IssueStatus.IN_REVIEW]: 0,
    [IssueStatus.DONE]: 0,
  };
  const byType: Record<IssueType, number> = {
    [IssueType.STORY]: 0,
    [IssueType.BUG]: 0,
    [IssueType.TASK]: 0,
  };
  const byPriority: Record<IssuePriority, number> = {
    [IssuePriority.LOW]: 0,
    [IssuePriority.MEDIUM]: 0,
    [IssuePriority.HIGH]: 0,
    [IssuePriority.CRITICAL]: 0,
  };

  let openBugCount = 0;
  let doneBugCount = 0;
  let totalStoryPoints = 0;
  let completedStoryPoints = 0;

  for (const row of rows) {
    if (row.status in byStatus) {
      byStatus[row.status as IssueStatus] += 1;
    }
    if (row.type in byType) {
      byType[row.type as IssueType] += 1;
    }
    if (row.priority in byPriority) {
      byPriority[row.priority as IssuePriority] += 1;
    }

    if (row.type === IssueType.BUG) {
      if (row.status === IssueStatus.DONE) {
        doneBugCount += 1;
      } else {
        openBugCount += 1;
      }
    }

    if (typeof row.storyPoints === "number" && Number.isFinite(row.storyPoints)) {
      totalStoryPoints += row.storyPoints;
      if (row.status === IssueStatus.DONE) {
        completedStoryPoints += row.storyPoints;
      }
    }
  }

  return {
    totalTickets: rows.length,
    byStatus,
    byType,
    byPriority,
    bugCount: byType[IssueType.BUG],
    openBugCount,
    doneBugCount,
    totalStoryPoints: roundOneDecimal(totalStoryPoints),
    completedStoryPoints: roundOneDecimal(completedStoryPoints),
  };
};

const parseSprintStatus = (value: string): SprintStatus => {
  const normalized = value.trim().toUpperCase();
  const allowed = Object.values(SprintStatus) as string[];
  if (!allowed.includes(normalized)) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `Invalid status "${value}". Allowed values: ${allowed.join(", ")}.`,
      400
    );
  }
  return normalized as SprintStatus;
};

export async function getAgentSprintOverview(params: {
  project?: string | null;
  sprint?: string | null;
}) {
  const project = await resolveProject(params.project, { required: true });
  if (!project) {
    throw new AgentApiError("PROJECT_REQUIRED", "project is required.", 400);
  }

  const sprintIdentifier = params.sprint?.trim() || null;

  const sprint = sprintIdentifier
    ? await prisma.sprint.findFirst({
        where: {
          projectId: project.id,
          OR: [
            { id: sprintIdentifier },
            { name: { equals: sprintIdentifier, mode: "insensitive" } },
          ],
        },
        select: {
          id: true,
          name: true,
          goal: true,
          status: true,
          startDate: true,
          endDate: true,
        },
      })
    : await prisma.sprint.findFirst({
        where: { projectId: project.id, status: SprintStatus.ACTIVE },
        orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
        select: {
          id: true,
          name: true,
          goal: true,
          status: true,
          startDate: true,
          endDate: true,
        },
      });

  if (sprintIdentifier && !sprint) {
    throw new AgentApiError(
      "SPRINT_NOT_FOUND",
      `Sprint "${sprintIdentifier}" was not found in this project.`,
      404
    );
  }

  const [sprintIssues, backlogIssues] = await Promise.all([
    sprint
      ? prisma.issue.findMany({
          where: { projectId: project.id, sprintId: sprint.id },
          select: {
            status: true,
            type: true,
            priority: true,
            storyPoints: true,
          },
        })
      : Promise.resolve([]),
    prisma.issue.findMany({
      where: { projectId: project.id, sprintId: null },
      select: {
        status: true,
        type: true,
        priority: true,
        storyPoints: true,
      },
    }),
  ]);

  const backlogAgg = aggregateIssues(backlogIssues);

  let sprintInfo: {
    id: string;
    name: string;
    goal: string | null;
    status: SprintStatus;
    startDate: string | null;
    endDate: string | null;
    daysRemaining: number | null;
    isOverdue: boolean;
  } | null = null;

  let sprintMetrics: (BreakdownCounts & {
    completionRatePercent: number;
    bugRatePercent: number;
  }) | null = null;

  if (sprint) {
    const daysRemaining = computeDaysRemaining(sprint.endDate);
    sprintInfo = {
      id: sprint.id,
      name: sprint.name,
      goal: sprint.goal ?? null,
      status: sprint.status as SprintStatus,
      startDate: formatDateKey(sprint.startDate),
      endDate: formatDateKey(sprint.endDate),
      daysRemaining,
      isOverdue:
        sprint.status !== SprintStatus.COMPLETED &&
        daysRemaining !== null &&
        daysRemaining < 0,
    };

    const agg = aggregateIssues(sprintIssues);
    const completionRatePercent =
      agg.totalTickets > 0
        ? roundOneDecimal((agg.byStatus[IssueStatus.DONE] / agg.totalTickets) * 100)
        : 0;
    const bugRatePercent =
      agg.totalTickets > 0
        ? roundOneDecimal((agg.bugCount / agg.totalTickets) * 100)
        : 0;

    sprintMetrics = {
      ...agg,
      completionRatePercent,
      bugRatePercent,
    };
  }

  return {
    project: { id: project.id, key: project.key, name: project.name },
    sprint: sprintInfo,
    sprintMetrics,
    backlog: {
      totalTickets: backlogAgg.totalTickets,
      byStatus: backlogAgg.byStatus,
      byType: backlogAgg.byType,
      byPriority: backlogAgg.byPriority,
      bugCount: backlogAgg.bugCount,
      openBugCount: backlogAgg.openBugCount,
      doneBugCount: backlogAgg.doneBugCount,
      totalStoryPoints: backlogAgg.totalStoryPoints,
    },
  };
}

export async function listAgentSprints(params: {
  project?: string | null;
  status?: string | null;
}) {
  const project = await resolveProject(params.project, { required: true });
  if (!project) {
    throw new AgentApiError("PROJECT_REQUIRED", "project is required.", 400);
  }

  const statusFilter = params.status?.trim()
    ? parseSprintStatus(params.status)
    : undefined;

  const sprints = await prisma.sprint.findMany({
    where: {
      projectId: project.id,
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      name: true,
      goal: true,
      status: true,
      startDate: true,
      endDate: true,
      _count: {
        select: { issues: true },
      },
    },
  });

  return {
    project: { id: project.id, key: project.key, name: project.name },
    sprints: sprints.map((s) => ({
      id: s.id,
      name: s.name,
      goal: s.goal ?? null,
      status: s.status as SprintStatus,
      startDate: formatDateKey(s.startDate),
      endDate: formatDateKey(s.endDate),
      ticketCount: s._count.issues,
    })),
    total: sprints.length,
  };
}
