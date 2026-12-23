import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
  OPEN_COMPUTER_LABEL,
  type OpenComputerSettings,
  type OpenComputerStatus,
} from "../shared/open-computer";
import { fitsCard } from "../shared/visible-text";
import {
  type FindDeps,
  findProgram,
  type RunCommand,
  realIsProgram,
} from "./aside";
import { type McpGate, parseArguments } from "./connections";
import { FolderError } from "./folders";
import { MAX_RESULT_CHARS, plain } from "./mcp";
import type { ToolSpec } from "./models";
import { type SeenKind, whyAfter } from "./seen";
import type { PlannedCall } from "./tools";

/**
 * NVIDIA's Open Computer Agent (NOCA), driven through its command line
 * program `noca`. The assistant hands it one whole task and reads what came
 * back. NVIDIA does not document NOCA's JSON; the shape read here is what its
 * v0.0.2 command line and agent code print. All of it is outside text, checked
 * before use.
 *
 * The rule, in one place. Starting a task asks every time, with the whole
 * task on the card. So does approving a step or sending NOCA a message, and
 * that card shows NOCA's own words for what it asked, never the model's.
 * Reading the status, saying no to a step and stopping a task do not ask.
 * Nothing is ever remembered. The person's Stop stops the tasks the answer
 * started or resumed.
 */

/** The longest task or message handed to NOCA. */
export const MAX_TASK_CHARS = 8_000;
/** How often a running task is looked at, and for how long in one call. */
export const POLL_MS = 3_000;
export const SETTLE_MS = 4 * 60_000;
/** Ids this app makes. Only such an id is ever given to `noca`. */
const TASK_ID = /^osf-[0-9a-f]{12}$/;
const MAX_REQUEST_ID = 200;
/** How long one command may take. Starting may wait for the sandbox. */
const COMMAND_MS = 30_000;
const START_MS = 120_000;
/** `noca task stop` itself waits up to a minute for the task to confirm. */
const STOP_MS = 75_000;
/** How many tasks' last words are kept. */
const MAX_REMEMBERED = 50;
/** How much of one event goes into an answer. */
const MAX_EVENT_CHARS = 200;

type StateGroup = "busy" | "waiting" | "halted" | "done";

/** The `state` that `task status` gives. Anything else is unknown. */
const STATES: ReadonlyMap<string, StateGroup> = new Map([
  ["starting", "busy"],
  ["running", "busy"],
  ["awaiting_feedback", "waiting"],
  ["paused", "halted"],
  ["interrupted", "halted"],
  ["completed", "done"],
  ["failed", "done"],
  ["stopped", "done"],
]);

/** One thing NOCA asked the person: an approval or a question. */
interface Asked {
  id: string;
  status: string;
  payload: unknown;
}

/** What `task status` said about a task, as far as this app reads it. */
export interface Task {
  state: string | undefined;
  requests: Asked[];
  final: unknown;
  steps: unknown[];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.length <= MAX_REQUEST_ID &&
    !/\p{Cc}/u.test(value)
  );
}

export function readTask(text: string): Task | undefined {
  const value = parseJson(text);
  if (!isObject(value)) return undefined;
  const { state, requests, final, steps } = value;
  return {
    state: typeof state === "string" && STATES.has(state) ? state : undefined,
    requests: (Array.isArray(requests) ? requests : []).flatMap((r) =>
      isObject(r) &&
      r.kind === "input" &&
      isRequestId(r.id) &&
      typeof r.status === "string" &&
      r.payload !== undefined
        ? [{ id: r.id, status: r.status, payload: r.payload }]
        : [],
    ),
    final: final ?? undefined,
    steps: Array.isArray(steps) ? steps : [],
  };
}

/** NOCA's own words about one request: all of it, its id not said twice. */
function askText({ id, payload }: Asked): string {
  let said = payload;
  if (isObject(payload) && payload.request_id === id) {
    const { request_id: _, ...rest } = payload;
    said = rest;
  }
  return JSON.stringify(said, null, 2);
}

/** The request, if it still waits for an answer. If not, why nothing is sent. */
function pendingRequest(id: string, requestId: string, task: Task): Asked {
  if (task.state && STATES.get(task.state) === "done")
    throw new FolderError(
      `Task ${id} is already over (${task.state}), so nothing was sent.`,
    );
  const asked = task.requests.find((r) => r.id === requestId);
  if (!asked)
    throw new FolderError(
      `NOCA shows no request ${requestId} in task ${id}, so nothing was sent. Call open_computer_status for the requests that are waiting.`,
    );
  if (asked.status !== "pending")
    throw new FolderError(
      `Request ${requestId} of task ${id} was already answered or replaced, so nothing was sent.`,
    );
  return asked;
}

