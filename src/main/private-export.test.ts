import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writePrivateExport } from "./private-export";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "private-export-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("publishes a private replacement even when the previous export allowed other readers", () => {
  const path = join(dir, "chat.md");
  writeFileSync(path, "previous");
  if (process.platform !== "win32") chmodSync(path, 0o644);
  writePrivateExport(path, "new chat");
  expect(readFileSync(path, "utf8")).toBe("new chat");
  if (process.platform !== "win32")
    expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["chat.md"]);
});

it("removes its temporary file when replacement fails", () => {
  const path = join(dir, "existing");
  mkdirSync(path);
  expect(() => writePrivateExport(path, "private")).toThrow();
  expect(readdirSync(dir)).toEqual(["existing"]);
});
