import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  accessibilityPatch,
  cleanAccessibility,
} from "../shared/accessibility";
import { resolveAddress } from "../shared/address";
import { asidePatch, cleanAsideSettings } from "../shared/aside";
import {
  type AssistantFile,
  cleanAssistant,
  ID,
  readAssistantFile,
  text,
} from "../shared/assistant-file";
import { presetOf } from "../shared/catalog";
import { cleanLookFor, isCheckEvery, LOOK_FOR_MAX } from "../shared/checks";
import { cleanComputer, defaultComputer } from "../shared/computer";
import { connectionPresetOf } from "../shared/connection-catalog";
import { plainLine } from "../shared/markdown";
import {
  cleanOpenComputerSettings,
  openComputerPatch,
} from "../shared/open-computer";
import {
  checkOwnSkillInput,
  MAX_OWN_SKILLS,
  newOwnSkillId,
  type OwnSkill,
  type OwnSkillInput,
  readOwnSkills,
} from "../shared/own-skills";
import {
  cleanSendKey,
  cleanTextSize,
  DEFAULT_SEND_KEY,
  DEFAULT_TEXT_SIZE,
  isSendKey,
  isTextSize,
} from "../shared/preferences";
import { cleanTheme, DEFAULT_THEME, isTheme } from "../shared/theme";
import {
  type Assistant,
  type AssistantInput,
  type AttachmentRef,
  type ChatMessage,
  type ChatStep,
  type Connection,
  type ConnectionPreset,
  type ConnectionTool,
  type MailAccount,
  type ModelSource,
  type ModelSourceInput,
  PRESET_IDS,
  type Settings,
  type Wire,
} from "../shared/types";
import { cleanVersion } from "../shared/update";
import {
  referencedIds,
  removeAllFiles,
  removeAssistantFiles,
  removeFiles,
} from "./attachments";
import type { ToolAnnotations } from "./wires/common";

/** Everything the app keeps, in plain JSON files in its own data folder. */

export type StoredSource = Omit<ModelSource, "hasKey"> & { keyRef?: string };

/** A tool as the server described it. The schema stays here, never in the page. */
export interface StoredTool extends ConnectionTool {
  inputSchema: Record<string, unknown>;
  /** The boolean hints the server gave. Missing in a file saved before hints. */
  hints?: Partial<ToolAnnotations>;
}

export interface StoredConnection
  extends Omit<Connection, "hasKey" | "tools" | "preset"> {
  /** Missing in a file saved before presets: that reads as "custom". */
  preset?: ConnectionPreset;
  tools: StoredTool[];
  keyRef?: string;
}

/** A mail account as kept on disk. The password lives in the keychain, never here. */
export type StoredMail = Omit<MailAccount, "hasPassword"> & { keyRef?: string };

/** What the checks keep between runs, so a restart never gives extra ones. */
export interface CheckCounters {
  /** The local day the count is for, such as "2026-11-19". */
  day: string;
  /** Checks that started that day. */
  count: number;
  /** Checks in a row that failed. */
  failures: number;
  /** When the last check started, or when checks were switched on. */
  lastAt?: string;
}

interface StoredState {
  v: 1;
  assistants: Assistant[];
  sources: StoredSource[];
  /** Missing in a file saved before connections existed. */
  connections?: StoredConnection[];
  /** Missing in a file saved before mail existed. */
  mail?: StoredMail[];
  settings: Settings;
  /** Missing in a file saved before checks existed. */
  checks?: CheckCounters;
}

const MAX_MAIL = 5;
const MAX_ASSISTANTS = 50;
const MAX_SOURCES = 20;
const MAX_MESSAGES = 500;
const MAX_FOLDERS = 10;
const MAX_SITES = 100;
const MAX_CONNECTIONS = 20;
const MAX_ALLOWED_TOOLS = 200;
const MAX_CAN_ASK = 10;

