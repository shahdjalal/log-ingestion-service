const baseUrl = process.env.BASE_URL ?? "http://localhost:8080";

const durationSeconds = Number(process.env.DURATION_SECONDS ?? 60,);

const lookbackDays = Number(
  process.env.LOOKBACK_DAYS ?? 30,
);

const bucket = process.env.BUCKET ?? "1h";
const allowedBuckets = ["1m", "5m", "1h", "1d"];

if (!allowedBuckets.includes(bucket)) {
  throw new Error(
    "BUCKET must be one of: 1m, 5m, 1h, 1d",
  );
}

const requestIntervalMs = 1_000;

if(!Number.isInteger(durationSeconds) || durationSeconds <= 0){
throw new Error("DURATION_SECONDS must be a positive integer",);
}

if (
  !Number.isInteger(lookbackDays) ||
  lookbackDays <= 0
) {
  throw new Error(
    "LOOKBACK_DAYS must be a positive integer",
  );
}

function delay(milliseconds){
return new Promise((resolve) => {
 setTimeout(resolve, milliseconds);
});
}

function percentile(sortValues, percentage) {
 if(sortValues.length ===0){
  return 0;

 }

const index = Math.max(0, Math.ceil((percentage / 100) * sortValues.length,) - 1, );

return sortValues[index];
}

async function main() {
 const testStartedAt = Date.now();
 const testEndsAt = testStartedAt + durationSeconds * 1_000;
const since = new Date(
  testStartedAt -
    lookbackDays * 24 * 60 * 60 * 1_000,
).toISOString();
 const until = new Date(testEndsAt + 60_000, ).toISOString();

 const parameters = new URLSearchParams({ since, until, bucket, group_by: "service",})

 const url = `${baseUrl}/logs/aggregate?${parameters}`;

 const latencies =[];
 const pendingRequests = [];
 let attemptedRequests= 0;
 let failedRequests = 0;
 let  nextRequestAt = testStartedAt;

  console.log("Aggregation probe configuration:");
  console.log(`Base URL: ${baseUrl}`);
  console.log(`Duration: ${durationSeconds} seconds`);
console.log(`Lookback: ${lookbackDays} days`);  
console.log("Query rate: 1 request/second");
  console.log(`Since: ${since}`);
  console.log(`Until: ${until}`);
console.log(`Bucket: ${bucket}`);

while (Date.now() < testEndsAt) {
 const waitTime = nextRequestAt - Date.now();

 if(waitTime > 0){
  await delay(waitTime);
}

 if(Date.now() >= testEndsAt){
  break;
}

 nextRequestAt += requestIntervalMs;
 attemptedRequests += 1;

 
const requestPromise = (async () => {
  const requestStartAt = performance.now();

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(30_000),
    });

    const latency = performance.now() - requestStartAt;

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const body = await response.json();

    if (!Array.isArray(body.buckets)) {
      throw new Error("response does not contain buckets");
    }

    latencies.push(latency);
  } catch (error) {
    failedRequests += 1;
    console.error(`Aggregation request failed: ${error}`);
  }
})();

pendingRequests.push(requestPromise);

}

await Promise.all(pendingRequests);

const sortedLatencies = latencies.toSorted((a,b) => a-b);

  console.log("\nAggregation probe results:");
  console.log(
    `Attempted requests: ${attemptedRequests}`,
  );
  console.log(
    `Successful requests: ${latencies.length}`,
  );
  console.log(
    `Failed requests: ${failedRequests}`,
  );

  if (sortedLatencies.length > 0) {
    console.log(
      `Aggregation p50: ${percentile(sortedLatencies, 50).toFixed(2)} ms`,
    );
    console.log(
      `Aggregation p95: ${percentile(sortedLatencies, 95).toFixed(2)} ms`,
    );
    console.log(
      `Aggregation p99: ${percentile(sortedLatencies, 99).toFixed(2)} ms`,
    );

  console.log(
      `Aggregation max: ${sortedLatencies.at(-1).toFixed(2)} ms`,
    );
  }

  if (failedRequests > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Aggregation probe failed:", error);
  process.exit(1);
});
