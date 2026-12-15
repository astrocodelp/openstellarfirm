import { fileURLToPath } from "node:url";
import { build } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import { PERSONAS } from "../src/renderer/src/personas";
import { readAssistantFile } from "../src/shared/assistant-file";

describe("standalone landing page", () => {
  let assets;
  beforeAll(async () => {
    const result = await build({
      configFile: fileURLToPath(
        new URL("../website/vite.config.js", import.meta.url),
      ),
      logLevel: "silent",
      build: { write: false },
    });
    assets = new Map(
      result.output
        .filter((file) => file.type === "asset")
        .map((file) => [file.fileName, file.source]),
    );
  });

  it("ships a portable Model Trainer file with only assistant fields", () => {
    const file = JSON.parse(assets.get("model-trainer.json"));
    const trainer = PERSONAS.find(
      (persona) => persona.id === "model-trainer",
    ).assistant;
    expect(Object.keys(file).sort()).toEqual([
      "brief",
      "color",
      "format",
      "group",
      "name",
      "pet",
      "skills",
      "version",
    ]);
    const { assistant } = readAssistantFile(file);
    expect(assistant).toMatchObject({
      name: "Model Trainer",
      brief: trainer.brief,
      skills: trainer.skills,
    });
  });

  it("keeps the artwork, navigation and downloads in the static build", () => {
    const html = assets.get("index.html");
    expect(html).not.toContain("/@fs/");
    expect(html).toContain('href="./model-trainer.json"');
    for (const [, section] of html.matchAll(/href="#([^"]+)"/g)) {
      expect(html).toContain(`id="${section}"`);
    }
    for (const [, source] of html.matchAll(/<img[^>]+src="\.\/([^"]+)"/g)) {
      expect(assets.has(source), source).toBe(true);
    }
    expect(html).toContain("https://stellarfirm.ai/tools");
    expect(html).toContain("https://github.com/astrocodelp/stellarfirm-tools");
  });
});
