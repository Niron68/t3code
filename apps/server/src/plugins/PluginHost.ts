// @effect-diagnostics nodeBuiltinImport:off - plugins are loaded with Node's own import(), and
// the folder scan needs plain stat/readdir on code the person put in their T3 home.
// @effect-diagnostics globalConsole:off globalConsoleInEffect:off - plugin code is plain
// JavaScript with no Effect runtime; its log lines go to the server's output as they are.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  type MilestoneEvent,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_WEB_BUNDLE_MAX_BYTES,
  PluginError,
  PluginManifest,
  type PluginsCallInput,
  type PluginsCallResult,
  type PluginsGetWebBundleResult,
  type PluginsListResult,
  type PluginSummary,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";

const decodeManifest = Schema.decodeUnknownExit(Schema.fromJsonString(PluginManifest));
const pluginsOverride = Config.String("T3CODE_PLUGINS").pipe(Config.option);

// Real time: importing and setting up a module is.
const SETUP_DEADLINE_MS = 20_000;
const CALL_DEADLINE_MS = 120_000;
// The scan that notices edits walks every file, so keep a plugin folder small.
const MAX_SCANNED_FILES = 5_000;

type Handler = (input: unknown) => unknown;
type MilestoneListener = (event: MilestoneEvent) => unknown;

/** What a plugin's server module receives in `setup(ctx)`. */
export interface PluginServerContext {
  readonly id: string;
  /** The plugin's own folder. */
  readonly dir: string;
  /** A folder the plugin may keep state in; it survives updates of the plugin. */
  readonly dataDir: string;
  readonly log: {
    readonly info: (...args: ReadonlyArray<unknown>) => void;
    readonly warn: (...args: ReadonlyArray<unknown>) => void;
    readonly error: (...args: ReadonlyArray<unknown>) => void;
  };
  /** Methods the plugin's web code calls with `api.server.call(method, input)`. */
  readonly rpc: { readonly handle: (method: string, handler: Handler) => void };
  /** Milestones: `thread.run_settled`, `thread.needs_input`, … or `*` for all of them. */
  readonly on: (type: MilestoneEvent["type"] | "*", listener: MilestoneListener) => void;
  /** Runs when the plugin is unloaded: on edit, removal or server shutdown. */
  readonly onDispose: (dispose: () => unknown) => void;
}

interface PluginServerModule {
  readonly setup: (ctx: PluginServerContext) => unknown;
}

interface LoadedPlugin {
  readonly summary: PluginSummary;
  readonly web: { readonly hash: string; readonly code: string } | null;
  readonly handlers: ReadonlyMap<string, Handler>;
  readonly dispose: Effect.Effect<void>;
}

export class PluginHost extends Context.Service<
  PluginHost,
  {
    readonly list: Effect.Effect<PluginsListResult>;
    readonly getWebBundle: (id: string) => Effect.Effect<PluginsGetWebBundleResult, PluginError>;
    readonly call: (input: PluginsCallInput) => Effect.Effect<PluginsCallResult, PluginError>;
  }
>()("t3/plugins/PluginHost") {}

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

