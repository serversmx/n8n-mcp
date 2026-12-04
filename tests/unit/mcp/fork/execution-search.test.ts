import { describe, it, expect, vi } from 'vitest';
import {
  parseIsoTimestamp,
  resolveTimeRange,
  parseMatchPath,
  readPath,
  valueMatches,
  findTriggerNodeNames,
  searchExecutions,
  retryExecution,
  toErrorResponse,
  type ExecutionApiClient,
} from '../../../../src/mcp/fork/execution-search';
import { N8nApiError, N8nAuthenticationError, N8nNotFoundError, N8nServerError } from '../../../../src/utils/n8n-errors';

const workflow = {
  id: 'wf1',
  name: 'Bot',
  nodes: [
    { id: '1', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 1, position: [0, 0], parameters: {} },
    { id: '2', name: 'Set', type: 'n8n-nodes-base.set', typeVersion: 1, position: [0, 0], parameters: {} },
    { id: '3', name: 'Note', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [0, 0], parameters: {} },
  ],
  connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
};

const execWith = (id: string, conversationId: unknown, extra: Record<string, unknown> = {}) => ({
  id,
  workflowId: 'wf1',
  status: 'success',
  finished: true,
  mode: 'webhook',
  startedAt: `2026-12-03T10:0${id.slice(-1)}:00.000Z`,
  stoppedAt: `2026-12-03T10:0${id.slice(-1)}:02.500Z`,
  data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: { body: { conversation: { id: conversationId }, items: [{ id: 'a' }, { id: 'b' }] } } }]] } }] } } },
  ...extra,
});

function makeClient(executions: any[], overrides: Partial<ExecutionApiClient> = {}) {
  const client = {
    getWorkflow: vi.fn().mockResolvedValue(workflow),
    listExecutions: vi.fn().mockImplementation(async (params: any) => {
      const start = params.cursor ? Number(params.cursor) : 0;
      const slice = executions.slice(start, start + params.limit);
      const next = start + slice.length;
      return { data: slice.map(({ data, ...rest }: any) => rest), nextCursor: next < executions.length ? String(next) : null };
    }),
    getExecution: vi.fn().mockImplementation(async (id: string) => {
      const found = executions.find(e => String(e.id) === String(id));
      if (!found) throw new N8nNotFoundError('execution', id);
      return found;
    }),
    retryExecution: vi.fn(),
    ...overrides,
  };
  return client as unknown as ExecutionApiClient & { [K in keyof typeof client]: ReturnType<typeof vi.fn> };
}

describe('time range', () => {
  it('accepts ISO 8601 dates and date-times and reads a missing zone as UTC', () => {
    expect(parseIsoTimestamp('x', '2026-12-03').toISOString()).toBe('2026-12-03T00:00:00.000Z');
    expect(parseIsoTimestamp('x', '2026-12-03T14:30:00Z').toISOString()).toBe('2026-12-03T14:30:00.000Z');
    expect(parseIsoTimestamp('x', '2026-12-03T14:30:00').toISOString()).toBe('2026-12-03T14:30:00.000Z');
    expect(parseIsoTimestamp('x', '2026-12-03T14:30:00-06:00').toISOString()).toBe('2026-12-03T20:30:00.000Z');
  });

  it.each(['yesterday', '03/12/2026', '2026-13-45', '2026-12-03 14:30', '1733256000'])('rejects %s', (bad) => {
    expect(() => parseIsoTimestamp('startedAfter', bad)).toThrow(RangeError);
  });

  it('rejects startedAfter later than startedBefore', () => {
    expect(() => resolveTimeRange({ startedAfter: '2026-12-04', startedBefore: '2026-12-03' })).toThrow(/later than/);
  });

  it('keeps equal bounds and one-sided ranges, and adds no default for list', () => {
    expect(resolveTimeRange({ startedAfter: '2026-12-03', startedBefore: '2026-12-03' })).toEqual({
      startedAfter: '2026-12-03T00:00:00.000Z',
      startedBefore: '2026-12-03T00:00:00.000Z',
    });
    expect(resolveTimeRange({ startedAfter: '2026-12-03' })).toEqual({ startedAfter: '2026-12-03T00:00:00.000Z' });
    expect(resolveTimeRange({})).toEqual({});
  });

  it('defaults to the last 24 hours when asked and both bounds are missing', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    expect(resolveTimeRange({}, { defaultWindowMs: 24 * 3600 * 1000, now })).toEqual({
      startedAfter: '2026-12-02T12:00:00.000Z',
      startedBefore: '2026-12-03T12:00:00.000Z',
    });
    // A single bound is respected as given.
    expect(resolveTimeRange({ startedAfter: '2026-12-01' }, { defaultWindowMs: 1000, now })).toEqual({ startedAfter: '2026-12-01T00:00:00.000Z' });
  });
});

