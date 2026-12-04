import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../src/utils/logger');

import { logger } from '../../../../src/utils/logger';
import {
  getRedactMode,
  shouldRedact,
  getCustomRedactPatterns,
  hasReDoSRisk,
  maskData,
  containsRedactionMarker,
  resetRedactCache,
} from '../../../../src/mcp/fork/redact';

const execMask = (data: unknown, redact: boolean) => maskData(data, { profile: 'execution', redact });
const workflowMask = (data: unknown, redact: boolean) => maskData(data, { profile: 'workflow', redact });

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

describe('N8N_MCP_REDACT mode', () => {
  it('defaults to off: redaction only when the caller asks', () => {
    expect(getRedactMode()).toBe('off');
    expect(shouldRedact(undefined)).toBe(false);
    expect(shouldRedact(false)).toBe(false);
    expect(shouldRedact(true)).toBe(true);
  });

  it('on redacts unless the caller opts out', () => {
    process.env.N8N_MCP_REDACT = 'on';
    expect(shouldRedact(undefined)).toBe(true);
    expect(shouldRedact(true)).toBe(true);
    expect(shouldRedact(false)).toBe(false);
  });

  it('always cannot be turned off by the caller', () => {
    process.env.N8N_MCP_REDACT = 'always';
    expect(shouldRedact(false)).toBe(true);
    expect(shouldRedact(undefined)).toBe(true);
  });

  it('treats an unknown value as off and warns', () => {
    process.env.N8N_MCP_REDACT = 'yes';
    expect(getRedactMode()).toBe('off');
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('secrets are masked even when redact is off', () => {
  const webhookItem = {
    headers: {
      host: 'n8n.example.test',
      authorization: 'Bearer abc123def456ghi789',
      cookie: 'session=abcdef',
      'set-cookie': ['a=1', 'b=2'],
      'x-api-key': 'key-123456',
      'x-n8n-api-key': 'n8n-key-1',
      api_access_token: 'chatwoot-token',
      'x-hub-signature-256': 'sha256=deadbeef',
      'x-telegram-bot-api-secret-token': 'tg-secret',
      'content-type': 'application/json',
    },
    query: { token: 'q-token', key: 'k-1', page: '2' },
    body: { text: 'hola', access_token: 'oauth-token' },
  };

  it('masks authentication headers, tokens and cookies and keeps the rest', () => {
    const { value, masked } = execMask({ data: { json: webhookItem } }, false) as any;
    const json = value.data.json;
    expect(json.headers.authorization).toBe('[redacted:secret]');
    expect(json.headers.cookie).toBe('[redacted:secret]');
    expect(json.headers['set-cookie']).toEqual(['[redacted:secret]', '[redacted:secret]']);
    expect(json.headers['x-api-key']).toBe('[redacted:secret]');
    expect(json.headers['x-n8n-api-key']).toBe('[redacted:secret]');
    expect(json.headers.api_access_token).toBe('[redacted:secret]');
    expect(json.headers['x-hub-signature-256']).toBe('[redacted:secret]');
    expect(json.headers['x-telegram-bot-api-secret-token']).toBe('[redacted:secret]');
    expect(json.query.token).toBe('[redacted:secret]');
    expect(json.body.access_token).toBe('[redacted:secret]');
    // Everything else stays.
    expect(json.headers.host).toBe('n8n.example.test');
    expect(json.headers['content-type']).toBe('application/json');
    expect(json.query.page).toBe('2');
    expect(json.body.text).toBe('hola');
    expect(masked).toBeGreaterThanOrEqual(9);
  });

  it('masks name/value pairs of HTTP header and query parameters', () => {
    const { value } = workflowMask({
      parameters: { headerParameters: { parameters: [
        { name: 'Authorization', value: 'Bearer abc123def456' },
        { name: 'Accept', value: 'application/json' },
      ] } },
    }, false) as any;
    expect(value.parameters.headerParameters.parameters[0].value).toBe('[redacted:secret]');
    expect(value.parameters.headerParameters.parameters[1].value).toBe('application/json');
  });

  it('masks credentials written inline in strings', () => {
    const { value } = execMask({
      url: 'https://api.example.test/v1/items?page=2&api_key=SECRET123&token=abc',
      header: 'Bearer sk_live_0123456789abcdef',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      note: 'Basic information about the order',
    }, false) as any;
    expect(value.url).toBe('https://api.example.test/v1/items?page=2&api_key=[redacted:secret]&token=[redacted:secret]');
    expect(value.header).toBe('Bearer [redacted:secret]');
    expect(value.jwt).toBe('[redacted:jwt]');
    expect(value.note).toBe('Basic information about the order');
  });

  it('does not mask a node whose NAME looks like a secret key (runData and connections are keyed by node name)', () => {
    const run = [{ data: { main: [[{ json: { ok: true, access_token: 'abc' } }]] } }];
    const { value } = execMask({ runData: { 'Get Access Token': run, 'Send Email': run } }, true) as any;
    expect(Array.isArray(value.runData['Get Access Token'])).toBe(true);
    expect(Array.isArray(value.runData['Send Email'])).toBe(true);
    expect(value.runData['Get Access Token'][0].data.main[0][0].json.access_token).toBe('[redacted:secret]');
    expect(value.runData['Get Access Token'][0].data.main[0][0].json.ok).toBe(true);
  });

  it('does not modify its input', () => {
    const input = { headers: { authorization: 'Bearer abc123def456' } };
    const copy = JSON.parse(JSON.stringify(input));
    workflowMask(input, true);
    expect(input).toEqual(copy);
  });
});

describe('personal data in execution data (redact on)', () => {
  const mask = (v: unknown) => (execMask(v, true).value as any);

  it('masks emails, phones, card numbers and CLABE inside strings', () => {
    const out = mask({
      a: 'Escribe a juan.perez@example.com por favor',
      b: 'Llama al +52 55 1234 5678 hoy',
      c: 'Cel (55) 1234-5678',
      d: 'tarjeta 4111111111111111',
      e: 'cuenta 012345678901234567',
      f: 'wa 5215512345678@s.whatsapp.net',
      g: '5512345678',
    });
    expect(out.a).toBe('Escribe a [redacted:email] por favor');
    expect(out.b).toBe('Llama al [redacted:phone] hoy');
    expect(out.c).toBe('Cel [redacted:phone]');
    expect(out.d).toBe('tarjeta [redacted:card]');
    expect(out.e).toBe('cuenta [redacted:clabe]');
    expect(out.f).toBe('wa [redacted:phone]');
    expect(out.g).toBe('[redacted:phone]');
  });

  it('masks a card written in groups', () => {
    expect(mask({ c: 'pago 4111 1111 1111 1111 ok' }).c).toBe('pago [redacted:card] ok');
    expect(mask({ c: 'pago 4111-1111-1111-1111 ok' }).c).toBe('pago [redacted:card] ok');
  });

  it('keeps ISO dates, timestamps, UUIDs, versions and short ids intact', () => {
    const input = {
      iso: '2026-12-03T14:30:15.123Z',
      isoSpace: '2026-12-03 14:30:15',
      date: '2026-12-03',
      uuid: '123e4567-e89b-12d3-a456-426614174000',
      shortId: '12345',
      conversation: 'conversation 12345 opened',
      epochSeconds: '1733256000',
      epochMs: '1733256000000',
      version: 'v1.2.3',
      ip: '192.168.100.200',
      price: '1234567890.55',
      range: '2026-12-01 - 2026-12-31',
      hex: 'a3f9c2d41b7e4c8a9f0e',
    };
    expect(mask(input)).toEqual(input);
  });

  it('masks values under personal-data key names whole, whatever their shape', () => {
    const out = mask({
      sender: { phone_number: '+5215512345678', email: 'x@y.com', name: 'Ana', phoneId: 42 },
      telefono: 5512345678,
      correo: ['a@b.co', 'c@d.co'],
      cardNumber: '4111 1111 1111 1111',
      clabe: '012345678901234567',
      tarjeta: 'sin formato',
      emailVerified: true,
      discard: 'keep',
      cardinality: 'keep',
    });
    expect(out.sender.phone_number).toBe('[redacted:phone]');
    expect(out.sender.email).toBe('[redacted:email]');
    expect(out.sender.phoneId).toBe('[redacted:phone]');
    expect(out.sender.name).toBe('Ana');
    expect(out.telefono).toBe('[redacted:phone]');
    expect(out.correo).toEqual(['[redacted:email]', '[redacted:email]']);
    expect(out.cardNumber).toBe('[redacted:card]');
    expect(out.clabe).toBe('[redacted:clabe]');
    expect(out.tarjeta).toBe('[redacted:card]');
    // Booleans are not personal data; look-alike words do not match.
    expect(out.emailVerified).toBe(true);
    expect(out.discard).toBe('keep');
    expect(out.cardinality).toBe('keep');
  });

  it('does not mask personal data when redact is off', () => {
    const input = { email: 'x@y.com', text: 'llama al 5512345678' };
    expect(execMask(input, false).value).toEqual(input);
  });

  it('masks webhook routes in URLs', () => {
    const out = mask({ webhookUrl: 'https://n8n.example.test/webhook/my-route-9f8e7d/chat' });
    expect(out.webhookUrl).toBe('https://n8n.example.test/webhook/[redacted:webhook-path]/chat');
  });

  it('keeps the structure: same keys, same array lengths', () => {
    const input = { a: [{ email: 'x@y.com', n: 1 }, { n: 2 }], b: { c: null, d: '' } };
    const out = mask(input);
    expect(Object.keys(out)).toEqual(Object.keys(input));
    expect(out.a).toHaveLength(2);
    expect(out.b).toEqual({ c: null, d: '' });
  });
});

describe('webhook routes in workflows (redact on)', () => {
  const workflow = {
    id: 'wf1',
    nodes: [
      { id: '1', name: 'Webhook', type: 'n8n-nodes-base.webhook', webhookId: 'abcd-1234', parameters: { path: 'bot-9f8e7d6c', httpMethod: 'POST' } },
      { id: '2', name: 'Telegram Trigger', type: 'n8n-nodes-base.telegramTrigger', webhookId: 'wh-2', parameters: { path: 'x' } },
      { id: '3', name: 'Read File', type: 'n8n-nodes-base.readWriteFile', parameters: { path: '/tmp/file.txt' } },
    ],
    connections: {},
  };

  it('masks parameters.path of webhook nodes and every webhookId', () => {
    const { value } = workflowMask(workflow, true) as any;
    expect(value.nodes[0].parameters.path).toBe('[redacted:webhook-path]');
    expect(value.nodes[0].parameters.httpMethod).toBe('POST');
    expect(value.nodes[0].webhookId).toBe('[redacted:webhook-id]');
    expect(value.nodes[1].webhookId).toBe('[redacted:webhook-id]');
    expect(value.nodes[1].parameters.path).toBe('[redacted:webhook-path]');
    // A path on a node that is not a webhook is not a route.
    expect(value.nodes[2].parameters.path).toBe('/tmp/file.txt');
  });

  it('leaves the workflow alone when redact is off', () => {
    expect(workflowMask(workflow, false).value).toEqual(workflow);
  });

  it('does not mask personal-looking data in workflows (only routes)', () => {
    const { value } = workflowMask({ notes: 'contact admin@example.com or 5512345678', email: 'x@y.com' }, true) as any;
    expect(value.notes).toBe('contact admin@example.com or 5512345678');
    expect(value.email).toBe('x@y.com');
  });
});

describe('operator patterns (N8N_MCP_REDACT_PATTERNS)', () => {
  it('masks strings that match, in executions and in workflows, only when redact applies', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['hook-[0-9a-f]{8,}']);
    const input = { url: 'https://n8n.example.test/x/hook-9f8e7d6c5b4a', other: 'plain' };
    const onExec = execMask(input, true).value as any;
    const onWf = workflowMask(input, true).value as any;
    expect(onExec.url).toBe('https://n8n.example.test/x/[redacted:custom]');
    expect(onWf.url).toBe('https://n8n.example.test/x/[redacted:custom]');
    expect(onExec.other).toBe('plain');
    expect(execMask(input, false).value).toEqual(input);
  });

  it('ships no pattern of its own', () => {
    expect(getCustomRedactPatterns()).toEqual([]);
  });

  it('ignores an invalid regex with a warning and keeps the valid ones', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['([unclosed', 'secret-[a-z]+']);
    const patterns = getCustomRedactPatterns();
    expect(patterns).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not a valid regular expression'));
  });

  it('ignores patterns with nested quantifiers (ReDoS) with a warning', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['(a+)+$', '(.*)*x', '(\\w+\\s?)*end', 'ok-[0-9]+']);
    const patterns = getCustomRedactPatterns();
    expect(patterns.map(p => p.source)).toEqual(['ok-[0-9]+']);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ReDoS'));
  });

  it('flags nested quantifiers and back-references, not plain groups', () => {
    expect(hasReDoSRisk('(a+)+')).toBe(true);
    expect(hasReDoSRisk('(a|b*){2,}')).toBe(true);
    expect(hasReDoSRisk('(a)\\1')).toBe(true);
    expect(hasReDoSRisk('(ab)+')).toBe(false);
    expect(hasReDoSRisk('(?:abc|def)-[0-9a-f]{8}')).toBe(false);
    expect(hasReDoSRisk('[(+*]+')).toBe(false);
  });

  it('enforces limits: pattern count, pattern length, empty matches, bad JSON, non-array', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(Array.from({ length: 30 }, (_, i) => `p${i}x`));
    expect(getCustomRedactPatterns()).toHaveLength(20);

    resetRedactCache();
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a'.repeat(201), 'x*', '', 5]);
    expect(getCustomRedactPatterns()).toEqual([]);

    resetRedactCache();
    process.env.N8N_MCP_REDACT_PATTERNS = '{not json';
    expect(getCustomRedactPatterns()).toEqual([]);

    resetRedactCache();
    process.env.N8N_MCP_REDACT_PATTERNS = '"just a string"';
    expect(getCustomRedactPatterns()).toEqual([]);
  });

  it('still masks a match inside a very long string', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['TOPSECRET[0-9]+']);
    const long = `${'x'.repeat(50000)} TOPSECRET123 ${'y'.repeat(50000)}`;
    const out = execMask({ s: long }, true).value as any;
    expect(out.s).not.toContain('TOPSECRET123');
    expect(out.s).toContain('[redacted:custom]');
  });
});

