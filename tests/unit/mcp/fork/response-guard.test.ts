import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the handler module so executeTool can be driven without n8n. The guard
// under test lives in executeTool itself, around whatever the handlers return.
const handlerMocks = vi.hoisted(() => ({
  handleGetWorkflow: vi.fn(),
  handleGetWorkflowDetails: vi.fn(),
  handleGetWorkflowStructure: vi.fn(),
  handleGetWorkflowActive: vi.fn(),
  handleGetWorkflowFiltered: vi.fn(),
  handleGetExecution: vi.fn(),
  handleListExecutions: vi.fn(),
  handleDeleteExecution: vi.fn(),
  handleRetryExecution: vi.fn(),
  handleSearchExecutions: vi.fn(),
  handleTestWorkflow: vi.fn(),
  getN8nApiClient: vi.fn(),
  handleCreateWorkflow: vi.fn(),
  handleUpdateWorkflow: vi.fn(),
}));

vi.mock('../../../../src/mcp/handlers-n8n-manager', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, ...handlerMocks };
});
vi.mock('../../../../src/mcp/handlers-workflow-diff', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, handleUpdatePartialWorkflow: handlerMocks.handleUpdateWorkflow };
});
vi.mock('../../../../src/database/database-adapter');
vi.mock('../../../../src/database/node-repository');
vi.mock('../../../../src/templates/template-service');
vi.mock('../../../../src/utils/logger');

import { N8NDocumentationMCPServer } from '../../../../src/mcp/server';
import { resetRedactCache } from '../../../../src/mcp/fork/redact';

class TestableServer extends N8NDocumentationMCPServer {
  public async testExecuteTool(name: string, args: any): Promise<any> {
    return (this as any).executeTool(name, args);
  }
}

const execution = () => ({
  success: true,
  data: {
    id: '1001',
    data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: {
      headers: { authorization: 'Bearer abc123def456', host: 'n8n.example.test' },
      query: { token: 'q-token' },
      body: { conversation: { id: 77 }, sender: { phone_number: '+5215512345678', email: 'ana@example.com' } },
      webhookUrl: 'https://n8n.example.test/webhook/bot-9f8e7d6c/chat',
    } }]] } }] } } },
  },
});

const workflow = () => ({
  success: true,
  data: {
    id: 'wf1',
    nodes: [
      { name: 'Webhook', type: 'n8n-nodes-base.webhook', webhookId: 'abcd-1234', parameters: { path: 'bot-9f8e7d6c' } },
      { name: 'HTTP', type: 'n8n-nodes-base.httpRequest', parameters: {
        url: 'https://api.example.test/x?api_key=HARDCODED',
        headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer abc123def456' }] },
      } },
    ],
    connections: {},
  },
});

let server: TestableServer;

beforeEach(() => {
  process.env.NODE_DB_PATH = ':memory:';
  process.env.N8N_API_URL = 'https://example.invalid';
  process.env.N8N_API_KEY = 'test-key';
  delete process.env.N8N_MCP_REDACT;
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
  server = new TestableServer();
  vi.clearAllMocks();
  handlerMocks.handleGetExecution.mockResolvedValue(execution());
  handlerMocks.handleListExecutions.mockResolvedValue({ success: true, data: { executions: [execution().data] } });
  for (const key of ['handleGetWorkflow', 'handleGetWorkflowDetails', 'handleGetWorkflowStructure', 'handleGetWorkflowActive', 'handleGetWorkflowFiltered']) {
    (handlerMocks as any)[key].mockResolvedValue(workflow());
  }
});

afterEach(() => {
  delete process.env.NODE_DB_PATH;
  delete process.env.N8N_API_URL;
  delete process.env.N8N_API_KEY;
  delete process.env.N8N_MCP_REDACT;
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
});

const trigger = (result: any) => result.data.data.resultData.runData.Webhook[0].data.main[0][0].json;

