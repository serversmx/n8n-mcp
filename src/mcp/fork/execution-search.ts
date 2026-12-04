/**
 * serversmx fork: `n8n_executions` action=search and action=retry.
 *
 * search finds the executions of one workflow whose trigger input holds a value
 * (for example the Chatwoot conversation id in `body.conversation.id`). n8n's
 * Public API cannot filter on execution data, so the server lists the ids in a
 * time range and reads each execution itself. The answer carries metadata only;
 * no execution data ever leaves this module.
 *
 * Both functions take the API client as an argument so they can be tested
 * without n8n; the thin handlers in handlers-n8n-manager.ts supply the client.
 */
import { z } from 'zod';
import type {
  Execution,
  ExecutionListParams,
  ExecutionListResponse,
  ExecutionRetryResult,
  McpToolResponse,
  Workflow,
} from '../../types/n8n-api';
import {
  N8nApiError,
  N8nAuthenticationError,
  N8nNotFoundError,
  getUserFriendlyErrorMessage,
} from '../../utils/n8n-errors';

export interface ExecutionApiClient {
  listExecutions(params?: ExecutionListParams): Promise<ExecutionListResponse>;
  getExecution(id: string, includeData?: boolean): Promise<Execution>;
  getWorkflow(id: string): Promise<Workflow>;
  retryExecution(id: string, loadWorkflow?: boolean): Promise<ExecutionRetryResult>;
}

export const SEARCH_DEFAULT_MAX_SCANNED = 200;
export const SEARCH_MAX_SCANNED = 1000;
const SEARCH_CONCURRENCY = 4;
const LIST_PAGE_SIZE = 100;
const LIST_MAX_PAGES = 50;
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PATH_SEGMENTS = 12;
const MAX_PATH_LENGTH = 200;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

// ---------------------------------------------------------------------------
// Time range
// ---------------------------------------------------------------------------

const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Parses an ISO 8601 date or date-time. A value without a zone is read as UTC,
 * so the same call means the same thing on every host.
 */
