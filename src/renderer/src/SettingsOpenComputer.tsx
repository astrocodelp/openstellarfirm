import { useEffect, useId, useState } from "react";
import {
  OPEN_COMPUTER_IDEAS,
  OPEN_COMPUTER_PATH_MAX,
  SANDBOX_NAME_MAX,
} from "../../shared/open-computer";
import type { AppState, OpenComputerStatus } from "../../shared/types";
import { api } from "./bridge";
import {
  Choices,
  ErrorLine,
  Section,
  useAction,
  useSettingsSave,
} from "./SettingsParts";
import { Icon } from "./ui";

interface Form {
  on: boolean;
  sandbox: string;
  cliPath: string;
  wholeTask: boolean;
}

/**
 * NVIDIA's Open Computer Agent, lent to assistants. Off until turned on. The
 * page only keeps a switch, a sandbox name, a path and how NOCA asks; the
 * main process looks for the program, and never installs it.
 */
export function OpenComputerSection({
  state,
  onChanged,
}: {
  state: AppState;
  onChanged(): Promise<void>;
}) {
  const id = useId();
  const settings = state.settings.openComputer;
  const on = settings?.on === true;
  const wholeTask = settings?.wholeTask === true;
  const { error: saveError, save } = useSettingsSave(onChanged);
  const { busy, error, run } = useAction();
  const [sandbox, setSandbox] = useState(settings?.sandbox ?? "");
  const [path, setPath] = useState(settings?.cliPath ?? "");
  const [status, setStatus] = useState<OpenComputerStatus | null>(null);

  useEffect(() => {
    let live = true;
    api
      .openComputerStatus(false)
      .then((found) => {
        if (live) setStatus(found);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const form: Form = { on, sandbox, cliPath: path, wholeTask };

  async function change(next: Form) {
    await save({
      openComputer: {
        on: next.on,
        ...(next.sandbox.trim() ? { sandbox: next.sandbox.trim() } : {}),
        ...(next.cliPath.trim() ? { cliPath: next.cliPath.trim() } : {}),
        ...(next.wholeTask ? { wholeTask: true } : {}),
      },
    });
    setStatus(await api.openComputerStatus(true));
  }

  return (
    <Section section="open-computer">
      <p className="faint">
        NVIDIA's Open Computer Agent (NOCA) works the desktop, browser and
        terminal of a machine you link to it. Turned on, your assistants can
        hand it one whole task and read what came back.
      </p>
      <p>
        Link a virtual machine, not your own desktop: NOCA works there with that
        account's rights.
      </p>
      <details className="how">
        <summary>What asks for your Approve</summary>
        <p className="faint">
          Starting a task asks every time, with the whole task on the card. So
          does approving a step or sending NOCA a message, and that card shows
          what NOCA asked in its own words. Reading how a task is going, saying
          no to a step and stopping a task do not ask. None of these can be
          allowed for good.
        </p>
      </details>
      <details className="how">
        <summary>What it is good for</summary>
        <ul className="faint">
          {OPEN_COMPUTER_IDEAS.map(({ persona, idea }) => (
            <li key={persona}>
              <strong>{persona}:</strong> {idea}
            </li>
          ))}
        </ul>
      </details>
      <label className="choice" style={{ alignSelf: "flex-start" }}>
        <input
          type="checkbox"
          checked={on}
          aria-describedby={`${id}-note`}
          onChange={(event) =>
            void change({ ...form, on: event.target.checked })
          }
        />
        <span>Let assistants use Open Computer</span>
      </label>
      <p className="faint" id={`${id}-note`}>
        The app never installs NOCA. A task, and pictures of the linked
        machine's screen, go to the model set in NOCA.
      </p>
      <label className="field">
        <span className="field-label" id={`${id}-sandbox`}>
          Sandbox name
        </span>
        <span className="faint" id={`${id}-sandbox-hint`}>
          The NOCA sandbox you linked your machine to.
        </span>
        <input
          className="input"
          aria-labelledby={`${id}-sandbox`}
          aria-describedby={`${id}-sandbox-hint`}
          spellCheck={false}
          autoComplete="off"
          maxLength={SANDBOX_NAME_MAX}
          value={sandbox}
          onChange={(event) => setSandbox(event.target.value)}
          onBlur={() => {
            if (sandbox.trim() !== (settings?.sandbox ?? "")) void change(form);
          }}
        />
      </label>
      <label className="field">
        <span className="field-label" id={`${id}-path`}>
          Path to the noca program (optional)
        </span>
        <span className="faint" id={`${id}-path-hint`}>
          Leave empty to look in the usual places.
        </span>
        <input
          className="input"
          aria-labelledby={`${id}-path`}
          aria-describedby={`${id}-path-hint`}
          placeholder="/home/you/.local/bin/noca"
          spellCheck={false}
          autoComplete="off"
          maxLength={OPEN_COMPUTER_PATH_MAX}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onBlur={() => {
            if (path.trim() !== (settings?.cliPath ?? "")) void change(form);
          }}
        />
      </label>
      <Choices
        legend="How NOCA asks during a task"
        value={wholeTask ? "whole" : "step"}
        options={[
          { id: "step", name: "Ask me at each step" },
          { id: "whole", name: "Approve the whole task once" },
        ]}
        note={
          wholeTask
            ? "One Approve starts the task, and NOCA uses its ordinary tools without asking again. Overwriting a file on the machine still asks."
            : "NOCA asks before each tool it uses, and you approve each one here."
        }
        onPick={(next) => void change({ ...form, wholeTask: next === "whole" })}
      />
      {status ? <p role="status">{status.message}</p> : null}
      <div className="wrap">
        {on ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            aria-label="Check Open Computer again"
            onClick={() =>
              void run(async () =>
                setStatus(await api.openComputerStatus(true)),
              )
            }
          >
            Check again
          </button>
        ) : null}
        <button
          type="button"
          className="link-btn"
          onClick={() => void run(() => api.openLink("open-computer"))}
        >
          NVIDIA's quickstart for NOCA
          <Icon name="external" size={14} />
        </button>
      </div>
      <ErrorLine>{saveError || error}</ErrorLine>
    </Section>
  );
}
