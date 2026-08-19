const baseUrl = process.env.BASE_URL ?? "http://localhost:8080";

function readPositiveInteger(name,  defaultValue){
 const value = Number(process.env[name] ?? defaultValue);

 if(!Number.isInteger(value) || value <=0){
  throw new Error (`${name} must be a positive integer`);
}


 return value;
}

const totalLogs = readPositiveInteger(
 "TOTAL_LOGS",
 10_000,
);

const batchSize = readPositiveInteger(
 "BATCH_SIZE",
 200,
);

const concurrency = readPositiveInteger(
 "CONCURRENCY",
 10,
);

const datasetDays = readPositiveInteger(
  "DATASET_DAYS",
  30,
);

const dayMilliseconds = 24 * 60 * 60 * 1_000;
const retentionSafetyMilliseconds = 15 * 60 * 1_000;
const datasetEndTimestamp = Date.now();

const datasetSpanMilliseconds = Math.max(
  0,
  datasetDays * dayMilliseconds -
    retentionSafetyMilliseconds,
);

const levels = ["debug", "info", "warn", "error"];

const services = ["auth", "checkout", "payments", "orders", "notifications",];

function createLog(index) {
const timestampOffset =
  totalLogs <= 1
    ? datasetSpanMilliseconds
    : Math.floor(
        (index / (totalLogs - 1)) *
          datasetSpanMilliseconds,
      );
 return{

timestamp: new Date(
  datasetEndTimestamp -
    datasetSpanMilliseconds +
    timestampOffset,
).toISOString(),
  level: levels[index % levels.length],
  service: services[index % services.length],
  message: `load test message ${index}`,
  attributes: {
      request_id: `request-${index}`,
      region: index % 2 === 0 ? "eu-west" : "us-east",
      duration_ms: index % 1000,
      cached: index % 2 === 0,
    },
  };
}

function createBatch(startIndex, count){
 return Array.from(
  {length: count},
  (_, offset) => createLog(startIndex + offset),
);
}

let nextIndex = 0;
let acceptedLogs = 0;
let rejectedLogs = 0;
let failedRequests = 0;
const requestLatencies = [];

async function worker(workerId) {
  while (true) {
    const startIndex = nextIndex;

    if (startIndex >= totalLogs) {
      return;
    }

    const count = Math.min(
      batchSize,
      totalLogs - startIndex,
    );

    nextIndex += count;

    const logs = createBatch(startIndex, count);
    const requestStartedAt = performance.now();

    try {
      const response = await fetch(`${baseUrl}/logs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ logs }),
      });

      const latency =
        performance.now() - requestStartedAt;

      requestLatencies.push(latency);

      if (response.status !== 200) {
        failedRequests += 1;

        const responseBody = await response.text();

        console.error(
          `Worker ${workerId}: request failed with ${response.status}: ${responseBody}`,
        );

        continue;
      }

      const responseBody = await response.json();

      acceptedLogs += Number(responseBody.accepted ?? 0);

      rejectedLogs += Array.isArray(responseBody.rejected)
        ? responseBody.rejected.length
        : 0;
    } catch (error) {
      failedRequests += 1;

      console.error(
        `Worker ${workerId}: network error`,
        error,
      );
    }
  }
}

function percentile(values, percentage) {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort(
    (first, second) => first - second,
  );

  const index = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * percentage) - 1,
  );

  return sorted[index];
}

async function runLoadTest() {
  const testStartedAt = performance.now();

  await Promise.all(
    Array.from(
      { length: concurrency },
      (_, workerId) => worker(workerId),
    ),
  );

  const durationSeconds =
    (performance.now() - testStartedAt) / 1000;

  const ingestionRate =
    acceptedLogs / durationSeconds;

  console.log("\nLoad test results:");
  console.log(`Duration: ${durationSeconds.toFixed(2)} seconds`);
  console.log(`Accepted logs: ${acceptedLogs}`);
  console.log(`Rejected logs: ${rejectedLogs}`);
  console.log(`Failed requests: ${failedRequests}`);
  console.log(
    `Ingestion rate: ${ingestionRate.toFixed(2)} logs/second`,
  );
  console.log(
    `Request p50: ${percentile(requestLatencies, 0.50).toFixed(2)} ms`,
  );
  console.log(
    `Request p95: ${percentile(requestLatencies, 0.95).toFixed(2)} ms`,
  );

  if (
    acceptedLogs !== totalLogs ||
    rejectedLogs > 0 ||
    failedRequests > 0
  ) {
    process.exitCode = 1;
  }
}

runLoadTest().catch((error) => {
  console.error("Load test failed:", error);
  process.exit(1);
});

console.log("Load generator configuration:");
console.log(`Base URL: ${baseUrl}`);
console.log(`Total logs: ${totalLogs}`);
console.log(`Batch size: ${batchSize}`);
console.log(`Concurrency: ${concurrency}`);
console.log(
  `Expected requests: ${Math.ceil(totalLogs / batchSize)}`,
);
