import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeCursor,
  encodeCursor,
} from "../src/cursor.js";

const validCursor = {
 timestamp: "2026-08-17T12:30:45.123Z",
  id: "48cec3e0-2298-4c03-a5b0-7a99e018d927",
};

test("encodes and decodes a cursor", () => {
 const encoded = encodeCursor(validCursor);
 const decoded = decodeCursor(encoded);

 assert.deepEqual(decoded, validCursor);
});

test("produces an opaque cursor", () => {

 const encoded = encodeCursor(validCursor);
 assert.equal(encoded.includes(validCursor.timestamp), false);
 assert.equal(encoded.includes(validCursor.id), false);

});

test("rejects malformed cursor values", () => {
 assert.equal(decodeCursor("not-a-valid-cursor"), null,)
});

test("rejects cursor objects with missing fields", () => {

 const encoded = Buffer.from(JSON.stringify({ timestamp: validCursor.timestamp, }),).toString("base64url");
 assert.equal(decodeCursor(encoded), null);
});

test("rejects cursor with invalid timestamp", () => {

 const encoded = encodeCursor({timestamp: "not-a-date", id: validCursor.id, });
 assert.equal(decodeCursor(encoded), null);

});

test("rejects cursors with invalid UUIDs", () => {
 const encoded = encodeCursor({ timestamp: validCursor.timestamp, id: "not-a-uuid"});
 assert.equal(decodeCursor(encoded), null);

});
