import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  ASIDE_AGENT_NAME,
  asidePatch,
  checkAsidePath,
  cleanAsideSettings,
} from "../shared/aside";
import { linkUrl } from "../shared/links";
import { runAgent } from "./agent";
import {
  AsideService,
  buildAsideGate,
  type ChildLike,
  detectAside,
  findAside,
  joinGates,
  type RunCommand,
  type SpawnLike,
  StdioMcpClient,
  signedIn,
} from "./aside";
import { buildGate } from "./connections";
import { cleanTools, type McpTool } from "./mcp";
import type { ToolCall, TurnEvent, WireMessage } from "./models";

/*
 * Offline only. The `aside mcp` server is played by a fake child process
 * whose stdin and stdout are in-memory streams: the real `aside` program is
 * never started here.
 */

const agentField = {
  description: "Which app you are. Shown to the user.",
  anyOf: [
    { type: "string", enum: ["claude-code", "other"] },
    { type: "string" },
  ],
};

/** The four tools as `aside mcp` lists them (no annotations). */
const ASIDE_TOOLS = [
  {
    name: "browser_profiles",
    description: "List browser profile IDs, labels, and connection status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "repl",
    description: "Run Playwright-style JavaScript in Aside Browser.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        profile_id: { type: "string" },
        agent: agentField,
        title: { type: "string" },
      },
      required: ["code"],
    },
  },
  {
    name: "memory_search",
    description: "Semantically search the Aside browser user's memory.",
    inputSchema: {
      type: "object",
      properties: { queries: { type: "array", items: { type: "string" } } },
      required: ["queries"],
    },
  },
  {
    name: "exec",
    description: "Run the browser agent on logged-in sites.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        session_id: { type: "string" },
        agent: agentField,
      },
      required: ["prompt"],
    },
  },
];

interface FakeServer {
  spawn: SpawnLike;
  started: { command: string; args: string[] }[];
  calls: { name: string; arguments: Record<string, unknown> }[];
  killed: number;
}

/** A fake `aside mcp`: answers initialize, tools/list and tools/call. */
function fakeAside(
  options: {
    protocolVersion?: string;
    answer?: (name: string, args: Record<string, unknown>) => unknown;
    silent?: boolean;
    exitOnCall?: boolean;
  } = {},
): FakeServer {
  const server: FakeServer = {
    started: [],
    calls: [],
    killed: 0,
    spawn: (command, args) => {
      server.started.push({ command, args });
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const events = new EventEmitter();
      const send = (message: object) =>
        stdout.write(`${JSON.stringify(message)}\n`);
      let buffer = "";
      stdin.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let end = buffer.indexOf("\n");
        while (end >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          end = buffer.indexOf("\n");
          const message = JSON.parse(line) as {
            id?: number;
            method: string;
            params?: { name: string; arguments: Record<string, unknown> };
          };
          if (message.id === undefined || options.silent) continue;
          if (message.method === "initialize") {
            stderr.write("aside: starting\n");
            send({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: options.protocolVersion ?? "2025-06-18",
                serverInfo: { name: "aside", version: "2.26" },
              },
            });
          } else if (message.method === "tools/list") {
            // A ping from the server first, which the client must answer.
            send({ jsonrpc: "2.0", id: "srv-1", method: "ping" });
            send({
              jsonrpc: "2.0",
              id: message.id,
              result: { tools: ASIDE_TOOLS },
            });
          } else if (message.method === "tools/call" && message.params) {
            server.calls.push(message.params);
            if (options.exitOnCall) {
              events.emit("exit", 1);
              continue;
            }
            const answer = options.answer?.(
              message.params.name,
              message.params.arguments,
            ) ?? {
              content: [{ type: "text", text: `ran ${message.params.name}` }],
            };
            // Split across two writes, as a pipe may deliver it.
            const text = `${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: answer })}\n`;
            stdout.write(text.slice(0, 7));
            stdout.write(text.slice(7));
          }
        }
      });
      const child: ChildLike = {
        stdin,
        stdout,
        stderr,
        kill: () => {
          server.killed += 1;
          return true;
        },
        on: (event: string, listener: (value: unknown) => void) =>
          events.on(event, listener),
      } as unknown as ChildLike;
      return child;
    },
  };
  return server;
}

