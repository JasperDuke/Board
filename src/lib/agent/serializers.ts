import type {
  EpicStatus,
  IssuePriority,
  IssueStatus,
  IssueType,
  Role,
  SprintStatus,
} from "../prismaEnums";

export type AgentUserSummary = {
  id: string;
  name: string;
  email: string;
};

export type AgentUserDTO = AgentUserSummary & {
  role: Role;
  projectRole?: Role;
};

export type AgentTicketDTO = {
  id: string;
  key: string | null;
  title: string;
  description: string | null;
  type: IssueType;
  status: IssueStatus;
  priority: IssuePriority;
  storyPoints: number | null;
  project: {
    id: string;
    key: string;
    name: string;
  };
  sprint: {
    id: string;
    name: string;
    status: SprintStatus;
  } | null;
  epic: {
    id: string;
    title: string;
    status: EpicStatus;
  } | null;
  reporter: AgentUserSummary | null;
  assignee: AgentUserSummary | null;
  secondaryAssignee: AgentUserSummary | null;
  createdAt: string;
  updatedAt: string;
};

export const AGENT_USER_SELECT = {
  id: true,
  name: true,
  email: true,
} as const;

export const AGENT_TICKET_INCLUDE = {
  project: {
    select: {
      id: true,
      key: true,
      name: true,
    },
  },
  sprint: {
    select: {
      id: true,
      name: true,
      status: true,
    },
  },
  epic: {
    select: {
      id: true,
      title: true,
      status: true,
    },
  },
  reporter: {
    select: AGENT_USER_SELECT,
  },
  assignee: {
    select: AGENT_USER_SELECT,
  },
  secondaryAssignee: {
    select: AGENT_USER_SELECT,
  },
} as const;

export type AgentTicketRecord = {
  id: string;
  key: string | null;
  title: string;
  description: string | null;
  type: string;
  status: string;
  priority: string;
  storyPoints: number | null;
  project: { id: string; key: string; name: string };
  sprint: { id: string; name: string; status: string } | null;
  epic: { id: string; title: string; status: string } | null;
  reporter: AgentUserSummary | null;
  assignee: AgentUserSummary | null;
  secondaryAssignee: AgentUserSummary | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

const toIsoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : value;

export function serializeAgentTicket(issue: AgentTicketRecord): AgentTicketDTO {
  return {
    id: issue.id,
    key: issue.key ?? null,
    title: issue.title,
    description: issue.description ?? null,
    type: issue.type as IssueType,
    status: issue.status as IssueStatus,
    priority: issue.priority as IssuePriority,
    storyPoints: issue.storyPoints ?? null,
    project: {
      id: issue.project.id,
      key: issue.project.key,
      name: issue.project.name,
    },
    sprint: issue.sprint
      ? {
          id: issue.sprint.id,
          name: issue.sprint.name,
          status: issue.sprint.status as SprintStatus,
        }
      : null,
    epic: issue.epic
      ? {
          id: issue.epic.id,
          title: issue.epic.title,
          status: issue.epic.status as EpicStatus,
        }
      : null,
    reporter: issue.reporter
      ? {
          id: issue.reporter.id,
          name: issue.reporter.name,
          email: issue.reporter.email,
        }
      : null,
    assignee: issue.assignee
      ? {
          id: issue.assignee.id,
          name: issue.assignee.name,
          email: issue.assignee.email,
        }
      : null,
    secondaryAssignee: issue.secondaryAssignee
      ? {
          id: issue.secondaryAssignee.id,
          name: issue.secondaryAssignee.name,
          email: issue.secondaryAssignee.email,
        }
      : null,
    createdAt: toIsoString(issue.createdAt),
    updatedAt: toIsoString(issue.updatedAt),
  };
}
