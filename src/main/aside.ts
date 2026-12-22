import { execFile, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  ASIDE_AGENT_NAME,
  type AsideSettings,
  type AsideStatus,
} from "../shared/aside";
import { argumentText, type McpGate, parseArguments } from "./connections";
import { FolderError } from "./folders";
import {
  cleanTools,
  MAX_PAGES,
  MAX_RESULT_CHARS,
  MAX_TOOLS,
  McpError,
  type McpTool,
  PROTOCOL_VERSIONS,
  plain,
  resultText,
} from "./mcp";
import type { ToolAnnotations, ToolSpec } from "./models";
import { type SeenKind, whyAfter } from "./seen";
import type { PlannedCall } from "./tools";

/**
 * Aside, the person's own agentic browser, as a set of tools. The app starts
 * `aside mcp` on this computer and talks to it over its standard input and
 * output (JSON-RPC 2.0, one message a line). Nothing goes over the network
 * from here; what Aside does with it is Aside's.
 *
 * The rule, in one place. Two of Aside's tools only read: `browser_profiles`
 * lists the browser's profiles and `memory_search` reads Aside's own notes.
 * They run on their own, except once the answer has read outside text, when
 * they ask, because their arguments can carry it out. `exec` (Aside's agent
 * acting on the person's logged-in sites) and `repl` (code run in the real
 * browser, with its cookies) ask every time, with every argument on the card
 * and no way to remember. Any other tool Aside may offer later asks every
 * time too.
 */

/** The tools that only read, and run without a card. */
export const ASIDE_READS: ReadonlySet<string> = new Set([
  "browser_profiles",
  "memory_search",
]);

/** The tools that act in the person's browser, and ask every time. */
export const ASIDE_ACTS: ReadonlySet<string> = new Set(["exec", "repl"]);

/** The prefix of every Aside tool's name, as the model sees it. */
export const ASIDE_PREFIX = "aside_";

/** What the assistant's instructions call it. */
export const ASIDE_LABEL = "Aside browser";

const MAX_NAME = 64;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** For starting up and listing tools. */
const DEADLINE_MS = 30_000;
/**
 * For one call. `repl` stops itself at 120 seconds; Aside's agent may work
 * for longer on a task. The person's Stop ends it at any time.
 */
const CALL_DEADLINE_MS = 10 * 60_000;
const MAX_LINE_BYTES = 2 * 1024 * 1024;

/** What the app needs of a started program. Node's own child process fits. */
export interface ChildLike {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/** Starts a program with no shell. Tests pass a fake one. */
export type SpawnLike = (command: string, args: string[]) => ChildLike;

const realSpawn: SpawnLike = (command, args) =>
  spawn(command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
  });

export interface StdioOptions {
  command: string;
  args: string[];
  spawnImpl?: SpawnLike;
  signal?: AbortSignal;
  appVersion?: string;
  /** For tests. */
  deadlineMs?: number;
  callDeadlineMs?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * A small MCP client for a server started on this computer. Everything the
 * server sends is outside text: checked for its shape, cut to a size, never
 * trusted. The program is stopped when the client is closed or the answer
 * is stopped.
 */
export class StdioMcpClient {
  private child: ChildLike | undefined;
  private ready: Promise<void> | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";
  private closed = false;

  constructor(private readonly options: StdioOptions) {
    options.signal?.addEventListener("abort", () => this.close(), {
      once: true,
    });
  }

