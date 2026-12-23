import { describe, expect, it } from "vitest";
import type { OpenComputerSettings } from "../shared/open-computer";
import { runAgent } from "./agent";
import type { RunCommand, RunOptions } from "./aside";
import type { TurnEvent, WireMessage } from "./models";
import {
  buildOpenComputerGate,
  OpenComputerService,
  POLL_MS,
  readTask,
  SETTLE_MS,
  type Task,
} from "./open-computer";

/*
 * Offline only: `noca` is played by a fake `run`. It is never started. What it
 * prints is trimmed from what NOCA v0.0.2 printed for a scripted model.
 */

const ID = "osf-0123456789ab";
const json = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value) });
type Reply = { code: number | null; stdout: string; stderr?: string };
const failed = (stderr: string): Reply => ({ code: 1, stdout: "", stderr });
const agentError = (code: string) =>
  failed(`Error: noca-agent: ${code}: ${code}\n`);

/** One thing NOCA asks before it uses a tool. */
function approval(
  n: number,
  status = "pending",
  command = "echo check",
  extra: object = {},
) {
  const id = `request-${n}`;
  return {
    id,
    kind: "input",
    payload: {
      approvals: [
        {
          args: { command: "run", shell_command: command },
          call_id: `call-terminal-${n}`,
          profile: "terminal_use",
          step_id: "verify",
          tool: "terminal",
        },
      ],
      question: "Approve or deny these tool calls before continuing.",
      request_id: id,
      ...extra,
    },
    response: status === "pending" ? null : { decision: "approve" },
    status,
  };
}

/** What `task status` prints. */
function status(state: string, requests: object[] = [], final: unknown = null) {
  return json({
    checkpoint: { approve_tools: false, request_limit: 20 },
    final,
    query: "Verify check output",
    requests,
    state,
    status: state === "awaiting_feedback" ? "awaiting_input" : state,
    steps: [{ status: state, step_id: "verify" }],
    task_id: ID,
  });
}

const FINAL = { conclusion: "Output verified", requirements: [] };
const events = json({
  task_id: ID,
  events: [
    { seq: 312, kind: "created", type: "created", data: { mode: "x" } },
    {
      seq: 313,
      kind: "progress",
      type: "progress",
      data: { checkpoint: { request_limit: 20 }, status: "planning" },
    },
    {
      seq: 316,
      kind: "audit",
      type: "audit",
      data: { instructions: "Plan. ".repeat(100) },
    },
  ],
});

/** What the command is, such as "task status". */
function verb(args: string[]): string {
  const at = args.indexOf("task");
  return args.slice(at, at + 2).join(" ");
}

function harness(
  replies: Partial<
    Record<string, Reply | ((options?: RunOptions) => Reply)>
  > = {},
  options: { wholeTask?: boolean } = {},
) {
  const calls: { args: string[]; options?: RunOptions }[] = [];
  const stop = new AbortController();
  const said = new Map<string, Task>();
  let clock = 0;
  const run: RunCommand = async (_file, args, runOptions) => {
    calls.push({ args, ...(runOptions ? { options: runOptions } : {}) });
    const reply = replies[verb(args)];
    if (typeof reply === "function") return reply(runOptions);
    if (reply) return reply;
    return verb(args) === "task status"
      ? status("completed", [], FINAL)
      : json({ events: [] });
  };
  const built = buildOpenComputerGate({
    path: "/a/noca",
    sandbox: "lab",
    wholeTask: options.wholeTask === true,
    run,
    env: {},
    signal: stop.signal,
    said,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    newId: () => ID,
  });
  const plan = (name: string, args: unknown, seen: false | "web" = false) =>
    built.gate.plan(`open_computer_${name}`, JSON.stringify(args), seen);
  const ran = () => calls.map((c) => verb(c.args));
  return { ...built, plan, calls, ran, stop, said, clock: () => clock };
}

