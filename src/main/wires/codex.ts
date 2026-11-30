/**
 * The ChatGPT plan wire: OpenAI's own `codex` program, run once per turn.
 *
 * The person signs in to Codex themselves (`codex login`). This app never
 * calls ChatGPT's own web service, and never reads, copies or keeps the
 * person's Codex sign-in: it only starts the program, which finds its own.
 *
 * Rules kept here: the program is started with an argument list, never a
 * shell; it works in a fresh empty folder, in a read-only sandbox, and the
 * folder is removed afterwards; API keys are taken out of its environment so
 * it can only use the ChatGPT sign-in; and an error is a plain sentence.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCodex } from "../codex-command";
import {
  type ModelCall,
  ModelError,
  type TurnEvent,
  type WireMessage,
} from "./common";

/** What the program is told, before the conversation. */
const PREFACE =
  "Below is a conversation between a person and an assistant. Write only the assistant's next reply to the person's last message. Do not run commands or read files.";

/** The variables that would make Codex use an API key instead of the plan. */
const KEYS_REMOVED = ["OPENAI_API_KEY", "CODEX_API_KEY"] as const;

/** The program's environment: ours, without the API keys. */
export function codexEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of KEYS_REMOVED) delete out[name];
  return out;
}

/** The arguments of one turn. The conversation goes on stdin, never here. */
export function codexArgs(dir: string, model: string): string[] {
  const name = model.trim();
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "-C",
    dir,
    "-c",
    'forced_login_method="chatgpt"',
    // "default" leaves the model to Codex and the plan.
    ...(name && name !== "default" ? ["-m", name] : []),
    "-",
  ];
}

/** The conversation as one text, since the program takes a single prompt. */
export function transcript(messages: WireMessage[]): string {
  const parts: string[] = [PREFACE];
  for (const message of messages) {
    if (message.role === "system")
      parts.push(`[Instructions]\n${message.content}`);
    else if (message.role === "user")
      parts.push(`[Person]\n${message.content}`);
    else if (message.role === "assistant")
      parts.push(`[Assistant]\n${message.content}`);
    else parts.push(`[Tool result]\n${message.content}`);
  }
  parts.push("[Assistant]");
  return parts.join("\n\n");
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat;
}

/** A plain sentence for something Codex reported. */
function plainFailure(reported: string): ModelError {
  if (/log ?in|sign ?in|auth|unauthori[sz]ed|credential|401/i.test(reported)) {
    return new ModelError(
      "Codex is not signed in with a ChatGPT plan. Run codex login in a terminal.",
    );
  }
  if (/rate|limit|quota|usage|429/i.test(reported)) {
    return new ModelError(
      "Your ChatGPT plan is at its limit for now. Try again later.",
    );
  }
  const reason = oneLine(reported);
  return new ModelError(
    reason ? `Codex stopped: ${reason}` : "Codex stopped without an answer.",
  );
}

/** What one line of the program's JSON means for the turn. */
export type CodexLine =
  | { type: "text"; text: string }
  | { type: "done" }
  | { type: "failed"; message: string }
  | { type: "ignore" };

export function readLine(line: string): CodexLine {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { type: "ignore" };
  }
  if (!value || typeof value !== "object") return { type: "ignore" };
  const event = value as {
    type?: unknown;
    item?: { type?: unknown; text?: unknown };
    message?: unknown;
    error?: { message?: unknown };
  };
  if (event.type === "item.completed") {
    if (
      event.item?.type === "agent_message" &&
      typeof event.item.text === "string"
    )
      return { type: "text", text: event.item.text };
    return { type: "ignore" };
  }
  if (event.type === "turn.completed") return { type: "done" };
  if (event.type === "turn.failed") {
    const message = event.error?.message;
    return {
      type: "failed",
      message: typeof message === "string" ? message : "",
    };
  }
  if (event.type === "error") {
    return {
      type: "failed",
      message: typeof event.message === "string" ? event.message : "",
    };
  }
  return { type: "ignore" };
}

/** Runs one turn through the `codex` program and streams its reply. */
export async function* streamCodex(call: ModelCall): AsyncGenerator<TurnEvent> {
  // The program cannot take this app's tools, so the app asks for them in
  // writing instead, the way it does for any model that cannot call them.
  if (call.tools && call.tools.length > 0) {
    throw new ModelError("This model cannot call tools.", 400);
  }
  if (call.signal?.aborted) throw new ModelError("Stopped.");
  const dir = await mkdtemp(join(tmpdir(), "osf-codex-"));
  try {
    const launch = resolveCodex();
    if (!launch) {
      throw new ModelError(
        "Codex is not installed here. Install OpenAI's Codex, then run codex login.",
      );
    }
    const child = (call.spawnImpl ?? spawn)(
      launch.file,
      [...launch.prefixArgs, ...codexArgs(dir, call.model)],
      {
        cwd: dir,
        env: { ...codexEnv(), ...launch.env },
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      },
    );

    let spawnError: Error | undefined;
    let exitCode: number | null | undefined;
    const closed = new Promise<void>((resolve) => {
      child.once("error", (error: Error) => {
        spawnError = error;
        resolve();
      });
      child.once("close", (code: number | null) => {
        exitCode = code;
        resolve();
      });
    });
    const stop = () => child.kill();
    call.signal?.addEventListener("abort", stop, { once: true });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(transcript(call.messages));

    let buffer = "";
    let said = false;
    let finished = false;
    const pending: string[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        pending.push(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf("\n");
      }
      wake?.();
    });
    void closed.then(() => {
      if (buffer.trim()) pending.push(buffer);
      buffer = "";
      ended = true;
      wake?.();
    });

    try {
      for (;;) {
        const line = pending.shift();
        if (line === undefined) {
          if (ended) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (pending.length > 0 || ended) resolve();
          });
          continue;
        }
        if (call.signal?.aborted) throw new ModelError("Stopped.");
        const read = readLine(line.trim());
        if (read.type === "text") {
          yield { type: "text", text: said ? `\n\n${read.text}` : read.text };
          said = true;
        } else if (read.type === "done") {
          finished = true;
          break;
        } else if (read.type === "failed") {
          throw plainFailure(read.message);
        }
      }
      if (call.signal?.aborted) throw new ModelError("Stopped.");
      if (!finished) {
        if (spawnError) {
          const missing =
            (spawnError as NodeJS.ErrnoException).code === "ENOENT";
          throw new ModelError(
            missing
              ? "Codex is not installed here. Install OpenAI's Codex, then run codex login."
              : "Codex could not be started.",
          );
        }
        if (!said) {
          throw new ModelError(
            `Codex stopped without an answer${
              typeof exitCode === "number" ? ` (exit ${exitCode})` : ""
            }. Check that codex login status says you are signed in.`,
          );
        }
      }
    } finally {
      call.signal?.removeEventListener("abort", stop);
      if (!ended) child.kill();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
