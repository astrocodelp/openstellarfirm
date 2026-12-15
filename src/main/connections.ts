import {
  type CatalogEntry,
  catalogEntry,
  catalogIdOf,
  catalogPreset,
  type KeyStyle,
  connectionPresetOf as presetOf,
  serviceLabel,
} from "../shared/connection-catalog";
import { checkEndpoint } from "../shared/endpoint";
import type {
  Assistant,
  CatalogInput,
  ComposioInput,
  Connection,
  ConnectionInput,
  ConnectionPreset,
  ConnectionTool,
} from "../shared/types";
import { fitsCard } from "../shared/visible-text";
import { FolderError } from "./folders";
import { COMPOSIO_MCP_URL, McpClient, McpError, plain } from "./mcp";
import type { ToolAnnotations, ToolSpec } from "./models";
import { keyRef, type Secrets } from "./secrets";
import { type SeenKind, whyAfter } from "./seen";
import {
  DUPLICATE_NAME,
  nameTaken,
  type Store,
  type StoredConnection,
  type StoredTool,
} from "./store";
import type { PlannedCall } from "./tools";

/**
 * Connections to remote servers: the gate that decides which of their tool
 * calls ask the person, and the service that checks and saves a connection.
 *
 * The rule, in one place. Every call asks, with the connection, the tool and
 * all of the arguments on the card. Only a tool marked as a read can be
 * allowed for good, and even then it asks again once the answer has read
 * anything from outside (the person's folders, the screen, mail, a
 * connection's answer, another assistant, a web page or its own computer),
 * because arguments can carry text out. Every other tool asks every time,
 * with no way to remember it.
 */

const MAX_ARGUMENT_CHARS = 100_000;
const MAX_NAME = 64;

/** Said when the arguments are too long to show whole on a card. */
export const TOO_LONG_FOR_CARD =
  "These arguments are too long to show in full for the person's Approve, so the call was not made. Send less in one call.";

function field(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max)
    throw new Error("That is not allowed.");
  return value;
}

/**
 * What the page may send for a connection: these four text fields and nothing
 * else. Anything extra (tools, a read mark, a key's place) is left out here.
 */
export function connectionInput(input: unknown): ConnectionInput {
  const raw = (input ?? {}) as Record<string, unknown>;
  return {
    ...(typeof raw.id === "string" ? { id: field(raw.id, 100) } : {}),
    name: field(raw.name ?? "", 200),
    baseUrl: field(raw.baseUrl ?? "", 2000),
    ...(typeof raw.apiKey === "string"
      ? { apiKey: field(raw.apiKey, 4096) }
      : {}),
  };
}

/** What the page may send for a Composio connection: a name and a key. */
export function composioInput(input: unknown): ComposioInput {
  const raw = (input ?? {}) as Record<string, unknown>;
  return {
    ...(typeof raw.id === "string" ? { id: field(raw.id, 100) } : {}),
    name: field(raw.name ?? "", 200),
    ...(typeof raw.apiKey === "string"
      ? { apiKey: field(raw.apiKey, 4096) }
      : {}),
  };
}

/**
 * What the page may send for a catalog service: which one, a name and a key.
 * The address and the header are never read from the page.
 */
export function catalogInput(input: unknown): CatalogInput {
  const raw = (input ?? {}) as Record<string, unknown>;
  return {
    catalogId: field(raw.catalogId ?? "", 100),
    ...(typeof raw.id === "string" ? { id: field(raw.id, 100) } : {}),
    name: field(raw.name ?? "", 200),
    ...(typeof raw.apiKey === "string"
      ? { apiKey: field(raw.apiKey, 4096) }
      : {}),
  };
}

export { presetOf };

/** The address and the way a key travels, decided here from the preset. */
export function pinnedFor(
  preset: ConnectionPreset,
  baseUrl: string,
): { baseUrl: string; keyStyle: KeyStyle | "composio" } {
  if (preset === "composio")
    return { baseUrl: COMPOSIO_MCP_URL, keyStyle: "composio" };
  const entry = catalogEntry(catalogIdOf(preset));
  if (entry) return { baseUrl: entry.url, keyStyle: entry.keyStyle };
  return { baseUrl, keyStyle: "bearer" };
}

/** Runs one call on a connection. The main process supplies the real one. */
export type CallTool = (
  connection: StoredConnection,
  tool: string,
  args: Record<string, unknown>,
) => Promise<string>;

