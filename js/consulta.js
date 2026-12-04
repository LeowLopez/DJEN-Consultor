/**
 * Search page controller.
 */

import { icon, toast, openDialog, confirmDialog, copyText, shareLink } from './app.js';
import { DjenClient, DjenError } from './api.js';
import { sanitizeToFragment } from './sanitize.js';
import { normalizeItem, matchesFilters, groupByProcess, facets } from './model.js';
import {
    emptyModel, modelFromParams, paramsFromModel, hasSearchParams, validateModel,
    planQueries, summarize, signature, datePreset, MAX_PROCESSES
} from './search-state.js';
import { extractProcessNumbers, todayBR, addDays, daysBetween, formatDuration, debounce, pluralize, escapeHtml, formatDateTimeBR } from './utils.js';
import * as store from './storage.js';
import { buildCsv, buildJson, buildPdf, itemToText, download, fileName } from './export.js';

const $ = (id) => document.getElementById(id);
const client = new DjenClient();
const PAGE_GROUPS = 40;

const state = {
    model: emptyModel(),
    running: false,
    controller: null,
    lastRun: null,       // { model, summary, url, items, groups, requested, newKeys, durationMs, generatedAt, partial }
    shownGroups: PAGE_GROUPS
};

/* ================================================================== */
/* Form <-> model                                                      */
/* ================================================================== */

const FIELDS = ['processText', 'numeroOab', 'ufOab', 'nomeParte', 'nomeAdvogado', 'startDate', 'endDate', 'tribunal', 'meio'];

function readForm() {
    const m = { ...state.model };
    m.mode = document.querySelector('input[name="mode"]:checked')?.value || 'processo';
    for (const f of FIELDS) m[f] = $(f).value.trim();
    m.processText = $('processText').value;
    m.tribunal = m.tribunal.toUpperCase();
    m.oabVariants = $('oabVariants').checked;
    return m;
}

function writeForm(m) {
    for (const f of FIELDS) $(f).value = m[f] ?? '';
    $('oabVariants').checked = Boolean(m.oabVariants);
    const radio = document.querySelector(`input[name="mode"][value="${m.mode}"]`);
    if (radio) radio.checked = true;
    if (m.tribunal || m.meio) $('moreFilters').open = true;
    syncModePanels();
    updateProcessCounter();
    highlightPreset();
}

function syncModePanels() {
    const mode = document.querySelector('input[name="mode"]:checked')?.value;
    for (const panel of document.querySelectorAll('.mode-panel')) panel.hidden = panel.dataset.mode !== mode;
}

function updateProcessCounter() {
    const found = extractProcessNumbers($('processText').value);
    const invalid = found.filter((p) => !p.valid).length;
    const el = $('processCounter');
    if (!$('processText').value.trim()) { el.textContent = ''; el.className = 'counter'; return; }
    let msg = found.length ? `${pluralize(found.length, 'número reconhecido', 'números reconhecidos')}` : 'Nenhum número no padrão CNJ reconhecido ainda.';
    if (invalid) msg += `, ${invalid} com dígito verificador inválido`;
    if (found.length - invalid > MAX_PROCESSES) msg += ` (limite: ${MAX_PROCESSES})`;
    el.textContent = msg + '.';
    el.className = `counter ${invalid || !found.length ? 'counter-warn' : 'counter-ok'}`;
}

function highlightPreset() {
    const today = todayBR();
    for (const chip of document.querySelectorAll('[data-preset]')) {
        const p = datePreset(chip.dataset.preset, today);
        chip.setAttribute('aria-pressed', String(p.startDate === $('startDate').value && p.endDate === $('endDate').value));
    }
}

function setFieldErrors(errors) {
    for (const el of document.querySelectorAll('[aria-invalid="true"]')) {
        el.removeAttribute('aria-invalid');
        const msg = $(`${el.id}-error`);
        if (msg) msg.remove();
        el.setAttribute('aria-describedby', (el.getAttribute('aria-describedby') || '').replace(`${el.id}-error`, '').trim());
    }
    const box = $('formErrors');
    if (!errors.length) { box.hidden = true; box.innerHTML = ''; return; }

    for (const e of errors) {
        const el = $(e.field);
        if (!el || el.getAttribute('aria-invalid') === 'true') continue;
        el.setAttribute('aria-invalid', 'true');
        const p = document.createElement('p');
        p.id = `${el.id}-error`;
        p.className = 'field-error';
        p.textContent = e.message;
        el.closest('.field')?.append(p);
        el.setAttribute('aria-describedby', `${el.getAttribute('aria-describedby') || ''} ${p.id}`.trim());
    }
    // Summary with links to each field (WCAG 3.3.1 / NBR 17225 error identification).
    box.innerHTML = `<p><strong>${errors.length === 1 ? 'Corrija o campo abaixo:' : `Corrija os ${errors.length} campos abaixo:`}</strong></p><ul></ul>`;
    const ul = box.querySelector('ul');
    for (const e of errors) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `#${e.field}`;
        a.textContent = e.message;
        a.addEventListener('click', (ev) => { ev.preventDefault(); revealField(e.field); });
        li.append(a);
        ul.append(li);
    }
    box.hidden = false;
    box.focus();
}

