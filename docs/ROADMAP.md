# Roadmap

Ideas, roughly ordered by value to users relative to effort. None of these are commitments.

## Near term

### Deadline helper
Show the legal publication date (next business day after availability) and a suggested deadline start, using a national holiday calendar plus optional state/court holidays. Must be clearly labelled as an estimate. Export as `.ics` so the date lands in the user's calendar.

### Watch list with local reminders
Let users pin process numbers or an OAB and run the saved search when the app opens, highlighting new items. On platforms that support it, use the Periodic Background Sync API for installed PWAs (Chrome on Android) to check once a day and raise a local notification. No server needed; falls back to "check on open" elsewhere.

### Import from spreadsheets
Accept a dropped `.csv`/`.xlsx` and pull process numbers from any column. Many offices keep their case list in Excel.

### Diff between runs
For repeated searches, show what changed since the last run (new, cancelled, re-published) instead of only a "new" badge.

### Better text reading
Reader mode for long communications: larger type, sentence-case toggle for all-caps court text, and a "copy citation" action that produces a formatted reference to the publication (court, date, process, certificate link).

### Share target and protocol handler
Register the PWA as a Web Share Target so a user can share a WhatsApp message or e-mail containing process numbers straight into the search.

## Medium term

### Bring-your-own-key AI assistant (BYOK)
An optional panel where the user pastes their own API key (Anthropic, OpenAI or a local model via Ollama) to:

- summarise a communication in plain language ("what does this intimação ask me to do, and by when?");
- extract a structured checklist (act required, deadline in days, party affected);
- triage a batch: group 50 communications by urgency.

Design rules if this is built:

- Off by default; the key is stored only in IndexedDB on that device, encrypted with a passphrase via WebCrypto (AES-GCM, PBKDF2), never in the URL or exports.
- Requests go directly from the browser to the provider; the CSP `connect-src` is extended only for the chosen provider.
- Show exactly what text will be sent before sending, and warn that court texts contain personal data (LGPD). Allow redaction of names before sending.
- Never present AI output as legal advice; keep the original text one click away.

### Local-only semantic search
Embed communication texts with a small in-browser model (e.g. via WebAssembly) to allow "find intimações about expert reports" across the history, entirely offline.

### DataJud enrichment
Cross-reference process numbers with the CNJ DataJud public API (case metadata, movements) to show case class and latest movement next to each communication. DataJud requires an API key in a header, so it would follow the same BYOK pattern.

### Internationalisation scaffold
Extract UI strings so an English interface can be offered to foreign law firms and researchers working with Brazilian cases.

## Engineering

- Add ESLint and Prettier with a pre-commit hook.
- GitHub Actions workflow running unit and end-to-end tests on every pull request.
- Lighthouse CI budget (performance, PWA, accessibility).
- Manual screen-reader test script checked in under `tests/manual/`.
- Choose and add a license.

## Ideas with revenue potential

Kept separate on purpose: the free tool should remain complete on its own.

- **Hosted monitoring for offices.** A paid tier with a small backend in a Brazilian region (the API is geo-blocked) that runs saved searches on a schedule and sends e-mail, WhatsApp Business or Telegram alerts. This is the most common request in this space and the clearest value: nobody has to remember to open the app.
- **Team workspaces.** Shared watch lists, assignment of communications to team members, "handled" status and an audit trail. Sold per seat to small firms and legal departments.
- **Deadline management add-on.** Business-day calculation with court-specific holiday calendars maintained by the project, calendar sync (Google, Outlook) and weekly digest.
- **Managed AI summaries.** For users who do not want to manage their own key: summaries and triage billed by volume, with a clear data-processing agreement.
- **API / webhook access.** A normalised, de-duplicated feed of communications per OAB or process for integration with case management systems.
- **White-label PWA** for bar association chapters (subseções da OAB) or legal-tech partners, branded and hosted for them.
- **Sponsorship / donations** via GitHub Sponsors or Pix, with a non-intrusive link on the About page, as a low-effort first step.

Any paid feature that stores user data needs a privacy policy, a data-processing agreement and LGPD compliance review before launch.
