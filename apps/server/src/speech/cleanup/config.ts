import type { Crf } from "./crf.ts";

export type Asr = "qwen3" | "parakeet" | "apple";

export type Decode = {
  readonly keepBias: number;
  readonly minSpanProb: number;
  readonly minPunctEditProb: number;
  readonly minNonseamPunctEditProb: number;
  readonly minCaseEditProb: number;
  readonly deleteOpeners: boolean;
  readonly useItn: boolean;
};

export type Config = {
  readonly maxSeqLen: number;
  readonly expectedFoldedMatmuls: number;
  readonly actionCrf: Crf;
  readonly punctPair: {
    /** `[9][131]`: left[64], right[64], deleted_between, raw_comma_or_dash, deleted_had_terminal. */
    readonly weight: ReadonlyArray<ReadonlyArray<number>>;
    readonly bias: ReadonlyArray<number>;
  };
  readonly prefixTokens: boolean;
  readonly decode: (asr: Asr) => Decode;
};

export const OUTPUTS = [
  "action_logits",
  "left_punct_proj",
  "right_punct_proj",
  "case_logits",
  "span_logits",
] as const;
export const WIDTHS = [15, 64, 64, 4, 11] as const;

const HEADS: Record<string, ReadonlyArray<string>> = {
  action: [
    "KEEP",
    "B_OPENER",
    "I_OPENER",
    "S_FILLER",
    "B_FILLER",
    "I_FILLER",
    "E_FILLER",
    "S_RESTART",
    "B_RESTART",
    "I_RESTART",
    "E_RESTART",
    "B_REPARANDUM",
    "I_REPARANDUM",
    "B_CUE",
    "I_CUE",
  ],
  punct_edit: [
    "KEEP_RAW",
    "STRIP_PUNCT",
    "SET_COMMA",
    "SET_PERIOD",
    "SET_QUESTION",
    "SET_EXCLAMATION",
    "SET_COLON",
    "SET_NEWLINE",
    "SET_BULLET",
  ],
  case_edit: ["KEEP_RAW", "CAP_FIRST", "LOWER_FIRST", "ALL_CAPS"],
  span: [
    "O",
    "B_NUMBER",
    "I_NUMBER",
    "B_EMAIL",
    "I_EMAIL",
    "B_URL",
    "I_URL",
    "B_CODE",
    "I_CODE",
    "B_UNIT",
    "I_UNIT",
  ],
};

const invalid = (what: string): never => {
  throw new Error(`cleanup runtime.json: invalid ${what}`);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown, what: string) =>
  typeof value === "number" && Number.isFinite(value) ? value : invalid(what);
const vector = (value: unknown, length: number, what: string) =>
  Array.isArray(value) && value.length === length
    ? value.map((entry) => finite(entry, what))
    : invalid(what);
const count = (value: unknown, what: string) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : invalid(what);

function parseDecode(value: unknown): Decode {
  if (value === undefined) value = {};
  if (!isRecord(value)) return invalid("decode");
  const probability = (key: string, fallback: number) => {
    const raw = value[key] ?? fallback;
    return finite(raw, key) >= 0 && (raw as number) <= 1 ? (raw as number) : invalid(key);
  };
  const flag = (key: string, fallback: boolean) => {
    const raw = value[key] ?? fallback;
    return typeof raw === "boolean" ? raw : invalid(key);
  };
  return {
    keepBias: finite(value.keep_bias ?? 0.2, "keep_bias"),
    minSpanProb: probability("min_span_prob", 0.5),
    minPunctEditProb: probability("min_punct_edit_prob", 0.95),
    // The reference stores this one threshold as f32.
    minNonseamPunctEditProb: Math.fround(probability("min_nonseam_punct_edit_prob", 0.85)),
    minCaseEditProb: probability("min_case_edit_prob", 0.95),
    deleteOpeners: flag("delete_openers", false),
    useItn: flag("use_itn", true),
  };
}

/** Validates a schema-3 `runtime.json`; every weight finite and every dimension exact. */
export function parseConfig(json: string): Config {
  const root: unknown = JSON.parse(json);
  if (!isRecord(root)) return invalid("root");
  if (root.schema_version !== 3) return invalid("schema_version");
  const maxSeqLen = count(root.max_seq_len, "max_seq_len");
  if (maxSeqLen < 5 || maxSeqLen > 512) return invalid("max_seq_len");
  const crf = isRecord(root.action_crf) ? root.action_crf : invalid("action_crf");
  const trans = Array.isArray(crf.trans) && crf.trans.length === 15 ? crf.trans : invalid("trans");
  const pair = isRecord(root.punct_pair) ? root.punct_pair : invalid("punct_pair");
  const weight =
    Array.isArray(pair.weight) && pair.weight.length === 9 ? pair.weight : invalid("weight");
  const decodeByAsr = root.decode_by_asr === undefined ? {} : root.decode_by_asr;
  if (!isRecord(decodeByAsr)) return invalid("decode_by_asr");
  const base = parseDecode(root.decode);
  const byAsr = new Map(
    Object.entries(decodeByAsr).map(([name, entry]) => [name, parseDecode(entry)]),
  );
  const heads =
    isRecord(root.schema) && isRecord(root.schema.heads) ? root.schema.heads : invalid("schema");
  for (const [name, labels] of Object.entries(HEADS)) {
    const found = heads[name];
    if (
      !Array.isArray(found) ||
      found.length !== labels.length ||
      found.some((label, i) => label !== labels[i])
    )
      invalid(`${name} labels`);
  }
  const prefixTokens = root.prefix_tokens ?? false;
  if (typeof prefixTokens !== "boolean") return invalid("prefix_tokens");
  return {
    maxSeqLen,
    expectedFoldedMatmuls: count(root.expected_folded_matmuls, "expected_folded_matmuls"),
    actionCrf: {
      start: vector(crf.start, 15, "start"),
      end: vector(crf.end, 15, "end"),
      trans: trans.map((row) => vector(row, 15, "trans")),
    },
    // The pair readout runs in f32 in the reference.
    punctPair: {
      weight: weight.map((row) => vector(row, 131, "weight").map(Math.fround)),
      bias: vector(pair.bias, 9, "bias").map(Math.fround),
    },
    prefixTokens,
    decode: (asr) => byAsr.get(asr) ?? base,
  };
}
