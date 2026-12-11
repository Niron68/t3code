import { field } from "../unknownField.ts";

// Reads Claude Code's undocumented session transcript. Anything this does not recognize makes
// the callers give up, so a format change falls back to a blocking /compact instead of losing turns.

const CHAIN_TYPES: ReadonlySet<unknown> = new Set(["user", "assistant", "attachment", "system"]);

type Entry = object;

const uuidOf = (entry: Entry) => {
  const uuid = field(entry, "uuid");
  return typeof uuid === "string" ? uuid : undefined;
};

const isChainEntry = (entry: Entry) =>
  uuidOf(entry) !== undefined &&
  CHAIN_TYPES.has(field(entry, "type")) &&
  field(entry, "isSidechain") !== true;

const isCompactionEntry = (entry: Entry) =>
  (field(entry, "type") === "system" && field(entry, "subtype") === "compact_boundary") ||
  field(entry, "isCompactSummary") === true;

// A tool result, or an assistant message that ended without calling a tool.
const isCompletedEntry = (entry: Entry) => {
  const message = field(entry, "message");
  const content = field(message, "content");
  if (field(entry, "type") === "user") {
    return (
      Array.isArray(content) && content.some((block) => field(block, "type") === "tool_result")
    );
  }
  const stopReason = field(message, "stop_reason");
  return (
    field(entry, "type") === "assistant" &&
    typeof stopReason === "string" &&
    stopReason !== "tool_use"
  );
};

const blockIds = (entry: Entry, type: "tool_use" | "tool_result") => {
  const content = field(field(entry, "message"), "content");
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const id = field(block, type === "tool_use" ? "id" : "tool_use_id");
    return field(block, "type") === type && typeof id === "string" ? [id] : [];
  });
};

/** The transcript's entries, or undefined when a line other than a half-written last one is not JSON. */
function parseTranscript(text: string): ReadonlyArray<Entry> | undefined {
  const lines = text.split("\n");
  const entries: Array<Entry> = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      if (lines.slice(index + 1).every((rest) => rest.trim() === "")) break;
      return undefined;
    }
    if (typeof entry !== "object" || entry === null) return undefined;
    entries.push(entry);
  }
  return entries;
}

