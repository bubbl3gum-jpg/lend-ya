import { logOperationalError } from "./operational-error";
import { disposableDatabaseUrl } from "./disposable-database-url";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { primaryStagingService } from "./staging-config";
import { utcPostgresUrl } from "./postgres-utc";

let databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set before using the database.");
}

// Refuse test/demo overrides before Prisma can establish a connection. Ordinary
// application bindings are not reconfigured by the disposable-test policy.
if (process.env.MRT_TEST_RUN_ID || process.env.MRT_TEST_DATABASE_URL) {
  databaseUrl = disposableDatabaseUrl(databaseUrl).toString();
}

try {
  new URL(databaseUrl);
} catch {
  throw new Error("Invalid database connection URL; private details omitted.");
}

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

const primary = primaryStagingService(process.env);

function createPrisma() {
  const client = new PrismaClient({
    // Small interactive reads of the custody views can exceed PostgreSQL's
    // JIT cost threshold. Avoid per-query compilation and limit simultaneous
    // plans on the primary site without changing shared database settings.
    adapter: new PrismaPg({
      connectionString: utcPostgresUrl(databaseUrl!, primary),
      ...(primary ? { max: 4 } : {}),
    }),
    log: [{ emit: "event", level: "error" }],
  });
  client.$on("error", () => {
    // Prisma emits a log event here without a structured exception code.
    logOperationalError("database.query", { code: "PRISMA_ERROR_EVENT" });
  });
  return client;
}

export const prisma = globalForPrisma.prisma ?? createPrisma();

// The staging worker and Next route bundles run in the same process.
if (primary || process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
