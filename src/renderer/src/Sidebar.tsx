import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { plainLine } from "../../shared/markdown";
import type { Assistant } from "../../shared/types";
import { SearchGlyph } from "./Palette";
import { Icon, Nova, Pet } from "./ui";

import "./shell.css";

interface SidebarProps {
  drafts: Record<string, string>;
  assistants: Assistant[];
  selected: string | null;
  /** The assistants that are answering right now. */
  busy: Set<string>;
  /** The assistants with a step that waits for the person. */
  waiting: Set<string>;
  /** The assistants with an update from a check that has not been seen. */
  unread: Set<string>;
  showCloudCard: boolean;
  /** True while Settings is open, so its button in the foot reads as the current place. */
  settingsOpen: boolean;
  onSelect(id: string): void;
  onNew(): void;
  onImport(): void;
  /** Opens Settings, where the app is set up: models, connections, mail and the rest. */
  onSettings(): void;
  /** The key that opens Settings, as this computer writes it, such as "Ctrl ,". */
  settingsKeys?: { text: string; aria: string };
  onCloud(): void;
  onHideCloudCard(): void;
  /** A quiet notice above the foot, such as "a new version is available". */
  notice?: ReactNode;
  /** Opens Find anything, for people who do not use the shortcut. */
  onFind?: () => void;
  /** The shortcut as this computer writes it, such as "Ctrl K". */
  findKeys?: { text: string; aria: string };
}

/**
 * One highlight behind the open assistant's row. It moves to the row that is
 * opened, so the eye follows the change instead of seeing two rows blink.
 * Placed by measuring the row; only its transform and opacity change.
 */
