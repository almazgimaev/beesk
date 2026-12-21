import { SettingsSection } from "../sidebar/settings-ui";
import { type DispatcherControl, ReminderGroup } from "./DispatcherControlSettings";
import { TelegramSettings } from "./TelegramSettings";

/** Everything that tells you something is waiting: in-app reminders, desktop notifications, Telegram. */
export function NotificationSettings({ control }: { control: DispatcherControl }) {
  return (
    <SettingsSection title="Notifications">
      <ReminderGroup control={control} />
      <TelegramSettings />
    </SettingsSection>
  );
}
