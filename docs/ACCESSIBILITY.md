# Accessibility

Target: **WCAG 2.2 level AA**, which ABNT NBR 17225:2025 adopts as its baseline, plus the eMAG 3.1 recommendations that make sense for a non-government service. The user-facing statement, in Portuguese, is `acessibilidade.html`.

## How it is checked

- `npm run test:e2e` runs axe-core (tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) on every page in the light, dark and high-contrast themes, on the results view and on the export dialog. The suite also checks reflow at 320 px, keyboard focus after validation errors, and the mobile menu's `aria-expanded` state.
- Manual passes with keyboard only, NVDA + Firefox and TalkBack + Chrome are recommended before each release. Automated tools catch roughly a third of real issues.

## Notes by area

### Structure and navigation
- One `h1` per page, headings in order. Court HTML may contain `h1`–`h6`; the sanitiser converts them to bold paragraphs so they do not break the outline.
- Landmarks: `header`, `nav` (labelled "Principal" and "Rodapé"), `main`, `aside` for the search panel, `footer`.
- Skip links at the top of every page with eMAG access keys: `1` content, `2` menu, `3` search form, `4` footer. They are documented on the accessibility page.
- The current page in the menu has `aria-current="page"` and a visual marker that does not rely on colour alone.
- Links that open a new window say so in visually hidden text.

### Forms
- Every control has a visible `<label>`. Hints are tied with `aria-describedby`.
- On submit, invalid fields get `aria-invalid="true"` and an inline message; an error summary with links to each field receives focus (WCAG 3.3.1, 3.3.3).
- Non-blocking warnings (ignored numbers with bad check digits, future end date) use a polite status region.
- The process-number counter updates live (polite) as the user types.
- Search modes are a radio group styled as a segmented control, so arrow keys work as expected.

### Feedback and timing
- Progress, waits and completion are announced through `role="status"` regions. During a rate-limit wait the visible countdown updates every second but the live region only every 10 seconds, so screen readers are not flooded.
- Toasts: success and info leave after 5 s but pause on hover or focus; errors stay until dismissed (WCAG 2.2.1).
- No content changes context on its own. Shared links fill the form and wait for the user.

### Dialogs
- Native `<dialog>` with `showModal()`: focus is trapped, `Esc` closes, and focus returns to the opener.

### Visual
- Colour pairs meet 4.5:1 for text and 3:1 for UI components in both light and dark themes. Form borders use a stronger grey for 1.4.11.
- High-contrast theme (black, white, yellow, cyan) with underlined links and bordered controls, as eMAG suggests.
- Focus indicator: 3 px solid outline with offset, in a colour distinct from the brand green.
- Targets are at least 44 × 44 px for primary controls and never below 24 × 24 px (WCAG 2.5.8).
- Layout reflows to 320 px wide without horizontal scrolling; text can be enlarged to 200%.
- `prefers-reduced-motion` disables animations; `forced-colors` mode keeps borders visible.

### Content
- Plain Portuguese for every error, with what to do next. The help page explains common situations (403, rate limit, availability vs publication date).

## Known gaps

- **Court-provided text** can be poorly structured (tables without headers, text in capitals). The app does not rewrite it.
- **Generated PDF** has language, title and clickable links but is not tagged (PDF/UA). The CSV export and the browser's print view are the accessible alternatives, and the statement says so.
- **External documents** (court document and CNJ certificate) are outside the project's control.

## eMAG items considered not applicable

- Government accessibility bar and "Acessibilidade" link to the gov.br page: replaced by this project's own statement page.
- Mandatory site map page: the site has five pages, all linked from the header and footer.
