import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { createContext, type ReactNode, useCallback, useContext, useId, useMemo } from "react";
import { Icon } from "../sidebar/components/Icon";
import { projectCollapseCodec } from "../sidebar/lib/inbox-preference-codecs";
import { STORAGE_KEYS } from "../sidebar/lib/storage-keys";
import { usePersistedPreference } from "../sidebar/lib/use-persisted-preference";
import type { DispatcherGroups as DispatcherGroupsData } from "./contract";
import type { TaskGroup } from "./groups";
import { useDispatcherGroupsData } from "./bb-sdk";

type Group = TaskGroup;
type Disclosure = Group | "dispatcher";

interface DispatcherState {
  id: string;
  categories: Record<string, Group>;
  labels: DispatcherGroupsData["labels"];
  defaultGroup: Group;
  collapsed: ReadonlySet<string>;
  toggle: (key: Disclosure) => void;
}

const DispatcherContext = createContext<DispatcherState | null>(null);

export function DispatcherGroupsProvider({
  threads,
  children,
}: {
  threads: readonly PluginSidebarThread[];
  children: ReactNode;
}) {
  const data = useDispatcherGroupsData(threads.some((thread) => thread.isPinned));
  const id = threads.find((thread) => thread.isPinned && !thread.isArchived && thread.id === data?.thread)?.id;
  const [collapsed, setCollapsed] = usePersistedPreference(STORAGE_KEYS.dispatcherCollapse.key, projectCollapseCodec);
  const toggle = useCallback(
    (key: Disclosure) => {
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [setCollapsed],
  );
  const value = useMemo(
    () =>
      id && data
        ? { id, categories: data.categories, labels: data.labels, defaultGroup: data.defaultGroup, collapsed, toggle }
        : null,
    [id, data, collapsed, toggle],
  );
  return <DispatcherContext.Provider value={value}>{children}</DispatcherContext.Provider>;
}

export function useDispatcherGroups(parentId: string | null | undefined) {
  const dispatcher = useContext(DispatcherContext);
  return dispatcher?.id === parentId ? dispatcher : null;
}

export function useDispatcherExpansion(ordinary: ReadonlySet<string>, toggleOrdinary: (id: string) => void) {
  const dispatcher = useContext(DispatcherContext);
  const expandedChildParentIds = useMemo(() => {
    if (!dispatcher) return ordinary;
    const expanded = new Set(ordinary);
    if (dispatcher.collapsed.has("dispatcher")) expanded.delete(dispatcher.id);
    else expanded.add(dispatcher.id);
    return expanded;
  }, [ordinary, dispatcher]);

  const toggleChildExpansion = useCallback(
    (id: string) => {
      if (dispatcher?.id === id) dispatcher.toggle("dispatcher");
      else toggleOrdinary(id);
    },
    [dispatcher, toggleOrdinary],
  );
  return { expandedChildParentIds, toggleChildExpansion };
}

export function DispatcherGroups({
  id,
  threads,
  renderChildren,
}: {
  id?: string;
  threads: readonly PluginSidebarThread[];
  renderChildren: (threads: readonly PluginSidebarThread[]) => ReactNode;
}) {
  const dispatcher = useContext(DispatcherContext);
  const disclosureId = useId();
  if (!dispatcher) return null;

  // A child with no explicit group goes to the user's default group. Groups are labels the user
  // chooses; nothing is guessed from project or section names.
  const rows: Record<Group, PluginSidebarThread[]> = { work: [], personal: [] };
  for (const thread of threads) rows[dispatcher.categories[thread.id] ?? dispatcher.defaultGroup].push(thread);

  return (
    <div id={id} className="ml-4 mt-1 border-l border-border" onContextMenu={(event) => event.stopPropagation()}>
      {(["work", "personal"] as const).map((group) => {
        const expanded = !dispatcher.collapsed.has(group);
        const listId = `${disclosureId}-${group}`;
        return (
          <div key={group}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => dispatcher.toggle(group)}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name={expanded ? "ChevronDown" : "ChevronRight"} className="size-3" aria-hidden />
              {dispatcher.labels[group]}
              <span className="ml-auto tabular-nums">{rows[group].length}</span>
            </button>
            <ul id={listId} aria-label={dispatcher.labels[group]} hidden={!expanded} data-child-thread-list="sidebar">
              {expanded ? renderChildren(rows[group]) : null}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
