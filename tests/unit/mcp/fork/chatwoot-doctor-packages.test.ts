import { describe, it, expect, vi, beforeEach } from 'vitest';
import { N8nApiError, N8nNotFoundError } from '@/utils/n8n-errors';

const api: any = { healthCheck: vi.fn(), listCredentials: vi.fn(), listCommunityPackages: vi.fn() };

vi.mock('@/mcp/handlers-n8n-manager', () => ({ getN8nApiClient: vi.fn(() => api) }));
vi.mock('@/config/n8n-api', () => ({
  getN8nApiConfig: vi.fn(() => ({ baseUrl: 'https://n8n.test', apiKey: 'secret-api-key-123456789', timeout: 1000, maxRetries: 0 })),
  getN8nApiConfigFromContext: vi.fn(() => null),
}));
vi.mock('@/utils/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() } }));

import { handleChatwootDoctor } from '@/mcp/handlers-chatwoot';
import { ChatwootIntegration } from '@/integrations/chatwoot';

const PKG = ChatwootIntegration.getPackageName();
const CATALOG = ChatwootIntegration.getPackageVersion();

describe('chatwoot_doctor installed version', () => {
  beforeEach(() => {
    api.healthCheck.mockReset().mockResolvedValue({ n8nVersion: '3.4.2' });
    api.listCredentials.mockReset().mockResolvedValue({ data: [{ name: 'Chatwoot', type: 'chatwootApi' }] });
    api.listCommunityPackages.mockReset();
  });

  it('verifies installation and raises no advisory when versions match', async () => {
    api.listCommunityPackages.mockResolvedValue([{ name: PKG, installedVersion: CATALOG, nodes: ['Chatwoot'] }]);
    const { data } = (await handleChatwootDoctor({})) as any;
    expect(data.chatwootNode).toMatchObject({ installationVerified: true, installed: true, installedVersion: CATALOG, versionMatchesCatalog: true });
    expect(data.summary.advisories.some((a: string) => a.includes(PKG))).toBe(false);
  });

  it('adds an advisory when the installed version differs', async () => {
    api.listCommunityPackages.mockResolvedValue([{ name: PKG, installedVersion: '0.0.1', nodes: [] }]);
    const { data } = (await handleChatwootDoctor({})) as any;
    expect(data.chatwootNode).toMatchObject({ installationVerified: true, versionMatchesCatalog: false, installedVersion: '0.0.1' });
    expect(data.summary.advisories.join(' ')).toContain('0.0.1');
  });

  it('adds an advisory when the package is not installed', async () => {
    api.listCommunityPackages.mockResolvedValue([{ name: 'other', installedVersion: '1.0.0', nodes: [] }]);
    const { data } = (await handleChatwootDoctor({})) as any;
    expect(data.chatwootNode).toMatchObject({ installationVerified: true, installed: false, installedVersion: null });
    expect(data.summary.advisories.join(' ')).toContain('not installed');
  });

  it.each([
    [new N8nApiError('Forbidden', 403, 'FORBIDDEN'), 'SCOPE_MISSING', 'communityPackage:list'],
    [new N8nNotFoundError('x'), 'NOT_AVAILABLE', 'not available'],
  ])('keeps the old behaviour and explains why when the list is unreadable (%#)', async (error, code, text) => {
    api.listCommunityPackages.mockRejectedValue(error);
    const { data } = (await handleChatwootDoctor({})) as any;
    expect(data.chatwootNode.installationVerified).toBe(false);
    expect(data.chatwootNode.packagesCheck).toEqual({ available: false, code });
    expect(data.chatwootNode.note).toContain(text);
    expect(data.chatwootNode.credentialsFound).toBe(1);
  });

  it('never returns the API key, in verbose mode either', async () => {
    api.listCommunityPackages.mockRejectedValue(new Error('failed with secret-api-key-123456789'));
    const { data } = (await handleChatwootDoctor({ verbose: true })) as any;
    expect(JSON.stringify(data)).not.toContain('secret-api-key-123456789');
  });

  it('reduces a Chatwoot URL with credentials to its origin and path', async () => {
    api.listCommunityPackages.mockResolvedValue([]);
    const { data } = (await handleChatwootDoctor({ chatwootBaseUrl: 'https://' + 'user:pass' + '@chat.example.com/?api_access_token=abcdefghijklmnopqrstuvwxyz' })) as any;
    expect(JSON.stringify(data.chatwootApi)).not.toContain('pass');
    expect(data.chatwootApi.baseUrl).toBe('https://chat.example.com');
  });
});
