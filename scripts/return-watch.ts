import { watchReturns } from "../lib/return-policy/watch";

const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
watchReturns(process.env, shutdown.signal).catch(() => {
  console.error("Return monitoring stopped. Check the isolated database and proposal installation.");
  process.exitCode = 1;
});
