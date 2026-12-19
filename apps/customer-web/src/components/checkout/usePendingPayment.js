import { getFriendlyErrorMessage } from "../../utils/errorMessage.js";
import { useState, useRef, useEffect, useEffectEvent, useCallback } from "react";
import { checkPaymentStatus, cancelPaymentOrder } from "../../services/paymentService.js";
import { canPollPaymentStatus, createPaymentStatusSchedule, describePaymentStatus, isCheckoutCancellationConfirmed, PAYMENT_DELAYED_MESSAGE, PAYMENT_PROCESSING_MESSAGE } from "../../utils/paymentStatus.js";
import {
  PENDING_CART_EDIT_BLOCKED,
  PENDING_PAYMENT_STATUS_REQUESTED,
  getPendingPayment,
  setPendingPayment,
  clearPendingPayment,
  clearCheckoutIdempotencyKey,
  retireCheckoutIdempotencyKey,
  buildOrderSuccessNavigationState,
} from "../../utils/checkoutIdempotency.js";

const MANUAL_CHECK_COOLDOWN_MS = 2000;
const PAYMENT_STATUS_CHECK_ERROR = "Couldn’t check payment status. Please check again.";

function stopPolling(timerRef) {
  clearTimeout(timerRef.current);
  timerRef.current = null;
}

function clearManualCheck(manualCheckRef) {
  clearTimeout(manualCheckRef.current?.timer);
  manualCheckRef.current = null;
}

