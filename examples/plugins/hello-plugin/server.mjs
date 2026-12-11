// Runs inside the T3 Code server process, with the same access as the server.
export default {
  setup(ctx) {
    let settledRuns = 0;

    ctx.on("thread.run_settled", (event) => {
      settledRuns += 1;
      ctx.log.info(`A run settled in thread ${event.threadId} (${settledRuns} so far).`);
    });

    ctx.rpc.handle("ping", (input) => ({
      pong: true,
      echo: input ?? null,
      settledRuns,
      at: new Date().toISOString(),
    }));

    ctx.onDispose(() => ctx.log.info("Unloaded."));
    ctx.log.info("Loaded. Data folder:", ctx.dataDir);
  },
};
