import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    modelFromParams, paramsFromModel, validateModel, planQueries, summarize, signature,
    hasSearchParams, datePreset, emptyModel
} from '../../js/search-state.js';

const TODAY = '2026-12-04';
const VALID = '5001928-95.2019.4.04.7109';

test('round trip model -> URL -> model', () => {
    const m = { ...emptyModel(TODAY), mode: 'oab', numeroOab: '123456', ufOab: 'SP', oabVariants: true, tribunal: 'TJSP' };
    const back = modelFromParams(paramsFromModel(m), TODAY);
    assert.equal(back.mode, 'oab');
    assert.equal(back.numeroOab, '123456');
    assert.equal(back.ufOab, 'SP');
    assert.equal(back.oabVariants, true);
    assert.equal(back.tribunal, 'TJSP');
    assert.equal(back.startDate, m.startDate);
});

test('only the active mode goes into the URL', () => {
    const m = { ...emptyModel(TODAY), mode: 'processo', processText: VALID, numeroOab: '999', nomeParte: 'x' };
    const p = paramsFromModel(m);
    assert.equal(p.get('processos'), VALID);
    assert.equal(p.has('oab'), false);
    assert.equal(p.has('parte'), false);
});

test('links from the previous version still open', () => {
    const legacy = new URLSearchParams({ processNumbers: `${VALID}\n0001234-71.2024.8.26.0100`, startDate: '2026-11-01', endDate: '2026-11-30', filterTribunal: 'trf4' });
    assert.equal(hasSearchParams(legacy), true);
    const m = modelFromParams(legacy, TODAY);
    assert.equal(m.mode, 'processo');
    assert.equal(m.startDate, '2026-11-01');
    assert.equal(m.tribunal, 'TRF4');
    assert.match(m.processText, /5001928/);
});

test('hostile URL values are constrained', () => {
    const m = modelFromParams(new URLSearchParams({ uf: 'XX', meio: '<script>', tribunal: 'tj sp"><', inicio: '2026-13-40' }), TODAY);
    assert.equal(m.ufOab, '');
    assert.equal(m.meio, '');
    assert.equal(m.tribunal, 'TJSP');
    assert.equal(m.startDate, emptyModel(TODAY).startDate);
});

test('a URL with only dates is not treated as a search', () => {
    assert.equal(hasSearchParams(new URLSearchParams({ inicio: '2026-01-01', fim: '2026-01-02' })), false);
    assert.equal(hasSearchParams(new URLSearchParams({ modo: 'oab' })), false);
});

test('validation: process mode', () => {
    const base = emptyModel(TODAY);
    assert.equal(validateModel({ ...base, processText: '' }, TODAY).errors[0].field, 'processText');
    assert.match(validateModel({ ...base, processText: 'nada aqui' }, TODAY).errors[0].message, /padrão CNJ/);
    assert.match(validateModel({ ...base, processText: '5001928-94.2019.4.04.7109' }, TODAY).errors[0].message, /dígito verificador/);
    const mixed = validateModel({ ...base, processText: `${VALID} 5001928-94.2019.4.04.7109` }, TODAY);
    assert.equal(mixed.errors.length, 0);
    assert.equal(mixed.warnings.length, 1);
});

test('validation: OAB requires number and UF', () => {
    const r = validateModel({ ...emptyModel(TODAY), mode: 'oab', numeroOab: '', ufOab: '' }, TODAY);
    assert.deepEqual(r.errors.map((e) => e.field), ['numeroOab', 'ufOab']);
});

test('validation: names need 3+ letters', () => {
    const r = validateModel({ ...emptyModel(TODAY), mode: 'nome', nomeParte: 'Jo' }, TODAY);
    assert.equal(r.errors[0].field, 'nomeParte');
});

test('validation: dates', () => {
    const base = { ...emptyModel(TODAY), processText: VALID };
    assert.equal(validateModel({ ...base, startDate: '2026-12-05', endDate: '2026-12-01' }, TODAY).errors[0].field, 'endDate');
    assert.equal(validateModel({ ...base, startDate: '2024-01-01', endDate: '2026-01-01' }, TODAY).errors[0].field, 'startDate');
    assert.match(validateModel({ ...base, endDate: '2026-12-10' }, TODAY).warnings.join(' '), /futuro/);
});

test('planQueries: one query per valid process, digits without mask', () => {
    const m = { ...emptyModel(TODAY), processText: `${VALID} 5001928-94.2019.4.04.7109`, tribunal: 'TRF4' };
    const { processes } = validateModel(m, TODAY);
    const q = planQueries(m, processes);
    assert.equal(q.length, 1);
    assert.equal(q[0].params.numeroProcesso, '50019289520194047109');
    assert.equal(q[0].params.siglaTribunal, 'TRF4');
});

test('planQueries: OAB variants produce one query per suffix', () => {
    const m = { ...emptyModel(TODAY), mode: 'oab', numeroOab: '12345', ufOab: 'RS', oabVariants: true };
    const q = planQueries(m);
    assert.equal(q.length, 7);
    assert.deepEqual(q.map((x) => x.params.numeroOab), ['12345', '12345-A', '12345-N', '12345-B', '12345-E', '12345-S', '12345-O']);
    assert.equal(planQueries({ ...m, oabVariants: false }).length, 1);
});

test('signature ignores dates so "the same search" is recognised later', () => {
    const a = { ...emptyModel(TODAY), processText: VALID };
    const b = { ...a, startDate: '2026-01-01' };
    assert.equal(signature(a), signature(b));
});

test('summarize', () => {
    const m = { ...emptyModel(TODAY), mode: 'oab', numeroOab: '12345', ufOab: 'RS', startDate: TODAY, endDate: TODAY };
    assert.equal(summarize(m), 'OAB 12345/RS, em 04/12/2026');
});

test('date presets end today (Brasília)', () => {
    assert.deepEqual(datePreset('7d', TODAY), { startDate: '2026-11-28', endDate: TODAY });
    assert.deepEqual(datePreset('since-yesterday', TODAY), { startDate: '2026-12-03', endDate: TODAY });
});
