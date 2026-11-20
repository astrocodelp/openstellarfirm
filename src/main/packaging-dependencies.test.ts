import { createRequire } from "node:module";
import { expect, it } from "vitest";

it("both packaging consumers resolve a patched minimatch with their glob API", () => {
  const builder = createRequire(
    createRequire(import.meta.url).resolve("electron-builder"),
  );
  const lib = createRequire(builder.resolve("app-builder-lib"));
  const universal = createRequire(lib.resolve("@electron/universal"));
  for (const from of [lib, universal]) {
    const [major = -1, minor = -1, patch = -1] = String(
      from("minimatch/package.json").version,
    )
      .split(".")
      .map(Number);
    expect(major > 11 || (major === 11 && (minor > 0 || patch >= 1))).toBe(
      true,
    );
    const { minimatch, Minimatch } = from("minimatch");
    expect(minimatch("resources/tool", "tool", { matchBase: true })).toBe(true);
    expect(new Minimatch("dist/**").match("dist/main/index.cjs")).toBe(true);
  }
});