function revealField(id) {
    const el = $(id);
    if (!el) return;
    const details = el.closest('details');
    if (details) details.open = true;
    el.focus();
}

function setWarnings(list) {
    const box = $('formWarnings');
    box.hidden = !list.length;
    box.innerHTML = list.map((w) => `<p>${icon('alert')} <span>${escapeHtml(w)}</span></p>`).join('');
}

function currentUrl(m) {
    return `${location.origin}${location.pathname}?${paramsFromModel(m).toString()}`;
}

/* ================================================================== */
/* Running a search                                                    */
/* ================================================================== */

async function runSearch({ fromSaved = null } = {}) {
    if (state.running) return;
    const m = readForm();
    const today = todayBR();
    const { errors, warnings, processes } = validateModel(m, today);
    setFieldErrors(errors);
    setWarnings(warnings);
    if (errors.length) return;

    const queries = planQueries(m, processes);
    if (m.mode !== 'processo' && !m.tribunal && queries.length && rangeDays(m) > 31) {
        const ok = await confirmDialog(
            'Consulta ampla',
            `Buscar ${summarize(m, processes)} sem limitar o tribunal pode trazer milhares de comunicações e levar alguns minutos. Deseja continuar?`,
            'Continuar'
        );
        if (!ok) return;
    }

    state.model = m;
    history.replaceState(null, '', `?${paramsFromModel(m).toString()}`);
    $('linkNotice').hidden = true;
    hide($('errorBox'));

    state.running = true;
    state.controller = new AbortController();
    const signal = state.controller.signal;
    setRunningUi(true);

    const started = performance.now();
    const requested = m.mode === 'processo' ? processes.filter((p) => p.valid).map((p) => ({ ...p })) : [];
    const rawItems = [];
    const failures = [];
    let truncatedQueries = 0;
    let fatal = null;

    const cooldown = client.cooldownRemaining();
    if (cooldown > 0) {
        announce(`A API pediu uma pausa recentemente. Aguardando ${formatDuration(cooldown)} antes de começar.`);
    }

    for (let i = 0; i < queries.length; i += 1) {
        const q = queries[i];
        updateProgress(i, queries.length, `Consultando ${q.label}`, started);
        try {
            const res = await client.searchAll(q.params, {
                signal,
                onWait: ({ reason, remainingMs }) => showWait(reason, remainingMs, i, queries.length, started),
                onPage: ({ page, fetched, count }) => {
                    if (count > fetched || page > 1) {
                        $('progressDetail').textContent = `${q.label}: ${fetched.toLocaleString('pt-BR')} de ${count.toLocaleString('pt-BR')} comunicações (página ${page}).`;
                    }
                }
            });
            if (res.truncated) truncatedQueries += 1;
            for (const raw of res.items) rawItems.push({ raw, query: q });
        } catch (err) {
            const e = err instanceof DjenError ? err : new DjenError('unknown', 'Erro inesperado ao consultar a API.', { hint: String(err?.message || err) });
            if (e.code === 'aborted') { fatal = e; break; }
            if (q.processDigits) {
                const r = requested.find((p) => p.digits === q.processDigits);
                if (r) r.error = e.userMessage;
            }
            failures.push({ query: q, error: e });
            // Stop the batch on errors that will repeat for every query.
            if (['geo_blocked', 'rate_limited', 'breaker_open', 'network', 'not_found'].includes(e.code)) { fatal = e; break; }
        }
    }

    // Queries never attempted (batch stopped early) are marked too.
    if (fatal) {
        for (const r of requested) if (!r.error && !rawItems.some((x) => x.query.processDigits === r.digits)) {
            r.error = fatal.code === 'aborted' ? 'Não consultado (interrompido).' : 'Não consultado: a consulta parou antes.';
        }
    }

    const durationMs = performance.now() - started;
    const seen = new Set();
    let items = [];
    for (const { raw } of rawItems) {
        const it = normalizeItem(raw);
        if (seen.has(it.key)) continue;
        seen.add(it.key);
        items.push(it);
    }
    // Safety net: the API ignores some filters silently.
    const safety = { tribunal: m.tribunal };
    if (m.mode === 'nome') Object.assign(safety, { nomeParte: m.nomeParte, nomeAdvogado: m.nomeAdvogado });
    if (m.mode === 'oab') Object.assign(safety, { numeroOab: m.numeroOab, ufOab: m.ufOab });
    const before = items.length;
    items = items.filter((it) => matchesFilters(it, safety));
    const dropped = before - items.length;

    // "New" only makes sense if the same search ran before on this device.
    const sig = signature(m);
    const previous = (await store.listHistory().catch(() => [])).find((h) => h.signature === sig);
    const fresh = await store.markSeen(items.map((it) => it.key)).catch(() => new Set());
    const newKeys = previous ? fresh : new Set();

    const generatedAt = new Date();
    state.lastRun = {
        model: m, summary: summarize(m, processes), url: currentUrl(m), items, requested, newKeys,
        durationMs, generatedAt, partial: Boolean(fatal) || failures.length > 0, truncatedQueries, dropped
    };
    state.shownGroups = PAGE_GROUPS;

    state.running = false;
    state.controller = null;
    setRunningUi(false);

    resetRefine();
    renderAll();
    reportOutcome({ fatal, failures, truncatedQueries, total: items.length, newCount: newKeys.size, durationMs, dropped });

    if (items.length || requested.length) {
        store.addHistory({
            signature: sig, query: paramsFromModel(m).toString(), summary: state.lastRun.summary,
            items, requested, newKeys: [...newKeys], durationMs, generatedAt: generatedAt.toISOString()
        }).then(renderHistory).catch(() => {});
    }
    if (fromSaved) store.touchSearch(fromSaved).catch(() => {});
}