const tools: McpTool[] = cleanTools(ASIDE_TOOLS);

describe("Aside settings", () => {
  it("takes only a full path to a program named aside", () => {
    expect(checkAsidePath(" /Users/me/.local/bin/aside ")).toBe(
      "/Users/me/.local/bin/aside",
    );
    expect(checkAsidePath("")).toBeUndefined();
    expect(checkAsidePath(undefined)).toBeUndefined();
    for (const bad of [
      "aside",
      "~/bin/aside",
      "/bin/sh",
      "/usr/bin/aside-evil",
      "/tmp/../bin/aside",
      "/tmp/a\u0007b/aside",
      42,
    ]) {
      expect(() => checkAsidePath(bad)).toThrow();
    }
  });

  it("reads as off unless turned on, and drops a bad path", () => {
    expect(cleanAsideSettings(undefined)).toBeUndefined();
    expect(cleanAsideSettings({ on: "yes" })).toBeUndefined();
    expect(cleanAsideSettings({ on: true, cliPath: "/bin/sh" })).toEqual({
      on: true,
    });
    expect(
      cleanAsideSettings({ on: false, cliPath: "/opt/homebrew/bin/aside" }),
    ).toEqual({ on: false, cliPath: "/opt/homebrew/bin/aside" });
    expect(() => asidePatch({ on: "true" })).toThrow();
    expect(() => asidePatch({ on: true, cliPath: "/bin/zsh" })).toThrow();
    expect(asidePatch({ on: true })).toEqual({ on: true });
  });

  it("links to Aside's developer docs by name", () => {
    expect(linkUrl("aside")).toBe("https://docs.aside.com/help/developers");
  });
});

describe("finding and checking the aside program", () => {
  const programs = (list: string[]) => ({
    isProgram: (path: string) => list.includes(path),
    pathEnv: "/usr/bin:relative/bin",
    home: "/Users/me",
  });

  it("uses a set path or nothing, else looks in the usual places", () => {
    expect(findAside("/x/aside", programs(["/x/aside"]))).toBe("/x/aside");
    expect(
      findAside("/x/aside", programs(["/Users/me/.local/bin/aside"])),
    ).toBeUndefined();
    expect(findAside(undefined, programs(["/Users/me/.local/bin/aside"]))).toBe(
      "/Users/me/.local/bin/aside",
    );
    expect(findAside(undefined, programs(["/usr/bin/aside"]))).toBe(
      "/usr/bin/aside",
    );
    // A relative PATH entry is never looked in.
    expect(
      findAside(undefined, programs(["relative/bin/aside"])),
    ).toBeUndefined();
  });

  it("tells signed in from signed out by a session, not by an account", () => {
    expect(
      signedIn(JSON.stringify({ accounts: [{ hasSession: false }, {}] })),
    ).toBe(false);
    expect(
      signedIn(
        JSON.stringify({
          accounts: [{ hasSession: false }, { hasSession: true }],
        }),
      ),
    ).toBe(true);
    expect(signedIn("not json")).toBe(false);
  });

  function runner(
    version: { code: number | null; stdout: string },
    accounts: { code: number | null; stdout: string },
  ) {
    const ran: string[][] = [];
    const run: RunCommand = async (file, args) => {
      ran.push([file, ...args]);
      return args[0] === "--version" ? version : accounts;
    };
    return { run, ran };
  }

  it("says how to install it when missing, and starts nothing", async () => {
    const { run, ran } = runner(
      { code: 0, stdout: "" },
      { code: 0, stdout: "" },
    );
    const status = await detectAside(undefined, run);
    expect(status.state).toBe("missing");
    expect(status.message).toContain("Install it");
    expect(ran).toEqual([]);
  });

  it("reports signed out, failed and ready", async () => {
    const out = runner(
      { code: 0, stdout: "2.26.1208.708\n" },
      { code: 0, stdout: JSON.stringify({ accounts: [] }) },
    );
    expect((await detectAside("/a/aside", out.run)).state).toBe("signed-out");
    expect(out.ran).toEqual([
      ["/a/aside", "--version"],
      ["/a/aside", "account", "list", "--json"],
    ]);
    const broken = runner({ code: 1, stdout: "" }, { code: 0, stdout: "" });
    expect((await detectAside("/a/aside", broken.run)).state).toBe("failed");
    const ready = runner(
      { code: 0, stdout: "2.26.1208.708\n" },
      { code: 0, stdout: JSON.stringify({ accounts: [{ hasSession: true }] }) },
    );
    const status = await detectAside("/a/aside", ready.run);
    expect(status).toMatchObject({ state: "ready", version: "2.26.1208.708" });
  });
});

