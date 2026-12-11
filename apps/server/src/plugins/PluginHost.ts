// @effect-diagnostics nodeBuiltinImport:off - plugins are loaded with Node's own import(), and
// the folder scan needs plain stat/readdir on code the person put in their T3 home.
// @effect-diagnostics globalConsole:off globalConsoleInEffect:off - plugin code is plain
// JavaScript with no Effect runtime; its log lines go to the server's output as they are.
import * as NodeChildProcess from "node:child_process";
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
  type PluginSettingField,
  type PluginSettingValue,
  type PluginsListResult,
  type PluginsPluginResult,
  type PluginSummary,
  type PluginsUpdateSettingsInput,
  type PluginsUpdateSettingsResult,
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

import type {
  PluginServerContext,
  PluginToolCaller,
  PluginToolDefinition,
} from "@t3tools/plugin-sdk/server";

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
type SettingsValues = Record<string, PluginSettingValue>;

export interface PluginToolSummary {
  readonly plugin: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
}

const TOOL_NAME = /^[a-z][a-z0-9_]{0,47}$/;

interface PluginServerModule {
  readonly setup: (ctx: PluginServerContext) => unknown;
}

interface LoadedPlugin {
  readonly summary: Omit<PluginSummary, "settings">;
  readonly web: { readonly hash: string; readonly code: string } | null;
  readonly handlers: ReadonlyMap<string, Handler>;
  readonly tools: ReadonlyMap<string, PluginToolDefinition>;
  /** Values the person set, without defaults. */
  stored: SettingsValues;
  readonly settingsListeners: Array<(values: SettingsValues) => unknown>;
  readonly isGit: boolean;
  readonly dispose: Effect.Effect<void>;
}

export class PluginHost extends Context.Service<
  PluginHost,
  {
    readonly list: Effect.Effect<PluginsListResult>;
    readonly getWebBundle: (id: string) => Effect.Effect<PluginsGetWebBundleResult, PluginError>;
    readonly call: (input: PluginsCallInput) => Effect.Effect<PluginsCallResult, PluginError>;
    readonly updateSettings: (
      input: PluginsUpdateSettingsInput,
    ) => Effect.Effect<PluginsUpdateSettingsResult, PluginError>;
    readonly listTools: Effect.Effect<ReadonlyArray<PluginToolSummary>>;
    /** Clones a git repository or copies a folder into the plugins folder and loads it. */
    readonly install: (source: string) => Effect.Effect<PluginsPluginResult, PluginError>;
    /** Removes the plugin's folder. Its settings and data folder stay. */
    readonly uninstall: (id: string) => Effect.Effect<void, PluginError>;
    /** `git pull --ff-only` in a plugin installed from git. */
    readonly pull: (id: string) => Effect.Effect<PluginsPluginResult, PluginError>;
    readonly callTool: (input: {
      readonly plugin: string;
      readonly name: string;
      readonly input: unknown;
      /** The thread whose agent called the tool, when the call came from one. */
      readonly caller?: PluginToolCaller;
    }) => Effect.Effect<unknown, PluginError>;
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

const fitsField = (field: PluginSettingField, value: unknown): value is PluginSettingValue =>
  typeof value === field.type &&
  (field.enum === undefined || field.enum.includes(value as string)) &&
  (typeof value !== "number" || Number.isFinite(value));

/** Defaults, overlaid with the stored values that still fit the form. */
const resolveSettings = (
  schema: Readonly<Record<string, PluginSettingField>>,
  stored: SettingsValues,
): SettingsValues => {
  const values: SettingsValues = {};
  for (const [key, field] of Object.entries(schema)) {
    const value = stored[key];
    if (fitsField(field, value)) values[key] = value;
    else if (field.default !== undefined) values[key] = field.default;
  }
  return values;
};

const readSettingsFile = async (path: string): Promise<SettingsValues> => {
  try {
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as SettingsValues)
      : {};
  } catch {
    return {};
  }
};

const writeSettingsFile = async (path: string, values: SettingsValues): Promise<void> => {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temporary, `${JSON.stringify(values, null, 2)}\n`);
  await NodeFSP.rename(temporary, path);
};

const GIT_SOURCE = /^(?:https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/;
const GIT_DEADLINE_MS = 120_000;

const git = (args: ReadonlyArray<string>, cwd?: string): Promise<string> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: GIT_DEADLINE_MS,
        // Never wait on a credential prompt nobody can answer.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
    );
  });

