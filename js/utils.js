/**
 * Pure helpers shared by the app and the unit tests.
 * No DOM access here, so everything can run under Node.
 */

export const TIME_ZONE = 'America/Sao_Paulo';

/* ------------------------------------------------------------------ */
/* CNJ process numbers (Resolução CNJ 65/2008)                         */
/* NNNNNNN-DD.AAAA.J.TR.OOOO                                           */
/* ------------------------------------------------------------------ */

const PROCESS_RE = /(?<![\d])(\d{7})-?(\d{2})\.?(\d{4})\.?(\d)\.?(\d{2})\.?(\d{4})(?![\d])/g;

/** Remainder of a long decimal string divided by 97, without BigInt. */
function mod97(numeric) {
    let rest = 0;
    for (let i = 0; i < numeric.length; i += 7) {
        rest = Number(String(rest) + numeric.slice(i, i + 7)) % 97;
    }
    return rest;
}

/** Validates the two check digits of a 20-digit CNJ number. */
export function isValidCnj(digits) {
    if (!/^\d{20}$/.test(digits)) return false;
    const n = digits.slice(0, 7);
    const dd = digits.slice(7, 9);
    const rest = digits.slice(9);
    const expected = 98 - mod97(n + rest + '00');
    return Number(dd) === expected;
}

export function formatCnj(digits) {
    const d = String(digits).replace(/\D/g, '');
    if (d.length !== 20) return String(digits);
    return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16)}`;
}

/**
 * Extracts unique CNJ numbers from free text. Accepts masked
 * (0001234-56.2023.8.26.0100) and unmasked (20 digits) forms.
 * @returns {{digits: string, masked: string, valid: boolean}[]}
 */
export function extractProcessNumbers(text) {
    if (!text) return [];
    const seen = new Set();
    const out = [];
    for (const m of String(text).matchAll(PROCESS_RE)) {
        const digits = m.slice(1, 7).join('');
        if (seen.has(digits)) continue;
        seen.add(digits);
        out.push({ digits, masked: formatCnj(digits), valid: isValidCnj(digits) });
    }
    return out;
}

/* ------------------------------------------------------------------ */
/* Dates. The DJEN calendar follows Brasília time, not UTC.            */
/* ------------------------------------------------------------------ */

const isoFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
});

/** Today in Brasília as YYYY-MM-DD. */
export function todayBR(now = new Date()) {
    return isoFormatter.format(now);
}

export function isIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(iso, days) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

export function daysBetween(startIso, endIso) {
    const a = Date.parse(`${startIso}T00:00:00Z`);
    const b = Date.parse(`${endIso}T00:00:00Z`);
    return Math.round((b - a) / 86400000);
}

/** Accepts YYYY-MM-DD, YYYY-MM-DDTHH:mm..., or DD/MM/YYYY. Returns DD/MM/YYYY. */
export function formatDateBR(value) {
    if (!value) return '';
    const s = String(value);
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
    return s;
}

/** Sortable key (YYYYMMDD) from any of the formats above. */
export function dateSortKey(value) {
    if (!value) return '';
    const s = String(value);
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return iso[1] + iso[2] + iso[3];
    const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (br) return br[3] + br[2] + br[1];
    return s;
}

export function formatDateTimeBR(date = new Date()) {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'short'
    }).format(date);
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

/** Lowercase, accent-free, collapsed whitespace. Used for matching. */
export function normalizeText(value) {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function onlyDigits(value) {
    return String(value ?? '').replace(/\D/g, '');
}

export function pluralize(n, singular, plural) {
    return `${n.toLocaleString('pt-BR')} ${n === 1 ? singular : plural}`;
}

export function formatDuration(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    if (total < 60) return `${total} s`;
    const min = Math.floor(total / 60);
    const sec = total % 60;
    return sec ? `${min} min ${sec} s` : `${min} min`;
}

export function debounce(fn, wait = 200) {
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), wait);
    };
}

export const UF_LIST = [
    'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
    'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'
];
