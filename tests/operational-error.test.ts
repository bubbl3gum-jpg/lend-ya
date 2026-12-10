import { test } from "node:test";
import assert from "node:assert/strict";
import { logOperationalError } from "../lib/operational-error";
import { internalServerError } from "../lib/api-response";
import { boundedListingForm } from "../lib/listing-media";
import { readRentalSubmission } from "../lib/booking-evidence";

test("operational failures retain bounded correlation/category without private error data", async () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...values: unknown[]) => lines.push(values.join(" "));
  try {
    const error = Object.assign(
      new Error(
        "postgresql://person:token@private.example/userdb?secret=token",
      ),
      {
        name: "PrismaClientKnownRequestError",
        code: "P2002",
        meta: {
          email: "private@example.test",
          token: "secret-token",
          query: "private SQL",
        },
        cause: new Error("Private nested cause"),
      },
    );
    const response = internalServerError("POST /api/auth/login", error);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Internal server error" });
    const record = JSON.parse(lines[0]);
    assert.equal(response.headers.get("X-Error-Id"), record.errorId);
    assert.equal(record.code, "P2002");
    assert.equal(record.errorType, "PrismaClientKnownRequestError");
    assert.deepEqual(
      Object.keys(record).sort(),
      ["event", "errorId", "context", "errorType", "code"].sort(),
    );
    assert.match(record.errorId, /^[a-f0-9-]{36}$/);
    assert.ok(lines[0].length < 400);
    for (const secret of [
      "postgresql",
      "private.example",
      "userdb",
      "secret-token",
      "private SQL",
      "private@example.test",
      "Private nested cause",
    ])
      assert.ok(!lines[0].includes(secret));
    const hostile = {
      get code() {
        throw Error("Do not run getters");
      },
      get name() {
        throw Error("Do not run getters");
      },
      toString() {
        throw Error("Do not stringify");
      },
    };
    logOperationalError("bad\ncontext", hostile);
    assert.equal(JSON.parse(lines[1]).context, "unknown_operation");
    assert.equal(JSON.parse(lines[1]).code, "NO_REPORTED_CODE");
    logOperationalError("test.failure", {
      code: "token-secret",
      name: "secret-person",
    });
    assert.equal(JSON.parse(lines[2]).code, "UNRECOGNIZED_CODE");
    assert.ok(!lines[2].includes("token-secret"));
    assert.ok(!lines[2].includes("secret-person"));
    logOperationalError("test.proxy", new Proxy({}, { getPrototypeOf() { throw Error("private proxy trap"); }, getOwnPropertyDescriptor() { throw Error("private descriptor trap"); } }));
    assert.equal(JSON.parse(lines[3]).errorType, "Unknown");
    assert.notEqual(JSON.parse(lines[1]).errorId, JSON.parse(lines[2]).errorId);
  } finally {
    console.error = original;
  }
});

test("native error types and own codes identify failures without exposing messages or causes", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const privatePath = "/private/customer-upload.jpeg";
  const cases: [Error, string, string][] = [
    [new TypeError(privatePath), "TypeError", "NO_REPORTED_CODE"],
    [new ReferenceError(privatePath), "ReferenceError", "NO_REPORTED_CODE"],
    [new SyntaxError(privatePath), "SyntaxError", "NO_REPORTED_CODE"],
    [new RangeError(privatePath), "RangeError", "NO_REPORTED_CODE"],
    [Object.assign(new Error(privatePath), { code: "ENOSPC" }), "Error", "ENOSPC"],
    [Object.assign(new Error(privatePath), { code: "EPERM" }), "Error", "EPERM"],
    [
      Object.assign(new Error(privatePath), { name: "PrismaClientKnownRequestError", code: "P2039", meta: { driverAdapterError: privatePath } }),
      "PrismaClientKnownRequestError",
      "P2039",
    ],
    [
      Object.assign(new TypeError("ERR_INVALID_STATE " + privatePath), {
        code: "private-code",
        cause: Object.assign(new Error(privatePath), { code: "EPERM" }),
      }),
      "TypeError",
      "UNRECOGNIZED_CODE",
    ],
  ];
  for (const [error, errorType, code] of cases) {
    const errorId = logOperationalError("test.upload", error);
    const [line] = log.mock.calls.at(-1)!.arguments;
    assert.deepEqual(JSON.parse(line), {
      event: "operation_failed", errorId, context: "test.upload", errorType, code,
    });
  }
  assert.equal(log.mock.callCount(), cases.length);
});

for (const upload of [
  { method: "PATCH", path: "/api/listings/1", field: "listing", context: "PATCH /api/listings/[id]", read: boundedListingForm },
  { method: "POST", path: "/api/bookings/1/return", field: "payload", context: "POST rental return", read: readRentalSubmission },
]) {
  test(`a locked ${upload.context} body reports a correlated 500 without exposing its photos`, async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const payload = new FormData();
    payload.set(upload.field, JSON.stringify({ notes: "private condition notes" }));
    payload.append("photos", new File(["private photo bytes"], "borrower-private.png", { type: "image/png" }));
    const request = new Request("http://localhost" + upload.path, { method: upload.method, body: payload });
    const reader = request.body!.getReader();
    let failure: unknown;
    try {
      await upload.read(request);
    } catch (error) {
      failure = error;
    } finally {
      reader.releaseLock();
    }
    assert.ok(failure instanceof TypeError);
    const response = internalServerError(upload.context, failure);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Internal server error" });
    const errorId = response.headers.get("X-Error-Id");
    assert.match(errorId ?? "", /^[a-f0-9-]{36}$/);
    assert.equal(log.mock.callCount(), 1);
    assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]), {
      event: "operation_failed", errorId, context: upload.context, errorType: "TypeError", code: "ERR_INVALID_STATE",
    });
  });
}