describe('matchPath', () => {
  it('reads nested properties and array indexes', () => {
    const root = { body: { conversation: { id: 12345 } }, items: [{ id: 'a' }, { id: 'b' }] };
    expect(readPath(root, parseMatchPath('body.conversation.id'))).toBe(12345);
    expect(readPath(root, parseMatchPath('items.1.id'))).toBe('b');
    expect(readPath(root, parseMatchPath('items.5.id'))).toBeUndefined();
    expect(readPath(root, parseMatchPath('body.missing.id'))).toBeUndefined();
    expect(readPath(root, parseMatchPath('items.first'))).toBeUndefined();
  });

  it.each(['__proto__.x', 'a.constructor.name', 'a.prototype', 'a.__PROTO__'])('rejects %s', (path) => {
    expect(() => parseMatchPath(path)).toThrow(/not allowed/);
  });

  it('rejects empty segments, empty paths and over-long paths', () => {
    expect(() => parseMatchPath('')).toThrow(RangeError);
    expect(() => parseMatchPath('a..b')).toThrow(/empty segment/);
    expect(() => parseMatchPath('.a')).toThrow(/empty segment/);
    expect(() => parseMatchPath('a'.repeat(201))).toThrow(RangeError);
    expect(() => parseMatchPath(Array(13).fill('a').join('.'))).toThrow(/segments/);
  });

  it('never follows inherited properties', () => {
    expect(readPath({}, ['toString'])).toBeUndefined();
    expect(readPath([], ['length'])).toBeUndefined();
  });

  it('compares as strings, so 12345 equals "12345"', () => {
    expect(valueMatches(12345, '12345')).toBe(true);
    expect(valueMatches('12345', '12345')).toBe(true);
    expect(valueMatches(true, 'true')).toBe(true);
    expect(valueMatches(12346, '12345')).toBe(false);
    expect(valueMatches({ id: 12345 }, '[object Object]')).toBe(false);
    expect(valueMatches(undefined, 'undefined')).toBe(false);
    expect(valueMatches(null, 'null')).toBe(false);
  });
});

describe('trigger node', () => {
  it('picks enabled entry nodes, trigger types first, ignoring sticky notes', () => {
    expect(findTriggerNodeNames(workflow as any)).toEqual(['Webhook']);
    const multi = {
      nodes: [
        { name: 'Code', type: 'n8n-nodes-base.code' },
        { name: 'Off', type: 'n8n-nodes-base.webhook', disabled: true },
        { name: 'Chat', type: '@n8n/n8n-nodes-langchain.chatTrigger' },
        { name: 'After', type: 'n8n-nodes-base.set' },
      ],
      connections: { Chat: { main: [[{ node: 'After', type: 'main', index: 0 }]] } },
    };
    expect(findTriggerNodeNames(multi as any)).toEqual(['Chat', 'Code']);
  });
});

