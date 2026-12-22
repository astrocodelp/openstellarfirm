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
 * back. NOCA's JSON shapes are not documented, so everything it prints is
 * read as outside text and parsed defensively.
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
/** How many tasks' last words are kept. */
const MAX_REMEMBERED = 50;
const MAX_JSON_DEPTH = 40;

type StateGroup = "busy" | "waiting" | "halted" | "done";

/** NOCA's states, from its runtime and its command line. */
const STATES: ReadonlyMap<string, StateGroup> = new Map([
  ["starting", "busy"],
  ["running", "busy"],
  ["planning", "busy"],
  ["pausing", "busy"],
  ["awaiting_input", "waiting"],
  ["awaiting_feedback", "waiting"],
  ["paused", "halted"],
  ["interrupted", "halted"],
  ["completed", "done"],
  ["succeeded", "done"],
  ["failed", "done"],
  ["stopped", "done"],
]);

function parseJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isStateKey = (key: string) => key === "state" || key === "status";

/** One answer from several words, or nothing when they disagree. */
function agreed(words: string[]): string | undefined {
  const known = words.filter((w) => STATES.has(w));
  const first = known[0];
  if (!first) return undefined;
  const same = (word: string) =>
    STATES.get(word) === "done"
      ? word === "succeeded"
        ? "completed"
        : word
      : STATES.get(word);
  return known.every((w) => same(w) === same(first)) ? first : undefined;
}

/**
 * The task's state in what `task status` printed: the shallowest `state` or
 * `status` that is a state NOCA has, looking in objects only, never in lists
 * of steps or events. A finished state is not believed when something above
 * it says a state this app does not know.
 */
export function findState(text: string): string | undefined {
  const parsed = parseJson(text);
  let levels: string[][];
  if (parsed) {
    let root = parsed.value;
    if (Array.isArray(root) && root.length === 1) root = root[0];
    levels = [];
    let here = isObject(root) ? [root] : [];
    while (here.length > 0 && levels.length < MAX_JSON_DEPTH) {
      const words: string[] = [];
      const next: Record<string, unknown>[] = [];
      for (const node of here) {
        for (const [key, value] of Object.entries(node)) {
          if (isStateKey(key) && typeof value === "string")
            words.push(value.toLowerCase());
          else if (isObject(value)) next.push(value);
        }
      }
      levels.push(words);
      here = next;
    }
  } else {
    // Plain text: only a line that says the state and nothing else.
    levels = [
      [
        ...text.matchAll(
          /^[ \t]*(?:state|status)[ \t]*:[ \t]*([A-Za-z_]+)[ \t]*\r?$/gim,
        ),
      ].map((m) => (m[1] ?? "").toLowerCase()),
    ];
  }
  let unknownAbove = false;
  for (const words of levels) {
    const unknown = words.some((w) => !STATES.has(w));
    if (words.some((w) => STATES.has(w))) {
      const state = agreed(words);
      if (!state) return undefined;
      if (STATES.get(state) === "done" && (unknownAbove || unknown))
        return undefined;
      return state;
    }
    unknownAbove ||= unknown;
  }
  return undefined;
}

/**
 * Every object with a property that is the request id, and something else to
 * say about it. An object found holds all that is under it.
 */