const within = <A>(work: Promise<A>, ms: number, what: string): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    // @effect-diagnostics-next-line globalTimers:off -- plugin code runs on real time.
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms / 1000}s.`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** Resolves a manifest path, refusing one that leaves the plugin folder. */
const inside = (dir: string, relative: string): string | undefined => {
  const resolved = NodePath.resolve(dir, relative);
  return resolved.startsWith(dir + NodePath.sep) ? resolved : undefined;
};

/** Size and mtime of every file under the plugins folder, so an edit reloads on the next read. */
const fingerprint = async (root: string): Promise<string> => {
  const parts: Array<string> = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || parts.length > MAX_SCANNED_FILES) return;
    let entries: Array<import("node:fs").Dirent>;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path, depth + 1);
      } else if (entry.isFile()) {
        const stat = await NodeFSP.stat(path).catch(() => undefined);
        if (stat) parts.push(`${path}:${stat.size}:${stat.mtimeMs}`);
      }
    }
  };
  await walk(root, 0);
  return NodeCrypto.createHash("sha256").update(parts.join("\n")).digest("hex");
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const hub = yield* MilestoneHub.MilestoneHub;
  const root = Option.getOrElse(yield* pluginsOverride, () =>
    NodePath.join(config.baseDir, "plugins"),
  );
  const dataRoot = NodePath.join(config.stateDir, "plugin-data");
  const reloading = Semaphore.makeUnsafe(1);

  let loaded: ReadonlyArray<LoadedPlugin> = [];
  let loadedFingerprint: string | undefined;
  // Node keeps a module by its address, so each load imports the entry under a fresh one.
  let generation = 0;

  const loadOne = Effect.fn("PluginHost.loadOne")(function* (folder: string) {
    const dir = NodePath.join(root, folder);
    const fallback = { id: folder, name: folder, version: "?" };
    const failed = (error: string): LoadedPlugin => ({
      summary: { ...fallback, webHash: null, serverStatus: "error", error, methods: [] },
      web: null,
      handlers: new Map(),
      dispose: Effect.void,
    });

    const raw = yield* Effect.promise(() =>
      NodeFSP.readFile(NodePath.join(dir, PLUGIN_MANIFEST_FILE), "utf8").then(
        (text) => ({ ok: true as const, text }),
        (cause: unknown) => ({ ok: false as const, cause }),
      ),
    );
    if (!raw.ok) return failed(`Cannot read ${PLUGIN_MANIFEST_FILE}: ${errorText(raw.cause)}`);
    const decoded = decodeManifest(raw.text);
    if (Exit.isFailure(decoded)) {
      return failed(`${PLUGIN_MANIFEST_FILE} is invalid: ${errorText(decoded.cause)}`);
    }
    const manifest = decoded.value;
    if (manifest.id !== folder) {
      return failed(`The manifest id "${manifest.id}" must match its folder name "${folder}".`);
    }

    const base = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description === undefined ? {} : { description: manifest.description }),
    };
    const problems: Array<string> = [];

    let web: LoadedPlugin["web"] = null;
    if (manifest.web !== undefined) {
      const webPath = inside(dir, manifest.web);
      const code =
        webPath === undefined
          ? undefined
          : yield* Effect.promise(() => NodeFSP.readFile(webPath, "utf8").catch(() => undefined));
      if (webPath === undefined) problems.push("The web path leaves the plugin folder.");
      else if (code === undefined) problems.push(`Cannot read the web bundle ${manifest.web}.`);
      else if (Buffer.byteLength(code) > PLUGIN_WEB_BUNDLE_MAX_BYTES) {
        problems.push(`The web bundle is larger than ${PLUGIN_WEB_BUNDLE_MAX_BYTES} bytes.`);
      } else {
        web = { hash: NodeCrypto.createHash("sha256").update(code).digest("hex"), code };
      }
    }

    const handlers = new Map<string, Handler>();
    const listeners: Array<{ type: string; listener: MilestoneListener }> = [];
    const disposers: Array<() => unknown> = [];
    const scope = yield* Scope.make();
    let serverStatus: PluginSummary["serverStatus"] = "none";

    if (manifest.server !== undefined) {
      const serverPath = inside(dir, manifest.server);
      if (serverPath === undefined) {
        serverStatus = "error";
        problems.push("The server path leaves the plugin folder.");
      } else {
        const dataDir = NodePath.join(dataRoot, manifest.id);
        const prefix = `[plugin:${manifest.id}]`;
        let open = true;
        const whileSettingUp = (what: string) => {
          if (!open) throw new Error(`${what} must be called during setup.`);
        };
        const ctx: PluginServerContext = {
          id: manifest.id,
          dir,
          dataDir,
          log: {
            info: (...args) => console.info(prefix, ...args),
            warn: (...args) => console.warn(prefix, ...args),
            error: (...args) => console.error(prefix, ...args),
          },
          rpc: {
            handle: (method, handler) => {
              whileSettingUp("ctx.rpc.handle");
              handlers.set(method, handler);
            },
          },
          on: (type, listener) => {
            whileSettingUp("ctx.on");
            listeners.push({ type, listener });
          },
          onDispose: (dispose) => {
            disposers.push(dispose);
          },
        };
        const url = `${NodeURL.pathToFileURL(serverPath).href}?v=${++generation}`;
        const setup = yield* Effect.promise(() =>
          within(
            (async () => {
              await NodeFSP.mkdir(dataDir, { recursive: true });
              const imported = (await import(url)) as { readonly default?: unknown };
              const exported = imported.default;
              const module: PluginServerModule | undefined =
                typeof exported === "function"
                  ? { setup: exported as PluginServerModule["setup"] }
                  : typeof (exported as PluginServerModule | undefined)?.setup === "function"
                    ? (exported as PluginServerModule)
                    : undefined;
              if (module === undefined) {
                throw new Error(
                  "The server module must default-export a setup function or { setup(ctx) }.",
                );
              }
              await module.setup(ctx);
            })(),
            SETUP_DEADLINE_MS,
            "The server module's setup",
          ).then(
            () => undefined,
            (cause: unknown) => errorText(cause),
          ),
        );
        open = false;
        if (setup === undefined) {
          serverStatus = "running";
        } else {
          serverStatus = "error";
          handlers.clear();
          listeners.length = 0;
          problems.push(setup);
        }
      }
    }

    if (listeners.length > 0) {
      yield* hub.subscribe().pipe(
        Effect.flatMap((events) =>
          Stream.runForEach(events, (event) =>
            Effect.promise(async () => {
              for (const { type, listener } of listeners) {
                if (type !== "*" && type !== event.type) continue;
                try {
                  await listener(event);
                } catch (cause) {
                  console.error(`[plugin:${manifest.id}] ${event.type} listener failed:`, cause);
                }
              }
            }),
          ),
        ),
        Effect.scoped,
        Effect.forkIn(scope),
      );
    }

    return {
      summary: {
        ...base,
        webHash: web?.hash ?? null,
        serverStatus,
        ...(problems.length === 0 ? {} : { error: problems.join(" ") }),
        methods: [...handlers.keys()],
      },
      web,
      handlers,
      dispose: Effect.gen(function* () {
        yield* Scope.close(scope, Exit.void);
        for (const dispose of disposers.toReversed()) {
          yield* Effect.promise(async () => {
            try {
              await dispose();
            } catch (cause) {
              console.error(`[plugin:${manifest.id}] dispose failed:`, cause);
            }
          });
        }
      }),
    } satisfies LoadedPlugin;
  });

  /** Reloads every plugin when anything under the folder changed since the last load. */
  const refresh = reloading.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Effect.promise(() => fingerprint(root));
      if (current === loadedFingerprint) return;
      for (const plugin of loaded) yield* plugin.dispose;
      const folders = yield* Effect.promise(() =>
        NodeFSP.readdir(root, { withFileTypes: true }).then(
          (entries) =>
            entries
              .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
              .map((entry) => entry.name)
              .toSorted(),
          () => [] as Array<string>,
        ),
      );
      loaded = yield* Effect.forEach(folders, loadOne);
      loadedFingerprint = current;
      for (const plugin of loaded) {
        const { id, serverStatus, error } = plugin.summary;
        if (error) yield* Effect.logWarning(`Plugin ${id}: ${error}`);
        else yield* Effect.logInfo(`Plugin ${id} loaded (server: ${serverStatus}).`);
      }
    }),
  );

  const find = (id: string) =>
    refresh.pipe(
      Effect.flatMap(() => {
        const plugin = loaded.find((candidate) => candidate.summary.id === id);
        return plugin === undefined
          ? Effect.fail(new PluginError({ pluginId: id, message: `No plugin named "${id}".` }))
          : Effect.succeed(plugin);
      }),
    );

  yield* Effect.addFinalizer(() =>
    Effect.forEach(loaded, (plugin) => plugin.dispose, { discard: true }),
  );
  // Load at startup so server hooks run without waiting for a client to look.
  yield* refresh;

  return {
    list: refresh.pipe(Effect.map(() => ({ plugins: loaded.map((plugin) => plugin.summary) }))),
    getWebBundle: (id) =>
      find(id).pipe(
        Effect.flatMap((plugin) =>
          plugin.web === null
            ? Effect.fail(new PluginError({ pluginId: id, message: "It has no web bundle." }))
            : Effect.succeed({ id, ...plugin.web }),
        ),
      ),
    call: (input) =>
      find(input.id).pipe(
        Effect.flatMap((plugin) => {
          const handler = plugin.handlers.get(input.method);
          if (handler === undefined) {
            return Effect.fail(
              new PluginError({
                pluginId: input.id,
                message: `It has no server method "${input.method}".`,
              }),
            );
          }
          return Effect.tryPromise({
            try: () =>
              within(
                Promise.resolve().then(() => handler(input.input)),
                CALL_DEADLINE_MS,
                `${input.id}.${input.method}`,
              ),
            catch: (cause) => new PluginError({ pluginId: input.id, message: errorText(cause) }),
          }).pipe(Effect.map((output) => (output === undefined ? {} : { output })));
        }),
      ),
  } satisfies PluginHost["Service"];
});

/**
 * Plugins in the `plugins` folder of the T3 home, or wherever `T3CODE_PLUGINS` points. A plugin
 * that fails to load is reported in `plugins.list` and never stops the server.
 */
export const layer = Layer.effect(PluginHost, make);
