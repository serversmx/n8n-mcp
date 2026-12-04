import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../src/utils/logger');

import { getCustomRedactPatterns, hasReDoSRisk, maskData, resetRedactCache } from '../../../../src/mcp/fork/redact';
import { maskSecretsInText, maskThrownError } from '../../../../src/mcp/fork/response-guard';

const SECRET = 'syntheticSensitiveValue';
const maskWorkflow = (data: unknown): any => maskData<any>(data, { profile: 'workflow', redact: false }).value;

beforeEach(() => {
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
});
afterEach(() => {
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
});

describe('third review: escaped and encoded secrets in text', () => {
  it.each([
    ['a JSON escape at the start of the value', `upstream: {"password":"\\n${SECRET}"}`],
    ['an escaped backslash inside the value', `upstream: {"password":"ab\\\\${SECRET}"}`],
    ['a value that only starts with a marker', `upstream: {"password":"[redacted:secret]${SECRET}"}`],
    ['a plain value that only starts with a marker', `token=[redacted:secret]${SECRET}`],
    ['percent-encoded quotes with an encoded space', `q=%22token%22%3A%20%22${SECRET}%22`],
    ['a percent-encoded key name', `%74oken=${SECRET}`],
    ['a double percent-encoded key', `%2574oken%253D${SECRET}`],
    ['a \\u-escaped key name', `\\u0074oken: ${SECRET}`],
    ['a \\x-escaped key name', `\\x74oken=${SECRET}`],
    ['an escaped quote inside the value', `upstream: {"password":"ab\\"${SECRET}"}`],
    ['a percent-encoded \\u escape', `%5Cu0074oken=${SECRET}`],
    ['a single-quoted value with a double quote', `password: 'ab"${SECRET}'`],
  ])('masks %s', (_label, text) => {
    const out = maskSecretsInText(text);
    expect(out).not.toContain(SECRET);
    expect(out).toContain('[redacted:secret]');
  });

  it('masks them in thrown errors too', () => {
    const err = maskThrownError(new Error(`n8n said: %74oken=${SECRET}`));
    expect(String((err as Error).message)).not.toContain(SECRET);
  });

  it('leaves encoded text without secrets as it was', () => {
    const text = 'GET /search?q=caf%C3%A9%20con%20leche&page=2';
    expect(maskSecretsInText(text)).toBe(text);
  });

  it('keeps an exact marker as it is (idempotent)', () => {
    const text = '{"password":"[redacted:secret]"} and token=[redacted:secret]';
    expect(maskSecretsInText(text)).toBe(text);
  });
});

describe('third review: operator patterns with several variable quantifiers', () => {
  it.each([
    'a{1,1000}a{1,1000}!',
    'a?'.repeat(30) + '!',
    '(a|aa){30}',
    '(?:a?){30}',
    'x+y*',
    '\\d{1,3}\\w+',
    '(a|aa)'.repeat(28) + '!',
    'a|b|c|d|e|f',
  ])('rejects %s', source => {
    expect(hasReDoSRisk(source)).toBe(true);
  });

  it.each([
    '/webhook/[a-f0-9]{32}',
    'acme-[0-9a-f]{16,}',
    '\\d{4}-\\d{4}-[a-z]{2}',
    '(?:abc)-\\d{4}',
    '(?<=key-)[A-Z0-9]{8,40}',
    'secret_[a-z]+?',
    '(?:abc|def)-[0-9a-f]{8,}',
    '(a|aa)(a|aa)!',
  ])('accepts %s', source => {
    expect(hasReDoSRisk(source)).toBe(false);
  });

  it('a series of alternations that would be exponential is rejected and the accepted ones stay fast', () => {
    const t0 = Date.now();
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['(a|aa)'.repeat(28) + '!', '(a|aa)(a|aa)(a|aa)(a|aa)a{1,40}!']);
    const compiled = getCustomRedactPatterns();
    expect(compiled).toHaveLength(1);
    maskData({ v: 'a'.repeat(20_000) }, { profile: 'execution', redact: true });
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('drops the rejected ones when loading the env, so none can run', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a{1,1000}a{1,1000}!', 'a?'.repeat(30) + '!', 'ok-[0-9]{4}']);
    expect(getCustomRedactPatterns().map(r => r.source)).toEqual(['ok-[0-9]{4}']);
  });

  it('an accepted pattern stays fast on adversarial text', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a{1,1000}!']);
    const t0 = Date.now();
    maskData({ v: 'a'.repeat(20_000) }, { profile: 'execution', redact: true });
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('third review: n8n expressions that only read data stay visible', () => {
  const header = (value: string) => ({
    nodes: [{ type: 'n8n-nodes-base.httpRequest', parameters: { headerParameters: { parameters: [{ name: 'Authorization', value }] } } }],
  });
  const valueOf = (out: any) => out.nodes[0].parameters.headerParameters.parameters[0].value;

  it.each([
    '={{ $json.accessToken }}',
    '=Bearer {{ $json.accessToken }}',
    "=Bearer {{ $('Get token').item.json.access_token }}",
    '={{ $node["Login"].json.token }}',
    '=Token {{ $items()[0].json.token }}',
  ])('keeps %s', value => {
    expect(valueOf(maskWorkflow(header(value)))).toBe(value);
  });

  it.each([
    `=Bearer ${SECRET}{{ $json.x }}`,
    `={{ 'Bearer ' + '${SECRET}' }}`,
    `={{ "${SECRET}" }}`,
    `=Bearer {{ $json.x }}${SECRET}`,
    `={{ /${SECRET}/.source }}`,
    `={{ ${SECRET} }}`,
    `={{ $json.a || ${SECRET} }}`,
    `={{ $json[\`${SECRET}\`] }}`,
    SECRET,
  ])('still masks %s', value => {
    const out = valueOf(maskWorkflow(header(value)));
    expect(out).toBe('[redacted:secret]');
  });

  it('applies to keys named like secrets as well', () => {
    const out = maskWorkflow({ parameters: { password: '={{ $json.pw }}', apiKey: SECRET } });
    expect(out.parameters).toEqual({ password: '={{ $json.pw }}', apiKey: '[redacted:secret]' });
  });
});
