# FinDeependence Trading Portal

Indian equity market intelligence and quantitative research platform. **Read-only / paper-trading decision support.
Not investment advice; not SEBI-registered research.** Market data from NSE is delayed (1–3 min for live snapshots,
end-of-day for history) and is never presented as real-time.

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Audit of repository and data connectors → [docs/AUDIT.md](docs/AUDIT.md) | Done |
| 2 | Data foundation: schemas, NSE providers, validation, corporate actions, storage, ingestion → [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md) | Done (live run pending, see audit §4) |
| 3–9 | Analytics engines, signals, backtesting, web app, portfolio, alerts, hardening | Planned |

## Layout

```
packages/core    domain schemas (zod), IST time, freshness, INR formatting
packages/data    MCP client, NSE bhavcopy + live providers, StockScans parsers, data-quality checks
packages/db      Postgres schema (Drizzle), migrations, idempotent repositories, lineage
apps/ingest      ingestion CLI / scheduled jobs
```

## Develop

```bash
corepack enable && pnpm install
cp .env.example .env        # server-side settings; never commit .env
pnpm check                  # typecheck + lint + unit/integration tests
pnpm ingest status
```

Requires Node 22+. Tests use recorded real responses (see `packages/data/src/__fixtures__`) and an in-memory
Postgres (PGlite); `pnpm test:live` calls the real NSE endpoints.