describe('searchExecutions', () => {
  const all = [execWith('1005', 99), execWith('1004', 12345), execWith('1003', '777'), execWith('1002', '12345'), execWith('1001', 5)];

  it('returns the matching executions as metadata only, newest first', async () => {
    const client = makeClient(all);
    const result = await searchExecutions(client, {
      workflowId: 'wf1', startedAfter: '2026-12-03', startedBefore: '2026-12-04',
      matchPath: 'body.conversation.id', matchValue: '12345',
    });
    expect(result.success).toBe(true);
    const data = result.data as any;
    expect(data.scanned).toBe(5);
    expect(data.matched).toBe(2);
    expect(data.capReached).toBe(false);
    expect(data.executions).toEqual([
      { id: '1004', startedAt: '2026-12-03T10:04:00.000Z', stoppedAt: '2026-12-03T10:04:02.500Z', status: 'success', durationMs: 2500 },
      { id: '1002', startedAt: '2026-12-03T10:02:00.000Z', stoppedAt: '2026-12-03T10:02:02.500Z', status: 'success', durationMs: 2500 },
    ]);
    // Nothing from the execution's data is in the answer.
    expect(JSON.stringify(result)).not.toContain('items');
    expect(JSON.stringify(result)).not.toContain('"json"');
  });

  it('lists ids without data, passes the range and status to the API, and reads each execution with data', async () => {
    const client = makeClient(all);
    await searchExecutions(client, {
      workflowId: 'wf1', startedAfter: '2026-12-03', startedBefore: '2026-12-04T00:00:00Z',
      matchPath: 'body.conversation.id', matchValue: '12345', status: 'success',
    });
    expect(client.listExecutions).toHaveBeenCalledWith(expect.objectContaining({
      workflowId: 'wf1', status: 'success', includeData: false,
      startedAfter: '2026-12-03T00:00:00.000Z', startedBefore: '2026-12-04T00:00:00.000Z',
    }));
    expect(client.getExecution).toHaveBeenCalledTimes(5);
    for (const call of client.getExecution.mock.calls) expect(call[1]).toBe(true);
    expect(client.getWorkflow).toHaveBeenCalledTimes(1);
  });

  it('searches the last 24 hours when no range is given', async () => {
    const client = makeClient(all);
    await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1' });
    const params = client.listExecutions.mock.calls[0][0];
    const span = Date.parse(params.startedBefore) - Date.parse(params.startedAfter);
    expect(span).toBe(24 * 3600 * 1000);
  });

  it('finds values through array indexes', async () => {
    const client = makeClient(all);
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.items.1.id', matchValue: 'b' });
    expect((result.data as any).matched).toBe(5);
  });

  it('stops at maxScanned and says so', async () => {
    const many = Array.from({ length: 30 }, (_, i) => execWith(String(2000 + i), 12345));
    const client = makeClient(many);
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '12345', maxScanned: 10 });
    const data = result.data as any;
    expect(data.scanned).toBe(10);
    expect(data.capReached).toBe(true);
    expect(data.warnings[0]).toMatch(/maxScanned=10/);
    expect(data.warnings[0]).toMatch(/Narrow startedAfter\/startedBefore/);
    expect(result.message).toBe(data.warnings[0]);
    expect(client.getExecution).toHaveBeenCalledTimes(10);
  });

  it('does not report the cap when the range holds exactly maxScanned executions', async () => {
    const exact = Array.from({ length: 10 }, (_, i) => execWith(String(3000 + i), 1));
    const client = makeClient(exact);
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1', maxScanned: 10 });
    expect((result.data as any).capReached).toBe(false);
  });

  it('pages through the list API in pages of up to 100', async () => {
    const many = Array.from({ length: 230 }, (_, i) => execWith(String(5000 + i), i));
    const client = makeClient(many);
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '229', maxScanned: 1000 });
    expect((result.data as any).scanned).toBe(230);
    expect((result.data as any).matched).toBe(1);
    expect(client.listExecutions.mock.calls.map((c: any[]) => c[0].limit)).toEqual([100, 100, 100]);
  });

  it('reads at most 4 executions at once', async () => {
    let inFlight = 0;
    let peak = 0;
    const many = Array.from({ length: 20 }, (_, i) => execWith(String(6000 + i), i));
    const client = makeClient(many, {
      getExecution: vi.fn().mockImplementation(async (id: string) => {
        inFlight++; peak = Math.max(peak, inFlight);
        await new Promise(r => setTimeout(r, 5));
        inFlight--;
        return many.find(e => e.id === id);
      }),
    });
    await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '3' });
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });

  it('counts executions without data or without trigger output instead of failing', async () => {
    const mixed = [
      execWith('7003', 1),
      { ...execWith('7002', 1), data: undefined },
      { ...execWith('7001', 1), data: { resultData: { runData: { Other: [] } } } },
    ];
    const client = makeClient(mixed);
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1' });
    const data = result.data as any;
    expect(data.matched).toBe(1);
    expect(data.skipped).toEqual({ noData: 1, noTriggerData: 1, failed: 0 });
    expect(data.warnings.join(' ')).toMatch(/without data/);
  });

  it('survives one unreadable execution but fails when none can be read', async () => {
    const some = [execWith('8002', 1), execWith('8001', 1)];
    const partial = makeClient(some, {
      getExecution: vi.fn().mockImplementation(async (id: string) => {
        if (id === '8001') throw new N8nServerError('boom', 500);
        return some[0];
      }),
    });
    const ok = await searchExecutions(partial, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1' });
    expect((ok.data as any).skipped.failed).toBe(1);
    expect((ok.data as any).matched).toBe(1);

    const none = makeClient(some, { getExecution: vi.fn().mockRejectedValue(new N8nServerError('boom', 500)) });
    await expect(searchExecutions(none, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1' })).rejects.toBeInstanceOf(N8nServerError);
  });

  it('stops on an authentication error', async () => {
    const client = makeClient(all, { getExecution: vi.fn().mockRejectedValue(new N8nAuthenticationError('nope')) });
    await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '1' })).rejects.toBeInstanceOf(N8nAuthenticationError);
  });

  it('passes API errors on the listing through', async () => {
    const client = makeClient(all, { listExecutions: vi.fn().mockRejectedValue(new N8nServerError('down', 503)) });
    await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1' })).rejects.toBeInstanceOf(N8nServerError);
    const missing = makeClient(all, { getWorkflow: vi.fn().mockRejectedValue(new N8nNotFoundError('workflow', 'wf1')) });
    await expect(searchExecutions(missing, { workflowId: 'wf1', matchPath: 'a', matchValue: '1' })).rejects.toBeInstanceOf(N8nNotFoundError);
  });

  it('answers with a clear error when the workflow has no entry node', async () => {
    const client = makeClient(all, { getWorkflow: vi.fn().mockResolvedValue({ ...workflow, nodes: [], connections: {} }) });
    const result = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1' });
    expect(result).toMatchObject({ success: false, code: 'NO_TRIGGER_NODE' });
  });

  describe('input validation', () => {
    const run = (args: unknown) => searchExecutions(makeClient(all), args);

    it('requires workflowId, matchPath and matchValue', async () => {
      await expect(run({ matchPath: 'a', matchValue: '1' })).rejects.toThrow();
      await expect(run({ workflowId: 'wf1', matchValue: '1' })).rejects.toThrow();
      await expect(run({ workflowId: 'wf1', matchPath: 'a' })).rejects.toThrow();
      await expect(run(undefined)).rejects.toThrow();
    });

    it('rejects a bad range, a forbidden path and an out-of-range maxScanned before calling n8n', async () => {
      const client = makeClient(all);
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1', startedAfter: 'soon' })).rejects.toThrow(RangeError);
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1', startedAfter: '2026-12-04', startedBefore: '2026-12-03' })).rejects.toThrow(/later than/);
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: '__proto__.polluted', matchValue: '1' })).rejects.toThrow(/not allowed/);
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1', maxScanned: 1001 })).rejects.toThrow();
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1', maxScanned: 0 })).rejects.toThrow();
      await expect(searchExecutions(client, { workflowId: 'wf1', matchPath: 'a', matchValue: '1', status: 'bogus' })).rejects.toThrow();
      expect(client.getWorkflow).not.toHaveBeenCalled();
      expect(client.listExecutions).not.toHaveBeenCalled();
    });

    it('accepts a numeric matchValue', async () => {
      const result = await run({ workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: 12345 });
      expect((result.data as any).matched).toBe(2);
    });
  });
});

