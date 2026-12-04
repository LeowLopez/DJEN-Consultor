# Architecture

## Constraints

- **Static hosting only.** No server of our own, so no secrets, no proxy, no user data on our side.
- **No build step.** Native ES modules, plain CSS. Anyone can read, fork and host it.
- **Mobile first-class.** Installable PWA, works offline for everything that does not need the API.

## Modules

```
            consulta.js  (page controller: DOM, events, rendering)
           /     |      \          \
 search-state  model   export    storage (IndexedDB)
      |          |        \
     api ---- sanitize   vendor/jspdf (lazy)
      |
    utils
```

`app.js` is loaded by every page and owns cross-cutting UI: theme, navigation, toasts, dialogs, connectivity banner, service worker registration and the install prompt.

Everything below `consulta.js` is free of DOM access except `sanitizeToFragment`, `buildPdf` and `storage.js`. That keeps validation, URL handling, request planning, normalisation, filtering and CSV/JSON building testable in plain Node.

## Search flow

1. `readForm()` turns the form into a model object.
2. `validateModel()` returns field-level errors and non-blocking warnings. Errors are shown next to each field and summarised at the top with links.
3. `planQueries()` expands the model into an ordered list of API queries (one per process number, one per OAB suffix, or a single name query).
4. Each query goes through `DjenClient.searchAll()`, which paginates and pushes every request through the shared throttled queue. Waiting states are reported through an `onWait` callback that drives the progress box.
5. Items are normalised (`normalizeItem`), de-duplicated by id, and filtered again on the client for parameters the API may ignore.
6. The IndexedDB "seen" index marks which communications are new. Badges only appear if the same search signature ran before on that device, so a first run does not label everything as new.
7. Results and the query are stored in the history (last 15 runs), which can be reopened offline.

Fatal conditions (geo-block, repeated 429, circuit breaker, offline) stop the batch. Results collected so far are kept and the processes that were not queried are listed with a retry button.

## State in the URL

The search form is mirrored to the query string (`?modo=oab&oab=12345&uf=RS&inicio=...`) so a search can be bookmarked or shared. Only the fields of the active mode are written. Links from the first version (`processNumbers`, `startDate`, `filterTribunal`...) are still accepted.

Opening a shared link fills the form but does **not** run the search. The user confirms with one click. This avoids triggering hundreds of API calls from a pasted link and avoids an unexpected change of context (WCAG 3.2.2). The home page quick search adds `executar=1` to run immediately, since the user just submitted it.

## Storage

| Store | Key | Contents |
| --- | --- | --- |
| `searches` | uuid | Saved searches (name and query string). The date range is re-anchored to today when run. |
| `history` | uuid | Last 15 runs with normalised results. |
| `seen` | communication id | Timestamp; pruned to 20,000 entries. |
| `settings` | key | Reserved. |

IndexedDB was chosen over `localStorage` because results can exceed the ~5 MB `localStorage` quota and because synchronous storage calls block the main thread on low-end phones. If IndexedDB is unavailable (some private modes), an in-memory map is used and the user is told data will not persist.

Two small values stay in `localStorage` because they must be read synchronously: the theme (applied before first paint) and the API cooldown timestamp.

Searches saved by the first version under `localStorage.savedSearches` are migrated on first load.

## Offline and updates

`sw.js` precaches the app shell. Navigations are network-first with cache fallback; static files are cache-first under a versioned cache name. Requests to the DJEN API are cross-origin and never intercepted or cached by the service worker.

When a new service worker is waiting, the page shows "Há uma nova versão disponível" with a button that activates it and reloads. The first install does not trigger a reload.

## Rendering

Process cards are rendered in chunks of 40 with a "show more" button to keep long result lists responsive. Text from the API is never passed to `innerHTML`: values go through `escapeHtml`, and the HTML body of a communication goes through the allowlist sanitiser before being appended as a DOM fragment. Search highlighting walks text nodes and wraps matches in `<mark>`, so it cannot alter markup.

## Third-party code

Only jsPDF, vendored in `vendor/` and loaded on demand when the user asks for a PDF. Icons are a local SVG sprite. There are no runtime CDN requests, which keeps the CSP strict and the app usable offline.
