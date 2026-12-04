import { ToolDocumentation } from '../types';

/** serversmx fork tool. */
export const n8nCommunityPackagesDoc: ToolDocumentation = {
  name: 'n8n_community_packages',
  category: 'workflow_management',
  essentials: {
    description: 'List the community packages installed on the n8n instance with their installed version and node names (read-only, Public API).',
    keyParameters: [],
    example: 'n8n_community_packages({})',
    performance: 'One API call, ~100-300 ms',
    tips: [
      'Needs the API key scope communityPackage:list and n8n 3.x; a 403 or 404 is reported as such, never simulated.',
      'Compare installedVersion with the catalog this MCP knows (chatwoot_doctor does it for the Chatwoot node).',
      'Author names and emails are never returned.',
    ],
  },
  full: {
    description: `Reads GET /community-packages of the n8n Public API and returns, per package, {name, installedVersion, nodes}. Use it to know which version of a community node the instance really runs before trusting the node catalog of this MCP, or to confirm that a package was installed or updated.`,
    parameters: {},
    returns: '{success: true, data: {count, packages: [{name, installedVersion, nodes: [string]}]}} or {success: false, error, code} with code SCOPE_MISSING (403), NOT_AVAILABLE (404), NOT_CONFIGURED or API_ERROR.',
    examples: ['n8n_community_packages({})'],
    useCases: [
      'Check that @renatoascencio/n8n-nodes-chatwoot is installed and at the expected version',
      'Diagnose "node type not found" errors after an n8n upgrade',
    ],
    performance: 'One HTTP request to the Public API.',
    errorHandling: '403: the API key lacks the communityPackage:list scope. 404: the instance does not offer the endpoint (older than n8n 3.x). Both are returned as errors with a clear message; no data is invented.',
    bestPractices: ['Treat a failure as "unknown", not as "not installed"'],
    pitfalls: [
      'The list only covers community packages, not the nodes bundled with n8n',
      'In multi-tenant mode the call uses the instance context of the request',
    ],
    relatedTools: ['chatwoot_doctor', 'n8n_health_check', 'n8n_audit_instance'],
  },
};
