# DJEN API notes

The app consumes one endpoint of the CNJ's Comunica PJe service:

```
GET https://comunicaapi.pje.jus.br/api/v1/comunicacao
```

No authentication. Responses are JSON. The official Swagger lives at `https://comunicaapi.pje.jus.br/swagger/index.html`, but several behaviours below are not documented there; they come from field reports by other integrators and from testing. Treat anything marked *observed* as subject to change.

## Query parameters

| Parameter | Format | Notes |
| --- | --- | --- |
| `dataDisponibilizacaoInicio` | `YYYY-MM-DD` | Start of the availability window. The app always sends it. |
| `dataDisponibilizacaoFim` | `YYYY-MM-DD` | End of the window, inclusive. |
| `numeroProcesso` | 20 digits, no mask | `5001928-95.2019.4.04.7109` is sent as `50019289520194047109`. |
| `numeroOab` | string | **Exact match.** Courts store some numbers with a suffix (`-A`, `-N`, `-B`, `-E`, `-S`, `-O`); the plain number misses those. |
| `ufOab` | two-letter state | Use together with `numeroOab`. |
| `nomeParte` | free text | Spelling depends on the court. |
| `nomeAdvogado` | free text | Same caveat. Prefer OAB. |
| `siglaTribunal` | e.g. `TJSP`, `TRF4`, `TRT2` | Good for partitioning large result sets. |
| `meio` | `D` or `E` | Electronic gazette or edital. |
| `pagina` | integer from 1 | *Observed*, not in Swagger. |
| `itensPorPagina` | integer | *Observed*, not in Swagger. See below. |

The first version of this app sent the filters as `Tribunal`, `NomeParte`, `NumeroOab` and so on. The API ignores unknown parameters without an error, so those filters silently did nothing. The names above are the ones the client uses now (`js/api.js`, `buildQuery`).

## Response

```json
{
  "status": "success",
  "message": "...",
  "count": 123,
  "items": [ { ... } ]
}
```

Item fields seen in practice (the API mixes snake_case and camelCase and is not versioned, so the client reads every field defensively in `js/model.js`):

| Field | Meaning |
| --- | --- |
| `id` | Numeric id. Used for de-duplication. |
| `hash` | Id used by the certificate endpoint. |
| `numero_processo` / `numeroProcesso` | 20-digit number. |
| `numeroprocessocommascara` | Masked number. |
| `data_disponibilizacao` | `YYYY-MM-DD` (older payloads used `DD/MM/YYYY` or `datadisponibilizacao`). |
| `siglaTribunal`, `nomeOrgao`, `nomeClasse` | Court, court body, case class. |
| `tipoComunicacao` | `Intimação`, `Citação`, `Edital`, `Lista de distribuição`, ... |
| `tipoDocumento` | `Despacho`, `Decisão`, `Sentença`, ... |
| `meio`, `meiocompleto` | Publication medium, code and label. |
| `texto` | **Raw HTML from the court system.** Must be sanitised. |
| `link` | URL of the document on the court's site. |
| `status`, `motivo_cancelamento` | Cancelled communications may reappear with a reason. |
| `destinatarios[]` | `{ nome, polo }`, where `polo` is `A` (active) or `P` (passive). |
| `destinatarioadvogados[]` | `{ advogado: { nome, numero_oab, uf_oab } }`. |

### Certificate

```
GET https://comunicaapi.pje.jus.br/api/v1/comunicacao/{hash}/certidao
```

Returns the official PDF certifying the publication. The app links to it from each result; it also requires a Brazilian IP.

## Limits and failure modes

| Behaviour | What happens | How the client responds |
| --- | --- | --- |
| Rate limit per IP | HTTP 429, sometimes with `Retry-After` | Waits `Retry-After` or 60 s, shows a countdown, stores the cooldown in `localStorage` so a reload does not retry early, raises the request gap to 2.5 s. Gives up after 3 consecutive 429s on one query. |
| Burst errors | HTTP 500/502/503 (*observed* as an alternative to 429) | Up to 2 retries with 2 s and 4 s back-off. |
| Geo-block | HTTP 403 from CloudFront for non-Brazilian IPs, including VPNs | Stops the batch immediately and tells the user to disable VPN/proxy. |
| Page size too large | `count` filled, `items: []`, no error (*observed*) | Retries page 1 with 50, then 5 items per page, and keeps the size that worked. |
| Result cap | `count` appears to stop around 10,000 | Stops after 30 pages per query and tells the user to narrow the search. |
| Slow responses | Requests hang | 20 s timeout per request, retried like a 5xx. |
| Repeated failures | | After 3 consecutive network/5xx failures the batch pauses (circuit breaker) and partial results are kept. |
| Unknown parameters | Ignored silently | Text filters are also applied client-side as a safety net. |

### Request pacing

All requests go through one promise queue in `DjenClient`. The minimum gap between request starts is 1 s, or 2.5 s after a 429 or when `X-RateLimit-Remaining` is 2 or less (if CORS exposes that header). A batch of 120 process numbers therefore takes about two minutes. That is deliberate: getting an office IP blocked costs far more time than waiting.

The app never fans out in parallel and never rotates origins or proxies to get around the limit. Doing so would be abusive towards a public service.

### Dates

The DJEN calendar follows Brasília time. Date presets and "today" are computed with `Intl.DateTimeFormat` in `America/Sao_Paulo`; using `toISOString()` (UTC) would move the date forward after 21:00 local time.

The date the API returns is the *availability* date. Under Law 11.419/2006, art. 4, the legal publication date is the next business day, and deadlines start the business day after that. The UI says this next to the date fields.

## Sources

- CNJ Comunica PJe Swagger: `https://comunicaapi.pje.jus.br/swagger/index.html`
- Field notes from other integrators: [rvsanches/skills-datajud-djen](https://github.com/rvsanches/skills-datajud-djen) (pagination, OAB suffixes, geo-block, 500 under burst), [fastphoenixx/explorador-djen](https://github.com/fastphoenixx/explorador-djen) (429 with one-minute wait).
