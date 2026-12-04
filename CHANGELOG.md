# Changelog

## 2.0.0 – 2026-12-04

Full rewrite of the search page and the API client.

### Fixed
- Advanced filters had no effect: they were sent as `Tribunal`, `NomeParte`, `NumeroOab`, etc. The API expects `siglaTribunal`, `nomeParte`, `numeroOab`, `ufOab`, `nomeAdvogado`, `meio`, and ignores unknown names silently.
- Process numbers are now sent as 20 digits without punctuation.
- Only the first page of results was ever read. Results are now paginated, and the API's silent failure on oversized pages is detected.
- Dates were computed in UTC, so after 21:00 in Brazil "today" became tomorrow. All dates now use `America/Sao_Paulo`.
- HTML in the communication text was inserted into the page unsanitised.
- The mobile menu never opened (a later CSS rule hid it).
- The contact form displayed "message sent" without sending anything. It was replaced by links to GitHub issues. Placeholder social links and e-mail address were removed.

### Added
- Search modes: process list, OAB (with optional suffix variants) and name.
- CNJ check-digit validation with live counter.
- Throttled request queue (one per second), handling of 429 with countdown and persisted cooldown, retries for 5xx and timeouts, circuit breaker, cancel button, partial results and "retry failed".
- Plain-language explanations for every error, including the Brazil-only restriction.
- In-page refinement by text, court, communication type and court body.
- "New since last run" badges.
- Saved searches and offline history in IndexedDB (searches from 1.x are migrated).
- Exports with generation time and search link: PDF with clickable links, CSV for Excel pt-BR, JSON with metadata, print stylesheet.
- Certificate (*certidão*) link for each communication.
- PWA: manifest, icons, service worker, install and update prompts, offline banner.
- Accessibility: skip links and access keys, error summary, live regions, native dialogs, high-contrast theme, reflow to 320 px, reduced motion, accessibility statement page.
- Help page with FAQ for common situations.
- Unit and end-to-end tests, including automated accessibility scans.

### Changed
- Font Awesome and jsPDF are no longer loaded from CDNs. Icons are a local SVG sprite; jsPDF 4.2.1 is vendored and loaded only when needed.
- Strict Content Security Policy on every page.
- Shared links fill the form and wait for confirmation instead of running automatically.

## 1.x

Initial version: batch search by process number, basic filters, JSON/CSV/PDF export, saved searches in `localStorage`.
