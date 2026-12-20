/**
 * 弹窗统一生命周期与异步请求代次守卫（纯逻辑，供 Popup.tsx 与单测共用）：
 * - lifecycle 令牌：划词、截图、收起弹窗三者共享同一递增序号，任一新事件或关窗都会立即作废未完成的定位/显示任务；
 * - request 令牌：划词查词、截图重译共享同一递增序号，新截图到达或关窗时立即作废在途翻译，杜绝「B 的原文配 A 的译文」。
 */
export interface PopupGuard {
  pendingShot?: number;
  lifecycle: number;
  request: number;
}

export function createPopupGuard(): PopupGuard {
  return { lifecycle: 0, request: 0 };
}

/** 新的划词或截图事件进入：推进生命周期代次并作废旧翻译请求 */
export function beginCycle(guard: PopupGuard): number {
  guard.pendingShot = undefined;
  guard.lifecycle += 1;
  guard.request += 1;
  return guard.lifecycle;
}

/** 发起异步翻译（划词 lookup / 截图 retranslate）：仅推进请求代次 */
export function beginRequest(guard: PopupGuard): number {
  guard.request += 1;
  return guard.request;
}

/** 关窗/重置：同时作废所有在途定位任务与翻译请求 */
export function invalidateAll(guard: PopupGuard): void {
  guard.pendingShot = undefined;
  guard.lifecycle += 1;
  guard.request += 1;
}

export function isCycleCurrent(guard: PopupGuard, token: number): boolean {
  return guard.lifecycle === token;
}

export function isRequestCurrent(guard: PopupGuard, token: number): boolean {
  return guard.request === token;
}

// 抓屏时暂停旧窗口定位。取消框选时原卡片仍可接收之前的翻译结果。
export function startShot(guard: PopupGuard, id: number): void {
  guard.lifecycle++;
  guard.pendingShot = id;
}

export function acceptShot(guard: PopupGuard, id: number): number | undefined {
  if (guard.pendingShot !== id) return undefined;
  return beginCycle(guard);
}
