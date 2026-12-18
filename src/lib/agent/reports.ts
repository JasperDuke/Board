import prisma from "../db";
import { IssueStatus, IssueType, SprintStatus } from "../prismaEnums";
import { toDateInputValue } from "../standupWindow";
import { parseAgentDate } from "./dailyTasks";
import { AgentApiError } from "./errors";
import { resolveProject, resolveUser } from "./resolvers";
import { AGENT_USER_SELECT, type AgentUserSummary } from "./serializers";

const DEFAULT_BLOCKER_DAYS = 7;
const MAX_BLOCKER_DAYS = 90;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const EMPTY_BLOCKER_PHRASES = new Set([
  "none",
  "no",
  "n/a",
  "na",
  "nil",
  "nothing",
  "no blocker",
  "no blockers",
  "none.",
  "-",
  "--",
  "none so far",
]);

const isMeaningfulBlockerText = (value: string | null | undefined): boolean => {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !EMPTY_BLOCKER_PHRASES.has(trimmed.toLowerCase());
};

const roundOneDecimal = (value: number): number => Math.round(value * 10) / 10;

const parsePositiveInt = (
  value: string | null | undefined,
  fieldName: string,
  fallback: number,
  max: number
): number => {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new AgentApiError("VALIDATION_ERROR", `${fieldName} must be a positive integer.`, 400);
  }
  return Math.min(parsed, max);
};

export async function getAgentBlockers(params: {
  project?: string | null;
  username?: string | null;
  date?: string | null;
  from?: string | null;
  to?: string | null;
  days?: string | null;
  includeDependencies?: boolean;
  limit?: string | null;
}) {
  const projectParam = params.project?.trim() || null;
  const useAllProjects = projectParam?.toLowerCase() === "all";
  const effectiveProjectIdentifier = useAllProjects
    ? null
    : projectParam ?? process.env.AGENT_DEFAULT_PROJECT?.trim() ?? null;

  const project = effectiveProjectIdentifier
    ? await resolveProject(effectiveProjectIdentifier, { required: false })
    : null;

  const user = params.username?.trim()
    ? await resolveUser(params.username, {
        projectId: project?.id,
        fieldName: "username",
      })
    : null;

  let fromDate: Date;
  let toDate: Date;

  if (params.date?.trim()) {
    const single = parseAgentDate(params.date, "date");
    fromDate = single.date;
    toDate = single.date;
  } else if (params.from?.trim() || params.to?.trim()) {
    toDate = parseAgentDate(params.to ?? "today", "to").date;
    if (params.from?.trim()) {
      fromDate = parseAgentDate(params.from, "from").date;
    } else {
      const days = parsePositiveInt(params.days, "days", DEFAULT_BLOCKER_DAYS, MAX_BLOCKER_DAYS);
      fromDate = new Date(toDate);
      fromDate.setDate(fromDate.getDate() - (days - 1));
    }
  } else {
    const days = parsePositiveInt(params.days, "days", DEFAULT_BLOCKER_DAYS, MAX_BLOCKER_DAYS);
    toDate = parseAgentDate("today", "to").date;
    fromDate = new Date(toDate);
    fromDate.setDate(fromDate.getDate() - (days - 1));
  }

  if (toDate < fromDate) {
    throw new AgentApiError("VALIDATION_ERROR", "'to' date must not be before 'from' date.", 400);
  }

  const includeDependencies = params.includeDependencies !== false;
  const limit = parsePositiveInt(params.limit, "limit", DEFAULT_LIMIT, MAX_LIMIT);

  const entries = await prisma.dailyStandupEntry.findMany({
    where: {
      date: { gte: fromDate, lte: toDate },
      ...(project ? { projectId: project.id } : {}),
      ...(user ? { userId: user.id } : {}),
      OR: includeDependencies
        ? [{ blockers: { not: null } }, { dependencies: { not: null } }]
        : [{ blockers: { not: null } }],
    },
    orderBy: [{ date: "desc" }, { updatedAt: "desc" }],
    select: {
      date: true,
      blockers: true,
      dependencies: true,
      project: { select: { id: true, key: true, name: true } },
      user: { select: AGENT_USER_SELECT },
      issues: {
        select: {
          issue: {
            select: {
              id: true,
              key: true,
              title: true,
              status: true,
            },
          },
        },
      },
    },
    take: limit * 2,
  });

  const blockers = entries
    .filter((entry) => {
      const hasBlocker = isMeaningfulBlockerText(entry.blockers);
      const hasDep = includeDependencies && isMeaningfulBlockerText(entry.dependencies);
      return hasBlocker || hasDep;
    })
    .slice(0, limit)
    .map((entry) => ({
      date: toDateInputValue(entry.date),
      project: entry.project,
      user: entry.user,
      blockers: isMeaningfulBlockerText(entry.blockers) ? entry.blockers!.trim() : null,
      dependencies:
        includeDependencies && isMeaningfulBlockerText(entry.dependencies)
          ? entry.dependencies!.trim()
          : null,
      linkedTickets: entry.issues.map((link) => ({
        id: link.issue.id,
        key: link.issue.key,
        title: link.issue.title,
        status: link.issue.status as IssueStatus,
      })),
    }));

  return {
    project: project ? { id: project.id, key: project.key, name: project.name } : null,
    dateRange: {
      from: toDateInputValue(fromDate),
      to: toDateInputValue(toDate),
    },
    total: blockers.length,
    blockers,
  };
}

