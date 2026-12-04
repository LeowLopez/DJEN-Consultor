import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText } from '../../js/sanitize.js';

test('htmlToText keeps paragraphs and decodes entities', () => {
    const html = '<p>Intime-se a parte autora.</p><p>Prazo: 15&nbsp;dias.<br>S&atilde;o Paulo &ndash; SP</p>';
    assert.equal(htmlToText(html), 'Intime-se a parte autora.\nPrazo: 15 dias.\nSão Paulo – SP');
});

test('htmlToText drops scripts, styles and comments', () => {
    const html = '<style>p{color:red}</style><script>alert(1)</script><!-- x --><b>Texto</b>';
    assert.equal(htmlToText(html), 'Texto');
});

test('htmlToText handles numeric entities and lists', () => {
    assert.equal(htmlToText('<ul><li>A&#225;</li><li>B&#x00e7;</li></ul>'), '• Aá\n• Bç');
});

test('htmlToText on empty input', () => {
    assert.equal(htmlToText(''), '');
    assert.equal(htmlToText(null), '');
});
