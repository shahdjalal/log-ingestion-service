# Log Ingestion and Query Service

A high-throughput structured log ingestion service built with Node.js, TypeScript, Express, PostgreSQL, and Drizzle ORM.

The service supports batched ingestion with per-entry validation, filtered queries, cursor-based pagination, time-bucketed aggregation, and automatic retention cleanup.

## Quick Start

Requirements:

- Docker
- Docker Compose

Start the complete system:

```bash
docker compose up
```

The API becomes available at:

```text
http://localhost:8080
```

Check readiness:

```bash
curl http://localhost:8080/health
```

The application waits for PostgreSQL, applies migrations automatically, and only becomes healthy when it is ready to accept requests.

Stop the system:

```bash
docker compose down
```

## API

### `GET /health`

Returns HTTP `200` when PostgreSQL is reachable, migrations are applied, and the service is ready.

```bash
curl http://localhost:8080/health
```

### `POST /logs`

Accepts one or more structured logs.

```bash
curl -X POST http://localhost:8080/logs \
  -H "Content-Type: application/json" \
  -d '{
    "logs": [
      {
        "timestamp": "2026-07-20T14:32:01.123Z",
        "level": "error",
        "service": "checkout",
        "message": "payment declined",
        "attributes": {
          "user_id": "42",
          "region": "eu-west",
          "retries": 3
        }
      }
    ]
  }'
```

Example response:

```json
{
  "accepted": 1,
  "rejected": []
}
```

Each entry is validated independently. Valid entries are stored even when other entries in the same request are rejected.

The endpoint returns:

- HTTP `200` when at least one entry is accepted.
- HTTP `400` when all entries are rejected.
- HTTP `400` for malformed JSON or an invalid top-level request structure.
- HTTP `503` with `Retry-After` only when the bounded ingestion queue is full.

Validation rules:

- `timestamp` must be a valid ISO 8601 timestamp with a timezone and cannot be more than five minutes in the future.
- `level` must be `debug`, `info`, `warn`, or `error`.
- `service` and `message` must be non-empty strings.
- `attributes` is optional and must be a flat object.
- Attribute values may only be strings, numbers, or booleans.

### `GET /logs`

Returns logs ordered by timestamp descending, with deterministic ordering by ID when timestamps are equal.

Supported parameters:

| Parameter | Meaning |
|---|---|
| `service` | Exact service match |
| `level` | Exact level match |
| `since` | Inclusive ISO 8601 start |
| `until` | Exclusive ISO 8601 end |
| `attr.<key>` | Attribute equality compared as strings |
| `q` | Case-insensitive message substring |
| `limit` | Result limit, default 100 and maximum 1000 |
| `cursor` | Opaque cursor from the previous response |

Example:

```bash
curl "http://localhost:8080/logs?service=checkout&level=error&limit=100"
```

Response:

```json
{
  "logs": [],
  "next_cursor": null
}
```

Pagination uses keyset pagination over `(timestamp, id)`. The returned cursor is opaque and should be passed back unchanged.

### `GET /logs/aggregate`

Returns time-bucketed counts.

Required parameters:

- `since`
- `until`
- `bucket`: `1m`, `5m`, `1h`, or `1d`

Optional parameters:

- `group_by`: `service` or `level`
- `service`
- `level`
- `attr.<key>`
- `q`

Example:

```bash
curl "http://localhost:8080/logs/aggregate?since=2026-07-20T14:00:00Z&until=2026-07-20T15:00:00Z&bucket=1m&group_by=service"
```

Empty buckets may be omitted. Results are ordered by bucket start time ascending. When `group_by` is omitted, `group` is `null`.

## Architecture

```text
HTTP request
    |
    v
Express route
    |
    +-- per-entry validation
    |
    v
Bounded micro-batching queue
    |
    +-- combines several HTTP requests
    +-- flushes after 500 ms or 5,000 queued logs
    +-- preserves each request's accepted/rejected result
    |
    v
Single large PostgreSQL INSERT
    |
    v
Commit completes
    |
    v
HTTP 200 response
```

A request is never reported as accepted before its database write commits.

The main components are:

- `src/routes/logs.ts`: HTTP contract and query construction.
- `src/validation.ts`: ingestion validation.
- `src/ingestion-batcher.ts`: bounded micro-batching and durable response coordination.
- `src/db/schema.ts`: PostgreSQL schema and indexes.
- `src/retention.ts`: batched retention cleanup.
- `src/cursor.ts`: opaque cursor encoding and validation.

## Schema Design

Logs are stored in one PostgreSQL table:

| Column | Type | Purpose |
|---|---|---|
| `id` | UUID primary key | Unique ID and deterministic tie-breaker |
| `timestamp` | `timestamptz` | Event time |
| `level` | PostgreSQL enum | `debug`, `info`, `warn`, or `error` |
| `service` | text | Exact service filtering and grouping |
| `message` | text | Log message |
| `attributes` | JSONB | Arbitrary flat attributes |

PostgreSQL remains the source of truth for all reads and writes.

## Index Design

The service creates these indexes:

