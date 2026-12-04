/**
 * Normalisation, grouping and client-side filtering of API items.
 * The API mixes snake_case and camelCase and is not versioned, so every
 * field is read defensively.
 */

import { formatCnj, normalizeText, onlyDigits, dateSortKey, formatDateBR } from './utils.js';
import { htmlToText } from './sanitize.js';
import { CERTIDAO_URL } from './api.js';

const NO_TEXT = 'Não foi possível extrair conteúdo do documento';

function pick(obj, ...keys) {
    for (const k of keys) {
        const v = obj?.[k];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
}

/** Turns a raw API item into the shape used by the UI and exports. */
export function normalizeItem(raw) {
    const digits = onlyDigits(pick(raw, 'numero_processo', 'numeroProcesso', 'numeroprocessocommascara'));
    const masked = pick(raw, 'numeroprocessocommascara') || formatCnj(digits) || 'Sem número';
    const html = pick(raw, 'texto');
    const text = html && html !== NO_TEXT ? htmlToText(html) : '';
    const date = pick(raw, 'data_disponibilizacao', 'datadisponibilizacao', 'dataDisponibilizacao');
    const hash = pick(raw, 'hash');

    const advogados = (Array.isArray(raw?.destinatarioadvogados) ? raw.destinatarioadvogados : [])
        .map((a) => a?.advogado || a)
        .filter(Boolean)
        .map((a) => ({
            nome: String(a.nome || '').trim(),
            oab: String(a.numero_oab || a.numeroOab || '').trim(),
            uf: String(a.uf_oab || a.ufOab || '').trim().toUpperCase()
        }));

    const destinatarios = (Array.isArray(raw?.destinatarios) ? raw.destinatarios : [])
        .filter(Boolean)
        .map((d) => ({ nome: String(d.nome || '').trim(), polo: polo(d.polo) }));

    const item = {
        key: String(pick(raw, 'id') || hash || `${digits}|${date}|${text.slice(0, 64)}`),
        id: pick(raw, 'id'),
        hash,
        processDigits: digits,
        processNumber: masked,
        date: formatDateBR(date),
        dateKey: dateSortKey(date),
        tribunal: String(pick(raw, 'siglaTribunal')).toUpperCase(),
        orgao: String(pick(raw, 'nomeOrgao')).trim(),
        tipo: String(pick(raw, 'tipoComunicacao')).trim(),
        tipoDocumento: String(pick(raw, 'tipoDocumento')).trim(),
        classe: String(pick(raw, 'nomeClasse')).trim(),
        meio: String(pick(raw, 'meiocompleto', 'meio')).trim(),
        numeroComunicacao: pick(raw, 'numeroComunicacao'),
        status: String(pick(raw, 'status')).trim(),
        cancelReason: String(pick(raw, 'motivo_cancelamento')).trim(),
        link: safeUrl(pick(raw, 'link')),
        certidaoUrl: hash ? CERTIDAO_URL(hash) : '',
        html: html && html !== NO_TEXT ? String(html) : '',
        text,
        destinatarios,
        advogados
    };
    item.searchBlob = normalizeText([
        item.processNumber, item.processDigits, item.tribunal, item.orgao, item.tipo, item.tipoDocumento,
        item.classe, item.meio, item.text,
        ...destinatarios.map((d) => d.nome),
        ...advogados.map((a) => `${a.nome} ${a.oab} ${a.uf}`)
    ].join(' '));
    return item;
}

function polo(value) {
    const v = String(value || '').trim().toUpperCase();
    if (v === 'A') return 'Polo ativo';
    if (v === 'P') return 'Polo passivo';
    return String(value || '').trim();
}

function safeUrl(value) {
    if (!value) return '';
    try {
        const u = new URL(String(value));
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
    } catch {
        return '';
    }
}

/**
 * Client-side refinements. They run on every search because the API
 * either does not support these fields or ignores them silently when
 * combined with numeroProcesso.
 */
export function matchesFilters(item, f) {
    if (f.tribunal && item.tribunal !== f.tribunal.toUpperCase()) return false;
    if (f.tipo && normalizeText(item.tipo) !== normalizeText(f.tipo)) return false;
    if (f.orgao && !normalizeText(item.orgao).includes(normalizeText(f.orgao))) return false;
    if (f.nomeParte) {
        const needle = normalizeText(f.nomeParte);
        const inParties = item.destinatarios.some((d) => normalizeText(d.nome).includes(needle));
        if (!inParties && !normalizeText(item.text).includes(needle)) return false;
    }
    if (f.nomeAdvogado) {
        const needle = normalizeText(f.nomeAdvogado);
        const inLawyers = item.advogados.some((a) => normalizeText(a.nome).includes(needle));
        if (!inLawyers && !normalizeText(item.text).includes(needle)) return false;
    }
    if (f.numeroOab) {
        const oab = onlyDigits(f.numeroOab).replace(/^0+/, '');
        const uf = (f.ufOab || '').toUpperCase();
        // Items without a lawyer list are kept: the API already matched them by OAB.
        if (item.advogados.length) {
            const hit = item.advogados.some((a) => onlyDigits(a.oab).replace(/^0+/, '') === oab && (!uf || !a.uf || a.uf === uf));
            if (!hit) return false;
        }
    }
    if (f.text && !item.searchBlob.includes(normalizeText(f.text))) return false;
    if (f.onlyNew && !f.newKeys?.has(item.key)) return false;
    return true;
}

/** Groups by process, newest communication first, processes sorted by latest date. */
export function groupByProcess(items, requested = []) {
    const map = new Map();
    for (const p of requested) {
        map.set(p.digits, { processDigits: p.digits, processNumber: p.masked, items: [], error: p.error || null, requested: true });
    }
    for (const item of items) {
        const k = item.processDigits || item.processNumber;
        if (!map.has(k)) map.set(k, { processDigits: item.processDigits, processNumber: item.processNumber, items: [], error: null, requested: false });
        map.get(k).items.push(item);
    }
    const groups = [...map.values()];
    for (const g of groups) g.items.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    return groups.sort((a, b) => {
        const da = a.items[0]?.dateKey || '';
        const db = b.items[0]?.dateKey || '';
        return db.localeCompare(da) || a.processNumber.localeCompare(b.processNumber);
    });
}

/** Distinct values (with counts) for the refinement selects. */
export function facets(items) {
    const count = (field) => {
        const m = new Map();
        for (const it of items) if (it[field]) m.set(it[field], (m.get(it[field]) || 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
    };
    return { tribunal: count('tribunal'), tipo: count('tipo'), orgao: count('orgao') };
}
