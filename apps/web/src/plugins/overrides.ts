/**
 * Component overrides. The `t3:plugin-overrides` Vite transform routes every top-level PascalCase
 * function in `src/**\/*.tsx` through `__t3c`, keyed `<path under src>#<Name>`, e.g.
 * `components/chat/ChatHeader#ChatHeader`.
 *
 * Kept free of app imports: every component module imports it.
 */

type AnyFunction = (...args: Array<any>) => unknown;
export type ComponentOverride = (original: AnyFunction) => AnyFunction;

const factories = new Map<string, Array<ComponentOverride>>();
const resolved = new Map<string, AnyFunction>();
/** Ids that rendered at least once this session, for `api.components.list()`. */
const seen = new Set<string>();
let locked = false;

/** @public Called by the code the `t3:plugin-overrides` Vite transform generates. */
export function __t3c(id: string, original: AnyFunction, self: unknown, args: Array<unknown>) {
  let impl = resolved.get(id);
  if (impl === undefined) {
    seen.add(id);
    impl = original;
    for (const factory of factories.get(id) ?? []) {
      try {
        const next = factory(impl);
        if (typeof next === "function") impl = next;
      } catch (error) {
        console.error(`[plugins] override for ${id} failed; keeping the previous one.`, error);
      }
    }
    resolved.set(id, impl);
  }
  return impl.apply(self, args);
}

/** Wraps the function inside a `memo`/`forwardRef` result in place, keeping the object React sees. */
function wrapInside(id: string, value: unknown): void {
  if (value === null || typeof value !== "object") return;
  const target = value as { type?: unknown; render?: unknown };
  for (const key of ["type", "render"] as const) {
    const inner = target[key];
    if (typeof inner === "function") {
      const original = inner as AnyFunction;
      const wrapper = function (this: unknown, ...args: Array<unknown>) {
        return __t3c(id, original, this, args);
      };
      Object.defineProperty(wrapper, "name", { value: original.name });
      target[key] = wrapper;
      return;
    }
    if (inner !== null && typeof inner === "object") return wrapInside(id, inner);
  }
}

/** @public Called by the code the `t3:plugin-overrides` Vite transform generates. */
export function __t3m<T>(id: string, component: T): T {
  wrapInside(id, component);
  return component;
}

export function registerComponentOverride(id: string, factory: ComponentOverride): void {
  if (locked) {
    // Swapping a component mid-session would change the hooks it runs.
    throw new Error(
      `components.override("${id}") must be called while the plugin activates, before the app renders.`,
    );
  }
  const list = factories.get(id) ?? [];
  list.push(factory);
  factories.set(id, list);
}

/** Called once plugins have activated; overrides apply from the first render on. */
export function lockComponentOverrides(): void {
  locked = true;
}

export function renderedComponentIds(): ReadonlyArray<string> {
  return [...seen].toSorted();
}
