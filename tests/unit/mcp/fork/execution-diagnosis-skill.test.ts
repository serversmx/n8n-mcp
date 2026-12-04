import { describe, it, expect, beforeAll } from 'vitest';
import { SkillResourceRegistry } from '../../../../src/mcp/skills/registry';

describe('n8n-execution-diagnosis skill (bundled data/skills)', () => {
  let main: { content: string; description: string; name: string } | undefined;
  beforeAll(() => {
    SkillResourceRegistry.reset();
    SkillResourceRegistry.load();
    main = SkillResourceRegistry.getAll().find(s => s.skillName === 'n8n-execution-diagnosis' && s.file === 'SKILL.md');
  });

  it('is registered with a description', () => {
    expect(main).toBeDefined();
    expect(main!.description).toMatch(/read-only/i);
  });

  it('uses only read tools and says what not to do', () => {
    const text = main!.content;
    expect(text).toContain('action: "search"');
    expect(text).toContain('redact: true');
    expect(text).toMatch(/Do NOT/);
    for (const forbidden of ['retry', 'edit', 'activate']) expect(text.toLowerCase()).toContain(forbidden);
    // It must never instruct a write or a run: those words appear only in the Do NOT list.
    const instructions = text.split('## Do NOT')[0];
    expect(instructions).not.toMatch(/action: "retry"|n8n_test_workflow\(|n8n_update_|n8n_delete_/);
  });

  it('points to the Chatwoot MCP diagnosis skill', () => {
    expect(main!.content).toMatch(/Chatwoot MCP diagnosis skill/);
  });
});
