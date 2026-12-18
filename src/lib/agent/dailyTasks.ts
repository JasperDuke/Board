import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";

import prisma from "../db";
import {
  getPreviousStandupDayEntry,
  toDateInputValue,
} from "../standupTaskQueries";
import {
  buildEditableTasksForDate,
  buildYesterdayReviewTasks,
  computeSkippedRollTaskIds,
  parseSkippedRollTaskIds,
  tasksToSummaryToday,
  type StandupPlanTask,
} from "../standupTasks";
import { parseDateOnly } from "../standupWindow";
import { AgentApiError } from "./errors";
import { parseOptionalString, resolveProject, resolveUser } from "./resolvers";
import type { AgentUserSummary } from "./serializers";

export type DailyTaskSummary = {
  total: number;
  done: number;
  remaining: number;
};

export type AgentDailyTasksResponse = {
  date: string;
  project: { id: string; key: string; name: string };
  user: AgentUserSummary;
  tasks: StandupPlanTask[];
  yesterdayDate: string | null;
  yesterdayTasks: StandupPlanTask[];
  summary: DailyTaskSummary;
};

const summarize = (tasks: StandupPlanTask[]): DailyTaskSummary => {
  const total = tasks.length;
  const done = tasks.filter((t) => t.done).length;
  return { total, done, remaining: total - done };
};

export function parseAgentDate(
  value: string | null | undefined,
  fieldName = "date"
): { date: Date; dateKey: string } {
  const trimmed = value?.trim();

  if (!trimmed || trimmed.toLowerCase() === "today") {
    const today = parseDateOnly(new Date())!;
    return { date: today, dateKey: toDateInputValue(today) };
  }

  if (trimmed.toLowerCase() === "yesterday") {
    const d = parseDateOnly(new Date())!;
    d.setDate(d.getDate() - 1);
    return { date: d, dateKey: toDateInputValue(d) };
  }

  if (trimmed.toLowerCase() === "tomorrow") {
    const d = parseDateOnly(new Date())!;
    d.setDate(d.getDate() + 1);
    return { date: d, dateKey: toDateInputValue(d) };
  }

  const parsed = parseDateOnly(trimmed);
  if (!parsed) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `Invalid ${fieldName} "${trimmed}". Use YYYY-MM-DD (or 'today', 'yesterday', 'tomorrow').`,
      400
    );
  }

  return { date: parsed, dateKey: toDateInputValue(parsed) };
}

async function loadDayContext(
  projectId: string,
  userId: string,
  date: Date,
  skipWeekends: boolean
) {
  const [entry, previousDayEntry] = await Promise.all([
    prisma.dailyStandupEntry.findUnique({
      where: {
        projectId_userId_date: {
          projectId,
          userId,
          date,
        },
      },
      select: {
        id: true,
        date: true,
        todayTasks: true,
        summaryToday: true,
        skippedRollTaskIds: true,
      },
    }),
    getPreviousStandupDayEntry(projectId, userId, date, skipWeekends),
  ]);

  const tasks = buildEditableTasksForDate([], previousDayEntry, entry, date);
  const yesterdayTasks = buildYesterdayReviewTasks(previousDayEntry);
  const yesterdayDate = previousDayEntry ? toDateInputValue(previousDayEntry.date) : null;

  return { entry, previousDayEntry, tasks, yesterdayTasks, yesterdayDate };
}

const findTaskInList = (
  tasks: StandupPlanTask[],
  identifier: string
): StandupPlanTask => {
  const trimmed = identifier.trim();
  if (!trimmed) {
    throw new AgentApiError("VALIDATION_ERROR", "taskId is required.", 400);
  }

  const byId = tasks.find((task) => task.id === trimmed);
  if (byId) return byId;

  const lower = trimmed.toLowerCase();
  const exactText = tasks.filter((task) => task.text.trim().toLowerCase() === lower);
  if (exactText.length === 1) return exactText[0];
  if (exactText.length > 1) {
    throw new AgentApiError(
      "AMBIGUOUS_TASK",
      `Multiple daily tasks match "${trimmed}". Provide the exact task id.`,
      409,
      { candidates: exactText.map((t) => ({ id: t.id, text: t.text, done: t.done })) }
    );
  }

  const partial = tasks.filter((task) => task.text.trim().toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new AgentApiError(
      "AMBIGUOUS_TASK",
      `Multiple daily tasks match "${trimmed}". Provide the exact task id.`,
      409,
      { candidates: partial.map((t) => ({ id: t.id, text: t.text, done: t.done })) }
    );
  }

  throw new AgentApiError(
    "TASK_NOT_FOUND",
    `Daily task "${trimmed}" was not found for this date.`,
    404
  );
};

async function resolveProjectAndMember(params: {
  username?: string | null;
  project?: string | null;
}) {
  const username = params.username?.trim();
  if (!username) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      "username (user id, email, or name) is required.",
      400
    );
  }

  const project = await resolveProject(params.project, {
    required: true,
    includeSettings: true,
  });

  if (!project) {
    throw new AgentApiError("PROJECT_REQUIRED", "project is required.", 400);
  }

  const user = await resolveUser(username, {
    projectId: project.id,
    fieldName: "username",
    requireProjectMember: true,
  });

  const skipWeekends =
    "settings" in project && project.settings
      ? Boolean((project.settings as { standupWeekendDisabled?: boolean }).standupWeekendDisabled)
      : false;

  return {
    project: { id: project.id, key: project.key, name: project.name },
    user,
    skipWeekends,
  };
}

