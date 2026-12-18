import type { PluginListenerHandle } from '@capacitor/core';
import { isNativeApp, TravelNative } from './nativeApp';

/** System notifications for price reminders.
 * In the Android app the WebView has no browser Notification API, so the
 * reminder goes through the native TravelNative plugin (its own
 * "Lembretes de preço" channel). On the web the browser API is used when the
 * person already allowed it. Permission is cached so the reminder logic can
 * decide synchronously whether a notification will reach the driver. */
let nativeGranted: boolean | null = null;

function webNotificationsGranted() {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

/** Reads the current permission without prompting. */
export async function refreshPriceNotificationPermission(): Promise<boolean> {
  if (!isNativeApp()) return webNotificationsGranted();
  try {
    const status = await TravelNative.checkPermissions();
    nativeGranted = status.notifications === 'granted';
  } catch { nativeGranted = false; }
  return nativeGranted;
}

export function canNotifyPriceReminder(): boolean {
  return isNativeApp() ? nativeGranted === true : webNotificationsGranted();
}

/** Asks for permission; only call from an explicit user action (the settings switch). */
export async function requestPriceNotificationPermission(): Promise<boolean> {
  try {
    if (isNativeApp()) {
      const status = await TravelNative.requestPermissions({ permissions: ['notifications'] });
      nativeGranted = status.notifications === 'granted';
      return nativeGranted;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
  } catch { /* the in-app banner still works */ }
  return canNotifyPriceReminder();
}

/** Shows the notification. Returns false when it cannot reach the driver,
 * so the caller keeps the in-app banner as the fallback. */
export function showPriceReminderNotification(id: string, title: string, body: string, onOpen: () => void): boolean {
  if (!canNotifyPriceReminder()) return false;
  if (isNativeApp()) {
    void TravelNative.notifyPriceReminder({ id, title, body })
      .then(result => { if (!result.shown) nativeGranted = false; })
      .catch(() => { nativeGranted = false; });
    return true;
  }
  try {
    const notification = new Notification(title, { body, tag: `price-reminder-${id}` });
    notification.onclick = () => { window.focus(); onOpen(); notification.close(); };
    return true;
  } catch { return false; }
}

/** Tap on a native notification: the app reopens with that place's id. */
export function onPriceReminderOpened(listener: (id: string) => void): () => void {
  if (!isNativeApp()) return () => {};
  let handle: PluginListenerHandle | undefined, removed = false;
  void TravelNative.addListener('priceReminderOpened', event => { if (event?.id) listener(String(event.id)); })
    .then(value => { if (removed) void value.remove(); else handle = value; })
    .catch(() => {});
  return () => { removed = true; void handle?.remove(); };
}
