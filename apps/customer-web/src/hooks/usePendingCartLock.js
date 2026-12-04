import { useSyncExternalStore } from "react";
import { useAuth } from "../context/AuthContext";
import { getPendingPayment, subscribeToPendingPayment } from "../utils/checkoutIdempotency";

export function usePendingCartLock() {
  const { user, checkoutExpiredUserId } = useAuth();
  const userId = user?.id || checkoutExpiredUserId;
  const getPendingOrderId = () => getPendingPayment(userId)?.razorpay_order_id ||
    getPendingPayment()?.razorpay_order_id || null;
  const locked = Boolean(useSyncExternalStore(subscribeToPendingPayment, getPendingOrderId, () => null));
  return { locked, isLocked: () => Boolean(getPendingOrderId()) };
}
