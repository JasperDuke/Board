import type { Prisma } from "@prisma/client";

import { safeLogAudit } from "../auditLogger";
import prisma from "../db";
import { getNextIssueKey, isUniqueIssueKeyConflict } from "../issueKey";
import { sendAssigneeNotification } from "../issueNotifications";
import { getNextIssuePosition } from "../issuePosition";
import { logError } from "../logger";
import {
  AuditActorType,
  AuditEntityType,
  IssueHistoryField,
  IssuePriority,
  IssueStatus,
  IssueType,
  type Role,
} from "../prismaEnums";
import { AgentApiError } from "./errors";
import {
  parseIssuePriority,
  parseIssueStatus,
  parseIssueStatusList,
  parseIssueType,
  parseOptionalString,
  parseTicketUserRole,
  resolveEpic,
  resolveProject,
  resolveSprint,
  resolveTicket,
  resolveUser,
} from "./resolvers";
import {
  AGENT_TICKET_INCLUDE,
  serializeAgentTicket,
  type AgentTicketDTO,
  type AgentUserDTO,
} from "./serializers";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export async function listAgentUsers(params: {
  project?: string | null;
  search?: string | null;
}): Promise<{ users: AgentUserDTO[]; total: number }> {
  const search = params.search?.trim() || null;
  const project = await resolveProject(params.project, { required: false });

  if (project) {
    const members = await prisma.projectMember.findMany({
      where: {
        projectId: project.id,
        ...(search
          ? {
              user: {
                OR: [
                  { name: { contains: search, mode: "insensitive" } },
                  { email: { contains: search, mode: "insensitive" } },
                ],
              },
            }
          : {}),
      },
      select: {
        role: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        },
      },
      orderBy: { user: { name: "asc" } },
    });

    const users: AgentUserDTO[] = members.map((member) => ({
      id: member.user.id,
      name: member.user.name,
      email: member.user.email,
      role: member.user.role as Role,
      projectRole: member.role as Role,
    }));

    return { users, total: users.length };
  }

  const records = await prisma.user.findMany({
    where: search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
          ],
        }
      : undefined,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
    orderBy: { name: "asc" },
  });

  const users: AgentUserDTO[] = records.map((user) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role as Role,
  }));

  return { users, total: users.length };
}