/** Seconds-precise ISO times only, so a bad value never reaches a date. */
function cleanTime(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

/**
 * Reads settings from a file that may be older than this version or edited by
 * hand: every value is checked, and anything unknown reads as its default.
 */
function cleanSettings(raw: Partial<Settings> | undefined): Settings {
  const base = raw ?? ({} as Partial<Settings>);
  const settings: Settings = {
    ...base,
    onboarded: base.onboarded === true,
    theme: cleanTheme(base.theme),
    textSize: cleanTextSize(base.textSize),
    sendWith: cleanSendKey(base.sendWith),
    checkUpdates: base.checkUpdates === true,
  };
  // Kept only once the person changed one: a missing value reads as the defaults.
  delete settings.accessibility;
  if (base.accessibility !== undefined)
    settings.accessibility = cleanAccessibility(base.accessibility);
  // The main assistant's checks: a value that is not valid is dropped, and a
  // missing one reads as its default (see `checkSettings`).
  delete settings.mainAssistantId;
  delete settings.checkOnItsOwn;
  delete settings.checkEvery;
  delete settings.checkLookFor;
  delete settings.checkNotify;
  delete settings.checkUnread;
  if (typeof base.mainAssistantId === "string" && ID.test(base.mainAssistantId))
    settings.mainAssistantId = base.mainAssistantId;
  if (base.checkOnItsOwn === true) settings.checkOnItsOwn = true;
  if (isCheckEvery(base.checkEvery)) settings.checkEvery = base.checkEvery;
  const lookFor = cleanLookFor(base.checkLookFor);
  if (lookFor) settings.checkLookFor = lookFor;
  if (base.checkNotify === true) settings.checkNotify = true;
  if (base.checkUnread === true) settings.checkUnread = true;
  const checked = cleanTime(base.lastUpdateCheck);
  const newest = cleanVersion(base.newestVersion);
  const dismissed = cleanVersion(base.dismissedVersion);
  const notified = cleanVersion(base.notifiedVersion);
  delete settings.lastUpdateCheck;
  delete settings.newestVersion;
  delete settings.dismissedVersion;
  delete settings.notifiedVersion;
  delete settings.updateNotify;
  if (checked) settings.lastUpdateCheck = checked;
  if (newest) settings.newestVersion = newest;
  if (dismissed) settings.dismissedVersion = dismissed;
  if (notified) settings.notifiedVersion = notified;
  // On unless the person turned it off, so only the off is kept.
  if (base.updateNotify === false) settings.updateNotify = false;
  // The person's own skills: each checked again, and a bad one dropped.
  delete settings.ownSkills;
  const own = readOwnSkills(base.ownSkills);
  if (own.length > 0) settings.ownSkills = own;
  // Aside: off unless it was turned on, with a path only when it fits.
  delete settings.aside;
  const aside = cleanAsideSettings(base.aside);
  if (aside) settings.aside = aside;
  // Open Computer: the same, with its sandbox name.
  delete settings.openComputer;
  const openComputer = cleanOpenComputerSettings(base.openComputer);
  if (openComputer) settings.openComputer = openComputer;
  return settings;
}

export class Store {
  constructor(private readonly dir: string) {
    mkdirSync(join(dir, "chats"), { recursive: true });
  }

  /** The folder everything is kept in, shown to the person as plain text. */
  get folder(): string {
    return this.dir;
  }

  private read(): StoredState {
    const file = join(this.dir, "state.json");
    if (!existsSync(file)) {
      return {
        v: 1,
        assistants: [],
        sources: [],
        settings: {
          onboarded: false,
          theme: DEFAULT_THEME,
          textSize: DEFAULT_TEXT_SIZE,
          sendWith: DEFAULT_SEND_KEY,
          checkUpdates: false,
        },
      };
    }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as StoredState;
    // A file this version did not write is left alone rather than overwritten.
    if (parsed.v !== 1)
      throw new Error("This data was saved by a newer version of the app.");
    // A source saved before wires existed has none: it speaks "openai".
    for (const source of parsed.sources as { wire?: Wire }[])
      source.wire ??= "openai";
    // Settings saved before the theme existed follow the computer.
    parsed.settings = cleanSettings(parsed.settings);
    // Assistants saved before tools existed have no folders, sites or web.
    // One that never chose about its own computer gets the default, with no
    // network; one the person turned off stays off.
    parsed.assistants = parsed.assistants.map((a) => ({
      ...a,
      ...storedComputer(a),
      folders: a.folders ?? [],
      web: a.web ?? false,
      screen: a.screen ?? false,
      sites: a.sites ?? [],
      connections: a.connections ?? [],
      connectionTools: a.connectionTools ?? [],
      canAsk: cleanCanAsk(a.canAsk, parsed.assistants, a.id),
    }));
    parsed.connections ??= [];
    parsed.mail ??= [];
    // A main assistant that is no longer here is none, and nothing checks.
    if (
      parsed.settings.mainAssistantId &&
      !parsed.assistants.some((a) => a.id === parsed.settings.mainAssistantId)
    )
      noMain(parsed.settings);
    return parsed;
  }

  private write(state: StoredState): void {
    this.writeFile(join(this.dir, "state.json"), state);
  }

  /** Writes beside the file and renames, so a crash never leaves half a file. */
  private writeFile(file: string, value: unknown): void {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(temp, file);
  }

  assistants(): Assistant[] {
    return this.read().assistants;
  }

  assistant(id: string): Assistant {
    const found = this.read().assistants.find((a) => a.id === id);
    if (!found) throw new Error("That assistant is no longer here.");
    return found;
  }

  saveAssistant(input: AssistantInput): Assistant {
    const state = this.read();
    const clean = cleanAssistant(input);
    if (clean.sourceId && !state.sources.some((s) => s.id === clean.sourceId)) {
      delete clean.sourceId;
    }
    const existing = state.assistants.find((a) => a.id === input.id);
    if (existing) {
      const { lastLine, id, createdAt } = existing;
      // Folders and sites are never set from the page: they are kept as they are.
      const connections =
        input.connections === undefined
          ? existing.connections
          : cleanConnectionIds(input.connections, state.connections ?? []);
      const next: Assistant = {
        ...clean,
        web: input.web === undefined ? existing.web : clean.web,
        screen: input.screen === undefined ? existing.screen : clean.screen,
        ...(input.computer === undefined
          ? storedComputer(existing)
          : computerField(input.computer)),
        folders: existing.folders,
        sites: existing.sites,
        canAsk:
          input.canAsk === undefined
            ? (existing.canAsk ?? [])
            : cleanCanAsk(input.canAsk, state.assistants, id),
        connections,
        connectionTools: keptTools(
          existing.connectionTools,
          connections,
          state.connections ?? [],
        ),
        ...mailFields(
          input.mail === undefined
            ? (existing.mail ?? [])
            : cleanMailIds(input.mail, state.mail ?? []),
          existing.mailReads ?? [],
        ),
        id,
        createdAt,
        ...(lastLine ? { lastLine } : {}),
      };
      state.assistants = state.assistants.map((a) => (a.id === id ? next : a));
      this.write(state);
      return next;
    }
    if (state.assistants.length >= MAX_ASSISTANTS) {
      throw new Error(`You can have up to ${MAX_ASSISTANTS} assistants.`);
    }
    const created: Assistant = {
      ...clean,
      // A new assistant has its own computer unless the form turned it off.
      ...computerField(
        input.computer === undefined ? defaultComputer() : input.computer,
      ),
      folders: [],
      sites: [],
      connections: cleanConnectionIds(
        input.connections ?? [],
        state.connections ?? [],
      ),
      connectionTools: [],
      ...mailFields(cleanMailIds(input.mail ?? [], state.mail ?? []), []),
      id: randomUUID(),
      canAsk: [],
      createdAt: new Date().toISOString(),
    };
    created.canAsk = cleanCanAsk(input.canAsk, state.assistants, created.id);
    state.assistants.push(created);
    this.write(state);
    return created;
  }

  removeAssistant(id: string): void {
    const state = this.read();
    if (!state.assistants.some((a) => a.id === id)) return;
    state.assistants = state.assistants
      .filter((a) => a.id !== id)
      // Nobody may ask it any more.
      .map((a) =>
        (a.canAsk ?? []).includes(id)
          ? { ...a, canAsk: (a.canAsk ?? []).filter((x) => x !== id) }
          : a,
      );
    if (state.settings.mainAssistantId === id) noMain(state.settings);
    this.write(state);
    rmSync(this.chatFile(id), { force: true });
    removeAssistantFiles(this.dir, id);
  }

  /** The id comes from the page, so it is checked before it names a file. */
  private chatFile(id: string): string {
    if (!ID.test(id)) throw new Error("That assistant is no longer here.");
    return join(this.dir, "chats", `${id}.json`);
  }

  messages(assistantId: string): ChatMessage[] {
    this.assistant(assistantId);
    const file = this.chatFile(assistantId);
    if (!existsSync(file)) return [];
    return JSON.parse(readFileSync(file, "utf8")) as ChatMessage[];
  }

  appendMessage(
    assistantId: string,
    role: ChatMessage["role"],
    body: string,
    failed = false,
    steps: ChatStep[] = [],
    check?: ChatMessage["check"],
    at: Date = new Date(),
    attachments: AttachmentRef[] = [],
    from?: ChatMessage["from"],
  ): ChatMessage {
    const message: ChatMessage = {
      id: randomUUID(),
      role,
      text: body,
      at: at.toISOString(),
      ...(failed ? { failed: true } : {}),
      ...(steps.length > 0 ? { steps } : {}),
      ...(check ? { check } : {}),
      ...(from ? { from } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
    const before = [...this.messages(assistantId), message];
    const all = before.slice(-MAX_MESSAGES);
    this.writeFile(this.chatFile(assistantId), all);
    // A message that falls off the end of the chat takes its files with it.
    const dropped = referencedIds(before.slice(0, before.length - all.length));
    if (dropped.size > 0) removeFiles(this.dir, assistantId, [...dropped]);
    const line =
      body.trim() || attachments.map((a) => a.name).join(", ") || body;
    const state = this.read();
    state.assistants = state.assistants.map((a) =>
      a.id === assistantId ? { ...a, lastLine: previewLine(line) } : a,
    );
    this.write(state);
    return message;
  }

  /**
   * Writes a chat as a whole, as forgetting a message, clearing or summing up
   * does. The list is built in the main process from the chat that is saved.
   */
  replaceMessages(assistantId: string, messages: ChatMessage[]): void {
    this.assistant(assistantId);
    this.writeFile(this.chatFile(assistantId), messages.slice(-MAX_MESSAGES));
    const last = messages.at(-1);
    this.change(assistantId, (a) => {
      const { lastLine: _old, ...rest } = a;
      return last ? { ...rest, lastLine: previewLine(last.text) } : rest;
    });
  }

  private change(id: string, edit: (a: Assistant) => Assistant): Assistant {
    const state = this.read();
    const found = state.assistants.find((a) => a.id === id);
    if (!found) throw new Error("That assistant is no longer here.");
    const next = edit(found);
    state.assistants = state.assistants.map((a) => (a.id === id ? next : a));
    this.write(state);
    return next;
  }

  /** `folder` comes only from the system's folder picker, never from the page. */
  addFolder(id: string, folder: string): Assistant {
    return this.change(id, (a) => {
      if (a.folders.includes(folder)) return a;
      if (a.folders.length >= MAX_FOLDERS) {
        throw new Error(`An assistant can use up to ${MAX_FOLDERS} folders.`);
      }
      return { ...a, folders: [...a.folders, folder] };
    });
  }

  removeFolder(id: string, folder: string): Assistant {
    return this.change(id, (a) => ({
      ...a,
      folders: a.folders.filter((f) => f !== folder),
    }));
  }

  /** Remembers a site the person chose to always allow for this assistant. */
  addSite(id: string, site: string): Assistant {
    return this.change(id, (a) =>
      a.sites.includes(site)
        ? a
        : { ...a, sites: [...a.sites, site].slice(-MAX_SITES) },
    );
  }

  removeSite(id: string, site: string): Assistant {
    return this.change(id, (a) => ({
      ...a,
      sites: a.sites.filter((s) => s !== site),
    }));
  }

  connections(): StoredConnection[] {
    return this.read().connections ?? [];
  }

  /**
   * Saves a connection with the tools the server just listed. The tools come
   * from the main process after it connected, never from the page. A read the
   * person allowed for good is dropped here when the tool is no longer a read.
   */
  saveConnection(
    input: {
      id?: string;
      name: string;
      baseUrl: string;
      preset?: ConnectionPreset;
      tools: StoredTool[];
    },
    keyRef?: string,
  ): StoredConnection {
    const state = this.read();
    const list = state.connections ?? [];
    const existing = list.find((c) => c.id === input.id);
    if (nameTaken(list, input.name, existing?.id))
      throw new Error(DUPLICATE_NAME);
    const next: StoredConnection = {
      id: existing?.id ?? keyRef ?? randomUUID(),
      keyRef: keyRef ?? existing?.keyRef,
      name: input.name,
      baseUrl: input.baseUrl,
      ...(input.preset &&
      connectionPresetOf({ preset: input.preset }) !== "custom"
        ? { preset: connectionPresetOf({ preset: input.preset }) }
        : {}),
      tools: input.tools,
      checkedAt: new Date().toISOString(),
    };
    if (existing) {
      state.connections = list.map((c) => (c.id === existing.id ? next : c));
    } else {
      if (list.length >= MAX_CONNECTIONS)
        throw new Error(`You can have up to ${MAX_CONNECTIONS} connections.`);
      state.connections = [...list, next];
    }
    state.assistants = state.assistants.map((a) => ({
      ...a,
      connectionTools: keptTools(
        existing && existing.baseUrl !== next.baseUrl
          ? a.connectionTools.filter((t) => !t.startsWith(`${next.id}:`))
          : a.connectionTools,
        a.connections,
        state.connections ?? [],
      ),
    }));
    this.write(state);
    return next;
  }

  /** Takes a connection away from every assistant that had it. */
  removeConnection(id: string): void {
    const state = this.read();
    state.connections = (state.connections ?? []).filter((c) => c.id !== id);
    state.assistants = state.assistants.map((a) => ({
      ...a,
      connections: a.connections.filter((c) => c !== id),
      connectionTools: a.connectionTools.filter((t) => !t.startsWith(`${id}:`)),
    }));
    this.write(state);
  }

  /**
   * Remembers one read of one connection for one assistant. Only a tool that
   * is marked as a read can be remembered, whatever was asked for.
   */
  allowTool(id: string, connectionId: string, tool: string): Assistant {
    const connection = this.connections().find((c) => c.id === connectionId);
    const found = connection?.tools.find((t) => t.name === tool);
    return this.change(id, (a) => {
      if (!found?.readOnly || !a.connections.includes(connectionId)) return a;
      const key = `${connectionId}:${tool}`;
      return a.connectionTools.includes(key)
        ? a
        : {
            ...a,
            connectionTools: [...a.connectionTools, key].slice(
              -MAX_ALLOWED_TOOLS,
            ),
          };
    });
  }

  removeAllowedTool(id: string, connectionId: string, tool: string): Assistant {
    const key = `${connectionId}:${tool}`;
    return this.change(id, (a) => ({
      ...a,
      connectionTools: a.connectionTools.filter((t) => t !== key),
    }));
  }

  mailAccounts(): StoredMail[] {
    return this.read().mail ?? [];
  }

  /**
   * Saves a mail account. The password is never here: the caller keeps it in
   * the keychain. A name is unique among the accounts, whatever its case.
   */
  saveMailAccount(
    input: {
      id?: string;
      name: string;
      host: string;
      port: number;
      username: string;
      ownNetwork: boolean;
    },
    keyRef?: string,
  ): StoredMail {
    const state = this.read();
    const list = state.mail ?? [];
    const existing = list.find((m) => m.id === input.id);
    if (
      list.some(
        (m) =>
          m.id !== existing?.id &&
          m.name.toLowerCase() === input.name.toLowerCase(),
      )
    )
      throw new Error("Another mail account already has that name.");
    const next: StoredMail = {
      id: existing?.id ?? keyRef ?? randomUUID(),
      keyRef: keyRef ?? existing?.keyRef,
      name: input.name,
      host: input.host,
      port: input.port,
      username: input.username,
      ownNetwork: input.ownNetwork,
      checkedAt: new Date().toISOString(),
    };
    if (existing) {
      state.mail = list.map((m) => (m.id === existing.id ? next : m));
    } else {
      if (list.length >= MAX_MAIL)
        throw new Error(`You can have up to ${MAX_MAIL} mail accounts.`);
      state.mail = [...list, next];
    }
    if (
      existing &&
      (existing.host !== next.host ||
        existing.port !== next.port ||
        existing.username !== next.username ||
        existing.ownNetwork !== next.ownNetwork)
    ) {
      state.assistants = state.assistants.map((a) =>
        a.mailReads
          ? { ...a, mailReads: a.mailReads.filter((id) => id !== next.id) }
          : a,
      );
    }
    this.write(state);
    return next;
  }

  /** Takes a mail account away from every assistant that had it. */
  removeMailAccount(id: string): void {
    const state = this.read();
    state.mail = (state.mail ?? []).filter((m) => m.id !== id);
    state.assistants = state.assistants.map((a) => {
      const { mail: _m, mailReads: _r, ...rest } = a;
      return {
        ...rest,
        ...mailFields(
          (a.mail ?? []).filter((m) => m !== id),
          (a.mailReads ?? []).filter((m) => m !== id),
        ),
      };
    });
    this.write(state);
  }

  /** Remembers reading one mail account for one assistant that already has it. */
  allowMail(id: string, accountId: string): Assistant {
    return this.change(id, (a) => {
      if (!(a.mail ?? []).includes(accountId)) return a;
      if ((a.mailReads ?? []).includes(accountId)) return a;
      return { ...a, mailReads: [...(a.mailReads ?? []), accountId] };
    });
  }

  removeAllowedMail(id: string, accountId: string): Assistant {
    return this.change(id, (a) => {
      const { mailReads: _gone, ...rest } = a;
      return {
        ...rest,
        ...mailFields(
          a.mail ?? [],
          (a.mailReads ?? []).filter((m) => m !== accountId),
        ),
      };
    });
  }

  sources(): StoredSource[] {
    return this.read().sources;
  }

  source(id: string): StoredSource {
    const found = this.read().sources.find((s) => s.id === id);
    if (!found) throw new Error("That model source is no longer here.");
    return found;
  }

  saveSource(input: ModelSourceInput, keyRef?: string): StoredSource {
    const state = this.read();
    if (!PRESET_IDS.includes(input.preset))
      throw new Error("That model source is not known.");
    const preset = presetOf(input.preset);
    const model = text(input.model, 200);
    if (!model) throw new Error("Name the model to use.");
    // A preset's address is fixed in code. Only "custom" takes one from the person.
    const baseUrl = resolveAddress(preset.id, input);
    const name = text(input.name, 40) || preset.name;
    const existing = state.sources.find((s) => s.id === input.id);
    if (existing) {
      const next: StoredSource = {
        ...existing,
        keyRef: keyRef ?? existing.keyRef,
        preset: preset.id,
        name,
        baseUrl,
        wire: preset.wire,
        model,
      };
      state.sources = state.sources.map((s) =>
        s.id === existing.id ? next : s,
      );
      this.write(state);
      return next;
    }
    if (state.sources.length >= MAX_SOURCES) {
      throw new Error(`You can have up to ${MAX_SOURCES} model sources.`);
    }
    const created: StoredSource = {
      id: keyRef ?? randomUUID(),
      keyRef,
      preset: preset.id,
      name,
      baseUrl,
      wire: preset.wire,
      model,
    };
    state.sources.push(created);
    if (!state.settings.defaultSourceId)
      state.settings.defaultSourceId = created.id;
    this.write(state);
    return created;
  }

  /** Changes only the model a saved source uses; its address and key stay. */
  setSourceModel(id: string, model: string): StoredSource {
    const state = this.read();
    const existing = state.sources.find((s) => s.id === id);
    if (!existing) throw new Error("That model source is no longer here.");
    const name = text(model, 200);
    if (!name) throw new Error("Name the model to use.");
    const next: StoredSource = { ...existing, model: name };
    state.sources = state.sources.map((s) => (s.id === id ? next : s));
    this.write(state);
    return next;
  }

  removeSource(id: string): void {
    const state = this.read();
    state.sources = state.sources.filter((s) => s.id !== id);
    if (state.settings.defaultSourceId === id) {
      const next = state.sources[0]?.id;
      if (next) state.settings.defaultSourceId = next;
      else delete state.settings.defaultSourceId;
    }
    state.assistants = state.assistants.map((a) => {
      if (a.sourceId !== id) return a;
      const { sourceId: _gone, model: _model, ...rest } = a;
      return rest;
    });
    this.write(state);
  }

  settings(): Settings {
    return this.read().settings;
  }

  setSettings(patch: Partial<Settings>): Settings {
    if (patch.theme !== undefined && !isTheme(patch.theme))
      throw new Error("That theme is not known.");
    if (patch.textSize !== undefined && !isTextSize(patch.textSize))
      throw new Error("That text size is not known.");
    if (patch.sendWith !== undefined && !isSendKey(patch.sendWith))
      throw new Error("That way of sending is not known.");
    const access =
      patch.accessibility === undefined
        ? undefined
        : accessibilityPatch(patch.accessibility);
    const aside =
      patch.aside === undefined ? undefined : asidePatch(patch.aside);
    const openComputer =
      patch.openComputer === undefined
        ? undefined
        : openComputerPatch(patch.openComputer);
    if (
      patch.checkUpdates !== undefined &&
      typeof patch.checkUpdates !== "boolean"
    )
      throw new Error("That is not allowed.");
    if (patch.checkEvery !== undefined && !isCheckEvery(patch.checkEvery))
      throw new Error("That is not a time between checks.");
    for (const key of [
      "checkOnItsOwn",
      "checkNotify",
      "updateNotify",
    ] as const) {
      if (patch[key] !== undefined && typeof patch[key] !== "boolean")
        throw new Error("That is not allowed.");
    }
    if (patch.checkLookFor !== undefined) {
      if (
        typeof patch.checkLookFor !== "string" ||
        patch.checkLookFor.length > LOOK_FOR_MAX
      )
        throw new Error(
          `Say it in ${LOOK_FOR_MAX.toLocaleString("en-US")} characters or fewer.`,
        );
    }
    // The page may only mark an update as seen; the app is what sets it.
    if (patch.checkUnread !== undefined && patch.checkUnread !== false)
      throw new Error("That is not allowed.");
    if (
      patch.mainAssistantId !== undefined &&
      typeof patch.mainAssistantId !== "string"
    )
      throw new Error("That is not allowed.");
    const state = this.read();
    if (patch.mainAssistantId !== undefined) {
      if (patch.mainAssistantId === "") noMain(state.settings);
      else if (!state.assistants.some((a) => a.id === patch.mainAssistantId))
        throw new Error("That assistant is no longer here.");
      else if (state.settings.mainAssistantId !== patch.mainAssistantId) {
        state.settings.mainAssistantId = patch.mainAssistantId;
        // Another assistant is main now: checks start again from nothing.
        delete state.settings.checkOnItsOwn;
        delete state.settings.checkUnread;
      }
    }
    if (patch.checkOnItsOwn !== undefined) {
      if (patch.checkOnItsOwn && !state.settings.mainAssistantId)
        throw new Error("Pick the main assistant first.");
      if (patch.checkOnItsOwn && !state.settings.checkOnItsOwn) {
        // Switched on now: the first check is one wait away, never at once.
        state.checks = {
          day: state.checks?.day ?? "",
          count: state.checks?.count ?? 0,
          failures: 0,
          lastAt: new Date().toISOString(),
        };
      }
      state.settings.checkOnItsOwn = patch.checkOnItsOwn;
    }
    if (patch.checkEvery !== undefined)
      state.settings.checkEvery = patch.checkEvery;
    if (patch.checkLookFor !== undefined)
      state.settings.checkLookFor = cleanLookFor(patch.checkLookFor);
    if (patch.checkNotify !== undefined)
      state.settings.checkNotify = patch.checkNotify;
    if (patch.checkUnread === false) delete state.settings.checkUnread;
    if (patch.theme !== undefined) state.settings.theme = patch.theme;
    if (patch.textSize !== undefined) state.settings.textSize = patch.textSize;
    if (patch.sendWith !== undefined) state.settings.sendWith = patch.sendWith;
    if (access)
      state.settings.accessibility = cleanAccessibility({
        ...state.settings.accessibility,
        ...access,
      });
    if (patch.checkUpdates !== undefined)
      state.settings.checkUpdates = patch.checkUpdates;
    if (aside) {
      if (!aside.on && !aside.cliPath) delete state.settings.aside;
      else state.settings.aside = aside;
    }
    if (openComputer) {
      const { on, sandbox, cliPath } = openComputer;
      if (!on && !sandbox && !cliPath) delete state.settings.openComputer;
      else state.settings.openComputer = openComputer;
    }
    if (patch.updateNotify === true) delete state.settings.updateNotify;
    else if (patch.updateNotify === false) state.settings.updateNotify = false;
    if (typeof patch.onboarded === "boolean")
      state.settings.onboarded = patch.onboarded;
    if (typeof patch.hideCloudCard === "boolean")
      state.settings.hideCloudCard = patch.hideCloudCard;
    if (
      typeof patch.defaultSourceId === "string" &&
      state.sources.some((s) => s.id === patch.defaultSourceId)
    ) {
      state.settings.defaultSourceId = patch.defaultSourceId;
    }
    this.write(state);
    return state.settings;
  }

  /**
   * What an update check leaves behind: when it ran, and the newest version it
   * saw (null forgets one, undefined keeps what is there). Only the update
   * check calls this, so the page cannot set either.
   */
  recordUpdateCheck(at: Date, newest?: string | null): Settings {
    const state = this.read();
    state.settings.lastUpdateCheck = at.toISOString();
    if (newest === null) delete state.settings.newestVersion;
    else if (newest !== undefined) {
      const clean = cleanVersion(newest);
      if (!clean) throw new Error("That is not a version.");
      state.settings.newestVersion = clean;
    }
    this.write(state);
    return state.settings;
  }

  /**
   * Keeps the newest version the person was told about, so no later check
   * tells them again. Only the update check calls this; the page cannot.
   */
  markUpdateNotified(version: string): Settings {
    const clean = cleanVersion(version);
    if (!clean) throw new Error("That is not a version.");
    const state = this.read();
    state.settings.notifiedVersion = clean;
    this.write(state);
    return state.settings;
  }

  /** Closes the notice for the newest version, so it is not shown again. */
  dismissUpdate(): Settings {
    const state = this.read();
    if (state.settings.newestVersion)
      state.settings.dismissedVersion = state.settings.newestVersion;
    this.write(state);
    return state.settings;
  }

  /**
   * Forgets what the person approved "always", so everything asks again. Today
   * that is the sites an assistant may read. Any other kind of remembered
   * permission added later is cleared here too, and counted in the result.
   */
  clearApprovals(): number {
    const state = this.read();
    let count = 0;
    state.assistants = state.assistants.map((a) => {
      // Every kind of remembered approval: sites, and reads on connections.
      const held =
        a.sites.length + a.connectionTools.length + (a.mailReads?.length ?? 0);
      count += held;
      if (held === 0) return a;
      const { mailReads: _mail, ...rest } = a;
      return { ...rest, sites: [], connectionTools: [] };
    });
    if (count > 0) this.write(state);
    return count;
  }

  /** Deletes every chat and keeps the assistants. Returns how many chats there were. */
  deleteAllChats(): number {
    const folder = join(this.dir, "chats");
    let count = 0;
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(".json")) continue;
      rmSync(join(folder, name), { force: true });
      count += 1;
    }
    // The files sent in those chats go with them.
    removeAllFiles(this.dir);
    const state = this.read();
    state.assistants = state.assistants.map((a) => {
      const { lastLine: _gone, ...rest } = a;
      return rest;
    });
    this.write(state);
    return count;
  }

  /** What the checks have done so far today, kept so a restart cannot reset it. */
  checkCounters(): CheckCounters {
    return this.read().checks ?? { day: "", count: 0, failures: 0 };
  }

  saveCheckCounters(counters: CheckCounters): void {
    const state = this.read();
    state.checks = counters;
    this.write(state);
  }

  /** Marks that a check left an update the person has not seen. */
  markCheckUpdate(assistantId: string): void {
    const state = this.read();
    if (state.settings.mainAssistantId !== assistantId) return;
    state.settings.checkUnread = true;
    this.write(state);
  }

  /** Switches checks off, as the app does after three failures in a row. */
  stopChecks(): void {
    const state = this.read();
    delete state.settings.checkOnItsOwn;
    this.write(state);
  }

  exportFile(id: string): AssistantFile {
    // Cleaned again on the way out, so a file made by an older version of the
    // app is the same shape as one made today.
    const a = cleanAssistant(this.assistant(id));
    return {
      format: "stellarfirm-open.assistant",
      version: 1,
      name: a.name,
      group: a.group,
      pet: a.pet,
      color: a.color,
      brief: a.brief,
      skills: a.skills,
    };
  }

  importFile(raw: string): Assistant {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("That file is not an assistant file.");
    }
    return this.saveAssistant(readAssistantFile(parsed).assistant);
  }

  /** Adds an assistant as a new one, with an earlier chat if it has one. */
  addImported(assistant: AssistantInput, chat: ChatMessage[]): Assistant {
    // No id: this is always a new assistant, never a change to one that is here.
    const { id: _id, ...fresh } = assistant;
    const saved = this.saveAssistant(fresh);
    if (chat.length > 0) {
      this.writeFile(this.chatFile(saved.id), chat);
      const last = chat[chat.length - 1];
      this.change(saved.id, (a) => ({
        ...a,
        ...(last
          ? { lastLine: last.text.replace(/\s+/g, " ").slice(0, 90) }
          : {}),
      }));
    }
    return this.assistant(saved.id);
  }

  ownSkills(): OwnSkill[] {
    return this.read().settings.ownSkills ?? [];
  }

  /** Saves one of the person's own skills. Only their own Save calls this. */
  saveOwnSkill(input: OwnSkillInput, now: Date = new Date()): OwnSkill {
    const checked = checkOwnSkillInput(input);
    const state = this.read();
    const list = state.settings.ownSkills ?? [];
    const before = input.id ? list.find((s) => s.id === input.id) : undefined;
    if (input.id && !before) throw new Error("That skill is no longer here.");
    if (!before && list.length >= MAX_OWN_SKILLS)
      throw new Error(
        `You can keep up to ${MAX_OWN_SKILLS} skills of your own. Delete one first.`,
      );
    const saved: OwnSkill = before
      ? { ...before, ...checked, updatedAt: now.toISOString() }
      : {
          ...checked,
          id: newOwnSkillId(checked.name, randomUUID()),
          source: input.source === "typed" ? "typed" : "recording",
          createdAt: now.toISOString(),
        };
    state.settings.ownSkills = before
      ? list.map((s) => (s.id === saved.id ? saved : s))
      : [...list, saved];
    this.write(state);
    return saved;
  }

  /** Deletes one, and takes it off every assistant that had it ticked. */
  removeOwnSkill(id: string): void {
    const state = this.read();
    const list = state.settings.ownSkills ?? [];
    if (!list.some((s) => s.id === id))
      throw new Error("That skill is no longer here.");
    const rest = list.filter((s) => s.id !== id);
    if (rest.length > 0) state.settings.ownSkills = rest;
    else delete state.settings.ownSkills;
    state.assistants = state.assistants.map((a) =>
      a.skills.includes(id)
        ? { ...a, skills: a.skills.filter((s) => s !== id) }
        : a,
    );
    this.write(state);
  }

  /**
   * Adds own skills from a backup. One already here (by id) is kept as it is,
   * and nothing past the limit is added. Returns how many were added.
   */
  addOwnSkills(raw: unknown): number {
    const incoming = readOwnSkills(raw);
    if (incoming.length === 0) return 0;
    const state = this.read();
    const list = state.settings.ownSkills ?? [];
    let added = 0;
    for (const skill of incoming) {
      if (list.length >= MAX_OWN_SKILLS) break;
      if (list.some((s) => s.id === skill.id)) continue;
      list.push(skill);
      added += 1;
    }
    if (added > 0) {
      state.settings.ownSkills = list;
      this.write(state);
    }
    return added;
  }
}

