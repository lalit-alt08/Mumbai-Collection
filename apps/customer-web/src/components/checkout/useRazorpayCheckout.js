import { getFriendlyErrorMessage } from "../../utils/errorMessage.js";
import { loadRazorpayScript } from "../../utils/razorpayLoader.js";
import { unlockSuccessSound } from "../../utils/successSound.js";
import { canPollPaymentStatus, describePaymentStatus, isCheckoutCancellationConfirmed, PAYMENT_DELAYED_MESSAGE } from "../../utils/paymentStatus.js";
import {
  createPaymentOrder,
  verifyPayment,
  checkPaymentStatus,
  cancelPaymentOrder,
} from "../../services/paymentService.js";
import {
  setPendingPayment,
  getPendingPayment,
  clearPendingPayment,
  clearCheckoutIdempotencyKey,
  retireCheckoutIdempotencyKey,
  generateUUID,
  computeCartFingerprint,
  computeCartItemsFingerprint,
  markPendingCheckoutCelebration,
  clearPendingCheckoutCelebration,
  buildOrderSuccessNavigationState,
} from "../../utils/checkoutIdempotency.js";

export function createRazorpayHandler({
  user,
  cart,
  finalTotal,
  billingAddress,
  shippingAddress,
  canStartPayment = () => true,
  idempotencyKeyRef,
  activeOrderRef,
  activeUserRef,
  isSubmittingRef,
  pollTimerRef,
  setLoading,
  setPaymentStep,
  setError,
  setPaymentRecoveryError = setError,
  setCheckoutOutcome = setError,
  setIsPersistentPending,
  onRecoveryNeeded = () => {},
  refreshCart,
  navigate,
}) {
  return async function startPayment() {
    unlockSuccessSound();
    const requestUserId = user?.id;
    const isSameUser = () => String(activeUserRef.current) === String(requestUserId);

    setPaymentStep("preparing");
    const scriptLoaded = await loadRazorpayScript();
    if (!isSameUser()) return;
    if (!canStartPayment()) {
      isSubmittingRef.current = false;
      setLoading(false);
      setPaymentStep("");
      return;
    }
    if (!scriptLoaded) {
      setError("Unable to load secure payment gateway. Please check your connection and try again.");
      isSubmittingRef.current = false;
      setLoading(false);
      setPaymentStep("");
      return;
    }

    setPaymentStep("opening_gateway");
    setCheckoutOutcome("");
    const paymentOrderPayload = {
      billing_address: billingAddress,
      shipping_address: shippingAddress,
      expected_total_paise: Math.round(Number(finalTotal) * 100),
    };

    const orderRes = await createPaymentOrder(paymentOrderPayload, {
      headers: {
        "X-Idempotency-Key": idempotencyKeyRef.current,
      },
    });
    if (!isSameUser()) return;

    if (!orderRes || !orderRes.razorpay_order_id) {
      if (orderRes?.already_paid) {
        clearCheckoutIdempotencyKey(requestUserId);
        clearPendingPayment(requestUserId);
        refreshCart().catch(() => {});
        if (!isSameUser()) return;
        navigate(`/order-success/${orderRes.order_id}`, {
          state: buildOrderSuccessNavigationState({
            userId: requestUserId,
            orderId: orderRes.order_id,
            status: orderRes.orderStatus || "Processing",
          }),
        });
        isSubmittingRef.current = false;
        setLoading(false);
        setPaymentStep("");
        return;
      }
      throw new Error("Could not confirm checkout. If you attempted payment, check Orders before paying again.");
    }

    const requestOrderId = orderRes.razorpay_order_id;
    setPaymentRecoveryError("", requestOrderId);
    let lastGatewayFailureMessage = "";
    let isVerifyingPayment = false;
    const isCurrentAttempt = () =>
      String(activeUserRef.current) === String(requestUserId) &&
      activeOrderRef.current === requestOrderId &&
      getPendingPayment(requestUserId)?.razorpay_order_id === requestOrderId;

    const recordSupportRequired = () => {
      const safeMessage = PAYMENT_DELAYED_MESSAGE;
      setPendingPayment(
        {
          razorpay_order_id: requestOrderId,
          amount: orderRes.amount,
          cartFingerprint: computeCartFingerprint(cart),
          itemsFingerprint: computeCartItemsFingerprint(cart),
          heldItems: (cart?.items || []).map((i) => ({
            id: Number(i.id),
            key: i.key,
            quantity: Number(i.quantity || 1),
          })),
          timestamp: Date.now(),
          support_required: true,
          message: safeMessage,
        },
        requestUserId
      );
      setIsPersistentPending(true);
      setError(safeMessage);
    };

    setPendingPayment(
      {
        razorpay_order_id: requestOrderId,
        cartFingerprint: computeCartFingerprint(cart),
        itemsFingerprint: computeCartItemsFingerprint(cart),
        heldItems: (cart?.items || []).map((i) => ({
          id: Number(i.id),
          key: i.key,
          quantity: Number(i.quantity || 1),
        })),
        timestamp: Date.now(),
      },
      requestUserId
    );
    markPendingCheckoutCelebration({
      userId: requestUserId,
      razorpayOrderId: requestOrderId,
    });

    activeOrderRef.current = requestOrderId;
    activeUserRef.current = requestUserId;

    // Prefetch order confirmation page while shopper completes payment
    import("../../pages/OrderSuccess.jsx").catch(() => {});

    const firstName = billingAddress?.first_name || user?.first_name || "";
    const lastName = billingAddress?.last_name || user?.last_name || "";
    const userEmail = billingAddress?.email || user?.email || "";
    const userPhone = billingAddress?.phone || user?.phone || "";

    const options = {
      key: orderRes.key_id,
      amount: orderRes.amount,
      currency: orderRes.currency || "INR",
      name: "Mumbai Collection",
      description: "Mumbai Collection Online Payment",
      order_id: requestOrderId,
      prefill: {
        name: `${firstName} ${lastName}`.trim(),
        email: userEmail,
        contact: userPhone,
      },
      notes: {},
      theme: {
        color: "#22499F",
      },
      modal: {
        ondismiss: async () => {
          if (!isCurrentAttempt() || isVerifyingPayment) {
            return;
          }
          isSubmittingRef.current = false;
          setLoading(false);
          setPaymentStep("");

          try {
            const stored = getPendingPayment(requestUserId);
            if (stored?.razorpay_order_id === requestOrderId) {
              setPendingPayment({ ...stored, gatewayDismissed: true }, requestUserId);
            }

            try {
              if (requestOrderId) {
                const checkRes = await checkPaymentStatus(requestOrderId);
                if (!isCurrentAttempt()) {
                  return;
                }
                if (checkRes?.success && checkRes?.order_id && !checkRes?._flagged && checkRes?.orderStatus !== "on-hold") {
                  clearPendingPayment(requestUserId);
                  clearCheckoutIdempotencyKey(requestUserId);
                  activeOrderRef.current = null;
                  refreshCart().catch(() => {});
                  if (!isSameUser()) return;
                  navigate(`/order-success/${checkRes.order_id}`, {
                    state: buildOrderSuccessNavigationState({
                      userId: requestUserId,
                      orderId: checkRes.order_id,
                      status: checkRes.orderStatus || "Processing",
                    }),
                  });
                  return;
                }
                if (checkRes?.support_required || checkRes?._flagged || checkRes?.orderStatus === "on-hold") {
                  recordSupportRequired();
                  return;
                }
                if (checkRes?.refund_status === "pending" && !checkRes?.refunded) {
                  setIsPersistentPending(true);
                  setPaymentRecoveryError(checkRes.message || "Refund pending — confirming your refund with Razorpay.", requestOrderId);
                  return;
                }
                if (checkRes?.refunded || checkRes?.terminal || checkRes?.cancelled) {
                  clearPendingPayment(requestUserId);
                  retireCheckoutIdempotencyKey(requestUserId);
                  activeOrderRef.current = null;
                  idempotencyKeyRef.current = generateUUID();
                  await refreshCart().catch(() => {});
                  if (!isSameUser()) return;
                  setCheckoutOutcome(checkRes.message || "Checkout cancelled.");
                  return;
                }
                if (checkRes?.confirming || checkRes?.captured || checkRes?.authorized || checkRes?.processing) {
                  setIsPersistentPending(true);
                  setPaymentRecoveryError(
                    checkRes.confirming || checkRes.captured ? "Payment received · Confirming your order" : "",
                    requestOrderId
                  );
                  return;
                }
              }
            } catch (_) {
              // Preserved recovery
            }

            if (requestOrderId) {
              try {
                const cancelRes = await cancelPaymentOrder(requestOrderId);
                if (!isCurrentAttempt()) {
                  return;
                }
                if (cancelRes?.support_required) {
                  recordSupportRequired();
                  return;
                }
                if (!isCheckoutCancellationConfirmed(cancelRes)) {
                  setIsPersistentPending(true);
                  setPaymentRecoveryError("Payment status is still being checked. Please do not pay again.", requestOrderId);
                  return;
                }
              } catch (cancelErr) {
                if (!isCurrentAttempt()) {
                  return;
                }
                setIsPersistentPending(true);
                setPaymentRecoveryError(getFriendlyErrorMessage(cancelErr, "Payment status is still being checked. Please do not pay again."), requestOrderId);
                return;
              }
            }

            if (!isCurrentAttempt()) {
              return;
            }
            clearPendingPayment(requestUserId);
            clearPendingCheckoutCelebration();
            retireCheckoutIdempotencyKey(requestUserId);
            activeOrderRef.current = null;
            idempotencyKeyRef.current = generateUUID();
            setIsPersistentPending(false);
            if (lastGatewayFailureMessage) setError(lastGatewayFailureMessage);
            else setCheckoutOutcome("Checkout cancelled. You can try again.");
          } finally {
            const remaining = getPendingPayment(requestUserId);
            if (isCurrentAttempt() && remaining?.razorpay_order_id === requestOrderId && !remaining.support_required) {
              onRecoveryNeeded();
            }
          }
        },
      },
      handler: async (paymentResponse) => {
        if (
          !isCurrentAttempt() ||
          paymentResponse.razorpay_order_id !== requestOrderId
        ) {
          return;
        }

        try {
          isVerifyingPayment = true;
          setPaymentStep("verifying");
          setLoading(true);
          setError("");
          setPaymentRecoveryError("", requestOrderId);

          const verifyRes = await verifyPayment({
            razorpay_order_id: paymentResponse.razorpay_order_id,
            razorpay_payment_id: paymentResponse.razorpay_payment_id,
            razorpay_signature: paymentResponse.razorpay_signature,
          });
          if (!isCurrentAttempt()) {
            return;
          }

          if (verifyRes.success && verifyRes.order_id && !verifyRes._flagged && verifyRes.orderStatus !== "on-hold") {
            clearCheckoutIdempotencyKey(requestUserId);
            clearPendingPayment(requestUserId);
            activeOrderRef.current = null;
            refreshCart().catch(() => {});
            if (!isSameUser()) return;
            navigate(`/order-success/${verifyRes.order_id}`, {
              state: buildOrderSuccessNavigationState({
                userId: requestUserId,
                orderId: verifyRes.order_id,
                status: verifyRes.orderStatus || "Processing",
              }),
            });
            return;
          }

          if (verifyRes.support_required || verifyRes._flagged || verifyRes.orderStatus === "on-hold") {
            recordSupportRequired();
            return;
          }

          if (verifyRes.refund_status === "pending" && !verifyRes.refunded) {
            setIsPersistentPending(true);
            setPaymentRecoveryError(verifyRes.message || "Refund pending — confirming your refund with Razorpay.", requestOrderId);
            return;
          }

          if (verifyRes.refunded || verifyRes.terminal || verifyRes.cancelled) {
            clearCheckoutIdempotencyKey(requestUserId);
            clearPendingPayment(requestUserId);
            activeOrderRef.current = null;
            await refreshCart().catch(() => {});
            if (!isSameUser()) return;
            setCheckoutOutcome(describePaymentStatus(verifyRes).message);
            return;
          }

          throw new Error(verifyRes.message || "Payment verification incomplete");
        } catch (verifyErr) {
          if (!isCurrentAttempt()) {
            return;
          }
          const errData = verifyErr?.response?.data;
          if (errData?.support_required) {
            recordSupportRequired();
            return;
          }
          if (errData?.refunded && errData?.terminal) {
            clearCheckoutIdempotencyKey(requestUserId);
            clearPendingPayment(requestUserId);
            activeOrderRef.current = null;
            await refreshCart().catch(() => {});
            if (!isSameUser()) return;
            setCheckoutOutcome(describePaymentStatus(errData).message);
            return;
          }

          const errCode = errData?.code;
          const errMsg = String(errData?.message || verifyErr.message || "");
          const isExplicitSignatureFailure =
            errCode === "INVALID_SIGNATURE" ||
            errMsg.toLowerCase().includes("invalid signature") ||
            errMsg.toLowerCase().includes("signature mismatch");

          if (isExplicitSignatureFailure) {
            setIsPersistentPending(true);
            setPaymentRecoveryError("We couldn’t confirm your payment. Please don’t pay again. Check payment status or contact the store.", requestOrderId);
            return;
          }

          let pollSucceeded = false;
          let sawRefundPending = errData?.refund_status === "pending" && !errData?.refunded;
          let sawConfirming = Boolean(errData?.confirming);
          for (let attempt = 1; attempt <= 5; attempt++) {
            if (!isCurrentAttempt()) {
              return;
            }
            if (!canPollPaymentStatus()) break;
            setPaymentStep(sawRefundPending ? "refund_pending" : `confirming (${attempt}/5)`);
            await new Promise((resolve) => setTimeout(resolve, 2500));
            if (!isCurrentAttempt()) {
              return;
            }
            if (!canPollPaymentStatus()) break;
            try {
              const checkRes = await checkPaymentStatus(paymentResponse.razorpay_order_id);
              if (!isCurrentAttempt()) {
                return;
              }
              if (checkRes?.success && checkRes?.order_id && !checkRes?._flagged && checkRes?.orderStatus !== "on-hold") {
                pollSucceeded = true;
                clearCheckoutIdempotencyKey(requestUserId);
                clearPendingPayment(requestUserId);
                activeOrderRef.current = null;
                refreshCart().catch(() => {});
                if (!isSameUser()) return;
                navigate(`/order-success/${checkRes.order_id}`, {
                  state: buildOrderSuccessNavigationState({
                    userId: requestUserId,
                    orderId: checkRes.order_id,
                    status: checkRes.orderStatus || "Processing",
                  }),
                });
                return;
              }
              if (checkRes?.support_required || checkRes?._flagged || checkRes?.orderStatus === "on-hold") {
                pollSucceeded = true;
                recordSupportRequired();
                return;
              }
              if (checkRes?.refund_status === "pending" && !checkRes?.refunded) {
                sawRefundPending = true;
                setPaymentRecoveryError(checkRes.message || "Refund pending — confirming your refund with Razorpay.", requestOrderId);
                continue;
              }
              if (checkRes?.refunded || checkRes?.terminal || checkRes?.cancelled) {
                pollSucceeded = true;
                clearCheckoutIdempotencyKey(requestUserId);
                clearPendingPayment(requestUserId);
                activeOrderRef.current = null;
                await refreshCart().catch(() => {});
                if (!isSameUser()) return;
                setError(
                  checkRes.message ||
                    "An item in your order went out of stock. Your payment has been refunded automatically."
                );
                return;
              }
              if (checkRes?.confirming || checkRes?.captured) {
                sawConfirming = true;
                setPaymentRecoveryError("Payment received · Confirming your order", requestOrderId);
              }
            } catch (_) {
              // Continue
            }
          }

          if (!pollSucceeded && isCurrentAttempt()) {
            setIsPersistentPending(true);
            setPaymentRecoveryError(
              sawRefundPending
                ? "Refund pending — confirming your refund with Razorpay."
                : sawConfirming
                ? "Payment received · Confirming your order"
                : "We couldn’t confirm your payment yet. If money was debited, please do not pay again.",
              requestOrderId
            );
          }
        } finally {
          isVerifyingPayment = false;
          const remaining = getPendingPayment(requestUserId);
          if (isCurrentAttempt() && !remaining.support_required) onRecoveryNeeded();
          if (isSameUser() && (activeOrderRef.current === requestOrderId || activeOrderRef.current === null)) {
            isSubmittingRef.current = false;
            setLoading(false);
            setPaymentStep("");
          }
        }
      },
    };

    const rzp = new window.Razorpay(options);
    rzp.on("payment.failed", (failedRes) => {
      if (!isCurrentAttempt() || isVerifyingPayment) {
        return;
      }
      // Razorpay keeps the modal open after payment.failed so the shopper can retry
      // the same razorpay_order_id (e.g. after entering an incorrect UPI PIN).
      // Lifecycle cleanup and cancellation belong in modal.ondismiss once closed.
      lastGatewayFailureMessage =
        failedRes?.error?.description || "Payment attempt failed. You can retry paying.";
      setPaymentRecoveryError(lastGatewayFailureMessage, requestOrderId);
    });

    rzp.open();
  };
}