export async function createAgentTicket(
  body: Record<string, unknown>
): Promise<{ ticket: AgentTicketDTO }> {
  const title = parseOptionalString(body.title, "title");
  if (!title) {
    throw new AgentApiError("VALIDATION_ERROR", "title is required.", 400);
  }

  const projectIdentifier = parseOptionalString(body.project, "project");
  const description = parseOptionalString(body.description, "description") ?? null;
  const reporterIdentifier = parseOptionalString(body.reporter, "reporter");
  const assigneeIdentifier = parseOptionalString(body.assignee, "assignee");
  const secondaryAssigneeIdentifier = parseOptionalString(
    body.secondaryAssignee,
    "secondaryAssignee"
  );
  const sprintIdentifier = parseOptionalString(body.sprint, "sprint");
  const epicIdentifier = parseOptionalString(body.epic, "epic");

  const type =
    body.type !== undefined && body.type !== null && body.type !== ""
      ? parseIssueType(body.type)
      : IssueType.TASK;

  const priority =
    body.priority !== undefined && body.priority !== null && body.priority !== ""
      ? parseIssuePriority(body.priority)
      : IssuePriority.MEDIUM;

  const status =
    body.status !== undefined && body.status !== null && body.status !== ""
      ? parseIssueStatus(body.status)
      : IssueStatus.TODO;

  let storyPoints: number | null = null;
  if (body.storyPoints !== undefined && body.storyPoints !== null && body.storyPoints !== "") {
    const parsed = Number(body.storyPoints);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new AgentApiError(
        "VALIDATION_ERROR",
        "storyPoints must be a non-negative number.",
        400
      );
    }
    storyPoints = parsed;
  }

  const project = await resolveProject(projectIdentifier, {
    required: true,
    includeSettings: true,
  });

  if (!project) {
    throw new AgentApiError("PROJECT_REQUIRED", "project is required.", 400);
  }

  const [reporter, assignee, secondaryAssignee, sprint, epic] = await Promise.all([
    reporterIdentifier
      ? resolveUser(reporterIdentifier, {
          projectId: project.id,
          fieldName: "reporter",
          requireProjectMember: false,
        })
      : Promise.resolve(null),
    assigneeIdentifier
      ? resolveUser(assigneeIdentifier, {
          projectId: project.id,
          fieldName: "assignee",
          requireProjectMember: true,
        })
      : Promise.resolve(null),
    secondaryAssigneeIdentifier
      ? resolveUser(secondaryAssigneeIdentifier, {
          projectId: project.id,
          fieldName: "secondaryAssignee",
          requireProjectMember: true,
        })
      : Promise.resolve(null),
    sprintIdentifier ? resolveSprint(project.id, sprintIdentifier) : Promise.resolve(null),
    epicIdentifier ? resolveEpic(project.id, epicIdentifier) : Promise.resolve(null),
  ]);

  const position = sprint
    ? await getNextIssuePosition(project.id, sprint.id, status)
    : undefined;

  let createdIssue: Awaited<ReturnType<typeof prisma.issue.create>> & Record<string, any>;
  let attempt = 0;

  while (true) {
    attempt += 1;
    try {
      const key = await getNextIssueKey(prisma, project.id, project.name);
      createdIssue = await prisma.issue.create({
        data: {
          projectId: project.id,
          key,
          title,
          description,
          type,
          priority,
          status,
          storyPoints,
          reporterId: reporter?.id ?? null,
          assigneeId: assignee?.id ?? null,
          secondaryAssigneeId: secondaryAssignee?.id ?? null,
          sprintId: sprint?.id ?? null,
          epicId: epic?.id ?? null,
          ...(position !== undefined ? { position } : {}),
        },
        include: AGENT_TICKET_INCLUDE,
      });
      break;
    } catch (error) {
      if (!isUniqueIssueKeyConflict(error) || attempt >= 5) {
        throw error;
      }
    }
  }

  await safeLogAudit({
    projectId: project.id,
    actorType: AuditActorType.AI,
    actorId: reporter?.id ?? null,
    action: "ISSUE_CREATED",
    entityType: AuditEntityType.ISSUE,
    entityId: createdIssue.id,
    summary: `Ticket ${createdIssue.key ?? createdIssue.title} created via Agent API`,
    after: {
      title: createdIssue.title,
      type: createdIssue.type,
      status: createdIssue.status,
      priority: createdIssue.priority,
      reporterId: createdIssue.reporterId,
      assigneeId: createdIssue.assigneeId,
      secondaryAssigneeId: createdIssue.secondaryAssigneeId,
      sprintId: createdIssue.sprintId,
      epicId: createdIssue.epicId,
    },
    metadata: { source: "agent_api" },
  });

  if (assignee) {
    try {
      await sendAssigneeNotification({
        project: {
          name: project.name,
          settings: "settings" in project ? (project.settings as any) ?? null : null,
        },
        issue: {
          id: createdIssue.id,
          key: createdIssue.key ?? null,
          title: createdIssue.title,
          status: createdIssue.status as IssueStatus,
        },
        assignee: {
          name: assignee.name,
          email: assignee.email,
        },
      });
    } catch (emailError) {
      logError("Agent API: failed to send assignee notification", emailError);
    }
  }

  return { ticket: serializeAgentTicket(createdIssue as any) };
}

export async function getAgentTicket(
  ticketIdOrKey: string,
  options: { project?: string | null } = {}
): Promise<{ ticket: AgentTicketDTO }> {
  const project = await resolveProject(options.project, { required: false });
  const issue = await resolveTicket(ticketIdOrKey, project?.id ?? null);
  return { ticket: serializeAgentTicket(issue as any) };
}

