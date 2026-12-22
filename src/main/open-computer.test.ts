import { describe, expect, it } from "vitest";
import type { OpenComputerSettings } from "../shared/open-computer";
import { runAgent } from "./agent";
import type { RunCommand, RunOptions } from "./aside";
import type { TurnEvent, WireMessage } from "./models";
import {
  buildOpenComputerGate,
  findState,
  type LastSaid,
  OpenComputerService,
  POLL_MS,
  requestText,
  SETTLE_MS,
} from "./open-computer";

/* Offline only: `noca` is played by a fake `run`. It is never started. */

const ID = "osf-0123456789ab";
const json = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value) });
type Reply = { code: number | null; stdout: string; stderr?: string };

/** What the command is, such as "task status" or "task feedback list". */
function verb(args: string[]): string {
  const at = args.indexOf("task");
  const words = args.slice(at, at + 3);
  if (words[1] !== "feedback") words.length = 2;
  return words.join(" ");
}

function harness(
  replies: Partial<Record<string, Reply | (() => Reply)>> = {},
  options: { wholeTask?: boolean } = {},
) {
  const calls: { args: string[]; options?: RunOptions }[] = [];
  const stop = new AbortController();
  const said = new Map<string, LastSaid>();
  let clock = 0;
  const run: RunCommand = async (_file, args, runOptions) => {
    calls.push({ args, ...(runOptions ? { options: runOptions } : {}) });
    const reply = replies[verb(args)];
    if (typeof reply === "function") return reply();
    if (reply) return reply;
    return verb(args) === "task status"
      ? json({ state: "completed" })
      : json({});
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
  it("polls while it runs, then gives the result", async () => {
    const states = ["starting", "planning", "running", "succeeded"];
    const h = harness({
      "task status": () => json({ task: { state: states.shift() } }),
      "task result": json({ summary: "three files" }),
    });
    const text = await h.plan("status", { task_id: ID }).run();
    expect(h.clock()).toBe(3 * POLL_MS);
    expect(text).toContain("finished, by NOCA's own report");
    expect(text).toContain("three files");
    expect(h.ran().at(-1)).toBe("task result");
  });

  it("gives the questions when NOCA waits, and events when it is paused", async () => {
    for (const state of ["awaiting_input", "awaiting_feedback"]) {
      const h = harness({
        "task status": json({ state }),
        "task feedback list": json([{ question: "which folder?" }]),
      });
      const text = await h.plan("status", { task_id: ID }).run();
      expect(text).toContain("waiting for an answer");
      expect(text).toContain("which folder?");
    }
    const paused = harness({
      "task status": { code: 0, stdout: "State: paused\n" },
      "task events": json([{ note: "clicked" }]),
    });
    expect(await paused.plan("status", { task_id: ID }).run()).toContain(
      "clicked",
    );
    for (const state of ["failed", "stopped"]) {
      const h = harness({ "task status": json({ status: state }) });
      await h.plan("status", { task_id: ID }).run();
      expect(h.ran()).toEqual(["task status", "task result"]);
    }
  });

  it("stops waiting at the deadline and never claims an unknown state finished", async () => {
    const slow = harness({ "task status": json({ state: "running" }) });
    const text = await slow.plan("status", { task_id: ID }).run();
    expect(text).toContain("still running");
    expect(text).toContain("open_computer_status");
    expect(slow.clock()).toBeGreaterThanOrEqual(SETTLE_MS);
    const odd = harness({
      "task status": json({
        state: "queued",
        step: { status: "completed" },
      }),
    });
    expect(await odd.plan("status", { task_id: ID }).run()).toContain(
      "Do not take it as finished",
    );
    expect(odd.clock()).toBe(0);
    expect(odd.ran()).not.toContain("task result");
  });

  it("finds only a state it can trust", () => {
    expect(findState('{"data":{"status":"Running"}}')).toBe("running");
    expect(findState('{"events":[{"status":"completed"}]}')).toBeUndefined();
    expect(findState('{"state":"completed","status":"running"}')).toBe(
      undefined,
    );
    expect(findState("status: completed 3 of 5 steps")).toBeUndefined();
    expect(findState("Task x\n  state: interrupted")).toBe("interrupted");
    expect(findState("all completed")).toBeUndefined();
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
  const asked = (command: string) =>
    json({
      state: "awaiting_input",
      pending: [{ request_id: "req-1", tool: "shell", command }],
    });

  async function waiting(command: () => string = () => "ls /tmp") {
    const h = harness({
      "task status": () => asked(command()),
      "task feedback list": json([]),
    });
    await h.plan("status", { task_id: ID }).run();
    h.calls.length = 0;
    return h;
  }

  it("shows NOCA's own words on the card, then responds and resumes", async () => {
    const h = await waiting();
    const planned = h.plan("answer", {
      task_id: ID,
      request_id: "req-1",
      decision: "approve",
    });
    expect(planned.ask?.detail).toContain('"command": "ls /tmp"');
    expect(planned.ask?.remember).toBeUndefined();
    expect(h.calls).toEqual([]);
    await planned.run();
    expect(h.ran().slice(0, 4)).toEqual([
      "task status",
      "task feedback list",
      "task respond",
      "task start",
    ]);
    expect(h.calls[2]?.args).toEqual([
      "task",
      "respond",
      "lab",
      `--task-id=${ID}`,
      "--request-id=req-1",
      "--decision=approve",
    ]);
    // A resume carries no query and never pre-approves.
    expect(h.calls[3]?.args).toEqual([
      "task",
      "start",
      "lab",
      `--task-id=${ID}`,
    ]);
  });

  it("asks for a message, not for a no", async () => {
    const h = await waiting();
    const message = h.plan("answer", {
      task_id: ID,
      request_id: "req-1",
      message: "-v use the other folder",
    });
    expect(message.ask?.detail).toContain('"-v use the other folder"');
    await message.run();
    expect(h.calls[2]?.args.at(-1)).toBe("--message=-v use the other folder");
    expect(
      h.plan("answer", { task_id: ID, request_id: "r9", decision: "deny" }).ask,
    ).toBeUndefined();
  });

  it("refuses a request NOCA did not show, or both or neither answer", async () => {
    const h = await waiting();
    const answer = (args: object) => () =>
      h.plan("answer", { task_id: ID, request_id: "req-1", ...args });
    expect(answer({ request_id: "req-2", decision: "approve" })).toThrow(
      /open_computer_status/,
    );
    expect(answer({})).toThrow(/either/);
    expect(answer({ decision: "approve", message: "x" })).toThrow(/either/);
    expect(() =>
      harness().plan("answer", {
        task_id: ID,
        request_id: "req-1",
        decision: "approve",
      }),
    ).toThrow(/open_computer_status/);
    expect(h.calls).toEqual([]);
  });

  it("sends nothing when the request changed after the card", async () => {
    let command = "ls /tmp";
    const h = await waiting(() => command);
    const planned = h.plan("answer", {
      task_id: ID,
      request_id: "req-1",
      decision: "approve",
    });
    command = "rm -rf /home";
    await expect(planned.run()).rejects.toThrow(/nothing was sent/);
    expect(h.ran()).not.toContain("task respond");
  });

  it("reads plain text whole, and refuses a request too long for a card", () => {
    expect(requestText("r1", ["Approve r1: shell ls"])).toBe(
      "Approve r1: shell ls",
    );
    expect(requestText("r1", ["request r10"])).toBeUndefined();
    expect(requestText("r1", ['{"id":"r1"}'])).toBeUndefined();
    const h = harness();
    h.said.set(ID, {
      status: JSON.stringify({ id: "r1", body: "x".repeat(200_000) }),
      feedback: "",
    });
    expect(() =>
      h.plan("answer", { task_id: ID, request_id: "r1", decision: "approve" }),
    ).toThrow(/too long/);
  });
});

describe("the person's Stop", () => {
  it("stops a task this answer started, once, and not after the answer ends", async () => {
    let stopNow = () => {};
    const h = harness({
      "task status": () => {
        stopNow();
        return json({ state: "running" });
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

    const ended = harness({ "task status": json({ state: "running" }) });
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
          ? { code: 0, stdout: "noca 0.0.1\ncommit abc\n" }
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
      version: "0.0.1",
      message: "NOCA 0.0.1 is installed and the sandbox “lab” answered.",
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