type DevBucket = {
  user: AgentUserSummary;
  totalAssigned: number;
  byStatus: Record<IssueStatus, number>;
  byType: Record<IssueType, number>;
  completedByType: Record<IssueType, number>;
  totalStoryPoints: number;
  completedStoryPoints: number;
  secondaryAssigned: {
    total: number;
    done: number;
  };
};

const emptyStatusCounts = (): Record<IssueStatus, number> => ({
  [IssueStatus.TODO]: 0,
  [IssueStatus.IN_PROGRESS]: 0,
  [IssueStatus.IN_REVIEW]: 0,
  [IssueStatus.DONE]: 0,
});

const emptyTypeCounts = (): Record<IssueType, number> => ({
  [IssueType.STORY]: 0,
  [IssueType.BUG]: 0,
  [IssueType.TASK]: 0,
});

export async function getAgentSprintDevSummary(params: {
  project?: string | null;
  sprint?: string | null;
  username?: string | null;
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
          status: true,
          startDate: true,
          endDate: true,
        },
      });

  if (!sprint) {
    throw new AgentApiError(
      "SPRINT_NOT_FOUND",
      sprintIdentifier
        ? `Sprint "${sprintIdentifier}" was not found in this project.`
        : "No active sprint was found in this project. Pass a sprint ID or name.",
      404
    );
  }

  const filterUser = params.username?.trim()
    ? await resolveUser(params.username, {
        projectId: project.id,
        fieldName: "username",
      })
    : null;

  const issues = await prisma.issue.findMany({
    where: { projectId: project.id, sprintId: sprint.id },
    select: {
      status: true,
      type: true,
      storyPoints: true,
      assignee: { select: AGENT_USER_SELECT },
      secondaryAssignee: { select: AGENT_USER_SELECT },
    },
  });

  const devMap = new Map<string, DevBucket>();
  const getOrCreateDev = (user: AgentUserSummary): DevBucket => {
    let bucket = devMap.get(user.id);
    if (!bucket) {
      bucket = {
        user,
        totalAssigned: 0,
        byStatus: emptyStatusCounts(),
        byType: emptyTypeCounts(),
        completedByType: emptyTypeCounts(),
        totalStoryPoints: 0,
        completedStoryPoints: 0,
        secondaryAssigned: { total: 0, done: 0 },
      };
      devMap.set(user.id, bucket);
    }
    return bucket;
  };

  const unassigned = {
    total: 0,
    byStatus: emptyStatusCounts(),
    byType: emptyTypeCounts(),
    totalStoryPoints: 0,
  };

  let totalStoryPoints = 0;
  let completedStoryPoints = 0;
  let doneTickets = 0;

  for (const issue of issues) {
    const status = issue.status as IssueStatus;
    const type = issue.type as IssueType;
    const points =
      typeof issue.storyPoints === "number" && Number.isFinite(issue.storyPoints)
        ? issue.storyPoints
        : 0;
    const isDone = status === IssueStatus.DONE;

    totalStoryPoints += points;
    if (isDone) {
      doneTickets += 1;
      completedStoryPoints += points;
    }

    if (issue.assignee) {
      const bucket = getOrCreateDev(issue.assignee);
      bucket.totalAssigned += 1;
      if (status in bucket.byStatus) bucket.byStatus[status] += 1;
      if (type in bucket.byType) bucket.byType[type] += 1;
      if (isDone && type in bucket.completedByType) bucket.completedByType[type] += 1;
      bucket.totalStoryPoints += points;
      if (isDone) bucket.completedStoryPoints += points;
    } else {
      unassigned.total += 1;
      if (status in unassigned.byStatus) unassigned.byStatus[status] += 1;
      if (type in unassigned.byType) unassigned.byType[type] += 1;
      unassigned.totalStoryPoints += points;
    }

    if (
      issue.secondaryAssignee &&
      issue.secondaryAssignee.id !== issue.assignee?.id
    ) {
      const secBucket = getOrCreateDev(issue.secondaryAssignee);
      secBucket.secondaryAssigned.total += 1;
      if (isDone) secBucket.secondaryAssigned.done += 1;
    }
  }

  let developers = Array.from(devMap.values()).map((bucket) => ({
    ...bucket,
    totalStoryPoints: roundOneDecimal(bucket.totalStoryPoints),
    completedStoryPoints: roundOneDecimal(bucket.completedStoryPoints),
    completionRatePercent:
      bucket.totalAssigned > 0
        ? roundOneDecimal((bucket.byStatus[IssueStatus.DONE] / bucket.totalAssigned) * 100)
        : 0,
  }));

  if (filterUser) {
    developers = developers.filter((dev) => dev.user.id === filterUser.id);
    if (developers.length === 0) {
      developers = [
        {
          user: filterUser,
          totalAssigned: 0,
          byStatus: emptyStatusCounts(),
          byType: emptyTypeCounts(),
          completedByType: emptyTypeCounts(),
          totalStoryPoints: 0,
          completedStoryPoints: 0,
          completionRatePercent: 0,
          secondaryAssigned: { total: 0, done: 0 },
        },
      ];
    }
  }

  developers.sort((a, b) => {
    const doneDiff = b.byStatus[IssueStatus.DONE] - a.byStatus[IssueStatus.DONE];
    if (doneDiff !== 0) return doneDiff;
    const pointsDiff = b.completedStoryPoints - a.completedStoryPoints;
    if (pointsDiff !== 0) return pointsDiff;
    const totalDiff = b.totalAssigned - a.totalAssigned;
    if (totalDiff !== 0) return totalDiff;
    return a.user.name.localeCompare(b.user.name);
  });

  const totalTickets = issues.length;

  return {
    project: { id: project.id, key: project.key, name: project.name },
    sprint: {
      id: sprint.id,
      name: sprint.name,
      status: sprint.status as SprintStatus,
      startDate: sprint.startDate ? toDateInputValue(sprint.startDate) : null,
      endDate: sprint.endDate ? toDateInputValue(sprint.endDate) : null,
    },
    totals: {
      totalTickets,
      doneTickets,
      completionRatePercent:
        totalTickets > 0 ? roundOneDecimal((doneTickets / totalTickets) * 100) : 0,
      totalStoryPoints: roundOneDecimal(totalStoryPoints),
      completedStoryPoints: roundOneDecimal(completedStoryPoints),
    },
    developers,
    unassigned: {
      ...unassigned,
      totalStoryPoints: roundOneDecimal(unassigned.totalStoryPoints),
    },
  };
}
