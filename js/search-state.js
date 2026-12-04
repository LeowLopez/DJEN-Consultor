/**
 * Search model: URL <-> form state, validation and request planning.
 * Pure functions, covered by unit tests.
 */

import { extractProcessNumbers, isIsoDate, todayBR, addDays, daysBetween, formatDateBR, onlyDigits, UF_LIST } from './utils.js';
import { buildQuery, OAB_SUFFIXES } from './api.js';

export const MODES = ['processo', 'oab', 'nome'];
export const MAX_PROCESSES = 300;
export const MAX_RANGE_DAYS = 366;

/** Parameter names used in shareable URLs (short, readable). */
const P = {
    mode: 'modo', processes: 'processos', oab: 'oab', uf: 'uf', suffixes: 'variacoes',
    parte: 'parte', advogado: 'advogado', start: 'inicio', end: 'fim', tribunal: 'tribunal', meio: 'meio'
};

/** Old parameter names from the first version, still accepted when opening links. */
const LEGACY = {
    processNumbers: P.processes, startDate: P.start, endDate: P.end, filterTribunal: P.tribunal,
    filterNomeParte: P.parte, filterNomeAdvogado: P.advogado, filterNumeroOab: P.oab, filterUfOab: P.uf, filterMeio: P.meio
};

export function emptyModel(today = todayBR()) {
    return {
        mode: 'processo', processText: '', numeroOab: '', ufOab: '', oabVariants: false,
        nomeParte: '', nomeAdvogado: '', startDate: addDays(today, -6), endDate: today, tribunal: '', meio: ''
    };
}

/** @param {URLSearchParams} params */
export function hasSearchParams(params) {
    const ignored = new Set([P.start, P.end, P.mode, 'startDate', 'endDate']);
    return [...params.keys()].some((k) => !ignored.has(k) && (Object.values(P).includes(k) || k in LEGACY) && params.get(k));
}

/** @param {URLSearchParams} input */
export function modelFromParams(input, today = todayBR()) {
    const params = new URLSearchParams(input);
    for (const [oldKey, newKey] of Object.entries(LEGACY)) {
        if (params.has(oldKey) && !params.has(newKey)) params.set(newKey, params.get(oldKey));
    }
    const m = emptyModel(today);
    const get = (k) => (params.get(k) || '').trim();

    m.processText = get(P.processes).split(/[\s,;]+/).filter(Boolean).join('\n');
    m.numeroOab = get(P.oab).replace(/[^\dA-Za-z-]/g, '').slice(0, 12);
    m.ufOab = UF_LIST.includes(get(P.uf).toUpperCase()) ? get(P.uf).toUpperCase() : '';
    m.oabVariants = get(P.suffixes) === '1';
    m.nomeParte = get(P.parte).slice(0, 150);
    m.nomeAdvogado = get(P.advogado).slice(0, 150);
    m.tribunal = get(P.tribunal).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    m.meio = ['D', 'E'].includes(get(P.meio).toUpperCase()) ? get(P.meio).toUpperCase() : '';
    if (isIsoDate(get(P.start))) m.startDate = get(P.start);
    if (isIsoDate(get(P.end))) m.endDate = get(P.end);

    const mode = get(P.mode);
    if (MODES.includes(mode)) m.mode = mode;
    else if (m.processText) m.mode = 'processo';
    else if (m.numeroOab) m.mode = 'oab';
    else if (m.nomeParte || m.nomeAdvogado) m.mode = 'nome';
    return m;
}

/** Only the fields relevant to the active mode go into the URL. */
export function paramsFromModel(m) {
    const p = new URLSearchParams();
    p.set(P.mode, m.mode);
    if (m.mode === 'processo') {
        const nums = extractProcessNumbers(m.processText).map((n) => n.masked);
        if (nums.length) p.set(P.processes, nums.join(','));
    } else if (m.mode === 'oab') {
        if (m.numeroOab) p.set(P.oab, m.numeroOab);
        if (m.ufOab) p.set(P.uf, m.ufOab);
        if (m.oabVariants) p.set(P.suffixes, '1');
    } else {
        if (m.nomeParte) p.set(P.parte, m.nomeParte);
        if (m.nomeAdvogado) p.set(P.advogado, m.nomeAdvogado);
    }
    p.set(P.start, m.startDate);
    p.set(P.end, m.endDate);
    if (m.tribunal) p.set(P.tribunal, m.tribunal);
    if (m.meio) p.set(P.meio, m.meio);
    return p;
}

/** Stable key used to recognise "the same search" across runs. */
export function signature(m) {
    const p = paramsFromModel(m);
    p.delete(P.start);
    p.delete(P.end);
    p.sort();
    return p.toString();
}

/**
 * @returns {{errors: {field: string, message: string}[], warnings: string[], processes: ReturnType<typeof extractProcessNumbers>}}
 */
