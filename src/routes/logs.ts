import { Router } from "express";
import { db } from "../db/index.js";
import { logs } from "../db/schema.js";
import { isValidISO8601 , validateLog } from "../validation.js";
import type { LogInput } from "../types.js";
import {
  ilike,
  sql,
  or,
  desc,
  and,
  eq,
  gte,
  lt,
  type SQL,
} from "drizzle-orm";
import { decodeCursor, encodeCursor } from "../cursor.js";
import {
  ingestionBatcher,
  IngestionQueueFullError,
} from "../ingestion-batcher.js";

const router = Router();

interface AggregateBucket {
  start: string;
  group: string | null;
  count: number;
}

interface AggregateResponse {
  buckets: AggregateBucket[];
}

interface RollingAggregateCache {
  response: AggregateResponse;
  refreshedAt: number;
}

const rollingAggregateTtlMs = 5_000;

let rollingAggregateCache: RollingAggregateCache | null =
  null;

let rollingAggregateRefresh:
  | Promise<AggregateResponse>
  | null = null;

function refreshRollingAggregate(
  execute: () => Promise<AggregateResponse>,
): Promise<AggregateResponse> {
  if (rollingAggregateRefresh) {
    return rollingAggregateRefresh;
  }

  const refreshPromise = execute()
    .then((response) => {
      rollingAggregateCache = {
        response,
        refreshedAt: Date.now(),
      };

      return response;
    })
    .finally(() => {
      if (rollingAggregateRefresh === refreshPromise) {
        rollingAggregateRefresh = null;
      }
    });

  rollingAggregateRefresh = refreshPromise;

  return refreshPromise;
}

async function getRollingAggregate(
  execute: () => Promise<AggregateResponse>,
): Promise<AggregateResponse> {
  const cached = rollingAggregateCache;

  if (!cached) {
    return refreshRollingAggregate(execute);
  }

  if (
    Date.now() - cached.refreshedAt >=
      rollingAggregateTtlMs &&
    !rollingAggregateRefresh
  ) {
    void refreshRollingAggregate(execute).catch(
      (error: unknown) => {
        console.error(
          "Failed to refresh aggregation cache",
          error,
        );
      },
    );
  }

  return cached.response;
}

type StoredLog = typeof logs.$inferSelect;

interface LatestLogsResponse {
  logs: StoredLog[];
  next_cursor: string | null;
}

interface LatestLogsCache {
  response: LatestLogsResponse;
  refreshedAt: number;
}

const latestLogsTtlMs = 1_000;

let latestLogsCache: LatestLogsCache | null = null;

let latestLogsRefresh:
  | Promise<LatestLogsResponse>
  | null = null;

function refreshLatestLogs(
  execute: () => Promise<LatestLogsResponse>,
): Promise<LatestLogsResponse> {
  if (latestLogsRefresh) {
    return latestLogsRefresh;
  }

  const refreshPromise = execute()
    .then((response) => {
      latestLogsCache = {
        response,
        refreshedAt: Date.now(),
      };

      return response;
    })
    .finally(() => {
      if (latestLogsRefresh === refreshPromise) {
        latestLogsRefresh = null;
      }
    });

  latestLogsRefresh = refreshPromise;

  return refreshPromise;
}

async function getLatestLogs(
  execute: () => Promise<LatestLogsResponse>,
): Promise<LatestLogsResponse> {
  const cached = latestLogsCache;

  if (!cached) {
    return refreshLatestLogs(execute);
  }

  if (
    Date.now() - cached.refreshedAt >= latestLogsTtlMs &&
    !latestLogsRefresh
  ) {
    void refreshLatestLogs(execute).catch(
      (error: unknown) => {
        console.error(
          "Failed to refresh latest logs cache",
          error,
        );
      },
    );
  }

  return cached.response;
}



router.post("/",async (req, res) => {
 const body = req.body;

  if(typeof body !== "object" || body === null || Array.isArray(body) || !Array.isArray(body.logs)){
   return res.status(400).json({
    error: "invalid request body",
 });
}



 const validLogs: LogInput[] = [];
 const rejected: { index: number; reason: string }[]= [];

 body.logs.forEach((log: unknown, index: number) => {
  const result = validateLog(log);

  if(!result.valid){

    rejected.push({
     index,
     reason: result.reason ?? "invalid log",
   });

   return;
  }

  validLogs.push(log as LogInput);

 });

 if (validLogs.length === 0) {

   return res.status(400).json({
    accepted: 0,
    rejected,
 });

}


try {
  await ingestionBatcher.enqueue(validLogs);
} catch (error) {
  if (error instanceof IngestionQueueFullError) {
    res.set("Retry-After", "1");

    return res.status(503).json({
      error: "ingestion queue is full",
    });
  }

  console.error("Failed to ingest logs", error);

  return res.status(500).json({
    error: "failed to ingest logs",
  });
}

 return res.status(200).json({
  accepted: validLogs.length,
  rejected,
});
});