describe('retryExecution', () => {
  it('returns the new execution id and none of its data', async () => {
    const client = makeClient([], {
      retryExecution: vi.fn().mockResolvedValue({ id: '1002', status: 'running', mode: 'retry', workflowId: 'wf1', retryOf: '1001', startedAt: '2026-12-03T10:00:00Z', data: { resultData: { secret: 'x' } } }),
    });
    const result = await retryExecution(client, { id: '1001', loadWorkflow: true });
    expect(client.retryExecution).toHaveBeenCalledWith('1001', true);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ newExecutionId: '1002', retryOf: '1001', status: 'running', mode: 'retry', workflowId: 'wf1', startedAt: '2026-12-03T10:00:00Z' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('does not send loadWorkflow unless asked', async () => {
    const client = makeClient([], { retryExecution: vi.fn().mockResolvedValue({ id: '1002' }) });
    await retryExecution(client, { id: '1001' });
    expect(client.retryExecution).toHaveBeenCalledWith('1001', undefined);
  });

  it('validates the id', async () => {
    const client = makeClient([]);
    for (const id of ['', 'abc', '12/../3', '-1', undefined]) {
      await expect(retryExecution(client, { id })).rejects.toThrow();
    }
    expect(client.retryExecution).not.toHaveBeenCalled();
  });

  it('says the route is not available when 404 comes with an existing execution (older n8n)', async () => {
    const client = makeClient([execWith('1001', 1)], { retryExecution: vi.fn().mockRejectedValue(new N8nNotFoundError('route', '1001')) });
    const result = await retryExecution(client, { id: '1001' });
    expect(result).toMatchObject({ success: false, code: 'RETRY_NOT_AVAILABLE' });
    expect(result.error).toMatch(/not available on this n8n version/);
  });

  it('says the execution was not found when it does not exist', async () => {
    const client = makeClient([], { retryExecution: vi.fn().mockRejectedValue(new N8nNotFoundError('execution', '999')) });
    const result = await retryExecution(client, { id: '999' });
    expect(result).toMatchObject({ success: false, code: 'NOT_FOUND' });
    expect(result.error).toMatch(/999 was not found/);
  });

  it('treats 405 as not available and 403 as a missing scope', async () => {
    const notAllowed = makeClient([], { retryExecution: vi.fn().mockRejectedValue(new N8nApiError('no', 405, 'API_ERROR')) });
    expect(await retryExecution(notAllowed, { id: '1' })).toMatchObject({ success: false, code: 'RETRY_NOT_AVAILABLE' });
    const forbidden = makeClient([], { retryExecution: vi.fn().mockRejectedValue(new N8nApiError('no', 403, 'API_ERROR')) });
    const result = await retryExecution(forbidden, { id: '1' });
    expect(result).toMatchObject({ success: false, code: 'FORBIDDEN' });
    expect(result.error).toMatch(/execution:retry/);
  });

  it('passes other API errors through and fails when n8n reports no id', async () => {
    const down = makeClient([], { retryExecution: vi.fn().mockRejectedValue(new N8nServerError('down', 503)) });
    await expect(retryExecution(down, { id: '1' })).rejects.toBeInstanceOf(N8nServerError);
    const noId = makeClient([], { retryExecution: vi.fn().mockResolvedValue({}) });
    expect(await retryExecution(noId, { id: '1' })).toMatchObject({ success: false, code: 'RETRY_NO_ID' });
  });
});

describe('toErrorResponse', () => {
  it('maps zod, range and API errors to the handlers\' failure shape', () => {
    expect(toErrorResponse(new RangeError('startedAfter must not be later than startedBefore'))).toMatchObject({ success: false, error: 'Invalid input' });
    expect(toErrorResponse(new N8nServerError('down', 503))).toMatchObject({ success: false, code: 'SERVER_ERROR' });
    expect(toErrorResponse(new Error('plain'))).toEqual({ success: false, error: 'plain' });
  });
});

describe('trigger of historical executions', () => {
  it('uses the workflow stored with the execution, so a renamed trigger still matches', async () => {
    // The workflow now calls its entry node "Webhook"; the execution ran when it was "Old Hook".
    const old = execWith('1', 77);
    (old.data as any).resultData.runData = { 'Old Hook': (old.data as any).resultData.runData.Webhook };
    (old as any).workflowData = {
      nodes: [
        { id: '1', name: 'Old Hook', type: 'n8n-nodes-base.webhook', typeVersion: 1, position: [0, 0], parameters: {} },
        { id: '2', name: 'Set', type: 'n8n-nodes-base.set', typeVersion: 1, position: [0, 0], parameters: {} },
      ],
      connections: { 'Old Hook': { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
    };
    const current = execWith('2', 77);
    const client = makeClient([old, current]);
    const result: any = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '77' });
    expect(result.success).toBe(true);
    expect(result.data.executions.map((m: any) => m.id).sort()).toEqual(['1', '2']);
  });

  it('falls back to the current workflow when the execution carries none', async () => {
    const client = makeClient([execWith('1', 77)]);
    const result: any = await searchExecutions(client, { workflowId: 'wf1', matchPath: 'body.conversation.id', matchValue: '77' });
    expect(result.data.executions).toHaveLength(1);
  });
});
