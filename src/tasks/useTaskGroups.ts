import { useDispatcherGroupsData } from "../dispatcher/bb-sdk";
import { AUTO_GROUPS, type TaskGroupsSource } from "./groups-source";

/**
 * The dispatcher's task groups, or the "auto" rule while there is nothing to
 * read (no dispatcher chosen, query not answered yet or failed). This is the
 * only file of the tasks module that imports from src/dispatcher.
 */
export function useTaskGroups(enabled: boolean): TaskGroupsSource {
  const groups = useDispatcherGroupsData(enabled);
  return groups ?? AUTO_GROUPS;
}