describe("open_computer_start", () => {
  it("asks every time, with the sandbox and the whole task", () => {
    const h = harness();
    const task = `Measure the images.\n${"long ".repeat(500)}end`;
    const planned = h.plan("start", { task }, "web");
    expect(planned.ask?.detail).toBe(`Sandbox: lab\nTask:\n${task}`);
    expect(planned.ask?.remember).toBeUndefined();
    expect(planned.ask?.why).toContain("It asks you again before each step.");
    expect(planned.ask?.why).toContain("read a web page");
    expect(
      harness({}, { wholeTask: true }).plan("start", { task: "x" }).ask?.why,
    ).toContain("It will not ask again at each step.");
    expect(h.calls).toEqual([]);
    for (const bad of [{}, { task: "  " }, { task: "x".repeat(8001) }])
      expect(() => h.plan("start", bad)).toThrow(/characters/);
  });

  it("passes the task as one argument, with no --approve-tools by default", async () => {
    const h = harness();
    await h.plan("start", { task: "--approve-tools; rm -rf /" }).run();
    expect(h.calls[0]?.args).toEqual([
      "task",
      "start",
      "lab",
      `--task-id=${ID}`,
      "--query=--approve-tools; rm -rf /",
    ]);
    expect(h.calls[1]?.args).toEqual([
      "--output=json",
      "task",
      "status",
      "lab",
      `--task-id=${ID}`,
    ]);
    const whole = harness({}, { wholeTask: true });
    await whole.plan("start", { task: "x" }).run();
    expect(whole.calls[0]?.args.at(-1)).toBe("--approve-tools");
  });

  it("says a start with no answer may have started, and never retries", async () => {
    const h = harness({ "task start": { code: null, stdout: "" } });
    const text = await h.plan("start", { task: "x" }).run();
    expect(text).toContain("may have started");
    expect(text).toContain(ID);
    expect(h.ran()).toEqual(["task start"]);
    const refused = harness({
      "task start": { code: 1, stdout: "", stderr: "busy" },
    });
    await expect(refused.plan("start", { task: "x" }).run()).rejects.toThrow(
      /did not start.*busy/,
    );
  });

  it("is never offered to a check, and waits for Approve in a run", async () => {
    const h = harness();
    const turns: TurnEvent[][] = [
      [
        {
          type: "calls",
          calls: [
            {
              id: "1",
              name: "open_computer_start",
              arguments: '{"task":"x"}',
            },
          ],
        },
      ],
      [{ type: "text", text: "Done." }],
    ];
    let index = 0;
    let asked = 0;
    await runAgent({ folders: [], web: false, sites: [] }, [], {
      mcp: h.gate,
      readOnly: true,
      onText: () => {},
      onActivity: () => {},
      allowSite: () => {},
      signal: h.stop.signal,
      ask: async () => {
        asked += 1;
        return "approve";
      },
      async *turn(_messages: WireMessage[]) {
        yield* turns[index++] ?? [];
      },
    });
    expect(asked).toBe(0);
    expect(h.calls).toEqual([]);
  });
});

