import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { N8nApiError, N8nNotFoundError } from '@/utils/n8n-errors';

const api: any = { listCommunityPackages: vi.fn(), getWorkflow: vi.fn() };

vi.mock('@/mcp/handlers-n8n-manager', () => ({ getN8nApiClient: vi.fn(() => api) }));
vi.mock('@/utils/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

import { handleCommunityPackages, handleWorkflowStaticData } from '@/mcp/fork/handlers-diagnostics';
import { getN8nApiClient } from '@/mcp/handlers-n8n-manager';

const txt = (r: any): string => r.content[0].text;
const parse = (r: any) => JSON.parse(txt(r));

describe('n8n_community_packages', () => {
  beforeEach(() => { api.listCommunityPackages.mockReset(); });

  it('returns name, version and nodes', async () => {
    api.listCommunityPackages.mockResolvedValue([{ name: '@a/n8n-nodes-x', installedVersion: '1.2.3', nodes: ['X'] }]);
    const r = await handleCommunityPackages({});
    expect(r.isError).toBeFalsy();
    expect(parse(r).data).toEqual({ count: 1, packages: [{ name: '@a/n8n-nodes-x', installedVersion: '1.2.3', nodes: ['X'] }] });
  });

  it('403 names the missing scope and invents nothing', async () => {
    api.listCommunityPackages.mockRejectedValue(new N8nApiError('Forbidden', 403, 'FORBIDDEN'));
    const r = await handleCommunityPackages({});
    expect(r.isError).toBe(true);
    expect(parse(r)).toMatchObject({ success: false, code: 'SCOPE_MISSING' });
    expect(parse(r).error).toContain('communityPackage:list');
  });

  it('404 says the endpoint is not available', async () => {
    api.listCommunityPackages.mockRejectedValue(new N8nNotFoundError('nope'));
    const r = await handleCommunityPackages({});
    expect(parse(r)).toMatchObject({ success: false, code: 'NOT_AVAILABLE' });
  });

  it('other API errors are returned masked', async () => {
    api.listCommunityPackages.mockRejectedValue(new Error('boom Bearer abcdefghijklmnopqrstuvwxyz0123456789'));
    const r = await handleCommunityPackages({});
    expect(r.isError).toBe(true);
    expect(parse(r).code).toBe('API_ERROR');
    expect(parse(r).error).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('reports a missing API configuration', async () => {
    vi.mocked(getN8nApiClient).mockReturnValueOnce(null);
    const r = await handleCommunityPackages({});
    expect(parse(r)).toMatchObject({ success: false, code: 'NOT_CONFIGURED' });
  });
});

describe('n8n_workflow_static_data', () => {
  const staticData = {
    global: { cursor: 41, lastId: 'abc' },
    'node:Poll': { token: 'x', contact: 'Ana ana@example.com' },
    big: { text: 'a'.repeat(5000) },
  };
  beforeEach(() => {
    api.getWorkflow.mockReset();
    api.getWorkflow.mockResolvedValue({ id: 'wf1', staticData });
    delete process.env.N8N_MCP_REDACT;
  });
  afterEach(() => { delete process.env.N8N_MCP_REDACT; });

  it('list returns keys, types and sizes but no values', async () => {
    const r = await handleWorkflowStaticData({ workflowId: 'wf1' });
    const body = parse(r);
    expect(body.data.keys.map((k: any) => k.key)).toEqual(['global', 'node:Poll', 'big']);
    expect(body.data.keys[0]).toMatchObject({ type: 'object' });
    expect(body.data.keys[2].approxBytes).toBeGreaterThan(5000);
    expect(txt(r)).not.toContain('ana@example.com');
    expect(txt(r)).not.toContain('"cursor"');
  });

  it('list of a workflow without staticData is empty', async () => {
    api.getWorkflow.mockResolvedValue({ id: 'wf1', staticData: null });
    expect(parse(await handleWorkflowStaticData({ workflowId: 'wf1' })).data).toMatchObject({ hasStaticData: false, keys: [] });
  });

  it('get returns one key and always masks secrets', async () => {
    api.getWorkflow.mockResolvedValue({ id: 'wf1', staticData: { global: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789', n: 1 } } });
    const body = parse(await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'global' }));
    expect(body.data.value.n).toBe(1);
    expect(JSON.stringify(body)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(body.redaction.applied).toBe(false);
  });

  it('get masks a value by its key name (a scalar under apiToken or phone)', async () => {
    api.getWorkflow.mockResolvedValue({ id: 'wf1', staticData: { apiToken: 'opaque-value', phone: '+5215512345678', jsonCfg: '{"X-Api-Key":"opaque-value"}' } });
    const token = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'apiToken' });
    expect(txt(token)).not.toContain('opaque-value');
    expect(parse(token).data.value).toBe('[redacted:secret]');
    expect(txt(await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'jsonCfg' }))).not.toContain('opaque-value');
    const phone = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'phone', redact: true });
    expect(parse(phone).data.value).toBe('[redacted:phone]');
  });

  it('get masks personal data with redact:true or N8N_MCP_REDACT', async () => {
    const withFlag = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'node:Poll', redact: true });
    expect(txt(withFlag)).not.toContain('ana@example.com');
    expect(parse(withFlag).redaction.applied).toBe(true);
    const plain = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'node:Poll' });
    expect(txt(plain)).toContain('ana@example.com');
    process.env.N8N_MCP_REDACT = 'always';
    const forced = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'node:Poll', redact: false });
    expect(txt(forced)).not.toContain('ana@example.com');
  });

  it('get caps the size and returns a preview', async () => {
    const body = parse(await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'big', maxBytes: 1000 }));
    expect(body.data.truncated).toBe(true);
    expect(body.data.value).toBeUndefined();
    expect(Buffer.byteLength(body.data.preview)).toBeLessThanOrEqual(1000);
    expect(body.data.approxBytes).toBeGreaterThan(5000);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects key %s without calling the API', async (key) => {
    const r = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key });
    expect(r.isError).toBe(true);
    expect(parse(r).code).toBe('INVALID_ARGS');
    expect(api.getWorkflow).not.toHaveBeenCalled();
  });

  it('does not read inherited properties', async () => {
    const r = await handleWorkflowStaticData({ workflowId: 'wf1', action: 'get', key: 'toString' });
    expect(parse(r).code).toBe('KEY_NOT_FOUND');
  });

  it('validates inputs', async () => {
    for (const args of [{}, { workflowId: '' }, { workflowId: 'wf1', action: 'delete' }, { workflowId: 'wf1', action: 'get' }, { workflowId: 'wf1', action: 'get', key: 'global', maxBytes: 5 }]) {
      const r = await handleWorkflowStaticData(args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(parse(r).code).toBe('INVALID_ARGS');
    }
    expect(api.getWorkflow).not.toHaveBeenCalled();
  });

  it('returns a clear error when the API fails', async () => {
    api.getWorkflow.mockRejectedValue(new N8nNotFoundError('Workflow', 'zzz'));
    const r = await handleWorkflowStaticData({ workflowId: 'zzz' });
    expect(r.isError).toBe(true);
    expect(parse(r)).toMatchObject({ success: false, code: 'NOT_FOUND' });
  });

  it('offers no write or delete action', async () => {
    const { workflowStaticDataTool } = await import('@/mcp/fork/tools-diagnostics');
    expect((workflowStaticDataTool.inputSchema.properties as any).action.enum).toEqual(['list', 'get']);
    expect(workflowStaticDataTool.description).toContain('optimistic locking');
  });
});
