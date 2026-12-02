import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../utils/logger';
import { SkillResourceRegistry } from './skills/registry';
import type { SkillResource } from './skills/types';

// The bundled skills tell the model to "invoke them with the Skill tool", which clients such as
// ChatGPT do not have. Every skill read through this tool starts with this line instead.
const LOAD_HINT =
  '> In this MCP server, loading/invoking a skill means calling `n8n_skills({skill:"<name>"})` ' +
  '(and `n8n_skills({skill:"<name>", file:"<file>"})` for its supporting files). There is no separate Skill tool.\n\n';

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/** undefined/null/blank → absent; any other non-string → invalid. */
function optionalString(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  return { ok: true, value: trimmed === '' ? undefined : trimmed };
}

export async function handleN8nSkills(args: unknown = {}): Promise<CallToolResult> {
  try {
    if (args === undefined || args === null) args = {};
    if (typeof args !== 'object' || Array.isArray(args)) {
      return textResult('Expected an object with optional string fields: skill, file.', true);
    }
    const input = args as Record<string, unknown>;
    if (Object.keys(input).some(key => key !== 'skill' && key !== 'file')) {
      return textResult('Only skill and file arguments are supported.', true);
    }
    const skillArg = optionalString(input.skill);
    const fileArg = optionalString(input.file);
    if (!skillArg.ok) return textResult('skill must be a string.', true);
    if (!fileArg.ok) return textResult('file must be a string.', true);
    const skill = skillArg.value;
    const file = fileArg.value;
    if (file !== undefined && skill === undefined) {
      return textResult('Provide skill when specifying file.', true);
    }

    // server.ts loads the registry when the MCP server starts; this lazy load only matters when the
    // handler runs without a server (tests, other entry points). A missing data/skills is cheap to recheck.
    let resources = SkillResourceRegistry.getAll();
    if (resources.length === 0) {
      SkillResourceRegistry.load();
      resources = SkillResourceRegistry.getAll();
    }
    if (resources.length === 0) {
      return textResult('Skills are not bundled in this deployment (no data/skills directory).', true);
    }

    const groups = new Map<string, SkillResource[]>();
    for (const resource of resources) {
      const group = groups.get(resource.skillName) ?? [];
      group.push(resource);
      groups.set(resource.skillName, group);
    }
    const names = [...groups.keys()].sort();
    if (skill === undefined) {
      const lines = names.map(name => {
        const entries = groups.get(name)!;
        const main = entries.find(entry => entry.file.toLowerCase() === 'skill.md');
        const files = entries.filter(entry => entry !== main).map(entry => entry.file).sort();
        return `- ${name}: ${main?.description ?? 'No description'}; files: ${files.join(', ') || '(none)'}`;
      });
      return textResult(`${lines.join('\n')}\n\nRead a skill: n8n_skills({skill:"<name>"})`);
    }
    const entries = groups.get(skill);
    if (!entries) {
      return textResult(`Unknown skill. Valid skills: ${names.join(', ')}`, true);
    }
    const requestedFile = file === undefined ? 'skill.md' : `${file.replace(/\.md$/i, '')}.md`.toLowerCase();
    const entry = entries.find(resource => resource.file.toLowerCase() === requestedFile);
    if (!entry) {
      return textResult(`Unknown file. Valid files: ${entries.map(resource => resource.file).sort().join(', ')}`, true);
    }
    if (file !== undefined) return textResult(entry.content);

    const supportingFiles = entries.filter(resource => resource !== entry).map(resource => resource.file).sort();
    return textResult(
      `${LOAD_HINT}${entry.content}\n\nSupporting files: ${supportingFiles.join(', ') || '(none)'}.\n` +
        `Read a file: n8n_skills(${JSON.stringify({ skill, file: '<file>' })})`,
    );
  } catch (error) {
    logger.warn('n8n_skills failed to read the skill registry', error);
    return textResult('Unable to load skills from the registry.', true);
  }
}