export const DUPLICATE_NAME =
  "You already have a connection with that name. Pick another name, so you can tell them apart.";

/** True when another connection already has this name, ignoring case. */
export function nameTaken(
  list: { id: string; name: string }[],
  name: string,
  exceptId?: string,
): boolean {
  const wanted = name.trim().toLowerCase();
  return list.some(
    (c) => c.id !== exceptId && c.name.trim().toLowerCase() === wanted,
  );
}

/** The ids the page sent, kept only when they name a saved connection. */
function cleanConnectionIds(ids: unknown, saved: StoredConnection[]): string[] {
  if (!Array.isArray(ids)) return [];
  return [
    ...new Set(
      ids.filter(
        (id): id is string =>
          typeof id === "string" && saved.some((c) => c.id === id),
      ),
    ),
  ].slice(0, MAX_CONNECTIONS);
}

/**
 * The reads an assistant may always use: only for a connection it still has,
 * and only for a tool that is still there and still marked as a read.
 */
function keptTools(
  allowed: string[],
  connections: string[],
  saved: StoredConnection[],
): string[] {
  return allowed.filter((key) => {
    const at = key.indexOf(":");
    const id = key.slice(0, at);
    const tool = key.slice(at + 1);
    if (!connections.includes(id)) return false;
    return (
      saved
        .find((c) => c.id === id)
        ?.tools.some((t) => t.name === tool && t.readOnly) ?? false
    );
  });
}

