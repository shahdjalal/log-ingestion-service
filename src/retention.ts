import { sql } from "drizzle-orm";
import { db } from "./db/index.js";

const RETENTION_DAYS = Number(process.env.RETENTION_DAYS ?? 30);
const RETENTION_INTERVAL_MS = Number(process.env.RETENTION_INTERVAL_MS ?? 3_600_000 );
const RETENTION_BATCH_SIZE = Number(process.env.RETENTION_BATCH_SIZE ?? 5_000);


function validateConfigration(): void {

if(!Number.isFinite(RETENTION_DAYS) || RETENTION_DAYS<=0){

 throw new Error(" RETENTION_DAYS must be a  positive number");
}


if(!Number.isInteger(RETENTION_INTERVAL_MS) || RETENTION_INTERVAL_MS <=0){
throw new Error("RETENTION_INTERVAL_MS must be a  positive number");

}

if(!Number.isInteger( RETENTION_BATCH_SIZE) ||  RETENTION_BATCH_SIZE <=0){
throw new Error(" RETENTION_BATCH_SIZE must be a  positive number");

}
}


async function deleteExpiredLogs(): Promise<void> {

 const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60* 1000,);

let  totalDeleted = 0;

while(true) {

 const result = await db.execute(sql`
 DELETE From logs
 WHERE id IN (
 SELECT id FROM logs
 WHERE timestamp < ${cutoff}
 ORDER BY timestamp
 LIMIT ${RETENTION_BATCH_SIZE}
)
`);

const deleted = result.rowCount ?? 0;
 totalDeleted += deleted;

if (deleted < RETENTION_BATCH_SIZE){
break;
}


await new Promise<void>((resolve) => {
 setTimeout(resolve,50);
});
}

if(totalDeleted  > 0){
    console.log(
      `Retention cleanup deleted ${totalDeleted} expired logs`,
    );
  }
}


export function startRetentionJob(): void{
 validateConfigration();

void deleteExpiredLogs().catch((error: unknown) => {
    console.error("Retention cleanup failed:", error);
  });

const timer = setInterval(() => {
 void  deleteExpiredLogs().catch((error: unknown) => {
    console.error("Retention cleanup failed:", error);
  });
}, RETENTION_INTERVAL_MS);

timer.unref();

console.log(
`Retention enabled: ${RETENTION_DAYS} days, batch size ${RETENTION_BATCH_SIZE}`,
  );
}
