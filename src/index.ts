import express from "express"
import { db } from "./db/index.js";
import { sql } from "drizzle-orm";
import logsRouter from "./routes/logs.js";
import { startRetentionJob } from "./retention.js";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const app = express();

app.use(express.json({
limit: "2mb",
}),
);
app.use("/logs", logsRouter);

app.get("/health" , async (_req,res) => {
try{
await db.execute(sql`SELECT 1`);
res.status(200).send("OK");
}catch(error){
console.error(error);
res.status(503).send("Database unavailable");
}

});


app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (err instanceof SyntaxError) {
      return res.status(400).json({
        error: "malformed JSON",
      });
    }

    next(err);
  },
);

async function startServer(): Promise<void>{

try{

await db.execute(sql`SELECT 1`);
await migrate(db, {
 migrationsFolder: "./drizzle",
});

app.listen(8080, () => {
console.log("Server running on port 8080");
 startRetentionJob();
});
}catch(error: unknown){

  console.error("Failed to start server", error);
  process.exit(1);
}
}

void startServer();