function rangeDays(m) {
    return daysBetween(m.startDate, m.endDate);
}

function setRunningUi(running) {
    $('progress').hidden = !running;
    $('submitBtn').disabled = running;
    $('submitBtn').innerHTML = running ? `<span class="spinner" aria-hidden="true"></span> Consultando...` : `${icon('search')} Consultar`;
    $('results').setAttribute('aria-busy', String(running));
    if (running) {
        $('progressBar').value = 0;
        $('progressDetail').textContent = '';
        $('progress').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
}

function updateProgress(done, total, label, started) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    $('progressBar').value = pct;
    const elapsed = performance.now() - started;
    let eta = '';
    if (done > 0 && total > done) eta = ` Tempo restante estimado: ${formatDuration((elapsed / done) * (total - done))}.`;
    else if (done === 0 && total > 3) eta = ` Estimativa: cerca de ${formatDuration(total * 1300)}.`;
    $('progressText').textContent = total > 1 ? `${label} (${done + 1} de ${total}).${eta}` : `${label}...`;
}

const WAIT_TEXT = {
    rate_limited: 'A API do CNJ pediu uma pausa por excesso de consultas. Retomando automaticamente em',
    cooldown: 'Respeitando a pausa pedida pela API. Retomando em',
    server_error: 'O servidor do DJEN respondeu com erro. Nova tentativa em',
    timeout: 'A API demorou a responder. Nova tentativa em',
    network: 'Falha de conexão. Nova tentativa em'
};

function showWait(reason, remainingMs, done, total) {
    if (!WAIT_TEXT[reason]) return;
    if (remainingMs <= 0) { $('progressDetail').textContent = ''; return; }
    const secs = Math.ceil(remainingMs / 1000);
    // The detail line updates every second (not a live region); the live
    // status line is refreshed only every 10 s so screen readers are not flooded.
    $('progressDetail').textContent = `${WAIT_TEXT[reason]} ${secs} s. Isso evita que seu acesso seja bloqueado.`;
    if (secs % 10 === 0) {
        $('progressText').textContent = `Aguardando a API (${done + 1} de ${total}): cerca de ${secs} s.`;
    }
}

function announce(text) {
    $('progressText').textContent = text;
}

function reportOutcome({ fatal, failures, truncatedQueries, total, newCount, durationMs, dropped }) {
    const box = $('errorBox');
    const parts = [];
    if (fatal && fatal.code !== 'aborted') {
        parts.push(errorBlock(fatal, failures.length > 0 || total > 0));
    } else if (failures.length) {
        const sample = failures[0].error;
        parts.push(`<p><strong>${pluralize(failures.length, 'consulta falhou', 'consultas falharam')}.</strong> ${escapeHtml(sample.userMessage)}</p>${sample.hint ? `<p>${escapeHtml(sample.hint)}</p>` : ''}`);
    }
    if (truncatedQueries) {
        parts.push(`<p><strong>Resultados incompletos.</strong> A busca encontrou mais comunicações do que a ferramenta baixa de uma vez (${(client.limits.maxPages * client.pageSize).toLocaleString('pt-BR')} por consulta). Reduza o período ou informe o tribunal.</p>`);
    }
    const retryable = state.lastRun?.requested?.some((r) => r.error);
    if (parts.length) {
        box.innerHTML = `${icon('alert')}<div>${parts.join('')}${retryable ? `<button type="button" class="btn btn-small btn-secondary" id="retryFailedBtn">${icon('refresh')} Tentar de novo os que falharam</button>` : ''}</div>`;
        box.hidden = false;
        $('retryFailedBtn')?.addEventListener('click', retryFailed);
        box.focus();
    }

    if (fatal?.code === 'aborted') {
        toast(`Consulta interrompida. ${pluralize(total, 'comunicação obtida', 'comunicações obtidas')} até aqui.`, 'info');
    } else if (!parts.length) {
        const msg = total
            ? `Consulta concluída em ${formatDuration(durationMs)}: ${pluralize(total, 'comunicação', 'comunicações')}${newCount ? `, ${newCount} nova(s)` : ''}.`
            : 'Consulta concluída. Nenhuma comunicação no período.';
        toast(msg, 'success');
        if (dropped) toast(`${dropped} resultado(s) que não correspondiam ao filtro foram descartados.`, 'info');
        // On phones the results sit below the form: move focus (and the view) there.
        $('resultsTitle').focus();
    }
}

