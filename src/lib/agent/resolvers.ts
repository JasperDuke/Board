import prisma from "../db";
import { IssuePriority, IssueStatus, IssueType } from "../prismaEnums";
import { AgentApiError } from "./errors";
import { AGENT_TICKET_INCLUDE, AGENT_USER_SELECT, type AgentUserSummary } from "./serializers";

const STATUS_ALIASES: Record<string, IssueStatus> = {
  TODO: IssueStatus.TODO,
  TO_DO: IssueStatus.TODO,
  IN_PROGRESS: IssueStatus.IN_PROGRESS,
  INPROGRESS: IssueStatus.IN_PROGRESS,
  IN_REVIEW: IssueStatus.IN_REVIEW,
  INREVIEW: IssueStatus.IN_REVIEW,
  DONE: IssueStatus.DONE,
};

const normalizeToken = (value: string): string =>
  value.trim().toUpperCase().replace(/[\s-]+/g, "_");

export function parseIssueStatus(value: unknown, fieldName = "status"): IssueStatus {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `${fieldName} must be one of: ${Object.values(IssueStatus).join(", ")}.`,
      400
    );
  }

  const normalized = normalizeToken(value);
  const resolved = STATUS_ALIASES[normalized];

  if (!resolved) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `Invalid ${fieldName} "${value}". Allowed values: ${Object.values(IssueStatus).join(", ")}.`,
      400
    );
  }

  return resolved;
}

export function parseIssueStatusList(
  value: string,
  fieldName = "status"
): IssueStatus[] {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `${fieldName} must include at least one of: ${Object.values(IssueStatus).join(", ")}.`,
      400
    );
  }

  const unique = new Set<IssueStatus>();
  for (const part of parts) {
    unique.add(parseIssueStatus(part, fieldName));
  }

  return Array.from(unique);
}

export function parseIssueType(value: unknown, fieldName = "type"): IssueType {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `${fieldName} must be one of: ${Object.values(IssueType).join(", ")}.`,
      400
    );
  }

  const normalized = normalizeToken(value);
  const allowed = Object.values(IssueType) as string[];

  if (!allowed.includes(normalized)) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `Invalid ${fieldName} "${value}". Allowed values: ${allowed.join(", ")}.`,
      400
    );
  }

  return normalized as IssueType;
}

export function parseIssuePriority(value: unknown, fieldName = "priority"): IssuePriority {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `${fieldName} must be one of: ${Object.values(IssuePriority).join(", ")}.`,
      400
    );
  }

  const normalized = normalizeToken(value);
  const allowed = Object.values(IssuePriority) as string[];

  if (!allowed.includes(normalized)) {
    throw new AgentApiError(
      "VALIDATION_ERROR",
      `Invalid ${fieldName} "${value}". Allowed values: ${allowed.join(", ")}.`,
      400
    );
  }

  return normalized as IssuePriority;
}

export type TicketUserRoleFilter =
  | "any"
  | "assigned"
  | "assignee"
  | "secondaryAssignee"
  | "reporter";

export function parseTicketUserRole(value: string | null): TicketUserRoleFilter {
  if (!value || !value.trim()) {
    return "any";
  }

  const normalized = normalizeToken(value);
  switch (normalized) {
    case "ANY":
    case "ALL":
      return "any";
    case "ASSIGNED":
      return "assigned";
    case "ASSIGNEE":
    case "PRIMARY":
    case "PRIMARY_ASSIGNEE":
      return "assignee";
    case "SECONDARY":
    case "SECONDARY_ASSIGNEE":
    case "SECONDARYASSIGNEE":
    case "2ND_ASSIGNEE":
      return "secondaryAssignee";
    case "REPORTER":
    case "CREATED":
      return "reporter";
    default:
      throw new AgentApiError(
        "VALIDATION_ERROR",
        `Invalid role "${value}". Allowed values: any, assigned, assignee, secondaryAssignee, reporter.`,
        400
      );
  }
}

