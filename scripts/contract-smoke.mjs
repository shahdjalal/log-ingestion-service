const baseUrl = process.env.BASE_URL ?? "http://localhost:8080";

async function main(){

const response = await fetch(`${baseUrl}/health`);

if(!response.ok){
    throw new Error(
      `GET /health failed with status ${response.status}`,
    );
  }

console.log("GET /health");

const service = `smoke-test-${Date.now()}`;
const logTimestamp = new Date();

const ingestResponse = await fetch(`${baseUrl}/logs`,{
 method: "POST",
 headers: {
  "Content-Type": "application/json",
},
body: JSON.stringify({
    logs: [
      {
        timestamp: logTimestamp.toISOString(),
        level: "info",
        service,
        message: "contract smoke test message",
        attributes: {
          smoke_test: true,
        },
      },
    ],
  }),
});


if(ingestResponse.status !== 200){

throw new Error( `POST /logs failed with status ${ingestResponse.status}`, );
}

const ingestBody = await ingestResponse.json();

if (
  ingestBody.accepted !== 1 ||
  !Array.isArray(ingestBody.rejected) ||
  ingestBody.rejected.length !== 0
) {
  throw new Error(
    `POST /logs returned an invalid response: ${JSON.stringify(ingestBody)}`,
  );
}

console.log("POST /logs");


const queryResponse = await fetch(`${baseUrl}/logs?service=${encodeURIComponent(service)}&limit=10`,);

if(queryResponse.status !== 200){
 throw new Error (`GET /logs failed with status ${queryResponse.status}`,);
}

const queryBody = await queryResponse .json();

if(
!Array.isArray(queryBody.logs) ||
queryBody.logs.length !== 1 ||
queryBody.logs[0].service !== service  ||
queryBody.logs[0].message !== "contract smoke test message" ||
queryBody.next_cursor !== null
){
throw new Error (`GET /logs returned an invalid response: ${JSON.stringify(queryBody)}`,);
}

console.log("GET /logs");


const aggregateParams= new URLSearchParams({
since: new Date(logTimestamp.getTime() - 60_000,).toISOString(),
until: new Date(logTimestamp.getTime() + 60_000,).toISOString(),
bucket: "1m",
group_by: "service",
service,
});

const aggregateResponse = await fetch(`${baseUrl}/logs/aggregate?${aggregateParams}`,);

if(aggregateResponse.status !== 200){
 throw new Error (`GET /logs/aggregate failed with status ${aggregateResponse.status}`,);
}


const aggregateBody = await aggregateResponse.json();

if (
!Array.isArray(aggregateBody.buckets) ||
aggregateBody.buckets.length !== 1 ||
aggregateBody.buckets[0].group !== service ||
aggregateBody.buckets[0].count !== 1
){
throw new Error (`GET /logs/aggregate returned an invalid response: ${JSON.stringify(aggregateBody)}`,);
}

console.log("GET /logs/aggregate");



const invalidCursor = Buffer.from(
  JSON.stringify({
    timestamp: logTimestamp.toISOString(),
    id: "not-a-uuid",
  }),
).toString("base64url");

const invalidCursorResponse = await fetch(
  `${baseUrl}/logs?cursor=${encodeURIComponent(invalidCursor)}`,
);

if (invalidCursorResponse.status !== 400) {
  throw new Error(
    `Invalid cursor returned ${invalidCursorResponse.status} instead of 400`,
  );
}

const invalidCursorBody =
  await invalidCursorResponse.json();

if (typeof invalidCursorBody.error !== "string") {
  throw new Error(
    `Invalid cursor response has the wrong shape: ${JSON.stringify(invalidCursorBody)}`,
  );
}

console.log("GET /logs rejects invalid cursors");

const partialBatchResponse = await fetch(
  `${baseUrl}/logs`,
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      logs: [
        {
          timestamp: new Date().toISOString(),
          level: "info",
          service: "partial-batch-test",
          message: "valid entry",
          attributes: {},
        },
        {
          timestamp: new Date().toISOString(),
          level: "critical",
          service: "partial-batch-test",
          message: "invalid entry",
          attributes: {},
        },
      ],
    }),
  },
);

