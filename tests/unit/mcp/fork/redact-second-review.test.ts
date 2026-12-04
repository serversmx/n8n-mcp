import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../src/utils/logger');

import { logger } from '../../../../src/utils/logger';
import {
  getCustomRedactPatterns,
  hasReDoSRisk,
  maskData,
  resetRedactCache,
} from '../../../../src/mcp/fork/redact';
import {
  guardToolResponse,
  maskSecretsInResult,
  maskSecretsInText,
  maskThrownError,
} from '../../../../src/mcp/fork/response-guard';
import { parseMatchPath, readPath, searchExecutions } from '../../../../src/mcp/fork/execution-search';

const SECRET = 'syntheticSensitiveValue';
const mask = (data: unknown, redact = false): { value: any; masked: number } => maskData<any>(data, { profile: 'execution', redact });

beforeEach(() => {
  delete process.env.N8N_MCP_REDACT;
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
  vi.clearAllMocks();
});
afterEach(() => {
  delete process.env.N8N_MCP_REDACT;
  delete process.env.N8N_MCP_REDACT_PATTERNS;
  resetRedactCache();
});

describe('second review: key-value secrets in text (real functions)', () => {
  it('maskThrownError masks JSON-shaped secrets in an error message', () => {
    const err = maskThrownError(new Error(`{"token":"${SECRET}"}`)) as Error;
    expect(err.message).not.toContain(SECRET);
    expect(err.message).toContain('[redacted:secret]');
  });

  it.each([
    [`{"token":"${SECRET}"}`],
    [`{'token': '${SECRET}'}`],
    [`{"apiKey": "${SECRET}", "x": 1}`],
    [`{"api_key":"${SECRET}"}`],
    [`{"Password" : "${SECRET}"}`],
    [`{"clientSecret":"${SECRET}"}`],
    [`{"refreshToken":"${SECRET}"}`],
    [`{"privateKey":"${SECRET}"}`],
    [`{"Cookie":"${SECRET}"}`],
    [`config: token=${SECRET}`],
    [`password: ${SECRET}`],
    [`Authorization: Bearer ${SECRET}`],
    [`Authorization: ${SECRET}`],
    // percent-encoded
    [`/x?a=1&token%3D${SECRET}&b=2`],
    [`%7B%22token%22%3A%22${SECRET}%22%7D`],
    [`%7B%22token%22%3A${SECRET}%7D`],
    // escaped JSON inside a string
    [`body: {\\"token\\":\\"${SECRET}\\"}`],
    [`body: "{\\"apiKey\\": \\"${SECRET}\\"}"`],
  ])('masks %s', (text) => {
    for (const out of [
      maskSecretsInText(text),
      (maskThrownError(new Error(text)) as Error).message,
      mask({ s: text }).value.s as string,
      mask({ s: text }, true).value.s as string,
    ]) {
      expect(out).not.toContain(SECRET);
      expect(out).toContain('[redacted:');
    }
  });

  it('keeps the rest of the text and the key name', () => {
    expect(maskSecretsInText(`{"token":"${SECRET}","user":"ana"}`)).toBe('{"token":"[redacted:secret]","user":"ana"}');
  });

  it('does not touch harmless look-alikes', () => {
    for (const t of ['max_tokens: 100', 'tokens=5', 'token count is 5', '{"tokenCount": 3}', 'secretary=Ana']) {
      expect(maskSecretsInText(t)).toBe(t);
    }
  });

  it('does not mask documentation field examples when keys are off for docs tools', () => {
    const doc = { content: [{ type: 'text', text: 'Set "apiKey": "your-key" and token=abc' }] };
    expect(maskSecretsInResult('get_node', doc)).toBe(doc);
  });

  it('masks a secret inside a JSON string over 100 KB that is not parsed', () => {
    const big = JSON.stringify({ filler: 'x'.repeat(150_000), token: SECRET, nested: { password: SECRET } });
    expect(big.length).toBeGreaterThan(100_000);
    const out = mask({ body: big }).value.body as string;
    expect(out).not.toContain(SECRET);
    // and through the final response filter and the error filter
    expect(maskSecretsInText(big)).not.toContain(SECRET);
    expect((maskThrownError(new Error(big)) as Error).message).not.toContain(SECRET);
  });
});

