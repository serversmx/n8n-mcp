/**
 * serversmx fork: handlers of the read-only diagnostic tools (community packages, workflow staticData).
 *
 * They never write to n8n. What they return goes through `maskData` before it leaves, like the
 * execution and workflow tools (see response-guard.ts).
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { InstanceContext } from '../../types/instance-context';
import { N8nApiError, getUserFriendlyErrorMessage } from '../../utils/n8n-errors';
import { logger } from '../../utils/logger';
import { getN8nApiClient } from '../handlers-n8n-manager';
import { getRedactMode, maskData, shouldRedact } from './redact';
import { FORBIDDEN_STATIC_DATA_KEYS } from './tools-diagnostics';

const DEFAULT_MAX_BYTES = 20_000;

function result(payload: unknown, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], ...(isError ? { isError: true } : {}) };
}

function failure(error: string, code: string, extra: Record<string, unknown> = {}): CallToolResult {
  return result({ success: false, error, code, ...extra }, true);
}

function apiClient(context?: InstanceContext) {
  const client = getN8nApiClient(context);
  if (!client) {
    throw new N8nApiError(
      context?.instanceId
        ? `n8n API not configured for instance ${context.instanceId}. Provide n8nApiUrl and n8nApiKey in the instance context.`
        : 'n8n API not configured. Set N8N_API_URL and N8N_API_KEY.',
      undefined,
      'NOT_CONFIGURED',
    );
  }
  return client;
}

/** Error text that is safe to return: friendly message, with any token-like value masked. */
function safeMessage(error: unknown): string {
  const raw = error instanceof N8nApiError ? getUserFriendlyErrorMessage(error) : error instanceof Error ? error.message : String(error);
  return maskData(raw, { profile: 'execution', redact: false }).value;
}

export function communityPackagesErrorMessage(error: unknown): { message: string; code: string } {
  if (error instanceof N8nApiError) {
    if (error.statusCode === 403) {
      return {
        code: 'SCOPE_MISSING',
        message: 'n8n refused the request (403): the API key needs the "communityPackage:list" scope (or the key owner may not list community packages). Nothing was simulated.',
      };
    }
    if (error.statusCode === 404) {
      return {
        code: 'NOT_AVAILABLE',
        message: 'GET /community-packages is not available on this n8n instance (it exists on n8n 3.x). Nothing was simulated.',
      };
    }
    if (error.code === 'NOT_CONFIGURED') return { code: 'NOT_CONFIGURED', message: error.message };
  }
  return { code: 'API_ERROR', message: safeMessage(error) };
}

export async function handleCommunityPackages(_args: unknown, context?: InstanceContext): Promise<CallToolResult> {
  try {
    const packages = await apiClient(context).listCommunityPackages();
    return result({ success: true, data: { count: packages.length, packages } });
  } catch (error) {
    const { message, code } = communityPackagesErrorMessage(error);
    logger.warn(`n8n_community_packages failed: ${code}`);
    return failure(message, code);
  }
}

const staticDataSchema = z.object({
  workflowId: z.string().trim().min(1, 'workflowId is required'),
  action: z.enum(['list', 'get']).optional().default('list'),
  key: z.string().min(1).optional(),
  redact: z.boolean().optional(),
  maxBytes: z.number().int().min(1000).max(100_000).optional(),
});

function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8');
  } catch {
    return 0;
  }
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

/** staticData arrives as an object; some versions return it as a JSON string. */
function normalizeStaticData(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {};
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export async function handleWorkflowStaticData(args: unknown, context?: InstanceContext): Promise<CallToolResult> {
  const parsed = staticDataSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return failure(`Invalid input: ${parsed.error.errors.map(e => `${e.path.join('.') || 'input'}: ${e.message}`).join('; ')}`, 'INVALID_ARGS');
  }
  const { workflowId, action, key, redact, maxBytes } = parsed.data;

  if (action === 'get') {
    if (!key) return failure('key is required for action=get. Use action=list to see the available keys.', 'INVALID_ARGS');
    if ((FORBIDDEN_STATIC_DATA_KEYS as readonly string[]).includes(key)) {
      return failure(`Invalid key "${key}".`, 'INVALID_ARGS');
    }
  }

  let workflow: { id?: string; name?: string; staticData?: unknown };
  try {
    workflow = await apiClient(context).getWorkflow(workflowId);
  } catch (error) {
    const code = error instanceof N8nApiError ? (error.code ?? 'API_ERROR') : 'API_ERROR';
    return failure(safeMessage(error), code);
  }

  const data = normalizeStaticData(workflow.staticData);
  if (data === null) {
    return failure('The workflow staticData is not an object, so it cannot be listed by key.', 'UNSUPPORTED_SHAPE');
  }
  const own = (k: string) => Object.prototype.hasOwnProperty.call(data, k);

  if (action === 'list') {
    const keys = Object.keys(data).map(name => ({ key: name, type: typeOf(data[name]), approxBytes: jsonBytes(data[name]) }));
    return result({
      success: true,
      data: { workflowId, hasStaticData: keys.length > 0, totalApproxBytes: jsonBytes(data), keys },
    });
  }

  if (!own(key!)) {
    return failure(`Key "${key}" not found in the staticData of workflow ${workflowId}. Use action=list to see the available keys.`, 'KEY_NOT_FOUND', {
      availableKeys: Object.keys(data),
    });
  }

  const applyRedact = shouldRedact(redact);
  // Mask the value under its key: the key name (`apiToken`, `phone`) is what says it is sensitive.
  const maskedEntry = maskData({ [key!]: data[key!] }, { profile: 'execution', redact: applyRedact });
  const value = (maskedEntry.value as Record<string, unknown>)[key!];
  const masked = maskedEntry.masked;
  const text = JSON.stringify(value) ?? 'null';
  const totalBytes = Buffer.byteLength(text, 'utf8');
  const limit = maxBytes ?? DEFAULT_MAX_BYTES;
  const truncated = totalBytes > limit;
  return result({
    success: true,
    data: {
      workflowId,
      key,
      type: typeOf(data[key!]),
      approxBytes: totalBytes,
      truncated,
      // Masking ran first, so a cut never splits a secret that was still in the clear.
      ...(truncated ? { preview: Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8'), limitBytes: limit } : { value }),
    },
    redaction: { applied: applyRedact, mode: getRedactMode(), maskedValues: masked },
  });
}
