/**
 * Aside, an agentic browser for the Mac, can lend its tools to an assistant
 * through its own command line program, `aside mcp`. It is off until the
 * person turns it on in Settings, and the app never installs Aside itself.
 *
 * Pure: the settings page and the main process both read these.
 */

/** Where to get the Aside command line program. Opened by name, never typed. */
export const ASIDE_DOCS_URL = "https://docs.aside.com/help/developers";

/** The name the app gives itself to Aside, which shows it to the person. */
export const ASIDE_AGENT_NAME = "openstellarfirm";

/** The longest program path the app keeps. */
export const ASIDE_PATH_MAX = 1024;

export interface AsideSettings {
  /** Off until the person turns it on. */
  on: boolean;
  /**
   * The full path to the `aside` program, from Aside's Settings, Developers.
   * Missing means the app looks for it in the usual places.
   */
  cliPath?: string;
}

/** What the app found out about Aside on this computer. */
export interface AsideStatus {
  /**
   * off: turned off in Settings. missing: no `aside` program was found.
   * signed-out: found, but no Aside account has a session. failed: found, but
   * it did not answer as expected. ready: found, signed in, tools listed.
   */
  state: "off" | "missing" | "signed-out" | "failed" | "ready";
  /** One plain sentence for the settings page. */
  message: string;
  version?: string;
  /** The names of the tools Aside offered, when it is ready. */
  tools?: string[];
}

/** Said when a typed path is not one the app will start. */
export const BAD_ASIDE_PATH =
  "Give the full path to the aside program, such as /Users/you/.local/bin/aside.";

/**
 * A program path the app may start, or undefined for "look for it". Only a
 * full path whose last part is `aside` is taken, so a path typed or sent by
 * a page can never start some other program.
 */
export function checkAsidePath(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(BAD_ASIDE_PATH);
  const path = value.trim();
  if (path === "") return undefined;
  if (path.length > ASIDE_PATH_MAX || /\p{Cc}/u.test(path))
    throw new Error(BAD_ASIDE_PATH);
  if (!path.startsWith("/")) throw new Error(BAD_ASIDE_PATH);
  const last = path.split("/").pop();
  if (last !== "aside") throw new Error(BAD_ASIDE_PATH);
  if (path.split("/").some((part) => part === ".." || part === "."))
    throw new Error(BAD_ASIDE_PATH);
  return path;
}

/**
 * Reads the Aside settings from a file that may be old or edited by hand.
 * Anything that does not fit reads as off.
 */
export function cleanAsideSettings(raw: unknown): AsideSettings | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  const { on, cliPath } = raw as { on?: unknown; cliPath?: unknown };
  let path: string | undefined;
  try {
    path = checkAsidePath(cliPath);
  } catch {
    path = undefined;
  }
  if (on !== true && !path) return undefined;
  return { on: on === true, ...(path ? { cliPath: path } : {}) };
}

/** Checks a change sent by the page. Throws a plain sentence when it does not fit. */
export function asidePatch(raw: unknown): AsideSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error("That is not allowed.");
  const { on, cliPath } = raw as { on?: unknown; cliPath?: unknown };
  if (typeof on !== "boolean") throw new Error("That is not allowed.");
  const path = checkAsidePath(cliPath);
  return { on, ...(path ? { cliPath: path } : {}) };
}
