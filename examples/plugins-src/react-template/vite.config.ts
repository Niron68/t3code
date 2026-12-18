import { defineConfig } from "vite";

// One classic script that takes React from the app: T3 Code runs plugin bundles as inline
// scripts, and a second copy of React would break hooks.
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    lib: {
      entry: "src/web.tsx",
      formats: ["iife"],
      name: "T3PluginBundle",
      fileName: () => "web.js",
    },
    rollupOptions: {
      external: ["react", "react-dom", "react/jsx-runtime"],
      output: {
        globals: {
          react: "T3.React",
          "react-dom": "T3.ReactDOM",
          "react/jsx-runtime": "T3.jsxRuntime",
        },
      },
    },
  },
});
