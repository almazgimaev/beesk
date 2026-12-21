import { PortLinkSettings } from "../sidebar/PortLinkSettings";
import { SettingsSection, type SaveStatus } from "../sidebar/settings-ui";

export function DeviceSettings({ status, onSaved }: { status?: SaveStatus; onSaved: () => void }) {
  return (
    <SettingsSection title="This device" status={status}>
      <PortLinkSettings onSaved={onSaved} />
    </SettingsSection>
  );
}