describe("StdioMcpClient against a fake aside mcp", () => {
  it("starts `aside mcp`, lists the tools and calls one", async () => {
    const server = fakeAside();
    const client = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: server.spawn,
    });
    const listed = await client.listTools();
    expect(listed.map((t) => t.name)).toEqual([
      "browser_profiles",
      "repl",
      "memory_search",
      "exec",
    ]);
    expect(await client.callTool("browser_profiles", {})).toBe(
      "ran browser_profiles",
    );
    expect(server.started).toEqual([{ command: "/a/aside", args: ["mcp"] }]);
    client.close();
    expect(server.killed).toBe(1);
  });

  it("refuses a server that answers an unknown protocol", async () => {
    const server = fakeAside({ protocolVersion: "1999-01-01" });
    const client = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: server.spawn,
    });
    await expect(client.listTools()).rejects.toThrow(/expects/);
  });

  it("gives up on a server that never answers", async () => {
    const server = fakeAside({ silent: true });
    const client = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: server.spawn,
      deadlineMs: 50,
    });
    await expect(client.listTools()).rejects.toThrow(/in time/);
  });

  it("turns an error result and an early exit into plain errors", async () => {
    const failing = fakeAside({
      answer: () => ({
        isError: true,
        content: [{ type: "text", text: "no tab" }],
      }),
    });
    const client = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: failing.spawn,
    });
    await expect(client.callTool("repl", { code: "1" })).rejects.toThrow(
      "Aside reported a problem: no tab",
    );
    const dying = fakeAside({ exitOnCall: true });
    const other = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: dying.spawn,
    });
    await expect(other.callTool("exec", { prompt: "x" })).rejects.toThrow(
      /stopped/,
    );
  });

  it("stops the program when the answer is stopped", async () => {
    const server = fakeAside({ silent: true });
    const stop = new AbortController();
    const client = new StdioMcpClient({
      command: "/a/aside",
      args: ["mcp"],
      spawnImpl: server.spawn,
      signal: stop.signal,
    });
    const pending = client.listTools();
    stop.abort();
    await expect(pending).rejects.toThrow("Stopped.");
    expect(server.killed).toBe(1);
  });
});