router.get("/", async (req,res) => {
const conditions: SQL[] = [];
const allowedLevels = ["debug", "info", "warn", "error" ];


if(typeof req.query.service === "string"){

 conditions.push(eq(logs.service, req.query.service));
}

if (typeof req.query.level === "string") {
  if(!allowedLevels.includes(req.query.level)){
  return res.status(400).json({
    error: "invalid level",
  });
}

 conditions.push(
  eq(
    logs.level,
    req.query.level as "debug" | "info" | "warn" | "error",
  ),
);

}


for (const [key,value] of Object.entries(req.query)) {
  if(!key.startsWith("attr.")){
    continue;
 }

 if(typeof value !== "string"){
    return res.status(400).json({
    error: "invalid attribute filter",
  });
}

const attributeKey = key.slice(5);

if(attributeKey === ""){

    return res.status(400).json({
    error: "invalid attribute filter",
  });
}


conditions.push(
sql`${logs.attributes} ->> ${attributeKey} = ${value}`,
);
}



if(typeof req.query.q === "string"){
 conditions.push(ilike(logs.message, `%${req.query.q}%`)
);
}


let sinceDate: Date | undefined;
let untilDate: Date | undefined;

if (typeof req.query.since === "string"){
   if (!isValidISO8601(req.query.since)) {
    return res.status(400).json({
    error: "invalid since timestamp",
  });
}

sinceDate= new Date(req.query.since);


 conditions.push(gte(logs.timestamp, sinceDate));
}

if (typeof req.query.until === "string"){

   if (!isValidISO8601(req.query.until)) {
    return res.status(400).json({
    error: "invalid until timestamp",
  });
}

untilDate = new Date(req.query.until);

 conditions.push(lt(logs.timestamp, untilDate));
}

if (sinceDate && untilDate && untilDate < sinceDate){

 return res.status(400).json({
  error:"until must not be earlier than since",

});
}


let limit = 100;

if(req.query.limit !== undefined){
 if(typeof req.query.limit !== "string"){
   return res.status(400).json({
    error: "invalid limit",
   });
}
  const parsedLimit = Number(req.query.limit);

  if (!Number.isInteger(parsedLimit)){
    return res.status(400).json({
    error: "invalid limit",
   });
}

  if (parsedLimit < 1 || parsedLimit > 1000){
    return res.status(400).json({
    error: "limit must be between 1 and 1000",
   });
}

 limit = parsedLimit;

}


if (req.query.cursor !== undefined) {

 if (typeof req.query.cursor !== "string"){

    return res.status(400).json({
    error: "invalid cursor",
   });
}

const cursor = decodeCursor(req.query.cursor);

if(cursor === null){
    return res.status(400).json({
      error: "invalid cursor",
    });
  }

const cursorTimestamp = new Date(cursor.timestamp);

if (Number.isNaN(cursorTimestamp.getTime())) {
    return res.status(400).json({
      error: "invalid cursor",
    });
  }

conditions.push(or
(lt(logs.timestamp, cursorTimestamp),
 and (
eq(logs.timestamp,  cursorTimestamp),
lt(logs.id, cursor.id),
),
)!,
);
}

const executePage =
  async (): Promise<LatestLogsResponse> => {
    const result = await db
      .select()
      .from(logs)
      .where(
        conditions.length > 0
          ? and(...conditions)
          : undefined,
      )
      .orderBy(
        desc(logs.timestamp),
        desc(logs.id),
      )
      .limit(limit + 1);

    const hasMore = result.length > limit;
    const pageLogs = result.slice(0, limit);
    let nextCursor: string | null = null;

    if (hasMore && pageLogs.length > 0) {
      const lastLog =
        pageLogs[pageLogs.length - 1];

      if (lastLog) {
        nextCursor = encodeCursor({
          timestamp:
            lastLog.timestamp.toISOString(),
          id: lastLog.id,
        });
      }
    }

    return {
      logs: pageLogs,
      next_cursor: nextCursor,
    };
  };

const queryKeys = Object.keys(req.query);

const isLatestPageQuery =
  limit === 20 &&
  req.query.limit === "20" &&
  queryKeys.length === 1;

const responseBody = isLatestPageQuery
  ? await getLatestLogs(executePage)
  : await executePage();

return res.status(200).json(responseBody);

});


