// What the tasks module needs to know about the dispatcher's task groups. The
// dispatcher module supplies it (see useTaskGroups.ts, the one file that imports
// from src/dispatcher); until it does, or when no dispatcher is chosen, every
// child task falls to the "auto" rule: the default group.

export const SECTIONS = ["work", "personal"] as const;
export type Section = (typeof SECTIONS)[number];

export interface TaskGroupsSource {
  /** The thread the user chose as the dispatcher, or null. */
  thread: string | null;
  /** Explicit group per child thread. */
  categories: Readonly<Record<string, Section>>;
  /** User-defined display labels. */
  labels: Readonly<Record<Section, string>>;
  /** Group of a child without an explicit one (the "auto" rule). */
  defaultGroup: Section;
}

export const AUTO_GROUPS: TaskGroupsSource = {
  thread: null,
  categories: {},
  labels: { work: "Work", personal: "Personal" },
  defaultGroup: "work",
};