export function parseOptionalString(
  value: unknown,
  fieldName: string
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new AgentApiError("VALIDATION_ERROR", `${fieldName} must be a string.`, 400);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function resolveProject(
  identifier: string | null | undefined,
  options: { required?: boolean; includeSettings?: boolean } = {}
) {
  const trimmed = identifier?.trim() || null;
  const fallback =
    !trimmed && options.required ? process.env.AGENT_DEFAULT_PROJECT?.trim() || null : null;
  const target = trimmed ?? fallback;

  const include = options.includeSettings ? { settings: true } : undefined;

  if (!target) {
    if (!options.required) {
      return null;
    }

    const activeProjects = await prisma.project.findMany({
      where: { isArchived: false },
      include,
      orderBy: { createdAt: "asc" },
      take: 2,
    });

    if (activeProjects.length === 1) {
      return activeProjects[0];
    }

    throw new AgentApiError(
      "PROJECT_REQUIRED",
      "project (id or key) is required when multiple projects exist or no default project is configured.",
      400
    );
  }

  const project = await prisma.project.findFirst({
    where: {
      OR: [
        { id: target },
        { key: { equals: target, mode: "insensitive" } },
        { name: { equals: target, mode: "insensitive" } },
      ],
    },
    include,
  });

  if (project) {
    return project;
  }

  const partialMatches = await prisma.project.findMany({
    where: {
      name: { contains: target, mode: "insensitive" },
    },
    include,
    take: 2,
  });

  if (partialMatches.length === 1) {
    return partialMatches[0];
  }

  throw new AgentApiError(
    "PROJECT_NOT_FOUND",
    partialMatches.length > 1
      ? `Multiple projects match "${target}". Provide an exact project id or key.`
      : `Project "${target}" was not found.`,
    partialMatches.length > 1 ? 409 : 404
  );
}

const findMatchingUsers = async (
  identifier: string,
  projectId?: string
): Promise<AgentUserSummary[]> => {
  const scopeFilter = projectId
    ? { projectMemberships: { some: { projectId } } }
    : {};

  const exactMatches = await prisma.user.findMany({
    where: {
      AND: [
        scopeFilter,
        {
          OR: [
            { id: identifier },
            { email: { equals: identifier, mode: "insensitive" } },
            { name: { equals: identifier, mode: "insensitive" } },
          ],
        },
      ],
    },
    select: AGENT_USER_SELECT,
    take: 10,
  });

  if (exactMatches.length > 0) {
    return exactMatches;
  }

  return prisma.user.findMany({
    where: {
      AND: [
        scopeFilter,
        {
          OR: [
            { name: { contains: identifier, mode: "insensitive" } },
            { email: { contains: identifier, mode: "insensitive" } },
          ],
        },
      ],
    },
    select: AGENT_USER_SELECT,
    take: 10,
  });
};

export async function resolveUser(
  identifier: string,
  options: {
    projectId?: string;
    fieldName?: string;
    requireProjectMember?: boolean;
  } = {}
): Promise<AgentUserSummary> {
  const trimmed = identifier.trim();
  const fieldName = options.fieldName ?? "user";

  if (!trimmed) {
    throw new AgentApiError("VALIDATION_ERROR", `${fieldName} must not be empty.`, 400);
  }

  if (options.projectId && options.requireProjectMember) {
    const memberMatches = await findMatchingUsers(trimmed, options.projectId);

    if (memberMatches.length === 1) {
      return memberMatches[0];
    }

    if (memberMatches.length > 1) {
      throw new AgentApiError(
        "AMBIGUOUS_USER",
        `Multiple project members match ${fieldName} "${trimmed}". Provide an exact user id or email.`,
        409,
        { candidates: memberMatches }
      );
    }

    const globalMatches = await findMatchingUsers(trimmed);
    if (globalMatches.length > 0) {
      throw new AgentApiError(
        "USER_NOT_PROJECT_MEMBER",
        `${fieldName} "${trimmed}" is not a member of this project.`,
        400,
        { candidates: globalMatches }
      );
    }

    throw new AgentApiError(
      "USER_NOT_FOUND",
      `${fieldName} "${trimmed}" was not found.`,
      404
    );
  }

  const matches = await findMatchingUsers(trimmed);

  if (matches.length === 1) {
    return matches[0];
  }

  if (matches.length > 1) {
    throw new AgentApiError(
      "AMBIGUOUS_USER",
      `Multiple users match ${fieldName} "${trimmed}". Provide an exact user id or email.`,
      409,
      { candidates: matches }
    );
  }

  throw new AgentApiError(
    "USER_NOT_FOUND",
    `${fieldName} "${trimmed}" was not found.`,
    404
  );
}

export async function resolveSprint(projectId: string, identifier: string) {
  const trimmed = identifier.trim();

  const sprint = await prisma.sprint.findFirst({
    where: {
      projectId,
      OR: [
        { id: trimmed },
        { name: { equals: trimmed, mode: "insensitive" } },
      ],
    },
    select: { id: true, name: true, status: true },
  });

  if (!sprint) {
    throw new AgentApiError(
      "SPRINT_NOT_FOUND",
      `Sprint "${trimmed}" was not found in this project.`,
      404
    );
  }

  return sprint;
}

export async function resolveEpic(projectId: string, identifier: string) {
  const trimmed = identifier.trim();

  const epic = await prisma.epic.findFirst({
    where: {
      projectId,
      OR: [
        { id: trimmed },
        { title: { equals: trimmed, mode: "insensitive" } },
      ],
    },
    select: { id: true, title: true, status: true },
  });

  if (!epic) {
    throw new AgentApiError(
      "EPIC_NOT_FOUND",
      `Epic "${trimmed}" was not found in this project.`,
      404
    );
  }

  return epic;
}

export async function resolveTicket(
  ticketIdOrKey: string,
  projectId?: string | null
) {
  const trimmed = ticketIdOrKey.trim();

  if (!trimmed) {
    throw new AgentApiError("VALIDATION_ERROR", "ticketId is required.", 400);
  }

  const byId = await prisma.issue.findUnique({
    where: { id: trimmed },
    include: AGENT_TICKET_INCLUDE,
  });

  if (byId) {
    if (projectId && byId.projectId !== projectId) {
      throw new AgentApiError(
        "TICKET_NOT_FOUND",
        `Ticket "${trimmed}" was not found in the specified project.`,
        404
      );
    }
    return byId;
  }

  const byKey = await prisma.issue.findMany({
    where: {
      key: { equals: trimmed, mode: "insensitive" },
      ...(projectId ? { projectId } : {}),
    },
    include: AGENT_TICKET_INCLUDE,
    take: 5,
  });

  if (byKey.length === 1) {
    return byKey[0];
  }

  if (byKey.length > 1) {
    throw new AgentApiError(
      "AMBIGUOUS_TICKET",
      `Multiple tickets match key "${trimmed}". Pass the project query parameter to disambiguate.`,
      409,
      {
        candidates: byKey.map((ticket) => ({
          id: ticket.id,
          key: ticket.key,
          title: ticket.title,
          project: ticket.project,
        })),
      }
    );
  }

  throw new AgentApiError("TICKET_NOT_FOUND", `Ticket "${trimmed}" was not found.`, 404);
}