if (partialBatchResponse.status !== 200) {
  throw new Error(
    `Partial batch returned ${partialBatchResponse.status} instead of 200`,
  );
}

const partialBatchBody =
  await partialBatchResponse.json();

if (
  partialBatchBody.accepted !== 1 ||
  !Array.isArray(partialBatchBody.rejected) ||
  partialBatchBody.rejected.length !== 1 ||
  partialBatchBody.rejected[0].index !== 1 ||
  typeof partialBatchBody.rejected[0].reason !== "string"
) {
  throw new Error(
    `Partial batch returned an invalid response: ${JSON.stringify(partialBatchBody)}`,
  );
}

console.log("POST /logs accepts valid entries and rejects invalid entries");

const malformedJsonResponse = await fetch(
  `${baseUrl}/logs`,
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: '{"logs": [',
  },
);

if (malformedJsonResponse.status !== 400) {
  throw new Error(
    `Malformed JSON returned ${malformedJsonResponse.status} instead of 400`,
  );
}

const malformedJsonBody =
  await malformedJsonResponse.json();

if (typeof malformedJsonBody.error !== "string") {
  throw new Error(
    `Malformed JSON response has the wrong shape: ${JSON.stringify(malformedJsonBody)}`,
  );
}

console.log("POST /logs rejects malformed JSON");

const rejectedBatchResponse = await fetch(
  `${baseUrl}/logs`,
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      logs: [
        {
          timestamp: new Date().toISOString(),
          level: "critical",
          service: "rejected-batch-test",
          message: "invalid level",
          attributes: {},
        },
      ],
    }),
  },
);

if (rejectedBatchResponse.status !== 400) {
  throw new Error(
    `Fully rejected batch returned ${rejectedBatchResponse.status} instead of 400`,
  );
}

const rejectedBatchBody =
  await rejectedBatchResponse.json();

if (
  rejectedBatchBody.accepted !== 0 ||
  !Array.isArray(rejectedBatchBody.rejected) ||
  rejectedBatchBody.rejected.length !== 1 ||
  rejectedBatchBody.rejected[0].index !== 0
) {
  throw new Error(
    `Fully rejected batch returned an invalid response: ${JSON.stringify(rejectedBatchBody)}`,
  );
}

console.log("POST /logs returns 400 when all entries are rejected");

const invalidQueryCases = [
  {
    name: "unsupported level",
    path: "/logs?level=critical",
  },
  {
    name: "invalid timestamp",
    path: "/logs?since=not-a-date",
  },
  {
    name: "limit below minimum",
    path: "/logs?limit=0",
  },
  {
    name: "limit above maximum",
    path: "/logs?limit=1001",
  },
  {
    name: "until earlier than since",
    path:
      "/logs?since=2026-08-17T11%3A00%3A00Z&until=2026-08-17T10%3A00%3A00Z",
  },
  {
    name: "unsupported aggregation bucket",
    path:
      "/logs/aggregate?since=2026-08-17T10%3A00%3A00Z&until=2026-08-17T11%3A00%3A00Z&bucket=10m",
  },
  {
    name: "unsupported aggregation group",
    path:
      "/logs/aggregate?since=2026-08-17T10%3A00%3A00Z&until=2026-08-17T11%3A00%3A00Z&bucket=1m&group_by=message",
  },
];

for (const invalidCase of invalidQueryCases) {
  const invalidResponse = await fetch(
    `${baseUrl}${invalidCase.path}`,
  );

  if (invalidResponse.status !== 400) {
    throw new Error(
      `${invalidCase.name} returned ${invalidResponse.status} instead of 400`,
    );
  }

  const invalidBody = await invalidResponse.json();

  if (typeof invalidBody.error !== "string") {
    throw new Error(
      `${invalidCase.name} returned the wrong response shape: ${JSON.stringify(invalidBody)}`,
    );
  }

  console.log(`Rejects ${invalidCase.name}`);
}

}

main().catch((error) => {

console.error("Contract smoke test failed:", error);
  process.exit(1);
});