describe("the Aside gate", () => {
  const callOf = (name: string, args: unknown): ToolCall => ({
    id: `id-${name}`,
    name,
    arguments: JSON.stringify(args),
  });
  function script(turns: TurnEvent[][]) {
    const seen: WireMessage[][] = [];
    let index = 0;
    return {
      seen,
      async *turn(messages: WireMessage[]): AsyncGenerator<TurnEvent> {
        seen.push([...messages]);
        for (const event of turns[index++] ?? []) yield event;
      },
    };
  }
  const quiet = {
    onText: () => {},
    onActivity: () => {},
    allowSite: () => {},
    signal: new AbortController().signal,
  };
  const bare = { folders: [] as string[], web: false, sites: [] as string[] };

  function gate() {
    const ran: { tool: string; args: Record<string, unknown> }[] = [];
    const built = buildAsideGate(tools, async (tool, args) => {
      ran.push({ tool, args });
      return `ok ${tool}`;
    });
    if (!built) throw new Error("no gate");
    return { gate: built, ran };
  }

  it("names every tool aside_<tool>", () => {
    expect(gate().gate.specs.map((s) => s.name)).toEqual([
      "aside_browser_profiles",
      "aside_repl",
      "aside_memory_search",
      "aside_exec",
    ]);
  });

  it("marks only the two reads as read only", () => {
    const hints = Object.fromEntries(
      gate().gate.specs.map((s) => [s.name, s.annotations]),
    );
    expect(hints.aside_browser_profiles?.readOnlyHint).toBe(true);
    expect(hints.aside_memory_search?.destructiveHint).toBe(false);
    expect(hints.aside_exec).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(hints.aside_repl?.readOnlyHint).toBe(false);
  });

  it("runs the two reads without a card", () => {
    const { gate: g } = gate();
    expect(g.plan("aside_browser_profiles", "{}", false).ask).toBeUndefined();
    expect(
      g.plan("aside_memory_search", '{"queries":["trip"]}', false).ask,
    ).toBeUndefined();
  });

  it("asks before a read once the answer has read outside text", () => {
    const planned = gate().gate.plan(
      "aside_memory_search",
      '{"queries":["x"]}',
      "web",
    );
    expect(planned.ask?.why).toContain("carry text out");
    expect(planned.ask?.remember).toBeUndefined();
  });

  it("asks before exec and repl every time, shows every argument, offers no Always allow", () => {
    const { gate: g } = gate();
    for (const [name, args] of [
      ["aside_exec", { prompt: "Pay my bill", agent: "claude-code" }],
      ["aside_repl", { code: "await page.goto('https://bank.example')" }],
    ] as const) {
      const planned = g.plan(name, JSON.stringify(args), false);
      expect(planned.ask).toBeDefined();
      expect(planned.ask?.remember).toBeUndefined();
      expect(planned.ask?.site).toBeUndefined();
      for (const value of Object.values(args).filter(
        (v) => v !== "claude-code",
      ))
        expect(planned.ask?.detail).toContain(
          JSON.stringify(value).slice(1, -1),
        );
      // The app names itself, whatever the model wrote.
      expect(planned.ask?.detail).toContain(`"agent": "${ASIDE_AGENT_NAME}"`);
      expect(planned.ask?.detail).not.toContain("claude-code");
    }
  });

  it("asks before a tool Aside adds later", () => {
    const extra = buildAsideGate(
      cleanTools([
        {
          name: "tabs_close",
          description: "Close tabs.",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        },
      ]),
      async () => "",
    );
    expect(extra?.plan("aside_tabs_close", "{}", false).ask).toBeDefined();
  });

  it("in a run: exec waits for Approve, a No runs nothing, and Always does not stick", async () => {
    const { gate: g, ran } = gate();
    const model = script([
      [{ type: "calls", calls: [callOf("aside_exec", { prompt: "A" })] }],
      [{ type: "calls", calls: [callOf("aside_exec", { prompt: "B" })] }],
      [{ type: "calls", calls: [callOf("aside_exec", { prompt: "C" })] }],
      [{ type: "text", text: "Done." }],
    ]);
    const decisions = ["reject", "always", "approve"] as const;
    let asks = 0;
    const result = await runAgent(bare, [], {
      ...quiet,
      mcp: g,
      turn: model.turn,
      ask: async () => decisions[asks++] ?? "reject",
    });
    expect(asks).toBe(3);
    expect(ran).toEqual([
      { tool: "exec", args: { prompt: "B", agent: ASIDE_AGENT_NAME } },
      { tool: "exec", args: { prompt: "C", agent: ASIDE_AGENT_NAME } },
    ]);
    expect(result.steps[0]).toEqual({
      label: "You said no: Use exec in Aside browser",
      ok: false,
    });
  });

  it("in a check, exec and repl are left for the person and never run", async () => {
    const { gate: g, ran } = gate();
    const model = script([
      [{ type: "calls", calls: [callOf("aside_repl", { code: "1" })] }],
      [{ type: "text", text: "Waiting." }],
    ]);
    let asked = 0;
    await runAgent(bare, [], {
      ...quiet,
      mcp: g,
      readOnly: true,
      turn: model.turn,
      ask: async () => {
        asked += 1;
        return "approve";
      },
    });
    expect(asked).toBe(0);
    expect(ran).toEqual([]);
  });

  it("joins with a connection's gate without mixing them up", () => {
    const { gate: aside } = gate();
    const connections = buildGate(
      { connections: ["n"], connectionTools: [] },
      [
        {
          id: "n",
          name: "Notes",
          baseUrl: "https://n.example.com/mcp",
          checkedAt: "2026-01-01T00:00:00.000Z",
          tools: [
            {
              name: "create_note",
              description: "",
              readOnly: false,
              inputSchema: { type: "object" },
            },
          ],
        },
      ],
      async () => "",
      () => {},
    );
    const joined = joinGates(connections, aside, undefined);
    expect(joined?.specs.map((s) => s.name)).toContain("c1_create_note");
    expect(joined?.owns("aside_exec")).toBe(true);
    expect(joined?.plan("c1_create_note", "{}", false).ask?.title).toBe(
      "Use create_note on Notes",
    );
    expect(joinGates(undefined)).toBeUndefined();
  });
});

