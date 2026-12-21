import { useBbNavigate, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBeeskListMounted } from "../sidebar/lib/list-presence";
import { isWorking, useSidebarThreads, useTaskColors } from "./bb-sdk";
import { buildSections, flatten, type ModelThread } from "./model";
import type { TaskColor } from "./palette";
import { fitCount } from "./lib/fit";
import { markStripMounted, setStripState } from "./lib/strip-store";
import { GroupMenu, STATE_TEXT, StateMark, ago } from "./TaskStripParts";
import { useStripState } from "./useStripState";
import { useTaskGroups } from "./useTaskGroups";

/** Measures hidden copies of every chip and the slot width; returns how many chips to show. */
function useFitCount(keys: string) {
  const slotRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const measure = measureRef.current;
    if (!slot || !measure) return;
    const run = () => {
      const widths = Array.from(measure.children, (el) => (el as HTMLElement).offsetWidth);
      setCount(fitCount(widths, slot.clientWidth));
    };
    run();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(run);
    observer.observe(slot);
    return () => observer.disconnect();
  }, [keys]);
  return { slotRef, measureRef, count };
}

/**
 * One compact row under the chat header: group switch on the left, the tasks
 * of the selected group on the right (needs input, then running, then the
 * rest). The full list opens with the chevron or the "Tasks: toggle full list"
 * command. Shown only in a chat whose direct children have task colours, so
 * every other chat keeps bb's normal header.
 */
export function TaskStrip({ threadId }: ExperimentalThreadHeaderRowProps) {
  const sidebar = useSidebarThreads();
  const navigate = useBbNavigate();
  const { section, expanded } = useStripState();
  const beeskSelected = useBeeskListMounted(); // nothing draws or queries unless Beesk is the selected list
  const directKids = beeskSelected ? sidebar.threads.filter((thread) => thread.parentThreadId === threadId) : [];
  const colors = useTaskColors(directKids.map((thread) => thread.id));
  const isTaskChat = directKids.some((thread) => {
    const entry = colors?.[thread.id];
    return entry !== undefined && entry !== null && !entry.archived;
  });
  const groups = useTaskGroups(isTaskChat);
  useEffect(() => (isTaskChat ? markStripMounted(threadId) : undefined), [isTaskChat, threadId]);
  const sections = useMemo(
    () => buildSections(sidebar.threads as readonly ModelThread[], threadId, { groups, isWorking }),
    [sidebar.threads, threadId, groups],
  );
  const listId = useId();
  const view = sections[section];
  const label = groups.labels[section];
  const fit = useFitCount(
    `${view.tasks.map((node) => `${node.thread.id}:${node.thread.displayTitle}:${node.state}`).join("|")}|${expanded}`,
  );
  if (!isTaskChat) return null;

  const colorOf = (id: string): TaskColor | undefined => {
    const entry = colors?.[id];
    return entry && !entry.archived ? entry.color : undefined;
  };
  const open = (id: string) => {
    if (expanded) setStripState({ expanded: false });
    navigate.toThread(id);
  };
  const chips = view.tasks.slice(0, fit.count);
  const rest = view.tasks.length - chips.length;
  const summary =
    view.total === 0
      ? `No ${label} tasks`
      : [
          `${view.total} tasks`,
          view.input ? `${view.input} needs input` : null,
          view.running ? `${view.running} running` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <div className="beesk-tasks-strip" role="region" aria-label="Tasks">
      <div className="beesk-tasks-bar">
        <GroupMenu sections={sections} section={section} labels={groups.labels} />
        {expanded || view.total === 0 ? (
          <span className="beesk-tasks-summary">{summary}</span>
        ) : (
          <div ref={fit.slotRef} className="beesk-tasks-slot">
            <div ref={fit.measureRef} aria-hidden className="beesk-tasks-measure">
              {view.tasks.map((node) => (
                <span key={node.thread.id} className="beesk-tasks-btn beesk-tasks-chip">
                  <StateMark node={node} color={colorOf(node.thread.id)} />
                  <span>{node.thread.displayTitle}</span>
                </span>
              ))}
            </div>
            {chips.map((node) => (
              <button
                key={node.thread.id}
                type="button"
                onClick={() => open(node.thread.id)}
                title={`${node.thread.displayTitle} · ${node.thread.indicatorLabel ?? STATE_TEXT[node.state]}`}
                className="beesk-tasks-btn beesk-tasks-chip"
              >
                <StateMark node={node} color={colorOf(node.thread.id)} />
                <span>{node.thread.displayTitle}</span>
              </button>
            ))}
            {rest > 0 ? (
              <span className="beesk-tasks-more" title={`${rest} more`}>
                +{rest}
              </span>
            ) : null}
          </div>
        )}
        <button
          type="button"
          onClick={() => setStripState({ expanded: !expanded })}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={expanded ? "Collapse task list" : `Show all ${label} tasks`}
          title={expanded ? "Collapse" : "Show all"}
          className="beesk-tasks-btn beesk-tasks-toggle"
        >
          {expanded ? "▴" : "▾"}
        </button>
      </div>
      {expanded ? (
        <ul id={listId} aria-label={`${label} tasks`} className="beesk-tasks-list">
          {view.total === 0 ? (
            <li className="beesk-tasks-empty">No {label} tasks.</li>
          ) : (
            flatten(view.tasks).map((node) => (
              <li key={node.thread.id}>
                <button
                  type="button"
                  onClick={() => open(node.thread.id)}
                  style={{ "--beesk-task-depth": node.depth - 1 } as React.CSSProperties}
                  className="beesk-tasks-btn beesk-tasks-row"
                >
                  {node.depth > 1 ? (
                    <span aria-hidden className="beesk-tasks-muted">
                      ↳
                    </span>
                  ) : null}
                  <StateMark node={node} color={node.depth === 1 ? colorOf(node.thread.id) : undefined} />
                  <span className="beesk-tasks-row-title">{node.thread.displayTitle}</span>
                  {node.state === "idle" ? (
                    <span className="beesk-tasks-muted">idle {ago(node.thread.updatedAt)}</span>
                  ) : null}
                  <span className="beesk-tasks-sr">{node.thread.indicatorLabel ?? STATE_TEXT[node.state]}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
