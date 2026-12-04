import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { N8NDocumentationMCPServer } from '../../../../src/mcp/server';

vi.mock('../../../../src/database/database-adapter');
vi.mock('../../../../src/database/node-repository');
vi.mock('../../../../src/templates/template-service');
vi.mock('../../../../src/utils/logger');
vi.mock('../../../../src/services/n8n-rest-client', () => ({
  n8nRestLogin: vi.fn(),
  n8nRestCreateFolder: vi.fn(async () => ({ id: 'f' })),
  n8nRestMoveWorkflow: vi.fn(async () => ({ id: 'w' })),
}));

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { getForkAdditionalTools } from '../../../../src/mcp/fork-additional-tools';
import * as restClient from '../../../../src/services/n8n-rest-client';

const WRITERS = ['n8n_login', 'n8n_create_folder', 'n8n_move_workflow'];
const FORK_TOOLS = [...WRITERS, 'n8n_skills', 'chatwoot_doctor', 'n8n_community_packages', 'n8n_workflow_static_data'];

function createServer() {
  const server = new N8NDocumentationMCPServer();
  const handler = (method: string) => (server as any).server._requestHandlers.get(method);
  return {
    server,
    listTools: async () => ((await handler('tools/list')({ method: 'tools/list', params: {} }, {})).tools as any[]).map(t => t.name as string),
    callTool: (name: string, args: Record<string, unknown>) =>
      handler('tools/call')({ method: 'tools/call', params: { name, arguments: args } }, {}),
  };
}

/** DISABLED_TOOLS must hide and block the tools the fork adds, which is how a read-only deployment removes the writers. */
describe('DISABLED_TOOLS on the fork tools', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_DB_PATH', ':memory:');
    vi.stubEnv('ENABLE_MULTI_TENANT', '');
    vi.clearAllMocks();
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('lists every fork tool when nothing is disabled', async () => {
    const names = await createServer().listTools();
    for (const name of FORK_TOOLS) expect(names, name).toContain(name);
  });

  it('hides the writers and refuses their calls without running them', async () => {
    vi.stubEnv('DISABLED_TOOLS', 'n8n_create_folder,n8n_move_workflow');
    const { listTools, callTool, server } = createServer();
    const names = await listTools();
    expect(names).not.toContain('n8n_create_folder');
    expect(names).not.toContain('n8n_move_workflow');
    expect(names).toContain('n8n_login');
    expect(names).toContain('n8n_community_packages');

    const folder = await callTool('n8n_create_folder', { baseUrl: 'https://n8n.example.com', projectId: 'p', name: 'x' });
    const move = await callTool('n8n_move_workflow', { baseUrl: 'https://n8n.example.com', workflowId: 'w', parentFolderId: 'f' });
    for (const r of [folder, move]) {
      expect(r.isError).toBe(true);
      expect(JSON.parse(r.content[0].text).error).toBe('TOOL_DISABLED');
    }
    // Defense in depth: a direct executeTool call is refused too.
    await expect((server as any).executeTool('n8n_move_workflow', { baseUrl: 'https://n8n.example.com', workflowId: 'w', parentFolderId: 'f' }))
      .rejects.toThrow(/disabled/);
    expect(restClient.n8nRestCreateFolder).not.toHaveBeenCalled();
    expect(restClient.n8nRestMoveWorkflow).not.toHaveBeenCalled();
  });

  it('the same call runs when the tool is not disabled', async () => {
    const r = await createServer().callTool('n8n_move_workflow', { baseUrl: 'https://n8n.example.com', workflowId: 'w', parentFolderId: 'f' });
    expect(r.isError).toBeFalsy();
    expect(restClient.n8nRestMoveWorkflow).toHaveBeenCalledTimes(1);
  });

  it('hides and blocks the new read-only diagnostics too', async () => {
    vi.stubEnv('DISABLED_TOOLS', 'n8n_community_packages,n8n_workflow_static_data');
    const { listTools, callTool } = createServer();
    const names = await listTools();
    expect(names).not.toContain('n8n_community_packages');
    expect(names).not.toContain('n8n_workflow_static_data');
    const r = await callTool('n8n_workflow_static_data', { workflowId: 'w' });
    expect(JSON.parse(r.content[0].text).error).toBe('TOOL_DISABLED');
  });

  it.each(['README.md', 'docs/HTTP_DEPLOYMENT.md'])('the Read-Only recipe in %s disables every fork tool that is not read-only', (file) => {
    const text = readFileSync(resolve(__dirname, '../../../../', file), 'utf8');
    const at = text.indexOf('Read-Only Deployment');
    const line = text.slice(at).split('\n').find(l => l.startsWith('DISABLED_TOOLS='));
    expect(line, `DISABLED_TOOLS line in ${file}`).toBeTruthy();
    const listed = new Set(line!.slice('DISABLED_TOOLS='.length).split(',').map(n => n.trim()));
    const writers = getForkAdditionalTools().map(t => t.tool).filter(t => t.annotations?.readOnlyHint !== true).map(t => t.name);
    expect(writers.sort()).toEqual([...WRITERS].sort());
    for (const name of writers) expect(listed.has(name), name).toBe(true);
  });
});
