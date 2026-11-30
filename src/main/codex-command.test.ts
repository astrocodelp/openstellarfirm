import { describe, expect, it } from "vitest";
import { resolveCodex } from "./codex-command";

/** A fake disk: these files exist, and these have this text. */
function disk(files: Record<string, string>) {
  return {
    exists: (path: string) => path in files,
    readText: (path: string) => files[path],
  };
}

const SHIM = [
  "@ECHO off",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  ")",
  '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
].join("\r\n");
const SHIM_DIR = "C:\\Users\\a\\AppData\\Roaming\\npm";
const SCRIPT = `${SHIM_DIR}\\node_modules\\@openai\\codex\\bin\\codex.js`;
const win = (files: Record<string, string>, path = SHIM_DIR) => ({
  platform: "win32" as const,
  env: { Path: `C:\\Windows;${path}` },
  execPath: "C:\\App\\StellarFirm.exe",
  ...disk(files),
});

describe("resolveCodex", () => {
  it("keeps the bare name off Windows and reads nothing", () => {
    const reads: string[] = [];
    for (const platform of ["linux", "darwin"] as const) {
      expect(
        resolveCodex({
          platform,
          env: { PATH: "/usr/bin" },
          exists: (p) => {
            reads.push(p);
            return false;
          },
          readText: (p) => {
            reads.push(p);
            return undefined;
          },
        }),
      ).toEqual({ file: "codex", prefixArgs: [] });
    }
    expect(reads).toEqual([]);
  });

  it("uses a codex.exe on the PATH as it is, before a .cmd", () => {
    const exe = `${SHIM_DIR}\\codex.exe`;
    expect(
      resolveCodex(win({ [exe]: "", [`${SHIM_DIR}\\codex.cmd`]: SHIM })),
    ).toEqual({ file: exe, prefixArgs: [] });
  });

  it("turns a codex.cmd shim into node and its script, with no shell", () => {
    const node = `${SHIM_DIR}\\node.exe`;
    expect(
      resolveCodex(
        win({
          [`${SHIM_DIR}\\codex.cmd`]: SHIM,
          [SCRIPT]: "",
          [node]: "",
        }),
      ),
    ).toEqual({ file: node, prefixArgs: [SCRIPT] });
  });

  it("finds node on the PATH when none sits beside the shim", () => {
    const node = "C:\\Program Files\\nodejs\\node.exe";
    const got = resolveCodex({
      ...win({ [`${SHIM_DIR}\\codex.cmd`]: SHIM, [SCRIPT]: "", [node]: "" }),
      env: { PATH: `${SHIM_DIR};C:\\Program Files\\nodejs` },
    });
    expect(got).toEqual({ file: node, prefixArgs: [SCRIPT] });
  });

  it("falls back to this app's runtime as node when there is none", () => {
    expect(
      resolveCodex(win({ [`${SHIM_DIR}\\codex.cmd`]: SHIM, [SCRIPT]: "" })),
    ).toEqual({
      file: "C:\\App\\StellarFirm.exe",
      prefixArgs: [SCRIPT],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
  });

  it("is null when codex is not on the PATH", () => {
    expect(resolveCodex(win({}))).toBeNull();
  });

  it("is null for a shim it cannot follow, and never runs it", () => {
    expect(
      resolveCodex(win({ [`${SHIM_DIR}\\codex.cmd`]: "@echo hi" })),
    ).toBeNull();
    // The script the shim names is missing.
    expect(resolveCodex(win({ [`${SHIM_DIR}\\codex.cmd`]: SHIM }))).toBeNull();
    // A shim that climbs out of its folder is not followed.
    const evil = SHIM.replace("node_modules", "..\\..\\x");
    expect(resolveCodex(win({ [`${SHIM_DIR}\\codex.cmd`]: evil }))).toBeNull();
  });
});