export function validateModel(m, today = todayBR()) {
    const errors = [];
    const warnings = [];
    let processes = [];

    if (m.mode === 'processo') {
        processes = extractProcessNumbers(m.processText);
        const valid = processes.filter((p) => p.valid);
        const invalid = processes.filter((p) => !p.valid);
        if (!m.processText.trim()) {
            errors.push({ field: 'processText', message: 'Informe ao menos um número de processo.' });
        } else if (!processes.length) {
            errors.push({ field: 'processText', message: 'Nenhum número de processo no padrão CNJ foi encontrado no texto (ex.: 0001234-56.2024.8.26.0100).' });
        } else if (!valid.length) {
            errors.push({ field: 'processText', message: 'Todos os números informados têm dígito verificador inválido. Confira se houve erro de digitação.' });
        } else if (valid.length > MAX_PROCESSES) {
            errors.push({ field: 'processText', message: `Limite de ${MAX_PROCESSES} processos por consulta, para não sobrecarregar a API. Divida a lista.` });
        }
        if (invalid.length && valid.length) {
            warnings.push(`${invalid.length} número(s) com dígito verificador inválido serão ignorados: ${invalid.map((p) => p.masked).join(', ')}.`);
        }
    } else if (m.mode === 'oab') {
        const digits = onlyDigits(m.numeroOab);
        if (!digits) errors.push({ field: 'numeroOab', message: 'Informe o número da OAB (somente números).' });
        else if (digits.length > 7) errors.push({ field: 'numeroOab', message: 'Número da OAB muito longo. Use até 7 dígitos, sem a UF.' });
        if (!m.ufOab) errors.push({ field: 'ufOab', message: 'Selecione a UF da inscrição na OAB.' });
    } else {
        const parte = m.nomeParte.trim();
        const adv = m.nomeAdvogado.trim();
        if (!parte && !adv) errors.push({ field: 'nomeParte', message: 'Informe o nome da parte ou do advogado.' });
        if (parte && parte.length < 3) errors.push({ field: 'nomeParte', message: 'Use ao menos 3 letras no nome da parte.' });
        if (adv && adv.length < 3) errors.push({ field: 'nomeAdvogado', message: 'Use ao menos 3 letras no nome do advogado.' });
    }

    if (!isIsoDate(m.startDate)) errors.push({ field: 'startDate', message: 'Data inicial inválida.' });
    if (!isIsoDate(m.endDate)) errors.push({ field: 'endDate', message: 'Data final inválida.' });
    if (isIsoDate(m.startDate) && isIsoDate(m.endDate)) {
        const range = daysBetween(m.startDate, m.endDate);
        if (range < 0) errors.push({ field: 'endDate', message: 'A data final deve ser igual ou posterior à data inicial.' });
        else if (range > MAX_RANGE_DAYS) errors.push({ field: 'startDate', message: `Período máximo de ${MAX_RANGE_DAYS} dias. Divida a consulta em partes menores.` });
        else if (m.mode !== 'processo' && range > 31) warnings.push('Períodos longos em buscas por OAB ou nome podem trazer muitos resultados e demorar mais.');
        if (m.endDate > today) warnings.push(`A data final (${formatDateBR(m.endDate)}) está no futuro; ainda não há publicações para esses dias.`);
    }
    if (m.tribunal && !/^[A-Z0-9]{2,12}$/.test(m.tribunal)) {
        errors.push({ field: 'tribunal', message: 'Use a sigla do tribunal, por exemplo TJSP, TRF4 ou STJ.' });
    }
    return { errors, warnings, processes };
}

/**
 * Turns a valid model into the list of API queries to run, in order.
 * @returns {{label: string, params: Record<string,string>, processDigits?: string, processMasked?: string}[]}
 */
export function planQueries(m, processes = []) {
    const base = { startDate: m.startDate, endDate: m.endDate, tribunal: m.tribunal, meio: m.meio };
    if (m.mode === 'processo') {
        return processes.filter((p) => p.valid).map((p) => ({
            label: p.masked, processDigits: p.digits, processMasked: p.masked,
            params: buildQuery({ ...base, numeroProcesso: p.digits })
        }));
    }
    if (m.mode === 'oab') {
        const num = onlyDigits(m.numeroOab);
        const suffixes = m.oabVariants ? OAB_SUFFIXES : [''];
        return suffixes.map((s) => ({
            label: `OAB ${num}${s}/${m.ufOab}`,
            params: buildQuery({ ...base, numeroOab: `${num}${s}`, ufOab: m.ufOab })
        }));
    }
    return [{
        label: [m.nomeParte && `parte "${m.nomeParte}"`, m.nomeAdvogado && `advogado "${m.nomeAdvogado}"`].filter(Boolean).join(' e '),
        params: buildQuery({ ...base, nomeParte: m.nomeParte.trim(), nomeAdvogado: m.nomeAdvogado.trim() })
    }];
}

/** One-line human description, used in exports and history. */
export function summarize(m, processes = []) {
    const parts = [];
    if (m.mode === 'processo') {
        const n = processes.filter((p) => p.valid).length || extractProcessNumbers(m.processText).length;
        parts.push(n === 1 ? `processo ${processes[0]?.masked || ''}`.trim() : `${n} processos`);
    } else if (m.mode === 'oab') {
        parts.push(`OAB ${onlyDigits(m.numeroOab)}/${m.ufOab}${m.oabVariants ? ' (com variações)' : ''}`);
    } else {
        if (m.nomeParte) parts.push(`parte "${m.nomeParte}"`);
        if (m.nomeAdvogado) parts.push(`advogado "${m.nomeAdvogado}"`);
    }
    parts.push(m.startDate === m.endDate ? `em ${formatDateBR(m.startDate)}` : `de ${formatDateBR(m.startDate)} a ${formatDateBR(m.endDate)}`);
    if (m.tribunal) parts.push(`tribunal ${m.tribunal}`);
    if (m.meio) parts.push(m.meio === 'D' ? 'Diário Eletrônico' : 'Edital');
    return parts.join(', ');
}

export function datePreset(name, today = todayBR()) {
    switch (name) {
        case 'today': return { startDate: today, endDate: today };
        case 'yesterday': return { startDate: addDays(today, -1), endDate: addDays(today, -1) };
        case 'since-yesterday': return { startDate: addDays(today, -1), endDate: today };
        case '7d': return { startDate: addDays(today, -6), endDate: today };
        case '30d': return { startDate: addDays(today, -29), endDate: today };
        default: return null;
    }
}