/** The last events, newest first, each cut short and marked where it is. */
function eventLines(text: string): string {
  const parsed = parseJson(text);
  if (!isObject(parsed) || !Array.isArray(parsed.events))
    return "NOCA's events could not be read.";
  return parsed.events
    .map((event: unknown) => {
      if (!isObject(event)) return cut(JSON.stringify(event), MAX_EVENT_CHARS);
      const { kind, data } = event;
      let said = data;
      if (isObject(data)) {
        // NOCA's own bookkeeping, long and of no use to a reader.
        const { checkpoint: _, ...rest } = data;
        said = rest;
      }
      return cut(`${String(kind)} ${JSON.stringify(said)}`, MAX_EVENT_CHARS);
    })
    .reverse()
    .join("\n");
}

export interface OpenComputerGateDeps {
  /** The `noca` program. */
  path: string;
  sandbox: string;
  wholeTask: boolean;
  run: RunCommand;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** Kept between answers, so a later answer can show what was asked. */
  said: Map<string, Task>;
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  newId(): string;
}

const string = { type: "string" } as const;
const taskIdOnly = {
  type: "object",
  properties: { task_id: string },
  required: ["task_id"],
};

const SPECS: ToolSpec[] = [
  {
    name: "open_computer_start",
    description: `[${OPEN_COMPUTER_LABEL}] Hand one whole, self-contained task to another agent that works the desktop, browser and terminal of a separate machine. Say what done looks like. One task at a time. The person approves each start.`,
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "The whole task, in plain words.",
        },
      },
      required: ["task"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "open_computer_status",
    description: `[${OPEN_COMPUTER_LABEL}] See how a task is going, and its result or question. Waits a few minutes while it runs.`,
    parameters: taskIdOnly,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "open_computer_answer",
    description: `[${OPEN_COMPUTER_LABEL}] Answer a request the task is waiting on: give either decision (approve or deny a tool it wants) or message (reply to its question), with the request_id from the status. The person approves approvals and messages.`,
    parameters: {
      type: "object",
      properties: {
        task_id: string,
        request_id: string,
        decision: { type: "string", enum: ["approve", "deny"] },
        message: string,
      },
      required: ["task_id", "request_id"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "open_computer_stop",
    description: `[${OPEN_COMPUTER_LABEL}] Stop a task.`,
    parameters: taskIdOnly,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const NAMES: ReadonlySet<string> = new Set(SPECS.map((s) => s.name));

function checkTaskId(value: unknown): string {
  if (typeof value !== "string" || !TASK_ID.test(value))
    throw new FolderError(
      "That is not a task id from this app. Use the id that open_computer_start gave.",
    );
  return value;
}

/** A task or a message: some words, not too long. */
function words(value: unknown, what: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > MAX_TASK_CHARS || text.includes("\0"))
    throw new FolderError(
      `Write the ${what} in 1 to ${MAX_TASK_CHARS.toLocaleString("en-US")} characters.`,
    );
  return text;
}

/** NOCA's error codes that are worth saying in other words. */
const ERROR_WORDS: Record<string, string> = {
  terminal_task: "the task is already over",
  response_conflict: "that request already has another answer",
};

/** NOCA's error output as one short phrase: outside text. */
function nocaSaid(stderr: string | undefined): string {
  const line = plain(stderr, 200)
    .replace(/^Error: /, "")
    .replace(
      /^noca-agent: (\w+): (.*)$/,
      (_, code: string, message: string) =>
        ERROR_WORDS[code] ??
        (message === code ? code.replaceAll("_", " ") : message),
    );
  return line ? ` NOCA said: ${line}` : "";
}

/** What `noca task stop` prints when the task has not stopped in time. */
const UNCONFIRMED = /task did not stop|deadline exceeded|signal: killed/;

const noTask = (stderr: string | undefined) =>
  /\btask_not_found\b/.test(stderr ?? "");

function cut(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}… (cut: ${max.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters shown)`
    : text;
}

const STATE_WORDS: Record<string, string> = {
  starting: "is still running (starting)",
  running: "is still running",
  awaiting_feedback: "is waiting for an answer",
  paused: "is paused",
  interrupted: "was interrupted",
  completed:
    "finished, by NOCA's own report. That does not show the work is right",
  failed: "failed",
  stopped: "was stopped",
};

/**
 * The four tools for one answer. `close` stops watching the person's Stop;
 * a task still running when the answer ends is left running.
 */
export function buildOpenComputerGate(deps: OpenComputerGateDeps): {
  gate: McpGate;
  close(): void;
} {
  const { sandbox, signal } = deps;
  /** Tasks this answer started or resumed that are not known to be over. */
  const live = new Set<string>();
  /** The command that is launching a task, so a stop never overtakes it. */
  const launching = new Map<string, Promise<unknown>>();

  const noca = async (
    args: string[],
    timeoutMs = COMMAND_MS,
    stoppable: AbortSignal | null = signal,
  ) => {
    try {
      return await deps.run(deps.path, args, {
        timeoutMs,
        env: deps.env,
        ...(stoppable ? { signal: stoppable } : {}),
      });
    } catch {
      return { code: null, stdout: "", stderr: "" };
    }
  };
  const taskArgs = (command: string[], id: string, ...rest: string[]) => [
    "task",
    ...command,
    sandbox,
    `--task-id=${id}`,
    ...rest,
  ];
  /** A read, asked for as JSON. */
  const read = (command: string[], id: string, ...rest: string[]) =>
    noca(["--output=json", ...taskArgs(command, id, ...rest)]);

  const onStop = () => {
    for (const id of live) {
      // Not tied to the stopped answer, or it would be killed at once.
      void (launching.get(id) ?? Promise.resolve()).then(() =>
        noca(taskArgs(["stop"], id), STOP_MS, null),
      );
    }
    live.clear();
  };
  signal.addEventListener("abort", onStop, { once: true });

  const stopped = () => {
    if (signal.aborted) throw new FolderError("Stopped.");
  };

  const launch = async (id: string, args: string[]) => {
    live.add(id);
    const command = noca(args, START_MS);
    launching.set(id, command);
    const result = await command;
    launching.delete(id);
    return result;
  };

  const remember = (id: string, task: Task) => {
    deps.said.delete(id);
    deps.said.set(id, task);
    const oldest = deps.said.keys().next().value;
    if (deps.said.size > MAX_REMEMBERED && oldest !== undefined)
      deps.said.delete(oldest);
  };

  /** Watches a task until it needs something, ends or the wait is over. */
  async function settle(id: string, note = ""): Promise<string> {
    const until = deps.now() + SETTLE_MS;
    for (;;) {
      stopped();
      const status = await read(["status"], id);
      stopped();
      if (status.code !== 0) {
        if (noTask(status.stderr)) {
          live.delete(id);
          throw new FolderError(`${note}NOCA has no task ${id}.`);
        }
        return `${note}Task ${id}: NOCA could not say how it is going.${nocaSaid(status.stderr)} It may still be running. Call open_computer_status with this id to check.`;
      }
      const task = readTask(status.stdout);
      const state = task?.state;
      const group = state ? STATES.get(state) : undefined;
      if (group === "busy" && deps.now() < until) {
        await deps.sleep(POLL_MS, signal);
        continue;
      }
      if (group === "done") live.delete(id);
      if (task) remember(id, task);
      const pending =
        group === "done"
          ? []
          : (task?.requests.filter((r) => r.status === "pending") ?? []);
      const parts: [string, string][] = pending.map((r) => [
        `Request ${r.id}`,
        askText(r),
      ]);
      if (group === "done" && task?.final !== undefined)
        parts.push(["Final report", JSON.stringify(task.final, null, 2)]);
      else if (group !== "waiting") {
        if (task?.steps.length)
          parts.push(["Steps", JSON.stringify(task.steps)]);
        const events = await read(["events"], id, "--limit=20");
        stopped();
        if (events.code === 0)
          parts.push(["Last events, newest first", eventLines(events.stdout)]);
      }
      let head = `${note}Task ${id} ${
        state
          ? `${STATE_WORDS[state]}.`
          : "is in a state this app could not read. Do not take it as finished."
      }`;
      if (group === "busy")
        head += " Call open_computer_status with this id to keep watching.";
      if (group === "waiting") {
        if (pending.length > 0)
          head +=
            " Its question, or the tool it wants to use, is below. Answer with open_computer_answer and that request id.";
        else if (task?.requests.some((r) => r.status === "answered"))
          head +=
            " It has an answer that it has not acted on yet. The person can resume it in NOCA.";
        else
          head +=
            " This app found no request to answer. The person can look in NOCA.";
      }
      // Each part keeps a share, so a long one never hides the rest.
      const share = Math.max(
        MAX_EVENT_CHARS,
        Math.floor((MAX_RESULT_CHARS - head.length) / parts.length) - 150,
      );
      return cut(
        [
          head,
          ...parts.map(([name, text]) => `${name}:\n${cut(text, share)}`),
        ].join("\n\n"),
        MAX_RESULT_CHARS - 100,
      );
    }
  }

  const call = (
    doing: string,
    label: string,
    run: () => Promise<string>,
  ): PlannedCall => ({
    doing,
    label,
    run: async () => {
      stopped();
      return `From ${OPEN_COMPUTER_LABEL}:\n${await run()}`;
    },
  });

  function start(
    args: Record<string, unknown>,
    after: SeenKind | false,
  ): PlannedCall {
    const task = words(args.task, "task");
    const detail = `Sandbox: ${sandbox}\nTask:\n${task}`;
    if (!fitsCard(detail))
      throw new FolderError(
        "That task is too long to show in full for the person's Approve, so it was not started.",
      );
    const planned = call(
      `Giving ${OPEN_COMPUTER_LABEL} a task`,
      `Gave ${OPEN_COMPUTER_LABEL} a task`,
      async () => {
        const id = deps.newId();
        const started = await launch(
          id,
          taskArgs(
            ["start"],
            id,
            `--query=${task}`,
            ...(deps.wholeTask ? ["--approve-tools"] : []),
          ),
        );
        stopped();
        if (started.code === 0) return settle(id);
        if (started.code === null)
          return `NOCA did not answer in time, so task ${id} may have started. Call open_computer_status with this id to check. Do not start it again before you know.`;
        live.delete(id);
        throw new FolderError(
          `NOCA did not start the task (id ${id}).${nocaSaid(started.stderr)}`,
        );
      },
    );
    return {
      ...planned,
      ask: {
        title: `Give ${OPEN_COMPUTER_LABEL} a task`,
        detail,
        why: [
          "Another program (NVIDIA NOCA) would do this on the machine linked to that sandbox, with that account's rights. The task and pictures of that screen go to the model set in NOCA.",
          deps.wholeTask
            ? "It will not ask again at each step."
            : "It asks you again before each step.",
          ...(after
            ? [
                `${whyAfter(after)}, so check that the task holds nothing private and asks only for what you want.`,
              ]
            : []),
        ].join(" "),
      },
    };
  }

  function answer(
    args: Record<string, unknown>,
    after: SeenKind | false,
  ): PlannedCall {
    const id = checkTaskId(args.task_id);
    const requestId = args.request_id;
    if (!isRequestId(requestId))
      throw new FolderError("Give the request_id from the task's status.");
    const given = (v: unknown) => v !== undefined && v !== null && v !== "";
    const { decision } = args;
    if (given(decision) === given(args.message))
      throw new FolderError("Give either a decision or a message, not both.");
    if (given(decision) && decision !== "approve" && decision !== "deny")
      throw new FolderError("A decision is approve or deny.");
    const message = given(args.message)
      ? words(args.message, "message")
      : undefined;
    const asks = decision !== "deny";

    let shown: string | undefined;
    if (asks) {
      const last = deps.said.get(id);
      if (!last)
        throw new FolderError(
          `What NOCA asks in task ${id} has not been read yet, so it cannot be shown for the person's Approve. Call open_computer_status first.`,
        );
      shown = askText(pendingRequest(id, requestId, last));
    }
    const planned = call(
      `Answering ${OPEN_COMPUTER_LABEL}`,
      `Answered ${OPEN_COMPUTER_LABEL}`,
      async () => {
        // It must still wait for an answer, and ask what was approved.
        const status = await read(["status"], id);
        stopped();
        if (status.code !== 0)
          throw new FolderError(
            noTask(status.stderr)
              ? `NOCA has no task ${id}, so nothing was sent.`
              : `NOCA could not be read again, so nothing was sent.${nocaSaid(status.stderr)}`,
          );
        const task = readTask(status.stdout);
        if (!task)
          throw new FolderError(
            "NOCA's status could not be read, so nothing was sent.",
          );
        remember(id, task);
        const now = pendingRequest(id, requestId, task);
        if (asks && askText(now) !== shown)
          throw new FolderError(
            "What NOCA asks has changed since the card, so nothing was sent. Call open_computer_status and answer again.",
          );
        const sent = await noca(
          taskArgs(
            ["respond"],
            id,
            `--request-id=${requestId}`,
            message === undefined
              ? `--decision=${decision}`
              : `--message=${message}`,
          ),
        );
        stopped();
        if (sent.code === null)
          throw new FolderError(
            `NOCA did not answer in time, so the answer to task ${id} may have been sent. Call open_computer_status to check. Do not send it again before you know.`,
          );
        if (sent.code !== 0)
          throw new FolderError(
            `NOCA did not take the answer.${nocaSaid(sent.stderr)}`,
          );
        const resumed = await launch(id, taskArgs(["start"], id));
        stopped();
        return settle(
          id,
          resumed.code === 0
            ? ""
            : `The answer was sent, but the task may not have resumed.${nocaSaid(resumed.stderr)}\n\n`,
        );
      },
    );
    if (shown === undefined) return planned;
    // What would be sent comes first, so NOCA's words cannot pose as it.
    const detail = [
      `Sandbox: ${sandbox}`,
      `Task: ${id}`,
      message === undefined
        ? "You would send: approve"
        : `You would send the message: ${JSON.stringify(message)}`,
      "",
      "What NOCA asked, in its own words:",
      shown,
    ].join("\n");
    if (!fitsCard(detail))
      throw new FolderError(
        "What NOCA asked is too long to show in full for the person's Approve, so nothing was sent. The person can answer it in NOCA itself.",
      );
    return {
      ...planned,
      ask: {
        title:
          message === undefined
            ? `Let ${OPEN_COMPUTER_LABEL} do a step`
            : `Send ${OPEN_COMPUTER_LABEL} a message`,
        detail,
        why: [
          message === undefined
            ? "NOCA would do this on the machine linked to that sandbox, with that account's rights. It asks every time."
            : "NOCA would carry on with this answer, which also goes to the model set in NOCA. It asks every time.",
          ...(after ? [`${whyAfter(after)}.`] : []),
        ].join(" "),
      },
    };
  }

  const gate: McpGate = {
    specs: SPECS,
    owns: (name) => NAMES.has(name),
    plan(name, rawArguments, seenSoFar) {
      const after: SeenKind | false = seenSoFar === true ? "files" : seenSoFar;
      if (!NAMES.has(name))
        throw new FolderError("That tool is not available here.");
      const args = parseArguments(rawArguments);
      if (name === "open_computer_start") return start(args, after);
      if (name === "open_computer_answer") return answer(args, after);
      const id = checkTaskId(args.task_id);
      if (name === "open_computer_status")
        return call(
          `Checking on ${OPEN_COMPUTER_LABEL}`,
          `Checked on ${OPEN_COMPUTER_LABEL}`,
          () => settle(id),
        );
      return call(
        `Stopping an ${OPEN_COMPUTER_LABEL} task`,
        `Stopped an ${OPEN_COMPUTER_LABEL} task`,
        async () => {
          // So the person's Stop, which ends this command, sends it again.
          live.add(id);
          const result = await noca(taskArgs(["stop"], id), STOP_MS);
          stopped();
          // Cut off here, or NOCA's own minute of waiting ran out.
          if (result.code === null || UNCONFIRMED.test(result.stderr ?? ""))
            return `The stop of task ${id} was asked for, but is not confirmed yet. Call open_computer_status to check.`;
          if (result.code === 0) {
            live.delete(id);
            return `NOCA was told to stop task ${id}.`;
          }
          if (noTask(result.stderr)) {
            live.delete(id);
            throw new FolderError(`NOCA has no task ${id}.`);
          }
          if (/\bterminal_task\b/.test(result.stderr ?? "")) {
            live.delete(id);
            return `Task ${id} was already over, so there was nothing to stop.`;
          }
          throw new FolderError(
            `NOCA did not confirm the stop of task ${id}.${nocaSaid(result.stderr)} Call open_computer_status to check.`,
          );
        },
      );
    },
    // Nothing of Open Computer's is ever remembered.
    remember() {},
  };

  return {
    gate,
    close: () => signal.removeEventListener("abort", onStop),
  };
}

