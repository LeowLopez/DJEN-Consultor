import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem, matchesFilters, groupByProcess, facets } from '../../js/model.js';
import { buildCsv, buildJson, csvCell, itemToText } from '../../js/export.js';
import sample from '../fixtures/api-response.json' with { type: 'json' };

const items = sample.items.map(normalizeItem);
const meta = { searchUrl: 'https://example.org/consulta.html?modo=oab&oab=1', summary: 'OAB 1/SP', generatedAt: new Date('2026-12-04T12:00:00Z') };

test('normalizeItem reads snake_case and camelCase fields', () => {
    const it = items[0];
    assert.equal(it.processNumber, '5001928-95.2019.4.04.7109');
    assert.equal(it.date, '03/12/2026');
    assert.equal(it.tribunal, 'TRF4');
    assert.equal(it.advogados[0].oab, '123456');
    assert.equal(it.destinatarios[0].polo, 'Polo ativo');
    assert.match(it.certidaoUrl, /\/comunicacao\/abc123\/certidao$/);
    assert.ok(it.text.startsWith('Intime-se'));
});

test('normalizeItem rejects non-http links', () => {
    assert.equal(items.find((i) => i.key === '3').link, '');
});

test('matchesFilters is accent- and case-insensitive', () => {
    assert.equal(matchesFilters(items[0], { nomeParte: 'joao da silva' }), true);
    assert.equal(matchesFilters(items[0], { nomeParte: 'maria' }), false);
    assert.equal(matchesFilters(items[0], { tipo: 'intimacao' }), true);
    assert.equal(matchesFilters(items[0], { orgao: 'santa maria' }), true);
    assert.equal(matchesFilters(items[0], { text: 'MANIFESTAR' }), true);
    assert.equal(matchesFilters(items[0], { numeroOab: '0123456', ufOab: 'RS' }), true);
    assert.equal(matchesFilters(items[0], { numeroOab: '123456', ufOab: 'SP' }), false);
});

test('groupByProcess keeps requested processes without results and sorts newest first', () => {
    const groups = groupByProcess(items, [{ digits: '00000000000000000000', masked: '0000000-00.0000.0.00.0000' }]);
    assert.equal(groups.length, 3);
    assert.equal(groups[0].processNumber, '5001928-95.2019.4.04.7109');
    assert.equal(groups[0].items[0].dateKey >= groups[0].items[1].dateKey, true);
    assert.equal(groups.at(-1).items.length, 0);
});

test('facets count values', () => {
    const f = facets(items);
    assert.deepEqual(f.tribunal[0], ['TRF4', 2]);
});

test('csvCell neutralises formulas and quotes separators', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell('a;b'), '"a;b"');
    assert.equal(csvCell('plain'), 'plain');
});

test('CSV carries metadata, BOM and the search link', () => {
    const csv = buildCsv(groupByProcess(items), meta);
    assert.ok(csv.startsWith('﻿DJEN Consultor;Gerado em;'));
    assert.ok(csv.includes(meta.searchUrl));
    assert.ok(csv.includes('\r\n'));
    assert.ok(csv.includes('Certidão DJEN'));
});

test('JSON export has metadata and no internal fields', () => {
    const data = JSON.parse(buildJson(groupByProcess(items), meta));
    assert.equal(data.meta.searchUrl, meta.searchUrl);
    assert.equal(data.meta.generator, 'DJEN Consultor');
    assert.equal('searchBlob' in data.processes[0].communications[0], false);
    assert.equal('html' in data.processes[0].communications[0], false);
});

test('itemToText is readable', () => {
    const txt = itemToText(items[0]);
    assert.match(txt, /^Processo 5001928-95\.2019\.4\.04\.7109\nIntimação, disponibilizada em 03\/12\/2026/);
    assert.match(txt, /Certidão: https:/);
});
