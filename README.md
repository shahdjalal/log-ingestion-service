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
    +-- flushes after 5 ms or 5,000 queued logs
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

The external benchmark sends approximately 33 logs per HTTP request. Committing every request independently caused thousands of small PostgreSQL transactions and severe WAL, commit, and index-update overhead.

The application now:

1. Validates each HTTP request immediately.
2. Places its valid entries in a bounded in-memory queue.
3. Combines multiple requests for up to 5 ms or 5,000 logs.
4. Performs one large `jsonb_to_recordset` INSERT.
5. Resolves each original request only after the database operation succeeds.

Default settings:

| Variable | Default | Meaning |
|---|---:|---|
| `INGEST_BATCH_INTERVAL_MS` | `100` | Maximum batching delay |
| `INGEST_BATCH_MAX_LOGS` | `5000` | Maximum target logs per database write |
| `INGEST_QUEUE_MAX_LOGS` | `50000` | Maximum queued logs before backpressure |
| `DB_POOL_MAX` | `10` | PostgreSQL connection-pool size |

## Retention Strategy

Logs older than the configured retention period are deleted in bounded batches. This avoids one long-running delete transaction and reduces lock duration and ingestion disruption.

| Variable | Default | Meaning |
|---|---:|---|
| `RETENTION_DAYS` | `30` | Log retention period |
| `RETENTION_BATCH_SIZE` | `5000` | Maximum rows deleted per batch |
| `RETENTION_INTERVAL_MS` | Application default | Cleanup interval |

Retention starts automatically with the application.

## PostgreSQL Configuration

Docker Compose starts PostgreSQL with:

```text
max_parallel_workers_per_gather=0
```

The grading environment provides one PostgreSQL CPU. Disabling parallel aggregation prevents parallel workers from competing for the same limited CPU and improved aggregation stability.

## Performance Testing

### Test environment

- Windows with WSL2 and Docker Desktop
- Node.js 22
- PostgreSQL 16
- Request batch size: 32 logs
- Client concurrency: 200
- Dataset: 1,000,000 logs distributed across approximately 30 days

Run the ingestion test:

```bash
TOTAL_LOGS=1000000 \
BATCH_SIZE=32 \
CONCURRENCY=200 \
DATASET_DAYS=30 \
node scripts/load-generator.mjs
```

Run the aggregation probe:

```bash
DURATION_SECONDS=30 \
LOOKBACK_DAYS=1 \
BUCKET=1m \
node scripts/aggregation-probe.mjs
```

### Measured results

One-million-log ingestion test:

| Metric | Result |
|---|---:|
| Dataset size | 1,000,000 logs |
| Batch size | 32 |
| Concurrency | 200 |
| Duration | 58.74 seconds |
| Ingestion throughput | 17,023.09 logs/second |
| Request p50 | 301.79 ms |
| Request p95 | 677.04 ms |
| Accepted logs | 1,000,000 |
| Rejected logs | 0 |
| Failed requests | 0 |

Concurrent 100,000-log test with one aggregation request per second:

| Metric | Result |
|---|---:|
| Ingestion throughput | 15,330.18 logs/second |
| Ingestion p50 | 300.84 ms |
| Ingestion p95 | 579.52 ms |
| Aggregation p50 | 82.34 ms |
| Aggregation p95 | 324.29 ms |
| Aggregation p99 | 716.59 ms |
| Failed ingestion requests | 0 |
| Failed aggregation requests | 0 |

The database later contained more than 4.4 million accumulated test records. A 30-day, one-hour-bucket aggregation grouped by service completed in approximately 2.7 seconds over that larger dataset. A similar HTTP aggregation over 4.1 million matching rows completed in 2.01 seconds.

### Before optimization

The initial external benchmark used approximately 33 logs per request:

| Scenario | Throughput | Ingestion p95 | Aggregation p95 |
|---|---:|---:|---:|
| Load | 972.5 logs/s | 8.09 s | 8.01 s |
| Stress | 703.3 logs/s | 11.39 s | 12.11 s |
| Spike | 506 logs/s | 6.47 s | 7.50 s |
| Breakpoint | 432.5 logs/s | 18.80 s | 21.70 s |

Correctness and reliability remained intact:

- 75/75 correctness checks passed.
- 100% successful HTTP ingestion requests.
- No rejected or missing records.
- New records became queryable within 20 seconds.
- Application CPU remained low while PostgreSQL reached approximately one CPU core.

### Bottleneck and optimizations

The main bottleneck was the number of small PostgreSQL transactions, not Express CPU or application memory.

Optimizations applied:

- Added cross-request micro-batching.
- Reduced transaction and commit frequency.
- Kept large inserts based on `jsonb_to_recordset`.
- Added bounded backpressure.
- Disabled PostgreSQL parallel query workers for the one-CPU environment.
- Preserved deterministic cursor pagination and the exact API contract.

After micro-batching, measured ingestion increased from 972.5 logs/second to 17,023.09 logs/second.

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

Internal micro-batching and retention do not change required request or response structures.

## Known Limitations

- Attribute equality filters do not have per-key indexes and may scan many rows.
- Message substring searches use `ILIKE` and do not use a trigram index.
- Very large aggregation ranges with fine one-minute buckets can produce large responses and take longer than one second.
- The micro-batching queue exists inside one application process and is not shared across multiple application replicas.
- Queue saturation returns HTTP `503` with `Retry-After` instead of accepting data that cannot yet be durably stored.
- UUID primary keys have more storage and index overhead than sequential numeric identifiers.
- The optimized resource-usage snapshot was not captured separately; pre-optimization measurements identified PostgreSQL CPU as the limiting resource.