/** Fetches `source` into a new folder under `root` and returns the folder and the plugin's id. */
const fetchPlugin = async (root: string, source: string): Promise<string> => {
  await NodeFSP.mkdir(root, { recursive: true });
  const staging = NodePath.join(root, `.install-${NodeCrypto.randomUUID()}`);
  try {
    if (GIT_SOURCE.test(source)) {
      await git(["clone", "--depth", "1", "--", source, staging]);
    } else if (NodePath.isAbsolute(source)) {
      await NodeFSP.cp(source, staging, {
        recursive: true,
        filter: (path) => !path.split(NodePath.sep).includes("node_modules"),
      });
    } else {
      throw new Error("Give a git URL (https, ssh or git@host:path) or an absolute folder path.");
    }
    const manifest = decodeManifest(
      await NodeFSP.readFile(NodePath.join(staging, PLUGIN_MANIFEST_FILE), "utf8").catch(() => {
        throw new Error(`It has no ${PLUGIN_MANIFEST_FILE} at its top level.`);
      }),
    );
    if (Exit.isFailure(manifest)) {
      throw new Error(`Its ${PLUGIN_MANIFEST_FILE} is invalid: ${errorText(manifest.cause)}`);
    }
    const target = NodePath.join(root, manifest.value.id);
    const taken = await NodeFSP.stat(target).then(
      () => true,
      () => false,
    );
    if (taken) throw new Error(`A plugin named "${manifest.value.id}" is already installed.`);
    await NodeFSP.rename(staging, target);
    return manifest.value.id;
  } catch (error) {
    await NodeFSP.rm(staging, { recursive: true, force: true });
    throw error;
  }
};

const NO_CALLER: PluginToolCaller = { threadId: null, environmentId: null };

