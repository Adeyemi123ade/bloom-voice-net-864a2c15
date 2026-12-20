import { Capacitor } from "@capacitor/core";
import { PushNotifications, type PushNotificationSchema } from "@capacitor/push-notifications";

// The number on the ChiChat icon is Android counting the alerts still in the
// notification bar. Once ChiChat is open, its message and missed-call alerts
// have been seen in the app, so they go; otherwise the icon keeps showing
// 3 or 4 for things already read. Alerts for a call ringing or in progress
// are never touched. (Newer Android app versions also clear message alerts
// themselves; this covers every installed version, and missed calls.)

const MISSED_TITLES = new Set(["Missed voice call", "Missed video call"]);

/** A ChiChat message or missed-call alert, never one for a live call. */
export function isSeenAlert(n: Pick<PushNotificationSchema, "title" | "data">): boolean {
  if (n.title && MISSED_TITLES.has(n.title)) return true;
  const template = (n.data as Record<string, unknown> | undefined)?.["android.template"];
  return typeof template === "string" && template.includes("MessagingStyle");
}

let busy = false;

export async function clearSeenAlerts(): Promise<void> {
  if (busy || !Capacitor.isNativePlatform()) return;
  busy = true;
  try {
    const { notifications } = await PushNotifications.getDeliveredNotifications();
    const seen = notifications.filter(isSeenAlert);
    if (seen.length) await PushNotifications.removeDeliveredNotifications({ notifications: seen });
  } catch {
    /* an older app without this: nothing to do */
  } finally {
    busy = false;
  }
}

let started = false;

/** Clear them now and each time ChiChat comes back on screen. */
export function startClearingSeenAlerts(): void {
  if (started || typeof document === "undefined" || !Capacitor.isNativePlatform()) return;
  started = true;
  void clearSeenAlerts();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void clearSeenAlerts();
  });
}
