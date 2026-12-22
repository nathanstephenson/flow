import { useState } from "react";

import { SettingsGroup, SettingsRow, SettingsRows } from "@/components/settings-parts.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { notificationsSupported, setNotificationsEnabled, useNotificationsEnabled } from "@/notifications.ts";

export function NotificationSettings() {
  const enabled = useNotificationsEnabled();
  const [blocked, setBlocked] = useState(() => notificationsSupported && Notification.permission === "denied");

  const toggle = async (on: boolean): Promise<void> => {
    if (on && (await Notification.requestPermission()) !== "granted") {
      setBlocked(true);
      return;
    }
    setBlocked(false);
    setNotificationsEnabled(on);
  };

  return (
    <SettingsGroup id="notifications" title="Notifications">
      <SettingsRows>
        <SettingsRow
          label="Notify when an Agent Session needs attention"
          hint={
            !notificationsSupported
              ? "Not allowed on this address. Use localhost or HTTPS."
              : blocked
                ? "Blocked in browser settings."
                : "This browser only, while the Flow tab is hidden."
          }
        >
          <Switch
            aria-label="Notify when an Agent Session needs attention"
            checked={enabled && !blocked}
            disabled={!notificationsSupported}
            onCheckedChange={(on) => void toggle(on)}
          />
        </SettingsRow>
      </SettingsRows>
    </SettingsGroup>
  );
}