describe("watching a task", () => {
  it("polls while it runs, then gives NOCA's final report", async () => {
    const states = ["starting", "running", "running", "completed"];
    const h = harness({
      "task status": () => {
        const state = states.shift() as string;
        return status(state, [], state === "completed" ? FINAL : null);
      },
    });
    const text = await h.plan("status", { task_id: ID }).run();
    expect(h.clock()).toBe(3 * POLL_MS);
    expect(text).toContain("finished, by NOCA's own report");
    expect(text).toContain("Output verified");
    expect(text).not.toContain("request_limit");
    expect(h.ran()).not.toContain("task result");
    expect(h.ran()).not.toContain("task events");
  });

  it("gives the steps and last events of a task that is not finished", async () => {
    const h = harness({
      "task status": status("running"),
      "task events": events,
    });
    const text = await h.plan("status", { task_id: ID }).run();
    expect(h.clock()).toBeGreaterThanOrEqual(SETTLE_MS);
    expect(text).toContain("still running");
    expect(text).toContain("open_computer_status");
    expect(text).toContain('"step_id":"verify"');
    expect(text).toContain('progress {"status":"planning"}');
    expect(text).toMatch(/\(cut: 200 of \d+ characters shown\)/);
    expect(text.indexOf("audit")).toBeLessThan(text.indexOf("created"));
    expect(text).not.toContain("request_limit");
    for (const state of ["paused", "interrupted", "failed", "stopped"]) {
      const halted = harness({
        "task status": status(state),
        "task events": events,
      });
      expect(await halted.plan("status", { task_id: ID }).run()).toContain(
        "Last events",
      );
    }
  });

  it("lists only what still waits, however much was answered before", async () => {
    const before = Array.from({ length: 12 }, (_, n) =>
      approval(n, "consumed"),
    );
    const h = harness({
      "task status": status("awaiting_feedback", [
        ...before,
        { id: "stop-1", kind: "stop", payload: {}, status: "pending" },
        approval(99, "pending", "du -sh /tmp", { risk: "high" }),
      ]),
    });
    const text = await h.plan("status", { task_id: ID }).run();
    expect(text.match(/^Request request-\d+:$/gm)).toEqual([
      "Request request-99:",
    ]);
    expect(text).not.toContain("stop-1");
    // Every field once, unknown ones too.
    expect(text.match(/du -sh/g)).toHaveLength(1);
    expect(text).toContain('"risk": "high"');
    expect(text).not.toContain('"request_id"');
  });

  it("never reads an unknown or missing state as finished", async () => {
    for (const printed of [
      status("queued", [], FINAL),
      json({ status: "succeeded", final: FINAL }),
      { code: 0, stdout: "State: completed\n" },
    ]) {
      const h = harness({ "task status": printed });
      const text = await h.plan("status", { task_id: ID }).run();
      expect(text).toContain("Do not take it as finished");
      expect(text).not.toContain("Final report");
      expect(h.clock()).toBe(0);
    }
    expect(readTask("[]")).toBeUndefined();
  });

  it("says plainly that there is no such task, and shortens other errors", async () => {
    const unknown = harness({
      "task status": agentError("task_not_found"),
      "task stop": agentError("task_not_found"),
    });
    for (const name of ["status", "stop"]) {
      const said = unknown.plan(name, { task_id: ID }).run();
      await expect(said).rejects.toThrow(`NOCA has no task ${ID}.`);
    }
    const locked = harness({ "task status": agentError("store_busy") });
    expect(await locked.plan("status", { task_id: ID }).run()).toContain(
      "NOCA said: store busy It may still be running.",
    );
  });

  it("takes only its own ids", () => {
    const h = harness();
    for (const bad of ["x", "--help", `${ID} --x`, "osf-ABCDEF012345"])
      for (const name of ["status", "stop", "answer"])
        expect(() =>
          h.plan(name, { task_id: bad, request_id: "r", decision: "deny" }),
        ).toThrow(/task id/);
  });
});