export function usePendingPayment({
  user,
  checkoutExpiredUserId,
  isAuthenticated,
  handleSessionExpired,
  navigate,
  refreshCart,
  setError,
  setCheckoutOutcome = setError,
  setUnconfirmedQuote,
  idempotencyKeyRef,
  activeOrderRef,
  activeUserRef,
}) {
  const [isPersistentPending, setIsPersistentPending] = useState(false);
  const [checkingPendingStatus, setCheckingPendingStatus] = useState(false);
  const [manualCheck, setManualCheck] = useState(null);
  const [cancellingPending, setCancellingPending] = useState(false);
  const [sessionExpiredPending, setSessionExpiredPending] = useState(false);
  const [pendingStatusFeedback, setPendingStatusFeedback] = useState("");
  const [recoveryError, setRecoveryError] = useState(null);
  const [cancelPermission, setCancelPermission] = useState(null);
  const [isPaymentUnpaid, setIsPaymentUnpaid] = useState(false);
  const [isConfirmingOrder, setIsConfirmingOrder] = useState(false);
  const [isRefundPending, setIsRefundPending] = useState(false);
  const pollTimerRef = useRef(null);
  const pollScheduleRef = useRef(null);
  const statusRequestRef = useRef(null);
  const statusRequestSequenceRef = useRef(0);
  const manualCheckRef = useRef(null);
  const cancelRequestRef = useRef(null);
  const recoveryRequestedRef = useRef(null);

  const setPaymentRecoveryError = useCallback((message, orderId) => {
    setRecoveryError((current) => {
      if (message) return { orderId, message };
      return current?.orderId === orderId ? null : current;
    });
  }, []);

  const verifyPendingOrder = useCallback(
    async (trigger = "manual") => {
      const requestUserId = user?.id;
      if (
        (requestUserId && String(activeUserRef?.current) !== String(requestUserId)) ||
        (!requestUserId && activeUserRef?.current != null)
      ) {
        return;
      }
      const stored = getPendingPayment(requestUserId || checkoutExpiredUserId);
      if (!stored || !stored.razorpay_order_id) {
        statusRequestSequenceRef.current += 1;
        statusRequestRef.current = null;
        stopPolling(pollTimerRef);
        pollScheduleRef.current = null;
        setCheckingPendingStatus(false);
        clearManualCheck(manualCheckRef);
        setManualCheck(null);
        setIsPersistentPending(false);
        setIsConfirmingOrder(false);
        setIsRefundPending(false);
        recoveryRequestedRef.current = null;
        if (activeOrderRef) activeOrderRef.current = null;
        return;
      }

      if (!isAuthenticated || !requestUserId) {
        statusRequestSequenceRef.current += 1;
        statusRequestRef.current = null;
        stopPolling(pollTimerRef);
        setCheckingPendingStatus(false);
        clearManualCheck(manualCheckRef);
        setManualCheck(null);
        return;
      }

      const requestOrderId = stored.razorpay_order_id;
      const identity = `${requestUserId}:${requestOrderId}`;
      if (trigger === "recovery") recoveryRequestedRef.current = identity;
      if (cancelRequestRef.current || (trigger !== "manual" && !canPollPaymentStatus())) return;
      if (trigger === "manual") {
        if (manualCheckRef.current?.identity === identity) return;
        clearManualCheck(manualCheckRef);
        manualCheckRef.current = { identity };
        setManualCheck({ identity, phase: "checking" });
      }
      // Show feedback for an explicit tap even if this checkout already has a check in flight.
      if (statusRequestRef.current === identity) return;

      if (pollScheduleRef.current?.identity !== identity) {
        pollScheduleRef.current = { identity, schedule: createPaymentStatusSchedule() };
      }
      const { schedule } = pollScheduleRef.current;
      if (!["manual", "recovery"].includes(trigger) && !schedule.canCheckAutomatically()) return;

      const isSameCheckout = () =>
        pollScheduleRef.current?.schedule === schedule &&
        String(activeUserRef?.current) === String(requestUserId) &&
        getPendingPayment(requestUserId)?.razorpay_order_id === requestOrderId;

      const scheduleCheck = (kind, delay) => {
        stopPolling(pollTimerRef);
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null;
          if (isSameCheckout() && canPollPaymentStatus()) void verifyPendingOrder(kind);
        }, delay);
      };

      const resumeDelay = ["resume", "recovery"].includes(trigger) ? schedule.resumeDelay() : 0;
      if (resumeDelay > 0) {
        scheduleCheck(trigger, resumeDelay);
        return;
      }
      stopPolling(pollTimerRef);
      schedule.recordCheck();
      const requestSequence = ++statusRequestSequenceRef.current;
      statusRequestRef.current = identity;
      recoveryRequestedRef.current = null;
      if (activeOrderRef) activeOrderRef.current = requestOrderId;
      const isCurrentAttempt = () =>
        requestSequence === statusRequestSequenceRef.current &&
        isSameCheckout() &&
        activeOrderRef?.current === requestOrderId;

      let continueRecovery = false;
      // Query payment finalization state by Razorpay order ID FIRST
      try {
        setCheckingPendingStatus(true);
        const res = await checkPaymentStatus(requestOrderId);
        if (!isCurrentAttempt()) return;
        setSessionExpiredPending(false);
        const outcome = describePaymentStatus(res);
        continueRecovery = ["processing", "confirming", "refund_pending", "unknown"].includes(outcome.state) &&
          (!stored.support_required || ["confirming", "refund_pending"].includes(outcome.state));
        if (outcome.state !== "unknown") {
          setPaymentRecoveryError("", requestOrderId);
        }
        const canMarkUnpaid = outcome.state === "unpaid" && !stored.support_required;
        setCancelPermission(canMarkUnpaid && res.can_cancel === true
          ? { userId: String(requestUserId), orderId: requestOrderId }
          : null);
        setIsPaymentUnpaid(canMarkUnpaid);
        const confirmationDelayed = outcome.state === "confirming" && res.confirmation_delayed === true;
        if (["confirming", "refund_pending"].includes(outcome.state) &&
            (stored.support_required || Boolean(stored.confirmation_delayed) !== confirmationDelayed)) {
          setPendingPayment({ ...stored, support_required: false, confirmation_delayed: confirmationDelayed, message: outcome.message }, requestUserId);
          setError("");
        }

        if (outcome.state === "confirmed") {
          clearPendingPayment(requestUserId);
          clearCheckoutIdempotencyKey(requestUserId);
          activeOrderRef.current = null;
          refreshCart().catch(() => {});
          navigate(`/order-success/${res.order_id}`, {
            state: buildOrderSuccessNavigationState({
              userId: requestUserId,
              orderId: res.order_id,
              status: res.orderStatus || "Processing",
            }),
            replace: true,
          });
          return;
        }

        if (outcome.state === "review") {
          setIsConfirmingOrder(false);
          setIsRefundPending(false);
          const pending = getPendingPayment(requestUserId);
          if (pending) {
            setPendingPayment(
              {
                ...pending,
                support_required: true,
                message: outcome.message,
              },
              requestUserId
            );
          }
          setIsPersistentPending(true);
          setError(outcome.message);
          return;
        }

        if (outcome.state === "refund_pending") {
          setIsConfirmingOrder(false);
          setIsRefundPending(true);
          setPendingStatusFeedback(outcome.message);
          setError("");
        } else if (outcome.state === "refunded" || outcome.state === "ended") {
          await refreshCart().catch(() => {});
          if (!isCurrentAttempt()) return;
          clearPendingPayment(requestUserId);
          const nextKey = retireCheckoutIdempotencyKey(requestUserId);
          if (idempotencyKeyRef) idempotencyKeyRef.current = nextKey;
          activeOrderRef.current = null;
          const finalMsg = outcome.message;
          setIsRefundPending(false);
          setIsConfirmingOrder(false);
          setCheckoutOutcome(finalMsg);
          setPendingStatusFeedback(finalMsg);
          setIsPersistentPending(false);
          return;
        } else {
          setIsRefundPending(false);
          setIsConfirmingOrder(outcome.state === "confirming");
          setPendingStatusFeedback(outcome.message);
          if (outcome.state === "unpaid") {
            if (!canMarkUnpaid || !stored.gatewayDismissed || res.can_cancel !== true) return;
            const cancelled = await cancelPaymentOrder(requestOrderId);
            if (!isCurrentAttempt()) return;
            if (isCheckoutCancellationConfirmed(cancelled)) {
              await refreshCart().catch(() => {});
              if (!isCurrentAttempt()) return;
              clearPendingPayment(requestUserId);
              const nextKey = retireCheckoutIdempotencyKey(requestUserId);
              if (idempotencyKeyRef) idempotencyKeyRef.current = nextKey;
              activeOrderRef.current = null;
              setIsPersistentPending(false);
              setIsPaymentUnpaid(false);
              setCancelPermission(null);
              setPendingStatusFeedback("");
              setUnconfirmedQuote?.(null);
              setCheckoutOutcome("Checkout cancelled. You can edit your cart.");
              return;
            }
            if (cancelled?.support_required) {
              setCancelPermission(null);
              setIsPaymentUnpaid(false);
              setPendingStatusFeedback("");
              setPendingPayment({ ...stored, support_required: true, message: PAYMENT_DELAYED_MESSAGE }, requestUserId);
              setError(PAYMENT_DELAYED_MESSAGE);
              setIsPersistentPending(true);
              return;
            }
            setCancelPermission(null);
            setIsPaymentUnpaid(false);
            continueRecovery = true;
            setPendingStatusFeedback("Couldn’t confirm cancellation. Check payment status again.");
          }
        }
      } catch (err) {
        if (!isCurrentAttempt()) return;
        setCancelPermission(null);
        setIsPaymentUnpaid(false);
        if (err?.response?.status === 401) {
          setSessionExpiredPending(true);
          setError("");
          setPaymentRecoveryError("", requestOrderId);
          handleSessionExpired?.({ checkout: true });
          return;
        }
        setPaymentRecoveryError(PAYMENT_STATUS_CHECK_ERROR, requestOrderId);
        setPendingStatusFeedback(PAYMENT_STATUS_CHECK_ERROR);
        continueRecovery = !stored.support_required && (!err?.response?.status || err.response.status >= 500);
      } finally {
        if (requestSequence === statusRequestSequenceRef.current) {
          statusRequestRef.current = null;
          if (["manual", "recovery"].includes(trigger) && continueRecovery && isCurrentAttempt()) {
            schedule.restartIfExhausted();
          }
          if (!continueRecovery) recoveryRequestedRef.current = null;
          if (recoveryRequestedRef.current === identity && continueRecovery && isCurrentAttempt()) {
            scheduleCheck("recovery", schedule.resumeDelay());
          }
          if (String(activeUserRef?.current) === String(requestUserId)) {
            setCheckingPendingStatus(false);
            const manual = manualCheckRef.current;
            if (manual?.identity === identity && manual.timer === undefined) {
              if (isSameCheckout()) {
                setManualCheck({ identity, phase: "cooldown" });
                manual.timer = setTimeout(() => {
                  if (manualCheckRef.current !== manual) return;
                  manualCheckRef.current = null;
                  setManualCheck(null);
                }, MANUAL_CHECK_COOLDOWN_MS);
              } else {
                clearManualCheck(manualCheckRef);
                setManualCheck(null);
              }
            }
          }
        }
      }

      if (!isCurrentAttempt() || !canPollPaymentStatus() || recoveryRequestedRef.current === identity) return;

      const delay = schedule.retryDelay();
      setIsPersistentPending(delay === undefined);
      if (delay !== undefined) scheduleCheck("scheduled", delay);
    },
    [navigate, refreshCart, user?.id, isAuthenticated, checkoutExpiredUserId, handleSessionExpired, activeOrderRef, activeUserRef, idempotencyKeyRef, setError, setCheckoutOutcome, setPaymentRecoveryError, setUnconfirmedQuote]
  );

  const cancelPendingCheckout = async (onRetryReady) => {
    const requestUserId = user?.id;
    if (!isAuthenticated || !requestUserId || String(activeUserRef.current) !== String(requestUserId)) return;
    const pending = getPendingPayment(requestUserId);
    const requestOrderId = pending?.razorpay_order_id;
    if (!requestOrderId || pending.support_required || cancelRequestRef.current || statusRequestRef.current ||
        cancelPermission?.userId !== String(requestUserId) || cancelPermission?.orderId !== requestOrderId ||
        (activeOrderRef.current && activeOrderRef.current !== requestOrderId)) return;

    const request = Symbol();
    cancelRequestRef.current = request;
    activeOrderRef.current = requestOrderId;
    const isCurrentAttempt = () =>
      cancelRequestRef.current === request &&
      String(activeUserRef.current) === String(requestUserId) &&
      activeOrderRef.current === requestOrderId &&
      getPendingPayment(requestUserId)?.razorpay_order_id === requestOrderId;

    let confirmedCancellation = false;
    let resumeRecovery = false;
    try {
      stopPolling(pollTimerRef);
      setCancelPermission(null);
      setIsPaymentUnpaid(false);
      setCancellingPending(true);
      setError("");
      setPaymentRecoveryError("", requestOrderId);
      const result = await cancelPaymentOrder(requestOrderId);
      if (!isCurrentAttempt()) return;

      if (result?.status === 401) {
        setSessionExpiredPending(true);
        handleSessionExpired?.({ checkout: true });
        return;
      }

      if (!isCheckoutCancellationConfirmed(result)) {
        resumeRecovery = !result?.support_required && (
          ["PAYMENT_PROCESSING", "CHECKOUT_ALREADY_PAID", "PAYMENT_ALREADY_CAPTURED"].includes(result?.code) ||
          !result?.status || result.status >= 500
        );
        const message = result?.support_required ? PAYMENT_DELAYED_MESSAGE
          : result?.code === "PAYMENT_PROCESSING" ? PAYMENT_PROCESSING_MESSAGE
          : getFriendlyErrorMessage(result, "Could not confirm cancellation. Check payment status before trying again.");
        if (result?.support_required) {
          setCancelPermission(null);
          setIsPaymentUnpaid(false);
          const pending = getPendingPayment(requestUserId);
          setPendingPayment({ ...pending, support_required: true, message }, requestUserId);
        }
        setIsPersistentPending(true);
        setPendingStatusFeedback(message);
        setPaymentRecoveryError(message, requestOrderId);
        return;
      }

      if (!onRetryReady) await refreshCart().catch(() => {});
      if (!isCurrentAttempt()) return;

      clearPendingPayment(requestUserId);
      const nextKey = retireCheckoutIdempotencyKey(requestUserId);
      if (idempotencyKeyRef) idempotencyKeyRef.current = nextKey;
      activeOrderRef.current = null;
      pollScheduleRef.current = null;
      setIsPersistentPending(false);
      setIsConfirmingOrder(false);
      setIsRefundPending(false);
      setPendingStatusFeedback("");
      setUnconfirmedQuote?.(null);
      if (!onRetryReady) setCheckoutOutcome("Checkout cancelled. You can edit your cart.");
      confirmedCancellation = true;
    } catch (error) {
      if (!isCurrentAttempt()) return;
      const message = getFriendlyErrorMessage(error, "Could not confirm cancellation. Check payment status before trying again.");
      setIsPersistentPending(true);
      setPendingStatusFeedback(message);
      setPaymentRecoveryError(message, requestOrderId);
      resumeRecovery = !pending.support_required && (!error?.response?.status || error.response.status >= 500);
    } finally {
      if (cancelRequestRef.current === request) {
        const shouldResume = resumeRecovery && isCurrentAttempt() && canPollPaymentStatus();
        cancelRequestRef.current = null;
        setCancellingPending(false);
        if (shouldResume) {
          stopPolling(pollTimerRef);
          pollTimerRef.current = setTimeout(() => void verifyPendingOrder("recovery"), 4000);
        }
      }
    }
    if (confirmedCancellation) onRetryReady?.();
  };

  const handleCancelUnpaidCheckout = () => cancelPendingCheckout();
  const handleRetryPayment = (onRetryReady) => cancelPendingCheckout(onRetryReady);
  const verifyOnLifecycle = useEffectEvent((trigger) => verifyPendingOrder(trigger));

  useEffect(() => {
    setCancelPermission(null);
    setCancellingPending(false);
    setCheckingPendingStatus(false);
    setManualCheck(null);
    setIsPaymentUnpaid(false);
    setIsConfirmingOrder(false);
    setIsRefundPending(false);
    if (isAuthenticated) setSessionExpiredPending(false);

    const resumeOrPause = () => {
      if (canPollPaymentStatus()) void verifyOnLifecycle("resume");
      else stopPolling(pollTimerRef);
    };

    const verifyDiscoveredCheckout = ({ detail }) => {
      if (detail && (!detail.recoveryChecked || detail.checkStatus) && isAuthenticated && String(detail.customerId) === String(user?.id) &&
          getPendingPayment(user.id)?.razorpay_order_id === detail.orderId && canPollPaymentStatus()) {
        void verifyOnLifecycle(detail.checkStatus ? "recovery" : "resume");
      }
    };
    const requestStatusCheck = () => { void verifyOnLifecycle("recovery"); };
    window.addEventListener(PENDING_CART_EDIT_BLOCKED, verifyDiscoveredCheckout);
    window.addEventListener(PENDING_PAYMENT_STATUS_REQUESTED, requestStatusCheck);
    if (canPollPaymentStatus()) void verifyOnLifecycle("mount");
    document.addEventListener("visibilitychange", resumeOrPause);
    window.addEventListener("online", resumeOrPause);
    window.addEventListener("offline", resumeOrPause);

    return () => {
      statusRequestSequenceRef.current += 1;
      statusRequestRef.current = null;
      cancelRequestRef.current = null;
      recoveryRequestedRef.current = null;
      clearManualCheck(manualCheckRef);
      stopPolling(pollTimerRef);
      window.removeEventListener(PENDING_CART_EDIT_BLOCKED, verifyDiscoveredCheckout);
      window.removeEventListener(PENDING_PAYMENT_STATUS_REQUESTED, requestStatusCheck);
      document.removeEventListener("visibilitychange", resumeOrPause);
      window.removeEventListener("online", resumeOrPause);
      window.removeEventListener("offline", resumeOrPause);
    };
  }, [user?.id, isAuthenticated]);

  const pendingCheckout = user?.id ? getPendingPayment(user.id) : null;
  const pendingOrderId = pendingCheckout?.razorpay_order_id;
  const manualCheckStatus = manualCheck?.identity === `${user?.id}:${pendingOrderId}` ? manualCheck.phase : null;

  return {
    isPersistentPending,
    setIsPersistentPending,
    checkingPendingStatus,
    manualCheckStatus,
    cancellingPending,
    sessionExpiredPending,
    pendingStatusFeedback,
    paymentRecoveryError: recoveryError?.orderId === pendingOrderId ? recoveryError?.message || "" : "",
    setPaymentRecoveryError,
    isPaymentUnpaid: isPaymentUnpaid && !pendingCheckout?.support_required,
    isConfirmingOrder,
    isRefundPending,
    canCancelPending: Boolean(!pendingCheckout?.support_required && !isConfirmingOrder && !isRefundPending && cancelPermission && String(user?.id) === cancelPermission.userId && pendingOrderId === cancelPermission.orderId),
    verifyPendingOrder,
    handleRetryPayment,
    handleCancelUnpaidCheckout,
    pollTimerRef,
  };
}