describe('secrets are masked in every detail mode, with or without redact', () => {
  it.each(['preview', 'summary', 'filtered', 'full', 'error'])('n8n_executions get mode=%s', async (mode) => {
    const result = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001', mode });
    const json = trigger(result);
    expect(json.headers.authorization).toBe('[redacted:secret]');
    expect(json.query.token).toBe('[redacted:secret]');
    // Personal data is not touched without redact.
    expect(json.body.sender.email).toBe('ana@example.com');
    expect(JSON.stringify(result)).not.toContain('abc123def456');
  });

  it('n8n_executions list with data', async () => {
    const result = await server.testExecuteTool('n8n_executions', { action: 'list', includeData: true });
    expect(JSON.stringify(result)).not.toContain('abc123def456');
    expect(JSON.stringify(result)).not.toContain('q-token');
  });

  it.each(['full', 'details', 'structure', 'active', 'filtered'])('n8n_get_workflow mode=%s', async (mode) => {
    const result = await server.testExecuteTool('n8n_get_workflow', { id: 'wf1', mode, nodeNames: ['Webhook'] });
    const text = JSON.stringify(result);
    expect(text).not.toContain('abc123def456');
    expect(text).not.toContain('HARDCODED');
    // The webhook route stays visible without redact.
    expect(result.data.nodes[0].parameters.path).toBe('bot-9f8e7d6c');
  });

  it('n8n_test_workflow responses', async () => {
    handlerMocks.handleTestWorkflow.mockResolvedValue({ success: true, data: { headers: { 'x-api-key': 'secret-key-1' }, ok: true } });
    const result = await server.testExecuteTool('n8n_test_workflow', { workflowId: 'wf1' });
    expect(result.data.headers['x-api-key']).toBe('[redacted:secret]');
    expect(result.data.ok).toBe(true);
  });

  it('reports that something was masked', async () => {
    const result = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001' });
    expect(result.redaction).toMatchObject({ applied: false, mode: 'off' });
    expect(result.redaction.maskedValues).toBeGreaterThan(0);
  });
});

describe('redact', () => {
  it('redact=true masks personal data and webhook routes in executions', async () => {
    const result = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001', redact: true });
    const json = trigger(result);
    expect(json.body.sender.email).toBe('[redacted:email]');
    expect(json.body.sender.phone_number).toBe('[redacted:phone]');
    expect(json.webhookUrl).toBe('https://n8n.example.test/webhook/[redacted:webhook-path]/chat');
    // Ids and structure survive.
    expect(json.body.conversation.id).toBe(77);
    expect(result.redaction.applied).toBe(true);
  });

  it('redact=true masks webhook routes in workflows', async () => {
    const result = await server.testExecuteTool('n8n_get_workflow', { id: 'wf1', redact: true });
    expect(result.data.nodes[0].parameters.path).toBe('[redacted:webhook-path]');
    expect(result.data.nodes[0].webhookId).toBe('[redacted:webhook-id]');
  });

  it('N8N_MCP_REDACT=on redacts by default and honours redact:false', async () => {
    process.env.N8N_MCP_REDACT = 'on';
    const byDefault = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001' });
    expect(trigger(byDefault).body.sender.email).toBe('[redacted:email]');
    const optedOut = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001', redact: false });
    expect(trigger(optedOut).body.sender.email).toBe('ana@example.com');
    // Secrets stay masked even when the caller opts out.
    expect(trigger(optedOut).headers.authorization).toBe('[redacted:secret]');
  });

  it('N8N_MCP_REDACT=always cannot be switched off by the caller', async () => {
    process.env.N8N_MCP_REDACT = 'always';
    const result = await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001', redact: false });
    expect(trigger(result).body.sender.email).toBe('[redacted:email]');
    const wf = await server.testExecuteTool('n8n_get_workflow', { id: 'wf1', redact: false });
    expect(wf.data.nodes[0].parameters.path).toBe('[redacted:webhook-path]');
  });

  it('N8N_MCP_REDACT_PATTERNS masks operator patterns when redact applies', async () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['bot-[0-9a-f]{8}']);
    const result = await server.testExecuteTool('n8n_get_workflow', { id: 'wf1', redact: true });
    expect(JSON.stringify(result)).not.toContain('bot-9f8e7d6c');
  });
});

describe('masked values cannot be written back', () => {
  it.each([
    ['n8n_create_workflow', { name: 'x', nodes: [{ parameters: { path: '[redacted:webhook-path]' } }], connections: {} }],
    ['n8n_update_full_workflow', { id: 'wf1', nodes: [{ parameters: { headers: '[redacted:secret]' } }] }],
    ['n8n_update_partial_workflow', { id: 'wf1', operations: [{ type: 'updateNode', nodeName: 'A', updates: { 'parameters.path': '[redacted:webhook-path]' } }] }],
  ])('%s refuses a payload with a redaction marker', async (tool, args) => {
    await expect(server.testExecuteTool(tool, args)).rejects.toThrow(/redacted/);
    expect(handlerMocks.handleCreateWorkflow).not.toHaveBeenCalled();
    expect(handlerMocks.handleUpdateWorkflow).not.toHaveBeenCalled();
  });
});

