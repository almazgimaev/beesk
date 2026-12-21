import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { SECTIONS, type Section, type TaskGroupsSource } from "./groups-source";
import type { SectionView, TaskNode, TaskState } from "./model";
import type { TaskColor } from "./palette";
import { setStripState } from "./lib/strip-store";

export const STATE_TEXT: Record<TaskState, string> = {
  input: "Needs input",
  running: "Running",
  error: "Error",
  idle: "Idle",
};

export function StateMark({ node, color }: { node: TaskNode; color?: TaskColor | undefined }) {
  if (node.state === "running") {
    return <span role="img" aria-label="Running" className="beesk-tasks-mark beesk-tasks-mark-run" />;
  }
  if (node.state === "input" || node.state === "error") {
    return <span className={`beesk-tasks-badge beesk-tasks-badge-${node.state}`}>{STATE_TEXT[node.state]}</span>;
  }
  return <span aria-hidden className="beesk-tasks-mark beesk-tasks-mark-idle" data-beesk-task-color={color} />;
}

export function ago(ms: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

function Counts({ view }: { view: SectionView }) {
  return (
    <>
      {view.running > 0 ? (
        <span className="beesk-tasks-count beesk-tasks-count-run" aria-label={`${view.running} running`}>
          {view.running}
        </span>
      ) : null}
      {view.input > 0 ? (
        <span className="beesk-tasks-count beesk-tasks-count-input" aria-label={`${view.input} needs input`}>
          {view.input}
        </span>
      ) : null}
    </>
  );
}

/**
 * Group picker: shows the active group with its counts. A menu (menuitemradio)
 * lists both groups. Keyboard: Enter/Space/ArrowDown open, arrows/Home/End move,
 * Enter/Space pick, Escape/Tab close; focus returns to the trigger.
 */
export function GroupMenu({
  sections,
  section,
  labels,
}: {
  sections: Record<Section, SectionView>;
  section: Section;
  labels: TaskGroupsSource["labels"];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
  const focusItem = (index: number) => items()[(index + SECTIONS.length) % SECTIONS.length]?.focus();
  useEffect(() => {
    if (!menuOpen) return;
    focusItem(SECTIONS.indexOf(section));
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);
  const close = (refocus: boolean) => {
    setMenuOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const pick = (next: Section) => {
    setStripState({ section: next });
    close(true);
  };
  const onTriggerKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setMenuOpen(true);
    }
  };
  const onMenuKey = (event: KeyboardEvent) => {
    const index = items().indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(SECTIONS.length - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") close(false);
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        aria-label={`Task group: ${labels[section]}. Change group`}
        onClick={() => setMenuOpen((open) => !open)}
        onKeyDown={onTriggerKey}
        className="beesk-tasks-btn beesk-tasks-group"
      >
        {labels[section]}
        <Counts view={sections[section]} />
      </button>
      <span aria-hidden className="beesk-tasks-sep" />
      {menuOpen ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Task group"
          onKeyDown={onMenuKey}
          className="beesk-tasks-menu"
        >
          {SECTIONS.map((entry) => (
            <button
              key={entry}
              type="button"
              role="menuitemradio"
              aria-checked={entry === section}
              tabIndex={-1}
              onClick={() => pick(entry)}
              className="beesk-tasks-menu-item"
            >
              <span aria-hidden className="beesk-tasks-menu-check">
                {entry === section ? "✓" : ""}
              </span>
              <span className={`beesk-tasks-menu-label${entry === section ? " beesk-tasks-menu-selected" : ""}`}>
                {labels[entry]}
              </span>
              <Counts view={sections[entry]} />
              <span className="beesk-tasks-muted">{sections[entry].total}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