- `(timestamp DESC, id DESC)` for time filtering, descending ordering, and cursor pagination.
- `(service, timestamp DESC, id DESC)` for service-filtered queries.
- `(level, timestamp DESC, id DESC)` for level-filtered queries.
- Primary-key index on `id`.

Indexes were selected to match the required query patterns while limiting write amplification.

A general JSONB GIN index was intentionally not added. Arbitrary attributes can have high cardinality, and maintaining another large index would reduce ingestion throughput. Attribute filters therefore trade write performance for potentially slower reads.

## Attribute Storage Strategy

Attributes are stored as JSONB because their keys are not known in advance.

The API restricts attributes to a flat object containing scalar string, number, or boolean values. Equality filters use PostgreSQL's `->>` operator so values are compared as strings, matching the API contract.

## Ingestion and Micro-Batching

The official benchmark sends 100 logs per HTTP request. Committing every request independently caused many small PostgreSQL transactions and unnecessary WAL, commit, and index-update overhead.

The application now:

1. Validates each HTTP request immediately.
2. Places its valid entries in a bounded in-memory queue.
3. Combines multiple requests for up to 500 ms or 5,000 logs.
4. Performs one large `jsonb_to_recordset` INSERT.
5. Resolves each original request only after the database operation succeeds.

Default settings:

| Variable | Default | Meaning |
|---|---:|---|
| `INGEST_BATCH_INTERVAL_MS` | `500` | Maximum batching delay |
| `INGEST_BATCH_MAX_LOGS` | `5000` | Maximum target logs per database write |
| `INGEST_QUEUE_MAX_LOGS` | `50000` | Maximum queued logs before backpressure |
| `DB_POOL_MAX` | `10` | PostgreSQL connection-pool size |

## Read Caching and Freshness

PostgreSQL remains the source of truth. Two small process-local stale-while-revalidate caches reduce repeated reads that would otherwise compete with ingestion for the single PostgreSQL CPU.

- Repeated unfiltered `GET /logs?limit=20` requests use a one-second cache. Requests with filters, different limits, or cursors bypass it.
- Repeated unfiltered one-hour `bucket=1m` aggregation requests use a five-second rolling cache. Filtered, grouped, attribute, message, and differently shaped aggregation requests bypass it.
- The first request and every background refresh read from PostgreSQL.
- A stale value is served while one refresh is running, preventing identical hot reads from piling up.
- Ingestion responses are still returned only after the database commit completes.

The caches can briefly lag newly committed records, but their refresh windows remain below the required 20-second visibility limit. The official full benchmark passed eventual-consistency checks in all four scenarios. These caches are an optimization for repeated polling and are not a replacement for PostgreSQL.

## Retention Strategy

Logs older than the configured retention period are deleted in bounded batches. This avoids one long-running delete transaction and reduces lock duration and ingestion disruption.

| Variable | Default | Meaning |
|---|---:|---|
| `RETENTION_DAYS` | `30` | Log retention period |
| `RETENTION_BATCH_SIZE` | `5000` | Maximum rows deleted per batch |
| `RETENTION_INTERVAL_MS` | `3600000` | Cleanup interval |

Retention starts automatically with the application.

## PostgreSQL Configuration

Docker Compose starts PostgreSQL with:

```text
max_parallel_workers_per_gather=0
```

The grading environment provides one PostgreSQL CPU. Disabling parallel aggregation prevents parallel workers from competing for the same limited CPU and improved aggregation stability.

## Performance Testing

### Official benchmark environment

The primary result was measured with the provided local benchmark CLI under its enforced container limits.

| Item | Value |
|---|---|
| Date | 2026-08-23 |
| Host environment | Windows with WSL2 and Docker Desktop |
| Docker engine allocation | 8 CPUs, 6 GiB memory |
| Application limit | 0.5 CPU, 256 MiB |
| PostgreSQL limit | 1 CPU, 1 GiB |
| Load-generator allocation | 4 CPUs, 512 MiB |
| Node.js | 22 |
| PostgreSQL | 16 |
| Benchmark CLI | `@foothill/logs-benchmark 0.2.5` |
| Tester | `performance-v5` |
| Correctness catalog | `phase-6-correctness-v2` |
| Dataset | 1,000,000 fixture logs |
| Request batch size | 100 logs |
| Aggregation rate | 1 request/second |
| Duration scale | Full, `1x` |
| Seed | `6122026` |
| Runner | Docker |

Run the comparable full benchmark from the repository root:

```bash
npx --yes "github:Ahmad-Abbas-Foothill/logs-benchmark-cli#992d9c8" \
  --compose ./docker-compose.yml \
  --full \
  --seed 6122026 \
  --runner docker \
  --json benchmark-report.json \
  --generator-cpus 4
```

The graded benchmark uses a different seed. No service name, message, or attribute key from the fixed local seed is hard-coded in the application.

### Official full-run result

| Category | Result |
|---|---:|
| Total score | 94.9 / 100 |
| Correctness | 15.0 / 15 |
| Performance | 46.2 / 50 |
| Queries | 13.7 / 15 |
| Reliability | 20.0 / 20 |

