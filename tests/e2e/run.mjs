/**
 * End-to-end checks with Playwright against a local static server.
 * The DJEN API is mocked: it refuses connections from outside Brazil,
 * so CI runners (and most cloud machines) cannot reach it.
 *
 *   npm run test:e2e
 *
 * Optional: install axe-core (`npm i -D axe-core`) to add automated
 * WCAG checks on every page and theme.
 */

import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let axeSource = null;
try { axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch { /* optional */ }

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURE = JSON.parse(await readFile(join(ROOT, 'tests/fixtures/api-response.json'), 'utf8'));
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json'
};

/* ---------------- static server ---------------- */

const server = createServer(async (req, res) => {
    try {
        let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
        if (path.endsWith('/')) path += 'index.html';
        const file = join(ROOT, path);
        if (!file.startsWith(ROOT) || !(await stat(file)).isFile()) throw new Error('404');
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(await readFile(file));
    } catch {
        res.writeHead(404);
        res.end('not found');
    }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

/* ---------------- tiny harness ---------------- */

const results = [];
async function check(name, fn) {
    const started = Date.now();
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name} (${Date.now() - started} ms)`);
    } catch (err) {
        results.push({ name, ok: false, err });
        console.log(`  FAIL ${name}\n       ${String(err?.stack || err).split('\n').slice(0, 6).join('\n       ')}`);
    }
}

const browser = await chromium.launch();

/** New page with the API mocked by `handler(url) -> {status, body, headers}`. */
async function openPage(path, handler, opts = {}) {
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: opts.serviceWorkers || 'block', bypassCSP: Boolean(opts.bypassCSP), ...opts.context });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(new Error(m.text())); });
    page.on('dialog', (d) => { errors.push(new Error(`native dialog: ${d.message()}`)); d.dismiss(); });
    const calls = [];
    await context.route('https://comunicaapi.pje.jus.br/**', async (route) => {
        const url = new URL(route.request().url());
        calls.push(url);
        const r = (handler && handler(url, calls.length)) || { status: 200, body: { count: 0, items: [] } };
        if (r.delay) await new Promise((res) => setTimeout(res, r.delay));
        await route.fulfill({
            status: r.status,
            contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', ...(r.headers || {}) },
            body: JSON.stringify(r.body ?? {})
        });
    });
    await page.goto(BASE + path);
    return { page, context, errors, calls };
}

const byProcess = (url) => {
    const digits = url.searchParams.get('numeroProcesso');
    const items = FIXTURE.items.filter((i) => (i.numero_processo || i.numeroProcesso) === digits);
    return { status: 200, body: { status: 'success', count: items.length, items } };
};

const VALID_A = '5001928-95.2019.4.04.7109';
const VALID_B = '0001234-71.2024.8.26.0100';
const NO_HITS = '1000000-37.2024.8.26.0100';

async function axe(page, label) {
    if (!axeSource) return;
    await page.addScriptTag({ content: axeSource });
    const result = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
        return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    });
    assert.deepEqual(result, [], `axe violations on ${label}:\n${result.join('\n')}`);
}

console.log(`Serving ${ROOT} at ${BASE}${axeSource ? '' : '  (axe-core not installed: accessibility scan skipped)'}`);

/* ================================================================== */

await check('every page loads without console errors', async () => {
    for (const p of ['index.html', 'consulta.html', 'sobre.html', 'contato.html', 'acessibilidade.html']) {
        const { page, context, errors } = await openPage(p);
        await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('h1').count(), 1, `${p} must have exactly one h1`);
        assert.equal(await page.getAttribute('html', 'lang'), 'pt-BR');
        assert.deepEqual(errors.map(String), [], p);
        await context.close();
    }
});

await check('process search: correct API params, grouping, sanitised text', async () => {
    const { page, context, errors, calls } = await openPage('consulta.html', byProcess);
    await page.fill('#processText', `Processos: ${VALID_A}, ${VALID_B} e ${NO_HITS}. Errado: 5001928-94.2019.4.04.7109`);
    await page.locator('#processCounter').filter({ hasText: '4 números reconhecidos, 1 com dígito verificador inválido' }).waitFor();
    await page.click('#moreFilters summary');
    await page.fill('#tribunal', 'trf4');
    await page.click('#submitBtn');
    await page.locator('.process-card').first().waitFor();
    await page.waitForFunction(() => document.getElementById('submitBtn').disabled === false);

    assert.equal(calls.length, 3, 'invalid check digit is skipped');
    assert.equal(calls[0].searchParams.get('numeroProcesso'), '50019289520194047109', 'number sent without mask');
    assert.equal(calls[0].searchParams.get('siglaTribunal'), 'TRF4');
    assert.ok(calls[0].searchParams.get('dataDisponibilizacaoInicio'));
    assert.equal(calls[0].searchParams.get('itensPorPagina'), '100');
    assert.equal(await page.locator('#formWarnings').isVisible(), true);

    // TRF4 safety filter drops the TJSP item even if the API returned it.
    assert.equal(await page.locator('.process-card').count(), 1);
    assert.equal(await page.locator('.process-card .comm').count(), 2);
    assert.match(await page.locator('#compact-empty').textContent(), /Sem comunicações no período \(2\)/);

    // XSS payloads in `texto` must not survive.
    assert.equal(await page.locator('.comm-text script, .comm-text img, .comm-text h1, .comm-text a[href^="javascript"]').count(), 0);
    assert.equal(await page.locator('.comm-text b').first().textContent(), 'manifestar');
    assert.ok(await page.locator('a', { hasText: 'Certidão' }).first().getAttribute('href').then((h) => h.endsWith('/abc123/certidao')));

    assert.match(page.url(), /modo=processo/);
    assert.match(page.url(), /tribunal=TRF4/);
    assert.deepEqual(errors.map(String), []);
    await context.close();
});

await check('refine: text filter highlights and counts, facets filter', async () => {
    const { page, context } = await openPage('consulta.html', byProcess);
    await page.fill('#processText', VALID_A);
    await page.click('#submitBtn');
    await page.locator('.process-card').waitFor();
    await page.fill('#refineText', 'procedente');
    await page.locator('#refineCount').filter({ hasText: 'Mostrando 1 comunicação de 2' }).waitFor();
    assert.equal(await page.locator('mark').first().textContent(), 'PROCEDENTE');
    await page.fill('#refineText', '');
    await page.locator('#refineCount').filter({ hasText: 'Mostrando 2 comunicações de 2' }).waitFor();
    await page.fill('#refineText', 'inexistente-xyz');
    await page.locator('text=Nada corresponde aos filtros').waitFor();
    await context.close();
});

await check('exports: CSV, JSON and PDF carry metadata and the search link', async () => {
    const { page, context } = await openPage('consulta.html', byProcess);
    await page.fill('#processText', VALID_A);
    await page.click('#submitBtn');
    await page.locator('.process-card').waitFor();

    const grab = async (fmt) => {
        await page.click('#exportBtn');
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`[data-fmt="${fmt}"]`)]);
        const path = await dl.path();
        return { name: dl.suggestedFilename(), data: await readFile(path) };
    };

    const csv = await grab('csv');
    assert.match(csv.name, /^djen-consulta-\d{4}-\d{2}-\d{2}\.csv$/);
    const csvText = csv.data.toString('utf8');
    assert.ok(csvText.startsWith('﻿DJEN Consultor;Gerado em;'));
    assert.ok(csvText.includes('consulta.html?modo=processo'));
    assert.ok(csvText.includes('Intime-se a parte autora'));

    const json = JSON.parse((await grab('json')).data.toString('utf8'));
    assert.equal(json.meta.generator, 'DJEN Consultor');
    assert.ok(json.meta.searchUrl.includes('processos='));
    assert.equal(json.processes[0].communications.length, 2);

    const pdf = await grab('pdf');
    assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.data.toString('latin1').includes('/URI'), 'PDF has clickable links');
    await context.close();
});

await check('OAB with variants: one request per suffix, deduplicated results', async () => {
    const { page, context, calls } = await openPage('consulta.html', () => ({ status: 200, body: { count: 1, items: [FIXTURE.items[0]] } }));
    await page.click('label[for="modeOab"]');
    await page.fill('#numeroOab', '123456');
    await page.selectOption('#ufOab', 'RS');
    await page.check('#oabVariants');
    await page.click('[data-preset="today"]');
    await page.click('#submitBtn');
    await page.locator('.process-card').waitFor({ timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('submitBtn').disabled === false, null, { timeout: 20000 });
    assert.equal(calls.length, 7);
    assert.deepEqual(calls.map((c) => c.searchParams.get('numeroOab')), ['123456', '123456-A', '123456-N', '123456-B', '123456-E', '123456-S', '123456-O']);
    assert.ok(calls.every((c) => c.searchParams.get('ufOab') === 'RS'));
    assert.equal(await page.locator('.comm').count(), 1, 'same communication from 7 queries appears once');
    // Requests are spaced at least ~1 s apart (rate limiting).
    await context.close();
});

await check('name search sends nomeParte and filters client-side', async () => {
    const { page, context, calls } = await openPage('consulta.html', () => ({ status: 200, body: FIXTURE }));
    await page.click('label[for="modeNome"]');
    await page.fill('#nomeParte', 'joão da silva');
    await page.click('#submitBtn');
    await page.locator('.process-card').waitFor();
    assert.equal(calls[0].searchParams.get('nomeParte'), 'joão da silva');
    assert.equal(await page.locator('.comm').count(), 2, 'the TJSP edital without that party is dropped');
    await context.close();
});

await check('429: waits with a visible explanation, then completes', async () => {
    const { page, context, calls } = await openPage('consulta.html', (url, n) => (n === 1
        ? { status: 429, headers: { 'Retry-After': '3' }, body: {} }
        : byProcess(url)));
    await page.fill('#processText', VALID_A);
    await page.click('#submitBtn');
    await page.locator('#progressDetail', { hasText: 'pediu uma pausa' }).waitFor();
    await page.locator('.process-card').waitFor({ timeout: 15000 });
    assert.equal(calls.length, 2);
    const cooldown = await page.evaluate(() => Number(localStorage.getItem('djen.cooldownUntil')));
    assert.ok(cooldown > 0, 'cooldown persisted for reloads');
    await context.close();
});

await check('403: stops the batch and explains the Brazil-only restriction', async () => {
    const { page, context, calls } = await openPage('consulta.html', () => ({ status: 403, body: {} }));
    await page.fill('#processText', `${VALID_A}\n${VALID_B}`);
    await page.click('#submitBtn');
    await page.locator('#errorBox').waitFor();
    assert.match(await page.locator('#errorBox').textContent(), /conexões no Brasil/);
    assert.equal(calls.length, 1, 'does not keep hitting the API');
    assert.match(await page.locator('#compact-failed').textContent(), /Não foi possível consultar \(2\)/);
    assert.equal(await page.locator('#retryFailedBtn').isVisible(), true);
    await context.close();
});

await check('cancel keeps partial results', async () => {
    const { page, context, calls } = await openPage('consulta.html', (url) => ({ ...byProcess(url), delay: 400 }));
    await page.fill('#processText', [VALID_A, VALID_B, NO_HITS].join('\n'));
    await page.click('#submitBtn');
    await page.locator('#progressText', { hasText: '(2 de 3)' }).waitFor();
    await page.click('#cancelBtn');
    await page.waitForFunction(() => document.getElementById('submitBtn').disabled === false);
    assert.equal(await page.locator('#progress').isHidden(), true);
    assert.ok(calls.length < 3, 'remaining queries were not sent');
    assert.equal(await page.locator('.process-card').count(), 1, 'results obtained before cancelling are kept');
    assert.match(await page.locator('.compact-failed').textContent(), /interrompido/);
    await context.close();
});

await check('validation: error summary links to fields and receives focus', async () => {
    const { page, context, calls } = await openPage('consulta.html');
    await page.click('#submitBtn');
    await page.locator('#formErrors').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'formErrors');
    assert.equal(await page.getAttribute('#processText', 'aria-invalid'), 'true');
    assert.match(await page.getAttribute('#processText', 'aria-describedby'), /processText-error/);
    await page.click('#formErrors a');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'processText');
    assert.equal(calls.length, 0);
    await context.close();
});

await check('shared links prefill but wait for the user; legacy links work', async () => {
    const { page, context, calls } = await openPage(`consulta.html?processNumbers=${encodeURIComponent(VALID_A)}&startDate=2026-11-01&endDate=2026-11-30`, byProcess);
    await page.locator('#linkNotice').waitFor();
    assert.equal(calls.length, 0);
    assert.equal(await page.inputValue('#startDate'), '2026-11-01');
    await page.click('#runFromLinkBtn');
    await page.locator('.process-card').waitFor();
    await context.close();
});

await check('home quick search runs immediately', async () => {
    const { page, context, calls } = await openPage('index.html', byProcess);
    await page.fill('#quickProcess', VALID_A);
    await page.click('.quick-search button[type="submit"]');
    await page.locator('.process-card').waitFor();
    assert.equal(calls.length, 1);
    await context.close();
});

await check('saved searches and history persist in IndexedDB; "new" badge on repeat', async () => {
    let round = 0;
    const { page, context } = await openPage('consulta.html', (url) => {
        const r = byProcess(url);
        // Second run returns one extra communication.
        if (round === 1) r.body.items = [...r.body.items, { ...FIXTURE.items[0], id: 99, hash: 'zzz', data_disponibilizacao: '2026-12-04' }];
        return r;
    });
    await page.fill('#processText', VALID_A);
    await page.click('#saveSearchBtn');
    await page.fill('dialog input', 'Meu processo');
    await page.click('dialog .btn-primary');
    await page.locator('#savedList .saved-name', { hasText: 'Meu processo' }).waitFor();

    await page.click('#submitBtn');
    await page.locator('.process-card').waitFor();
    assert.equal(await page.locator('.badge-new').count(), 0, 'first run: nothing marked as new');
    await page.locator('#historyList .saved-item').first().waitFor();

    round = 1;
    await page.click('#savedList [data-act="run"]');
    await page.locator('.comm .badge-new').waitFor();
    assert.equal(await page.locator('.comm .badge-new').count(), 1);

    await page.reload();
    await page.locator('#savedList .saved-name', { hasText: 'Meu processo' }).waitFor();
    assert.ok(await page.locator('#historyList .saved-item').count() >= 1);
    await page.click('#historyList .saved-item button');
    await page.locator('.process-card').waitFor();
    await context.close();
});

await check('mobile: menu toggles with aria-expanded and Escape closes it', async () => {
    const { page, context } = await openPage('index.html', null, { context: { viewport: { width: 375, height: 740 } } });
    const toggle = page.locator('#menuToggle');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#primaryNav').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    // No horizontal scroll at 320 px (WCAG 1.4.10).
    for (const p of ['index.html', 'consulta.html', 'acessibilidade.html']) {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.goto(BASE + p);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, `${p} overflows by ${overflow}px at 320px`);
    }
    await context.close();
});

await check('theme cycles through system, light, dark and high contrast', async () => {
    const { page, context } = await openPage('index.html');
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
        await page.click('#themeToggle');
        seen.push(await page.getAttribute('html', 'data-theme-choice'));
    }
    assert.deepEqual(seen, ['light', 'dark', 'contrast', 'system']);
    await context.close();
});

await check('PWA: manifest is valid and the service worker serves pages offline', async () => {
    const { page, context } = await openPage('consulta.html', null, { serviceWorkers: 'allow' });
    const manifest = await (await page.request.get(BASE + 'manifest.webmanifest')).json();
    assert.equal(manifest.display, 'standalone');
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.goto(BASE + 'sobre.html');
    assert.match(await page.locator('h1').textContent(), /Sobre/);
    await page.goto(BASE + 'consulta.html?modo=oab');
    assert.equal(await page.locator('#offlineBanner').isVisible(), true);
    await context.setOffline(false);
    await context.close();
});

await check('accessibility scan (axe-core) on every page and theme', async () => {
    if (!axeSource) return;
    for (const theme of ['light', 'dark', 'contrast']) {
        for (const p of ['index.html', 'consulta.html', 'sobre.html', 'contato.html', 'acessibilidade.html']) {
            const { page, context } = await openPage(p, null, { bypassCSP: true });
            await page.evaluate((t) => { localStorage.setItem('djen.theme', t); }, theme);
            await page.reload();
            await axe(page, `${p} [${theme}]`);
            await context.close();
        }
        // Results view, with dialog closed
        const { page, context } = await openPage('consulta.html', byProcess, { bypassCSP: true });
        await page.evaluate((t) => { localStorage.setItem('djen.theme', t); }, theme);
        await page.reload();
        await page.fill('#processText', `${VALID_A}\n${NO_HITS}`);
        await page.click('#submitBtn');
        await page.locator('.process-card').waitFor();
        await page.waitForFunction(() => document.getElementById('submitBtn').disabled === false);
        await axe(page, `consulta results [${theme}]`);
        await page.click('#exportBtn');
        await axe(page, `export dialog [${theme}]`);
        await context.close();
    }
});

/* ================================================================== */

await browser.close();
server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