describe('cost on large inputs', () => {
  it('masks a megabyte of base64-like data in well under a few seconds', () => {
    const blob = Buffer.from('x'.repeat(750000)).toString('base64');
    const started = Date.now();
    const out = execMask({ file: blob, note: `${blob.slice(0, 1000)} a@b.co` }, true).value as any;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(out.note).toContain('[redacted:email]');
  });
});

describe('redaction markers', () => {
  it('are detected so they are never written back', () => {
    expect(containsRedactionMarker({ a: { b: '[redacted:email]' } })).toBe(true);
    expect(containsRedactionMarker({ a: 'plain', b: '[not redacted]' })).toBe(false);
  });
});

describe('review findings: embedded JSON and URL credentials', () => {
  it('masks a JSON object serialized inside a string, and keeps it valid JSON', () => {
    const out = workflowMask({ jsonHeaders: '{"X-Api-Key":"opaque-value","Accept":"json"}' }, false).value as any;
    expect(out.jsonHeaders).not.toContain('opaque-value');
    expect(JSON.parse(out.jsonHeaders)).toEqual({ 'X-Api-Key': '[redacted:secret]', Accept: 'json' });
  });

  it('masks arrays of name/value pairs and nested serialized JSON', () => {
    const inner = JSON.stringify({ headers: [{ name: 'Authorization', value: 'opaque-value' }] });
    const out = workflowMask({ body: JSON.stringify({ nested: inner }) }, false).value as any;
    expect(out.body).not.toContain('opaque-value');
  });

  it('leaves a string that only looks like JSON as it is, and masks secrets in big JSON strings by text rules', () => {
    expect(workflowMask({ a: '{not json: opaque-value}' }, false).value).toEqual({ a: '{not json: opaque-value}' });
    const big = JSON.stringify({ filler: 'x'.repeat(100_001), 'X-Api-Key': 'opaque-value' });
    const out = (workflowMask({ big }, false).value as any).big as string;
    expect(out).not.toContain('opaque-value');
    expect(out).toContain('"X-Api-Key":"[redacted:secret]"');
    expect(out.length).toBeGreaterThan(100_000);
  });

  it('masks the credentials of a URL, with and without password', () => {
    const out = execMask({ a: 'GET https://user:password@host.example/x', b: 'postgres://' + 'svc-token' + '@db.example:5432/app' }, false).value as any;
    expect(out.a).toBe('GET https://[redacted:secret]@host.example/x');
    expect(out.b).toBe('postgres://' + '[redacted:secret]' + '@db.example:5432/app');
    expect(execMask({ a: 'https://host.example/a@b' }, false).value).toEqual({ a: 'https://host.example/a@b' });
  });
});