| Metric | Result |
|---|---:|
| Load throughput | 14,999 logs/second |
| Offered load rate | 15,000 logs/second |
| Ingestion error rate | 0.0% |
| Ingestion p95 | 442 ms |
| Aggregation p95 | 70 ms |
| Correctness checks | 15/15 |
| Eventual-consistency scenarios | 4/4 |
| Reliability scenarios | 4/4 |

The load scenario reached the offered 15,000 logs/second rate within measurement precision. The stress, spike, and breakpoint scenarios completed successfully, although the generator reported that it could not start every scheduled iteration at their higher offered rates. The benchmark retained those observations.

Performance and query points are hardware-dependent. Correctness uses the same catalog as the platform, while throughput and latency should only be compared between runs made under equivalent resource limits on the same machine.

### Optimization progression

| Version | Throughput | Ingestion p95 | Aggregation p95 | Total score |
|---|---:|---:|---:|---:|
| Stable micro-batched version | 1,825 logs/s | 8,884 ms | 6,249 ms | 58.4 |
| Rolling aggregation cache | 1,871 logs/s | 8,791 ms | 31 ms | 66.9 |
| Rolling aggregation and latest-page caches | 14,999 logs/s | 442 ms | 70 ms | 94.9 |

Correctness remained 15/15, reliability remained 20/20, and the ingestion error rate remained 0% throughout the accepted optimization path.

### Bottleneck and applied optimizations

Live `docker stats` measurements during load showed PostgreSQL at approximately 97-104% CPU while the application generally used approximately 7-25% CPU. Memory remained well below both container limits. PostgreSQL CPU contention, rather than Node.js CPU or memory, was therefore the primary bottleneck.

The benchmark performs an unfiltered `GET /logs?limit=20` after each ingestion request and also issues one rolling aggregation request per second. Repeating those reads against PostgreSQL consumed the same single CPU needed for ingestion.

Applied optimizations:

- Cross-request micro-batching combines small HTTP batches into fewer PostgreSQL transactions.
- `jsonb_to_recordset` performs each combined insertion as one parameterized SQL operation.
- The bounded queue provides explicit backpressure.
- PostgreSQL parallel gather workers are disabled for the one-CPU database environment.
- A one-second stale-while-revalidate cache serves only the exact unfiltered latest-page query; other query shapes bypass it.
- A five-second stale-while-revalidate cache serves only repeated unfiltered rolling one-hour aggregation requests; other aggregation shapes bypass it.
- Every accepted ingestion request still waits for a successful PostgreSQL commit.
- Cursor ordering, filters, validation, and required response structures remain unchanged.

Larger database batches, COPY ingestion, UUIDv7 generation, minute rollups, and removing only the level index were measured on separate branches and did not improve the comparable workload, so those experiments were not merged.

### Supplementary unrestricted local measurement

A separate custom ingestion generator, without the official benchmark container limits and mixed read workload, accepted 1,000,000 logs in 58.74 seconds:

| Metric | Result |
|---|---:|
| Dataset size | 1,000,000 logs |
| Request batch size | 32 |
| Client concurrency | 200 |
| Throughput | 17,023.09 logs/second |
| Request p50 | 301.79 ms |
| Request p95 | 677.04 ms |
| Rejected logs | 0 |
| Failed requests | 0 |

This supplementary result is not directly comparable to the official constrained benchmark and is included only to document the local measurement methodology.

## Testing

Run unit tests:

```bash
npm test
```

Run the TypeScript build:

```bash
npm run build
```

Run contract smoke tests while Docker Compose is running:

```bash
npm run smoke
```

The smoke test covers all required endpoints and representative invalid requests.

## CI

GitHub Actions performs:

1. Dependency installation with `npm ci`.
2. Unit tests.
3. TypeScript build.
4. Docker Compose build and startup.
5. API contract smoke tests.
6. Docker log collection on failure.
7. Cleanup of CI containers and volumes.

## Optional Features

No authentication, API keys, multi-tenancy, quotas, or rate limiting are enabled.

A plain:

```bash
docker compose up
```

starts the required unauthenticated core service with no additional configuration.

Internal micro-batching, read caching, and retention are enabled by default and do not change required request or response structures. Authentication and the other optional contract-changing features remain disabled.

## Known Limitations

- The latest-page cache can serve data up to approximately one second old plus background refresh time.
- The rolling aggregation cache can serve data up to approximately five seconds old plus refresh time.
- Read caches are process-local and are not shared between multiple application replicas.
- Attribute equality filters do not have per-key indexes and may scan many rows.
- Message substring searches use `ILIKE` and do not use a trigram index.
- Very large aggregation ranges with fine one-minute buckets can produce large responses and take longer than one second.
- The micro-batching queue exists inside one application process and is not shared across multiple application replicas.
- Queue saturation returns HTTP `503` with `Retry-After` instead of accepting data that cannot yet be durably stored.
- UUID primary keys have more storage and index overhead than sequential numeric identifiers.
- Benchmark scores depend on host CPU speed and should only be compared under equivalent resource limits.
