export type LogLevel = "debug" | "info" | "warn" | "error" ;

export type LogAttributes = Record<string, string | number | boolean> ;

export interface LogInput {
 timestamp: string;
 level: LogLevel;
 service: string;
 message: string;
 attributes?: LogAttributes;
}