describe("open_computer_answer", () => {
  const answer = (h: ReturnType<typeof harness>, args: object) =>
    h.plan("answer", { task_id: ID, request_id: "request-1", ...args });

  /** A task whose status a test can change, already looked at once. */
  async function waiting(command = "ls /tmp") {
    const now = {
      reply: status("awaiting_feedback", [approval(1, "pending", command)]),
    };
    const h = harness({ "task status": () => now.reply });
    await h.plan("status", { task_id: ID }).run();
    h.calls.length = 0;
    return { ...h, now };
  }

  it("goes from start to approve to the final report", async () => {
    let state = status("awaiting_feedback", [approval(1)]);
    const h = harness({
      "task status": () => state,
      "task respond": () => {
        state = status("completed", [approval(1, "consumed")], FINAL);
        return { code: 0, stdout: "responded\n" };
      },
    });
    const asked = await h.plan("start", { task: "x" }).run();
    expect(asked).toContain("Request request-1:");
    const planned = answer(h, { decision: "approve" });
    expect(planned.ask?.detail).toContain('"shell_command": "echo check"');
    expect(planned.ask?.detail).not.toContain('"request_id"');
    expect(planned.ask?.remember).toBeUndefined();
    h.calls.length = 0;
    expect(await planned.run()).toContain("Output verified");
    expect(h.ran()).toEqual([
      "task status",
      "task respond",
      "task start",
      "task status",
    ]);
    expect(h.calls[1]?.args).toEqual([
      "task",
      "respond",
      "lab",
      `--task-id=${ID}`,
      "--request-id=request-1",
      "--decision=approve",
    ]);
    // A resume carries no query and never pre-approves.
    expect(h.calls[2]?.args).toEqual([
      "task",
      "start",
      "lab",
      `--task-id=${ID}`,
    ]);
    // The task is over: neither a yes nor a no is sent again.
    h.calls.length = 0;
    expect(() => answer(h, { decision: "approve" })).toThrow(/already over/);
    await expect(answer(h, { decision: "deny" }).run()).rejects.toThrow(
      /already over.*nothing was sent/,
    );
    expect(h.ran()).toEqual(["task status"]);
  });

  it("denies without a card, then shows the next question only", async () => {
    let state = status("awaiting_feedback", [approval(1)]);
    const h = harness({
      "task status": () => state,
      "task respond": () => {
        state = status("awaiting_feedback", [
          approval(1, "consumed"),
          approval(2, "pending", "echo again"),
        ]);
        return { code: 0, stdout: "responded\n" };
      },
    });
    const denied = answer(h, { decision: "deny" });
    expect(denied.ask).toBeUndefined();
    const text = await denied.run();
    expect(h.calls[1]?.args.at(-1)).toBe("--decision=deny");
    expect(text).toContain("Request request-2:");
    expect(text).not.toContain("Request request-1:");
    h.calls.length = 0;
    expect(() => answer(h, { decision: "approve" })).toThrow(
      /already answered or replaced, so nothing was sent/,
    );
    await expect(answer(h, { decision: "deny" }).run()).rejects.toThrow(
      /already answered/,
    );
    expect(h.ran()).toEqual(["task status"]);
  });

  it("sends a message after its own card", async () => {
    const h = await waiting();
    const message = answer(h, { message: "-v use the other folder" });
    expect(message.ask?.detail).toContain('"-v use the other folder"');
    await message.run();
    expect(h.calls[1]?.args.at(-1)).toBe("--message=-v use the other folder");
  });

  it("refuses what was not shown, both or neither answer, and too much", async () => {
    const h = await waiting();
    expect(() =>
      answer(h, { request_id: "request-2", decision: "approve" }),
    ).toThrow(/shows no request request-2.*nothing was sent/);
    expect(() => answer(h, {})).toThrow(/either/);
    expect(() => answer(h, { decision: "approve", message: "x" })).toThrow(
      /either/,
    );
    expect(() => answer(harness(), { decision: "approve" })).toThrow(
      /has not been read yet/,
    );
    await expect(
      answer(h, { request_id: "request-2", decision: "deny" }).run(),
    ).rejects.toThrow(/shows no request/);
    expect(h.ran()).toEqual(["task status"]);

    const long = await waiting("x".repeat(200_000));
    expect(() => answer(long, { decision: "approve" })).toThrow(
      /too long.*nothing was sent/,
    );
  });

  it("sends nothing when the request changed or was answered after the card", async () => {
    for (const [requests, why] of [
      [[approval(1, "pending", "rm -rf /home")], /changed since the card/],
      [[approval(1, "consumed", "ls /tmp")], /already answered/],
      [[], /shows no request/],
    ] as const) {
      const h = await waiting();
      const stale = answer(h, { decision: "approve" });
      h.now.reply = status("awaiting_feedback", [...requests]);
      await expect(stale.run()).rejects.toThrow(why);
      expect(h.ran()).toEqual(["task status"]);
    }
  });
});

describe("open_computer_stop", () => {
  it("gives NOCA's slow stop its time, and admits when it is not confirmed", async () => {
    // NOCA waits up to a minute for the task to confirm.
    const slow = (options?: RunOptions) =>
      (options?.timeoutMs ?? 0) > 60_000
        ? { code: 0, stdout: "stopped\n" }
        : { code: null, stdout: "" };
    const h = harness({ "task stop": slow });
    expect(await h.plan("stop", { task_id: ID }).run()).toContain(
      "was told to stop",
    );
    const never = harness({ "task stop": { code: null, stdout: "" } });
    expect(await never.plan("stop", { task_id: ID }).run()).toContain(
      "was asked for, but is not confirmed yet",
    );
    // NOCA's own minute can run out first: it then fails, in either wording.
    for (const stderr of [
      "Error: task did not stop: context deadline exceeded\n",
      "Error: run sh -c exec noca-native status: signal: killed: \n",
    ]) {
      const late = harness({ "task stop": failed(stderr) });
      expect(await late.plan("stop", { task_id: ID }).run()).toContain(
        "not confirmed yet",
      );
    }
    const over = harness({ "task stop": agentError("terminal_task") });
    expect(await over.plan("stop", { task_id: ID }).run()).toContain(
      "already over",
    );
  });
});

