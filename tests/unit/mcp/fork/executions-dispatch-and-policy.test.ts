import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const handlerMocks = vi.hoisted(() => ({
  handleGetExecution: vi.fn(),
  handleListExecutions: vi.fn(),
  handleDeleteExecution: vi.fn(),
  handleSearchExecutions: vi.fn(),
  handleRetryExecution: vi.fn(),
}));

vi.mock('../../../../src/mcp/handlers-n8n-manager', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, ...handlerMocks };
});
vi.mock('../../../../src/database/database-adapter');
vi.mock('../../../../src/database/node-repository');
vi.mock('../../../../src/templates/template-service');
vi.mock('../../../../src/utils/logger');

import { N8NDocumentationMCPServer } from '../../../../src/mcp/server';
import { resetToolPolicyCache } from '../../../../src/mcp/tool-policy';
import { DESTRUCTIVE_TOOL_OPERATIONS, n8nManagementTools } from '../../../../src/mcp/tools-n8n-manager';
import { resolve } from 'path';
import { readFileSync } from 'fs';

class TestableServer extends N8NDocumentationMCPServer {
  public async testExecuteTool(name: string, args: any): Promise<any> {
    return (this as any).executeTool(name, args);
  }
  public filtered(ops: Map<string, Set<string>>): Map<string, any> {
    return (this as any).buildFilteredToolDefinitions(ops);
  }
}

/** The README recipe, read from the file so the test fails when the docs drift. */
function recipeFrom(file: string, anchor: string): string {
  const text = readFileSync(resolve(__dirname, '../../../../', file), 'utf8');
  const at = text.indexOf(anchor);
  expect(at, `${anchor} in ${file}`).toBeGreaterThan(-1);
  const line = text.slice(at).split('\n').find(l => l.startsWith('DISABLED_TOOL_OPERATIONS='));
  expect(line, `recipe line in ${file}`).toBeTruthy();
  return line!.slice('DISABLED_TOOL_OPERATIONS='.length).trim();
}

let server: TestableServer;

beforeEach(() => {
  process.env.NODE_DB_PATH = ':memory:';
  process.env.N8N_API_URL = 'https://example.invalid';
  process.env.N8N_API_KEY = 'test-key';
  delete process.env.DISABLED_TOOL_OPERATIONS;
  delete process.env.DISABLED_TOOLS;
  resetToolPolicyCache();
  server = new TestableServer();
  vi.clearAllMocks();
  for (const mock of Object.values(handlerMocks)) mock.mockResolvedValue({ success: true, data: {} });
});

afterEach(() => {
  delete process.env.NODE_DB_PATH;
  delete process.env.N8N_API_URL;
  delete process.env.N8N_API_KEY;
  delete process.env.DISABLED_TOOL_OPERATIONS;
  delete process.env.DISABLED_TOOLS;
  resetToolPolicyCache();
});

describe('n8n_executions action dispatch', () => {
  it('routes search and retry to their handlers', async () => {
    await server.testExecuteTool('n8n_executions', { action: 'search', workflowId: 'wf1', matchPath: 'a', matchValue: '1' });
    expect(handlerMocks.handleSearchExecutions).toHaveBeenCalledTimes(1);
    await server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' });
    expect(handlerMocks.handleRetryExecution).toHaveBeenCalledTimes(1);
    expect(handlerMocks.handleListExecutions).not.toHaveBeenCalled();
    expect(handlerMocks.handleDeleteExecution).not.toHaveBeenCalled();
  });

  it('requires an id for retry', async () => {
    await expect(server.testExecuteTool('n8n_executions', { action: 'retry' })).rejects.toThrow('id is required for action=retry');
    await expect(server.testExecuteTool('n8n_executions', { action: 'retry', id: '  ' })).rejects.toThrow('id is required');
    expect(handlerMocks.handleRetryExecution).not.toHaveBeenCalled();
  });

  it('lists the new actions in the unknown-action error', async () => {
    await expect(server.testExecuteTool('n8n_executions', { action: 'purge' })).rejects.toThrow(/get, list, search, retry, delete/);
  });

  it('offers the new actions in the schema', () => {
    const tool = n8nManagementTools.find(t => t.name === 'n8n_executions')!;
    expect((tool.inputSchema.properties.action as any).enum).toEqual(['get', 'list', 'search', 'retry', 'delete']);
    for (const param of ['startedAfter', 'startedBefore', 'matchPath', 'matchValue', 'maxScanned', 'loadWorkflow', 'redact']) {
      expect(tool.inputSchema.properties[param], param).toBeDefined();
    }
  });
});

