/**
 * Client for the public DJEN "Comunica PJe" API.
 *
 *   GET https://comunicaapi.pje.jus.br/api/v1/comunicacao
 *
 * The API has no published rate-limit policy. What is known from field
 * reports (see docs/API.md):
 *   - limits are per IP; HTTP 429 means "wait about one minute";
 *   - bursts may also surface as HTTP 500/502/503;
 *   - requests from outside Brazil get HTTP 403 from CloudFront;
 *   - `itensPorPagina` above the accepted maximum returns `items: []`
 *     with `count` filled and no error.
 *
 * This module therefore:
 *   - serialises every request through one queue with a minimum gap;
 *   - honours Retry-After / X-RateLimit-* headers when CORS exposes them;
 *   - waits out 429s with a visible countdown and remembers the cooldown
 *     across reloads, so a refresh does not hammer the server;
 *   - retries 5xx and timeouts with backoff, never 4xx;
 *   - opens a circuit breaker after repeated failures;
 *   - paginates, detects the silent page-size failure and adapts.
 */

export const API_BASE_URL = 'https://comunicaapi.pje.jus.br/api/v1/comunicacao';
export const CERTIDAO_URL = (hash) => `${API_BASE_URL}/${encodeURIComponent(hash)}/certidao`;

export const LIMITS = Object.freeze({
    minGapMs: 1000,          // at most ~1 request per second from this tab
    slowGapMs: 2500,         // used when the server says few requests remain
    timeoutMs: 20000,
    retries5xx: 2,
    rateLimitWaitMs: 60000,  // default wait after a 429 without Retry-After
    max429PerQuery: 3,
    breakerThreshold: 3,     // consecutive network/5xx failures
    pageSizes: [100, 50, 5], // tried in order when the API silently returns []
    maxPages: 30,            // safety cap per query (3,000 items at 100/page)
    countCap: 10000          // the API does not seem to paginate past this
});

const COOLDOWN_KEY = 'djen.cooldownUntil';

/** Error carrying a user-facing explanation in Portuguese. */
export class DjenError extends Error {
    /**
     * @param {string} code machine code (geo_blocked, rate_limited, ...)
     * @param {string} userMessage short sentence shown to the user
     * @param {{status?: number, hint?: string, retryable?: boolean}} [extra]
     */
    constructor(code, userMessage, extra = {}) {
        super(userMessage);
        this.name = 'DjenError';
        this.code = code;
        this.userMessage = userMessage;
        this.status = extra.status;
        this.hint = extra.hint || '';
        this.retryable = Boolean(extra.retryable);
    }
}

export function explainStatus(status) {
    switch (true) {
        case status === 400:
        case status === 422:
            return new DjenError('bad_request', 'A API recusou os parâmetros da busca.', {
                status, hint: 'Confira datas, número de processo e OAB. Se o erro persistir, reduza o período.'
            });
        case status === 403:
            return new DjenError('geo_blocked', 'A API do DJEN recusou a conexão (erro 403).', {
                status,
                hint: 'O CNJ só aceita consultas feitas a partir de conexões no Brasil. Se você usa VPN, proxy ou está no exterior, desative-os e tente de novo.'
            });
        case status === 404:
            return new DjenError('not_found', 'O endereço da API não foi encontrado (erro 404).', {
                status, hint: 'O serviço pode ter mudado. Avise o mantenedor pela página de contato.'
            });
        case status === 429:
            return new DjenError('rate_limited', 'A API pediu uma pausa: muitas consultas em pouco tempo.', {
                status, retryable: true,
                hint: 'O limite é por conexão. A ferramenta espera automaticamente antes de continuar, para evitar bloqueio.'
            });
        case status >= 500:
            return new DjenError('server_error', `O servidor do DJEN está instável (erro ${status}).`, {
                status, retryable: true,
                hint: 'Isso costuma ser temporário. A ferramenta tenta de novo algumas vezes antes de desistir.'
            });
        default:
            return new DjenError('http_error', `Resposta inesperada da API (erro ${status}).`, { status });
    }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
});

function abortError() {
    return new DjenError('aborted', 'Consulta interrompida.');
}

