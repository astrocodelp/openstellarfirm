import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { detectCodex } from "../codex-detect";
import { streamTurn } from "../models";
import { codexArgs, codexEnv, readLine, transcript } from "./codex";
import { collect } from "./testing";

interface Started {
  file: string;
  args: string[];
  options: { cwd?: string; env?: NodeJS.ProcessEnv; shell?: unknown };
  stdin: string;
  dirWhileRunning: string[];
  killed: boolean;
}

/** A fake `codex` that prints these lines, then exits with this code. */
function fake(lines: string[], code = 0, error?: Error) {
  const started: Started[] = [];
  const spawnImpl = ((
    file: string,
    args: string[],
    options: Started["options"],
  ) => {
    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      kill(): boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const record: Started = {
      file,
      args,
      options,
      stdin: "",
      dirWhileRunning: options.cwd ? readdirSync(options.cwd) : [],
      killed: false,
    };
    started.push(record);
    child.kill = () => {
      record.killed = true;
      return true;
    };
    child.stdin.on("data", (chunk: Buffer) => {
      record.stdin += chunk.toString();
    });
    setTimeout(() => {
      if (error) {
        child.emit("error", error);
        return;
      }
      for (const line of lines) child.stdout.write(`${line}\n`);
      child.stdout.end();
      child.emit("close", code);
    }, 5);
    return child;
  }) as unknown as typeof import("node:child_process").spawn;
  return { started, spawnImpl };
}

const message = (text: string) =>
  JSON.stringify({
    type: "item.completed",
    item: { id: "i", type: "agent_message", text },
  });
const done = JSON.stringify({ type: "turn.completed", usage: {} });
const turn = {
  baseUrl: "codex://chatgpt-plan",
  wire: "codex-cli" as const,
  model: "gpt-5-codex",
  messages: [
    { role: "system" as const, content: "Be brief." },
    { role: "user" as const, content: "hi" },
  ],
};