describe('second review: ReDoS detector (polynomial patterns)', () => {
  it('rejects patterns with more than one unbounded quantifier', () => {
    for (const p of ['a+a+!', '\\w+\\d+x', 'a*b*c', 'a{2,}b+', '[a-z]+-[0-9]*x']) {
      expect(hasReDoSRisk(p)).toBe(true);
    }
  });

  it('accepts one variable-length quantifier and any number of fixed counts', () => {
    for (const p of ['/webhook/[a-f0-9]{32}', '[a-f0-9]{24,64}', 'secret-[A-Za-z0-9]+', 'a{2}b{3}c+', '[+*]+x', '\\+a+\\*']) {
      expect(hasReDoSRisk(p)).toBe(false);
    }
  });

  it('getCustomRedactPatterns drops them with a ReDoS warning and keeps the safe ones', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a+a+!', '\\w+\\d+x', '/webhook/[a-f0-9]{32}', '[a-f0-9]{24,64}']);
    expect(getCustomRedactPatterns().map(p => new RegExp(p).source)).toEqual([
      new RegExp('/webhook/[a-f0-9]{32}').source,
      '[a-f0-9]{24,64}',
    ]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ReDoS'));
  });

  it('an accepted pattern with one + runs fast on an adversarial 50 KB string', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a+!', '\\d+x', 'key-[a-z]+Z']);
    expect(getCustomRedactPatterns()).toHaveLength(3);
    for (const adversarial of ['a'.repeat(50_000), '1'.repeat(50_000), `key-${'a'.repeat(50_000)}`]) {
      const t0 = Date.now();
      mask({ s: adversarial }, true);
      expect(Date.now() - t0).toBeLessThan(1500); // generous for a loaded CI box: a catastrophic pattern takes seconds
    }
  });
});

describe('second review: null and undefined do not skip the guards', () => {
  it('guardToolResponse tolerates null/undefined args and results', () => {
    for (const name of ['n8n_executions', 'n8n_get_workflow', 'n8n_test_workflow', 'search_nodes', 'other']) {
      for (const args of [null, undefined, 'x', 5]) {
        expect(() => guardToolResponse(name, args, null)).not.toThrow();
        expect(guardToolResponse(name, args, null)).toBeNull();
        expect(guardToolResponse(name, args, undefined)).toBeUndefined();
      }
    }
  });

  it('still masks secrets when args are null or malformed', () => {
    const result = { data: { token: SECRET }, content: null };
    for (const args of [null, undefined, 7, [], { action: null }, { redact: null }]) {
      const out = guardToolResponse('n8n_executions', args, structuredClone(result)) as any;
      expect(JSON.stringify(out)).not.toContain(SECRET);
    }
  });

  it('masks content parts with null text, null items and null structuredContent', () => {
    const r = { content: [null, { type: 'text', text: null }, { type: 'text', text: `token=${SECRET}` }], structuredContent: null };
    const out = maskSecretsInResult('anything', r as any) as any;
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('maskThrownError and maskData accept null-ish values', () => {
    expect(maskThrownError(null)).toBeNull();
    expect(maskThrownError(undefined)).toBeUndefined();
    expect(mask(null).value).toBeNull();
    expect(mask({ a: null, token: null, name: null, value: null, list: [null, undefined] }).value).toEqual({
      a: null, token: null, name: null, value: null, list: [null, undefined],
    });
    expect(mask({ name: 'Authorization', value: SECRET }).value).toEqual({ name: 'Authorization', value: '[redacted:secret]' });
  });

  it('maskSecretsInText returns a non-string input unchanged instead of throwing', () => {
    for (const v of [null, undefined, 5, {}]) {
      expect(() => maskSecretsInText(v as any)).not.toThrow();
      expect(maskSecretsInText(v as any)).toBe(v);
    }
    expect(maskThrownError({ message: null })).toEqual({ message: null });
  });

  it('maskThrownError masks an error with a null-ish message', () => {
    const e = new Error(undefined as any);
    expect(() => maskThrownError(e)).not.toThrow();
  });
});

describe('second review: execution search with null input', () => {
  const client: any = { getWorkflow: vi.fn(), listExecutions: vi.fn(), getExecution: vi.fn() };
  it('rejects null/undefined matchPath, matchValue and args before any request', async () => {
    for (const args of [null, undefined, { workflowId: 'w', matchPath: null, matchValue: 'x' },
      { workflowId: 'w', matchPath: undefined, matchValue: 'x' },
      { workflowId: 'w', matchPath: 'a.b', matchValue: null },
      { workflowId: 'w', matchPath: 'a.b' }]) {
      await expect(searchExecutions(client, args)).rejects.toThrow();
    }
    expect(client.getWorkflow).not.toHaveBeenCalled();
  });

  it('readPath and parseMatchPath do not throw on null roots', () => {
    expect(readPath(null, ['a'])).toBeUndefined();
    expect(readPath(undefined, ['a'])).toBeUndefined();
    expect(readPath({ a: null }, ['a', 'b'])).toBeUndefined();
    expect(() => parseMatchPath(null as any)).toThrow();
  });
});
