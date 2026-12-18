// oxlint-disable effecttsgo/node-builtin-import -- a Vite transform runs outside the Effect runtime.
import * as NodePath from "node:path";

import { parseSync, type Plugin } from "vite-plus";

/**
 * Routes each top-level PascalCase function in `src/**\/*.tsx` through `__t3c` so plugins can
 * override it. The wrapper stays a hoisted declaration on the same line (route files name their
 * component above it; sourcemap lines hold) and calls the implementation without a new element.
 * `const X = memo(…)` / `forwardRef(…)` is wrapped outside the call, so React Compiler still sees it.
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
interface ExpressionNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly callee?: ExpressionNode;
  readonly name?: string;
  readonly property?: ExpressionNode;
}
interface DeclarationNode {
  readonly type: string;
  readonly kind?: string;
  readonly declarations?: ReadonlyArray<{
    readonly id: { readonly type: string; readonly name?: string };
    readonly init?: ExpressionNode | null;
  }>;
}
interface StatementNode {
  readonly type: string;
  readonly start: number;
  readonly declaration?: (FunctionNode & DeclarationNode) | null;
}

const WRAPPERS = new Set(["memo", "forwardRef"]);
const isWrapperCall = (node: ExpressionNode | null | undefined): node is ExpressionNode => {
  if (node?.type !== "CallExpression" || !node.callee) return false;
  const callee = node.callee;
  const name =
    callee.type === "Identifier"
      ? callee.name
      : callee.type === "MemberExpression"
        ? callee.property?.name
        : undefined;
  return name !== undefined && WRAPPERS.has(name);
};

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
        const declaration = (exported === "" ? statement : statement.declaration) as
          | DeclarationNode
          | null
          | undefined;
        if (declaration?.type === "VariableDeclaration" && declaration.kind === "const") {
          for (const declarator of declaration.declarations ?? []) {
            const name = declarator.id.name;
            if (declarator.id.type !== "Identifier" || !name || !/^[A-Z]/.test(name)) continue;
            if (!isWrapperCall(declarator.init)) continue;
            const overrideId = JSON.stringify(`${moduleId}#${name}`);
            edits.push({
              start: declarator.init.start,
              end: declarator.init.start,
              text: `__t3m(${overrideId}, `,
            });
            edits.push({ start: declarator.init.end, end: declarator.init.end, text: ")" });
          }
          continue;
        }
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
      // Stable for equal starts: an insertion at a call's end comes after the edits inside it.
      for (const edit of edits.toSorted((a, b) => b.start - a.start || b.end - a.end)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
      }
      let target = NodePath.relative(NodePath.dirname(file), NodePath.join(root, OVERRIDES_MODULE));
      target = target.replace(/\\/g, "/");
      if (!target.startsWith(".")) target = `./${target}`;
      // On the first line, so every later line keeps its number.
      return { code: `import { __t3c, __t3m } from ${JSON.stringify(target)}; ${out}`, map: null };
    },
  };
}