describe('read-only deployment', () => {
  it('retry is a destructive operation', () => {
    expect(DESTRUCTIVE_TOOL_OPERATIONS.n8n_executions.has('retry')).toBe(true);
    expect(DESTRUCTIVE_TOOL_OPERATIONS.n8n_executions.has('search')).toBe(false);
  });

  it('the README recipe blocks retry (and delete) and leaves search, get and list working', async () => {
    process.env.DISABLED_TOOL_OPERATIONS = recipeFrom('README.md', '### Read-Only Deployment');
    resetToolPolicyCache();
    server = new TestableServer();

    await expect(server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' })).rejects.toThrow(/disabled by server policy/);
    await expect(server.testExecuteTool('n8n_executions', { action: 'delete', id: '1001' })).rejects.toThrow(/disabled by server policy/);
    expect(handlerMocks.handleRetryExecution).not.toHaveBeenCalled();
    expect(handlerMocks.handleDeleteExecution).not.toHaveBeenCalled();

    await server.testExecuteTool('n8n_executions', { action: 'search', workflowId: 'wf1', matchPath: 'a', matchValue: '1' });
    await server.testExecuteTool('n8n_executions', { action: 'list' });
    await server.testExecuteTool('n8n_executions', { action: 'get', id: '1001' });
    expect(handlerMocks.handleSearchExecutions).toHaveBeenCalledTimes(1);
    expect(handlerMocks.handleListExecutions).toHaveBeenCalledTimes(1);
    expect(handlerMocks.handleGetExecution).toHaveBeenCalledTimes(1);
  });

  it('without retry in the policy the call goes through (the guard is the policy entry)', async () => {
    process.env.DISABLED_TOOL_OPERATIONS = 'n8n_executions:delete';
    resetToolPolicyCache();
    server = new TestableServer();
    await server.testExecuteTool('n8n_executions', { action: 'retry', id: '1001' });
    expect(handlerMocks.handleRetryExecution).toHaveBeenCalledTimes(1);
  });

  it('the tool only counts as read-only once both delete and retry are blocked', () => {
    const both = server.filtered(new Map([['n8n_executions', new Set(['delete', 'retry'])]])).get('n8n_executions');
    expect(both.annotations.readOnlyHint).toBe(true);
    expect(both.annotations.destructiveHint).toBe(false);
    expect((both.inputSchema.properties.action.enum as string[])).toEqual(['get', 'list', 'search']);

    const onlyDelete = server.filtered(new Map([['n8n_executions', new Set(['delete'])]])).get('n8n_executions');
    expect(onlyDelete.annotations.readOnlyHint).toBe(false);
    expect(onlyDelete.annotations.destructiveHint).toBe(true);
  });

  it.each([
    ['README.md', '### Read-Only Deployment'],
    ['docs/HTTP_DEPLOYMENT.md', '### Read-Only Deployment Recipe'],
  ])('the recipe in %s names every destructive operation of every tool', (file, anchor) => {
    const recipe = recipeFrom(file, anchor);
    const entries = new Map(recipe.split(';').map(e => {
      const [tool, ops] = e.split(':');
      return [tool, new Set(ops.split(',').map(o => o.toLowerCase()))] as const;
    }));
    for (const [tool, ops] of Object.entries(DESTRUCTIVE_TOOL_OPERATIONS)) {
      for (const op of ops) {
        expect(entries.get(tool)?.has(op), `${file}: ${tool}:${op}`).toBe(true);
      }
    }
  });

  it('.env.example carries the same recipe', () => {
    const text = readFileSync(resolve(__dirname, '../../../../.env.example'), 'utf8');
    const line = text.split('\n').find(l => l.startsWith('# DISABLED_TOOL_OPERATIONS=') && l.includes('n8n_executions'));
    expect(line).toBeTruthy();
    const recipe = line!.slice('# DISABLED_TOOL_OPERATIONS='.length);
    const entries = new Map(recipe.split(';').map(e => {
      const [tool, ops] = e.split(':');
      return [tool, new Set(ops.split(',').map(o => o.toLowerCase()))] as const;
    }));
    for (const [tool, ops] of Object.entries(DESTRUCTIVE_TOOL_OPERATIONS)) {
      for (const op of ops) expect(entries.get(tool)?.has(op), `.env.example: ${tool}:${op}`).toBe(true);
    }
  });
});