describe("AsideService", () => {
  const ready: RunCommand = async (_file, args) =>
    args[0] === "--version"
      ? { code: 0, stdout: "2.26.1208.708\n" }
      : {
          code: 0,
          stdout: JSON.stringify({ accounts: [{ hasSession: true }] }),
        };
  const find = {
    isProgram: (p: string) => p === "/Users/me/.local/bin/aside",
    pathEnv: "",
    home: "/Users/me",
  };

  it("is off by default and starts nothing", async () => {
    const server = fakeAside();
    const service = new AsideService({
      settings: () => undefined,
      run: ready,
      spawnImpl: server.spawn,
      find,
    });
    expect((await service.status()).state).toBe("off");
    const answer = await service.forAnswer(new AbortController().signal);
    expect(answer.gate).toBeUndefined();
    expect(server.started).toEqual([]);
  });

  it("when on, lists the tools once and starts Aside only when a tool is called", async () => {
    const server = fakeAside();
    const service = new AsideService({
      settings: () => ({ on: true }),
      run: ready,
      spawnImpl: server.spawn,
      find,
    });
    const status = await service.status();
    expect(status.state).toBe("ready");
    expect(status.tools).toEqual([
      "browser_profiles",
      "repl",
      "memory_search",
      "exec",
    ]);
    // The listing client was stopped.
    expect(server.started.length).toBe(1);
    expect(server.killed).toBe(1);
    const answer = await service.forAnswer(new AbortController().signal);
    expect(server.started.length).toBe(1);
    const planned = answer.gate?.plan("aside_browser_profiles", "{}", false);
    expect(await planned?.run()).toContain("ran browser_profiles");
    expect(server.started).toEqual([
      { command: "/Users/me/.local/bin/aside", args: ["mcp"] },
      { command: "/Users/me/.local/bin/aside", args: ["mcp"] },
    ]);
    answer.close();
    expect(server.killed).toBe(2);
  });

  it("says when the set path has no program, and lends no tools", async () => {
    const service = new AsideService({
      settings: () => ({ on: true, cliPath: "/nowhere/aside" }),
      run: ready,
      spawnImpl: fakeAside().spawn,
      find,
    });
    const status = await service.status();
    expect(status.state).toBe("missing");
    expect(
      (await service.forAnswer(new AbortController().signal)).gate,
    ).toBeUndefined();
  });
});
