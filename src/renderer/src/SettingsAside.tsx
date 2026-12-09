import { useEffect, useId, useState } from "react";
import { ASIDE_PATH_MAX } from "../../shared/aside";
import type { AppState, AsideStatus } from "../../shared/types";
import { api } from "./bridge";
import {
  ErrorLine,
  Section,
  useAction,
  useSettingsSave,
} from "./SettingsParts";
import { Icon } from "./ui";

/**
 * Aside, the person's agentic browser, lent to assistants. Off until turned
 * on. The page only names a path and a switch; the main process looks for the
 * program, checks it is signed in, and never installs it.
 */
export function AsideSection({
  state,
  onChanged,
}: {
  state: AppState;
  onChanged(): Promise<void>;
}) {
  const id = useId();
  const settings = state.settings.aside;
  const on = settings?.on === true;
  const { error: saveError, save } = useSettingsSave(onChanged);
  const { busy, error, run } = useAction();
  const [path, setPath] = useState(settings?.cliPath ?? "");
  const [status, setStatus] = useState<AsideStatus | null>(null);

  useEffect(() => {
    let live = true;
    api
      .asideStatus(false)
      .then((found) => {
        if (live) setStatus(found);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  async function change(next: { on: boolean; cliPath: string }) {
    await save({
      aside: {
        on: next.on,
        ...(next.cliPath.trim() ? { cliPath: next.cliPath.trim() } : {}),
      },
    });
    setStatus(await api.asideStatus(true));
  }

  const notReady =
    status &&
    (status.state === "missing" ||
      status.state === "signed-out" ||
      status.state === "failed");

  return (
    <Section section="aside">
      <p className="faint">
        Aside is a browser for the Mac with its own agent. Turned on, your
        assistants can use it through Aside's command line program, on this
        computer.
      </p>
      <details className="how">
        <summary>What asks for your Approve</summary>
        <p className="faint">
          Listing Aside's browser profiles and searching Aside's memory run on
          their own, unless the answer has already read something from outside,
          when they ask first. Running Aside's browser agent on your logged-in
          sites (exec) and running code in your real browser (repl) ask every
          time, with everything the assistant would send shown on the card.
          Neither can be allowed for good.
        </p>
      </details>
      <label className="choice" style={{ alignSelf: "flex-start" }}>
        <input
          type="checkbox"
          checked={on}
          aria-describedby={`${id}-note`}
          onChange={(event) =>
            void change({ on: event.target.checked, cliPath: path })
          }
        />
        <span>Let assistants use Aside</span>
      </label>
      <p className="faint" id={`${id}-note`}>
        The app never installs Aside. Aside gets only what an assistant sends
        it, after any Approve.
      </p>
      <label className="field">
        <span className="field-label" id={`${id}-path`}>
          Path to the aside program (optional)
        </span>
        <span className="faint" id={`${id}-path-hint`}>
          Leave empty to look in the usual places. Aside's Settings, Developers
          shows the full path.
        </span>
        <input
          className="input"
          aria-labelledby={`${id}-path`}
          aria-describedby={`${id}-path-hint`}
          placeholder="/Users/you/.local/bin/aside"
          spellCheck={false}
          autoComplete="off"
          maxLength={ASIDE_PATH_MAX}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onBlur={() => {
            if (path.trim() !== (settings?.cliPath ?? ""))
              void change({ on, cliPath: path });
          }}
        />
      </label>
      {status ? (
        <p role="status">
          {status.message}
          {status.state === "ready" && status.tools?.length
            ? ` Tools: ${status.tools.join(", ")}.`
            : ""}
        </p>
      ) : null}
      <div className="wrap">
        {on ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            aria-label="Check Aside again"
            onClick={() =>
              void run(async () => setStatus(await api.asideStatus(true)))
            }
          >
            Check again
          </button>
        ) : null}
        {notReady || !on ? (
          <button
            type="button"
            className="link-btn"
            onClick={() => void run(() => api.openLink("aside"))}
          >
            How to install Aside's command line program
            <Icon name="external" size={14} />
          </button>
        ) : null}
      </div>
      <ErrorLine>{saveError || error}</ErrorLine>
    </Section>
  );
}