  async listTools(): Promise<McpTool[]> {
    await this.connect();
    const all: McpTool[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await this.request(
        "tools/list",
        cursor ? { cursor } : undefined,
      );
      const body = (result ?? {}) as { tools?: unknown; nextCursor?: unknown };
      for (const tool of cleanTools(body.tools)) {
        if (all.length >= MAX_TOOLS) break;
        if (seen.has(tool.name)) continue;
        seen.add(tool.name);
        all.push(tool);
      }
      const next =
        typeof body.nextCursor === "string" && body.nextCursor.length <= 1000
          ? body.nextCursor
          : undefined;
      if (!next || next === cursor || all.length >= MAX_TOOLS) break;
      cursor = next;
    }
    return all;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.connect();
    const result = await this.request(
      "tools/call",
      { name, arguments: args },
      this.options.callDeadlineMs ?? CALL_DEADLINE_MS,
    );
    const body = (result ?? {}) as { content?: unknown; isError?: unknown };
    const text = resultText(body.content).slice(0, MAX_RESULT_CHARS);
    if (body.isError === true) {
      throw new McpError(
        text ? `Aside reported a problem: ${text}` : "That did not work.",
      );
    }
    return text || "(it returned nothing)";
  }

  /** Stops the program. Safe to call more than once. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(
      new McpError(this.options.signal?.aborted ? "Stopped." : "Aside closed."),
    );
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // Already gone.
    }
    child.kill("SIGTERM");
  }

  private connect(): Promise<void> {
    if (this.closed) return Promise.reject(new McpError("Aside closed."));
    this.ready ??= this.initialize().catch((error) => {
      this.close();
      throw error;
    });
    return this.ready;
  }

  private start(): void {
    const spawnImpl = this.options.spawnImpl ?? realSpawn;
    let child: ChildLike;
    try {
      child = spawnImpl(this.options.command, this.options.args);
    } catch {
      throw new McpError("The Aside program could not be started.");
    }
    this.child = child;
    child.stdout.setEncoding?.("utf8");
    child.stdout.on("data", (chunk: string | Buffer) =>
      this.onData(typeof chunk === "string" ? chunk : chunk.toString("utf8")),
    );
    // What Aside writes to its error output is not read: it is drained so
    // the program never waits on a full pipe.
    child.stderr.on("data", () => undefined);
    child.on("error", () => {
      this.failAll(new McpError("The Aside program could not be started."));
    });
    child.on("exit", () => {
      this.child = undefined;
      this.failAll(new McpError("Aside stopped before it answered."));
    });
  }

  private async initialize(): Promise<void> {
    this.start();
    const reply = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: {
        name: "OpenStellarFirm",
        version: this.options.appVersion ?? "0.0.0",
      },
    });
    const agreed = (reply as { protocolVersion?: unknown } | undefined)
      ?.protocolVersion;
    if (
      typeof agreed !== "string" ||
      !(PROTOCOL_VERSIONS as readonly string[]).includes(agreed)
    ) {
      throw new McpError("Aside did not answer the way this app expects.");
    }
    this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  private write(message: object): void {
    const child = this.child;
    if (!child) throw new McpError("Aside is not running.");
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private request(
    method: string,
    params?: object,
    deadlineMs = this.options.deadlineMs ?? DEADLINE_MS,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new McpError("Aside closed."));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError("Aside did not answer in time."));
      }, deadlineMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({
          jsonrpc: "2.0",
          id,
          method,
          ...(params ? { params } : {}),
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          error instanceof McpError
            ? error
            : new McpError("Aside is not running."),
        );
      }
    });
  }

  private failAll(error: Error): void {
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      this.pending.delete(id);
      waiting.reject(error);
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE_BYTES && !this.buffer.includes("\n")) {
      this.buffer = "";
      this.failAll(new McpError("Aside sent more than this app will read."));
      this.close();
      return;
    }
    let end = this.buffer.indexOf("\n");
    while (end >= 0) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (line) this.onLine(line);
      end = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const { id, method, result, error } = message as {
      id?: unknown;
      method?: unknown;
      result?: unknown;
      error?: unknown;
    };
    // A request from the server: a ping is answered, anything else refused.
    if (typeof method === "string") {
      if (typeof id !== "number" && typeof id !== "string") return;
      const answer =
        method === "ping"
          ? { jsonrpc: "2.0", id, result: {} }
          : {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: "Not supported." },
            };
      try {
        this.write(answer);
      } catch {
        // Gone.
      }
      return;
    }
    if (typeof id !== "number") return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    if (error !== undefined) {
      const text =
        typeof error === "object" && error !== null
          ? plain((error as { message?: unknown }).message, 200)
          : "";
      waiting.reject(
        new McpError(
          text
            ? `Aside answered with an error: ${text}`
            : "Aside answered with an error.",
        ),
      );
      return;
    }
    waiting.resolve(result);
  }
}

/** Runs one Aside tool. The service supplies the real one. */
export type AsideCall = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<string>;

function takesAgent(tool: McpTool): boolean {
  const properties = (tool.inputSchema as { properties?: unknown }).properties;
  return (
    typeof properties === "object" &&
    properties !== null &&
    "agent" in properties
  );
}

/**
 * Aside lists no hints, so they follow the rule here: the two reads only
 * read; anything else may change things on the person's sites.
 */
export function asideAnnotations(tool: string): ToolAnnotations {
  return ASIDE_READS.has(tool)
    ? {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      }
    : {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      };
}

function actWhy(tool: string): string {
  if (tool === "exec")
    return "Aside's browser agent would act on your logged-in sites as you. It asks every time.";
  if (tool === "repl")
    return "This runs code in your real browser, with your cookies and logins, for up to 120 seconds. It asks every time.";
  return "Aside does not say this tool only reads. It asks every time.";
}

/**
 * The tools Aside offers, named `aside_<tool>`, behind the rule above. The
 * same shape as a connection's gate, so the agent treats both alike.
 */
export function buildAsideGate(
  tools: McpTool[],
  call: AsideCall,
): McpGate | undefined {
  const byName = new Map<string, McpTool>();
  const specs: ToolSpec[] = [];
  for (const tool of tools) {
    const name = `${ASIDE_PREFIX}${tool.name}`;
    if (name.length > MAX_NAME || !TOOL_NAME.test(name) || byName.has(name))
      continue;
    byName.set(name, tool);
    const asks = !ASIDE_READS.has(tool.name);
    specs.push({
      name,
      description:
        `[${ASIDE_LABEL}] ${tool.description}${asks ? " The person approves each call." : ""}`.trim(),
      parameters: tool.inputSchema,
      annotations: asideAnnotations(tool.name),
    });
  }
  if (specs.length === 0) return undefined;

  return {
    specs,
    owns: (name) => byName.has(name),
    plan(name, rawArguments, seenSoFar): PlannedCall {
      const after: SeenKind | false = seenSoFar === true ? "files" : seenSoFar;
      const tool = byName.get(name);
      if (!tool) throw new FolderError("That tool is not available here.");
      const args = parseArguments(rawArguments);
      const acts = !ASIDE_READS.has(tool.name);
      // Aside shows the person which app is acting. The app names itself
      // here, whatever the model wrote, so it can never pass as another.
      if (acts && takesAgent(tool)) args.agent = ASIDE_AGENT_NAME;
      const planned: PlannedCall = {
        label: `Used ${tool.name} in ${ASIDE_LABEL}`,
        doing: `Asking ${ASIDE_LABEL} (${tool.name})`,
        run: async () => {
          try {
            const text = await call(tool.name, args);
            return `From ${ASIDE_LABEL} (${tool.name}):\n${text}`;
          } catch (error) {
            throw error instanceof FolderError
              ? error
              : new FolderError(
                  error instanceof McpError
                    ? error.message
                    : "That did not work.",
                );
          }
        },
      };
      const card = () => ({
        title: `Use ${tool.name} in ${ASIDE_LABEL}`,
        detail: [`Tool: ${tool.name}`, "Arguments:", argumentText(args)].join(
          "\n",
        ),
      });
      if (acts) {
        // No `remember`: the card never offers Always allow.
        return { ...planned, ask: { ...card(), why: actWhy(tool.name) } };
      }
      if (!after) return planned;
      return {
        ...planned,
        ask: {
          ...card(),
          why: `${whyAfter(after)}, and these arguments can carry text out. Check they hold nothing private.`,
        },
      };
    },
    // Nothing of Aside's is ever remembered.
    remember() {},
  };
}

/** One gate made of several, so the agent sees a single set of tools. */
export function joinGates(
  ...gates: (McpGate | undefined)[]
): McpGate | undefined {
  const present = gates.filter((g): g is McpGate => g !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const taken = new Set<string>();
  const specs: ToolSpec[] = [];
  for (const gate of present) {
    for (const spec of gate.specs) {
      if (taken.has(spec.name)) continue;
      taken.add(spec.name);
      specs.push(spec);
    }
  }
  const ownerOf = (name: string) => present.find((g) => g.owns(name));
  return {
    specs,
    owns: (name) => ownerOf(name) !== undefined,
    plan(name, rawArguments, seenSoFar) {
      const gate = ownerOf(name);
      if (!gate) throw new FolderError("That tool is not available here.");
      return gate.plan(name, rawArguments, seenSoFar);
    },
    remember(connectionId, tool) {
      for (const gate of present) gate.remember(connectionId, tool);
    },
  };
}

/** How one command is run. Aside's commands need none of it. */
export interface RunOptions {
  timeoutMs?: number;
  /** Kills the command when aborted. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/** Runs a short command with no shell. Tests pass a fake one. */
export type RunCommand = (
  file: string,
  args: string[],
  options?: RunOptions,
) => Promise<{ code: number | null; stdout: string; stderr?: string }>;

const realRun: RunCommand = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        const code =
          error && typeof (error as { code?: unknown }).code === "number"
            ? ((error as { code: number }).code as number)
            : error
              ? null
              : 0;
        resolve({ code, stdout: String(stdout ?? "") });
      },
    );
  });

