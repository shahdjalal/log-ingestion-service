import {
pgTable,
uuid,
timestamp,
text,
jsonb,
pgEnum,
index,
} from "drizzle-orm/pg-core";

export const logLevel = pgEnum("log_level", [
"debug",
"info",
"warn",
"error",
]);


export const logs = pgTable("logs", {

id: uuid("id").defaultRandom().primaryKey(),
timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
level: logLevel("level").notNull(),
service: text("service").notNull(),
message: text("message").notNull(),
attributes: jsonb("attributes").notNull().default({}),

},
(table) => [
 index("logs_timestamp_id_idx").on(table.timestamp.desc(),table.id.desc(),),
index("logs_service_timestamp_id_idx").on(table.service,table.timestamp.desc(),table.id.desc(),),
index("logs_level_timestamp_id_idx").on(table.level,table.timestamp.desc(),table.id.desc(),),

],

);
