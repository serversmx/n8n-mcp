import { ToolDocumentation } from '../types';

/** serversmx fork tool. */
export const n8nWorkflowStaticDataDoc: ToolDocumentation = {
  name: 'n8n_workflow_static_data',
  category: 'workflow_management',
  essentials: {
    description: 'Read the staticData of a workflow (state nodes keep between executions, e.g. a poll cursor or last processed id). Read-only: list keys with sizes, or get one key, masked and size-capped.',
    keyParameters: ['workflowId', 'action', 'key', 'redact', 'maxBytes'],
    example: 'n8n_workflow_static_data({workflowId: "abc", action: "list"}) -> n8n_workflow_static_data({workflowId: "abc", action: "get", key: "global"})',
    performance: 'One API call (GET /workflows/{id}), ~100-300 ms',
    tips: [
      'action=list never returns values: only key, type and approximate bytes.',
      'action=get masks secrets always and personal data with redact:true or N8N_MCP_REDACT=on|always; big values come back as a truncated preview.',
      'There is no delete or write action on purpose, see Pitfalls.',
    ],
  },
  full: {
    description: `Reads staticData from GET /workflows/{id}. staticData is a map such as {"global": {...}, "node:Schedule Trigger": {...}} that n8n persists across executions.

Clearing it is NOT offered. The Public API has no optimistic locking on PUT /workflows/{id} (versionId is read-only) and running executions rewrite staticData when they finish, so a delete from here would overwrite changes made concurrently by an execution, or restore stale state. Do it from the n8n UI or CLI while the workflow is idle.`,
    parameters: {
      workflowId: { type: 'string', required: true, description: 'Workflow ID' },
      action: { type: 'string', required: false, description: 'list (default) or get', enum: ['list', 'get'], default: 'list' },
      key: { type: 'string', required: false, description: 'First-level key, required for get. __proto__, constructor and prototype are rejected.' },
      redact: { type: 'boolean', required: false, description: 'Also mask emails, phones, card numbers and webhook routes (same rules as n8n_executions). Secrets are always masked.' },
      maxBytes: { type: 'integer', required: false, description: 'Cap for the JSON returned by get (1000-100000, default 20000). Above it, data.preview holds the first bytes of the already masked JSON and data.truncated is true.', default: 20000 },
    },
    returns: 'list: {success, data: {workflowId, hasStaticData, totalApproxBytes, keys: [{key, type, approxBytes}]}}. get: {success, data: {workflowId, key, type, approxBytes, truncated, value | preview}, redaction: {applied, mode, maskedValues}}. Errors: {success: false, error, code} with INVALID_ARGS, KEY_NOT_FOUND (lists availableKeys), UNSUPPORTED_SHAPE or the API error code.',
    examples: [
      'n8n_workflow_static_data({workflowId: "abc"})',
      'n8n_workflow_static_data({workflowId: "abc", action: "get", key: "global", redact: true})',
    ],
    useCases: [
      'See whether a polling trigger keeps a stale cursor',
      'Check what state a bot flow keeps between conversations without exposing the values',
    ],
    performance: 'The whole workflow is fetched; masking and size capping happen on the server.',
    errorHandling: 'A missing workflow returns the API 404 message. A key that does not exist returns KEY_NOT_FOUND with the available keys.',
    bestPractices: ['Start with action=list and only get the key you need', 'Use redact:true when the output may be shared'],
    pitfalls: [
      'No delete/write: concurrent executions rewrite staticData and PUT has no optimistic locking, so a clear would overwrite their changes',
      'Sizes are of the JSON before masking; a truncated preview is cut after masking',
    ],
    relatedTools: ['n8n_get_workflow', 'n8n_executions'],
  },
};
