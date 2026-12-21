import { type ExperimentalThreadHeaderTitleProps, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useSidebarThreads } from "../sidebar/bb-sdk";
import { useDispatcherGroupsData } from "./bb-sdk";

const LABEL = "Beesk";
const NARROW = "640px";

// Beesk mark: a hive cell with bee stripes, drawn for Beesk and shared with icons/beesk.svg. Strokes follow currentColor.
function BeeMark() {
  return (
    <svg
      className="bb-beesk-mark"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 2.5l7.5 4.4v10.2L12 21.5l-7.5-4.4V6.9z" />
      <path d="M4.5 10.6h15M4.5 14h15" />
    </svg>
  );
}

// Wide: icon and label in a rounded chip. Narrow: icon only, in a circle. The active tab gets a tonal
// fill of the Beesk clay colour, no outline; keyboard focus keeps its own visible ring.
const STYLE = `
.bb-beesk-tab{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 8px;border-radius:6px;font-size:13px;line-height:16px;white-space:nowrap;text-decoration:none;color:var(--muted-foreground,currentColor);}
.bb-beesk-mark{flex:none;color:color-mix(in srgb,var(--beesk-brand,#a0553a) 70%,var(--muted-foreground,currentColor));}
.bb-beesk-tab:hover{background:color-mix(in srgb,currentColor 8%,transparent);color:var(--foreground,currentColor);}
.bb-beesk-tab[aria-current=page]{background:color-mix(in srgb,var(--beesk-brand,#a0553a) 22%,transparent);color:var(--foreground,currentColor);}
.bb-beesk-tab[aria-current=page] .bb-beesk-mark{color:var(--beesk-brand,#a0553a);}
.bb-beesk-tab:focus-visible{outline:2px solid var(--ring,currentColor);outline-offset:2px;}
@media (max-width:${NARROW}){
.bb-beesk-tab{width:28px;padding:0;border-radius:50%;}
.bb-beesk-label{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;}
}
@media (prefers-reduced-motion:no-preference){.bb-beesk-tab{transition:background-color .12s;}}
`;

/**
 * Header title slot: one tab that jumps to the current dispatcher.
 * The dispatcher id is the thread the user chose (`bb beesk dispatcher set`, or the
 * "Set this thread as the dispatcher" command); the server invalidates the read when
 * it changes, so the tab follows without a reload. No unpin button, no capsule.
 * On other threads the thread's own title stays next to the tab, because this
 * slot replaces the header title.
 */
export function DispatcherTab({ threadId }: ExperimentalThreadHeaderTitleProps) {
  const { threads } = useSidebarThreads();
  const dispatcherId = useDispatcherGroupsData(true)?.thread;
  const navigate = useBbNavigate();
  const dispatcher = threads.find((thread) => thread.id === dispatcherId && !thread.isArchived && !thread.isHidden);
  const current = threads.find((thread) => thread.id === threadId);
  const title = current?.displayTitle ?? "";
  if (!dispatcher) return <span data-dispatcher-title="">{title}</span>;

  const active = dispatcher.id === threadId;
  return (
    <span
      data-dispatcher-title=""
      style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0, maxWidth: "100%" }}
    >
      <style>{STYLE}</style>
      <a
        className="bb-beesk-tab"
        data-dispatcher-tab=""
        href={dispatcher.href}
        title={dispatcher.displayTitle}
        aria-current={active ? "page" : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          if (!active) navigate.toThread(dispatcher.id);
        }}
      >
        <BeeMark />
        <span className="bb-beesk-label">{LABEL}</span>
      </a>
      {active ? null : (
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
      )}
    </span>
  );
}
