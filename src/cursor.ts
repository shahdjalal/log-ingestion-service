import { isValidISO8601 } from "./validation.js";

const uuidRegex =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


export interface LogCursor{
   timestamp: string;
   id: string;

}


export function encodeCursor(cursor: LogCursor): string {

  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}


export function decodeCursor(value: string): LogCursor | null{

 try {

   const decoded = Buffer.from(value, "base64url").toString("utf8");
   const parsed = JSON.parse(decoded);


   if(
    typeof parsed !== "object" ||
    parsed === null ||
    typeof parsed.timestamp !== "string" ||
    typeof parsed.id !==  "string"

  ){

   return null;
}

if (
  !isValidISO8601(parsed.timestamp) ||
  !uuidRegex.test(parsed.id)
) {
  return null;
}
  return {

   timestamp: parsed.timestamp,
   id: parsed.id,
};

} catch {
  return null;
}
}