function errorBlock(err, hasPartial) {
    return `<p><strong>${escapeHtml(err.userMessage)}</strong></p>
        ${err.hint ? `<p>${escapeHtml(err.hint)}</p>` : ''}
        ${hasPartial ? '<p>Os resultados obtidos antes da falha estão abaixo.</p>' : ''}
        ${err.code === 'geo_blocked' ? '<p><a href="contato.html#erro-403">Entenda o erro 403</a></p>' : ''}`;
}

async function retryFailed() {
    const failed = (state.lastRun?.requested || []).filter((r) => r.error).map((r) => r.masked);
    if (!failed.length) return;
    const m = { ...state.lastRun.model, mode: 'processo', processText: failed.join('\n') };
    writeForm(m);
    toast(`Consultando novamente ${pluralize(failed.length, 'processo', 'processos')}.`, 'info');
    await runSearch();
}

/* ================================================================== */
/* Rendering                                                           */
/* ================================================================== */

function currentRefine() {
    return {
        text: $('refineText').value.trim(),
        tribunal: $('refineTribunal').value,
        tipo: $('refineTipo').value,
        orgao: $('refineOrgao').value,
        onlyNew: $('refineNew').checked,
        newKeys: state.lastRun?.newKeys
    };
}

function resetRefine() {
    $('refineText').value = '';
    $('refineNew').checked = false;
    const f = facets(state.lastRun?.items || []);
    fillSelect($('refineTribunal'), f.tribunal);
    fillSelect($('refineTipo'), f.tipo);
    fillSelect($('refineOrgao'), f.orgao);
    $('refineNew').closest('.check').hidden = !(state.lastRun?.newKeys?.size);
}

function fillSelect(select, entries) {
    select.innerHTML = '<option value="">Todos</option>';
    for (const [value, n] of entries) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = `${value} (${n})`;
        select.append(o);
    }
    select.disabled = entries.length < 2;
}

function visibleGroups() {
    const run = state.lastRun;
    if (!run) return [];
    const r = currentRefine();
    const items = run.items.filter((it) => matchesFilters(it, r));
    const isRefined = Boolean(r.text || r.tribunal || r.tipo || r.orgao || r.onlyNew);
    // Requested processes without results only appear when no refinement is active.
    return groupByProcess(items, isRefined ? [] : run.requested);
}

function renderAll() {
    const run = state.lastRun;
    const results = $('results');
    if (!run) return;

    const groups = visibleGroups();
    const withItems = groups.filter((g) => g.items.length);
    const empty = groups.filter((g) => !g.items.length && !g.error);
    const failed = groups.filter((g) => !g.items.length && g.error);
    const shownItems = withItems.reduce((s, g) => s + g.items.length, 0);

    $('stats').hidden = false;
    $('statProcesses').textContent = new Set(run.items.map((i) => i.processDigits)).size.toLocaleString('pt-BR');
    $('statItems').textContent = run.items.length.toLocaleString('pt-BR');
    $('statNew').textContent = run.newKeys.size.toLocaleString('pt-BR');
    $('statNew').closest('.stat').hidden = !run.newKeys.size;
    $('statTime').textContent = formatDuration(run.durationMs);

    $('refine').hidden = run.items.length < 2;
    $('refineCount').textContent = run.items.length
        ? `Mostrando ${pluralize(shownItems, 'comunicação', 'comunicações')} de ${run.items.length.toLocaleString('pt-BR')}.`
        : '';

    $('exportBtn').disabled = !run.items.length && !run.requested.length;
    $('shareBtn').disabled = false;
    $('resultsTitle').textContent = `Resultados: ${run.summary}`;
    $('resultsTitle').tabIndex = -1;

    results.innerHTML = '';
    if (!run.items.length && !run.requested.length) {
        results.innerHTML = `<div class="empty-state">${icon('search', 'empty-icon')}<h2>Nenhuma comunicação encontrada</h2>
            <p>Não há publicações para <strong>${escapeHtml(run.summary)}</strong>.</p>
            <ul class="tips"><li>Amplie o período (as publicações podem levar um dia útil para aparecer).</li>
            <li>Confira a sigla do tribunal ou remova esse filtro.</li>
            ${run.model.mode === 'oab' && !run.model.oabVariants ? '<li>Marque <strong>Incluir variações do número</strong> da OAB.</li>' : ''}
            ${run.model.mode === 'nome' ? '<li>Tente uma parte do nome, sem abreviações.</li>' : ''}</ul></div>`;
        return;
    }
    if (!withItems.length && (currentRefine().text || currentRefine().tribunal || currentRefine().tipo || currentRefine().orgao || currentRefine().onlyNew)) {
        results.innerHTML = `<div class="empty-state"><h2>Nada corresponde aos filtros</h2><p>Limpe a busca nos resultados ou escolha “Todos” nos filtros.</p></div>`;
        return;
    }

    const frag = document.createDocumentFragment();
    for (const g of withItems.slice(0, state.shownGroups)) frag.append(processCard(g));
    results.append(frag);

    if (withItems.length > state.shownGroups) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn btn-secondary btn-block load-more';
        more.textContent = `Mostrar mais processos (${withItems.length - state.shownGroups} restantes)`;
        more.addEventListener('click', () => {
            const firstNew = state.shownGroups;
            state.shownGroups += PAGE_GROUPS;
            renderAll();
            $('results').querySelectorAll('.process-card')[firstNew]?.querySelector('h2')?.focus();
        });
        results.append(more);
    }

    if (failed.length) results.append(compactList('failed', 'Não foi possível consultar', failed));
    if (empty.length) results.append(compactList('empty', 'Sem comunicações no período', empty));

    highlight(results, currentRefine().text);
    fillPrintMeta();
}

