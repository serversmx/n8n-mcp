import { ToolDocumentation } from '../types';

export const n8nExecutionsDoc: ToolDocumentation = {
  name: 'n8n_executions',
  category: 'workflow_management',
  essentials: {
    description: 'Manage workflow executions: get details, list, search by trigger input, retry, or delete. Unified tool for all execution operations.',
    keyParameters: ['action', 'id', 'workflowId', 'status', 'mode', 'startedAfter', 'startedBefore', 'matchPath', 'matchValue', 'redact'],
    example: 'n8n_executions({action: "get", id: "exec_456", mode: "error"})',
    performance: 'Fast (50-200ms)',
    tips: [
      'action="get": Get execution details by ID',
      'action="list": List executions with filters (workflowId, status, startedAfter/startedBefore)',
      'action="search": Find the executions of one workflow whose trigger input holds a value (matchPath + matchValue); returns metadata only',
      'action="retry": Run an execution again (a real run; blocked by read-only deployments)',
      'action="delete": Delete execution record',
      'redact=true masks personal data and webhook routes; tokens and authentication headers are always masked',
      'Use mode="error" for efficient failure debugging (80-90% token savings)',
      'Use mode parameter for action=get to control detail level'
    ]
  },
  full: {
    description: `**Actions:**
- get: Retrieve execution details by ID with configurable detail level
- list: List executions with filtering and pagination, optionally within a date range
- search: Find which executions of one workflow received a given value (for example a Chatwoot conversation id). The server lists the ids in the range and reads each execution, so the answer carries metadata only
- retry: Run an execution again through n8n's retry route. It is a real run: a bot flow can send its messages to the customer a second time. The new run's data is not returned; read it with action=get on the new id
- delete: Remove an execution record from history

**Search (action="search"):**
- workflowId (required), matchPath (required), matchValue (required)
- matchPath is a dotted path into the JSON of the FIRST item the workflow's trigger node produced, e.g. \`body.conversation.id\` for a webhook, or \`items.0.id\`. \`__proto__\`, \`constructor\` and \`prototype\` are rejected
- matchValue is compared as a string, so 12345 equals "12345"
- The trigger node is the enabled node nothing connects into (trigger/webhook types first); the workflow is read once per search
- Range: startedAfter/startedBefore (ISO 8601; a value without a zone is read as UTC; startedAfter must not be later than startedBefore). With neither, the last 24 hours are searched
- maxScanned (default 200, max 1000) caps how many executions are read, newest first. When the cap is reached the answer says so (capReached: true plus a warning): narrow the range and search again
- Executions n8n returns without data (pruned, or over its display size limit) are counted in skipped.noData, not silently dropped

**Masking:**
- Tokens, API keys, cookies and authentication headers (authorization, cookie, set-cookie, x-api-key, x-n8n-api-key, api_access_token, x-hub-signature*, x-telegram-bot-api-secret-token) and query-string credentials are ALWAYS masked as [redacted:secret], in every mode
- redact=true (or N8N_MCP_REDACT=on/always on the server) also masks emails, phones, card numbers, CLABE, values under keys such as phone or email, webhook routes and the operator's N8N_MCP_REDACT_PATTERNS, as [redacted:email], [redacted:phone], ... Structure and ids are kept
- n8n can also redact on its own side (redactExecutionData); this tool does not depend on it

**Detail Modes for action="get":**
- preview: Structure only, no data
- summary: 2 items per node (default)
- filtered: Custom items limit, optionally filter by node names
- full: All execution data (can be very large)
- error: Optimized for debugging failures - extracts error info, upstream context, and AI suggestions

**Error Mode Features:**
- Extracts error message, type, and node configuration
- Samples input data from upstream node (configurable limit)
- Shows execution path leading to error
- Provides AI-friendly fix suggestions based on error patterns
- Token-efficient (80-90% smaller than full mode)`,
    parameters: {
      action: { type: 'string', required: false, description: 'Operation: "get", "list" (default), "search", "retry" or "delete". "get" without an id lists executions instead' },
      id: { type: 'string', required: false, description: 'Execution ID. Required for action=delete and action=retry; for action=get, omitting it lists executions instead' },
      mode: { type: 'string', required: false, description: 'For action=get: "preview", "summary" (default), "filtered", "full", "error"' },
      nodeNames: { type: 'array', required: false, description: 'For action=get with mode=filtered: Filter to specific nodes by name' },
      itemsLimit: { type: 'number', required: false, description: 'For action=get with mode=summary or filtered: Items per node (0=structure, 2=default, -1=unlimited); applies to input data too when includeInputData is set' },
      includeInputData: { type: 'boolean', required: false, description: 'For action=get: Include input data in addition to output (default: false)' },
      errorItemsLimit: { type: 'number', required: false, description: 'For action=get with mode=error: Sample items from upstream (default: 2, max: 100)' },
      includeStackTrace: { type: 'boolean', required: false, description: 'For action=get with mode=error: Include full stack trace (default: false, shows truncated)' },
      includeExecutionPath: { type: 'boolean', required: false, description: 'For action=get with mode=error: Include execution path (default: true)' },
      fetchWorkflow: { type: 'boolean', required: false, description: 'For action=get with mode=error: Fetch workflow for accurate upstream detection (default: true)' },
      workflowId: { type: 'string', required: false, description: 'For action=list: Filter by workflow ID. Required for action=search' },
      status: { type: 'string', required: false, description: 'For action=list and action=search: Filter by status ("success", "error", "waiting")' },
      startedAfter: { type: 'string', required: false, description: 'For action=list and action=search: ISO 8601 date or date-time; only executions that started at or after it (no zone = UTC)' },
      startedBefore: { type: 'string', required: false, description: 'For action=list and action=search: ISO 8601 date or date-time; only executions that started before it. Must not be earlier than startedAfter' },
      matchPath: { type: 'string', required: false, description: 'For action=search (required): dotted path into the trigger node\'s first item JSON, e.g. "body.conversation.id" or "items.0.id"' },
      matchValue: { type: 'string', required: false, description: 'For action=search (required): value to find, compared as a string (12345 equals "12345")' },
      maxScanned: { type: 'number', required: false, description: 'For action=search: executions to read at most (default 200, max 1000)' },
      loadWorkflow: { type: 'boolean', required: false, description: 'For action=retry: run the currently saved workflow instead of the one stored with the execution' },
      redact: { type: 'boolean', required: false, description: 'For action=get and action=list with data: mask personal data and webhook routes. Secrets are always masked. Server default: N8N_MCP_REDACT (off, on, always)' },
      limit: { type: 'number', required: false, description: 'For action=list: Number of results (1-100, default: 100)' },
      cursor: { type: 'string', required: false, description: 'For action=list: Pagination cursor from previous response' },
      projectId: { type: 'string', required: false, description: 'For action=list: Filter by project ID (enterprise)' },
      includeData: { type: 'boolean', required: false, description: 'For action=list: Include execution data (default: false)' }
    },
    returns: `Depends on action:
- get (error mode): { errorInfo: { primaryError, upstreamContext, executionPath, suggestions }, summary }; when n8n recorded no error (e.g. a successful execution), errorInfo is omitted and errorInfoNote says why. When n8n recorded a node error on an execution that succeeded, errorInfo is present and errorInfoNote says the error did not stop the workflow
- get (other modes): Execution object with data based on mode
- list: { data: [...executions], nextCursor?: string }
- search: { workflowId, startedAfter, startedBefore, matchPath, triggerNodes, scanned, matched, capReached, executions: [{ id, startedAt, stoppedAt, status, durationMs }], skipped: { noData, noTriggerData, failed }, warnings? }. No execution data
- retry: { newExecutionId, retryOf, status, mode, workflowId, startedAt }. If this n8n has no retry route the answer is { success: false, code: 'RETRY_NOT_AVAILABLE' }
- delete: { success: boolean, message: string }
- Responses that masked something carry redaction: { applied, mode, maskedValues }`,
    examples: [
      '// Debug a failed execution (recommended for errors)\nn8n_executions({action: "get", id: "exec_456", mode: "error"})',
      '// Debug with more sample data from upstream\nn8n_executions({action: "get", id: "exec_456", mode: "error", errorItemsLimit: 5})',
      '// Debug with full stack trace\nn8n_executions({action: "get", id: "exec_456", mode: "error", includeStackTrace: true})',
      '// Debug without workflow fetch (faster but less accurate)\nn8n_executions({action: "get", id: "exec_456", mode: "error", fetchWorkflow: false})',
      '// List recent executions for a workflow\nn8n_executions({action: "list", workflowId: "abc123", limit: 10})',
      '// List failed executions\nn8n_executions({action: "list", status: "error"})',
      '// Get execution summary\nn8n_executions({action: "get", id: "exec_456"})',
      '// Get full execution data\nn8n_executions({action: "get", id: "exec_456", mode: "full"})',
      '// List what ran in a time window (ISO 8601, UTC when no zone)\nn8n_executions({action: "list", workflowId: "abc123", startedAfter: "2026-12-03T14:00:00Z", startedBefore: "2026-12-03T15:00:00Z"})',
      '// Find the execution of one Chatwoot conversation (last 24 h by default)\nn8n_executions({action: "search", workflowId: "abc123", matchPath: "body.conversation.id", matchValue: "12345"})',
      '// Same, in a day and scanning more\nn8n_executions({action: "search", workflowId: "abc123", startedAfter: "2026-12-02", startedBefore: "2026-12-03", matchPath: "body.conversation.id", matchValue: "12345", maxScanned: 1000})',
      '// Read the match without personal data\nn8n_executions({action: "get", id: "exec_456", mode: "error", redact: true})',
      '// Run an execution again with the saved workflow (a real run)\nn8n_executions({action: "retry", id: "exec_456", loadWorkflow: true})',
      '// Get specific nodes from execution\nn8n_executions({action: "get", id: "exec_456", mode: "filtered", nodeNames: ["HTTP Request", "Slack"]})',
      '// Delete an execution\nn8n_executions({action: "delete", id: "exec_456"})'
    ],
    useCases: [
      'Debug workflow failures efficiently (mode=error) - 80-90% token savings',
      'Get AI suggestions for fixing common errors',
      'Analyze input data that caused failure',
      'Debug workflow failures with full data (mode=full)',
      'Monitor workflow health (list with status filter)',
      'Find the execution that handled one conversation, order or ticket (search)',
      'Re-run a failed execution after fixing its cause (retry)',
      'Audit execution history',
      'Clean up old execution records',
      'Analyze specific node outputs'
    ],
    performance: `Response times:
- list: 50-150ms depending on filters
- get (preview/summary): 30-100ms
- get (error): 50-200ms (includes optional workflow fetch)
- get (full): 100-500ms+ depending on data size
- delete: 30-80ms`,
    bestPractices: [
      'Use mode="error" for debugging failed executions - 80-90% token savings vs full',
      'Use mode="summary" (default) for quick inspection',
      'Use mode="filtered" with nodeNames for large workflows',
      'Filter by workflowId when listing to reduce results',
      'Use cursor for pagination through large result sets',
      'Set fetchWorkflow=false if you already know the workflow structure',
      'Delete old executions to save storage'
    ],
    pitfalls: [
      'Requires N8N_API_URL and N8N_API_KEY configured',
      'mode="full" can return very large responses for complex workflows',
      'mode="error" fetches workflow by default (adds ~50-100ms), disable with fetchWorkflow=false',
      'Execution must exist or returns 404',
      'Delete is permanent - cannot undo',
      'retry is a real run: it can send messages again. Read-only deployments block it with DISABLED_TOOL_OPERATIONS=n8n_executions:delete,retry',
      'retry needs an n8n whose Public API has POST /executions/{id}/retry and a key with the execution:retry scope; otherwise the answer says it is not available (nothing is simulated)',
      'search reads executions one by one (4 at a time): keep the range narrow and use maxScanned; when capReached is true the older executions were not checked',
      'search only sees the first item of the trigger node; a value that appears later in the run is not found',
      'A [redacted:...] value cannot be written back to a workflow'
    ],
    relatedTools: ['n8n_get_workflow', 'n8n_test_workflow', 'n8n_validate_workflow']
  }
};