export function realIsProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface FindDeps {
  isProgram(path: string): boolean;
  /** The PATH to look along. A Mac app started from the Dock gets a short one. */
  pathEnv: string;
  home: string;
}

/**
 * Where a program is. A path the person set is used as it is, or not at all.
 * Otherwise the PATH is looked along, then the places installers and
 * Homebrew use.
 */
export function findProgram(
  name: string,
  cliPath: string | undefined,
  deps: FindDeps,
): string | undefined {
  if (cliPath) return deps.isProgram(cliPath) ? cliPath : undefined;
  const dirs = [
    ...deps.pathEnv.split(delimiter).filter((d) => d.startsWith("/")),
    join(deps.home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (deps.isProgram(candidate)) return candidate;
  }
  return undefined;
}

/** Where the `aside` program is. */
export function findAside(
  cliPath: string | undefined,
  deps: FindDeps,
): string | undefined {
  return findProgram("aside", cliPath, deps);
}

const VERSION = /^\s*v?(\d+(?:\.\d+){1,4})\b/;

/** Whether `aside account list --json` shows an account that is signed in. */
export function signedIn(stdout: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return false;
  }
  const accounts = (parsed as { accounts?: unknown } | null)?.accounts;
  if (!Array.isArray(accounts)) return false;
  return accounts.some(
    (a) =>
      typeof a === "object" &&
      a !== null &&
      (a as { hasSession?: unknown }).hasSession === true,
  );
}