function processCard(g) {
    const art = document.createElement('article');
    art.className = 'process-card';
    const headingId = `p-${g.processDigits || Math.random().toString(36).slice(2)}`;
    art.setAttribute('aria-labelledby', headingId);
    const newCount = g.items.filter((it) => state.lastRun.newKeys.has(it.key)).length;
    art.innerHTML = `
        <header class="process-head">
            <h2 id="${headingId}" class="process-number" tabindex="-1">${escapeHtml(g.processNumber)}</h2>
            <span class="badge">${pluralize(g.items.length, 'comunicação', 'comunicações')}</span>
            ${newCount ? `<span class="badge badge-new">${newCount} nova${newCount > 1 ? 's' : ''}</span>` : ''}
            <div class="process-actions">
                <button type="button" class="icon-btn" data-act="copy-number" title="Copiar número">${icon('copy')}<span class="visually-hidden">Copiar número do processo ${escapeHtml(g.processNumber)}</span></button>
                <button type="button" class="icon-btn" data-act="pdf-process" title="Baixar PDF deste processo">${icon('download')}<span class="visually-hidden">Baixar PDF do processo ${escapeHtml(g.processNumber)}</span></button>
            </div>
        </header>`;
    art.querySelector('[data-act="copy-number"]').addEventListener('click', () => copyText(g.processNumber, 'Número copiado.'));
    art.querySelector('[data-act="pdf-process"]').addEventListener('click', () => exportPdf([g], g.processDigits));

    const list = document.createElement('ol');
    list.className = 'comm-list';
    g.items.forEach((it) => list.append(commItem(it)));
    art.append(list);
    return art;
}

