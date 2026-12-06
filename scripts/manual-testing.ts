import { main } from "./testing-panel/launcher";
import { DemoError } from "./testing-panel/workspace";

main(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof DemoError
      ? error.message
      : "Manual testing startup failed. Check local PostgreSQL, generated Prisma client and a visible Chromium desktop. Private details omitted.",
  );
  process.exitCode = 1;
});
