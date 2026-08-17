export interface ValidationResult {
valid: boolean;
reason?: string;
}


export function isValidISO8601(value: string): boolean {
  const iso8601Regex =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/;

  const match = iso8601Regex.exec(value);

  if (match === null) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (
    month < 1 ||
    month > 12 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }

  const leapYear =
    year % 4 === 0 &&
    (year % 100 !== 0 || year % 400 === 0);

  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];

  const maximumDay = daysInMonth[month - 1];

  if (
    maximumDay === undefined ||
    day < 1 ||
    day > maximumDay
  ) {
    return false;
  }

  if (match[8] !== "Z") {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);

    if (
      offsetHour < 0 ||
      offsetHour > 23 ||
      offsetMinute < 0 ||
      offsetMinute > 59
    ) {
      return false;
    }
  }

  return !Number.isNaN(Date.parse(value));
}


const allowedLevels = ["debug", "info", "warn", "error"];

export function validateLog(log: unknown): ValidationResult{
 if  (typeof log !== "object" || log === null || Array.isArray(log)) {

   return{
    valid: false,
    reason: "log entry must be an object",

  };

}

 const entry = log as Record<string, unknown>;
 if (typeof entry.timestamp !== "string") {

  return{
   valid: false,
   reason: "timestamp is required",
  };
}

if (!isValidISO8601(entry.timestamp)) {
  return {
    valid: false,
    reason: "invalid timestamp",
  };
}

 const parsedTimestamp = new Date(entry.timestamp);

 if(Number.isNaN(parsedTimestamp.getTime())){


  return{
   valid: false,
   reason: "invalid timestamp",
  };

 }

 const fiveMinutesFromNow = Date.now() + 5 *60 * 1000;
 if (parsedTimestamp.getTime() > fiveMinutesFromNow) {

   return{
   valid: false,
   reason: "timestamp must not be more than five minutes in the future",
  };

 }

 if(typeof entry.level !== "string" || !allowedLevels.includes(entry.level)){
 return{
   valid: false,
   reason: `invalid level: '${String(entry.level)}'`,
 };
}


 if (typeof entry.service !== "string" || entry.service.trim() === "") {
 return{
   valid: false,
   reason: "service must be non-empty string",
 };
}

 if (typeof entry.message !== "string" ||  entry.message.trim() === ""){

 return{
   valid: false,
   reason: "message must be non-empty string",
 };
}


 if(entry.attributes !== undefined){
  if(
   typeof entry.attributes !== "object" ||
   entry.attributes === null ||
   Array.isArray(entry.attributes)
 ){

 return{
   valid: false,
   reason: "attributes must be a flat object",
 };
}

 const attributes = entry.attributes as Record<string, unknown>;

 for (const value of Object.values(attributes)){
  if(
         typeof value !== "string" &&
        typeof value !== "number" &&
        typeof value !== "boolean"

 ){
   return{
   valid: false,
   reason: "attribute values must be strings, number, or booleans",
 };
}

}
}

return{
valid: true,
};
}
