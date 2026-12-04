import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { AdditionalTool } from '../types/additional-tools';
import type { InstanceContext } from '../types/instance-context';
import { chatwootTools } from './tools-chatwoot';
import { n8nRestTools } from './tools-n8n-rest';
import { n8nSkillsTool } from './tools-n8n-skills';
import { handleN8nSkills } from './handlers-n8n-skills';
import { handleChatwootDoctor } from './handlers-chatwoot';
import { diagnosticTools } from './fork/tools-diagnostics';
import { handleCommunityPackages, handleWorkflowStaticData } from './fork/handlers-diagnostics';
import {
  handleN8nLogin,
  handleN8nCreateFolder,
  handleN8nMoveWorkflow,
} from './handlers-n8n-rest';

/**
 * serversmx fork: Chatwoot, n8n internal REST tools and bundled skill guides.
 *
 * Registered through upstream's `additionalTools` seam instead of editing the
 * built-in tool lists in server.ts, so syncing with czlonkowski/n8n-mcp does not
 * conflict in the server's tool registry.
 */

function toTool(definition: unknown): Tool {
  return definition as Tool;
}

function textResult(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

export function getForkAdditionalTools(): AdditionalTool[] {
  const tools: AdditionalTool[] = [
    { tool: toTool(n8nSkillsTool), handler: args => handleN8nSkills(args) },
  ];

  // Diagnostic, not gated by the n8n API configuration.
  for (const definition of chatwootTools) {
    tools.push({
      tool: toTool(definition),
      handler: async (args, context) =>
        textResult(await handleChatwootDoctor(args as Record<string, any>, context.instanceContext as InstanceContext | undefined)),
    });
  }

  // Read-only diagnostics over the Public API (API key), tenant-aware through the instance context.
  const diagnosticHandlers: Record<string, (args: unknown, context?: InstanceContext) => Promise<CallToolResult>> = {
    n8n_community_packages: handleCommunityPackages,
    n8n_workflow_static_data: handleWorkflowStaticData,
  };
  for (const definition of diagnosticTools) {
    const handler = diagnosticHandlers[definition.name];
    if (!handler) throw new Error(`No handler for diagnostic tool "${definition.name}"`);
    tools.push({
      tool: toTool(definition),
      handler: (args, context) => handler(args, context.instanceContext as InstanceContext | undefined),
    });
  }

  // Cookies from /rest/login would leak across tenants, so these are not offered
  // (and their handlers refuse) in multi-tenant mode.
  if (process.env.ENABLE_MULTI_TENANT !== 'true') {
    const restHandlers: Record<string, (args: unknown) => Promise<CallToolResult>> = {
      n8n_login: handleN8nLogin as (args: unknown) => Promise<CallToolResult>,
      n8n_create_folder: handleN8nCreateFolder as (args: unknown) => Promise<CallToolResult>,
      n8n_move_workflow: handleN8nMoveWorkflow as (args: unknown) => Promise<CallToolResult>,
    };
    for (const definition of n8nRestTools) {
      const handler = restHandlers[definition.name];
      if (!handler) throw new Error(`No handler for n8n REST tool "${definition.name}"`);
      tools.push({ tool: toTool(definition), handler: args => handler(args) });
    }
  }

  return tools;
}
