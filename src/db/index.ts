import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import "dotenv/config";


function readPositiveInteger(name: string, defaultValue: number): number{

const value = Number(process.env[name] ?? defaultValue);

if(!Number.isInteger(value) || value < 0){

 throw new Error(`${name} must be a positive integer`);

}

return value;
}



export const pool = new Pool({
  host: process.env.DB_HOST ?? "localhost",
  port:  readPositiveInteger("DB_PORT",5433),
  user: process.env.DB_USER ?? "postgres",
  password:  process.env.DB_PASSWORD ?? "postgres",
  database:  process.env.DB_NAME ?? "logs",
  max:  readPositiveInteger("DB_POOL_MAX",10),
 });

export const db = drizzle(pool);