export async function getAgentDailyTasks(params: {
  username?: string | null;
  date?: string | null;
  project?: string | null;
}): Promise<AgentDailyTasksResponse> {
  const { project, user, skipWeekends } = await resolveProjectAndMember(params);
  const { date, dateKey } = parseAgentDate(params.date);
  const { tasks, yesterdayTasks, yesterdayDate } = await loadDayContext(
    project.id,
    user.id,
    date,
    skipWeekends
  );

  return {
    date: dateKey,
    project,
    user,
    tasks,
    yesterdayDate,
    yesterdayTasks,
    summary: summarize(tasks),
  };
}

export async function createAgentDailyTask(body: Record<string, unknown>): Promise<{
  date: string;
  project: { id: string; key: string; name: string };
  user: AgentUserSummary;
  task: StandupPlanTask;
  tasks: StandupPlanTask[];
  summary: DailyTaskSummary;
}> {
  const username = parseOptionalString(body.username, "username");
  const text = parseOptionalString(body.text, "text");
  const dateInput = parseOptionalString(body.date, "date");
  const deadlineInput = parseOptionalString(body.deadline, "deadline");
  const projectInput = parseOptionalString(body.project, "project");

  if (!text) {
    throw new AgentApiError("VALIDATION_ERROR", "text is required.", 400);
  }

  let deadline: string | null = null;
  if (deadlineInput) {
    deadline = parseAgentDate(deadlineInput, "deadline").dateKey;
  }

  const { project, user, skipWeekends } = await resolveProjectAndMember({
    username,
    project: projectInput,
  });
  const { date, dateKey } = parseAgentDate(dateInput);
  const { entry, previousDayEntry, tasks } = await loadDayContext(
    project.id,
    user.id,
    date,
    skipWeekends
  );

  const newTask: StandupPlanTask = {
    id: randomUUID(),
    text,
    deadline,
    done: false,
    carriedFrom: null,
    sortOrder: tasks.length,
  };

  const nextTasks: StandupPlanTask[] = [...tasks, newTask].map((task, index) => ({
    ...task,
    sortOrder: index,
  }));

  const skippedRollTaskIds = computeSkippedRollTaskIds(
    previousDayEntry,
    nextTasks,
    parseSkippedRollTaskIds(entry?.skippedRollTaskIds)
  );
  const summaryToday = tasksToSummaryToday(nextTasks);

  await prisma.dailyStandupEntry.upsert({
    where: {
      projectId_userId_date: {
        projectId: project.id,
        userId: user.id,
        date,
      },
    },
    update: {
      todayTasks: nextTasks,
      summaryToday,
      skippedRollTaskIds:
        skippedRollTaskIds.length > 0 ? skippedRollTaskIds : Prisma.DbNull,
    },
    create: {
      projectId: project.id,
      userId: user.id,
      date,
      todayTasks: nextTasks,
      summaryToday,
      skippedRollTaskIds:
        skippedRollTaskIds.length > 0 ? skippedRollTaskIds : Prisma.DbNull,
      isComplete: false,
    },
  });

  return {
    date: dateKey,
    project,
    user,
    task: newTask,
    tasks: nextTasks,
    summary: summarize(nextTasks),
  };
}

export async function updateAgentDailyTaskStatus(
  taskIdentifier: string,
  body: Record<string, unknown>
): Promise<{
  date: string;
  project: { id: string; key: string; name: string };
  user: AgentUserSummary;
  task: StandupPlanTask;
  previousDone: boolean;
  done: boolean;
  changed: boolean;
  summary: DailyTaskSummary;
}> {
  const username = parseOptionalString(body.username, "username");
  const dateInput = parseOptionalString(body.date, "date");
  const projectInput = parseOptionalString(body.project, "project");

  if (body.done !== undefined && typeof body.done !== "boolean") {
    throw new AgentApiError("VALIDATION_ERROR", "done must be a boolean.", 400);
  }
  const nextDone = body.done === undefined ? true : body.done;

  const { project, user, skipWeekends } = await resolveProjectAndMember({
    username,
    project: projectInput,
  });
  const { date, dateKey } = parseAgentDate(dateInput);
  const { entry, previousDayEntry, tasks } = await loadDayContext(
    project.id,
    user.id,
    date,
    skipWeekends
  );

  const target = findTaskInList(tasks, taskIdentifier);
  const previousDone = target.done;

  if (previousDone === nextDone && entry) {
    return {
      date: dateKey,
      project,
      user,
      task: target,
      previousDone,
      done: nextDone,
      changed: false,
      summary: summarize(tasks),
    };
  }

  const nextTasks: StandupPlanTask[] = tasks.map((task, index) =>
    task.id === target.id
      ? { ...task, done: nextDone, sortOrder: index }
      : { ...task, sortOrder: index }
  );
  const updatedTask = nextTasks.find((task) => task.id === target.id)!;

  const skippedRollTaskIds = computeSkippedRollTaskIds(
    previousDayEntry,
    nextTasks,
    parseSkippedRollTaskIds(entry?.skippedRollTaskIds)
  );
  const summaryToday = tasksToSummaryToday(nextTasks);

  await prisma.dailyStandupEntry.upsert({
    where: {
      projectId_userId_date: {
        projectId: project.id,
        userId: user.id,
        date,
      },
    },
    update: {
      todayTasks: nextTasks,
      summaryToday,
      skippedRollTaskIds:
        skippedRollTaskIds.length > 0 ? skippedRollTaskIds : Prisma.DbNull,
    },
    create: {
      projectId: project.id,
      userId: user.id,
      date,
      todayTasks: nextTasks,
      summaryToday,
      skippedRollTaskIds:
        skippedRollTaskIds.length > 0 ? skippedRollTaskIds : Prisma.DbNull,
      isComplete: false,
    },
  });

  return {
    date: dateKey,
    project,
    user,
    task: updatedTask,
    previousDone,
    done: nextDone,
    changed: previousDone !== nextDone,
    summary: summarize(nextTasks),
  };
}
