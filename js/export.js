/**
 * Exports: CSV (Excel pt-BR friendly), JSON (with metadata), PDF and a
 * plain-text summary for messaging apps. Every format states where and
 * when it was generated and links back to the search.
 */

import { formatDateTimeBR, todayBR } from './utils.js';

export const OFFICIAL_PORTAL = 'https://comunica.pje.jus.br/';
const APP_NAME = 'DJEN Consultor';
const DISCLAIMER = 'Documento informativo gerado a partir da API pública do DJEN (CNJ). Não substitui a certidão oficial de publicação.';

/**
 * @typedef {object} ExportMeta
 * @property {string} searchUrl   link that reproduces the search
 * @property {string} summary     human description of the filters
 * @property {Date}   generatedAt
 */

function flatten(groups) {
    return groups.flatMap((g) => g.items);
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/** Escapes a cell and neutralises spreadsheet formula injection (CWE-1236). */
export function csvCell(value) {
    let s = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    s = s.replace(/\r?\n/g, '\n');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(groups, meta) {
    const rows = [
        [APP_NAME, 'Gerado em', formatDateTimeBR(meta.generatedAt)],
        ['Consulta', meta.summary],
        ['Link da consulta', meta.searchUrl],
        ['Aviso', DISCLAIMER],
        [],
        ['Processo', 'Data de disponibilização', 'Tribunal', 'Órgão', 'Tipo de comunicação', 'Tipo de documento',
            'Classe', 'Meio', 'Destinatários', 'Advogados', 'Texto', 'Link do documento', 'Certidão DJEN']
    ];
    for (const it of flatten(groups)) {
        rows.push([
            it.processNumber, it.date, it.tribunal, it.orgao, it.tipo, it.tipoDocumento, it.classe, it.meio,
            it.destinatarios.map((d) => (d.polo ? `${d.nome} (${d.polo})` : d.nome)).join(' | '),
            it.advogados.map((a) => `${a.nome}${a.oab ? ` - OAB ${a.oab}/${a.uf}` : ''}`).join(' | '),
            it.text, it.link, it.certidaoUrl
        ]);
    }
    // Semicolon + CRLF + BOM: opens correctly in Excel configured for pt-BR.
    return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
}

/* ------------------------------------------------------------------ */
/* JSON                                                                */
/* ------------------------------------------------------------------ */

export function buildJson(groups, meta) {
    const strip = ({ searchBlob, html, ...rest }) => rest;
    return JSON.stringify({
        meta: {
            generator: APP_NAME,
            generatedAt: meta.generatedAt.toISOString(),
            searchUrl: meta.searchUrl,
            summary: meta.summary,
            source: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao',
            officialPortal: OFFICIAL_PORTAL,
            disclaimer: DISCLAIMER
        },
        processes: groups.map((g) => ({
            processNumber: g.processNumber,
            error: g.error || undefined,
            communications: g.items.map(strip)
        }))
    }, null, 2);
}

/* ------------------------------------------------------------------ */
/* Plain text (WhatsApp, e-mail)                                       */
/* ------------------------------------------------------------------ */

export function itemToText(it, { includeText = true } = {}) {
    const lines = [
        `Processo ${it.processNumber}`,
        [it.tipo, it.date && `disponibilizada em ${it.date}`].filter(Boolean).join(', '),
        [it.tribunal, it.orgao].filter(Boolean).join(' - ')
    ];
    if (it.destinatarios.length) lines.push(`Destinatários: ${it.destinatarios.map((d) => d.nome).join(', ')}`);
    if (includeText && it.text) lines.push('', it.text);
    if (it.link) lines.push('', `Documento: ${it.link}`);
    if (it.certidaoUrl) lines.push(`Certidão: ${it.certidaoUrl}`);
    return lines.filter((l) => l !== undefined && l !== null).join('\n').replace(/\n{3,}/g, '\n\n');
}

/* ------------------------------------------------------------------ */
/* PDF (jsPDF, loaded on demand)                                       */
/* ------------------------------------------------------------------ */

let jspdfPromise = null;
function loadJsPdf() {
    if (globalThis.jspdf?.jsPDF) return Promise.resolve(globalThis.jspdf.jsPDF);
    jspdfPromise ??= new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = new URL('../vendor/jspdf.umd.min.js', import.meta.url).href;
        s.onload = () => (globalThis.jspdf?.jsPDF ? resolve(globalThis.jspdf.jsPDF) : reject(new Error('jsPDF não carregou')));
        s.onerror = () => { jspdfPromise = null; reject(new Error('Não foi possível carregar o gerador de PDF.')); };
        document.head.append(s);
    });
    return jspdfPromise;
}

/** Standard PDF fonts only cover WinAnsi; map common typography and drop the rest. */
function pdfSafe(s) {
    return String(s ?? '')
        .replace(/[‐-―]/g, '-')
        .replace(/[‘’‚]/g, "'")
        .replace(/[“”„]/g, '"')
        .replace(/…/g, '...')
        .replace(/•/g, '-')
        .replace(/\t/g, '  ')
        .replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ]/g, '');
}