const realRun: RunCommand = (file, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        timeout: options.timeoutMs ?? COMMAND_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        ...(options.env ? { env: options.env } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        const failed = (error as { code?: unknown } | null)?.code;
        resolve({
          // No number means it was killed or cut off: the outcome is unknown.
          code: !error
            ? 0
            : typeof failed === "number"
              ? failed
              : failed === "ENOENT"
                ? 127
                : null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });

function realSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

/** A release prints a number; a build from source prints `dev`. */
const NOCA_VERSION = /\bnoca\s+v?(\d+(?:\.\d+){1,3}|dev\b)/i;

export interface OpenComputerDeps {
  settings(): OpenComputerSettings | undefined;
  run?: RunCommand;
  find?: FindDeps;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?(): number;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  newId?(): string;
}

/** What one answer gets: the gate, and a way to stop watching it. */
export interface OpenComputerForAnswer {
  gate?: McpGate;
  close(): void;
}

/**
 * Finding `noca` and checking that the sandbox answers. What was found is
 * kept until the settings change or the person checks again.
 */
export class OpenComputerService {
  private found:
    | { status: OpenComputerStatus; path?: string; sandbox?: string }
    | undefined;
  private readonly said = new Map<string, Task>();

  constructor(private readonly deps: OpenComputerDeps) {}

  /** Forgets what was found, after a change in Settings. */
  forget(): void {
    this.found = undefined;
  }

  async status(again = false): Promise<OpenComputerStatus> {
    const settings = this.deps.settings();
    if (!settings?.on) {
      this.found = undefined;
      return {
        state: "off",
        message: "Open Computer is off. Turn it on to let assistants use it.",
      };
    }
    if (this.found && !again) return this.found.status;
    this.found = await this.detect(settings);
    return this.found.status;
  }

  async forAnswer(signal: AbortSignal): Promise<OpenComputerForAnswer> {
    const settings = this.deps.settings();
    if (!settings?.on) return { close: () => {} };
    let status: OpenComputerStatus;
    try {
      status = await this.status();
    } catch {
      return { close: () => {} };
    }
    const { path, sandbox } = this.found ?? {};
    if (status.state !== "ready" || !path || !sandbox)
      return { close: () => {} };
    return buildOpenComputerGate({
      path,
      sandbox,
      wholeTask: settings.wholeTask === true,
      run: this.deps.run ?? realRun,
      env: this.env(),
      signal,
      said: this.said,
      now: this.deps.now ?? Date.now,
      sleep: this.deps.sleep ?? realSleep,
      newId: this.deps.newId ?? (() => `osf-${randomBytes(6).toString("hex")}`),
    });
  }

  /** A Mac app started from the Dock gets a short PATH, and `noca` calls docker. */
  private env(): NodeJS.ProcessEnv {
    const env = this.deps.env ?? process.env;
    const home = this.deps.find?.home ?? homedir();
    return {
      ...env,
      PATH: [
        env.PATH,
        join(home, ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ]
        .filter(Boolean)
        .join(delimiter),
    };
  }

  private async detect(
    settings: OpenComputerSettings,
  ): Promise<NonNullable<OpenComputerService["found"]>> {
    if ((this.deps.platform ?? process.platform) === "win32")
      return {
        status: {
          state: "missing",
          message:
            "NOCA runs on Linux and Apple silicon Macs, or inside WSL, so this Windows app cannot start it.",
        },
      };
    const path = findProgram(
      "noca",
      settings.cliPath,
      this.deps.find ?? {
        isProgram: realIsProgram,
        pathEnv: process.env.PATH ?? "",
        home: homedir(),
      },
    );
    if (!path)
      return {
        status: {
          state: "missing",
          message: settings.cliPath
            ? "There is no noca program at the path you set."
            : "The noca program was not found on this computer. Install NOCA with NVIDIA's quickstart, then check again.",
        },
      };
    const run = this.deps.run ?? realRun;
    const env = this.env();
    const version = await run(path, ["version"], { env });
    const number =
      version.code === 0 ? NOCA_VERSION.exec(version.stdout)?.[1] : undefined;
    if (!number)
      return {
        status: {
          state: "failed",
          message:
            "The noca program did not answer as expected. Check the path, or update NOCA.",
        },
      };
    const { sandbox } = settings;
    if (!sandbox)
      return {
        status: {
          state: "no-sandbox",
          version: number,
          message: `NOCA ${number} is installed. Give the name of your sandbox.`,
        },
      };
    const answered = await run(path, ["sandbox", "status", sandbox], {
      env,
      timeoutMs: COMMAND_MS,
    });
    if (answered.code !== 0)
      return {
        status: {
          state: "failed",
          version: number,
          message: `NOCA ${number} is installed, but the sandbox “${sandbox}” did not answer.${nocaSaid(answered.stderr)}`,
        },
      };
    return {
      path,
      sandbox,
      status: {
        state: "ready",
        version: number,
        message: `NOCA ${number} is installed and the sandbox “${sandbox}” answered.`,
      },
    };
  }
}
