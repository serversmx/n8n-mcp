import { describe, it, expect, vi, beforeEach } from 'vitest';
import { N8nApiClient } from '@/services/n8n-api-client';
import { N8nNotFoundError, N8nServerError } from '@/utils/n8n-errors';

vi.mock('@/services/n8n-api-client');
vi.mock('@/database/node-repository');
vi.mock('@/services/workflow-validator');
vi.mock('@/config/n8n-api', () => ({
  getN8nApiConfig: vi.fn(),
  getOfficialMcpConfig: vi.fn().mockReturnValue(null),
  getOfficialMcpConfigFromContext: vi.fn().mockReturnValue(null),
}));
vi.mock('@/utils/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
  Logger: vi.fn().mockImplementation(function () { return { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }; }),
  LogLevel: { ERROR: 0, WARN: 1, INFO: 2, DEBUG: 3 },
}));
vi.mock('@/telemetry/telemetry-manager', () => ({ telemetry: { trackEvent: vi.fn() } }));

describe('execution handlers (fork additions)', () => {
  // The handlers module keeps its API client in a singleton, so the same object
  // serves every test and its mocks are reset in between.
  const api: any = {
    listExecutions: vi.fn(),
    getExecution: vi.fn(),
    getWorkflow: vi.fn(),
    retryExecution: vi.fn(),
  };
  let handlers: any;

  beforeEach(async () => {
    for (const fn of Object.values(api) as any[]) fn.mockReset();
    api.listExecutions.mockResolvedValue({ data: [], nextCursor: null });
    const { getN8nApiConfig } = await import('@/config/n8n-api');
    vi.mocked(getN8nApiConfig).mockReturnValue({ baseUrl: 'https://n8n.test.com', apiKey: 'k', timeout: 1000, maxRetries: 0, cfClientId: undefined, cfClientSecret: undefined });
    vi.mocked(N8nApiClient).mockImplementation(function () { return api; });
    handlers = await import('@/mcp/handlers-n8n-manager');
  });

  describe('handleListExecutions date range', () => {
    it('passes a validated, normalised range to the API', async () => {
      const result = await handlers.handleListExecutions({ workflowId: 'wf1', startedAfter: '2026-12-03', startedBefore: '2026-12-03T18:00:00-06:00' });
      expect(result.success).toBe(true);
      expect(api.listExecutions).toHaveBeenCalledWith(expect.objectContaining({
        workflowId: 'wf1',
        startedAfter: '2026-12-03T00:00:00.000Z',
        startedBefore: '2026-12-04T00:00:00.000Z',
      }));
    });

    it('sends no range keys when none was asked', async () => {
      await handlers.handleListExecutions({ limit: 5 });
      const params = api.listExecutions.mock.calls[0][0];
      expect(params).not.toHaveProperty('startedAfter');
      expect(params).not.toHaveProperty('startedBefore');
    });

    it('treats blank bounds as absent', async () => {
      await handlers.handleListExecutions({ startedAfter: '  ', startedBefore: '' });
      expect(api.listExecutions.mock.calls[0][0]).not.toHaveProperty('startedAfter');
    });

    it('rejects a malformed date and an inverted range without calling n8n', async () => {
      const bad = await handlers.handleListExecutions({ startedAfter: 'yesterday' });
      expect(bad).toMatchObject({ success: false, error: 'Invalid input' });
      const inverted = await handlers.handleListExecutions({ startedAfter: '2026-12-04', startedBefore: '2026-12-03' });
      expect(inverted).toMatchObject({ success: false, error: 'Invalid input' });
      expect(JSON.stringify(inverted.details)).toMatch(/later than/);
      expect(api.listExecutions).not.toHaveBeenCalled();
    });

    it('turns an API error into a failure response', async () => {
      api.listExecutions.mockRejectedValue(new N8nServerError('down', 503));
      expect(await handlers.handleListExecutions({})).toMatchObject({ success: false, code: 'SERVER_ERROR' });
    });
  });

  describe('handleSearchExecutions', () => {
    it('answers with metadata and maps failures', async () => {
      api.getWorkflow.mockResolvedValue({ nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }], connections: {} });
      api.listExecutions.mockResolvedValue({ data: [{ id: '1', status: 'success', startedAt: '2026-12-03T10:00:00Z', stoppedAt: '2026-12-03T10:00:01Z' }], nextCursor: null });
      api.getExecution.mockResolvedValue({
        id: '1', status: 'success', startedAt: '2026-12-03T10:00:00Z', stoppedAt: '2026-12-03T10:00:01Z',
        data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: { body: { conversation: { id: 12345 } } } }]] } }] } } },
      });
      const found = await handlers.handleSearchExecutions({ workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '12345' });
      expect(found.success).toBe(true);
      expect(found.data.executions).toHaveLength(1);

      expect(await handlers.handleSearchExecutions({ workflowId: 'wf1' })).toMatchObject({ success: false, error: 'Invalid input' });
      expect(await handlers.handleSearchExecutions({ workflowId: 'wf1', matchPath: '__proto__.x', matchValue: '1' })).toMatchObject({ success: false, error: 'Invalid input' });

      api.getWorkflow.mockRejectedValue(new N8nNotFoundError('workflow', 'wf1'));
      expect(await handlers.handleSearchExecutions({ workflowId: 'wf1', matchPath: 'a', matchValue: '1' })).toMatchObject({ success: false, code: 'NOT_FOUND' });
    });
  });

  describe('handleRetryExecution', () => {
    it('retries and reports the new id', async () => {
      api.retryExecution.mockResolvedValue({ id: '2' });
      const result = await handlers.handleRetryExecution({ id: '1' });
      expect(result).toMatchObject({ success: true, data: { newExecutionId: '2', retryOf: '1' } });
    });

    it('reports that retry is missing on an n8n without the route', async () => {
      api.retryExecution.mockRejectedValue(new N8nNotFoundError('route', '1'));
      api.getExecution.mockResolvedValue({ id: '1' });
      const result = await handlers.handleRetryExecution({ id: '1' });
      expect(result).toMatchObject({ success: false, code: 'RETRY_NOT_AVAILABLE' });
    });

    it('rejects a bad id', async () => {
      expect(await handlers.handleRetryExecution({ id: 'abc' })).toMatchObject({ success: false, error: 'Invalid input' });
      expect(api.retryExecution).not.toHaveBeenCalled();
    });
  });
});
