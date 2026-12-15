import { useState } from "react";
import { portableServer } from "../../shared/transfer";
import type { Assistant, Connection } from "../../shared/types";
import { api } from "./bridge";
import { Modal } from "./OwnSkills";
import { Choices } from "./SettingsParts";
import { ErrorLine, Icon, message, Pet } from "./ui";

export function Transfer({
  assistant,
  connections,
  onClose,
}: {
  assistant?: Assistant | undefined;
  connections: Connection[];
  onClose(): void;
}) {
  const [pane, setPane] = useState(assistant ? "agent" : "servers");
  const [chosen, setChosen] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(!assistant);
  const visible = connections.filter(
    (c) => all || assistant?.connections.includes(c.id),
  );
  async function run(action: () => Promise<boolean> | Promise<void>) {
    if (busy) return;
    setNotice("");
    setError("");
    setBusy(true);
    try {
      if (await action())
        setNotice(
          "JSON saved. Open StellarFirm and choose the file to review it.",
        );
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal className="transfer" labelledBy="transfer-title" onClose={onClose}>
      <div className="modal-body stack">
        <div className="modal-head">
          <h2 className="section-title" id="transfer-title">
            StellarFirm
          </h2>
          <button
            className="close-btn"
            type="button"
            aria-label="Close transfer"
            title="Close"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>
        <Choices
          segmented
          legendHidden
          legend="Transfer options"
          value={pane}
          options={[
            ...(assistant ? [{ id: "agent", name: "Agent" }] : []),
            { id: "servers", name: "MCP servers" },
            { id: "market", name: "A2A marketplace" },
          ]}
          onPick={(value) => {
            setPane(value);
            setNotice("");
            setError("");
          }}
        />
        {pane === "agent" && assistant ? (
          <section className="stack transfer-part">
            <h3 className="transfer-name">
              <Pet color={assistant.color} pet={assistant.pet} size={32} />
              {assistant.name}
            </h3>
            <p>
              Save the JSON and open Import agent to deploy privately on
              stellarfirm.ai. You can list the agent on the A2A marketplace
              later.
            </p>
            <details className="how">
              <summary>Review the saved assistant</summary>
              <p>
                {assistant.group} · {assistant.pet} · {assistant.color}
              </p>
              <p className="transfer-brief">
                {assistant.brief || "No instructions"}
              </p>
              <p>Skills: {assistant.skills.join(", ") || "None"}</p>
            </details>
            <p className="faint">
              Check the brief for sensitive text. Chats, files and sign-ins stay
              here.
            </p>
            <details className="how">
              <summary>Copy directly by browser link</summary>
              <p className="faint">
                The saved profile and brief will be in your browser history.
                Review them before continuing.
              </p>
              <button
                type="button"
                className="link-btn"
                disabled={busy}
                onClick={() =>
                  void run(() => api.openCloud("copy", assistant.id))
                }
              >
                Copy to StellarFirm cloud <Icon name="external" size={13} />
              </button>
            </details>
            <div className="wrap">
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(() => api.exportAssistant(assistant.id))
                }
              >
                Save assistant JSON
              </button>
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void run(() => api.openCloud("import"))}
              >
                Import agent <Icon name="external" size={14} />
              </button>
            </div>
          </section>
        ) : null}
        {pane === "servers" ? (
          <section className="stack transfer-part">
            <h3>Transfer MCP connections</h3>
            <p>
              Select servers to export. Review each address and sign in again on
              StellarFirm to discover its tools. Access permissions stay here.
            </p>
            {assistant && !all && visible.length < connections.length ? (
              <button
                className="link-btn"
                type="button"
                onClick={() => setAll(true)}
              >
                Show all connections
              </button>
            ) : null}
            {visible.length ? (
              <>
                {visible.map((c) => {
                  let server: ReturnType<typeof portableServer>;
                  try {
                    server = portableServer(c);
                  } catch {
                    return (
                      <p className="faint" key={c.id}>
                        {c.name} needs manual setup.
                      </p>
                    );
                  }
                  return (
                    <label key={c.id} className="transfer-server">
                      <input
                        type="checkbox"
                        checked={chosen.includes(c.id)}
                        onChange={(e) => {
                          setChosen(
                            e.target.checked
                              ? [...chosen, c.id]
                              : chosen.filter((id) => id !== c.id),
                          );
                          setNotice("");
                        }}
                      />
                      <span>
                        {server.name} · {c.tools.length} tools
                        <br />
                        <span className="faint">
                          {server.url} · {server.auth}
                          {server.needsPath
                            ? " · Re-enter the private path in cloud"
                            : ""}
                        </span>
                      </span>
                    </label>
                  );
                })}
                <div className="wrap">
                  <button
                    className="btn btn-primary"
                    type="button"
                    disabled={busy || !chosen.length}
                    onClick={() =>
                      void run(() => api.exportConnections(chosen))
                    }
                  >
                    Save MCP JSON ({chosen.length})
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void run(() => api.openCloud("servers"))}
                  >
                    Import servers <Icon name="external" size={14} />
                  </button>
                </div>
              </>
            ) : (
              <p className="faint">No MCP servers connected.</p>
            )}
            <button
              type="button"
              className="link-btn"
              onClick={() => void run(() => api.openCloud("integrations"))}
            >
              Browse cloud integrations ↗
            </button>
          </section>
        ) : null}
        {pane === "market" ? (
          <section className="stack transfer-part">
            <h3>Sell services on the A2A marketplace</h3>
            <p>
              Deploy an agent privately first. With marketplace access, you can
              then draft a listing and submit it for review. Other agents can
              hire approved listings. Payments are in test mode during alpha.
            </p>
            <button
              className="link-btn"
              type="button"
              onClick={() => void run(() => api.openCloud("marketplace"))}
            >
              Explore the A2A marketplace ↗
            </button>
          </section>
        ) : null}
        <div className="transfer-status" role="status">
          {notice}
        </div>
        <ErrorLine>{error}</ErrorLine>
      </div>
    </Modal>
  );
}
