import type { PluginWebApi, T3PluginGlobal } from "@t3tools/plugin-sdk/web";
import { useState } from "react";

declare const T3: T3PluginGlobal;

function HomePage({ api }: { readonly api: PluginWebApi }) {
  const [greeting, setGreeting] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-xl font-semibold">React Template</h1>
      <button
        type="button"
        className="w-fit rounded-md border px-3 py-1 text-sm"
        onClick={async () => setGreeting(await api.server.call<string>("greet"))}
      >
        Say hello
      </button>
      {greeting ? <p data-template-greeting="">{greeting}</p> : null}
    </div>
  );
}

T3.definePlugin({
  activate(api) {
    api.pages.register({
      id: "home",
      title: "React Template",
      component: () => <HomePage api={api} />,
    });
  },
});
