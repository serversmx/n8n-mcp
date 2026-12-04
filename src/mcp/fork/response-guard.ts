/**
 * serversmx fork: one place that masks what the n8n management tools return and
 * refuses to write masked values back.
 *
 * `N8NDocumentationMCPServer.executeTool` calls `guardToolResponse` on every
 * result, `maskThrownError` on every error and `assertNoRedactionMarkers` on every
 * call, so the policy holds for all transports and detail modes without touching
 * each handler. Execution and workflow tools get both layers (secrets, and
 * personal data when redact applies); every other tool, fork tools included, gets
 * a final pass that masks secrets only. See redact.ts for what is masked and when.
 */
import { containsRedactionMarker, getRedactMode, maskData, shouldRedact, type RedactProfile } from './redact';

/** Tools that return workflow definitions: node parameters can hold hardcoded secrets. */
const WORKFLOW_TOOLS = new Set(['n8n_get_workflow', 'n8n_workflow_versions']);
/** Tools that return execution data (including a webhook's own response). */
const EXECUTION_TOOLS = new Set(['n8n_executions', 'n8n_test_workflow']);
/** `n8n_executions` actions that return execution data; the others return metadata we build ourselves. */
const EXECUTION_DATA_ACTIONS = new Set(['get', 'list']);

/** Calls that write a workflow definition. A masked value in them would overwrite the real one. */
const WORKFLOW_WRITE_TOOLS = new Set([
  'n8n_create_workflow',
  'n8n_update_full_workflow',
  'n8n_update_partial_workflow',
]);

/**
 * Tools that return documentation, schemas or catalogs. They get the string rules
 * only: their field names (`token`, `password`, `apiKey`) describe properties and
 * must not be rewritten.
 */
const DOCUMENTATION_TOOLS = new Set([
  'tools_documentation', 'search_nodes', 'get_node', 'validate_node', 'validate_workflow',
  'search_templates', 'get_template', 'n8n_skills', 'n8n_list_catalog',
]);

function profileFor(name: string, args: Record<string, unknown>): RedactProfile | undefined {
  if (WORKFLOW_TOOLS.has(name)) return 'workflow';
  if (name === 'n8n_test_workflow') return 'execution';
  if (name === 'n8n_executions') {
    const raw = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
    return EXECUTION_DATA_ACTIONS.has(raw || 'list') ? 'execution' : undefined;
  }
  return undefined;
}

/**
 * Masks a tool result. Secrets are always masked; personal data and webhook
 * routes follow `N8N_MCP_REDACT` and the call's `redact` argument. Results of
 * other tools pass through unchanged. The input object is not modified.
 */
export function guardToolResponse<T>(name: string, args: unknown, result: T): T {
  const callArgs = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const profile = WORKFLOW_TOOLS.has(name) || EXECUTION_TOOLS.has(name) ? profileFor(name, callArgs) : undefined;
  if (!profile) return maskSecretsInResult(name, result);
  if (result === null || typeof result !== 'object') return result;

  const requested = name === 'n8n_executions' || name === 'n8n_get_workflow' ? callArgs.redact : undefined;
  const redact = shouldRedact(requested);
  const { value, masked } = maskData(result as unknown as Record<string, unknown>, { profile, redact });

  if (!redact && masked === 0) return result;
  return {
    ...(value as Record<string, unknown>),
    redaction: { applied: redact, mode: getRedactMode(), maskedValues: masked },
  } as T;
}

const MAX_TEXT_JSON_LENGTH = 5_000_000;

/**
 * Masks secrets in text that may be a JSON document (the text of a CallToolResult
 * usually is): JSON is parsed and masked as data, anything else with the string
 * rules. Returns the same string when nothing was masked.
 */
export function maskSecretsInText(text: string, keys = true): string {
  if (typeof text !== 'string') return text;
  const trimmed = text.trim();
  if ((trimmed[0] === '{' || trimmed[0] === '[') && trimmed.length <= MAX_TEXT_JSON_LENGTH) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        const { value, masked } = maskData(parsed, { profile: 'workflow', redact: false, keys });
        if (masked === 0) return text;
        return JSON.stringify(value, null, trimmed.includes('\n') ? 2 : undefined);
      }
    } catch {
      // Not JSON after all: fall through to the string rules.
    }
  }
  // Plain text: field names are not walked, but `"token":"x"` shaped text is masked
  // unless this is documentation (keys off), which shows such fields as examples.
  return maskData(text, { profile: 'workflow', redact: false, keys: false, textKeys: keys }).value;
}

/**
 * Final filter for every tool response: secrets only, never personal data. It
 * handles plain objects (built-in tools) and CallToolResult (additional tools,
 * whose text is JSON). The input is not modified; an untouched result is returned
 * as is.
 */
export function maskSecretsInResult<T>(name: string, result: T): T {
  const keys = !DOCUMENTATION_TOOLS.has(name);
  if (typeof result === 'string') return maskSecretsInText(result, keys) as unknown as T;
  if (result === null || typeof result !== 'object') return result;

  const record = result as unknown as Record<string, unknown>;
  if (Array.isArray(record.content)) {
    let changed = false;
    const content = (record.content as unknown[]).map(item => {
      const part = item as { type?: unknown; text?: unknown } | null;
      if (part && part.type === 'text' && typeof part.text === 'string') {
        const text = maskSecretsInText(part.text, keys);
        if (text !== part.text) { changed = true; return { ...part, text }; }
      }
      return item;
    });
    let structured = record.structuredContent;
    if (structured !== undefined && structured !== null && typeof structured === 'object') {
      const masked = maskData(structured, { profile: 'workflow', redact: false, keys });
      if (masked.masked > 0) { structured = masked.value; changed = true; }
    }
    if (!changed) return result;
    return { ...record, content, ...(structured !== undefined ? { structuredContent: structured } : {}) } as unknown as T;
  }

  const { value, masked } = maskData(result, { profile: 'workflow', redact: false, keys });
  return masked === 0 ? result : value;
}

/**
 * Masks the message of an error thrown by a tool (API errors can echo a token or
 * a Bearer header). The error object is kept, so its class and stack survive.
 */
export function maskThrownError(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return typeof error === 'string' ? maskSecretsInText(error) : error;
  }
  const message = maskSecretsInText(error.message);
  if (message !== error.message) {
    try {
      error.message = message;
    } catch {
      return new Error(message);
    }
  }
  return error;
}

/**
 * Refuses a workflow write whose payload still carries a `[redacted:...]`
 * marker copied from a masked read: sending it would replace the real value
 * (a webhook path, a header, a node parameter) with the marker.
 */
export function assertNoRedactionMarkers(name: string, args: unknown): void {
  if (!WORKFLOW_WRITE_TOOLS.has(name)) return;
  if (!containsRedactionMarker(args)) return;
  throw new Error(
    `The ${name} payload contains a "[redacted:...]" placeholder. Those markers replace secrets and personal data ` +
    'in masked reads; writing one back would overwrite the real value. Remove the placeholder from the payload, ' +
    'or change only the fields that need it (for example with n8n_update_partial_workflow operations that do not touch the masked value).'
  );
}
