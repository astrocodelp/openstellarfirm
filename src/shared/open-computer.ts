/**
 * NVIDIA's Open Computer Agent (NOCA) works the screen, browser and terminal
 * of a separate machine the person linked to one of its sandboxes. The app
 * hands it one whole task through its own command line program, `noca`. It is
 * off until the person turns it on, and the app never installs NOCA.
 *
 * Pure: the settings page, the chat and the main process all read these.
 */
import { checkProgramPath, PROGRAM_PATH_MAX } from "./program-path";

/** NVIDIA's quickstart. Opened by name, never typed. */
export const OPEN_COMPUTER_DOCS_URL =
  "https://docs.nvidia.com/noca/docs/quickstart";

/** What the assistant's instructions and the chat call it. */
export const OPEN_COMPUTER_LABEL = "Open Computer";

/** The longest program path the app keeps. */
export const OPEN_COMPUTER_PATH_MAX = PROGRAM_PATH_MAX;

/** NOCA's sandbox names: lowercase letters, digits and hyphens. */
export const SANDBOX_NAME_MAX = 19;
const SANDBOX_NAME = /^[a-z0-9][a-z0-9-]{0,18}$/;

export interface OpenComputerSettings {
  /** Off until the person turns it on. */
  on: boolean;
  /** The NOCA sandbox that holds the linked machine. */
  sandbox?: string;
  /** The full path to `noca`. Missing means the usual places. */
  cliPath?: string;
  /**
   * True: one Approve starts the whole task. Missing or false: NOCA asks
   * before each step, and each answer asks the person again.
   */
  wholeTask?: boolean;
}

/** What the app found out about NOCA on this computer. */
export interface OpenComputerStatus {
  state: "off" | "missing" | "no-sandbox" | "failed" | "ready";
  /** One plain sentence for the settings page. */
  message: string;
  version?: string;
}

export const BAD_NOCA_PATH =
  "Give the full path to the noca program, such as /home/you/.local/bin/noca.";

export const BAD_SANDBOX_NAME =
  "A sandbox name is up to 19 lowercase letters, digits or hyphens, starting with a letter or digit.";

/** A full path ending in `/noca`, or undefined for "look for it". */
export function checkNocaPath(value: unknown): string | undefined {
  return checkProgramPath(value, "noca", BAD_NOCA_PATH);
}

/** A sandbox name `noca` can be given, or undefined when none is set. */
export function checkSandboxName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(BAD_SANDBOX_NAME);
  const name = value.trim();
  if (name === "") return undefined;
  if (!SANDBOX_NAME.test(name)) throw new Error(BAD_SANDBOX_NAME);
  return name;
}

function orNone<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/**
 * Reads the settings from a file that may be old or edited by hand. What
 * does not fit reads as off or absent.
 */
export function cleanOpenComputerSettings(
  raw: unknown,
): OpenComputerSettings | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  const value = raw as Record<string, unknown>;
  const sandbox = orNone(() => checkSandboxName(value.sandbox));
  const cliPath = orNone(() => checkNocaPath(value.cliPath));
  const on = value.on === true;
  if (!on && !sandbox && !cliPath) return undefined;
  return {
    on,
    ...(sandbox ? { sandbox } : {}),
    ...(cliPath ? { cliPath } : {}),
    ...(value.wholeTask === true ? { wholeTask: true } : {}),
  };
}

/** Checks a change sent by the page. Throws a plain sentence when it does not fit. */
export function openComputerPatch(raw: unknown): OpenComputerSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error("That is not allowed.");
  const value = raw as Record<string, unknown>;
  if (typeof value.on !== "boolean") throw new Error("That is not allowed.");
  if (value.wholeTask !== undefined && typeof value.wholeTask !== "boolean")
    throw new Error("That is not allowed.");
  const sandbox = checkSandboxName(value.sandbox);
  const cliPath = checkNocaPath(value.cliPath);
  return {
    on: value.on,
    ...(sandbox ? { sandbox } : {}),
    ...(cliPath ? { cliPath } : {}),
    ...(value.wholeTask === true ? { wholeTask: true } : {}),
  };
}

/**
 * One example task for each ready-made assistant, shown in the docs, in
 * Settings and, while Open Computer is on, as a starter in an empty chat.
 */