const NOT_FOUND =
  "The Aside command line program was not found on this computer. Install it from Aside's developer page, then check again.";

/**
 * Asks the `aside` program at a path for its version and whether it is
 * signed in. Never installs or signs in anything; reads no account details
 * beyond whether one has a session.
 */
export async function detectAside(
  path: string | undefined,
  run: RunCommand,
): Promise<AsideStatus> {
  if (!path) return { state: "missing", message: NOT_FOUND };
  const version = await run(path, ["--version"]);
  const found = version.code === 0 ? VERSION.exec(version.stdout) : null;
  if (!found)
    return {
      state: "failed",
      message:
        "The Aside program did not answer as expected. Check the path, or update Aside.",
    };
  const accounts = await run(path, ["account", "list", "--json"]);
  if (accounts.code !== 0 || !signedIn(accounts.stdout))
    return {
      state: "signed-out",
      version: found[1],
      message:
        "Aside is installed but not signed in. Open Aside and sign in, then check again.",
    };
  return {
    state: "ready",
    version: found[1],
    message: `Aside ${found[1]} is installed and signed in.`,
  };
}

export interface AsideDeps {
  settings(): AsideSettings | undefined;
  appVersion?: string;
  run?: RunCommand;
  spawnImpl?: SpawnLike;
  find?: FindDeps;
}

