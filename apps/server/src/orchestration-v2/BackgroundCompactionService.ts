import type {
  OrchestrationV2DomainEvent,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  invalidatesBackgroundCompaction,
  shouldPrepareBackgroundCompaction,
  type BackgroundCompactionSource,
  type BackgroundCompactionStart,
  type PreparedBackgroundCompaction,
} from "./BackgroundCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

type Entry =
  | { readonly state: "starting"; readonly source: BackgroundCompactionStart }
  | { readonly state: "preparing"; readonly source: BackgroundCompactionSource }
  | ({ readonly state: "ready" | "applying" } & PreparedBackgroundCompaction);

/**
 * At most one background compaction per provider thread, in memory: a restart loses them and the
 * thread compacts as it did before. Turn start takes a ready one; the watcher fills and drops them.
 * A taken one stays while turn start applies it, so the watcher can still drop it.
 */
export class BackgroundCompactions extends Context.Service<
  BackgroundCompactions,
  {
    readonly ready: (
      providerThreadId: ProviderThreadId,
    ) => Effect.Effect<PreparedBackgroundCompaction | undefined>;
    /** Marks it applying; false when another caller took it or the watcher dropped it first. */
    readonly take: (compaction: PreparedBackgroundCompaction) => Effect.Effect<boolean>;
    /** Removes a taken one; false when the watcher dropped it while it was applied. */
    readonly release: (compaction: PreparedBackgroundCompaction) => Effect.Effect<boolean>;
    /** Registers a prepare before its first read, so every invalidation reaches it. */
    readonly reserve: (start: BackgroundCompactionStart) => Effect.Effect<boolean>;
    /** False when the reserved start was dropped meanwhile. */
    readonly begin: (
      start: BackgroundCompactionStart,
      source: BackgroundCompactionSource,
    ) => Effect.Effect<boolean>;
    /** False when the entry was dropped while it was being prepared. */
    readonly finish: (
      source: BackgroundCompactionSource,
      prepared: ProviderAdapter.ProviderAdapterV2PreparedCompaction,
    ) => Effect.Effect<boolean>;
    readonly has: (providerThreadId: ProviderThreadId) => Effect.Effect<boolean>;
    readonly dropWhere: (
      predicate: (source: BackgroundCompactionSource | BackgroundCompactionStart) => boolean,
    ) => Effect.Effect<ReadonlyArray<Entry>>;
  }
>()("t3/orchestration-v2/BackgroundCompactionService/BackgroundCompactions") {}

const sourceOf = (entry: Entry): BackgroundCompactionSource | BackgroundCompactionStart =>
  entry.state === "starting" || entry.state === "preparing" ? entry.source : entry;

export const layer = Layer.effect(
  BackgroundCompactions,
  Effect.gen(function* () {
    const entries = yield* Ref.make(new Map<ProviderThreadId, Entry>());
    // Untraced: the worker checks these on every domain event.
    return BackgroundCompactions.of({
      ready: Effect.fnUntraced(function* (providerThreadId) {
        const entry = (yield* Ref.get(entries)).get(providerThreadId);
        return entry?.state === "ready" ? entry : undefined;
      }),
      take: Effect.fnUntraced(function* (compaction) {
        return yield* Ref.modify(entries, (current) => {
          if (current.get(compaction.providerThreadId) !== compaction) return [false, current];
          return [
            true,
            new Map(current).set(compaction.providerThreadId, {
              ...compaction,
              state: "applying",
            }),
          ];
        });
      }),
      release: Effect.fnUntraced(function* (compaction) {
        return yield* Ref.modify(entries, (current) => {
          const entry = current.get(compaction.providerThreadId);
          if (entry?.state !== "applying" || entry.prepared !== compaction.prepared) {
            return [false, current];
          }
          const next = new Map(current);
          next.delete(compaction.providerThreadId);
          return [true, next];
        });
      }),
      reserve: Effect.fnUntraced(function* (start) {
        return yield* Ref.modify(entries, (current) =>
          current.has(start.providerThreadId)
            ? [false, current]
            : [
                true,
                new Map(current).set(start.providerThreadId, { state: "starting", source: start }),
              ],
        );
      }),
      begin: Effect.fnUntraced(function* (start, source) {
        return yield* Ref.modify(entries, (current) => {
          const entry = current.get(start.providerThreadId);
          if (entry?.state !== "starting" || entry.source !== start) return [false, current];
          return [
            true,
            new Map(current).set(source.providerThreadId, { state: "preparing", source }),
          ];
        });
      }),
      finish: Effect.fnUntraced(function* (source, prepared) {
        return yield* Ref.modify(entries, (current) => {
          const entry = current.get(source.providerThreadId);
          if (entry?.state !== "preparing" || entry.source !== source) return [false, current];
          return [
            true,
            new Map(current).set(source.providerThreadId, { state: "ready", ...source, prepared }),
          ];
        });
      }),
      has: Effect.fnUntraced(function* (providerThreadId) {
        return (yield* Ref.get(entries)).has(providerThreadId);
      }),
      dropWhere: Effect.fnUntraced(function* (predicate) {
        return yield* Ref.modify(entries, (current) => {
          const dropped = [...current.values()].filter((entry) => predicate(sourceOf(entry)));
          if (dropped.length === 0) return [dropped, current];
          const next = new Map(current);
          for (const entry of dropped) next.delete(sourceOf(entry).providerThreadId);
          return [dropped, next];
        });
      }),
    });
  }),
);