/** What the agent needs from an assistant's connections in one answer. */
export interface McpGate {
  specs: ToolSpec[];
  owns(name: string): boolean;
  /**
   * Throws a plain sentence when the call cannot be made at all. `seenSoFar`
   * is what the answer has read from outside (true stands for "files").
   */
  plan(
    name: string,
    rawArguments: string,
    seenSoFar: SeenKind | boolean,
  ): PlannedCall;
  /** Remembers a read for good, when it is one. */
  remember(connectionId: string, tool: string): void;
}

export type GateAssistant = Pick<Assistant, "connections" | "connectionTools">;

interface Entry {
  connection: StoredConnection;
  tool: StoredTool;
}

export function parseArguments(raw: string): Record<string, unknown> {
  if (raw.length > MAX_ARGUMENT_CHARS)
    throw new FolderError("The tool call was too large.");
  try {
    const value: unknown = JSON.parse(raw || "{}");
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Falls through to the same sentence.
  }
  throw new FolderError("The tool call was not written correctly. Try again.");
}

/**
 * All of the arguments, pretty-printed as JSON, for the card: nothing is cut
 * and nothing nested is folded away, so a long body or a later action in a
 * list is shown as plainly as the first. Strings stay in quotes, so a value
 * cannot pass itself off as another line of the card. Arguments too long to
 * show whole throw `TOO_LONG_FOR_CARD` instead of being shown cut.
 */
export function argumentText(args: Record<string, unknown>): string {
  if (Object.keys(args).length === 0) return "(no arguments)";
  const text = JSON.stringify(args, null, 2);
  if (!fitsCard(text)) throw new FolderError(TOO_LONG_FOR_CARD);
  return text;
}

/**
 * The server's own boolean hints where it gave them, else cautious ones. A
 * tool this app treats as read only (see `isReadOnly`) is never destructive.
 */
export function annotationsOf(tool: StoredTool): ToolAnnotations {
  const h = tool.hints ?? {};
  const readOnlyHint = tool.readOnly;
  return {
    readOnlyHint,
    destructiveHint: readOnlyHint ? false : (h.destructiveHint ?? true),
    idempotentHint: h.idempotentHint ?? false,
    openWorldHint: h.openWorldHint ?? true,
  };
}

/**
 * Builds the tools an assistant is offered from its connections, named
 * `c<N>_<tool>` where N is the connection's place in the assistant's own list.
 * The model never names a connection: the mapping is kept here.
 */
