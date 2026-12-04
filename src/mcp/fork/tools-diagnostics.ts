import type { ToolDefinition } from '../../types';

/**
 * serversmx fork: read-only diagnostic tools that go with `n8n_executions`
 * (search, redact) for an agent that operates a support bot.
 *
 * Registered through `fork-additional-tools.ts`.
 */

/** Top-level keys of workflow staticData that must never be read as a property path. */
export const FORBIDDEN_STATIC_DATA_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

export const communityPackagesTool: ToolDefinition = {
  name: 'n8n_community_packages',
  description:
    'List the community packages installed on the n8n instance (name, installed version and node names) through the Public API ' +
    '(GET /community-packages, API key scope communityPackage:list). Read-only. Author names and emails are never returned. ' +
    'Use it to check which version of a community node (for example @renatoascencio/n8n-nodes-chatwoot) the instance really runs. ' +
    'A 403 means the API key lacks the scope; a 404 means the instance does not offer the endpoint (n8n 3.x only).',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  annotations: {
    title: 'List Community Packages',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export const workflowStaticDataTool: ToolDefinition = {
  name: 'n8n_workflow_static_data',
  description:
    'Read the staticData of a workflow (state that nodes keep between executions, such as a poll cursor). Read-only. ' +
    'action=list returns the first-level keys with their type and approximate size in bytes, never values. ' +
    'action=get returns the value of ONE key, masked (secrets always; personal data with redact:true or N8N_MCP_REDACT) and capped in size. ' +
    'There is deliberately no delete or write action: the public API has no optimistic locking on PUT /workflows and running executions ' +
    'rewrite staticData, so clearing it from here could overwrite concurrent changes. Clear it from the n8n UI/CLI when the workflow is idle.',
  inputSchema: {
    type: 'object',
    properties: {
      workflowId: { type: 'string', description: 'Workflow ID' },
      action: { type: 'string', enum: ['list', 'get'], description: 'list (default): keys, types and sizes. get: the value of one key.' },
      key: { type: 'string', description: 'First-level key to read (required for action=get), for example "global" or "node:Webhook"' },
      redact: { type: 'boolean', description: 'Also mask emails, phones, card numbers and webhook routes in the returned value (secrets are always masked)' },
      maxBytes: { type: 'integer', minimum: 1000, maximum: 100000, description: 'Maximum size of the returned JSON for action=get (default 20000). Larger values are returned as a truncated preview.' },
    },
    required: ['workflowId'],
    additionalProperties: false,
  },
  annotations: {
    title: 'Workflow Static Data',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

export const diagnosticTools: ToolDefinition[] = [communityPackagesTool, workflowStaticDataTool];