function matches(
  value: unknown,
  requestId: string,
  found: unknown[],
  depth: number,
): void {
  if (depth > MAX_JSON_DEPTH || typeof value !== "object" || value === null)
    return;
  if (isObject(value)) {
    const values = Object.values(value);
    if (values.includes(requestId) && values.some((v) => v !== requestId)) {
      found.push(value);
      return;
    }
  }
  for (const child of Object.values(value))
    matches(child, requestId, found, depth + 1);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * NOCA's own words about one request, from what `task status` and `task
 * feedback list` printed: the object that holds the id, or, for plain text,
 * the whole text that names it. Nothing when neither has it.
 */
export function requestText(
  requestId: string,
  texts: string[],
): string | undefined {
  const blocks = new Set<string>();
  const whole = new RegExp(
    `(?<![A-Za-z0-9_-])${escaped(requestId)}(?![A-Za-z0-9_-])`,
  );
  for (const text of texts) {
    if (!text.trim()) continue;
    const parsed = parseJson(text);
    if (!parsed) {
      if (whole.test(text)) blocks.add(text.trim());
      continue;
    }
    const found: unknown[] = [];
    matches(parsed.value, requestId, found, 0);
    for (const item of found) blocks.add(JSON.stringify(item, null, 2));
  }
  return blocks.size > 0 ? [...blocks].join("\n\n") : undefined;
}

/** What NOCA last printed about one task. */
export interface LastSaid {
  status: string;
  feedback: string;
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
  said: Map<string, LastSaid>;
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

/** NOCA's error output, cut short: outside text. */
function nocaSaid(stderr: string | undefined): string {
  const line = plain(stderr, 200);
  return line ? ` NOCA said: ${line}` : "";
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const STATE_WORDS: Record<string, string> = {
  starting: "is still running (starting)",
  running: "is still running",
  planning: "is still running (planning)",
  pausing: "is still running (pausing)",
  awaiting_input: "is waiting for an answer",
  awaiting_feedback: "is waiting for an answer",
  paused: "is paused",
  interrupted: "was interrupted",
  completed:
    "finished, by NOCA's own report. That does not show the work is right",
  succeeded:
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
        noca(taskArgs(["stop"], id), COMMAND_MS, null),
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

  const remember = (id: string, last: LastSaid) => {
    deps.said.delete(id);
    deps.said.set(id, last);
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
      if (status.code !== 0)
        return `${note}Task ${id}: NOCA could not say how it is going.${nocaSaid(status.stderr)} It may still be running. Call open_computer_status with this id to check.`;
      const state = findState(status.stdout);
      const group = state ? STATES.get(state) : undefined;
      if (group === "busy" && deps.now() < until) {
        await deps.sleep(POLL_MS, signal);
        continue;
      }
      if (group === "done") live.delete(id);
      const parts: [string, string][] = [["Status", status.stdout]];
      let feedback = "";
      if (group !== "busy" && group !== "done") {
        const asked = await read(["feedback", "list"], id);
        if (asked.code === 0) {
          feedback = asked.stdout;
          parts.push(["Questions", feedback]);
        }
      }
      remember(id, { status: status.stdout, feedback });
      if (group === "done") {
        const result = await read(["result"], id);
        parts.push([
          "Result",
          result.code === 0
            ? result.stdout
            : `NOCA gave no result.${nocaSaid(result.stderr)}`,
        ]);
      } else if (group === "busy" || group === "halted") {
        const events = await read(["events"], id, "--limit=20");
        if (events.code === 0) parts.push(["Last events", events.stdout]);
      }
      stopped();
      let head = `${note}Task ${id} ${
        state
          ? `${STATE_WORDS[state]}.`
          : "is in a state this app could not read. Do not take it as finished."
      }`;
      if (group === "busy")
        head += " Call open_computer_status with this id to keep watching.";
      if (group === "waiting")
        head +=
          " Its question, or the tool it wants to use, is below. Answer with open_computer_answer.";
      // Each part keeps a share, so a long status never hides the rest.
      const share = Math.floor(
        (MAX_RESULT_CHARS - head.length - 200) / parts.length,
      );
      return cut(
        [
          head,
          ...parts.map(
            ([name, text]) => `${name}:\n${cut(text.trim(), share)}`,
          ),
        ].join("\n\n"),
        MAX_RESULT_CHARS,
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
    if (
      typeof requestId !== "string" ||
      !requestId ||
      requestId.length > MAX_REQUEST_ID ||
      /\p{Cc}/u.test(requestId)
    )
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

    const last = deps.said.get(id);
    const shown =
      asks && last
        ? requestText(requestId, [last.status, last.feedback])
        : undefined;
    const planned = call(
      `Answering ${OPEN_COMPUTER_LABEL}`,
      `Answered ${OPEN_COMPUTER_LABEL}`,
      async () => {
        if (asks) {
          // What was approved must still be what is asked.
          const status = await read(["status"], id);
          const feedback = await read(["feedback", "list"], id);
          stopped();
          if (status.code !== 0)
            throw new FolderError(
              `NOCA could not be read again, so nothing was sent.${nocaSaid(status.stderr)}`,
            );
          const now = {
            status: status.stdout,
            feedback: feedback.code === 0 ? feedback.stdout : "",
          };
          remember(id, now);
          if (requestText(requestId, [now.status, now.feedback]) !== shown)
            throw new FolderError(
              "What NOCA asks has changed since the card, so nothing was sent. Call open_computer_status and answer again.",
            );
        }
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
    if (!asks) return planned;
    if (!shown)
      throw new FolderError(
        `That request is not in what NOCA last said about task ${id}, so it cannot be shown for the person's Approve. Call open_computer_status first, or the person can answer it in NOCA itself.`,
      );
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
        "What NOCA asked is too long to show in full for the person's Approve. The person can answer it in NOCA itself.",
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
          const result = await noca(taskArgs(["stop"], id));
          if (result.code !== 0)
            throw new FolderError(
              `NOCA did not confirm the stop of task ${id}.${nocaSaid(result.stderr)} Call open_computer_status to check.`,
            );
          live.delete(id);
          return `NOCA was told to stop task ${id}.`;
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

const NOCA_VERSION = /\bnoca\s+v?(\d+(?:\.\d+){1,3})/i;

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
  private readonly said = new Map<string, LastSaid>();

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
