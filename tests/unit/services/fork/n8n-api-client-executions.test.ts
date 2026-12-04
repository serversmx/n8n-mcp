import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { N8nApiClient } from '../../../../src/services/n8n-api-client';
import { N8nNotFoundError, N8nApiError, N8nValidationError } from '../../../../src/utils/n8n-errors';

vi.mock('axios');
vi.mock('dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('../../../../src/utils/logger');

/** serversmx fork: the execution date range and the retry route of the Public API. */
describe('N8nApiClient executions (fork)', () => {
  let client: N8nApiClient;
  let mockAxiosInstance: any;

  const axiosError = (status: number, message = 'failed') => {
    const error = new Error(message) as any;
    error.isAxiosError = true;
    error.config = {};
    error.response = { status, data: { message } };
    return error;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAxiosInstance = {
      defaults: { baseURL: 'https://n8n.example.com/api/v1' },
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn((_ok, onRejected) => { mockAxiosInstance._onRejected = onRejected; return 0; }) },
      },
      get: vi.fn(),
      post: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    };
    vi.mocked(axios.create).mockReturnValue(mockAxiosInstance as any);
    client = new N8nApiClient({ baseUrl: 'https://n8n.example.com', apiKey: 'k', timeout: 1000, maxRetries: 0 });
  });

  const failWith = (method: 'get' | 'post', status: number) => {
    mockAxiosInstance[method].mockImplementation(async () => {
      throw await mockAxiosInstance._onRejected(axiosError(status)).catch((e: unknown) => e);
    });
  };

  describe('listExecutions date range', () => {
    it('sends startedAfter and startedBefore to the API', async () => {
      mockAxiosInstance.get.mockResolvedValue({ data: { data: [], nextCursor: null } });
      await client.listExecutions({ workflowId: 'wf1', startedAfter: '2026-12-03T00:00:00.000Z', startedBefore: '2026-12-04T00:00:00.000Z', limit: 100 });
      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/executions', {
        params: { workflowId: 'wf1', startedAfter: '2026-12-03T00:00:00.000Z', startedBefore: '2026-12-04T00:00:00.000Z', limit: 100 },
      });
    });

    it('maps an API error', async () => {
      failWith('get', 400);
      await expect(client.listExecutions({ startedAfter: 'x' })).rejects.toBeInstanceOf(N8nValidationError);
    });
  });

  describe('retryExecution', () => {
    it('posts to the retry route with no body fields by default', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { id: '1002', status: 'running' } });
      const result = await client.retryExecution('1001');
      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/executions/1001/retry', {});
      expect(result).toEqual({ id: '1002', status: 'running' });
    });

    it('sends loadWorkflow when given', async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { id: '1002' } });
      await client.retryExecution('1001', true);
      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/executions/1001/retry', { loadWorkflow: true });
      await client.retryExecution('1001', false);
      expect(mockAxiosInstance.post).toHaveBeenLastCalledWith('/executions/1001/retry', { loadWorkflow: false });
    });

    it('rejects an id that is not a safe path segment before making a request', async () => {
      await expect(client.retryExecution('1/../../workflows')).rejects.toThrow();
      await expect(client.retryExecution('')).rejects.toThrow();
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it('maps 404 and 405 so the caller can tell the route is missing', async () => {
      failWith('post', 404);
      await expect(client.retryExecution('1001')).rejects.toBeInstanceOf(N8nNotFoundError);
      failWith('post', 405);
      const error = await client.retryExecution('1001').catch(e => e);
      expect(error).toBeInstanceOf(N8nApiError);
      expect(error.statusCode).toBe(405);
    });
  });
});
