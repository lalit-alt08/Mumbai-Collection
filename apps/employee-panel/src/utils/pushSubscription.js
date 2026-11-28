import { getVapidPublicKey, subscribeToPush, unsubscribeFromPush } from "../services/employeeApi.js";

/**
 * Converts a URL-safe Base64 VAPID public key string into a Uint8Array
 * required by PushManager.subscribe.
 */
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const getServiceWorkerRegistrationWithTimeout = async (timeoutMs = 1500) => {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  let timerId = null;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => {
        timerId = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
};

/**
 * Checks current push notification capability and subscription status.
 */
export const getPushSubscriptionState = async () => {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { supported: false, permission: "unsupported", subscribed: false };
  }

  const permission = "Notification" in window ? Notification.permission : "default";

  try {
    const registration = await getServiceWorkerRegistrationWithTimeout();
    const subscription = await registration?.pushManager?.getSubscription?.();
    return {
      supported: true,
      permission,
      subscribed: Boolean(subscription),
      endpoint: subscription?.endpoint || null,
    };
  } catch (err) {
    return {
      supported: true,
      permission,
      subscribed: false,
      error: err?.message || String(err),
    };
  }
};

/**
 * Registers Web Push subscription for background order alerts when phone screen is locked.
 * Synchronizes with backend employee push endpoint.
 */
export const registerPushNotificationService = async () => {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { supported: false, subscribed: false, reason: "push_unsupported" };
  }

  try {
    const registration = await getServiceWorkerRegistrationWithTimeout(3000);
    if (!registration) {
      return {
        supported: true,
        subscribed: false,
        reason: "service_worker_unavailable",
        error: "Notification worker did not initialize. Please reload and try again.",
      };
    }
    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      const publicKey = await getVapidPublicKey();
      if (!publicKey) {
        return { supported: true, subscribed: false, reason: "missing_public_key" };
      }

      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    if (subscription) {
      await subscribeToPush(subscription.toJSON());
      return { supported: true, subscribed: true, subscription };
    }
  } catch (err) {
    return { supported: true, subscribed: false, error: err?.message || String(err) };
  }

  return { supported: true, subscribed: false };
};

/**
 * Unregisters the device push subscription on logout or account switch.
 * Removes this device from the backend and the browser's PushManager.
 */
export const unsubscribeDevicePush = async ({ signal } = {}) => {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { success: true };
  }

  try {
    if (signal?.aborted) return { success: false };
    const registration = await getServiceWorkerRegistrationWithTimeout();
    if (signal?.aborted) return { success: false };
    const subscription = await registration?.pushManager?.getSubscription?.();
    if (signal?.aborted) return { success: false };

    if (subscription) {
      const results = await Promise.allSettled([
        unsubscribeFromPush(subscription.endpoint, { signal }),
        subscription.unsubscribe(),
      ]);
      return { success: results.every(({ status }) => status === "fulfilled") };
    }

    return { success: true };
  } catch (err) {
    console.warn("[WebPush] Device unsubscribe encountered warning:", err);
    return { success: false, error: err?.message || String(err) };
  }
};

export const unregisterPushNotificationService = unsubscribeDevicePush;
