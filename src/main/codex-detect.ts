import { execFile } from "node:child_process";
import type { CodexStatus } from "../shared/types";
import { resolveCodex } from "./codex-command";
import { codexEnv } from "./wires/codex";

/** What a finished command left: its exit code and what it printed. */
export interface CommandResult {
  /** Null when the program could not be started at all. */
  code: number | null;
  output: string;
}

export type RunCommand = (
  file: string,
  args: string[],
  /** Variables to add to the program's environment. */
  extraEnv?: NodeJS.ProcessEnv,
) => Promise<CommandResult>;

const run: RunCommand = (file, args, extraEnv) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        timeout: 8000,
        env: { ...codexEnv(), ...extraEnv },
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`;
        if (!error) return resolve({ code: 0, output });
        const code = (error as NodeJS.ErrnoException).code;
        resolve({
          code: typeof code === "number" ? code : null,
          output,
        });
      },
    );
  });

/**
 * Whether OpenAI's `codex` is on the PATH and signed in with a ChatGPT plan,
 * asked by running `codex login status`. Nothing of the sign-in is read: only
 * the program's own one-line answer. A sign-in with an API key does not count,
 * since this source is for the plan.
 */
export async function detectCodex(
  runCommand: RunCommand = run,
): Promise<CodexStatus> {
  const launch = resolveCodex();
  if (!launch) return "missing";
  const found = await runCommand(
    launch.file,
    [...launch.prefixArgs, "login", "status"],
    launch.env,
  );
  if (found.code === null) return "missing";
  if (found.code === 0 && /chatgpt/i.test(found.output)) return "ready";
  return "signed-out";
}
