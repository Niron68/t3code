import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MilestoneId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as PluginHost from "./PluginHost.ts";

const MANIFEST = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  apiVersion: 1,
  server: "server.mjs",
  web: "web.js",
  settings: {
    greeting: { type: "string", title: "Greeting", default: "hi" },
    mode: { type: "string", title: "Mode", enum: ["a", "b"], default: "a" },
  },
};

const SERVER = `
export default {
  setup(ctx) {
    let settled;
    const nextSettled = new Promise((resolve) => (settled = resolve));
    ctx.on("thread.run_settled", (event) => settled(event.threadId));
    ctx.rpc.handle("greet", (input) => ctx.settings.get().greeting + " " + input.name);
    ctx.rpc.handle("nextSettled", () => nextSettled);
    ctx.tools.add({ name: "double", description: "Doubles n.", handler: (input) => input.n * 2 });
  },
};
`;

const withPlugins = <A, E>(
  files: Readonly<Record<string, string>>,
  body: (
    write: (file: string, contents: string) => Effect.Effect<void>,
  ) => Effect.Effect<
    A,
    E,
    | PluginHost.PluginHost
    | MilestoneHub.MilestoneHub
    | FileSystem.FileSystem
    | Path.Path
    | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugins-" });
    const write = (file: string, contents: string) =>
      Effect.gen(function* () {
        const target = path.join(baseDir, "plugins", file);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, contents);
      }).pipe(Effect.orDie);
    for (const [file, contents] of Object.entries(files)) yield* write(file, contents);
    return yield* body(write).pipe(
      Effect.provide(
        PluginHost.layer.pipe(
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const demo = {
  "demo/t3-plugin.json": JSON.stringify(MANIFEST),
  "demo/server.mjs": SERVER,
  "demo/web.js": "T3.definePlugin({ activate() {} });",
};

it.effect("runs a plugin's server methods, tools, settings and milestone hooks", () =>
  withPlugins(demo, () =>
    Effect.gen(function* () {
      const host = yield* PluginHost.PluginHost;
      const { plugins } = yield* host.list;
      const plugin = plugins.find((entry) => entry.id === "demo");
      assert.strictEqual(plugin?.serverStatus, "running");
      assert.strictEqual(plugin?.error, undefined);
      assert.deepStrictEqual(plugin?.settings, { greeting: "hi", mode: "a" });
      assert.deepStrictEqual(plugin?.tools, [{ name: "double", description: "Doubles n." }]);
      assert.isString(plugin?.webHash);

      const greeted = yield* host.call({ id: "demo", method: "greet", input: { name: "Ada" } });
      assert.strictEqual(greeted.output, "hi Ada");

      const updated = yield* host.updateSettings({ id: "demo", values: { greeting: "hello" } });
      assert.strictEqual(updated.plugin.settings.greeting, "hello");
      const again = yield* host.call({ id: "demo", method: "greet", input: { name: "Ada" } });
      assert.strictEqual(again.output, "hello Ada");
      const refused = yield* Effect.flip(
        host.updateSettings({ id: "demo", values: { mode: "c" } }),
      );
      assert.include(refused.message, "one of a, b");

      assert.strictEqual(
        yield* host.callTool({ plugin: "demo", name: "double", input: { n: 21 } }),
        42,
      );

      const waiting = yield* Effect.forkChild(host.call({ id: "demo", method: "nextSettled" }));
      const hub = yield* MilestoneHub.MilestoneHub;
      yield* hub.publish({
        id: MilestoneId.make("settled-1"),
        type: "thread.run_settled",
        occurredAt: "2026-12-11T00:00:00.000Z",
        projectId: ProjectId.make("project:a"),
        threadId: ThreadId.make("thread:a"),
        parentThreadId: null,
        actor: { type: "agent" },
        isSubagentChild: false,
        runId: RunId.make("run:a"),
        outcome: "completed",
      });
      assert.strictEqual((yield* Fiber.join(waiting)).output, "thread:a");
    }),
  ),
);

it.effect("reports a broken plugin without stopping the others, and reloads edited ones", () =>
  withPlugins(
    {
      ...demo,
      "broken/t3-plugin.json": JSON.stringify({ ...MANIFEST, id: "not-broken" }),
    },
    (write) =>
      Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const first = (yield* host.list).plugins;
        assert.include(first.find((entry) => entry.id === "broken")?.error, "must match");
        assert.strictEqual(first.find((entry) => entry.id === "demo")?.serverStatus, "running");

        yield* write(
          "demo/server.mjs",
          `export default (ctx) => { ctx.rpc.handle("version", () => 2); };`,
        );
        const reloaded = (yield* host.list).plugins.find((entry) => entry.id === "demo");
        assert.deepStrictEqual(reloaded?.methods, ["version"]);
        assert.strictEqual((yield* host.call({ id: "demo", method: "version" })).output, 2);
      }),
  ),
);

it.effect("installs a plugin from a folder, refuses a second copy, and uninstalls it", () =>
  withPlugins({}, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-source-" });
      yield* fs.writeFileString(
        path.join(source, "t3-plugin.json"),
        JSON.stringify({ id: "copied", name: "Copied", version: "1.0.0", apiVersion: 1 }),
      );
      const host = yield* PluginHost.PluginHost;

      const installed = yield* host.install(source);
      assert.strictEqual(installed.plugin.id, "copied");
      assert.strictEqual(installed.plugin.serverStatus, "none");

      const again = yield* Effect.flip(host.install(source));
      assert.include(again.message, "already installed");

      yield* host.uninstall("copied");
      assert.isFalse((yield* host.list).plugins.some((plugin) => plugin.id === "copied"));
    }),
  ),
);

it.effect("callTool passes the caller to the tool handler", () =>
  withPlugins(
    {
      "who/t3-plugin.json": JSON.stringify({ ...MANIFEST, id: "who", web: undefined }),
      "who/server.mjs": `export default { setup(ctx) {
        ctx.tools.add({ name: "whoami", description: "Echoes the caller.", handler: (_input, caller) => caller });
      } };`,
    },
    () =>
      Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        assert.deepStrictEqual(
          yield* host.callTool({
            plugin: "who",
            name: "whoami",
            input: {},
            caller: { threadId: "t1", environmentId: "e1" },
          }),
          { threadId: "t1", environmentId: "e1" },
        );
        assert.deepStrictEqual(yield* host.callTool({ plugin: "who", name: "whoami", input: {} }), {
          threadId: null,
          environmentId: null,
        });
      }),
  ),
);