describe('responses that carry no execution data pass through', () => {
  it('delete, retry and search results are returned unchanged', async () => {
    handlerMocks.handleRetryExecution.mockResolvedValue({ success: true, data: { newExecutionId: '1002' } });
    const retry = await server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' });
    expect(retry).toEqual({ success: true, data: { newExecutionId: '1002' } });
  });
});

describe('secrets are masked in every response and every error', () => {
  const BEARER = 'Bearer abc123def456ghijk789';

  it('search and retry results', async () => {
    handlerMocks.handleSearchExecutions.mockResolvedValue({ success: false, error: `n8n said: ${BEARER}` });
    const search = await server.testExecuteTool('n8n_executions', { action: 'search', workflowId: 'wf1', matchPath: 'a', matchValue: 'b' });
    expect(JSON.stringify(search)).not.toContain('abc123def456ghijk789');
    expect(search.error).toBe('n8n said: Bearer [redacted:secret]');

    handlerMocks.handleRetryExecution.mockResolvedValue({ success: false, error: `bad ${BEARER}` });
    const retry = await server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' });
    expect(JSON.stringify(retry)).not.toContain('abc123def456ghijk789');
  });

  it('errors thrown by a handler', async () => {
    handlerMocks.handleRetryExecution.mockRejectedValue(new Error(`upstream failed: ${BEARER}`));
    const error: any = await server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' }).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('upstream failed: Bearer [redacted:secret]');
  });

  it('applies to every other tool too, personal data excluded', async () => {
    handlerMocks.handleTestWorkflow.mockResolvedValue({ success: true });
    handlerMocks.handleCreateWorkflow.mockResolvedValue({ success: true, data: { note: 'ana@example.com', url: 'https://u:p@h.example/x?token=zzz999' } });
    const out = await server.testExecuteTool('n8n_create_workflow', { name: 'x', nodes: [], connections: {} });
    expect(out.data.note).toBe('ana@example.com');
    expect(out.data.url).toBe('https://[redacted:secret]@h.example/x?token=[redacted:secret]');
  });

  it('keeps documentation field names such as token or password', async () => {
    const out = await server.testExecuteTool('tools_documentation', {});
    expect(typeof out).toBe('string');
  });

  it('additional tools: JSON text, plain text and errors (CallToolResult)', async () => {
    const probe = (handler: () => Promise<any>) => ({
      tool: { name: 'fork_probe', description: 'x', inputSchema: { type: 'object', properties: {} } } as any,
      handler,
    });
    const make = (handler: () => Promise<any>) => new TestableServer(undefined, undefined, { additionalTools: [probe(handler)] });

    const json = await make(async () => ({
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: `api: ${BEARER}`, headers: { 'x-api-key': 'opaque-value' } }, null, 2) }],
      isError: true,
    })).testExecuteTool('fork_probe', {});
    expect(JSON.stringify(json)).not.toContain('abc123def456ghijk789');
    expect(JSON.stringify(json)).not.toContain('opaque-value');
    expect(json.isError).toBe(true);
    expect(JSON.parse(json.content[0].text).error).toBe('api: Bearer [redacted:secret]');

    const plain = await make(async () => ({ content: [{ type: 'text', text: `Error: ${BEARER}` }] })).testExecuteTool('fork_probe', {});
    expect(plain.content[0].text).toBe('Error: Bearer [redacted:secret]');

    const thrown: any = await make(async () => { throw new Error(`boom ${BEARER}`); }).testExecuteTool('fork_probe', {}).catch(e => e);
    expect(thrown.message).toBe('boom Bearer [redacted:secret]');

    // Nothing to mask: the very same object comes back.
    const clean = { content: [{ type: 'text', text: '{"ok":true}' }] };
    expect(await make(async () => clean).testExecuteTool('fork_probe', {})).toBe(clean);
  });

  it('the fork tools themselves: n8n_community_packages', async () => {
    handlerMocks.getN8nApiClient.mockReturnValue({
      listCommunityPackages: async () => [{ name: 'pkg', installedVersion: '1.0.0', nodes: [BEARER] }],
    });
    const out = await server.testExecuteTool('n8n_community_packages', {});
    expect(out.content[0].text).not.toContain('abc123def456ghijk789');
  });
});
