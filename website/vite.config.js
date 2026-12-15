import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import trainer from "../personas/model-trainer.json" with { type: "json" };
import { PETS } from "../src/shared/pet-shapes.ts";

// Gallery fields aren't part of the shared desktop and cloud import format.
const { format, version, name, group, pet, color, brief, skills } = trainer;
const config = JSON.stringify(
  { format, version, name, group, pet, color, brief, skills },
  null,
  2,
);

// Render the app artwork at build time so visitors need no desktop catalog.
export default defineConfig({
  root: "website",
  base: "./",
  plugins: [
    {
      name: "local-website-assets",
      apply: "serve",
      transformIndexHtml(html) {
        return html
          .replaceAll(
            "../docs/screenshot.png",
            localAsset("../docs/screenshot.png"),
          )
          .replaceAll("../build/icon.svg", localAsset("../build/icon.svg"));
      },
    },
    {
      name: "model-trainer-download",
      configureServer(server) {
        server.middlewares.use("/model-trainer.json", (_request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.end(config);
        });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "model-trainer.json",
          source: config,
        });
      },
    },
    {
      name: "assistant-artwork",
      transformIndexHtml(html) {
        return html.replace(/<span data-pet="(\w+)"><\/span>/g, (_, id) => {
          const pet = PETS.find((item) => item.id === id);
          if (!pet) throw new Error(`Unknown assistant artwork: ${id}`);
          return `<span data-pet="${id}"><svg aria-hidden="true" viewBox="0 0 48 48"><path d="${pet.d}" fill="currentColor" stroke="#181821" stroke-width="1.6" paint-order="stroke"/><circle cx="${pet.eyeLeft}" cy="${pet.eyeY}" r="2"/><circle cx="${pet.eyeRight}" cy="${pet.eyeY}" r="2"/></svg></span>`;
        });
      },
    },
  ],
  build: { outDir: "../dist/website", emptyOutDir: true },
});

function localAsset(path) {
  return `/@fs/${fileURLToPath(new URL(path, import.meta.url)).replaceAll("\\", "/")}`;
}
