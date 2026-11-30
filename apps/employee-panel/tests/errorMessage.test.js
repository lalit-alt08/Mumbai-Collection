import assert from "node:assert/strict";
import { test } from "node:test";
import { getFriendlyErrorMessage } from "../src/utils/errorMessage.js";

const fallback = "Please check the current status before retrying.";

test("preserves actionable server and local messages", () => {
  const message = "This item is out of stock. Please update your cart.";
  const error = { response: { status: 409, data: { message } }, message: "Request failed with status code 409" };
  assert.equal(getFriendlyErrorMessage(error, fallback), message);

  const validationMessage = "Please choose a delivery address.";
  assert.equal(getFriendlyErrorMessage(new Error(validationMessage), fallback), validationMessage);

  const unavailableMessage = "Ordering resumes at 10 AM.";
  const unavailable = { response: { status: 503, data: { message: unavailableMessage } }, code: "ERR_BAD_RESPONSE" };
  assert.equal(getFriendlyErrorMessage(unavailable, fallback), unavailableMessage);
});

test("uses the action-specific fallback for outages and malformed messages", () => {
  const errors = [
    undefined,
    { response: { status: 502, data: "<html>Bad Gateway</html>" }, message: "Request failed with status code 502" },
    { response: { status: 502, data: { message: "Bad Gateway" } } },
    { response: { status: 504, data: { message: "<h1>Gateway Timeout</h1>" } } },
    { response: { status: 400, data: { message: {} } } },
    { response: { status: 400, data: { message: "   " } } },
    { code: "ERR_NETWORK", message: "Failed to start request" },
    { code: "ECONNABORTED", message: "timeout of 30000ms exceeded" },
    new Error("Request failed with status code 403"),
    new Error("Network Error"),
    new Error("Failed to fetch"),
    new Error("ECONNABORTED"),
    { success: false, message: "Request failed with status code 504" },
  ];

  for (const error of errors) {
    assert.equal(getFriendlyErrorMessage(error, fallback), fallback, JSON.stringify(error));
  }
});
