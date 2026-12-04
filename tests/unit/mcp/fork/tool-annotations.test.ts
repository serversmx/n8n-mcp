import { describe, it, expect } from 'vitest';
import { n8nDocumentationToolsFinal } from '../../../../src/mcp/tools';
import { n8nManagementTools, DESTRUCTIVE_TOOL_OPERATIONS } from '../../../../src/mcp/tools-n8n-manager';
import { getForkAdditionalTools } from '../../../../src/mcp/fork-additional-tools';

/**
 * MCP annotations on every tool of tools.ts and tools-n8n-manager.ts, and on the tools the
 * fork adds itself (the ones that enter through getForkAdditionalTools()).
 */
const forkTools = getForkAdditionalTools().map(t => t.tool);
const allTools = [...n8nDocumentationToolsFinal, ...n8nManagementTools, ...forkTools];

const DESTRUCTIVE = [
  'n8n_update_full_workflow', 'n8n_update_partial_workflow', 'n8n_delete_workflow', 'n8n_autofix_workflow',
  'n8n_test_workflow', 'n8n_executions', 'n8n_evaluations', 'n8n_workflow_versions', 'n8n_manage_datatable',
  'n8n_manage_folders', 'n8n_manage_variables', 'n8n_manage_credentials', 'n8n_manage_agents',
];
const READ_ONLY = [
  'tools_documentation', 'search_nodes', 'get_node', 'validate_node', 'get_template', 'search_templates', 'validate_workflow',
  'n8n_get_workflow', 'n8n_list_workflows', 'n8n_validate_workflow', 'n8n_health_check', 'n8n_audit_instance',
  'n8n_explore_node_resources', 'n8n_list_catalog',
  // fork
  'n8n_skills', 'chatwoot_doctor', 'n8n_community_packages', 'n8n_workflow_static_data',
];
// n8n_login only opens a session and saves a cookie; n8n_create_folder only adds a folder.
const ADDITIVE_WRITES = ['n8n_create_workflow', 'n8n_deploy_template', 'n8n_login', 'n8n_create_folder'];
// Writes organisation metadata only (the folder), reversible; classified on its own below.
const METADATA_WRITES = ['n8n_move_workflow'];

/** Operation names that delete, run, send or change something that already exists. */
const DESTRUCTIVE_WORDS = /^(delete|remove|archive|rollback|prune|cancel|retry|run|publish|unpublish|revert|call|trigger|pinned|direct|update|upsert|rename|move|apply)/i;

describe('tool annotations', () => {
  it('lists every tool once', () => {
    expect(new Set(allTools.map(t => t.name)).size).toBe(allTools.length);
    for (const name of [...DESTRUCTIVE, ...READ_ONLY, ...ADDITIVE_WRITES, ...METADATA_WRITES]) {
      expect(allTools.some(t => t.name === name), name).toBe(true);
    }
    // A new tool has to be classified here on purpose.
    expect(allTools.map(t => t.name).sort()).toEqual([...DESTRUCTIVE, ...READ_ONLY, ...ADDITIVE_WRITES, ...METADATA_WRITES].sort());
  });

  it.each(allTools.map(t => [t.name, t] as const))('%s declares all four hints and a title', (_name, tool) => {
    const a = tool.annotations;
    expect(a, 'annotations').toBeDefined();
    expect(typeof a!.title).toBe('string');
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
      expect(typeof a![hint], hint).toBe('boolean');
    }
  });

  it.each(allTools.map(t => [t.name, t] as const))('%s has coherent hints', (_name, tool) => {
    const a = tool.annotations!;
    if (a.readOnlyHint) {
      expect(a.destructiveHint).toBe(false);
      expect(a.idempotentHint).toBe(true);
    }
  });

  it.each(DESTRUCTIVE)('%s is destructive and not read-only', (name) => {
    const a = allTools.find(t => t.name === name)!.annotations!;
    expect(a.destructiveHint).toBe(true);
    expect(a.readOnlyHint).toBe(false);
  });

  it.each(READ_ONLY)('%s is read-only', (name) => {
    const a = allTools.find(t => t.name === name)!.annotations!;
    expect(a.readOnlyHint).toBe(true);
    expect(a.destructiveHint).toBe(false);
  });

  it.each(ADDITIVE_WRITES)('%s writes but only adds', (name) => {
    const a = allTools.find(t => t.name === name)!.annotations!;
    expect(a.readOnlyHint).toBe(false);
    expect(a.destructiveHint).toBe(false);
  });

  it('n8n_move_workflow writes but only changes the folder: not destructive, idempotent', () => {
    const a = allTools.find(t => t.name === 'n8n_move_workflow')!.annotations!;
    expect(a).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
  });

  it('the fork tools are the five known ones plus the new diagnostics', () => {
    expect(forkTools.map(t => t.name).sort()).toEqual([
      'chatwoot_doctor', 'n8n_community_packages', 'n8n_create_folder', 'n8n_login',
      'n8n_move_workflow', 'n8n_skills', 'n8n_workflow_static_data',
    ]);
  });

  it('every tool with destructive operations declares itself destructive', () => {
    for (const name of Object.keys(DESTRUCTIVE_TOOL_OPERATIONS)) {
      const a = allTools.find(t => t.name === name)!.annotations!;
      expect(a.destructiveHint, name).toBe(true);
      expect(a.readOnlyHint, name).toBe(false);
    }
  });

  it('a tool whose operations delete, run or change things is not declared read-only or harmless', () => {
    for (const tool of allTools) {
      const props = tool.inputSchema.properties ?? {};
      const values = ['action', 'mode', 'method', 'kind']
        .flatMap(key => (Array.isArray(props[key]?.enum) ? (props[key].enum as string[]) : []));
      const risky = values.filter(v => DESTRUCTIVE_WORDS.test(v));
      const writesWorkflow = 'applyFixes' in props || 'operations' in props;
      if (risky.length > 0 || writesWorkflow) {
        expect(tool.annotations!.destructiveHint, `${tool.name} offers ${risky.join(', ') || 'writes'}`).toBe(true);
      }
    }
  });

  it('n8n_executions stays destructive because it can retry and delete', () => {
    const tool = n8nManagementTools.find(t => t.name === 'n8n_executions')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(DESTRUCTIVE_TOOL_OPERATIONS.n8n_executions.has('retry')).toBe(true);
  });
});
