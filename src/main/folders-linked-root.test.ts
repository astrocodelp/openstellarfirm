import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The helper is replaced so this checks what it is handed: the helper itself
// refuses every link on the way to the root, so the root must be the real one.
const calls: { op: string; root: string; path: string }[] = [];
vi.mock("./folder-handle", () => ({
  folderOperation: async (op: string, root: string, path: string) => {
    calls.push({ op, root, path });
    if (op === "list")
      return Buffer.from(
        JSON.stringify([
          { name: "plan.md", size: 4 },
          { name: "notes", directory: true, size: 0 },
        ]),
      );
    if (op === "read") return Buffer.from("plan");
    return Buffer.alloc(0);
  },
}));

const { findFiles, listFolder, readFile, saveNewFile } = await import(
  "./folders"
);

describe("a folder saved through a link", () => {
  let real: string;
  let linked: string;

  beforeEach(() => {
    calls.length = 0;
    const base = mkdtempSync(join(tmpdir(), "osf-linked-"));
    real = join(base, "Real Project");
    mkdirSync(join(real, "notes"), { recursive: true });
    writeFileSync(join(real, "plan.md"), "plan");
    // As ~/Dropbox is: the folder was picked, and saved, through a link.
    linked = join(base, "Project");
    symlinkSync(real, linked);
  });

  it("hands the helper the real root for every operation", async () => {
    const folders = [linked];
    const realRoot = realpathSync(real);

    await listFolder(folders, "Project/notes");
    await readFile(folders, "Project/plan.md");
    await findFiles(folders, "plan");
    await saveNewFile(folders, "Project/notes/new.md", "hello");

    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.root).toBe(realRoot);
    expect(calls.find((c) => c.op === "read")?.path).toBe("plan.md");
    expect(calls.find((c) => c.op === "save")?.path).toBe(
      join("notes", "new.md"),
    );
  });

  it("skips a folder that is gone when searching", async () => {
    expect(await findFiles([join(real, "missing")], "plan")).toBe(
      "Nothing with that in its name was found.",
    );
    expect(calls).toEqual([]);
  });
});
