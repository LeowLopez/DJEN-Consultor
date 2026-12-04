import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DjenClient, buildQuery, explainStatus, API_BASE_URL } from '../../js/api.js';

function response(status, body = {}, headers = {}) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: new Headers(headers),
        json: async () => body
    };
}

/** Client with a scripted fetch, a fake clock and instant sleeps. */
function makeClient(script, limits = {}) {
    const calls = [];
    const waits = [];
    let clock = 1_000_000;
    const client = new DjenClient({
        fetch: async (url) => {
            calls.push(new URL(url));
            const next = script.shift();
            if (!next) throw new Error('unexpected request');
            if (next instanceof Error) throw next;
            return next;
        },
        sleep: async (ms) => { waits.push(ms); clock += ms; },
        now: () => clock,
        limits
    });
    return { client, calls, waits };
}

beforeEach(() => {
    const data = new Map();
    globalThis.localStorage = {
        getItem: (k) => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => data.set(k, String(v)),
        removeItem: (k) => data.delete(k)
    };
});

test('buildQuery uses the parameter names the API expects', () => {
    const q = buildQuery({
        startDate: '2026-12-01', endDate: '2026-12-04', tribunal: 'tjsp', meio: 'D',
        numeroOab: '123456', ufOab: 'sp', nomeParte: 'Fulano', nomeAdvogado: 'Beltrano', numeroProcesso: '50019289520194047109'
    });
    assert.deepEqual(q, {
        dataDisponibilizacaoInicio: '2026-12-01', dataDisponibilizacaoFim: '2026-12-04',
        siglaTribunal: 'TJSP', meio: 'D', numeroOab: '123456', ufOab: 'SP',
        nomeParte: 'Fulano', nomeAdvogado: 'Beltrano', numeroProcesso: '50019289520194047109'
    });
});

test('buildQuery drops empty filters', () => {
    assert.deepEqual(Object.keys(buildQuery({ startDate: 'a', endDate: 'b', tribunal: '' })), ['dataDisponibilizacaoInicio', 'dataDisponibilizacaoFim']);
});

test('requests are spaced by at least the minimum gap', async () => {
    const { client, calls, waits } = makeClient([response(200, { count: 0, items: [] }), response(200, { count: 0, items: [] })]);
    await client.request({ a: '1' });
    await client.request({ a: '2' });
    assert.equal(calls.length, 2);
    assert.ok(waits.includes(1000), `expected a 1000 ms gap, got ${waits}`);
    assert.equal(calls[0].origin + calls[0].pathname, API_BASE_URL);
});

test('429 waits Retry-After, persists a cooldown and retries', async () => {
    const { client, calls, waits } = makeClient([
        response(429, {}, { 'Retry-After': '5' }),
        response(200, { count: 1, items: [{ id: 1 }] })
    ]);
    const seen = [];
    const res = await client.request({}, { onWait: (w) => seen.push(w.reason) });
    assert.equal(res.items.length, 1);
    assert.equal(calls.length, 2);
    assert.equal(waits.filter((w) => w === 1000).length >= 5, true);
    assert.ok(seen.includes('rate_limited'));
    assert.equal(client.gapMs, client.limits.slowGapMs, 'slows down after a 429');
});

test('429 without Retry-After waits the default minute', async () => {
    const { client, waits } = makeClient([response(429), response(200, { count: 0, items: [] })]);
    await client.request({});
    const total = waits.reduce((a, b) => a + b, 0);
    assert.ok(total >= 60000, `waited only ${total} ms`);
});

test('a cooldown left by a previous page load is honoured before the first request', async () => {
    const first = makeClient([response(429, {}, { 'Retry-After': '30' }), response(200, { count: 0, items: [] })]);
    await first.client.request({});
    const second = makeClient([response(200, { count: 0, items: [] })]);
    // Same fake epoch: the stored cooldown is still in the future for the new client.
    assert.ok(second.client.cooldownRemaining() > 0);
});

test('5xx is retried with backoff, then reported in plain language', async () => {
    const { client, calls } = makeClient([response(503), response(503), response(503)], { breakerThreshold: 10 });
    await assert.rejects(client.request({}), (err) => err.code === 'server_error' && /instável/.test(err.userMessage));
    assert.equal(calls.length, 3);
});

test('403 is not retried and explains the geo-block', async () => {
    const { client, calls } = makeClient([response(403)]);
    await assert.rejects(client.request({}), (err) => err.code === 'geo_blocked' && /Brasil/.test(err.hint));
    assert.equal(calls.length, 1);
});

test('network failures open the circuit breaker', async () => {
    const { client } = makeClient([new TypeError('Failed to fetch'), new TypeError('x'), new TypeError('y')], { retries5xx: 5 });
    await assert.rejects(client.request({}), (err) => err.code === 'breaker_open');
});

test('invalid JSON is reported, not thrown raw', async () => {
    const bad = { status: 200, ok: true, headers: new Headers(), json: async () => { throw new SyntaxError('x'); } };
    const { client } = makeClient([bad]);
    await assert.rejects(client.request({}), (err) => err.code === 'bad_json');
});

test('searchAll paginates until count is reached and deduplicates by id', async () => {
    const page = (ids) => ({ count: 150, items: ids.map((id) => ({ id })) });
    const ids1 = Array.from({ length: 100 }, (_, i) => i);
    const ids2 = Array.from({ length: 50 }, (_, i) => i + 95); // 5 overlap
    const { client, calls } = makeClient([response(200, page(ids1)), response(200, page(ids2))]);
    const res = await client.searchAll({ numeroOab: '1' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].searchParams.get('pagina'), '1');
    assert.equal(calls[1].searchParams.get('pagina'), '2');
    assert.equal(res.items.length, 145);
    assert.equal(res.truncated, true);
});

test('searchAll falls back to a smaller page size when the API silently returns []', async () => {
    const { client, calls } = makeClient([
        response(200, { count: 3, items: [] }),
        response(200, { count: 3, items: [{ id: 1 }, { id: 2 }, { id: 3 }] })
    ]);
    const res = await client.searchAll({});
    assert.equal(calls[0].searchParams.get('itensPorPagina'), '100');
    assert.equal(calls[1].searchParams.get('itensPorPagina'), '50');
    assert.equal(res.items.length, 3);
    assert.equal(client.pageSize, 50, 'remembers the working page size');
});

test('searchAll respects the page cap and flags truncation', async () => {
    const full = () => response(200, { count: 10000, items: Array.from({ length: 100 }, () => ({ id: Math.random() })) });
    const { client, calls } = makeClient([full(), full(), full()], { maxPages: 3 });
    const res = await client.searchAll({});
    assert.equal(calls.length, 3);
    assert.equal(res.truncated, true);
});

test('abort stops a pending wait', async () => {
    const ctrl = new AbortController();
    const client = new DjenClient({
        fetch: async () => response(429, {}, { 'Retry-After': '60' }),
        limits: { minGapMs: 0 }
    });
    const p = client.request({}, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 20);
    await assert.rejects(p, (err) => err.code === 'aborted');
});

test('explainStatus covers the common codes', () => {
    assert.equal(explainStatus(422).code, 'bad_request');
    assert.equal(explainStatus(500).retryable, true);
    assert.equal(explainStatus(418).code, 'http_error');
});