export function buildGate(
  assistant: GateAssistant,
  saved: StoredConnection[],
  call: CallTool,
  persist: (connectionId: string, tool: string) => void,
): McpGate | undefined {
  const byName = new Map<string, Entry>();
  const specs: ToolSpec[] = [];
  const mine = assistant.connections
    .map((id) => saved.find((c) => c.id === id))
    .filter((c): c is StoredConnection => c !== undefined);
  // Two accounts of one service: the model is told which account is which.
  const sameService = (c: StoredConnection) =>
    mine.filter(
      (o) =>
        pinnedFor(presetOf(o), o.baseUrl).baseUrl ===
        pinnedFor(presetOf(c), c.baseUrl).baseUrl,
    ).length > 1;
  assistant.connections.forEach((id, index) => {
    const connection = saved.find((c) => c.id === id);
    if (!connection) return;
    const label = sameService(connection)
      ? `${connection.name}, a ${serviceLabel(connection)} account`
      : connection.name;
    for (const tool of connection.tools) {
      const name = `c${index + 1}_${tool.name}`;
      if (name.length > MAX_NAME || byName.has(name)) continue;
      byName.set(name, { connection, tool });
      specs.push({
        name,
        description: `[${label}] ${tool.description}`.trim(),
        parameters: tool.inputSchema,
        annotations: annotationsOf(tool),
      });
    }
  });
  if (specs.length === 0) return undefined;

  /** Live, so a read allowed mid-answer counts at once. */
  const allowed = new Set(assistant.connectionTools);

  return {
    specs,
    owns: (name) => byName.has(name),
    plan(name, rawArguments, seenSoFar) {
      const after: SeenKind | false = seenSoFar === true ? "files" : seenSoFar;
      const entry = byName.get(name);
      if (!entry) throw new FolderError("That tool is not available here.");
      const { connection, tool } = entry;
      const args = parseArguments(rawArguments);
      const key = `${connection.id}:${tool.name}`;
      const planned: PlannedCall = {
        label: `Used ${tool.name} on ${connection.name}`,
        doing: `Asking ${connection.name} (${tool.name})`,
        run: async () => {
          try {
            const text = await call(connection, tool.name, args);
            return `From the connection “${connection.name}”:\n${text}`;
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
      // Built only for a call that asks, so a read that runs on its own is
      // never turned down for being long.
      const card = () => ({
        title: `Use ${tool.name} on ${connection.name}`,
        detail: [
          `Connection: ${connection.name}`,
          `Tool: ${tool.name}`,
          "Arguments:",
          argumentText(args),
        ].join("\n"),
      });
      if (!tool.readOnly) {
        return {
          ...planned,
          ask: {
            ...card(),
            why: "This tool may change things on the connection, or the connection does not say it only reads. It asks every time.",
          },
        };
      }
      if (allowed.has(key)) {
        if (!after) return planned;
        return {
          ...planned,
          ask: {
            ...card(),
            why:
              after === "computer" || after === "web"
                ? `${whyAfter(after)}. These arguments can carry text out, so check they hold nothing private.`
                : `${whyAfter(after)}, and these arguments can carry text out. Check they hold nothing private.`,
          },
        };
      }
      return {
        ...planned,
        ask: {
          ...card(),
          why: "This assistant has not used this read before.",
          remember: { connectionId: connection.id, tool: tool.name },
        },
      };
    },
    remember(connectionId, toolName) {
      const found = [...byName.values()].find(
        (e) => e.connection.id === connectionId && e.tool.name === toolName,
      );
      // Only a tool marked as a read is ever remembered.
      if (!found?.tool.readOnly) return;
      allowed.add(`${connectionId}:${toolName}`);
      persist(connectionId, toolName);
    },
  };
}

/** What the page may see of a saved connection: never a schema, never a key. */
export function showConnection(
  connection: StoredConnection,
  hasKey: boolean,
): Connection {
  return {
    id: connection.id,
    name: connection.name,
    preset: presetOf(connection),
    baseUrl: connection.baseUrl,
    hasKey,
    tools: connection.tools.map(showTool),
    checkedAt: connection.checkedAt,
  };
}

function showTool(tool: StoredTool): ConnectionTool {
  return {
    name: tool.name,
    description: tool.description,
    readOnly: tool.readOnly,
  };
}

export interface ServiceDeps {
  store: Store;
  secrets: Secrets;
  appVersion?: string;
  fetchImpl?: typeof fetch;
}

/** Checking, saving and removing connections, and making calls on them. */
export class ConnectionService {
  constructor(private readonly deps: ServiceDeps) {}

  private client(
    baseUrl: string,
    apiKey: string | undefined,
    preset: ConnectionPreset,
    signal?: AbortSignal,
  ): McpClient {
    // A preset has one address and one header, whatever is saved.
    const pinned = pinnedFor(preset, baseUrl);
    return new McpClient({
      baseUrl: pinned.baseUrl,
      keyStyle: pinned.keyStyle,
      ...(apiKey ? { apiKey } : {}),
      ...(signal ? { signal } : {}),
      ...(this.deps.appVersion ? { appVersion: this.deps.appVersion } : {}),
      ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
    });
  }

  /**
   * The key to use. One typed now is used as it is. A saved key is used only
   * for the address it was saved with, so a changed address never gets it.
   */
  private async keyFor(
    input: ConnectionInput,
    baseUrl: string,
  ): Promise<string | undefined> {
    const typed = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    if (typed) return typed;
    const before = input.id
      ? this.deps.store.connections().find((c) => c.id === input.id)
      : undefined;
    if (!before || before.baseUrl !== baseUrl) return undefined;
    return this.deps.secrets.get(keyRef(before));
  }

  /**
   * A saved connection keeps the preset it was made with. The way in decides
   * it only for a new one, and an edit can never switch it.
   */
  private presetFor(
    input: { id?: string },
    entry: ConnectionPreset,
  ): ConnectionPreset {
    const before = input.id
      ? this.deps.store.connections().find((c) => c.id === input.id)
      : undefined;
    if (before && presetOf(before) !== entry)
      throw new Error("That connection was added another way. Edit it there.");
    return entry;
  }

  private async look(
    input: ConnectionInput,
    preset: ConnectionPreset,
  ): Promise<{
    baseUrl: string;
    key: string | undefined;
    tools: StoredTool[];
  }> {
    const typedUrl = typeof input.baseUrl === "string" ? input.baseUrl : "";
    const baseUrl =
      preset === "custom"
        ? checkEndpoint(typedUrl)
        : pinnedFor(preset, typedUrl).baseUrl;
    const key = await this.keyFor(input, baseUrl);
    if (preset === "composio" && !key)
      throw new Error(
        "Composio needs your key. Copy it from your Composio account.",
      );
    if (preset !== "custom" && preset !== "composio" && !key)
      throw new Error(
        "This service needs your key. Make one there and paste it.",
      );
    const found = await this.client(baseUrl, key, preset).listTools();
    return {
      baseUrl,
      key,
      tools: found.map((t) => ({
        name: t.name,
        description: t.description,
        readOnly: t.readOnly,
        inputSchema: t.inputSchema,
        hints: t.hints,
      })),
    };
  }

  /** Connects and lists the tools. Saves nothing. */
  async check(
    input: ConnectionInput,
    entry: ConnectionPreset = "custom",
  ): Promise<ConnectionTool[]> {
    const preset = this.presetFor(input, entry);
    return (await this.look(input, preset)).tools.map(showTool);
  }

  /** The Composio way in: the address is fixed here, the page gives none. */
  checkComposio(input: ComposioInput): Promise<ConnectionTool[]> {
    return this.check({ ...input, baseUrl: COMPOSIO_MCP_URL }, "composio");
  }

  /** A catalog service: the address and header are fixed by its entry. */
  private catalog(input: CatalogInput): {
    entry: CatalogEntry;
    connection: ConnectionInput;
    preset: ConnectionPreset;
  } {
    const entry = catalogEntry(input.catalogId);
    if (!entry) throw new Error("That service is not in the list.");
    return {
      entry,
      preset: catalogPreset(entry.id),
      connection: {
        ...(input.id ? { id: input.id } : {}),
        name: input.name,
        baseUrl: entry.url,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      },
    };
  }

  async checkCatalog(input: CatalogInput): Promise<ConnectionTool[]> {
    const { connection, preset } = this.catalog(input);
    return this.check(connection, preset);
  }

  async saveCatalog(input: CatalogInput): Promise<Connection> {
    const { connection, preset } = this.catalog(input);
    return this.save(connection, preset);
  }

  saveComposio(input: ComposioInput): Promise<Connection> {
    return this.save({ ...input, baseUrl: COMPOSIO_MCP_URL }, "composio");
  }

  async save(
    input: ConnectionInput,
    entry: ConnectionPreset = "custom",
  ): Promise<Connection> {
    const preset = this.presetFor(input, entry);
    const name = plain(input.name, 40);
    if (!name) throw new Error("Give the connection a name.");
    const typed = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    const before = input.id
      ? this.deps.store.connections().find((c) => c.id === input.id)
      : undefined;
    if (nameTaken(this.deps.store.connections(), name, before?.id))
      throw new Error(DUPLICATE_NAME);
    // The tools are read from the server now: nothing the page sends is kept.
    const { baseUrl, tools } = await this.look(input, preset);
    const saved = await this.deps.secrets.commit(
      before,
      () => this.deps.store.connections().find((c) => c.id === before?.id),
      typed || (before?.baseUrl === baseUrl ? undefined : null),
      (ref) =>
        this.deps.store.saveConnection(
          {
            ...(before ? { id: before.id } : {}),
            name,
            baseUrl,
            preset,
            tools,
          },
          ref,
        ),
    );
    return showConnection(saved, this.deps.secrets.has(keyRef(saved)));
  }

  remove(id: string): void {
    const entry = this.deps.store.connections().find((item) => item.id === id);
    this.deps.store.removeConnection(id);
    if (entry) this.deps.secrets.remove(keyRef(entry));
  }

  /** The tools of the page's list, with whether each one has a key saved. */
  list(): Connection[] {
    return this.deps.store
      .connections()
      .map((c) => showConnection(c, this.deps.secrets.has(keyRef(c))));
  }

  /**
   * The gate for one answer. Each connection gets one client for the answer,
   * made when it is first called, with the key read then and held only here.
   */
  gateFor(assistant: Assistant, signal: AbortSignal): McpGate | undefined {
    const clients = new Map<string, McpClient>();
    const call: CallTool = async (connection, tool, args) => {
      let client = clients.get(connection.id);
      if (!client) {
        client = this.client(
          connection.baseUrl,
          await this.deps.secrets.get(keyRef(connection)),
          presetOf(connection),
          signal,
        );
        clients.set(connection.id, client);
      }
      return client.callTool(tool, args);
    };
    return buildGate(
      assistant,
      this.deps.store.connections(),
      call,
      (id, tool) => {
        this.deps.store.allowTool(assistant.id, id, tool);
      },
    );
  }
}
