import test from "node:test";
import assert from "node:assert/strict";
import {
  beginCycle,
  beginRequest,
  createPopupGuard,
  invalidateAll,
  isCycleCurrent,
  isRequestCurrent,
} from "./popupLifecycle.ts";

test("screenshot B arriving invalidates in-flight retranslate from screenshot A", () => {
  const g = createPopupGuard();
  const cycleA = beginCycle(g);
  const reqA = beginRequest(g);
  assert.equal(isCycleCurrent(g, cycleA), true);
  assert.equal(isRequestCurrent(g, reqA), true);

  // 截图 B 到达：旧截图 A 的定位与在途重译必须全部失效
  const cycleB = beginCycle(g);
  assert.equal(isCycleCurrent(g, cycleA), false);
  assert.equal(isRequestCurrent(g, reqA), false);
  assert.equal(isCycleCurrent(g, cycleB), true);
});

test("alternating selection and screenshot prevents stale window repositioning", () => {
  const g = createPopupGuard();
  const selCycle = beginCycle(g);
  const selReq = beginRequest(g);

  // 划词定位未完成时切到截图
  const shotCycle = beginCycle(g);
  assert.equal(isCycleCurrent(g, selCycle), false);
  assert.equal(isRequestCurrent(g, selReq), false);
  assert.equal(isCycleCurrent(g, shotCycle), true);

  // 截图定位未完成时又触发新划词
  const sel2Cycle = beginCycle(g);
  assert.equal(isCycleCurrent(g, shotCycle), false);
  assert.equal(isCycleCurrent(g, sel2Cycle), true);
});

test("closing popup invalidates pending positioning and translation tasks", () => {
  const g = createPopupGuard();
  const cycle = beginCycle(g);
  const req = beginRequest(g);

  invalidateAll(g);
  assert.equal(isCycleCurrent(g, cycle), false);
  assert.equal(isRequestCurrent(g, req), false);
});
