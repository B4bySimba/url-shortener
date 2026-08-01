/** Executable entry point with graceful shutdown. */

import { loadConfig } from "./config.js";
import { createApp } from "./http/server.js";
import { makeLogger } from "./logger.js";

const log = makeLogger();

async function main(): Promise<void> {
  const config = loadConfig();
  const app = createApp(config, log);
  await app.listen();

  let shuttingDown = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (shuttingDown) {
        log.warn("second signal, forcing exit", { signal });
        process.exit(1);
      }
      shuttingDown = true;
      log.info("shutting down", { signal });
      app
        .close()
        .then(() => {
          log.info("closed cleanly");
          process.exit(0);
        })
        .catch((err: unknown) => {
          log.error("shutdown failed", { err: String(err) });
          process.exit(1);
        });
    });
  }
}

main().catch((err: unknown) => {
  log.error("failed to start", { err: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
