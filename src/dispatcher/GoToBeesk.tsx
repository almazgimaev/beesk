import { useGoToBeesk } from "./useGoToBeesk";

/** Renders nothing; keeps the "Go to Beesk" command handler mounted with the sidebar. */
export function GoToBeesk() {
  useGoToBeesk();
  return null;
}