export async function listAgentTickets(params: {
  username?: string | null;
  role?: string | null;
  reporter?: string | null;
  assignee?: string | null;
  secondaryAssignee?: string | null;
  status?: string | null;
  excludeStatus?: string | null;
  type?: string | null;
  priority?: string | null;
  project?: string | null;
  sprint?: string | null;
  search?: string | null;
  limit?: string | null;
  offset?: string | null;
}): Promise<{ tickets: AgentTicketDTO[]; total: number; limit: number; offset: number }> {
  const project = await resolveProject(params.project, { required: false });
  const conditions: Prisma.IssueWhereInput[] = [];

  if (project) {
    conditions.push({ projectId: project.id });
  }

  const username = params.username?.trim() || null;
  if (username) {
    const user = await resolveUser(username, {
      projectId: project?.id,
      fieldName: "username",
    });
    const roleFilter = parseTicketUserRole(params.role ?? null);

    if (roleFilter === "any") {
      conditions.push({
        OR: [
          { reporterId: user.id },
          { assigneeId: user.id },
          { secondaryAssigneeId: user.id },
        ],
      });
    } else if (roleFilter === "assigned") {
      conditions.push({
        OR: [{ assigneeId: user.id }, { secondaryAssigneeId: user.id }],
      });
    } else if (roleFilter === "assignee") {
      conditions.push({ assigneeId: user.id });
    } else if (roleFilter === "secondaryAssignee") {
      conditions.push({ secondaryAssigneeId: user.id });
    } else if (roleFilter === "reporter") {
      conditions.push({ reporterId: user.id });
    }
  }

  if (params.reporter?.trim()) {
    const reporter = await resolveUser(params.reporter, {
      projectId: project?.id,
      fieldName: "reporter",
    });
    conditions.push({ reporterId: reporter.id });
  }

  if (params.assignee?.trim()) {
    const assignee = await resolveUser(params.assignee, {
      projectId: project?.id,
      fieldName: "assignee",
    });
    conditions.push({ assigneeId: assignee.id });
  }

  if (params.secondaryAssignee?.trim()) {
    const secondaryAssignee = await resolveUser(params.secondaryAssignee, {
      projectId: project?.id,
      fieldName: "secondaryAssignee",
    });
    conditions.push({ secondaryAssigneeId: secondaryAssignee.id });
  }

  if (params.status?.trim()) {
    const statuses = parseIssueStatusList(params.status, "status");
    conditions.push({ status: { in: statuses } });
  }

  if (params.excludeStatus?.trim()) {
    const excluded = parseIssueStatusList(params.excludeStatus, "excludeStatus");
    conditions.push({ status: { notIn: excluded } });
  }

  if (params.type?.trim()) {
    conditions.push({ type: parseIssueType(params.type) });
  }

  if (params.priority?.trim()) {
    conditions.push({ priority: parseIssuePriority(params.priority) });
  }

  if (params.sprint?.trim()) {
    const sprintTerm = params.sprint.trim();
    conditions.push({
      sprint: {
        OR: [
          { id: sprintTerm },
          { name: { equals: sprintTerm, mode: "insensitive" } },
        ],
      },
    });
  }

  if (params.search?.trim()) {
    const term = params.search.trim();
    conditions.push({
      OR: [
        { key: { contains: term, mode: "insensitive" } },
        { title: { contains: term, mode: "insensitive" } },
        { description: { contains: term, mode: "insensitive" } },
      ],
    });
  }

  let limit = DEFAULT_LIMIT;
  if (params.limit !== undefined && params.limit !== null && params.limit !== "") {
    const parsedLimit = Number.parseInt(params.limit, 10);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      throw new AgentApiError("VALIDATION_ERROR", "limit must be a positive integer.", 400);
    }
    limit = Math.min(parsedLimit, MAX_LIMIT);
  }

  let offset = 0;
  if (params.offset !== undefined && params.offset !== null && params.offset !== "") {
    const parsedOffset = Number.parseInt(params.offset, 10);
    if (!Number.isFinite(parsedOffset) || parsedOffset < 0) {
      throw new AgentApiError(
        "VALIDATION_ERROR",
        "offset must be a non-negative integer.",
        400
      );
    }
    offset = parsedOffset;
  }

  const where: Prisma.IssueWhereInput =
    conditions.length > 0 ? { AND: conditions } : {};

  const [issues, total] = await Promise.all([
    prisma.issue.findMany({
      where,
      include: AGENT_TICKET_INCLUDE,
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      take: limit,
      skip: offset,
    }),
    prisma.issue.count({ where }),
  ]);

  return {
    tickets: issues.map((issue) => serializeAgentTicket(issue as any)),
    total,
    limit,
    offset,
  };
}

export async function updateAgentTicketStatus(
  ticketIdOrKey: string,
  body: Record<string, unknown>,
  options: { project?: string | null } = {}
): Promise<{
  ticket: AgentTicketDTO;
  previousStatus: IssueStatus;
  status: IssueStatus;
  changed: boolean;
}> {
  const nextStatus = parseIssueStatus(body.status, "status");
  const actorIdentifier = parseOptionalString(body.updatedBy, "updatedBy");
  const project = await resolveProject(options.project, { required: false });
  const existing = await resolveTicket(ticketIdOrKey, project?.id ?? null);
  const previousStatus = existing.status as IssueStatus;

  if (previousStatus === nextStatus) {
    return {
      ticket: serializeAgentTicket(existing as any),
      previousStatus,
      status: nextStatus,
      changed: false,
    };
  }

  const actor = actorIdentifier
    ? await resolveUser(actorIdentifier, {
        projectId: existing.projectId,
        fieldName: "updatedBy",
      })
    : null;

  const updated = await prisma.$transaction(async (tx) => {
    const issue = await tx.issue.update({
      where: { id: existing.id },
      data: { status: nextStatus },
      include: AGENT_TICKET_INCLUDE,
    });

    await tx.issueHistory.create({
      data: {
        issueId: existing.id,
        changedById: actor?.id ?? null,
        field: IssueHistoryField.STATUS,
        oldValue: previousStatus,
        newValue: nextStatus,
      },
    });

    return issue;
  });

  await safeLogAudit({
    projectId: existing.projectId,
    actorType: AuditActorType.AI,
    actorId: actor?.id ?? null,
    action: "ISSUE_UPDATED",
    entityType: AuditEntityType.ISSUE,
    entityId: existing.id,
    summary: `Updated status from ${previousStatus} to ${nextStatus} via Agent API`,
    before: { status: previousStatus },
    after: { status: nextStatus },
    metadata: { source: "agent_api" },
  });

  return {
    ticket: serializeAgentTicket(updated as any),
    previousStatus,
    status: nextStatus,
    changed: true,
  };
}
