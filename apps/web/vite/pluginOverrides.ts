// @effect-diagnostics nodeBuiltinImport:off -- a Vite transform runs outside the Effect runtime.
import * as NodePath from "node:path";

import { parseSync, type Plugin } from "vite-plus";

/**
 * Routes each top-level PascalCase function in `src/**\/*.tsx` through `__t3c` so plugins can
 * override it. The wrapper stays a hoisted declaration on the same line (route files name their
 * component above it; sourcemap lines hold) and calls the implementation without a new element.
 */
const OVERRIDES_MODULE = "src/plugins/overrides.ts";
const SKIP = /(?:\.test\.tsx|\.browser\.test\.tsx|routeTree\.gen\.ts|\/src\/plugins\/)/;

interface FunctionNode {
  readonly type: string;
  readonly start: number;
  readonly async?: boolean;
  readonly generator?: boolean;
  readonly body?: unknown;
  readonly id?: { readonly name: string; readonly start: number; readonly end: number } | null;
}
interface StatementNode {
  readonly type: string;
  readonly start: number;
  readonly declaration?: FunctionNode | null;
}

export function pluginOverridesPlugin(): Plugin {
  let root = "";
  return {
    name: "t3:plugin-overrides",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    transform(code, id) {
      const file = id.split("?")[0] ?? id;
      if (!file.endsWith(".tsx") || SKIP.test(file) || file.includes("/node_modules/")) return;
      const src = NodePath.join(root, "src");
      if (!file.startsWith(src + NodePath.sep)) return;

      const { program } = parseSync(file, code, { lang: "tsx", sourceType: "module" });
      const moduleId = NodePath.relative(src, file)
        .replace(/\\/g, "/")
        .replace(/\.tsx$/, "");
      const edits: Array<{ start: number; end: number; text: string }> = [];

      for (const statement of program.body as unknown as ReadonlyArray<StatementNode>) {
        const exported =
          statement.type === "ExportNamedDeclaration"
            ? "export "
            : statement.type === "ExportDefaultDeclaration"
              ? "export default "
              : "";
        const fn: FunctionNode | null | undefined =
          exported === "" ? (statement as FunctionNode) : statement.declaration;
        if (
          fn?.type !== "FunctionDeclaration" ||
          !fn.id ||
          !fn.body ||
          fn.async ||
          fn.generator ||
          !/^[A-Z]/.test(fn.id.name)
        ) {
          continue;
        }
        const name = fn.id.name;
        const original = `${name}__t3`;
        const overrideId = JSON.stringify(`${moduleId}#${name}`);
        edits.push({
          start: statement.start,
          end: fn.start,
          text: `${exported}function ${name}(...a) { return __t3c(${overrideId}, ${original}, this, a) } `,
        });
        edits.push({ start: fn.id.start, end: fn.id.end, text: original });
      }
      if (edits.length === 0) return;

      let out = code;
      for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
      }
      let target = NodePath.relative(NodePath.dirname(file), NodePath.join(root, OVERRIDES_MODULE));
      target = target.replace(/\\/g, "/");
      if (!target.startsWith(".")) target = `./${target}`;
      // On the first line, so every later line keeps its number.
      return { code: `import { __t3c } from ${JSON.stringify(target)}; ${out}`, map: null };
    },
  };
}