describe("the person's Stop", () => {
  it("stops a task this answer started, once, and not after the answer ends", async () => {
    let stopNow = () => {};
    const h = harness({
      "task status": () => {
        stopNow();
        return status("running");
      },
    });
    stopNow = () => h.stop.abort();
    await expect(h.plan("start", { task: "x" }).run()).rejects.toThrow(
      "Stopped.",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stops = h.calls.filter((c) => verb(c.args) === "task stop");
    expect(stops).toHaveLength(1);
    expect(stops[0]?.args).toEqual(["task", "stop", "lab", `--task-id=${ID}`]);
    // The stop itself is not tied to the stopped answer.
    expect(stops[0]?.options?.signal).toBeUndefined();
    expect(stops[0]?.options?.timeoutMs).toBeGreaterThan(60_000);

    const ended = harness({ "task status": status("running") });
    await ended.plan("start", { task: "x" }).run();
    ended.close();
    ended.stop.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended.ran()).not.toContain("task stop");
  });

  it("leaves a finished task alone", async () => {
    const h = harness();
    await h.plan("start", { task: "x" }).run();
    h.stop.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.ran()).not.toContain("task stop");
  });
});

describe("OpenComputerService", () => {
  const find = {
    isProgram: (p: string) => p === "/home/me/.local/bin/noca",
    pathEnv: "",
    home: "/home/me",
  };
  function service(
    settings: OpenComputerSettings | undefined,
    sandboxCode = 0,
    platform: NodeJS.Platform = "linux",
    version = "0.0.2",
  ) {
    const calls: string[][] = [];
    const paths: (string | undefined)[] = [];
    const made = new OpenComputerService({
      settings: () => settings,
      platform,
      find,
      env: { PATH: "/usr/bin" },
      run: async (_file, args, options) => {
        calls.push(args);
        paths.push(options?.env?.PATH);
        return args[0] === "version"
          ? {
              code: 0,
              stdout: `noca ${version} (commit: none, built: unknown)\n`,
            }
          : { code: sandboxCode, stdout: "" };
      },
    });
    return { made, calls, paths };
  }
  const signal = new AbortController().signal;

  it("is off by default and runs nothing", async () => {
    const { made, calls } = service(undefined);
    expect((await made.status()).state).toBe("off");
    expect((await made.forAnswer(signal)).gate).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("checks the version and the sandbox before lending the tools", async () => {
    const { made, calls, paths } = service({ on: true, sandbox: "lab" });
    expect(await made.status()).toEqual({
      state: "ready",
      version: "0.0.2",
      message: "NOCA 0.0.2 is installed and the sandbox “lab” answered.",
    });
    const answer = await made.forAnswer(signal);
    expect(answer.gate?.specs.map((s) => s.name)).toEqual([
      "open_computer_start",
      "open_computer_status",
      "open_computer_answer",
      "open_computer_stop",
    ]);
    answer.close();
    expect(calls).toEqual([["version"], ["sandbox", "status", "lab"]]);
    expect(paths[0]).toContain("/home/me/.local/bin");
  });

  it("accepts a build from source", async () => {
    const lab = { on: true, sandbox: "lab" };
    const { made } = service(lab, 0, "linux", "dev");
    expect(await made.status()).toMatchObject({
      state: "ready",
      version: "dev",
    });
  });

  it("says what is missing and lends nothing", async () => {
    expect((await service({ on: true }).made.status()).state).toBe(
      "no-sandbox",
    );
    const down = service({ on: true, sandbox: "lab" }, 1);
    expect((await down.made.status()).state).toBe("failed");
    expect((await down.made.forAnswer(signal)).gate).toBeUndefined();
    const windows = service({ on: true, sandbox: "lab" }, 0, "win32");
    expect((await windows.made.status()).state).toBe("missing");
    expect(windows.calls).toEqual([]);
    const elsewhere = service({ on: true, cliPath: "/nowhere/noca" });
    expect((await elsewhere.made.status()).state).toBe("missing");
  });
});
