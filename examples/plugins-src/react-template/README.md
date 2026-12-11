# React template

A starting point for a T3 Code plugin written in TypeScript and React. See [docs/user/plugins.md](../../../docs/user/plugins.md) for the plugin API.

1. Copy this folder and change `id` in `t3-plugin.json` (it must match the folder name once installed).
2. `npm install`, then `npm run build` (or `npm run dev` to rebuild on save). The bundle lands in `dist/web.js`.
3. Install it from **Settings → Plugins → Install a plugin** with this folder's absolute path, or put the folder in `~/.t3/plugins/`.

The types come from `packages/plugin-sdk` in the T3 Code repository; adjust the `paths` entry in `tsconfig.json` if you move the folder elsewhere. `server.ts` runs without a build: the server strips its types.
