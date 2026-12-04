# DJEN Consultor

A static web app for searching court communications (intimações, citações, editais) published on Brazil's **Diário de Justiça Eletrônico Nacional (DJEN)**, through the public Comunica PJe API run by the Conselho Nacional de Justiça (CNJ).

It runs entirely in the browser: no backend, no account, no tracking. It installs on a phone as a PWA and keeps saved searches and recent results available offline.

> Leia em português: [resumo no final](#resumo-em-português).

## What it does

- **Batch search by process number.** Paste any text; CNJ numbers are picked out with or without punctuation, check digits are validated, and typos are reported instead of wasting a request.
- **Search by OAB number** (optionally trying the suffixes some courts append, such as `12345-A`) or **by party / lawyer name**.
- **Polite API usage.** At most one request per second, automatic back-off on HTTP 429 and 5xx, a cooldown that survives page reloads, and a circuit breaker. Every pause and failure is explained in plain language.
- **Results grouped by process**, newest first, with in-page refinement (free text, court, communication type, court body) and a "new since last time" badge when a search is repeated.
- **Readable exports.** PDF with clickable links and paginated footer, CSV that opens correctly in Excel set to Portuguese, and JSON for integrations. All of them record when they were generated and link back to the search.
- **Accessible.** Built against WCAG 2.2 AA, ABNT NBR 17225:2025 and eMAG 3.1. See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md).

## Quick start

There is no build step. Serve the folder over HTTP (service workers and ES modules do not run from `file://`):

```bash
python3 -m http.server 8080
```

Then open <http://localhost:8080>.

> The DJEN API rejects requests from outside Brazil (CloudFront geo-block, HTTP 403). To try real searches you need a Brazilian connection. The automated tests mock the API for this reason.

## Project layout

```
index.html, consulta.html, sobre.html, contato.html, acessibilidade.html
css/styles.css           single stylesheet, themes via CSS custom properties
js/
  app.js                 shared UI: theme, navigation, dialogs, toasts, PWA
  consulta.js            search page controller
  api.js                 DJEN client: queue, throttling, retries, pagination
  search-state.js        form model, URL state, validation, request planning
  model.js               item normalisation, grouping, client-side filters
  sanitize.js            HTML allowlist sanitiser and HTML-to-text
  export.js              CSV / JSON / PDF / plain-text builders
  storage.js             IndexedDB persistence
  utils.js               CNJ numbers, Brasília dates, text helpers
  theme-init.js          sets the theme before first paint
sw.js                    service worker (app shell cache)
manifest.webmanifest     PWA manifest
vendor/                  jsPDF 4.2.1 (MIT), loaded only when a PDF is requested
assets/                  SVG icon sprite and app icons
tests/                   unit (node:test) and end-to-end (Playwright) tests
docs/                    API notes, architecture, accessibility, roadmap
_headers                 security headers for Netlify / Cloudflare Pages
```

## Tests

```bash
npm test            # unit tests, Node 20+ only, no dependencies
npm run test:e2e    # Playwright against a local server with the API mocked
```

The end-to-end suite needs Playwright with Chromium installed (`npm install && npx playwright install chromium`). If `axe-core` is installed it also runs an automated WCAG scan on every page in the light, dark and high-contrast themes.

## Deployment

Any static host works (GitHub Pages, Netlify, Cloudflare Pages, S3). Recommendations:

- Serve over HTTPS; the service worker requires it.
- Send `Cache-Control: no-cache` for `sw.js` so updates are picked up.
- Prefer real HTTP security headers over the `<meta>` CSP. `_headers` contains a ready-made set for hosts that support that file. On GitHub Pages the `<meta>` tag is the only option and `frame-ancestors` cannot be enforced.
- Bump `VERSION` in `sw.js` on every release so clients drop the old cache.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/API.md](docs/API.md) | What is known about the DJEN API, its limits, and how the client handles them |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Module boundaries, data flow, storage and offline behaviour |
| [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) | Conformance notes against WCAG 2.2, NBR 17225 and eMAG |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Ideas for future work |
| [SECURITY.md](SECURITY.md) | Threat model, mitigations and how to report a vulnerability |
| [CHANGELOG.md](CHANGELOG.md) | Release notes |

## Data and privacy

Searches go straight from the browser to `comunicaapi.pje.jus.br`. The app stores saved searches, a short history of results and an index of communications already seen in the browser's IndexedDB, and nothing else. Users can wipe it from the search page.

Communications contain personal data published by legal mandate. Do not commit real API responses to the repository; the test fixtures are synthetic.

## Disclaimer

This is an independent project with no affiliation with the CNJ, PJe or any court. Results are informational; for deadlines, rely on the official publication certificate (*certidão*), linked from every result.

## License

No license file has been chosen yet. Until one is added, all rights are reserved by the author. jsPDF, in `vendor/`, is distributed under the MIT license (see `vendor/jspdf.LICENSE`).

---

## Resumo em português

O **DJEN Consultor** consulta comunicações processuais publicadas no Diário de Justiça Eletrônico Nacional usando a API pública do CNJ, direto do navegador e sem cadastro.

- Busca por lista de processos (com validação do dígito verificador), por OAB (com variações de sufixo) ou por nome.
- Respeita os limites da API: no máximo uma requisição por segundo, pausa automática em caso de erro 429 e mensagens claras sobre cada problema (inclusive o bloqueio de acessos de fora do Brasil).
- Exporta em PDF, CSV (compatível com Excel em português) e JSON, sempre com data de geração e link da consulta.
- Funciona como aplicativo no celular (PWA), com buscas salvas e histórico disponíveis sem internet.
- Segue WCAG 2.2 AA, ABNT NBR 17225 e eMAG no que se aplica.

Para rodar localmente: `python3 -m http.server 8080` e abra `http://localhost:8080`.