function useRowHighlight(selected: string | null, rows: unknown) {
  const scroll = useRef<HTMLElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: place it again when the rows change
  useLayoutEffect(() => {
    const box = scroll.current;
    const el = mark.current;
    if (!box || !el) return;
    const place = () => {
      const row = selected
        ? box.querySelector<HTMLElement>(`[data-row="${CSS.escape(selected)}"]`)
        : null;
      if (!row) {
        el.dataset.shown = "false";
        return;
      }
      el.style.height = `${row.offsetHeight}px`;
      el.style.transform = `translateY(${row.offsetTop}px)`;
      // The first placement, and one after the row was hidden, does not glide.
      if (el.dataset.shown !== "true") {
        el.dataset.glide = "false";
        el.getBoundingClientRect();
      }
      el.dataset.shown = "true";
      requestAnimationFrame(() => {
        el.dataset.glide = "true";
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    return () => observer.disconnect();
  }, [selected, rows]);
  return { scroll, mark };
}

export function Sidebar(props: SidebarProps) {
  const { assistants, selected, busy, waiting, unread } = props;
  const [compact, setCompact] = useState(false);
  const toggleLabel = compact ? "Expand sidebar" : "Collapse sidebar";
  const highlight = useRowHighlight(selected, assistants);
  // Groups keep the order in which their first assistant was made.
  const groups = [...new Set(assistants.map((a) => a.group))];
  const line = (a: Assistant) => {
    if (waiting.has(a.id)) return "Waiting for your Approve";
    if (busy.has(a.id)) return "Working…";
    if (unread.has(a.id)) return "New update from a check";
    if (props.drafts[a.id]?.trim()) return "Unsent draft";
    // A line saved by an older version may still carry Markdown marks.
    return a.lastLine ? plainLine(a.lastLine) : "No messages yet";
  };
  return (
    <aside
      className="sidebar"
      aria-label="Sidebar"
      data-compact={compact || undefined}
    >
      <div className="sidebar-head">
        <Nova size={28} />
        <div className="brand-name">OpenStellarFirm</div>
        <button
          type="button"
          className="nav-item rail-toggle"
          aria-expanded={!compact}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => setCompact(!compact)}
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="16" height="14" rx="3" />
            <path d="M8 3v14" />
          </svg>
        </button>
      </div>
      <div className="sidebar-actions">
        {props.onFind ? (
          <button
            type="button"
            className="nav-item find-btn"
            aria-label="Find anything"
            title={compact ? "Find anything" : undefined}
            aria-keyshortcuts={props.findKeys?.aria}
            onClick={props.onFind}
          >
            <SearchGlyph size={16} />
            <span className="rail-label">Find anything</span>
            {props.findKeys ? (
              <span className="kbd" aria-hidden="true">
                {props.findKeys.text}
              </span>
            ) : null}
          </button>
        ) : null}
        <button
          type="button"
          className="nav-item"
          aria-label="New assistant"
          title={compact ? "New assistant" : undefined}
          onClick={props.onNew}
        >
          <Icon name="plus" size={17} />
          <span className="rail-label">New assistant</span>
        </button>
        <button
          type="button"
          className="nav-item rail-import"
          aria-label="Import an assistant file"
          title="Import an assistant file"
          onClick={props.onImport}
        >
          <Icon name="upload" size={16} />
        </button>
      </div>

      <nav
        ref={highlight.scroll}
        className="sidebar-scroll"
        aria-label="Your assistants"
      >
        <div
          ref={highlight.mark}
          className="row-highlight"
          aria-hidden="true"
        />
        {groups.map((group) => (
          <section key={group} aria-label={group}>
            <div className="group-label">{group}</div>
            {assistants
              .filter((a) => a.group === group)
              .map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="row"
                  data-row={a.id}
                  title={compact ? `${a.name} · ${line(a)}` : a.name}
                  aria-label={compact ? `${a.name}, ${line(a)}` : undefined}
                  aria-current={a.id === selected ? "true" : undefined}
                  onClick={() => props.onSelect(a.id)}
                >
                  <Pet
                    size={28}
                    pet={a.pet}
                    color={a.color}
                    busy={busy.has(a.id) && !waiting.has(a.id)}
                  />
                  <span className="row-text">
                    <span className="row-name">{a.name}</span>
                    <span className="row-line">{line(a)}</span>
                  </span>
                  {waiting.has(a.id) ? (
                    <span className="dot" role="img" aria-label="Needs you" />
                  ) : unread.has(a.id) ? (
                    <span
                      className="dot dot-update"
                      role="img"
                      aria-label="New update"
                    />
                  ) : null}
                </button>
              ))}
          </section>
        ))}

        <div className="sidebar-end">
          {props.showCloudCard ? (
            <section
              className="rail-cloud"
              aria-label="StellarFirm A2A marketplace"
            >
              <button
                type="button"
                className="nav-item"
                aria-label="Deploy or list an agent on the StellarFirm A2A marketplace"
                title="Deploy or list an agent on the StellarFirm A2A marketplace"
                onClick={props.onCloud}
              >
                <Icon name="cloud" size={17} />
                <span className="row-text">
                  <span className="row-name">A2A marketplace</span>
                  <span className="row-line">Deploy or list an agent</span>
                </span>
              </button>
              {!compact ? (
                <button
                  type="button"
                  className="nav-item rail-dismiss"
                  aria-label="Hide marketplace shortcut"
                  title="Hide marketplace shortcut"
                  onClick={props.onHideCloudCard}
                >
                  <Icon name="close" size={14} />
                </button>
              ) : null}
            </section>
          ) : null}
          {compact && props.notice ? (
            <button
              type="button"
              className="nav-item"
              aria-label="Show available update"
              title="Show available update"
              onClick={() => setCompact(false)}
            >
              <Icon name="download" size={17} />
            </button>
          ) : (
            props.notice
          )}
        </div>
      </nav>

      {/*
       * One quiet row. The sidebar is for the assistants; everything that sets
       * the app up (models, connections, mail, moving or backing up) is a page
       * of Settings.
       */}
      <div className="sidebar-foot">
        <button
          type="button"
          className="nav-item settings-btn"
          aria-label="Settings"
          title={compact ? "Settings" : undefined}
          aria-current={props.settingsOpen ? "page" : undefined}
          aria-keyshortcuts={props.settingsKeys?.aria}
          onClick={props.onSettings}
        >
          <Icon name="gear" size={17} />
          <span className="rail-label">Settings</span>
          {props.settingsKeys ? (
            <span className="kbd" aria-hidden="true">
              {props.settingsKeys.text}
            </span>
          ) : null}
        </button>
      </div>
    </aside>
  );
}