/** The ids the page sent, kept only when they name a saved mail account. */
function cleanMailIds(ids: unknown, saved: StoredMail[]): string[] {
  if (!Array.isArray(ids)) return [];
  return [
    ...new Set(
      ids.filter(
        (id): id is string =>
          typeof id === "string" && saved.some((m) => m.id === id),
      ),
    ),
  ].slice(0, MAX_MAIL);
}

/**
 * The mail fields of an assistant, left out when empty so an assistant with no
 * mail looks exactly as it did before mail existed. A read the person allowed
 * for good is kept only for an account the assistant still has.
 */
function mailFields(
  mail: string[],
  reads: string[],
): { mail?: string[]; mailReads?: string[] } {
  const kept = reads.filter((id) => mail.includes(id));
  return {
    ...(mail.length > 0 ? { mail } : {}),
    ...(kept.length > 0 ? { mailReads: kept } : {}),
  };
}

/** No main assistant: nothing checks, and nothing is unread. */
/** Its own computer as the person set it: on with checked settings, or off. */
function computerField(
  raw: unknown,
): Pick<Assistant, "computer" | "computerOff"> {
  const computer = cleanComputer(raw);
  return computer ? { computer } : { computerOff: true };
}

/**
 * Its own computer as it was saved. One that never chose (saved before
 * computers were on by default) gets the default, with no network; one the
 * person turned off stays off.
 */
export function storedComputer(a: {
  computer?: unknown;
  computerOff?: unknown;
}): Pick<Assistant, "computer" | "computerOff"> {
  if (a.computerOff === true && a.computer === undefined)
    return { computer: undefined, computerOff: true };
  const computer = cleanComputer(a.computer) ?? defaultComputer();
  return { computer, computerOff: undefined };
}

function noMain(settings: Settings): void {
  delete settings.mainAssistantId;
  delete settings.checkOnItsOwn;
  delete settings.checkUnread;
}

/** The assistants it may ask: others that exist, once each, never itself. */
function cleanCanAsk(
  ids: unknown,
  assistants: { id: string }[],
  self: string,
): string[] {
  if (!Array.isArray(ids)) return [];
  return [
    ...new Set(
      ids.filter(
        (id): id is string =>
          typeof id === "string" &&
          id !== self &&
          assistants.some((a) => a.id === id),
      ),
    ),
  ].slice(0, MAX_CAN_ASK);
}

/** The sidebar's line for a message: its words without Markdown marks, cut short. */
function previewLine(text: string): string {
  return (plainLine(text) || text.replace(/\s+/g, " ").trim()).slice(0, 90);
}