const callWithDeadline = (pluginId: string, what: string, run: () => unknown) =>
  Effect.tryPromise({
    try: () => within(Promise.resolve().then(run), CALL_DEADLINE_MS, `${pluginId}.${what}`),
    catch: (cause) => new PluginError({ pluginId, message: errorText(cause) }),
  });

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
  // Apart from the data folder, so a plugin's own files never hold the person's choices.
  const settingsRoot = NodePath.join(config.stateDir, "plugin-settings");
  const settingsPath = (id: string) => NodePath.join(settingsRoot, `${id}.json`);
  const reloading = Semaphore.makeUnsafe(1);

  let loaded: ReadonlyArray<LoadedPlugin> = [];
  let loadedFingerprint: string | undefined;
  // Node keeps a module by its address, so each load imports the entry under a fresh one.
  let generation = 0;

  const loadOne = Effect.fn("PluginHost.loadOne")(function* (folder: string) {
    const dir = NodePath.join(root, folder);
    const fallback = { id: folder, name: folder, version: "?" };
    const failed = (error: string): LoadedPlugin => ({
      summary: {
        ...fallback,
        webHash: null,
        serverStatus: "error",
        error,
        methods: [],
        tools: [],
        settingsSchema: {},
      },
      web: null,
      handlers: new Map(),
      tools: new Map(),
      stored: {},
      settingsListeners: [],
      isGit: false,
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

    const settingsSchema = manifest.settings ?? {};
    const stored = yield* Effect.promise(() => readSettingsFile(settingsPath(manifest.id)));
    const settingsListeners: Array<(values: SettingsValues) => unknown> = [];
    // The plugin's record, filled in below; `ctx.settings.get` reads its current values.
    const holder: { plugin?: LoadedPlugin } = {};
    const tools = new Map<string, PluginToolDefinition>();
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
          settings: {
            get: () => resolveSettings(settingsSchema, holder.plugin?.stored ?? stored),
            onChange: (listener) => {
              settingsListeners.push(listener);
            },
          },
          tools: {
            add: (tool) => {
              whileSettingUp("ctx.tools.add");
              if (!TOOL_NAME.test(tool.name)) {
                throw new Error(`Tool name "${tool.name}" must match ${TOOL_NAME}.`);
              }
              if (typeof tool.handler !== "function") {
                throw new Error(`Tool "${tool.name}" needs a handler function.`);
              }
              tools.set(tool.name, tool);
            },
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
          tools.clear();
          listeners.length = 0;
          settingsListeners.length = 0;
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

    const plugin: LoadedPlugin = {
      summary: {
        ...base,
        webHash: web?.hash ?? null,
        serverStatus,
        ...(problems.length === 0 ? {} : { error: problems.join(" ") }),
        methods: [...handlers.keys()],
        tools: [...tools.values()].map(({ name, description }) => ({ name, description })),
        settingsSchema,
      },
      web,
      handlers,
      tools,
      stored,
      isGit: yield* Effect.promise(() =>
        NodeFSP.stat(NodePath.join(dir, ".git")).then(
          () => true,
          () => false,
        ),
      ),
      settingsListeners,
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
    };
    holder.plugin = plugin;
    return plugin;
  });

  const summaryOf = (plugin: LoadedPlugin): PluginSummary => ({
    ...plugin.summary,
    settings: resolveSettings(plugin.summary.settingsSchema, plugin.stored),
    ...(plugin.isGit ? { git: true } : {}),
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

  const failWith = (pluginId: string) => (cause: unknown) =>
    new PluginError({ pluginId, message: errorText(cause) });
  /** Reloads everything now, without waiting for the folder scan to notice. */
  const forceRefresh = Effect.sync(() => {
    loadedFingerprint = undefined;
  }).pipe(Effect.andThen(refresh));

  yield* Effect.addFinalizer(() =>
    Effect.forEach(loaded, (plugin) => plugin.dispose, { discard: true }),
  );
  // Load at startup so server hooks run without waiting for a client to look.
  yield* refresh;

  return {
    list: refresh.pipe(Effect.map(() => ({ plugins: loaded.map(summaryOf) }))),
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
          return callWithDeadline(input.id, input.method, () => handler(input.input)).pipe(
            Effect.map((output) => (output === undefined ? {} : { output })),
          );
        }),
      ),
    updateSettings: (input) =>
      find(input.id).pipe(
        Effect.flatMap((plugin) => {
          const schema = plugin.summary.settingsSchema;
          const next: SettingsValues = { ...plugin.stored };
          for (const [key, value] of Object.entries(input.values)) {
            const field = schema[key];
            if (field === undefined) {
              return Effect.fail(
                new PluginError({ pluginId: input.id, message: `It has no setting "${key}".` }),
              );
            }
            if (value === null) {
              delete next[key];
            } else if (fitsField(field, value)) {
              next[key] = value;
            } else {
              return Effect.fail(
                new PluginError({
                  pluginId: input.id,
                  message: `"${key}" must be a ${field.type}${field.enum ? ` (one of ${field.enum.join(", ")})` : ""}.`,
                }),
              );
            }
          }
          return Effect.tryPromise({
            try: () => writeSettingsFile(settingsPath(input.id), next),
            catch: (cause) => new PluginError({ pluginId: input.id, message: errorText(cause) }),
          }).pipe(
            Effect.tap(() =>
              Effect.promise(async () => {
                plugin.stored = next;
                const values = resolveSettings(schema, next);
                for (const listener of plugin.settingsListeners) {
                  try {
                    await listener(values);
                  } catch (cause) {
                    console.error(`[plugin:${input.id}] settings listener failed:`, cause);
                  }
                }
              }),
            ),
            Effect.map(() => ({ plugin: summaryOf(plugin) })),
          );
        }),
      ),
    install: (source) =>
      Effect.tryPromise({
        try: () => fetchPlugin(root, source),
        catch: failWith(source),
      }).pipe(
        Effect.tap(() => forceRefresh),
        Effect.flatMap(find),
        Effect.map((plugin) => ({ plugin: summaryOf(plugin) })),
      ),
    uninstall: (id) =>
      find(id).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: () => NodeFSP.rm(NodePath.join(root, id), { recursive: true, force: true }),
            catch: failWith(id),
          }),
        ),
        Effect.andThen(forceRefresh),
      ),
    pull: (id) =>
      find(id).pipe(
        Effect.flatMap((plugin) =>
          plugin.isGit
            ? Effect.tryPromise({
                try: () => git(["pull", "--ff-only"], NodePath.join(root, id)),
                catch: failWith(id),
              })
            : Effect.fail(
                new PluginError({ pluginId: id, message: "It was not installed from git." }),
              ),
        ),
        Effect.andThen(forceRefresh),
        Effect.andThen(find(id)),
        Effect.map((plugin) => ({ plugin: summaryOf(plugin) })),
      ),
    listTools: refresh.pipe(
      Effect.map(() =>
        loaded.flatMap((plugin) =>
          [...plugin.tools.values()].map((tool) => ({
            plugin: plugin.summary.id,
            name: tool.name,
            description: tool.description,
            ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
          })),
        ),
      ),
    ),
    callTool: (input) =>
      find(input.plugin).pipe(
        Effect.flatMap((plugin) => {
          const tool = plugin.tools.get(input.name);
          return tool === undefined
            ? Effect.fail(
                new PluginError({
                  pluginId: input.plugin,
                  message: `It has no tool "${input.name}". List them with t3_plugin_tools_list.`,
                }),
              )
            : callWithDeadline(input.plugin, input.name, () =>
                tool.handler(input.input, input.caller ?? NO_CALLER),
              );
        }),
      ),
  } satisfies PluginHost["Service"];
});

/**
 * Plugins in the `plugins` folder of the T3 home, or wherever `T3CODE_PLUGINS` points. A plugin
 * that fails to load is reported in `plugins.list` and never stops the server.
 */
export const layer = Layer.effect(PluginHost, make);
