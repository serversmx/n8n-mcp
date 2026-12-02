import type { ToolDefinition } from '../types';

export const n8nSkillsTool: ToolDefinition = {
  name: 'n8n_skills',
  description: 'Expert guides (n8n-skills pack) for building correct n8n workflows: expressions, node configuration, Code node (JS/Python), AI agents, error handling, binary data, sub-workflows, patterns, validation errors, and using this MCP\'s tools. Call FIRST on any n8n workflow task: read skill "using-n8n-mcp-skills" (the router), then the specialist skill it points to, BEFORE writing expressions/Code nodes, configuring complex nodes, building AI agents, or fixing validation errors. No arguments = list all skills.',
  inputSchema: {
    type: 'object',
    properties: {
      skill: { type: 'string', description: 'Skill directory name from the skills list' },
      file: { type: 'string', description: 'File name, with or without .md; defaults to SKILL.md' },
    },
    additionalProperties: false,
  },
  annotations: {
    title: 'n8n Skills',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};