function commItem(it) {
    const li = document.createElement('li');
    li.className = 'comm';
    const isNew = state.lastRun.newKeys.has(it.key);
    const cancelled = Boolean(it.cancelReason);
    const textId = `t-${cssId(it.key)}`;
    li.innerHTML = `
        <div class="comm-head">
            <h3 class="comm-title">
                <span class="tag ${tagClass(it.tipo)}">${escapeHtml(it.tipo || 'Comunicação')}</span>
                ${it.tipoDocumento ? `<span class="comm-doc">${escapeHtml(it.tipoDocumento)}</span>` : ''}
                ${isNew ? '<span class="badge badge-new">Nova</span>' : ''}
                ${cancelled ? '<span class="badge badge-cancel">Cancelada</span>' : ''}
            </h3>
            <p class="comm-meta">
                ${it.date ? `<span>${icon('calendar', 'icon-sm')} Disponibilizada em <time>${escapeHtml(it.date)}</time></span>` : ''}
                ${it.tribunal ? `<span>${icon('building', 'icon-sm')} ${escapeHtml(it.tribunal)}</span>` : ''}
            </p>
        </div>
        <dl class="comm-info">
            ${row('Órgão', it.orgao)}${row('Classe', it.classe)}${row('Meio', it.meio)}
            ${cancelled ? row('Motivo do cancelamento', it.cancelReason) : ''}
        </dl>
        ${it.destinatarios.length ? `<div class="people"><p class="people-title">Destinatários</p><ul>${it.destinatarios.map((d) => `<li>${escapeHtml(d.nome)}${d.polo ? ` <span class="muted">(${escapeHtml(d.polo)})</span>` : ''}</li>`).join('')}</ul></div>` : ''}
        ${it.advogados.length ? `<div class="people"><p class="people-title">Advogados</p><ul>${it.advogados.map((a) => `<li>${escapeHtml(a.nome)}${a.oab ? ` <span class="muted">OAB ${escapeHtml(a.oab)}/${escapeHtml(a.uf)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
        ${it.html ? `<div class="comm-text-wrap"><div class="comm-text is-clamped" id="${textId}"></div>
            <button type="button" class="btn btn-small btn-ghost" data-act="expand" aria-expanded="false" aria-controls="${textId}">Mostrar texto completo</button></div>`
        : '<p class="muted">Texto não disponível na API. Use o link do documento.</p>'}
        <div class="comm-actions">
            ${it.link ? `<a class="btn btn-small btn-secondary" href="${escapeHtml(it.link)}" target="_blank" rel="noopener noreferrer">${icon('external')} Documento<span class="visually-hidden"> no site do tribunal (abre em nova janela)</span></a>` : ''}
            ${it.certidaoUrl ? `<a class="btn btn-small btn-secondary" href="${escapeHtml(it.certidaoUrl)}" target="_blank" rel="noopener noreferrer">${icon('file')} Certidão<span class="visually-hidden"> de publicação em PDF (abre em nova janela)</span></a>` : ''}
            <button type="button" class="btn btn-small btn-secondary" data-act="copy">${icon('copy')} Copiar</button>
            <button type="button" class="btn btn-small btn-secondary" data-act="pdf">${icon('download')} PDF</button>
        </div>`;

    if (it.html) {
        const textEl = li.querySelector('.comm-text');
        textEl.append(sanitizeToFragment(it.html));
        const btn = li.querySelector('[data-act="expand"]');
        btn.addEventListener('click', () => {
            const open = btn.getAttribute('aria-expanded') !== 'true';
            btn.setAttribute('aria-expanded', String(open));
            textEl.classList.toggle('is-clamped', !open);
            btn.textContent = open ? 'Mostrar menos' : 'Mostrar texto completo';
        });
        // Hide the toggle when the text is short.
        requestAnimationFrame(() => {
            if (textEl.scrollHeight <= textEl.clientHeight + 4) { btn.hidden = true; textEl.classList.remove('is-clamped'); }
        });
    }
    li.querySelector('[data-act="copy"]').addEventListener('click', () => copyText(itemToText(it), 'Comunicação copiada.'));
    li.querySelector('[data-act="pdf"]').addEventListener('click', () => {
        const g = { processDigits: it.processDigits, processNumber: it.processNumber, items: [it] };
        exportPdf([g], `${it.processDigits}-${(it.dateKey || '').slice(0, 8)}`);
    });
    return li;
}

function compactList(kind, title, groups) {
    const sec = document.createElement('section');
    sec.className = `compact compact-${kind}`;
    const id = `compact-${kind}`;
    sec.setAttribute('aria-labelledby', id);
    sec.innerHTML = `<h2 id="${id}">${kind === 'failed' ? icon('alert') : icon('info')} ${title} (${groups.length})</h2><ul></ul>`;
    const ul = sec.querySelector('ul');
    for (const g of groups) {
        const li = document.createElement('li');
        li.innerHTML = `<span class="mono">${escapeHtml(g.processNumber)}</span>${g.error ? ` <span class="muted">${escapeHtml(g.error)}</span>` : ''}`;
        ul.append(li);
    }
    if (kind === 'empty') {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-small btn-ghost';
        b.innerHTML = `${icon('copy')} Copiar lista`;
        b.addEventListener('click', () => copyText(groups.map((g) => g.processNumber).join('\n'), 'Lista copiada.'));
        sec.append(b);
    }
    return sec;
}

function row(label, value) {
    return value ? `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>` : '';
}

function tagClass(tipo) {
    const t = (tipo || '').toLowerCase();
    if (t.includes('intima')) return 'tag-intimacao';
    if (t.includes('cita')) return 'tag-citacao';
    if (t.includes('edital')) return 'tag-edital';
    if (t.includes('distribui')) return 'tag-lista';
    return 'tag-outro';
}

function cssId(s) {
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
}

/** Wraps matches in <mark> by walking text nodes (never touches markup). */
function highlight(root, term) {
    if (!term || term.length < 2) return;
    const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement.closest('button, .visually-hidden, mark, select, option') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    const nodes = [];
    while (walker.nextNode()) if (re.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
    for (const node of nodes) {
        const frag = document.createDocumentFragment();
        let last = 0;
        const text = node.nodeValue;
        text.replace(re, (m, idx) => {
            frag.append(text.slice(last, idx));
            const mark = document.createElement('mark');
            mark.textContent = m;
            frag.append(mark);
            last = idx + m.length;
            return m;
        });
        frag.append(text.slice(last));
        node.replaceWith(frag);
    }
}

function fillPrintMeta() {
    const run = state.lastRun;
    $('printMeta').innerHTML = `<p><strong>DJEN Consultor</strong>: ${escapeHtml(run.summary)}</p>
        <p>Gerado em ${escapeHtml(formatDateTimeBR(run.generatedAt))}. Consulta: ${escapeHtml(run.url)}</p>
        <p>Documento informativo. Não substitui a certidão oficial de publicação (comunica.pje.jus.br).</p>`;
}

function hide(el) { el.hidden = true; el.innerHTML = ''; }

/* ================================================================== */
/* Export / share                                                      */
/* ================================================================== */

function exportMeta() {
    const run = state.lastRun;
    const r = currentRefine();
    const refined = [r.text && `texto "${r.text}"`, r.tribunal, r.tipo, r.orgao, r.onlyNew && 'somente novas'].filter(Boolean);
    return {
        searchUrl: run.url,
        summary: run.summary + (refined.length ? `; refinado por ${refined.join(', ')}` : ''),
        generatedAt: new Date()
    };
}

async function exportPdf(groups, suffix = '') {
    toast('Gerando PDF...', 'info', { timeout: 2500 });
    try {
        const blob = await buildPdf(groups, exportMeta());
        download(blob, fileName('pdf', suffix), 'application/pdf');
    } catch (err) {
        toast(err.message || 'Não foi possível gerar o PDF.', 'error');
    }
}

async function openExport() {
    const groups = visibleGroups();
    const n = groups.reduce((s, g) => s + g.items.length, 0);
    const body = document.createElement('div');
    body.innerHTML = `<p>Serão exportadas as <strong>${pluralize(n, 'comunicação visível', 'comunicações visíveis')}</strong> (respeitando os filtros aplicados). Todos os formatos incluem data de geração e o link desta consulta.</p>
        <div class="export-grid">
            <button type="button" class="export-option" data-fmt="pdf">${icon('file')}<span><strong>PDF</strong><small>Para ler, imprimir ou arquivar</small></span></button>
            <button type="button" class="export-option" data-fmt="csv">${icon('table')}<span><strong>Planilha (CSV)</strong><small>Abre no Excel, LibreOffice e Google Planilhas</small></span></button>
            <button type="button" class="export-option" data-fmt="json">${icon('braces')}<span><strong>JSON</strong><small>Para integrar com outros sistemas</small></span></button>
            <button type="button" class="export-option" data-fmt="print">${icon('printer')}<span><strong>Imprimir</strong><small>Usa a impressão do navegador</small></span></button>
        </div>`;
    const pending = openDialog({ title: 'Exportar resultados', body, actions: [{ label: 'Fechar', value: null }] });
    body.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-fmt]');
        if (!btn) return;
        body.closest('dialog').close();
        const meta = exportMeta();
        if (btn.dataset.fmt === 'csv') { download(buildCsv(groups, meta), fileName('csv'), 'text/csv;charset=utf-8'); toast('Planilha exportada.'); }
        if (btn.dataset.fmt === 'json') { download(buildJson(groups, meta), fileName('json'), 'application/json'); toast('Arquivo JSON exportado.'); }
        if (btn.dataset.fmt === 'pdf') await exportPdf(groups);
        if (btn.dataset.fmt === 'print') printResults();
    });
    await pending;
}

function printResults() {
    // Expand every clamped text so the printout is complete.
    for (const el of document.querySelectorAll('.comm-text.is-clamped')) el.classList.remove('is-clamped');
    window.print();
}

/* ================================================================== */
/* Saved searches and history                                          */
/* ================================================================== */

async function renderSaved() {
    const list = $('savedList');
    const items = await store.listSearches().catch(() => []);
    list.innerHTML = items.length ? '' : '<li class="muted empty-line">Nenhuma busca salva.</li>';
    for (const s of items) {
        const li = document.createElement('li');
        li.className = 'saved-item';
        li.innerHTML = `<div class="saved-text"><span class="saved-name"></span><span class="saved-sub"></span></div>
            <div class="saved-actions">
                <button type="button" class="icon-btn" data-act="run" title="Consultar">${icon('play')}<span class="visually-hidden">Consultar busca salva</span></button>
                <button type="button" class="icon-btn" data-act="share" title="Compartilhar">${icon('share')}<span class="visually-hidden">Compartilhar</span></button>
                <button type="button" class="icon-btn" data-act="delete" title="Excluir">${icon('trash')}<span class="visually-hidden">Excluir</span></button>
            </div>`;
        li.querySelector('.saved-name').textContent = s.name;
        li.querySelector('.saved-sub').textContent = summarize(modelFromParams(new URLSearchParams(s.query)));
        for (const b of li.querySelectorAll('.visually-hidden')) b.textContent += ` "${s.name}"`;
        li.querySelector('[data-act="run"]').addEventListener('click', () => {
            const m = modelFromParams(new URLSearchParams(s.query));
            // Saved searches keep their relative window: re-anchor the period to today.
            const span = rangeDays(m);
            m.endDate = todayBR();
            m.startDate = addDays(m.endDate, -Math.max(0, span));
            writeForm(m);
            runSearch({ fromSaved: s.id });
        });
        li.querySelector('[data-act="share"]').addEventListener('click', () => shareLink({
            title: `Busca DJEN: ${s.name}`, text: 'Busca de comunicações no DJEN Consultor',
            url: `${location.origin}${location.pathname}?${s.query}`
        }));
        li.querySelector('[data-act="delete"]').addEventListener('click', async () => {
            if (!(await confirmDialog('Excluir busca salva', `Excluir "${s.name}"?`, 'Excluir'))) return;
            await store.remove('searches', s.id);
            renderSaved();
            toast('Busca excluída.');
        });
        list.append(li);
    }
}

async function saveCurrent() {
    const m = readForm();
    const { errors } = validateModel(m);
    if (errors.length) { setFieldErrors(errors); return; }
    const name = await openDialog({
        title: 'Salvar busca',
        body: 'O período será sempre recalculado a partir do dia em que você rodar a busca (por exemplo, "últimos 7 dias").',
        input: { label: 'Nome da busca', value: summarize(m, validateModel(m).processes).slice(0, 80) },
        actions: [{ label: 'Cancelar', value: null }, { label: 'Salvar', value: true, primary: true }]
    });
    if (!name) return;
    await store.saveSearch(name, paramsFromModel(m).toString());
    renderSaved();
    toast('Busca salva neste aparelho.');
}

async function renderHistory() {
    const list = $('historyList');
    const items = await store.listHistory().catch(() => []);
    list.innerHTML = items.length ? '' : '<li class="muted empty-line">Nenhuma consulta ainda.</li>';
    for (const h of items) {
        const li = document.createElement('li');
        li.className = 'saved-item';
        li.innerHTML = `<div class="saved-text"><span class="saved-name"></span><span class="saved-sub"></span></div>
            <div class="saved-actions"><button type="button" class="icon-btn" title="Abrir resultado guardado">${icon('history')}<span class="visually-hidden">Abrir resultado guardado</span></button></div>`;
        li.querySelector('.saved-name').textContent = h.summary;
        li.querySelector('.saved-sub').textContent = `${formatDateTimeBR(new Date(h.createdAt))} · ${pluralize(h.items.length, 'comunicação', 'comunicações')}`;
        li.querySelector('button').addEventListener('click', () => openHistory(h));
        list.append(li);
    }
}

function openHistory(h) {
    const m = modelFromParams(new URLSearchParams(h.query));
    writeForm(m);
    state.model = m;
    state.lastRun = {
        model: m, summary: h.summary, url: currentUrl(m), items: h.items, requested: h.requested || [],
        newKeys: new Set(h.newKeys || []), durationMs: h.durationMs, generatedAt: new Date(h.generatedAt || h.createdAt),
        partial: false, truncatedQueries: 0, dropped: 0
    };
    state.shownGroups = PAGE_GROUPS;
    hide($('errorBox'));
    resetRefine();
    renderAll();
    toast(`Exibindo resultado guardado de ${formatDateTimeBR(new Date(h.createdAt))}. Consulte de novo para atualizar.`, 'info', { timeout: 7000 });
    $('resultsTitle').focus();
}

/* ================================================================== */
/* Wiring                                                              */
/* ================================================================== */

function bind() {
    $('searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
    for (const r of document.querySelectorAll('input[name="mode"]')) r.addEventListener('change', () => { syncModePanels(); setFieldErrors([]); setWarnings([]); });
    $('processText').addEventListener('input', debounce(updateProcessCounter, 150));
    $('startDate').addEventListener('change', highlightPreset);
    $('endDate').addEventListener('change', highlightPreset);
    $('tribunal').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/\s/g, ''); });
    $('numeroOab').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/[^\d]/g, ''); });

    for (const chip of document.querySelectorAll('[data-preset]')) {
        chip.addEventListener('click', () => {
            const p = datePreset(chip.dataset.preset);
            $('startDate').value = p.startDate;
            $('endDate').value = p.endDate;
            highlightPreset();
        });
    }
    $('resetBtn').addEventListener('click', () => {
        writeForm({ ...emptyModel(), mode: readForm().mode });
        setFieldErrors([]);
        setWarnings([]);
        toast('Campos limpos.', 'info');
    });
    $('cancelBtn').addEventListener('click', () => state.controller?.abort());
    $('runFromLinkBtn').addEventListener('click', () => runSearch());
    $('exportBtn').addEventListener('click', openExport);
    $('shareBtn').addEventListener('click', () => shareLink({
        title: 'Busca no DJEN Consultor', text: state.lastRun?.summary || 'Busca de comunicações no DJEN',
        url: currentUrl(readForm())
    }));
    $('saveSearchBtn').addEventListener('click', saveCurrent);
    $('wipeBtn').addEventListener('click', async () => {
        const ok = await confirmDialog('Apagar dados deste aparelho',
            'Isso remove buscas salvas, histórico de consultas e o registro de comunicações já vistas. Não afeta nada fora deste navegador.', 'Apagar tudo');
        if (!ok) return;
        await store.wipeAll();
        renderSaved();
        renderHistory();
        toast('Dados locais apagados.');
    });

    const rerender = () => { state.shownGroups = PAGE_GROUPS; renderAll(); };
    $('refineText').addEventListener('input', debounce(rerender, 250));
    for (const id of ['refineTribunal', 'refineTipo', 'refineOrgao', 'refineNew']) $(id).addEventListener('change', rerender);

    window.addEventListener('beforeunload', (e) => {
        if (state.running) { e.preventDefault(); e.returnValue = ''; }
    });
}

async function init() {
    bind();
    const params = new URLSearchParams(location.search);
    const m = hasSearchParams(params) ? modelFromParams(params) : emptyModel();
    writeForm(m);
    state.model = m;

    const migrated = await store.migrateLegacy();
    if (migrated) toast(`${migrated} busca(s) salva(s) da versão anterior foram importadas.`, 'info');
    if (!(await store.isPersistent())) {
        toast('Este navegador não permite guardar dados (modo privativo?). Buscas salvas e histórico valem só até fechar a aba.', 'warning', { timeout: 9000 });
    }
    renderSaved();
    renderHistory();

    if (hasSearchParams(params)) {
        if (params.get('executar') === '1') {
            history.replaceState(null, '', `?${paramsFromModel(m).toString()}`);
            runSearch();
        } else {
            $('linkNotice').hidden = false;
        }
    }
}

init();
