import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import { handleN8nSkills } from '@/mcp/handlers-n8n-skills';
import { getForkAdditionalTools } from '@/mcp/fork-additional-tools';
import { SkillResourceRegistry } from '@/mcp/skills/registry';
import type { SkillResource } from '@/mcp/skills/types';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const main = '---\nname: Display name\ndescription: Sample guide\n---\n\n# Guide\n\nUse `{{$json}}`.\n';
const extra = '# Extra\r\n\r\nconst value = "example";\r\n';
const fixtures: SkillResource[] = [
  { skillName: 'sample-skill', file: 'SKILL.md', description: 'Sample guide', content: main },
  { skillName: 'sample-skill', file: 'EXTRA.md', description: 'Extra notes', content: extra },
  { skillName: 'another-skill', file: 'SKILL.md', description: 'Another guide', content: '# Another' },
].map(entry => ({ ...entry, name: 'Display name', uri: `skill://n8n-mcp/${entry.skillName}/${entry.file}`, mimeType: 'text/markdown' }));

function text(result: CallToolResult): string {
  expect(result.content).toHaveLength(1);
  const content = result.content[0];
  expect(content.type).toBe('text');
  if (content.type !== 'text') throw new Error('Expected text');
  return content.text;
}

describe('fork n8n_skills tool', () => {
  it('declares read-only annotations', async () => {
    const { n8nSkillsTool } = await import('@/mcp/tools-n8n-skills');
    expect(n8nSkillsTool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  beforeEach(() => {
    SkillResourceRegistry.reset();
    vi.spyOn(SkillResourceRegistry, 'getAll').mockReturnValue(fixtures);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    SkillResourceRegistry.reset();
  });

  it('lists directory slugs, main descriptions, supporting files and a reading hint', async () => {
    const result = await handleN8nSkills();
    expect(result.isError).toBeUndefined();
    expect(text(result)).toBe('- another-skill: Another guide; files: (none)\n- sample-skill: Sample guide; files: EXTRA.md\n\nRead a skill: n8n_skills({skill:"<name>"})');
    expect(text(result)).not.toContain('Display name');
  });

  it('reads the main markdown verbatim followed by supporting files and a hint', async () => {
    const result = await handleN8nSkills({ skill: ' sample-skill ' });
    expect(text(result)).toContain('There is no separate Skill tool');
    expect(text(result).indexOf(main)).toBeGreaterThan(0);
    expect(text(result)).toContain('Supporting files: EXTRA.md');
    expect(text(result)).toContain('n8n_skills({"skill":"sample-skill","file":"<file>"})');
  });

  it.each(['EXTRA.md', 'EXTRA', ' extra.MD '])('reads supporting file %s verbatim', async file => {
    const result = await handleN8nSkills({ skill: 'sample-skill', file });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toBe(extra);
  });

  it('reads an explicit SKILL.md without an appended hint', async () => {
    expect(text(await handleN8nSkills({ skill: 'sample-skill', file: 'skill' }))).toBe(main);
  });

  it.each(['missing', '../sample-skill'])('rejects unknown skill %s with valid slugs', async skill => {
    const result = await handleN8nSkills({ skill });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Valid skills: another-skill, sample-skill');
  });

  it.each(['missing', '../another-skill/SKILL.md'])('rejects unknown file %s with valid filenames', async file => {
    const result = await handleN8nSkills({ skill: 'sample-skill', file });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Valid files: EXTRA.md, SKILL.md');
  });

  it.each([[], 'sample-skill', 42, { skill: 42 }, { skill: [] },
    { file: false }, { file: {} }, { unexpected: true },
    { file: 'EXTRA' }, { skill: ' ', file: 'EXTRA' }])('rejects invalid arguments %j', async args => {
    expect((await handleN8nSkills(args)).isError).toBe(true);
  });

  it.each([null, { skill: null }, { skill: undefined }, { file: null }, { skill: '', file: '' }, { skill: '  ', file: null }])(
    'treats null/blank optional arguments %j as absent and lists skills', async args => {
      const result = await handleN8nSkills(args);
      expect(result.isError).toBeUndefined();
      expect(text(result)).toContain('- sample-skill: Sample guide');
    });

  it('treats a blank file as absent and reads SKILL.md', async () => {
    const result = await handleN8nSkills({ skill: 'sample-skill', file: '' });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain(main);
  });

  it('lazily loads once and retries an empty registry', async () => {
    vi.mocked(SkillResourceRegistry.getAll).mockReturnValueOnce([]);
    const load = vi.spyOn(SkillResourceRegistry, 'load').mockImplementation(() => {});
    expect(text(await handleN8nSkills({}))).toContain('sample-skill');
    await handleN8nSkills({});
    expect(load).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not loop when loading leaves the registry empty', async () => {
    vi.mocked(SkillResourceRegistry.getAll).mockReturnValue([]);
    const load = vi.spyOn(SkillResourceRegistry, 'load').mockImplementation(() => {});
    const result = await handleN8nSkills({});
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Skills are not bundled');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('returns isError when registry loading fails', async () => {
    vi.mocked(SkillResourceRegistry.getAll).mockReturnValue([]);
    vi.spyOn(SkillResourceRegistry, 'load').mockImplementation(() => { throw new Error('unavailable'); });
    expect((await handleN8nSkills({})).isError).toBe(true);
  });

  it.each(['false', 'true'])('registers exactly one usable tool with ENABLE_MULTI_TENANT=%s', async enabled => {
    vi.stubEnv('ENABLE_MULTI_TENANT', enabled);
    const matches = getForkAdditionalTools().filter(entry => entry.tool.name === 'n8n_skills');
    expect(matches).toHaveLength(1);
    expect(matches[0].tool.inputSchema).toEqual({
      type: 'object',
      properties: {
        skill: { type: 'string', description: expect.any(String) },
        file: { type: 'string', description: expect.any(String) },
      },
      additionalProperties: false,
    });
    expect(matches[0].tool.description!.length).toBeLessThan(600);
    expect(text(await matches[0].handler({}, {}))).toContain('sample-skill');
  });

  it('lists n8n-expression-syntax from the real bundled data/skills directory', async () => {
    vi.restoreAllMocks();
    SkillResourceRegistry.load(path.resolve(__dirname, '../../..'));
    const result = await handleN8nSkills({});
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain('- n8n-expression-syntax:');
  });
});