export async function buildPdf(groups, meta) {
    const JsPDF = await loadJsPdf();
    const doc = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
    doc.setProperties({
        title: `${APP_NAME} - comunicações`,
        subject: meta.summary,
        creator: APP_NAME,
        keywords: 'DJEN, comunicações processuais, intimações'
    });
    if (typeof doc.setLanguage === 'function') doc.setLanguage('pt-BR');

    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const M = { top: 22, left: 22, right: 18, bottom: 22 };
    const width = W - M.left - M.right;
    const GREEN = [4, 87, 66];
    const GREY = [75, 85, 99];
    let y = M.top;

    const ensure = (h) => {
        if (y + h > H - M.bottom) { doc.addPage(); y = M.top; }
    };
    const write = (text, { size = 10, style = 'normal', color = [17, 24, 39], indent = 0, gap = 0.45 } = {}) => {
        doc.setFont('helvetica', style);
        doc.setFontSize(size);
        doc.setTextColor(...color);
        const lh = size * gap;
        for (const line of doc.splitTextToSize(pdfSafe(text), width - indent)) {
            ensure(lh);
            doc.text(line, M.left + indent, y);
            y += lh;
        }
    };
    const link = (label, url, indent = 0) => {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.5);
        doc.setTextColor(...GREEN);
        const lines = doc.splitTextToSize(pdfSafe(`${label}: ${url}`), width - indent);
        for (const line of lines) {
            ensure(4.5);
            doc.textWithLink(line, M.left + indent, y, { url });
            y += 4.5;
        }
    };
    const rule = () => {
        ensure(4);
        doc.setDrawColor(209, 213, 219);
        doc.line(M.left, y, W - M.right, y);
        y += 5;
    };

    // Cover block
    write(APP_NAME, { size: 18, style: 'bold', color: GREEN });
    y += 1;
    write('Comunicações processuais publicadas no DJEN', { size: 12, color: GREY });
    y += 3;
    write(`Gerado em ${formatDateTimeBR(meta.generatedAt)} (horário de Brasília)`, { size: 9.5 });
    write(`Consulta: ${meta.summary}`, { size: 9.5 });
    link('Abrir esta consulta', meta.searchUrl);
    link('Portal oficial', OFFICIAL_PORTAL);
    y += 1;
    write(DISCLAIMER, { size: 8.5, style: 'italic', color: GREY });
    y += 3;
    rule();

    const total = flatten(groups).length;
    write(`${groups.length} processo(s), ${total} comunicação(ões)`, { size: 10, style: 'bold' });
    y += 3;

    for (const g of groups) {
        ensure(18);
        write(`Processo ${g.processNumber}`, { size: 13, style: 'bold', color: GREEN });
        if (g.error) write(`Falha na consulta: ${g.error}`, { size: 9.5, color: [153, 27, 27] });
        if (!g.items.length && !g.error) write('Nenhuma comunicação no período consultado.', { size: 9.5, style: 'italic', color: GREY });
        y += 1;

        g.items.forEach((it, i) => {
            ensure(22);
            write(`${i + 1}. ${[it.tipo || 'Comunicação', it.date].filter(Boolean).join(' - ')}`, { size: 11, style: 'bold', indent: 2 });
            const rows = [
                ['Tribunal', it.tribunal], ['Órgão', it.orgao], ['Classe', it.classe],
                ['Tipo de documento', it.tipoDocumento], ['Meio', it.meio],
                ['Situação', it.cancelReason ? `Cancelada: ${it.cancelReason}` : '']
            ].filter(([, v]) => v);
            for (const [k, v] of rows) write(`${k}: ${v}`, { size: 9.5, indent: 6 });
            if (it.destinatarios.length) {
                write(`Destinatários: ${it.destinatarios.map((d) => (d.polo ? `${d.nome} (${d.polo})` : d.nome)).join('; ')}`, { size: 9.5, indent: 6 });
            }
            if (it.advogados.length) {
                write(`Advogados: ${it.advogados.map((a) => `${a.nome}${a.oab ? ` (OAB ${a.oab}/${a.uf})` : ''}`).join('; ')}`, { size: 9.5, indent: 6 });
            }
            if (it.link) link('Documento', it.link, 6);
            if (it.certidaoUrl) link('Certidão', it.certidaoUrl, 6);
            if (it.text) {
                y += 1.5;
                for (const para of it.text.split(/\n{2,}/)) {
                    write(para, { size: 9.5, indent: 6, gap: 0.47, color: [31, 41, 55] });
                    y += 1.5;
                }
            }
            y += 3;
        });
        rule();
    }

    // Footer on every page: origin, link and pagination.
    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p += 1) {
        doc.setPage(p);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(...GREY);
        doc.text(pdfSafe(`${APP_NAME} - gerado em ${formatDateTimeBR(meta.generatedAt)}`), M.left, H - 12);
        doc.text(`Página ${p} de ${pages}`, W - M.right, H - 12, { align: 'right' });
        const footerUrl = doc.splitTextToSize(meta.searchUrl, width - 30)[0];
        doc.textWithLink(footerUrl, M.left, H - 8.5, { url: meta.searchUrl });
    }
    return doc.output('blob');
}

/* ------------------------------------------------------------------ */
/* Download helper                                                     */
/* ------------------------------------------------------------------ */

export function fileName(ext, suffix = '') {
    return `djen-consulta-${todayBR()}${suffix ? `-${suffix}` : ''}.${ext}`;
}

export function download(content, name, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
