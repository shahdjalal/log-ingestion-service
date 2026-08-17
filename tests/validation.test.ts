import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidISO8601,
  validateLog,
} from "../src/validation.js";

function createValidLog(): Record<string, unknown>{
 return{
  timestamp: new Date().toISOString(),
  level: "info",
  service: "checkout",
  message: "payment completed",
  attributes: {
   user_id: "42",
   retries: 3,
   cached: true,
  },
 };
}

test("accepts valid ISO 8601 timestamps", () => {
 assert.equal(isValidISO8601("2026-08-17T12:30:45Z"), true);
 assert.equal(isValidISO8601("2026-08-17T12:30:45.123+03:00"), true);
});


test("rejects timestamps without timezones", () => {
 assert.equal(isValidISO8601("2026-08-17T12:30:45"), false,);
});

test("rejects impossible calendar dates", () => {
 assert.equal(isValidISO8601("2026-02-30T12:00:00Z"), false,);
});

test("accepts a valid log", () => {
 assert.deepEqual(validateLog(createValidLog()), {
  valid: true,
 });
});

test("rejects non-object log entries", () => {
 assert.deepEqual(validateLog(null), {
  valid: false,
  reason: "log entry must be an object",
 });


  assert.deepEqual(validateLog([]), {
    valid: false,
    reason: "log entry must be an object",
  });
});

test("rejects a missing timestamp", () => {
  const log = createValidLog();
  delete log.timestamp;

  assert.deepEqual(validateLog(log), {
    valid: false,
    reason: "timestamp is required",
  });
});

test("rejects timestamps over five minutes in the future", () => {
  const log = createValidLog();

  log.timestamp = new Date(
    Date.now() + 6 * 60 * 1000,
  ).toISOString();

  assert.deepEqual(validateLog(log), {
    valid: false,
    reason:
      "timestamp must not be more than five minutes in the future",
  });
});

test("rejects unsupported levels", () => {
  const log = createValidLog();
  log.level = "critical";

  assert.deepEqual(validateLog(log), {
    valid: false,
    reason: "invalid level: 'critical'",
  });
});

test("rejects empty service and message values", () => {
  const emptyServiceLog = createValidLog();
  emptyServiceLog.service = "   ";

  assert.equal(
    validateLog(emptyServiceLog).valid,
    false,
  );

  const emptyMessageLog = createValidLog();
  emptyMessageLog.message = "";

  assert.equal(
    validateLog(emptyMessageLog).valid,
    false,
  );
});

test("rejects nested and array attribute values", () => {
  const nestedLog = createValidLog();
  nestedLog.attributes = {
    user: {
      id: "42",
    },
  };

  assert.equal(validateLog(nestedLog).valid, false);

  const arrayLog = createValidLog();
  arrayLog.attributes = {
    tags: ["api", "payment"],
  };

  assert.equal(validateLog(arrayLog).valid, false);
});
