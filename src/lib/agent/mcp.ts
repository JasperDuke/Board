import { IssuePriority, IssueStatus, IssueType, SprintStatus } from "../prismaEnums";
import { logError } from "../logger";
import {
  createAgentDailyTask,
  getAgentDailyTasks,
  updateAgentDailyTaskStatus,
} from "./dailyTasks";
import { AgentApiError } from "./errors";
import { getAgentBlockers, getAgentSprintDevSummary } from "./reports";
import { getAgentSprintOverview, listAgentSprints } from "./sprints";
import {
  createAgentTicket,
  getAgentTicket,
  listAgentTickets,
  listAgentUsers,
  updateAgentTicketStatus,
} from "./service";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export const MCP_SERVER_INFO = {
  name: "bboard-agent-mcp",
  version: "1.0.0",
} as const;

export type JsonRpcId = string | number | null;

export type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
};

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
};

const STATUS_VALUES = Object.values(IssueStatus);
const TYPE_VALUES = Object.values(IssueType);
const PRIORITY_VALUES = Object.values(IssuePriority);
const SPRINT_STATUS_VALUES = Object.values(SprintStatus);

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "list_users",
    description:
      "List available users so you can select reporter, assignee, or secondaryAssignee when creating or filtering tickets. Pass project to list only members of that project.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Optional project ID or key (e.g. 'AP') to scope users to project members.",
        },
        search: {
          type: "string",
          description: "Optional search string matching user name or email.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "create_ticket",
    description:
      "Create a new ticket (story, bug, or task). You can set reporter, assignee, and secondaryAssignee using user ID, email, or name. Call list_users first if unsure of exact user names.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Ticket title (required).",
        },
        description: {
          type: "string",
          description: "Detailed ticket description (supports markdown).",
        },
        project: {
          type: "string",
          description:
            "Project ID or key (e.g. 'AP'). Optional if a default project is configured or only one active project exists.",
        },
        type: {
          type: "string",
          enum: TYPE_VALUES,
          description: "Ticket type. Defaults to TASK.",
        },
        priority: {
          type: "string",
          enum: PRIORITY_VALUES,
          description: "Ticket priority. Defaults to MEDIUM.",
        },
        status: {
          type: "string",
          enum: STATUS_VALUES,
          description: "Initial ticket status. Defaults to TODO.",
        },
        reporter: {
          type: "string",
          description: "Reporter user ID, email, or name.",
        },
        assignee: {
          type: "string",
          description: "Primary assignee user ID, email, or name (must be a project member).",
        },
        secondaryAssignee: {
          type: "string",
          description: "Secondary (2nd) assignee user ID, email, or name (must be a project member).",
        },
        sprint: {
          type: "string",
          description: "Optional sprint ID or exact name.",
        },
        epic: {
          type: "string",
          description: "Optional epic ID or exact title.",
        },
        storyPoints: {
          type: "number",
          description: "Optional non-negative story point estimate.",
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "list_tickets",
    description:
      "List and filter tickets. Use this to answer questions like 'what are my tickets?', 'what am I assigned to?', 'what is left to do?', or 'what is in review?'.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description:
            "User ID, email, or name. By default returns tickets where the user is reporter, assignee, or secondaryAssignee.",
        },
        role: {
          type: "string",
          enum: ["any", "assigned", "assignee", "secondaryAssignee", "reporter"],
          description:
            "Narrows how username is matched: 'any' (default), 'assigned' (primary or 2nd assignee), 'assignee', 'secondaryAssignee', or 'reporter'.",
        },
        reporter: {
          type: "string",
          description: "Filter by reporter (user ID, email, or name).",
        },
        assignee: {
          type: "string",
          description: "Filter by primary assignee (user ID, email, or name).",
        },
        secondaryAssignee: {
          type: "string",
          description: "Filter by secondary assignee (user ID, email, or name).",
        },
        status: {
          type: "string",
          description:
            "Filter by status or comma-separated statuses (e.g. 'TODO', 'TODO,IN_REVIEW'). Allowed: TODO, IN_PROGRESS, IN_REVIEW, DONE.",
        },
        excludeStatus: {
          type: "string",
          description:
            "Exclude status or comma-separated statuses (e.g. 'DONE' to find remaining/open tickets).",
        },
        type: {
          type: "string",
          enum: TYPE_VALUES,
          description: "Filter by ticket type.",
        },
        priority: {
          type: "string",
          enum: PRIORITY_VALUES,
          description: "Filter by ticket priority.",
        },
        project: {
          type: "string",
          description: "Filter by project ID or key (e.g. 'AP').",
        },
        sprint: {
          type: "string",
          description: "Filter by sprint ID or exact name.",
        },
        search: {
          type: "string",
          description: "Search text in ticket key, title, or description.",
        },
        limit: {
          type: "integer",
          description: "Maximum number of tickets to return (default 50, max 100).",
        },
        offset: {
          type: "integer",
          description: "Number of tickets to skip for pagination (default 0).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_ticket",
    description: "Get full details of a single ticket by its ID or key (e.g. 'A-629').",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: {
          type: "string",
          description: "Ticket ID or key (e.g. 'A-629').",
        },
        project: {
          type: "string",
          description:
            "Optional project ID or key to disambiguate if the same ticket key exists in multiple projects.",
        },
      },
      required: ["ticketId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "update_ticket_status",
    description:
      "Update the status of a ticket by ID or key. Records status history and an AI audit log entry.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: {
          type: "string",
          description: "Ticket ID or key (e.g. 'A-629').",
        },
        status: {
          type: "string",
          enum: STATUS_VALUES,
          description: "New status: TODO, IN_PROGRESS, IN_REVIEW, or DONE.",
        },
        updatedBy: {
          type: "string",
          description: "Optional user ID, email, or name to record as the person who requested the change.",
        },
        project: {
          type: "string",
          description: "Optional project ID or key to disambiguate duplicate ticket keys.",
        },
      },
      required: ["ticketId", "status"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_daily_tasks",
    description:
      "Read a user's daily stand-up tasks for a specific day (defaults to today). Automatically includes unfinished tasks rolled over from the previous stand-up day, plus yesterday's task summary.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "User ID, email, or name (must be a project member).",
        },
        date: {
          type: "string",
          description:
            "Optional target date in YYYY-MM-DD format, or 'today', 'yesterday', 'tomorrow'. Defaults to today.",
        },
        project: {
          type: "string",
          description:
            "Optional project ID or key. Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
      },
      required: ["username"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "create_daily_task",
    description:
      "Create a new daily stand-up task for a user on a specified day (defaults to today). Preserves existing tasks and rolled-over tasks for that day.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "User ID, email, or name (must be a project member).",
        },
        text: {
          type: "string",
          description: "Task description text (required).",
        },
        date: {
          type: "string",
          description:
            "Day to schedule the task on: YYYY-MM-DD, 'today', 'yesterday', or 'tomorrow'. Defaults to today.",
        },
        deadline: {
          type: "string",
          description: "Optional deadline date in YYYY-MM-DD format (or 'today'/'tomorrow').",
        },
        project: {
          type: "string",
          description:
            "Optional project ID or key. Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
      },
      required: ["username", "text"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "update_daily_task_status",
    description:
      "Mark a user's daily stand-up task as finished (done: true) or not finished (done: false). Accepts either the task UUID (from get_daily_tasks) or matching task text.",
    inputSchema: {
      type: "object",
      properties: {
        username: {
          type: "string",
          description: "User ID, email, or name (must be a project member).",
        },
        taskId: {
          type: "string",
          description: "Task ID (from get_daily_tasks) or unique matching task text.",
        },
        done: {
          type: "boolean",
          description: "Set true to mark finished (default), or false to mark unfinished.",
        },
        date: {
          type: "string",
          description:
            "Optional date of the task in YYYY-MM-DD format, or 'today', 'yesterday', 'tomorrow'. Defaults to today.",
        },
        project: {
          type: "string",
          description:
            "Optional project ID or key. Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
      },
      required: ["username", "taskId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_sprint_overview",
    description:
      "Get the current active sprint (or a specific sprint by ID/name) along with close date (endDate), days remaining, total tickets in the sprint, breakdown by status/type/priority, bug count, open bug count, bug rate percentage, completion rate, story points, and project backlog totals (including backlog bug counts).",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description:
            "Optional project ID or key (e.g. 'AP'). Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
        sprint: {
          type: "string",
          description:
            "Optional sprint ID or exact name (e.g. 'Sprint 36'). If omitted, returns the currently ACTIVE sprint.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_sprints",
    description:
      "List sprints in a project (active, planned, or completed) with their start/end dates and ticket counts.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description:
            "Optional project ID or key (e.g. 'AP'). Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
        status: {
          type: "string",
          enum: SPRINT_STATUS_VALUES,
          description: "Optional filter by sprint status: PLANNED, ACTIVE, or COMPLETED.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_blockers",
    description:
      "Get reported blockers (and optionally dependencies) from daily stand-up entries. Filters out empty or placeholder entries like 'none' or 'N/A' and includes linked tickets.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description:
            "Optional project ID, key (e.g. 'AP'), or name (e.g. 'Atenxion'). Pass 'all' to search across all projects. Defaults to AGENT_DEFAULT_PROJECT if set.",
        },
        username: {
          type: "string",
          description: "Optional user ID, email, or name to filter blockers reported by a specific person.",
        },
        date: {
          type: "string",
          description: "Optional single date: YYYY-MM-DD, 'today', 'yesterday', or 'tomorrow'.",
        },
        from: {
          type: "string",
          description: "Optional start date of range (YYYY-MM-DD or 'today'/'yesterday').",
        },
        to: {
          type: "string",
          description: "Optional end date of range (YYYY-MM-DD or 'today'/'yesterday').",
        },
        days: {
          type: "integer",
          description: "Number of recent days to look back when date/from/to are omitted (default 7, max 90).",
        },
        includeDependencies: {
          type: "boolean",
          description: "Include stand-up dependencies alongside blockers (default true).",
        },
        limit: {
          type: "integer",
          description: "Maximum number of blocker entries to return (default 50, max 200).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_sprint_dev_summary",
    description:
      "Get a per-developer summary of ticket counts, completed tickets (by type: STORY/BUG/TASK), statuses, story points, and completion rate in a specific sprint (defaults to the currently ACTIVE sprint). Also shows secondary assignee counts and unassigned tickets.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description:
            "Optional project ID, key (e.g. 'AP'), or name. Uses AGENT_DEFAULT_PROJECT or the single active project if omitted.",
        },
        sprint: {
          type: "string",
          description:
            "Optional sprint ID or exact name (e.g. 'Sprint 36'). If omitted, uses the currently ACTIVE sprint.",
        },
        username: {
          type: "string",
          description: "Optional user ID, email, or name to filter the summary to a single developer.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const toOptionalString = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
};

const jsonRpcError = (
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: {
    code,
    message,
    ...(data !== undefined ? { data } : {}),
  },
});

const toolSuccess = (payload: unknown) => ({
  content: [
    {
      type: "text",
      text: JSON.stringify(payload, null, 2),
    },
  ],
  isError: false,
});

const toolError = (code: string, message: string, details?: Record<string, unknown>) => ({
  content: [
    {
      type: "text",
      text: JSON.stringify(
        {
          error: {
            code,
            message,
            ...(details ? { details } : {}),
          },
        },
        null,
        2
      ),
    },
  ],
  isError: true,
});

async function executeTool(
  name: string,
  args: Record<string, unknown>
): Promise<ReturnType<typeof toolSuccess>> {
  try {
    switch (name) {
      case "list_users": {
        const result = await listAgentUsers({
          project: toOptionalString(args.project),
          search: toOptionalString(args.search),
        });
        return toolSuccess(result);
      }

      case "create_ticket": {
        const result = await createAgentTicket(args);
        return toolSuccess(result);
      }

      case "list_tickets": {
        const result = await listAgentTickets({
          username: toOptionalString(args.username),
          role: toOptionalString(args.role),
          reporter: toOptionalString(args.reporter),
          assignee: toOptionalString(args.assignee),
          secondaryAssignee: toOptionalString(args.secondaryAssignee),
          status: toOptionalString(args.status),
          excludeStatus: toOptionalString(args.excludeStatus),
          type: toOptionalString(args.type),
          priority: toOptionalString(args.priority),
          project: toOptionalString(args.project),
          sprint: toOptionalString(args.sprint),
          search: toOptionalString(args.search),
          limit: toOptionalString(args.limit),
          offset: toOptionalString(args.offset),
        });
        return toolSuccess(result);
      }

      case "get_ticket": {
        const ticketId = toOptionalString(args.ticketId);
        if (!ticketId) {
          return toolError("VALIDATION_ERROR", "ticketId is required.");
        }
        const result = await getAgentTicket(ticketId, {
          project: toOptionalString(args.project),
        });
        return toolSuccess(result);
      }

      case "update_ticket_status": {
        const ticketId = toOptionalString(args.ticketId);
        if (!ticketId) {
          return toolError("VALIDATION_ERROR", "ticketId is required.");
        }
        const result = await updateAgentTicketStatus(ticketId, args, {
          project: toOptionalString(args.project),
        });
        return toolSuccess(result);
      }

      case "get_daily_tasks": {
        const result = await getAgentDailyTasks({
          username: toOptionalString(args.username),
          date: toOptionalString(args.date),
          project: toOptionalString(args.project),
        });
        return toolSuccess(result);
      }

      case "create_daily_task": {
        const result = await createAgentDailyTask(args);
        return toolSuccess(result);
      }

      case "update_daily_task_status": {
        const taskId = toOptionalString(args.taskId);
        if (!taskId) {
          return toolError("VALIDATION_ERROR", "taskId is required.");
        }
        const result = await updateAgentDailyTaskStatus(taskId, args);
        return toolSuccess(result);
      }

      case "get_sprint_overview": {
        const result = await getAgentSprintOverview({
          project: toOptionalString(args.project),
          sprint: toOptionalString(args.sprint),
        });
        return toolSuccess(result);
      }

      case "list_sprints": {
        const result = await listAgentSprints({
          project: toOptionalString(args.project),
          status: toOptionalString(args.status),
        });
        return toolSuccess(result);
      }

      case "get_blockers": {
        const result = await getAgentBlockers({
          project: toOptionalString(args.project),
          username: toOptionalString(args.username),
          date: toOptionalString(args.date),
          from: toOptionalString(args.from),
          to: toOptionalString(args.to),
          days: toOptionalString(args.days),
          includeDependencies:
            typeof args.includeDependencies === "boolean" ? args.includeDependencies : true,
          limit: toOptionalString(args.limit),
        });
        return toolSuccess(result);
      }

      case "get_sprint_dev_summary": {
        const result = await getAgentSprintDevSummary({
          project: toOptionalString(args.project),
          sprint: toOptionalString(args.sprint),
          username: toOptionalString(args.username),
        });
        return toolSuccess(result);
      }

      default:
        return toolError("UNKNOWN_TOOL", `Unknown tool "${name}".`);
    }
  } catch (error) {
    if (error instanceof AgentApiError) {
      return toolError(error.code, error.message, error.details);
    }

    logError(`MCP tool error: ${name}`, error);
    return toolError("INTERNAL_ERROR", "An unexpected error occurred while executing the tool.");
  }
}

export async function handleMcpMessage(
  raw: unknown
): Promise<JsonRpcResponse | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return jsonRpcError(null, -32600, "Invalid Request: expected a JSON-RPC 2.0 object.");
  }

  const msg = raw as Record<string, unknown>;
  const id: JsonRpcId | undefined =
    typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null
      ? (msg.id as JsonRpcId)
      : undefined;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !msg.method) {
    return jsonRpcError(id ?? null, -32600, "Invalid Request: jsonrpc '2.0' and method are required.");
  }

  const { method } = msg;
  const params =
    msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
      ? (msg.params as Record<string, unknown>)
      : {};

  // Notifications have no id and expect no JSON-RPC response body.
  if (id === undefined || method.startsWith("notifications/")) {
    return null;
  }

  switch (method) {
    case "initialize": {
      const requestedVersion =
        typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
        requestedVersion
      )
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: MCP_SERVER_INFO,
        },
      };
    }

    case "ping":
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };

    case "tools/call": {
      const toolName = typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return jsonRpcError(id, -32602, "Invalid params: tool name is required.");
      }

      const known = MCP_TOOLS.some((tool) => tool.name === toolName);
      if (!known) {
        return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
      }

      const toolArgs =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};

      const result = await executeTool(toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}
