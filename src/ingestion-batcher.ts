import { pool } from "./db/index.js";
import type { LogInput } from "./types.js";

interface PendingRequest {
  logs: LogInput[];
  resolve: () => void;
  reject: (reason?: unknown) => void;
}

function readPositiveInteger(
  name: string,
  defaultValue: number,
): number {
  const value = Number(process.env[name] ?? defaultValue);

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }

  return value;
}

const flushIntervalMs = readPositiveInteger(
  "INGEST_BATCH_INTERVAL_MS",
  100,
);

const maxBatchLogs = readPositiveInteger(
  "INGEST_BATCH_MAX_LOGS",
  5_000,
);

const maxQueuedLogs = readPositiveInteger(
  "INGEST_QUEUE_MAX_LOGS",
  50_000,
);

export class IngestionQueueFullError extends Error {
  constructor() {
    super("ingestion queue is full");
    this.name = "IngestionQueueFullError";
  }
}

class IngestionBatcher {
  private readonly queue: PendingRequest[] = [];
  private queuedLogCount = 0;
  private flushTimer: NodeJS.Timeout | undefined;
  private drainPromise: Promise<void> | null = null;
  private closing = false;

  enqueue(logEntries: LogInput[]): Promise<void> {
    if (this.closing) {
      return Promise.reject(
        new Error("ingestion batcher is shutting down"),
      );
    }

    if (
      this.queuedLogCount + logEntries.length >
      maxQueuedLogs
    ) {
      return Promise.reject(new IngestionQueueFullError());
    }

    return new Promise<void>((resolve, reject) => {
      this.queue.push({
        logs: logEntries,
        resolve,
        reject,
      });

      this.queuedLogCount += logEntries.length;

      if (this.queuedLogCount >= maxBatchLogs) {
        void this.startFlush();
      } else {
        this.scheduleFlush();
      }
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.clearFlushTimer();

    while (this.queue.length > 0 || this.drainPromise) {
      if (this.queue.length > 0) {
        await this.startFlush();
      } else if (this.drainPromise) {
        await this.drainPromise;
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.drainPromise) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.startFlush();
    }, flushIntervalMs);
  }

  private clearFlushTimer(): void {
    if (!this.flushTimer) {
      return;
    }

    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
  }

  private startFlush(): Promise<void> {
    if (this.drainPromise) {
      return this.drainPromise;
    }

    this.clearFlushTimer();

    this.drainPromise = this.drain().finally(() => {
      this.drainPromise = null;

      if (this.queue.length > 0) {
        this.scheduleFlush();
      }
    });

    return this.drainPromise;
  }

  private takeNextBatch(): PendingRequest[] {
    const requests: PendingRequest[] = [];
    let selectedLogCount = 0;

    while (this.queue.length > 0) {
      const nextRequest = this.queue[0];

      if (!nextRequest) {
        break;
      }

      if (
        requests.length > 0 &&
        selectedLogCount + nextRequest.logs.length >
          maxBatchLogs
      ) {
        break;
      }

      this.queue.shift();
      requests.push(nextRequest);

      selectedLogCount += nextRequest.logs.length;
      this.queuedLogCount -= nextRequest.logs.length;

      if (selectedLogCount >= maxBatchLogs) {
        break;
      }
    }

    return requests;
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const requests = this.takeNextBatch();
      const combinedLogs: LogInput[] = [];

      for (const request of requests) {
        combinedLogs.push(...request.logs);
      }

      try {
        await this.insertLogs(combinedLogs);

        for (const request of requests) {
          request.resolve();
        }
      } catch (error) {
        for (const request of requests) {
          request.reject(error);
        }
      }
    }
  }

private async insertLogs(logEntries: LogInput[]): Promise<void> {
  const timestamps = logEntries.map(
    (logEntry) => logEntry.timestamp,
  );

  const levels = logEntries.map(
    (logEntry) => logEntry.level,
  );

  const services = logEntries.map(
    (logEntry) => logEntry.service,
  );

  const messages = logEntries.map(
    (logEntry) => logEntry.message,
  );

  const attributes = logEntries.map((logEntry) =>
    JSON.stringify(logEntry.attributes ?? {}),
  );

  await pool.query(
    `
      INSERT INTO logs (
        "timestamp",
        "level",
        "service",
        "message",
        "attributes"
      )
      SELECT
        batch.timestamp,
        batch.level,
        batch.service,
        batch.message,
        batch.attributes
      FROM unnest(
        $1::timestamptz[],
        $2::log_level[],
        $3::text[],
        $4::text[],
        $5::jsonb[]
      ) AS batch(
        timestamp,
        level,
        service,
        message,
        attributes
      )
    `,
    [
      timestamps,
      levels,
      services,
      messages,
      attributes,
    ],
  );
}
}

export const ingestionBatcher = new IngestionBatcher();