/** What one answer gets: the gate, and a way to stop Aside afterwards. */
export interface AsideForAnswer {
  gate?: McpGate;
  close(): void;
}

/**
 * Finding Aside, listing its tools once, and starting it for an answer that
 * calls one. What was found is kept until the settings change or the person
 * checks again.
 */
export class AsideService {
  private found:
    | { path: string; tools: McpTool[]; status: AsideStatus }
    | { path?: undefined; tools?: undefined; status: AsideStatus }
    | undefined;

  constructor(private readonly deps: AsideDeps) {}

  /** Forgets what was found, after a change in Settings. */
  forget(): void {
    this.found = undefined;
  }

  async status(again = false): Promise<AsideStatus> {
    const settings = this.deps.settings();
    if (!settings?.on) {
      this.found = undefined;
      return {
        state: "off",
        message: "Aside is off. Turn it on to let assistants use it.",
      };
    }
    if (this.found && !again) return this.found.status;
    const find = this.deps.find ?? {
      isProgram: realIsProgram,
      pathEnv: process.env.PATH ?? "",
      home: homedir(),
    };
    const path = findAside(settings.cliPath, find);
    if (!path && settings.cliPath) {
      this.found = {
        status: {
          state: "missing",
          message:
            "There is no aside program at the path you set. Copy the path from Aside's Settings, Developers.",
        },
      };
      return this.found.status;
    }
    const status = await detectAside(path, this.deps.run ?? realRun);
    if (status.state !== "ready" || !path) {
      this.found = { status };
      return status;
    }
    const client = this.client(path);
    try {
      const tools = await client.listTools();
      const ready: AsideStatus = { ...status, tools: tools.map((t) => t.name) };
      this.found = { path, tools, status: ready };
      return ready;
    } catch (error) {
      const failed: AsideStatus = {
        state: "failed",
        ...(status.version ? { version: status.version } : {}),
        message:
          error instanceof McpError
            ? `Aside is installed, but its tools could not be listed: ${error.message}`
            : "Aside is installed, but its tools could not be listed.",
      };
      this.found = { status: failed };
      return failed;
    } finally {
      client.close();
    }
  }

  /**
   * The gate for one answer, when Aside is on and ready. Aside is started
   * only when the answer first calls one of its tools, and stopped by
   * `close` or the person's Stop.
   */
  async forAnswer(signal: AbortSignal): Promise<AsideForAnswer> {
    if (!this.deps.settings()?.on) return { close: () => {} };
    let status: AsideStatus;
    try {
      status = await this.status();
    } catch {
      return { close: () => {} };
    }
    const found = this.found;
    if (status.state !== "ready" || !found?.path) return { close: () => {} };
    const path = found.path;
    let client: StdioMcpClient | undefined;
    const gate = buildAsideGate(found.tools, (tool, args) => {
      client ??= this.client(path, signal);
      return client.callTool(tool, args);
    });
    return {
      ...(gate ? { gate } : {}),
      close: () => client?.close(),
    };
  }

  private client(path: string, signal?: AbortSignal): StdioMcpClient {
    return new StdioMcpClient({
      command: path,
      args: ["mcp"],
      ...(this.deps.spawnImpl ? { spawnImpl: this.deps.spawnImpl } : {}),
      ...(signal ? { signal } : {}),
      ...(this.deps.appVersion ? { appVersion: this.deps.appVersion } : {}),
    });
  }
}
