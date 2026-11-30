/**
 * Finds the program that starts OpenAI's `codex`, for the wire and the
 * detector alike, so both start it the same way.
 *
 * macOS and Linux: unchanged, the bare name `codex` found by the system.
 *
 * Windows: npm installs `codex.cmd`, a batch shim, and Node cannot start a
 * batch file without a shell (spawn fails with ENOENT or EINVAL). Putting
 * `shell: true` or `cmd.exe /c` in the way would hand the conversation's
 * model name and folder to cmd's quoting rules, which cannot be made safe in
 * general. So instead the shim is read, never run: npm shims end with
 * `node <prefix>\node_modules\@openai\codex\bin\codex.js`, and this app
 * starts that `node` and script directly with an argument list, still no
 * shell. A real `codex.exe` on the PATH is used as it is. When nothing
 * usable is found the answer is null and the caller says Codex is missing.
 */

import { existsSync, readFileSync } from "node:fs";
import { delimiter, win32 } from "node:path";

/** How to start the program: the file, the arguments that come first, and
 * any variables to add to its environment. */
export interface CodexLaunch {
  file: string;
  prefixArgs: string[];
  env?: NodeJS.ProcessEnv;
}

/** What the lookup reads from the machine; tests replace it. */
export interface CodexLookup {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
  readText: (path: string) => string | undefined;
  /** The program running this app, used as `node` when none is found. */
  execPath: string;
}

const real: CodexLookup = {
  platform: process.platform,
  env: process.env,
  exists: (path) => existsSync(path),
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  execPath: process.execPath,
};

/** The folders of the PATH, in order, without quotes or empty entries. */
function pathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path");
  const raw = (key && env[key]) || "";
  const sep = platform === "win32" ? ";" : delimiter;
  return raw
    .split(sep)
    .map((part) => part.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/** The first `<name><ext>` found in the PATH folders, `.exe` before `.cmd`. */
function onPath(
  name: string,
  exts: string[],
  look: CodexLookup,
): string | undefined {
  for (const dir of pathDirs(look.env, look.platform)) {
    for (const ext of exts) {
      const candidate = win32.join(dir, `${name}${ext}`);
      if (look.exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/** The script an npm shim runs, read from the shim's own text. */
function shimScript(shim: string, look: CodexLookup): string | undefined {
  const text = look.readText(shim);
  if (!text) return undefined;
  const found =
    /["']?(?:%~?dp0%?|%dp0%)[\\/]+([^"'\r\n%]*?codex\.js)["']?/i.exec(text);
  const relative = found?.[1];
  if (!relative || relative.split(/[\\/]/).includes("..")) return undefined;
  const script = win32.join(win32.dirname(shim), relative);
  return look.exists(script) ? script : undefined;
}

/**
 * How to start `codex` here, or null when it cannot be found. Only the
 * Windows lookup reads the disk.
 */
export function resolveCodex(
  lookup: Partial<CodexLookup> = {},
): CodexLaunch | null {
  const look: CodexLookup = { ...real, ...lookup };
  if (look.platform !== "win32") return { file: "codex", prefixArgs: [] };

  const exe = onPath("codex", [".exe"], look);
  if (exe) return { file: exe, prefixArgs: [] };

  const shim = onPath("codex", [".cmd"], look);
  if (!shim) return null;
  const script = shimScript(shim, look);
  if (!script) return null;

  // npm's own shim prefers a `node.exe` beside it, then the PATH's.
  const beside = win32.join(win32.dirname(shim), "node.exe");
  const node = look.exists(beside) ? beside : onPath("node", [".exe"], look);
  if (node) return { file: node, prefixArgs: [script] };
  // No node installed: run the script on this app's own runtime.
  return {
    file: look.execPath,
    prefixArgs: [script],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}