describe('review findings: depth limit', () => {
  it('replaces what is deeper than the limit instead of returning it', () => {
    let deep: any = { Authorization: 'Bearer abc123def456ghijk789', note: 'opaque-value' };
    for (let i = 0; i < 202; i++) deep = { child: deep };
    const out = execMask(deep, false);
    expect(JSON.stringify(out.value)).not.toContain('abc123def456ghijk789');
    expect(JSON.stringify(out.value)).toContain('[redacted:depth]');
    expect(out.masked).toBeGreaterThan(0);
  });

  it('does not touch data within the limit', () => {
    let ok: any = { n: 1 };
    for (let i = 0; i < 150; i++) ok = { child: ok };
    expect(JSON.stringify(execMask(ok, false).value)).not.toContain('[redacted:depth]');
  });
});

describe('review findings: operator patterns on bounded windows', () => {
  it('rejects groups that repeat an alternation or a quantifier', () => {
    expect(hasReDoSRisk('(a|aa)+$')).toBe(true);
    expect(hasReDoSRisk('((a|b)c)*')).toBe(true);
    expect(hasReDoSRisk('(a|b){2,}')).toBe(true);
    expect(hasReDoSRisk('(a|b)?')).toBe(false);
    expect(hasReDoSRisk('(?:abc|def)-[0-9a-f]{8}')).toBe(false);
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['(a|aa)+$', 'ok-[0-9]+']);
    expect(getCustomRedactPatterns().map(p => p.source)).toEqual(['ok-[0-9]+']);
  });

  it('keeps the cost linear for a pattern that is quadratic without windows', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['a+!']);
    const started = Date.now();
    execMask({ s: `${'a'.repeat(300_000)}b` }, true);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('finds a secret that crosses a window boundary, in the overlap or at the 20000 mark', () => {
    process.env.N8N_MCP_REDACT_PATTERNS = JSON.stringify(['my-bot-[0-9a-f]{12,}']);
    const secret = 'my-bot-0123456789abcdef';
    for (const at of [2040, 1790, 4090, 19990, 20000 - 5, 39990]) {
      resetRedactCache();
      const text = `${'x '.repeat(at / 2)}${secret} ${'y '.repeat(30000)}`;
      const out = (execMask({ s: text }, true).value as any).s as string;
      expect(out, `secret at ${at}`).not.toContain('my-bot-0123');
      expect(out).toContain('[redacted:custom]');
      expect(out.split('[redacted:custom]')).toHaveLength(2);
    }
  });
});

describe('review findings: personal data inside workflows', () => {
  const wf = () => ({
    id: 'wf1',
    nodes: [{ name: 'A', type: 'n8n-nodes-base.set', parameters: { note: 'write to ana@example.com' } }],
    pinData: { A: [{ json: { phone_number: '+5215512345678', mail: 'ana@example.com', text: 'call +52 55 1234 5678' } }] },
    staticData: { global: { lastContact: 'ana@example.com', phone: '+5215512345678' } },
  });

  it('masks pinData and staticData when redact applies, and only those', () => {
    const out = workflowMask(wf(), true).value as any;
    const text = JSON.stringify(out.pinData) + JSON.stringify(out.staticData);
    expect(text).not.toContain('ana@example.com');
    expect(text).not.toContain('5215512345678');
    expect(text).not.toContain('55 1234 5678');
    // Node parameters keep the workflow profile (webhook routes and secrets only).
    expect(out.nodes[0].parameters.note).toBe('write to ana@example.com');
  });

  it('leaves them alone when redact is off', () => {
    const out = workflowMask(wf(), false).value as any;
    expect(JSON.stringify(out.pinData)).toContain('ana@example.com');
    expect(JSON.stringify(out.staticData)).toContain('ana@example.com');
  });
});