export function parseIsoTimestamp(label: string, value: string): Date {
  const text = value.trim();
  if (!ISO_8601.test(text)) {
    throw new RangeError(`${label} must be an ISO 8601 date or date-time such as 2026-12-03 or 2026-12-03T14:30:00Z`);
  }
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  const normalized = text.length === 10
    ? `${text}T00:00:00Z`
    : hasZone ? text : `${text}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`${label} is not a real date or time: ${value}`);
  }
  return date;
}

export interface TimeRange {
  startedAfter?: string;
  startedBefore?: string;
}

/**
 * Validates `startedAfter`/`startedBefore` and returns them as UTC ISO strings.
 * `defaultWindowMs` fills a missing range (both bounds absent) with the last
 * stretch of time; it is only used by search.
 */
export function resolveTimeRange(
  input: { startedAfter?: string; startedBefore?: string },
  options: { defaultWindowMs?: number; now?: Date } = {}
): TimeRange {
  const after = input.startedAfter ? parseIsoTimestamp('startedAfter', input.startedAfter) : undefined;
  const before = input.startedBefore ? parseIsoTimestamp('startedBefore', input.startedBefore) : undefined;
  if (after && before && after.getTime() > before.getTime()) {
    throw new RangeError('startedAfter must not be later than startedBefore');
  }
  if (!after && !before && options.defaultWindowMs) {
    const now = options.now ?? new Date();
    return {
      startedAfter: new Date(now.getTime() - options.defaultWindowMs).toISOString(),
      startedBefore: now.toISOString(),
    };
  }
  return {
    ...(after ? { startedAfter: after.toISOString() } : {}),
    ...(before ? { startedBefore: before.toISOString() } : {}),
  };
}

// ---------------------------------------------------------------------------
// Path lookup
// ---------------------------------------------------------------------------

/** Splits and validates a dotted path such as `body.conversation.id` or `items.0.id`. */
export function parseMatchPath(path: string): string[] {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) {
    throw new RangeError(`matchPath must be 1 to ${MAX_PATH_LENGTH} characters`);
  }
  const segments = path.split('.');
  if (segments.length > MAX_PATH_SEGMENTS) {
    throw new RangeError(`matchPath has more than ${MAX_PATH_SEGMENTS} segments`);
  }
  for (const segment of segments) {
    if (segment === '') throw new RangeError('matchPath has an empty segment (check for leading, trailing or double dots)');
    if (FORBIDDEN_PATH_SEGMENTS.has(segment.toLowerCase())) {
      throw new RangeError(`matchPath segment '${segment}' is not allowed`);
    }
  }
  return segments;
}

/** Reads `segments` from `root`, following own properties and array indexes only. */
export function readPath(root: unknown, segments: string[]): unknown {
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else if (current !== null && typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Compares as strings, so 12345 equals "12345". Objects and arrays never match. */
export function valueMatches(value: unknown, expected: string): boolean {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value) === expected;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Trigger node
// ---------------------------------------------------------------------------

const TRIGGER_TYPE = /trigger|webhook|chat|form|schedule|cron|poll/i;

/**
 * Names of the workflow's entry nodes, most likely trigger first: enabled nodes
 * that nothing connects into, with trigger/webhook node types ahead of the rest.
 */
export function findTriggerNodeNames(workflow: Pick<Workflow, 'nodes' | 'connections'>): string[] {
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  const targets = new Set<string>();
  for (const outputs of Object.values(workflow.connections ?? {})) {
    for (const branches of Object.values(outputs ?? {})) {
      if (!Array.isArray(branches)) continue;
      for (const branch of branches) {
        if (!Array.isArray(branch)) continue;
        for (const link of branch) {
          if (link && typeof link.node === 'string') targets.add(link.node);
        }
      }
    }
  }
  const entries = nodes.filter(n =>
    n && typeof n.name === 'string' && !targets.has(n.name) && !n.disabled && !/stickyNote$/i.test(String(n.type)));
  const triggers = entries.filter(n => TRIGGER_TYPE.test(String(n.type)));
  const rest = entries.filter(n => !TRIGGER_TYPE.test(String(n.type)));
  return [...triggers, ...rest].map(n => n.name);
}

/**
 * The entry node names of the workflow as it was when the execution ran (n8n
 * stores it as `workflowData`), because the node may have been renamed since.
 * The current workflow's names are the fallback.
 */
function triggerNamesFor(execution: Execution, current: string[]): string[] {
  const snapshot = (execution as { workflowData?: { nodes?: unknown; connections?: unknown } }).workflowData;
  if (!snapshot || !Array.isArray(snapshot.nodes) || snapshot.nodes.length === 0) return current;
  const historical = findTriggerNodeNames({
    nodes: snapshot.nodes as Workflow['nodes'],
    connections: (snapshot.connections && typeof snapshot.connections === 'object' ? snapshot.connections : {}) as Workflow['connections'],
  });
  return historical.length > 0 ? historical : current;
}

/** The JSON of the first item the trigger node produced in an execution, if any. */
function triggerInput(execution: Execution, triggerNames: string[]): { found: boolean; json?: unknown } {
  const runData = (execution.data as any)?.resultData?.runData;
  if (!runData || typeof runData !== 'object') return { found: false };
  for (const name of triggerNames) {
    if (!Object.prototype.hasOwnProperty.call(runData, name)) continue;
    const run = runData[name]?.[0];
    const first = run?.data?.main?.[0]?.[0];
    if (first && typeof first === 'object') return { found: true, json: (first as any).json };
  }
  return { found: false };
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalText = () => z.preprocess(blankToUndefined, z.string().trim().min(1).optional());

const searchSchema = z.object({
  workflowId: z.string().trim().min(1, 'workflowId is required'),
  startedAfter: optionalText(),
  startedBefore: optionalText(),
  matchPath: z.string().min(1, 'matchPath is required'),
  matchValue: z.union([z.string(), z.number(), z.boolean()]).transform(v => String(v)),
  status: z.preprocess(blankToUndefined, z.enum(['success', 'error', 'waiting']).optional()),
  maxScanned: z.preprocess(
    v => (v === undefined || v === null || v === '' ? undefined : v),
    z.number().int().min(1).max(SEARCH_MAX_SCANNED).optional()
  ),
});

export interface SearchMatch {
  id: string;
  startedAt?: string;
  stoppedAt?: string;
  status?: string;
  durationMs: number | null;
}

async function collectExecutionIds(
  client: ExecutionApiClient,
  base: ExecutionListParams,
  maxScanned: number
): Promise<{ executions: Execution[]; capReached: boolean }> {
  const executions: Execution[] = [];
  let cursor: string | undefined;
  let hasMore = false;
  const seenCursors = new Set<string>();
  for (let page = 0; page < LIST_MAX_PAGES && executions.length < maxScanned; page++) {
    const limit = Math.min(LIST_PAGE_SIZE, maxScanned - executions.length);
    const response = await client.listExecutions({ ...base, limit, cursor, includeData: false });
    executions.push(...response.data.slice(0, maxScanned - executions.length));
    const next = response.nextCursor || undefined;
    hasMore = !!next;
    if (!next || seenCursors.has(next)) { hasMore = false; break; }
    seenCursors.add(next);
    cursor = next;
  }
  return { executions, capReached: hasMore && executions.length >= maxScanned };
}

/** Runs `worker` over `items` with at most `concurrency` in flight. */
async function mapWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

export async function searchExecutions(client: ExecutionApiClient, args: unknown): Promise<McpToolResponse> {
  const input = searchSchema.parse(args ?? {});
  const segments = parseMatchPath(input.matchPath);
  const range = resolveTimeRange(input, { defaultWindowMs: DEFAULT_WINDOW_MS });
  const maxScanned = input.maxScanned ?? SEARCH_DEFAULT_MAX_SCANNED;

  // One workflow read per search, enough to know which node is the trigger.
  const workflow = await client.getWorkflow(input.workflowId);
  const triggerNames = findTriggerNodeNames(workflow);
  if (triggerNames.length === 0) {
    return {
      success: false,
      error: `Workflow ${input.workflowId} has no entry node to read the match from`,
      code: 'NO_TRIGGER_NODE',
    };
  }

  const { executions, capReached } = await collectExecutionIds(
    client,
    {
      workflowId: input.workflowId,
      status: input.status as ExecutionListParams['status'],
      startedAfter: range.startedAfter,
      startedBefore: range.startedBefore,
    },
    maxScanned
  );

  const matches: SearchMatch[] = [];
  const skipped = { noData: 0, noTriggerData: 0, failed: 0 };
  let lastFailure: unknown;
  let abort: unknown;

  await mapWithConcurrency(executions, SEARCH_CONCURRENCY, async summary => {
    if (abort) return;
    try {
      const execution = await client.getExecution(String(summary.id), true);
      if (!execution.data) { skipped.noData++; return; }
      const input_ = triggerInput(execution, triggerNamesFor(execution, triggerNames));
      if (!input_.found) { skipped.noTriggerData++; return; }
      if (!valueMatches(readPath(input_.json, segments), input.matchValue)) return;
      const startedAt = execution.startedAt ?? summary.startedAt;
      const stoppedAt = execution.stoppedAt ?? summary.stoppedAt;
      matches.push({
        id: String(execution.id ?? summary.id),
        startedAt,
        stoppedAt,
        status: execution.status ?? summary.status,
        durationMs: startedAt && stoppedAt ? Date.parse(stoppedAt) - Date.parse(startedAt) : null,
      });
    } catch (error) {
      if (error instanceof N8nAuthenticationError) { abort = error; return; }
      skipped.failed++;
      lastFailure = error;
    }
  });

  if (abort) throw abort;
  if (executions.length > 0 && skipped.failed === executions.length) throw lastFailure;

  const warnings: string[] = [];
  if (capReached) {
    warnings.push(
      `Stopped after scanning ${executions.length} executions (maxScanned=${maxScanned}); older executions in the range were not checked. ` +
      `Narrow startedAfter/startedBefore or raise maxScanned (up to ${SEARCH_MAX_SCANNED}).`
    );
  }
  if (skipped.noData > 0) {
    warnings.push(`${skipped.noData} execution(s) came back without data (pruned, or over n8n's display size limit) and could not be checked.`);
  }
  if (skipped.failed > 0) {
    warnings.push(`${skipped.failed} execution(s) could not be read and were skipped.`);
  }

  matches.sort((a, b) => Date.parse(b.startedAt ?? '') - Date.parse(a.startedAt ?? ''));
  return {
    success: true,
    data: {
      workflowId: input.workflowId,
      startedAfter: range.startedAfter,
      startedBefore: range.startedBefore,
      matchPath: input.matchPath,
      triggerNodes: triggerNames,
      scanned: executions.length,
      matched: matches.length,
      capReached,
      executions: matches,
      skipped,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    ...(capReached ? { message: warnings[0] } : {}),
  };
}

// ---------------------------------------------------------------------------
// retry
// ---------------------------------------------------------------------------

const retrySchema = z.object({
  id: z.string().trim().regex(/^\d+$/, 'id must be the numeric id of an execution'),
  loadWorkflow: z.boolean().optional(),
});

const RETRY_UNAVAILABLE =
  'Retrying executions is not available on this n8n version: POST /executions/{id}/retry answered "not found" or "method not allowed" ' +
  'while the execution itself exists. It needs a Public API that offers the retry route and an API key with the execution:retry scope.';

/**
 * Retries an execution. The run is real: it can send messages to a customer
 * again, which is why server policy treats `retry` as a destructive operation.
 * The new run's data is not returned.
 */
export async function retryExecution(client: ExecutionApiClient, args: unknown): Promise<McpToolResponse> {
  const input = retrySchema.parse(args ?? {});
  let result: ExecutionRetryResult;
  try {
    result = await client.retryExecution(input.id, input.loadWorkflow);
  } catch (error) {
    if (error instanceof N8nNotFoundError) {
      // n8n answers 404 both for a missing execution and for a missing route.
      try {
        await client.getExecution(input.id, false);
      } catch (probe) {
        if (probe instanceof N8nNotFoundError) {
          return { success: false, error: `Execution ${input.id} was not found`, code: 'NOT_FOUND' };
        }
        throw probe;
      }
      return { success: false, error: RETRY_UNAVAILABLE, code: 'RETRY_NOT_AVAILABLE' };
    }
    if (error instanceof N8nApiError && error.statusCode === 405) {
      return { success: false, error: RETRY_UNAVAILABLE, code: 'RETRY_NOT_AVAILABLE' };
    }
    if (error instanceof N8nApiError && error.statusCode === 403) {
      return {
        success: false,
        error: 'n8n refused the retry (403). The API key needs the execution:retry scope and access to the execution\'s workflow.',
        code: 'FORBIDDEN',
      };
    }
    throw error;
  }

  if (!result || result.id === undefined || result.id === null) {
    return { success: false, error: 'n8n accepted the retry but did not report the new execution id', code: 'RETRY_NO_ID' };
  }
  return {
    success: true,
    data: {
      newExecutionId: String(result.id),
      retryOf: input.id,
      status: result.status,
      mode: result.mode,
      workflowId: result.workflowId,
      startedAt: result.startedAt,
    },
    message: `Execution ${input.id} was retried as execution ${result.id}. The run is real and may have sent messages again; read it with n8n_executions action=get id=${result.id}.`,
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The `{ success: false }` shape every handler in handlers-n8n-manager.ts returns. */
export function toErrorResponse(error: unknown): McpToolResponse {
  if (error instanceof z.ZodError) {
    return { success: false, error: 'Invalid input', details: { errors: error.errors } };
  }
  if (error instanceof RangeError) {
    return { success: false, error: 'Invalid input', details: { errors: [{ message: error.message }] } };
  }
  if (error instanceof N8nApiError) {
    return { success: false, error: getUserFriendlyErrorMessage(error), code: error.code };
  }
  return { success: false, error: error instanceof Error ? error.message : 'Unknown error occurred' };
}
