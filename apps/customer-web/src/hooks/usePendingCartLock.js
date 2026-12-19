import { useSyncExternalStore } from "react";
import { useAuth } from "../context/AuthContext";
import { getPendingPayment, subscribeToPendingPayment, PENDING_CART_EDIT_BLOCKED } from "../utils/checkoutIdempotency";

export { PENDING_CART_EDIT_BLOCKED };

export function usePendingCartLock() {
  const { user, checkoutExpiredUserId } = useAuth();
  const userId = user?.id || checkoutExpiredUserId;
  const getPendingOrderId = () => getPendingPayment(userId)?.razorpay_order_id ||
    getPendingPayment()?.razorpay_order_id || null;
  const pendingOrderId = useSyncExternalStore(subscribeToPendingPayment, getPendingOrderId, () => null);
  const locked = Boolean(pendingOrderId);
  return {
    locked,
    lockIdentity: pendingOrderId ? `${userId || "legacy"}:${pendingOrderId}` : null,
    getLockIdentity: () => {
      const id = getPendingOrderId();
      return id ? `${userId || "legacy"}:${id}` : null;
    },
    isLocked: () => Boolean(getPendingOrderId()),
    blockCartChange: () => {
      if (!getPendingOrderId()) return false;
      window.dispatchEvent(new Event(PENDING_CART_EDIT_BLOCKED));
      return true;
    },
  };
}
