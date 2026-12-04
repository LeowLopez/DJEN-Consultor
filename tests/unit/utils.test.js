import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    isValidCnj, formatCnj, extractProcessNumbers, todayBR, addDays, daysBetween,
    formatDateBR, dateSortKey, normalizeText, escapeHtml, formatDuration, isIsoDate
} from '../../js/utils.js';

// Check digits computed independently: 98 - (N|AAAA|J|TR|OOOO|00 mod 97)
const VALID = '5001928-95.2019.4.04.7109';

test('CNJ check digit validation', () => {
    assert.equal(isValidCnj('50019289520194047109'), true);
    assert.equal(isValidCnj('50019289420194047109'), false);
    assert.equal(isValidCnj('123'), false);
    assert.equal(isValidCnj('0000001' + '45' + '2024' + '8' + '26' + '0100'), isValidCnj('00000014520248260100'));
});

test('formatCnj masks 20 digits and leaves other input alone', () => {
    assert.equal(formatCnj('50019289520194047109'), VALID);
    assert.equal(formatCnj('abc'), 'abc');
});

test('extractProcessNumbers finds masked, unmasked and partially masked numbers, deduplicated', () => {
    const text = `Ref.: processo ${VALID}; idem 50019289520194047109.
        Outro: 0001234-71.2024.8.26.0100 e lixo 12345-67.2024`;
    const found = extractProcessNumbers(text);
    assert.equal(found.length, 2);
    assert.deepEqual(found[0], { digits: '50019289520194047109', masked: VALID, valid: true });
    assert.equal(found[1].masked, '0001234-71.2024.8.26.0100');
});

test('extractProcessNumbers ignores longer digit runs', () => {
    assert.equal(extractProcessNumbers('1500192895201940471099').length, 0);
});

test('todayBR uses Brasília time, not UTC', () => {
    // 02:30 UTC on Dec 5 is still Dec 4 in São Paulo (UTC-3).
    assert.equal(todayBR(new Date('2026-12-05T02:30:00Z')), '2026-12-04');
    assert.equal(todayBR(new Date('2026-12-05T03:30:00Z')), '2026-12-05');
});

test('date arithmetic', () => {
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(daysBetween('2026-01-01', '2026-01-31'), 30);
    assert.equal(isIsoDate('2026-02-30'), false);
    assert.equal(isIsoDate('2026-02-28'), true);
});

test('formatDateBR / dateSortKey accept the formats seen in the API', () => {
    assert.equal(formatDateBR('2026-07-11'), '11/07/2026');
    assert.equal(formatDateBR('2026-07-11T00:00:00'), '11/07/2026');
    assert.equal(formatDateBR('11/07/2026'), '11/07/2026');
    assert.equal(dateSortKey('11/07/2026'), '20260711');
    assert.equal(dateSortKey('2026-07-11'), '20260711');
});

test('normalizeText strips accents and case', () => {
    assert.equal(normalizeText('  JOÃO   da Conceição '), 'joao da conceicao');
});

test('escapeHtml', () => {
    assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('formatDuration', () => {
    assert.equal(formatDuration(900), '1 s');
    assert.equal(formatDuration(65000), '1 min 5 s');
    assert.equal(formatDuration(120000), '2 min');
});
