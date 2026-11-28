import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import axios from "axios";

test("employee logout serializes only the fixed panel and the explicit force flag", async (t) => {
  const originalAdapter = axios.defaults.adapter;
  const requests = [];
  axios.defaults.adapter = async (config) => {
    requests.push({ url: config.url, data: JSON.parse(config.data), withCredentials: config.withCredentials });
    return { data: { success: true, cookie_cleared: true } };
  };
  t.after(() => { axios.defaults.adapter = originalAdapter; });

  const { logoutEmployee } = await import("../src/services/authService.js");
  const clickEvent = { context: "admin", target: {} };
  clickEvent.target.event = clickEvent;

  await logoutEmployee(clickEvent);
  await logoutEmployee({ force: true });

  assert.deepEqual(requests, [
    { url: "/auth/logout", data: { context: "employee", force: false }, withCredentials: true },
    { url: "/auth/logout", data: { context: "employee", force: true }, withCredentials: true },
  ]);
});

test("sidebar and header invoke logout without passing the browser click event", () => {
  const layout = readFileSync(new URL("../src/layouts/EmployeeLayout.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(layout, /onClick=\{handleLogout\}/);
  assert.equal((layout.match(/onClick=\{\(\) => handleLogout\(\)\}/g) || []).length, 2);
});