/**
 * Prepares a provider's native compaction on a copy of a session while its turn keeps working,
 * once the session nears the provider's own compaction point. Turn start applies it.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const compactions = yield* BackgroundCompactions;
  const settings = yield* ServerSettings.ServerSettingsService;
  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.backgroundCompactionEnabled),
    Effect.orElseSucceed(() => false),
  );

  const discard = Effect.fn("BackgroundCompactionService.discard")(function* (
    compaction: PreparedBackgroundCompaction,
  ) {
    const session = yield* providerSessions
      .get(compaction.providerSessionId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(session)) {
      yield* session.value.discardPreparedCompaction?.(compaction.prepared) ?? Effect.void;
    }
  });

  const prepare = Effect.fn("BackgroundCompactionService.prepare")(
    function* (input: {
      readonly start: BackgroundCompactionStart;
      readonly threadId: ThreadId;
      readonly runId: RunId | undefined;
      readonly runAttemptId: RunAttemptId;
      readonly providerThreadId: ProviderThreadId;
      readonly usedTokens: number;
      readonly unsupported: Set<ProviderThreadId>;
      readonly failed: Map<ProviderThreadId, RunAttemptId>;
    }) {
      // The reservation exists now, so turning the flag off from here on drops it; an earlier
      // turn-off found nothing to drop.
      if (!(yield* enabled)) return;
      const runId =
        input.runId ??
        (yield* projections.getThreadRecords(input.threadId, ["attempts"], {
          attemptIds: [input.runAttemptId],
        })).attempts.find((attempt) => attempt.id === input.runAttemptId)?.runId;
      const run =
        runId === undefined ? undefined : yield* projections.getRun(input.threadId, runId);
      if (run?.status !== "running" || run.providerThreadId !== input.providerThreadId) return;
      const { providerThreads } = yield* projections.getThreadRecords(
        input.threadId,
        ["providerThreads"],
        { providerThreadIds: [input.providerThreadId] },
      );
      const providerThread = providerThreads.find(
        (candidate) => candidate.id === input.providerThreadId,
      );
      const sourceNativeThreadId = providerThread?.nativeThreadRef?.nativeId;
      if (
        providerThread === undefined ||
        providerThread.providerSessionId === null ||
        sourceNativeThreadId == null
      )
        return;
      const session = yield* providerSessions.get(providerThread.providerSessionId);
      const prepareCompaction = Option.isSome(session)
        ? session.value.prepareCompaction
        : undefined;
      if (Option.isNone(session) || prepareCompaction === undefined) {
        input.unsupported.add(input.providerThreadId);
        return;
      }
      const source: BackgroundCompactionSource = {
        appThreadId: input.threadId,
        providerThreadId: providerThread.id,
        providerSessionId: providerThread.providerSessionId,
        providerInstanceId: run.providerInstanceId,
        sourceNativeThreadId,
        modelSelection: run.modelSelection,
        headUnsetAtCut: providerThread.nativeConversationHeadRef === null,
        usedTokensAtCut: input.usedTokens,
      };
      if (!(yield* compactions.begin(input.start, source))) return;
      yield* Effect.logInfo("background compaction started", {
        threadId: input.threadId,
        providerThreadId: providerThread.id,
      });
      yield* Effect.uninterruptibleMask((restore) =>
        restore(prepareCompaction({ providerThread, modelSelection: run.modelSelection })).pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Exit.isSuccess(exit)
              ? compactions.finish(source, exit.value).pipe(
                  Effect.flatMap((kept) =>
                    kept
                      ? Effect.logInfo("background compaction ready", {
                          threadId: input.threadId,
                          providerThreadId: providerThread.id,
                        })
                      : discard({ ...source, prepared: exit.value }),
                  ),
                )
              : compactions
                  .dropWhere((candidate) => candidate === source)
                  .pipe(
                    Effect.andThen(
                      Cause.hasInterruptsOnly(exit.cause)
                        ? Effect.void
                        : Effect.sync(() => {
                            input.failed.set(providerThread.id, input.runAttemptId);
                          }).pipe(
                            Effect.andThen(
                              Effect.logWarning("background compaction failed", {
                                threadId: input.threadId,
                                providerThreadId: providerThread.id,
                                cause: Cause.pretty(exit.cause),
                              }),
                            ),
                          ),
                    ),
                  ),
          ),
        ),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("background compaction skipped", { cause }),
        ),
        // A prepare that stopped before it began leaves no start behind.
        Effect.ensuring(compactions.dropWhere((candidate) => candidate === input.start)),
      ),
  );

  const start = Effect.fn("BackgroundCompactionService.start")(function* () {
    const scope = yield* Effect.scope;
    const preparing = yield* FiberMap.make<ProviderThreadId>();
    // Provider threads whose session cannot prepare one; a session change may add the ability.
    const unsupported = new Set<ProviderThreadId>();
    // A failed prepare is not retried until the provider thread starts another run.
    const failed = new Map<ProviderThreadId, RunAttemptId>();
    // Where to ask for the compaction point when token usage leaves it out.
    const sessions = new Map<
      ProviderThreadId,
      { readonly providerSessionId: ProviderSessionId; readonly nativeThreadId: string }
    >();
    const sessionThreshold = Effect.fnUntraced(function* (
      threadId: ThreadId,
      providerThreadId: ProviderThreadId,
    ) {
      let target = sessions.get(providerThreadId);
      if (target === undefined) {
        const { providerThreads } = yield* projections.getThreadRecords(
          threadId,
          ["providerThreads"],
          { providerThreadIds: [providerThreadId] },
        );
        const providerThread = providerThreads.find(
          (candidate) => candidate.id === providerThreadId,
        );
        const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
        if (providerThread?.providerSessionId == null || nativeThreadId == null) return undefined;
        target = { providerSessionId: providerThread.providerSessionId, nativeThreadId };
        sessions.set(providerThreadId, target);
      }
      const session = yield* providerSessions.get(target.providerSessionId);
      if (Option.isNone(session) || session.value.prepareCompaction === undefined) {
        unsupported.add(providerThreadId);
        return undefined;
      }
      return yield* session.value.compactionThreshold?.(target.nativeThreadId) ?? Effect.undefined;
    });
    // A harness without applyPreparedCompaction uses the copy in place, so its compaction item
    // means the copy is in use or used up; clearing it then would race the harness.
    const consumedInPlace = Effect.fnUntraced(function* (
      entry: PreparedBackgroundCompaction,
      event: OrchestrationV2DomainEvent | undefined,
    ) {
      if (event?.type !== "turn-item.updated" || event.payload.type !== "compaction") return false;
      const session = yield* providerSessions
        .get(entry.providerSessionId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.isSome(session) && session.value.applyPreparedCompaction === undefined;
    });
    const drop = Effect.fnUntraced(function* (
      predicate: (source: BackgroundCompactionSource | BackgroundCompactionStart) => boolean,
      reason: string,
      event?: OrchestrationV2DomainEvent,
    ) {
      for (const entry of yield* compactions.dropWhere(predicate)) {
        const { appThreadId, providerThreadId } = sourceOf(entry);
        yield* FiberMap.remove(preparing, providerThreadId);
        // Forked: a busy harness can take seconds, and every thread's events wait on this loop.
        if (entry.state === "ready" && !(yield* consumedInPlace(entry, event))) {
          yield* Effect.forkIn(discard(entry), scope);
        }
        yield* Effect.logInfo("background compaction dropped", {
          threadId: appThreadId,
          providerThreadId,
          reason,
        });
      }
    });
    const onEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
      yield* drop((source) => invalidatesBackgroundCompaction(source, event), event.type, event);
      if (
        event.type === "provider-session.attached" ||
        event.type === "provider-session.updated" ||
        event.type === "provider-session.detached"
      ) {
        unsupported.clear();
        sessions.clear();
        return;
      }
      if (event.type === "provider-thread.updated") {
        sessions.delete(event.payload.id);
        return;
      }
      if (
        event.type !== "provider-turn.updated" ||
        event.payload.runAttemptId === null ||
        event.payload.status !== "running" ||
        event.payload.tokenUsage === undefined ||
        unsupported.has(event.payload.providerThreadId) ||
        failed.get(event.payload.providerThreadId) === event.payload.runAttemptId ||
        (yield* compactions.has(event.payload.providerThreadId)) ||
        !(yield* enabled)
      )
        return;
      const usage = event.payload.tokenUsage;
      if (
        !shouldPrepareBackgroundCompaction(
          usage,
          usage.autoCompactThreshold === undefined
            ? yield* sessionThreshold(event.threadId, event.payload.providerThreadId).pipe(
                Effect.orElseSucceed(() => undefined),
              )
            : undefined,
        )
      )
        return;
      failed.delete(event.payload.providerThreadId);
      const start = {
        appThreadId: event.threadId,
        providerThreadId: event.payload.providerThreadId,
      };
      // A prepare still unwinding owns that thread until it ends; a reservation now would have
      // no fiber to remove it, since the run below skips while one is registered.
      if (yield* FiberMap.has(preparing, event.payload.providerThreadId)) return;
      if (!(yield* compactions.reserve(start))) return;
      yield* FiberMap.run(
        preparing,
        event.payload.providerThreadId,
        prepare({
          start,
          threadId: event.threadId,
          runId: event.runId,
          runAttemptId: event.payload.runAttemptId,
          providerThreadId: event.payload.providerThreadId,
          usedTokens: usage.usedTokens,
          unsupported,
          failed,
        }),
        { onlyIfMissing: true },
      );
    });
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, onEvent));
    yield* forkParked(
      settings.streamChanges.pipe(
        Stream.map((current) => current.backgroundCompactionEnabled),
        Stream.changes,
        Stream.filter((on) => !on),
        Stream.runForEach(() => drop(() => true, "turned off")),
      ),
    );
  });

  return { start };
});
