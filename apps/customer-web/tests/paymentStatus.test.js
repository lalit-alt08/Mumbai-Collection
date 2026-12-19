import test from "node:test";
import assert from "node:assert/strict";
import {
  createPaymentStatusSchedule,
  describePaymentStatus,
  isCheckoutCancellationConfirmed,
  PAYMENT_PROCESSING_MESSAGE,
} from "../src/utils/paymentStatus.js";

test("only a confirmed unpaid attempt offers a payment retry", () => {
  const examples = [
    [{ captured: true, confirming: true, paid: true }, "confirming"],
    [{ processing: true, paid: false, message: "Payment is processing with your bank." }, "processing"],
    [{ authorized: true }, "processing"],
    [{ refund_status: "pending", paid: true }, "refund_pending"],
    [{ refunded: true, terminal: true }, "refunded"],
    [{ support_required: true, refund_status: "pending" }, "review"],
    [{ success: true, order_id: 44, orderStatus: "on-hold" }, "review"],
    [{ success: true, order_id: 44 }, "confirmed"],
    [{ cancelled: true, terminal: true }, "ended"],
    [{ paid: false, payment_unpaid: true }, "unpaid"],
    [{ paid: false }, "unknown"],
    [null, "unknown"],
  ];
  for (const [result, state] of examples) {
    const outcome = describePaymentStatus(result);
    assert.equal(outcome.state, state);
    assert.equal(outcome.message.includes("try paying again"), state === "unpaid");
    if (state === "processing") assert.equal(outcome.message, PAYMENT_PROCESSING_MESSAGE);
  }
});

test("a new checkout requires explicit cancellation of the previous attempt", () => {
  for (const result of [
    undefined,
    { success: false, status: 409, code: "PAYMENT_ALREADY_CAPTURED" },
    { success: false, status: 409, code: "PAYMENT_PROCESSING" },
    { success: false, status: 503 },
    { success: false, terminal: true },
    { success: true, terminal: true },
    { cancelled: true },
    { success: true, cancelled: true, support_required: true },
  ]) {
    assert.equal(isCheckoutCancellationConfirmed(result), false);
  }
  assert.equal(isCheckoutCancellationConfirmed({ success: true, cancelled: true, terminal: true }), true);
});

test("returning to checkout observes the cooldown and keeps the remaining retry budget", (t) => {
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  const schedule = createPaymentStatusSchedule();
  assert.equal(schedule.resumeDelay(), 0);
  schedule.recordCheck();
  assert.equal(schedule.retryDelay(), 2000);

  now += 1500;
  assert.equal(schedule.resumeDelay(), 2500);
  now += 2500;
  assert.equal(schedule.resumeDelay(), 0);
  schedule.recordCheck();
  assert.equal(schedule.retryDelay(), 4000);

  for (const delay of [8000, 15000, ...Array(20).fill(30000)]) {
    assert.equal(schedule.canCheckAutomatically(), true);
    schedule.recordCheck();
    assert.equal(schedule.retryDelay(), delay);
  }
  schedule.recordCheck();
  assert.equal(schedule.retryDelay(), undefined);
  now += 60_000;
  assert.equal(schedule.canCheckAutomatically(), false);
  for (let restart = 0; restart < 2; restart++) {
    const cooldown = schedule.resumeDelay();
    assert.equal(schedule.restartIfExhausted(), true);
    assert.equal(schedule.resumeDelay(), cooldown, "restarting preserves the last check time");
    while (schedule.canCheckAutomatically()) schedule.recordCheck();
  }
  assert.equal(schedule.restartIfExhausted(), false, "automatic restarts are bounded");
});
