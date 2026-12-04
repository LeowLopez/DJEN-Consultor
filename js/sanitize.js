/**
 * The `texto` field returned by the DJEN API is raw HTML produced by
 * dozens of different court systems. It must never reach innerHTML as is.
 *
 * sanitizeHtml(): allowlist sanitizer (browser only, uses DOMParser).
 * htmlToText(): plain-text extraction used for exports and search
 *               (DOM-free so it also runs in Node).
 */

const ALLOWED_TAGS = new Set([
    'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SUB', 'SUP', 'SPAN', 'DIV',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'HR',
    'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A'
]);

/** Elements removed together with their content. */
const DROP_WITH_CONTENT = new Set([
    'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE',
    'SVG', 'MATH', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META',
    'BASE', 'FRAME', 'FRAMESET', 'APPLET', 'AUDIO', 'VIDEO', 'SOURCE', 'IMG', 'PICTURE'
]);

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

function safeHref(value) {
    try {
        const url = new URL(value, 'https://invalid.example/');
        if (url.origin === 'https://invalid.example') return null; // relative link: meaningless here
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

function cleanNode(node, doc) {
    for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) continue; // text
        if (child.nodeType !== 1) { child.remove(); continue; } // comments, PIs

        const tag = child.tagName.toUpperCase();
        if (DROP_WITH_CONTENT.has(tag)) { child.remove(); continue; }

        cleanNode(child, doc);

        if (!ALLOWED_TAGS.has(tag)) {
            // Unknown wrapper (font, center, o:p...): keep the text, drop the tag.
            child.replaceWith(...child.childNodes);
            continue;
        }

        // Court headings would break the page outline (WCAG 1.3.1): demote to bold paragraphs.
        if (HEADING_TAGS.has(tag)) {
            const p = doc.createElement('p');
            const strong = doc.createElement('strong');
            strong.append(...child.childNodes);
            p.append(strong);
            child.replaceWith(p);
            continue;
        }

        const href = tag === 'A' ? safeHref(child.getAttribute('href') || '') : null;
        const colspan = child.getAttribute('colspan');
        const rowspan = child.getAttribute('rowspan');
        for (const attr of [...child.attributes]) child.removeAttribute(attr.name);

        if (tag === 'A') {
            if (!href) { child.replaceWith(...child.childNodes); continue; }
            child.setAttribute('href', href);
            child.setAttribute('target', '_blank');
            child.setAttribute('rel', 'noopener noreferrer nofollow');
        }
        if ((tag === 'TD' || tag === 'TH')) {
            if (/^\d{1,2}$/.test(colspan || '')) child.setAttribute('colspan', colspan);
            if (/^\d{1,2}$/.test(rowspan || '')) child.setAttribute('rowspan', rowspan);
        }
    }
}

/** Returns a DocumentFragment that is safe to append to the page. */
export function sanitizeToFragment(html) {
    // Pre-pass: neutralise inline handlers before parsing. The parsed document
    // is inert and the allowlist below drops them anyway; this only keeps the
    // browser from logging CSP reports while parsing.
    const prepared = String(html ?? '').replace(/(<[^>]*?\s)on([a-z]+\s*=)/gi, '$1data-x-on$2');
    const doc = new DOMParser().parseFromString(`<!doctype html><body>${prepared}`, 'text/html');
    cleanNode(doc.body, doc);
    const fragment = document.createDocumentFragment();
    fragment.append(...[...doc.body.childNodes].map((n) => document.importNode(n, true)));
    return fragment;
}

const ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ordm: 'º', ordf: 'ª',
    sect: '§', deg: '°', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', bull: '•', copy: '©', reg: '®'
};

function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
        if (code[0] === '#') {
            const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
        }
        const named = ENTITIES[code.toLowerCase()];
        if (named) return named;
        // Latin-1 letters with accents (&aacute; &ccedil; ...)
        const acc = code.match(/^([a-z])(acute|grave|circ|tilde|uml|cedil)$/i);
        if (acc) {
            const marks = { acute: '́', grave: '̀', circ: '̂', tilde: '̃', uml: '̈', cedil: '̧' };
            return (acc[1] + marks[acc[2].toLowerCase()]).normalize('NFC');
        }
        return m;
    });
}

/** Converts court HTML to readable plain text, keeping paragraph breaks. */
export function htmlToText(html) {
    if (!html) return '';
    let s = String(html);
    s = s.replace(/<(script|style|head|title|noscript)[\s\S]*?<\/\1\s*>/gi, ' ');
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|table)\s*>/gi, '\n');
    s = s.replace(/<li[^>]*>/gi, '• ');
    s = s.replace(/<\/t[dh]\s*>/gi, '\t');
    s = s.replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    return s
        .replace(/\r/g, '')
        .replace(/[ \t ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
