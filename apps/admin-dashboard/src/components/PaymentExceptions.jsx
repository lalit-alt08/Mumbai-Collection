import { useEffect, useState } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { getPaymentExceptions, retryPaymentException } from "../services/adminApi";

const STATUS_LABELS = {
  paid: "Confirming order",
  refund_pending: "Refund pending",
  refund_failed: "Refund check failed",
  quarantined: "Payment held",
  orphan_payment: "Order missing",
  reconciliation_escalated: "Recovery paused",
  refund_escalated: "Refund recovery paused",
  amount_mismatch: "Amount mismatch",
};
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const time = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});

function parseUtc(value) {
  return value ? Date.parse(value.replace(" ", "T") + "Z") : NaN;
}

function formatTime(value) {
  const stamp = parseUtc(value);
  return Number.isFinite(stamp) ? time.format(stamp) : "—";
}

function formatAge(value) {
  const stamp = parseUtc(value);
  if (!Number.isFinite(stamp)) return "Unknown";
  const minutes = Math.max(0, Math.floor((Date.now() - stamp) / 60000));
  if (minutes < 60) return minutes < 1 ? "Under a minute" : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} hr ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} hr`;
}

export default function PaymentExceptions() {
  const [cursors, setCursors] = useState([""]);
  const [revision, setRevision] = useState(0);
  const [list, setList] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [retrying, setRetrying] = useState(null);
  const cursor = cursors.at(-1);

  useEffect(() => {
    const request = new AbortController();
    setList(null);
    setLoadError("");
    getPaymentExceptions(cursor, request.signal).then((result) => {
      if (!request.signal.aborted) setList(result);
    }).catch((error) => {
      if (!request.signal.aborted) setLoadError(error.response?.data?.message || "Could not load payment exceptions.");
    });
    return () => request.abort();
  }, [cursor, revision]);

  const retry = async (reference) => {
    setRetrying(reference);
    setFeedback("");
    try {
      const result = await retryPaymentException(reference);
      setFeedback(`${reference} · ${result.message}`);
    } catch (error) {
      setFeedback(`${reference} · ${error.response?.data?.message || "Could not confirm the result. Check the latest status before trying again."}`);
    } finally {
      setRevision((value) => value + 1);
      setRetrying(null);
    }
  };

  return (
    <section aria-labelledby="payment-exceptions-title" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="payment-exceptions-title" className="flex items-center gap-2 text-base font-bold text-gray-900">
          <AlertTriangle size={18} className="text-amber-600" aria-hidden="true" />
          Payment Exceptions
        </h2>
        <button type="button" disabled={Boolean(retrying)} onClick={() => setRevision((value) => value + 1)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <RotateCcw size={14} aria-hidden="true" /> Refresh
        </button>
      </div>
      {feedback && <p role="status" className="mt-3 break-words text-sm text-gray-700">{feedback}</p>}
      {loadError && <p role="alert" className="mt-3 text-sm text-red-700">{loadError}</p>}
      {!list && !loadError && <p role="status" className="mt-3 text-sm text-gray-500">Loading payment exceptions…</p>}
      {list?.exceptions.length === 0 && <p className="mt-3 text-sm text-gray-600">{cursor ? "No more payment exceptions." : "No unresolved payment exceptions."}</p>}
      <ul className="mt-3 divide-y divide-gray-100">
        {list?.exceptions.map((item) => (
          <li key={item.reference} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="break-all font-mono text-xs font-semibold text-gray-900">{item.reference}</p>
              <p className="mt-1 text-sm text-gray-700">
                {STATUS_LABELS[item.status] || item.status} · {money.format(item.amountPaise / 100)} · Open {formatAge(item.waitingSince)}
              </p>
              <details className="mt-2 text-xs text-gray-600">
                <summary className="cursor-pointer font-semibold text-gray-700">Recovery details</summary>
                <dl className="mt-2 grid gap-x-3 gap-y-1.5 sm:grid-cols-[auto_1fr]">
                  <dt className="font-semibold">Payment ID</dt><dd className="break-all">{item.paymentId || "—"}</dd>
                  <dt className="font-semibold">WooCommerce order</dt><dd>{item.orderId ? `#${item.orderId}` : "No linked order"}</dd>
                  <dt className="font-semibold">Last failure</dt><dd className="break-words">{item.lastFailure || "—"}</dd>
                  <dt className="font-semibold">Last recorded attempt</dt><dd>{formatTime(item.lastAttemptAt)}</dd>
                  <dt className="font-semibold">Next eligible retry</dt><dd>{item.nextRetryAt ? formatTime(item.nextRetryAt) : "—"}</dd>
                </dl>
                {item.history.length > 0 && (
                  <ul aria-label="Recent manual recovery attempts" className="mt-2 space-y-1">
                    {item.history.map((attempt) => (
                      <li key={attempt.attempt_id}>Manual retry by admin #{attempt.admin_id} · {formatTime(attempt.attempted_at)}</li>
                    ))}
                  </ul>
                )}
                {item.canRetry && <p className="mt-2">Recovery can confirm the order or continue an eligible full refund.</p>}
              </details>
            </div>
            {item.canRetry && (
              <button type="button" disabled={Boolean(retrying)} onClick={() => retry(item.reference)}
                aria-label={`Retry recovery for ${item.reference}`}
                className="rounded-lg border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                {retrying === item.reference ? "Checking payment…" : "Retry recovery"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {(cursor || list?.nextCursor) && (
        <div className="flex gap-3 pt-3 text-sm font-semibold text-blue-700">
          <button type="button" disabled={!cursor || !list || Boolean(retrying)} onClick={() => setCursors((stack) => stack.slice(0, -1))} className="disabled:opacity-40">Previous</button>
          <button type="button" disabled={!list?.nextCursor || Boolean(retrying)} onClick={() => setCursors((stack) => [...stack, list.nextCursor])} className="disabled:opacity-40">Next</button>
        </div>
      )}
    </section>
  );
}