function parseRetryAfter(value) {
    if (!value) return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function readStorage(key) {
    try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function writeStorage(key, value) {
    try {
        if (value === null) globalThis.localStorage?.removeItem(key);
        else globalThis.localStorage?.setItem(key, value);
    } catch { /* private mode: keep going without persistence */ }
}

export class DjenClient {
    /**
     * @param {object} [opts]
     * @param {typeof fetch} [opts.fetch]
     * @param {Partial<typeof LIMITS>} [opts.limits]
     * @param {(ms: number) => Promise<void>} [opts.sleep] injectable for tests
     * @param {() => number} [opts.now]
     */
    constructor(opts = {}) {
        this.fetch = opts.fetch || globalThis.fetch.bind(globalThis);
        this.limits = { ...LIMITS, ...(opts.limits || {}) };
        this.sleep = opts.sleep || sleep;
        this.now = opts.now || (() => Date.now());
        this.lastRequestAt = 0;
        this.gapMs = this.limits.minGapMs;
        this.consecutiveFailures = 0;
        this.pageSize = this.limits.pageSizes[0];
        this.requestCount = 0;
        this.queue = Promise.resolve();
    }

    /** Milliseconds left in a cooldown imposed by a previous 429 (persists across reloads). */
    cooldownRemaining() {
        const until = Number(readStorage(COOLDOWN_KEY) || 0);
        return Math.max(0, until - this.now());
    }

    setCooldown(ms) {
        writeStorage(COOLDOWN_KEY, String(this.now() + ms));
    }

    /**
     * Waits `ms`, reporting the countdown once per second.
     * @param {number} ms
     * @param {(info: object) => void} [onWait]
     * @param {AbortSignal} [signal]
     * @param {string} reason
     */
    async waitWithCountdown(ms, onWait, signal, reason) {
        let left = ms;
        while (left > 0) {
            onWait?.({ reason, remainingMs: left });
            const step = Math.min(1000, left);
            await this.sleep(step, signal);
            left -= step;
        }
        onWait?.({ reason, remainingMs: 0 });
    }

    /** Runs `task` after every previously queued request, keeping the minimum gap. */
    schedule(task) {
        const run = this.queue.then(task, task);
        this.queue = run.catch(() => {});
        return run;
    }

    /**
     * Single GET with throttling, retries and error translation.
     * @returns {Promise<{count: number, items: object[]}>}
     */
    request(params, { signal, onWait } = {}) {
        return this.schedule(async () => {
            let rateLimitHits = 0;
            let serverRetries = 0;

            for (;;) {
                if (signal?.aborted) throw abortError();

                const cooldown = this.cooldownRemaining();
                if (cooldown > 0) {
                    await this.waitWithCountdown(cooldown, onWait, signal, 'cooldown');
                }

                const elapsed = this.now() - this.lastRequestAt;
                if (elapsed < this.gapMs) await this.sleep(this.gapMs - elapsed, signal);

                const url = `${API_BASE_URL}?${new URLSearchParams(params).toString()}`;
                const timeoutCtrl = new AbortController();
                const timer = setTimeout(() => timeoutCtrl.abort(), this.limits.timeoutMs);
                const onAbort = () => timeoutCtrl.abort();
                signal?.addEventListener('abort', onAbort, { once: true });

                let response;
                this.lastRequestAt = this.now();
                this.requestCount += 1;
                try {
                    response = await this.fetch(url, {
                        headers: { Accept: 'application/json' },
                        signal: timeoutCtrl.signal,
                        credentials: 'omit',
                        referrerPolicy: 'no-referrer',
                        cache: 'no-store'
                    });
                } catch (err) {
                    if (signal?.aborted) throw abortError();
                    const timedOut = timeoutCtrl.signal.aborted;
                    this.registerFailure();
                    if (serverRetries < this.limits.retries5xx) {
                        serverRetries += 1;
                        await this.waitWithCountdown(2000 * serverRetries, onWait, signal, timedOut ? 'timeout' : 'network');
                        continue;
                    }
                    throw timedOut
                        ? new DjenError('timeout', 'A API demorou demais para responder.', {
                            retryable: true, hint: 'O serviço do CNJ pode estar sobrecarregado. Tente novamente em alguns minutos ou reduza o período.'
                        })
                        : new DjenError('network', 'Não foi possível conectar à API do DJEN.', {
                            retryable: true,
                            hint: globalThis.navigator?.onLine === false
                                ? 'Seu aparelho está sem internet. Conecte-se e tente de novo.'
                                : 'Verifique sua internet. Bloqueadores de anúncio, VPN ou redes corporativas também podem impedir o acesso.'
                        });
                } finally {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', onAbort);
                }

                this.adaptToHeaders(response.headers);

                if (response.status === 429) {
                    rateLimitHits += 1;
                    const wait = parseRetryAfter(response.headers.get('Retry-After')) ?? this.limits.rateLimitWaitMs;
                    this.setCooldown(wait);
                    this.gapMs = Math.max(this.gapMs, this.limits.slowGapMs);
                    if (rateLimitHits > this.limits.max429PerQuery) throw explainStatus(429);
                    await this.waitWithCountdown(wait, onWait, signal, 'rate_limited');
                    continue;
                }

                if (response.status >= 500) {
                    this.registerFailure();
                    if (serverRetries < this.limits.retries5xx) {
                        serverRetries += 1;
                        await this.waitWithCountdown(2000 * serverRetries, onWait, signal, 'server_error');
                        continue;
                    }
                    throw explainStatus(response.status);
                }

                if (!response.ok) throw explainStatus(response.status);

                let data;
                try {
                    data = await response.json();
                } catch {
                    throw new DjenError('bad_json', 'A API respondeu em um formato inesperado.', {
                        hint: 'Pode ser uma página de manutenção do CNJ. Tente mais tarde.'
                    });
                }
                this.consecutiveFailures = 0;
                const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
                const count = Number.isFinite(Number(data?.count)) ? Number(data.count) : items.length;
                return { count, items };
            }
        });
    }

    registerFailure() {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= this.limits.breakerThreshold) {
            this.consecutiveFailures = 0;
            throw new DjenError('breaker_open', 'A API falhou várias vezes seguidas e a consulta foi pausada.', {
                retryable: true,
                hint: 'Para não sobrecarregar o serviço do CNJ, aguarde alguns minutos antes de tentar de novo. Os resultados já obtidos foram mantidos.'
            });
        }
    }

    adaptToHeaders(headers) {
        const raw = headers.get('X-RateLimit-Remaining') ?? headers.get('RateLimit-Remaining');
        if (raw === null || raw === '') return;
        const remaining = Number(raw);
        if (Number.isFinite(remaining)) {
            this.gapMs = remaining <= 2 ? this.limits.slowGapMs : this.limits.minGapMs;
        }
    }

    /**
     * Fetches every page of a query, up to the safety cap.
     * @param {Record<string,string>} params query without pagina/itensPorPagina
     * @param {{signal?: AbortSignal, onWait?: Function, onPage?: Function}} [opts]
     * @returns {Promise<{count: number, items: object[], truncated: boolean}>}
     */
    async searchAll(params, opts = {}) {
        const items = [];
        const seen = new Set();
        let count = 0;
        let page = 1;

        while (page <= this.limits.maxPages) {
            let result = await this.request({ ...params, pagina: String(page), itensPorPagina: String(this.pageSize) }, opts);

            // Silent failure: count > 0 but no items on page 1 means the page size was refused.
            if (page === 1 && result.count > 0 && result.items.length === 0) {
                const sizes = this.limits.pageSizes;
                let idx = sizes.indexOf(this.pageSize);
                while (result.items.length === 0 && idx < sizes.length - 1) {
                    idx += 1;
                    this.pageSize = sizes[idx];
                    result = await this.request({ ...params, pagina: '1', itensPorPagina: String(this.pageSize) }, opts);
                }
            }

            count = Math.max(count, result.count);
            for (const item of result.items) {
                const key = item.id ?? item.hash ?? JSON.stringify(item);
                if (seen.has(key)) continue;
                seen.add(key);
                items.push(item);
            }
            opts.onPage?.({ page, fetched: items.length, count });

            if (result.items.length === 0 || items.length >= count || result.items.length < this.pageSize) break;
            page += 1;
        }

        const truncated = items.length < count;
        return { count, items, truncated };
    }
}

/** Builds API query params from the form model. Unknown or empty values are dropped. */
export function buildQuery(model) {
    const q = {
        dataDisponibilizacaoInicio: model.startDate,
        dataDisponibilizacaoFim: model.endDate
    };
    if (model.tribunal) q.siglaTribunal = model.tribunal.toUpperCase();
    if (model.meio) q.meio = model.meio;
    if (model.numeroOab) q.numeroOab = model.numeroOab;
    if (model.ufOab) q.ufOab = model.ufOab.toUpperCase();
    if (model.nomeParte) q.nomeParte = model.nomeParte;
    if (model.nomeAdvogado) q.nomeAdvogado = model.nomeAdvogado;
    if (model.numeroProcesso) q.numeroProcesso = model.numeroProcesso;
    return q;
}

/** Suffixes some courts append to OAB numbers (exact-match field on the API). */
export const OAB_SUFFIXES = ['', '-A', '-N', '-B', '-E', '-S', '-O'];