export const OPEN_COMPUTER_IDEAS: readonly { persona: string; idea: string }[] =
  [
    {
      persona: "Accountant",
      idea: "In the desktop accounting software, export the profit and loss report for last quarter as a spreadsheet. Change and post nothing, and tell me where the file is.",
    },
    {
      persona: "Architect",
      idea: "Open the drawing in the CAD program on that computer, list the layers and the room areas it shows, and export a PDF. Do not edit or save over the drawing.",
    },
    {
      persona: "Coder",
      idea: "On the test machine, build the project, run its tests and report the failing ones with their exact output. Do not commit, push or install anything system-wide.",
    },
    {
      persona: "Copywriter",
      idea: "Open the newsletter draft in the desktop publishing program and check where the headlines and body text overflow or wrap badly. Report each place and change nothing.",
    },
    {
      persona: "Designer",
      idea: "Open the design file in the drawing program on that computer and export each artboard as a PNG into a new folder. Leave the original file unchanged.",
    },
    {
      persona: "DJ",
      idea: "In the music library program, make a list of tracks with a missing tempo or key and save it as a CSV. Do not edit, move or delete any track.",
    },
    {
      persona: "Executive assistant",
      idea: "In the desktop calendar, list next week's meetings with their times and attendees and flag clashes. Do not accept, move, delete or send anything.",
    },
    {
      persona: "Journalist",
      idea: "In the public records program or site on that computer, look up the filings for the name I give and save a list with dates and where each was found. Do not sign in or pay.",
    },
    {
      persona: "Legal",
      idea: "Open the contract in the word processor on that computer and list every tracked change and comment with its author. Accept, reject and save nothing.",
    },
    {
      persona: "Marketing",
      idea: "Open our landing page in a browser there, at desktop and phone widths, and save a screenshot of each with a note of anything broken. Submit no forms.",
    },
    {
      persona: "Mechanical engineer",
      idea: "Open the part in FreeCAD, read its mass and bounding box, and save a STEP copy under a new name. Say which material and units the mass assumes.",
    },
    {
      persona: "Model Trainer",
      idea: "On the training machine, check the GPU, free disk space and the last lines of the training log, and report them. Do not start, stop or change any job.",
    },
    {
      persona: "Online shop",
      idea: "In the shop's desktop inventory program, export the stock list and mark items below the reorder level in a new spreadsheet. Change no stock or price.",
    },
    {
      persona: "Open Computer",
      idea: "Open the file manager on that computer, list the ten largest files in the Downloads folder with their sizes and dates, and delete nothing.",
    },
    {
      persona: "Planner",
      idea: "Open the project file in the desktop planning program, list the tasks due in the next two weeks and the ones already late, and change no dates.",
    },
    {
      persona: "Product owner",
      idea: "Walk through the sign-up flow in the test build of our app, note each step and where it is unclear or fails, and save screenshots. Use test data only.",
    },
    {
      persona: "Recruiting",
      idea: "In the desktop applicant tracker, export the open roles and how many candidates are at each stage, as counts with no names. Move and message nobody.",
    },
    {
      persona: "Researcher",
      idea: "Step through the library catalogue that has no API, search for my topic and save the matching records with title, authors, year and link to a CSV.",
    },
    {
      persona: "Sales",
      idea: "In the desktop customer program, export the deals with no activity in 30 days and their last note. Edit no record and send nothing.",
    },
    {
      persona: "Scientist",
      idea: "On the lab virtual machine, open the images I list in Fiji or the instrument viewer, measure them, and save a CSV with the measurements and the settings used.",
    },
    {
      persona: "Support",
      idea: "Follow the customer's steps in our desktop app on the Windows test machine and note exactly where it fails, with a screenshot. Use a test account.",
    },
    {
      persona: "Tutor",
      idea: "Open the exercise in the maths or coding program on that computer, work through the steps I give, and save a screenshot of each to explain them.",
    },
    {
      persona: "Writer",
      idea: "Open my manuscript in the word processor there, export it as a PDF and list the headings with their page numbers. Do not change the manuscript.",
    },
  ];

/** The starter for an assistant: its persona's idea by name, else a general one. */
export function openComputerIdea(assistantName: string): string {
  const name = assistantName.trim().toLowerCase();
  const found =
    OPEN_COMPUTER_IDEAS.find((i) => i.persona.toLowerCase() === name) ??
    OPEN_COMPUTER_IDEAS.find((i) => i.persona === OPEN_COMPUTER_LABEL);
  return found?.idea ?? "";
}
