import { randomUUID } from "node:crypto";

// Deliberate allowlists: messages, stacks, causes, queries, meta, URLs and arbitrary
// properties never enter the log. Context must be a static source-code label.
const nativeErrorTypes = [TypeError, RangeError, ReferenceError, SyntaxError, Error];
const safeNames = new Set([
  ...nativeErrorTypes.map((type) => type.name),
  "DatabaseError",
  "PrismaClientKnownRequestError",
  "PrismaClientUnknownRequestError",
  "PrismaClientInitializationError",
  "PrismaClientValidationError",
  "PrismaClientRustPanicError",
]);
const safeCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EACCES",
  "ENOENT",
  "ENOSPC",
  "EPERM",
  "ERR_INVALID_STATE",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ABORT_ERR",
  "UND_ERR_ABORTED",
  "PRISMA_ERROR_EVENT",
  "23502",
  "23503",
  "23505",
  "40001",
  "40P01",
  "55P03",
  "42P01",
  "42703",
  "53300",
  "57P01",
  "P1000",
  "P1001",
  "P1002",
  "P1003",
  "P1010",
  "P1017",
  "P2002",
  "P2003", "P2010", "P2021", "P2022", "P2028", "P2037", "23514", "28P01", "3D000", "57014",
  "P2024",
  "P2025",
  "P2034",
  "P2039",
]);
function ownString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  // Do not execute custom getters, stringify arbitrary objects or traverse causes.
  try {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field && "value" in field && typeof field.value === "string"
      ? field.value
      : undefined;
  } catch {
    return undefined;
  }
}
function safeErrorType(error: unknown): string {
  const name = ownString(error, "name");
  if (name) return safeNames.has(name) ? name : "Unknown";
  // Native errors inherit their names. Check known classes without reading
  // arbitrary name getters from the exception's prototype.
  try {
    return nativeErrorTypes.find((type) => error instanceof type)?.name ?? "Unknown";
  } catch {
    return "Unknown";
  }
}

function safeErrorCode(error: unknown): string {
  const code = ownString(error, "code");
  if (code === undefined) return "NO_REPORTED_CODE";
  return safeCodes.has(code) ? code : "UNRECOGNIZED_CODE";
}

export function logOperationalError(context: string, error: unknown) {
  const errorId = randomUUID();
  const record = {
    event: "operation_failed",
    errorId,
    context: /^[A-Za-z0-9 /_.:[\]-]{1,80}$/.test(context)
      ? context
      : "unknown_operation",
    errorType: safeErrorType(error),
    code: safeErrorCode(error),
  };
  console.error(JSON.stringify(record));
  return errorId;
}