describe("the codex wire", () => {
  it("runs codex with an argument list, in an empty folder, and streams the reply", async () => {
    const { started, spawnImpl } = fake([
      JSON.stringify({ type: "thread.started", thread_id: "t" }),
      message("Hello there"),
      done,
    ]);
    const got = await collect(streamTurn({ ...turn, spawnImpl }));
    expect(got.text).toBe("Hello there");
    const run = started[0] as Started;
    expect(run.file).toBe("codex");
    expect(run.options.shell).toBe(false);
    const dir = run.options.cwd as string;
    expect(run.args).toEqual([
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
      "-m",
      "gpt-5-codex",
      "-",
    ]);
    expect(run.dirWhileRunning).toEqual([]);
    expect(run.stdin).toContain("[Instructions]\nBe brief.");
    expect(run.stdin).toContain("[Person]\nhi");
    // The folder is gone after the turn.
    expect(existsSync(dir)).toBe(false);
  });

  it("leaves the model to codex for default and takes the API keys out of the environment", async () => {
    process.env.OPENAI_API_KEY = "sk-secret";
    process.env.CODEX_API_KEY = "sk-secret-2";
    try {
      const { started, spawnImpl } = fake([message("ok"), done]);
      await collect(streamTurn({ ...turn, model: "default", spawnImpl }));
      const run = started[0] as Started;
      expect(run.args).not.toContain("-m");
      expect(run.options.env?.OPENAI_API_KEY).toBeUndefined();
      expect(run.options.env?.CODEX_API_KEY).toBeUndefined();
      expect(codexEnv({ OPENAI_API_KEY: "x", PATH: "/bin" })).toEqual({
        PATH: "/bin",
      });
    } finally {
      delete process.env.OPENAI_API_KEY;
      delete process.env.CODEX_API_KEY;
    }
  });

  it("joins several messages and ignores other items", async () => {
    const { spawnImpl } = fake([
      JSON.stringify({
        type: "item.completed",
        item: { type: "command_execution", text: "ls" },
      }),
      message("One"),
      message("Two"),
      done,
    ]);
    expect((await collect(streamTurn({ ...turn, spawnImpl }))).text).toBe(
      "One\n\nTwo",
    );
  });

  it("turns a failed turn into a plain sentence and still removes the folder", async () => {
    const { started, spawnImpl } = fake([
      JSON.stringify({
        type: "turn.failed",
        error: { message: "You hit the usage limit" },
      }),
    ]);
    await expect(collect(streamTurn({ ...turn, spawnImpl }))).rejects.toThrow(
      "at its limit",
    );
    expect(existsSync(started[0]?.options.cwd as string)).toBe(false);
  });

  it("says when codex is signed out or reports an error event", async () => {
    const { spawnImpl } = fake([
      JSON.stringify({ type: "error", message: "401 Unauthorized" }),
    ]);
    await expect(collect(streamTurn({ ...turn, spawnImpl }))).rejects.toThrow(
      "codex login",
    );
  });

  it("says when codex is not installed", async () => {
    const err = Object.assign(new Error("spawn codex ENOENT"), {
      code: "ENOENT",
    });
    const { spawnImpl } = fake([], 0, err);
    await expect(collect(streamTurn({ ...turn, spawnImpl }))).rejects.toThrow(
      "not installed",
    );
  });

  it("fails when codex exits with no answer", async () => {
    const { spawnImpl } = fake([], 1);
    await expect(collect(streamTurn({ ...turn, spawnImpl }))).rejects.toThrow(
      "without an answer (exit 1)",
    );
  });

  it("turns tools down before starting anything, so the app asks in writing", async () => {
    const { started, spawnImpl } = fake([message("x"), done]);
    const tools = [
      {
        name: "t",
        description: "d",
        parameters: {},
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
    ];
    await expect(
      collect(streamTurn({ ...turn, tools, spawnImpl })),
    ).rejects.toMatchObject({ status: 400 });
    expect(started).toHaveLength(0);
  });

  it("stops and kills codex when the person stops", async () => {
    const controller = new AbortController();
    const { started, spawnImpl } = fake([message("late"), done]);
    const run = collect(
      streamTurn({ ...turn, spawnImpl, signal: controller.signal }),
    );
    controller.abort();
    await expect(run).rejects.toThrow("Stopped");
    expect(
      started.every((s) => !s.options.cwd || !existsSync(s.options.cwd)),
    ).toBe(true);
  });
});

describe("reading codex's lines", () => {
  it("reads text, done and failures, and ignores the rest", () => {
    expect(readLine(message("a"))).toEqual({ type: "text", text: "a" });
    expect(readLine(done)).toEqual({ type: "done" });
    expect(readLine("not json")).toEqual({ type: "ignore" });
    expect(readLine('{"type":"turn.started"}')).toEqual({ type: "ignore" });
  });

  it("builds the arguments and transcript", () => {
    expect(codexArgs("/d", " ")).not.toContain("-m");
    expect(
      transcript([{ role: "user", content: "q" }]).endsWith("[Assistant]"),
    ).toBe(true);
  });
});

describe("finding codex", () => {
  it("is missing when it cannot be started", async () => {
    expect(await detectCodex(async () => ({ code: null, output: "" }))).toBe(
      "missing",
    );
  });
  it("is ready when it says it is signed in with ChatGPT", async () => {
    const seen: string[][] = [];
    const status = await detectCodex(async (file, args) => {
      seen.push([file, ...args]);
      return { code: 0, output: "Logged in using ChatGPT\n" };
    });
    expect(status).toBe("ready");
    expect(seen).toEqual([["codex", "login", "status"]]);
  });
  it("is signed out for an API key sign-in or no sign-in", async () => {
    expect(
      await detectCodex(async () => ({
        code: 0,
        output: "Logged in using an API key",
      })),
    ).toBe("signed-out");
    expect(
      await detectCodex(async () => ({ code: 1, output: "Not logged in" })),
    ).toBe("signed-out");
  });
});
