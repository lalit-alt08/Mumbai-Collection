import test from "node:test";
import assert from "node:assert/strict";
import { describePaymentStatus } from "../src/utils/paymentStatus.js";

test("only a confirmed unpaid attempt offers a payment retry", () => {
  const examples = [
    [{ captured: true, confirming: true, paid: true }, "confirming"],
    [{ processing: true, paid: false }, "processing"],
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
  }
});
