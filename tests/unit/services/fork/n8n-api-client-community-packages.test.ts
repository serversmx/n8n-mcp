import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { N8nApiClient } from '../../../../src/services/n8n-api-client';
import { N8nApiError, N8nNotFoundError } from '../../../../src/utils/n8n-errors';

vi.mock('axios');
vi.mock('dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('../../../../src/utils/logger');

/** serversmx fork: GET /community-packages. */
describe('N8nApiClient.listCommunityPackages (fork)', () => {
  let client: N8nApiClient;
  let mockAxiosInstance: any;

  const axiosError = (status: number) => {
    const error = new Error('failed') as any;
    error.isAxiosError = true;
    error.config = {};
    error.response = { status, data: { message: 'failed' } };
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
    };
    vi.mocked(axios.create).mockReturnValue(mockAxiosInstance as any);
    client = new N8nApiClient({ baseUrl: 'https://n8n.example.com', apiKey: 'k', timeout: 1000, maxRetries: 0 });
  });

  it('keeps name, version and node names and drops the author', async () => {
    mockAxiosInstance.get.mockResolvedValue({ status: 200, data: [{
      packageName: '@renatoascencio/n8n-nodes-chatwoot', installedVersion: '0.9.2', authorName: 'R', authorEmail: 'r@example.com',
      installedNodes: [{ name: 'Chatwoot', type: 'chatwoot' }, { type: 'chatwootTrigger' }],
    }] });
    const packages = await client.listCommunityPackages();
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/community-packages');
    expect(packages).toEqual([{ name: '@renatoascencio/n8n-nodes-chatwoot', installedVersion: '0.9.2', nodes: ['Chatwoot', 'chatwootTrigger'] }]);
    expect(JSON.stringify(packages)).not.toContain('example.com');
  });

  it('accepts a {data: []} envelope and skips malformed items', async () => {
    mockAxiosInstance.get.mockResolvedValue({ status: 200, data: { data: [{ packageName: 'a', installedVersion: '1' }, null, { nope: true }] } });
    expect(await client.listCommunityPackages()).toEqual([{ name: 'a', installedVersion: '1', nodes: [] }]);
  });

  it('rejects an unexpected body instead of inventing an empty list', async () => {
    mockAxiosInstance.get.mockResolvedValue({ status: 200, data: '<html>' });
    await expect(client.listCommunityPackages()).rejects.toBeInstanceOf(N8nApiError);
  });

  it('maps 403 and 404 to errors the caller can tell apart', async () => {
    mockAxiosInstance.get.mockImplementation(async () => { throw await mockAxiosInstance._onRejected(axiosError(403)).catch((e: unknown) => e); });
    const forbidden = await client.listCommunityPackages().catch(e => e);
    expect(forbidden).toBeInstanceOf(N8nApiError);
    expect(forbidden.statusCode).toBe(403);
    mockAxiosInstance.get.mockImplementation(async () => { throw await mockAxiosInstance._onRejected(axiosError(404)).catch((e: unknown) => e); });
    await expect(client.listCommunityPackages()).rejects.toBeInstanceOf(N8nNotFoundError);
  });
});