/** The active branch from its first entry to the newest one, following `parentUuid`. */
function activeChain(entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> | undefined {
  // Other entries with an id, such as progress, can sit between two chain entries; the walk
  // passes through them without keeping them, as Claude's own fork does.
  const byUuid = new Map<string, Entry>();
  let head: Entry | undefined;
  for (const entry of entries) {
    const uuid = uuidOf(entry);
    if (uuid === undefined || field(entry, "isSidechain") === true) continue;
    byUuid.set(uuid, entry);
    if (isChainEntry(entry)) head = entry;
  }
  const chain: Array<Entry> = [];
  let steps = 0;
  for (let entry = head; entry !== undefined;) {
    if (isChainEntry(entry)) chain.push(entry);
    if (++steps > byUuid.size) return undefined;
    const parent = field(entry, "parentUuid");
    if (parent === null) break;
    if (typeof parent !== "string") return undefined;
    entry = byUuid.get(parent);
    if (entry === undefined) return undefined;
  }
  return chain.reverse();
}

const compactedAfter = (entries: ReadonlyArray<Entry>, uuid: string) => {
  const index = entries.findIndex((entry) => uuidOf(entry) === uuid);
  return index < 0 || entries.slice(index + 1).some(isCompactionEntry);
};

const messageIdOf = (entry: Entry) => {
  const id = field(field(entry, "message"), "id");
  return field(entry, "type") === "assistant" && typeof id === "string" ? id : undefined;
};

/**
 * The chain after the cut plus parallel calls on sibling branches, placed as the SDK loader does:
 * after the message's last chain entry, calls then results by timestamp; a result linked only by
 * tool id joins only while its call is unanswered. Undefined for an unplaceable branch (rewind).
 */
function tailWithParallelCalls(
  entries: ReadonlyArray<Entry>,
  chain: ReadonlyArray<Entry>,
  cutIndex: number,
  cutUuid: string,
): ReadonlyArray<Entry> | undefined {
  const tail = chain.slice(cutIndex + 1);
  const onChain = new Set(chain.map(uuidOf));
  const seen = new Set<string>();
  const offChain = entries
    .slice(entries.findIndex((entry) => uuidOf(entry) === cutUuid) + 1)
    .filter((entry) => {
      const uuid = uuidOf(entry);
      if (!isChainEntry(entry) || onChain.has(uuid) || seen.has(uuid!)) return false;
      seen.add(uuid!);
      return true;
    });
  if (offChain.length === 0) return tail;
  const anchors = new Map<string, Entry>();
  for (const entry of tail) {
    const id = messageIdOf(entry);
    if (id !== undefined) anchors.set(id, entry);
  }
  const groupOf = new Map<string, string>();
  const callOwners = new Map<string, string>();
  for (const entry of [...tail, ...offChain]) {
    const id = messageIdOf(entry);
    if (id === undefined) continue;
    groupOf.set(uuidOf(entry)!, id);
    for (const call of blockIds(entry, "tool_use")) callOwners.set(call, id);
  }
  const answered = new Set(chain.flatMap((entry) => blockIds(entry, "tool_result")));
  const placed = new Map<
    Entry,
    { calls: Array<Entry>; direct: Array<Entry>; linked: Array<Entry> }
  >();
  const groupAt = (anchor: Entry) => {
    const group = placed.get(anchor) ?? { calls: [], direct: [], linked: [] };
    placed.set(anchor, group);
    return group;
  };
  for (const entry of offChain) {
    if (field(entry, "type") === "assistant") {
      const id = messageIdOf(entry);
      const anchor = id === undefined ? undefined : anchors.get(id);
      if (anchor === undefined) return undefined;
      groupAt(anchor).calls.push(entry);
      continue;
    }
    const results = blockIds(entry, "tool_result");
    if (results.length === 0) continue;
    const parent = field(entry, "parentUuid");
    const parentGroup = typeof parent === "string" ? groupOf.get(parent) : undefined;
    const owners = new Set(results.map((id) => callOwners.get(id)));
    const [owner] = owners;
    const id = parentGroup ?? (owners.size === 1 ? owner : undefined);
    const anchor = id === undefined ? undefined : anchors.get(id);
    if (anchor === undefined) return undefined;
    const group = groupAt(anchor);
    (parentGroup === undefined ? group.linked : group.direct).push(entry);
  }
  const byTime = (left: Entry, right: Entry) =>
    String(field(left, "timestamp") ?? "").localeCompare(String(field(right, "timestamp") ?? ""));
  return tail.flatMap((entry) => {
    const group = placed.get(entry);
    if (group === undefined) return [entry];
    for (const result of group.direct)
      for (const id of blockIds(result, "tool_result")) answered.add(id);
    const linked = group.linked.filter((result) => {
      const ids = blockIds(result, "tool_result");
      if (ids.every((id) => answered.has(id))) return false;
      for (const id of ids) answered.add(id);
      return true;
    });
    return [
      entry,
      ...group.calls.toSorted(byTime),
      ...[...group.direct, ...linked].toSorted(byTime),
    ];
  });
}

/** The newest completed entry on the session's active branch, the point to copy it at. */
export function claudeCompactionCutPoint(transcript: string): string | undefined {
  const entries = parseTranscript(transcript);
  const chain = entries === undefined ? undefined : activeChain(entries);
  if (entries === undefined || chain === undefined) return undefined;
  // Every tool call up to the cut must have its result by then, or the tail would carry a result
  // whose call the summary replaced. A result on a sibling branch counts: the fork keeps it.
  const position = new Map(entries.map((entry, index) => [entry, index]));
  const answered = new Set<string>();
  const open = new Set<string>();
  let read = 0;
  let cut: Entry | undefined;
  for (const entry of chain) {
    for (const at = position.get(entry)!; read <= at; read++) {
      if (field(entries[read]!, "isSidechain") === true) continue;
      for (const id of blockIds(entries[read]!, "tool_result")) answered.add(id);
    }
    for (const id of blockIds(entry, "tool_use")) open.add(id);
    for (const id of open) if (answered.has(id)) open.delete(id);
    if (open.size === 0 && isCompletedEntry(entry)) cut = entry;
  }
  const cutUuid = cut === undefined ? undefined : uuidOf(cut);
  return cutUuid === undefined || compactedAfter(entries, cutUuid) ? undefined : cutUuid;
}

/**
 * The lines that append the source's work after `cutPoint` to the compacted copy, or undefined
 * when the source no longer continues from the cut (compacted, rewound) or an entry is not one
 * this understands. Each appended entry is re-chained after the copy's newest entry and records
 * the source entry it came from, as Claude's own fork does.
 */
export function claudePreparedCompactionTail(input: {
  readonly source: string;
  readonly copy: string;
  readonly sourceSessionId: string;
  readonly copySessionId: string;
  readonly cutPoint: string;
  readonly newUuid: () => string;
}): ReadonlyArray<string> | undefined {
  const sourceEntries = parseTranscript(input.source);
  const copyEntries = parseTranscript(input.copy);
  const sourceChain = sourceEntries === undefined ? undefined : activeChain(sourceEntries);
  if (sourceEntries === undefined || copyEntries === undefined || sourceChain === undefined) {
    return undefined;
  }
  const cutIndex = sourceChain.findIndex((entry) => uuidOf(entry) === input.cutPoint);
  if (cutIndex < 0 || compactedAfter(sourceEntries, input.cutPoint)) return undefined;
  const copiedCut = copyEntries.findLastIndex(
    (entry) => field(field(entry, "forkedFrom"), "messageUuid") === input.cutPoint,
  );
  if (copiedCut < 0 || !copyEntries.slice(copiedCut + 1).some(isCompactionEntry)) return undefined;
  const copyHead = copyEntries.findLast(isChainEntry);
  let parentUuid = copyHead === undefined ? undefined : uuidOf(copyHead);
  if (parentUuid === undefined) return undefined;

  const tail = tailWithParallelCalls(sourceEntries, sourceChain, cutIndex, input.cutPoint);
  if (tail === undefined) return undefined;
  // Every call in the tail gets exactly one result after it and no entry repeats, or the copy
  // would not match what Claude loads. A call a Stop cut off falls back too.
  const calls = new Set<string>();
  const results = new Set<string>();
  const uuids = new Set<string>();
  for (const entry of tail) {
    const uuid = uuidOf(entry)!;
    if (uuids.has(uuid)) return undefined;
    uuids.add(uuid);
    for (const id of blockIds(entry, "tool_use")) {
      if (calls.has(id)) return undefined;
      calls.add(id);
    }
    for (const id of blockIds(entry, "tool_result")) {
      if (!calls.has(id) || results.has(id)) return undefined;
      results.add(id);
    }
  }
  if (results.size !== calls.size) return undefined;
  const copiedUuids = new Map<string, string>();
  const lines: Array<string> = [];
  for (const entry of tail) {
    if (field(entry, "sessionId") !== input.sourceSessionId) return undefined;
    const sourceUuid = uuidOf(entry)!;
    const uuid = input.newUuid();
    copiedUuids.set(sourceUuid, uuid);
    const {
      logicalParentUuid: _logicalParent,
      sourceToolAssistantUUID,
      ...rest
    } = entry as Record<string, unknown>;
    const toolAssistant =
      typeof sourceToolAssistantUUID === "string"
        ? copiedUuids.get(sourceToolAssistantUUID)
        : undefined;
    lines.push(
      JSON.stringify({
        ...rest,
        uuid,
        parentUuid,
        sessionId: input.copySessionId,
        forkedFrom: { sessionId: input.sourceSessionId, messageUuid: sourceUuid },
        ...(toolAssistant === undefined ? {} : { sourceToolAssistantUUID: toolAssistant }),
      }),
    );
    parentUuid = uuid;
  }
  // Claude resumes at the newest last-prompt's leaf when the copy has one.
  if (copyEntries.some((entry) => field(entry, "type") === "last-prompt") && tail.length > 0) {
    lines.push(
      JSON.stringify({ type: "last-prompt", leafUuid: parentUuid, sessionId: input.copySessionId }),
    );
  }
  return lines;
}

/**
 * The entry in this transcript that is `cursor`, or that a fork copied from it. Undefined when
 * neither is here; `sources` lists the sessions this one copied entries from.
 */
export function claudeCursorInTranscript(
  transcript: string,
  cursor: string,
): { readonly uuid: string | undefined; readonly sources: ReadonlyArray<string> } {
  const entries = parseTranscript(transcript) ?? [];
  const sources = new Set<string>();
  let copied: string | undefined;
  for (const entry of entries) {
    const uuid = uuidOf(entry);
    if (uuid === cursor) return { uuid, sources: [] };
    const forkedFrom = field(entry, "forkedFrom");
    const sourceSession = field(forkedFrom, "sessionId");
    if (typeof sourceSession === "string") sources.add(sourceSession);
    if (uuid !== undefined && field(forkedFrom, "messageUuid") === cursor) copied ??= uuid;
  }
  return { uuid: copied, sources: [...sources] };
}

/** The entry copied from `sourceUuid` of `sourceSessionId`, when this transcript holds one. */
export function claudeCopyOf(
  transcript: string,
  sourceSessionId: string,
  sourceUuid: string,
): string | undefined {
  for (const entry of parseTranscript(transcript) ?? []) {
    const forkedFrom = field(entry, "forkedFrom");
    if (
      field(forkedFrom, "sessionId") === sourceSessionId &&
      field(forkedFrom, "messageUuid") === sourceUuid
    ) {
      return uuidOf(entry);
    }
  }
  return undefined;
}
