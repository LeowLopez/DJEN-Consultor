# Security

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting on this repository (Security tab → "Report a vulnerability"). Include steps to reproduce and the browser used. You should get a reply within a week.

## Threat model

DJEN Consultor is a static site with no backend. The relevant risks are:

| Risk | Source | Mitigation |
| --- | --- | --- |
| Script injection via API content | `texto` is raw HTML from many court systems; other fields are court-supplied strings | Allowlist sanitiser (`js/sanitize.js`) that drops scripts, embeds, forms, images, event handlers, styles and non-http(s) links; every other value is escaped before reaching the DOM; strict CSP as a second layer. |
| Script injection via URL | Query string is user-controlled and shareable | Parsed values are constrained (dates must be valid ISO dates, UF from a fixed list, court code `[A-Z0-9]`, `meio` `D`/`E`, length caps) and only ever written as text. |
| Malicious links in results | `link` field | Only `http:`/`https:` URLs are rendered; opened with `rel="noopener noreferrer"`. |
| Spreadsheet formula injection | Court text exported to CSV | Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` (CWE-1236). |
| Third-party script compromise | CDNs | None used. jsPDF is vendored at a pinned version (4.2.1, which includes fixes for the 2.x/3.x advisories) and loaded from the same origin. |
| Clickjacking | Framing | `frame-ancestors 'none'` and `X-Frame-Options: DENY` in `_headers` (cannot be set by `<meta>`; host must send it). |
| Data leakage | Personal data in results | Results stay in the browser (IndexedDB). The service worker never caches API responses. Requests to the API use `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`. Users can wipe all local data. Share dialogs warn that links contain the search terms. |
| Abuse of the public API | Accidental request floods | Single throttled queue, back-off, persisted cooldown, circuit breaker, batch size cap (300 processes) and confirmation before broad searches. |

## Content Security Policy

Each page ships this policy in a `<meta>` tag; `_headers` repeats it as a real header with `frame-ancestors` added:

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
font-src 'self'; connect-src 'self' https://comunicaapi.pje.jus.br;
object-src 'none'; base-uri 'self'; form-action 'self';
manifest-src 'self'; worker-src 'self'; upgrade-insecure-requests
```

No inline scripts, inline event handlers or inline styles are used, so neither `'unsafe-inline'` nor hashes are needed. Keep it that way: add behaviour in the JS modules, not in HTML attributes.

## Dependencies

Runtime: jsPDF only. Development: Playwright and (optionally) axe-core. When updating jsPDF, replace `vendor/jspdf.umd.min.js` from the npm package `dist/` folder, update the version in this file and in the README, and bump `VERSION` in `sw.js`.