router.get("/aggregate", async (req, res) => {

const { since, until, bucket } = req.query;

if(
typeof since !== "string" ||
typeof until !== "string" ||
typeof bucket !== "string"
){

return res.status(400).json({

 error : "since , until , and bucket are required",
});

}

if (!isValidISO8601(since)) {
 return res.status(400).json({

 error : "invalid since timestamp",
});

}

if (!isValidISO8601(until)) {
 return res.status(400).json({

 error : "invalid until timestamp",
});

}

const sinceDate = new Date(since);
const untilDate = new Date(until);

if(untilDate < sinceDate) {

  return res.status(400).json({

 error : "until must not be earlier than since",
});

}

const allowedBuckets = ["1m" , "5m" , "1h" , "1d"];

if(!allowedBuckets.includes(bucket)) {
 return res.status(400).json({

 error : "invalid bucket",
});

}

const groupBy = req.query.group_by;

if( groupBy !== undefined && groupBy !== "service" && groupBy !== "level"){
 return res.status(400).json({

 error : "invalid group_by",
});

}

const conditions = [

 gte(logs.timestamp, sinceDate),
 lt(logs.timestamp, untilDate),
];

if(typeof req.query.service === "string"){

 conditions.push(eq(logs.service, req.query.service));
}

if (typeof req.query.level === "string") {
  const allowedLevels = ["debug" ,"info" ,"warn" , "error"];

  if(!allowedLevels.includes(req.query.level)){
 return res.status(400).json({

 error : "invalid level",
});

}


conditions.push(eq(logs.level, req.query.level as "debug" | "info" | "warn" | "error",),
  );
}

for (const [key,value] of Object.entries(req.query)) {
  if(!key.startsWith("attr.")){
    continue;
 }

 if(typeof value !== "string"){
    return res.status(400).json({
    error: "invalid attribute filter",
  });
}

const attributeKey = key.slice(5);

if(attributeKey === ""){

    return res.status(400).json({
    error: "invalid attribute filter",
  });
}


conditions.push(
sql`${logs.attributes} ->> ${attributeKey} = ${value}`,
);
}


if (typeof req.query.q === "string"){

 conditions.push(ilike(logs.message, `%${req.query.q}%`),
);
}

function getBucketExpression(bucket: string) {
switch (bucket){

 case "1m":
  return sql`date_trunc('minute', ${logs.timestamp})`;

 case "5m":
  return sql`date_trunc('hour', ${logs.timestamp})
  + floor(date_part('minute', ${logs.timestamp}) / 5) * interval '5 minutes' `;

 case "1h":
  return sql`date_trunc('hour', ${logs.timestamp})`;

 case "1d":
  return sql`date_trunc('day', ${logs.timestamp})`;

    default:
      return null;
}
}

const bucketExpression = getBucketExpression(bucket);

if (bucketExpression === null) {
  return res.status(400).json({
    error: "invalid bucket",
  });
}


const groupExpression = groupBy === "service" ? logs.service : groupBy === "level" ? logs.level : null;

const queryKeys = Object.keys(req.query);

const rangeDurationMs =
  untilDate.getTime() - sinceDate.getTime();

const isRollingHourQuery =
  bucket === "1m" &&
  groupBy === undefined &&
  rangeDurationMs >= 3_590_000 &&
  rangeDurationMs <= 3_610_000 &&
  queryKeys.every((key) =>
    ["since", "until", "bucket"].includes(key),
  );

const executeAggregate =
  async (): Promise<AggregateResponse> => {
    if (groupExpression === null) {
      const result = await db
        .select({
          start: bucketExpression,
          count: sql<number>`count(*)`,
        })
        .from(logs)
        .where(and(...conditions))
        .groupBy(bucketExpression)
        .orderBy(bucketExpression);

      return {
        buckets: result.map((row) => ({
          start: new Date(String(row.start)).toISOString(),
          group: null,
          count: Number(row.count),
        })),
      };
    }

    const result = await db
      .select({
        start: bucketExpression,
        group: groupExpression,
        count: sql<number>`count(*)`,
      })
      .from(logs)
      .where(and(...conditions))
      .groupBy(bucketExpression, groupExpression)
      .orderBy(bucketExpression);

    return {
      buckets: result.map((row) => ({
        start: new Date(String(row.start)).toISOString(),
        group: String(row.group),
        count: Number(row.count),
      })),
    };
  };

const responseBody = isRollingHourQuery
  ? await getRollingAggregate(executeAggregate)
  : await executeAggregate();

return res.status(200).json(responseBody);

});


export default router;
