//! 划词轻提示显隐：矩形缓存（钩子回调专用的廉价判断）+ show/hide 原语 + 点小点进卡片。

use std::sync::atomic::AtomicBool;

use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Manager};

use super::{SessionManager, now_ms};

/// 本次按下时光标是否落在划词轻提示矩形内（钩子回调只做廉价判断，hide 由 worker 做）
pub(crate) static DOWN_ON_DOT: AtomicBool = AtomicBool::new(false);
/// 划词轻提示最近一次 show 的屏幕矩形（物理像素 x,y,w,h）：钩子回调用它判断是否点在小点上，
/// 避免回调里跨线程查窗口
pub(crate) static DOT_RECT: Mutex<Option<(i32, i32, u32, u32)>> = Mutex::new(None);
/// 划词小点常驻逻辑尺寸（与 tauri.conf.json / tauri.windows.conf.json 严格一致为 36×36）
pub(crate) const DOT_NORMAL_SIZE: (f64, f64) = (36.0, 36.0);
/// 首次引导气泡态临时逻辑尺寸
const DOT_GUIDE_SIZE: (f64, f64) = (240.0, 78.0);

/// 仅在逻辑尺寸真正偏离超过 1px 时才触发 set_size，避免 Windows 透明 WebView2 在隐藏态反复 resize 露黑框
pub(crate) fn needs_dot_resize(cur_w: f64, cur_h: f64, want_w: f64, want_h: f64) -> bool {
    (cur_w - want_w).abs() > 1.0 || (cur_h - want_h).abs() > 1.0
}

/// 可见小点本体（chip，窗口内逻辑偏移 (2,2)）的屏幕矩形（物理像素）：静止态 16×16，展开态
/// 28×28（同左上角）。展开判定只认小点本体——36×36 窗口周边仍有透明留白，拿窗口矩形
/// 判「靠近」会离得老远就展开；两个矩形构成滞回：hover 到 16px 本体才展开，离开 28px 展开
/// 图标才收回，避免在展开图标边缘来回抖
pub(crate) static DOT_CHIP_RECT: Mutex<Option<(i32, i32, u32, u32)>> = Mutex::new(None);
pub(crate) static DOT_CHIP_EXPANDED_RECT: Mutex<Option<(i32, i32, u32, u32)>> = Mutex::new(None);
/// 光标当前是否在小点 proximity 盒内（move 回调记、边沿检测用）
pub(crate) static CURSOR_NEAR: AtomicBool = AtomicBool::new(false);
/// 「翻译」胶囊是否处于展开态（超时定时器据此不误收展开态）
pub(crate) static DOT_EXPANDED: AtomicBool = AtomicBool::new(false);
/// 超时定时器纪元：每次武装（show / Far 收回重启计时）递增，旧定时器醒来发现
/// 纪元已变就让位——防「展开又移开后，show 时的旧定时器提前把小点收掉」
pub(crate) static DOT_TIMER_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// dot-state 事件载荷：near=光标在 proximity 盒内（展开/收回），guide=本次展示带引导气泡，hotkey=当前划词快捷键
#[derive(serde::Serialize, Clone)]
pub(crate) struct DotState {
    pub near: bool,
    pub guide: bool,
    pub hotkey: String,
}

pub(crate) fn hide_selection_dot(app: &AppHandle) {
    *DOT_RECT.lock() = None;
    *DOT_CHIP_RECT.lock() = None;
    *DOT_CHIP_EXPANDED_RECT.lock() = None;
    CURSOR_NEAR.store(false, std::sync::atomic::Ordering::Relaxed);
    DOT_EXPANDED.store(false, std::sync::atomic::Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("icon") {
        let _ = win.hide();
    }
}

/// 静置判定通过后在松手位置显示轻提示（窗口已在 tauri.conf.json 预建，挪位 + show）。
/// 首次展示带引导气泡（窗口临时扩到 220×78 容纳气泡文案），展示即置位落盘，
/// 之后永不再弹；非引导态恢复常驻尺寸
pub(crate) fn show_selection_dot(app: &AppHandle, text: String, ax: i32, ay: i32) {
    app.state::<SessionManager>().set_dot_text(Some(text));
    let (guide, hotkey) = {
        let state = app.state::<parking_lot::Mutex<crate::translate::AppConfig>>();
        let (already, hk) = {
            let cfg = state.lock();
            (cfg.dot_guide_shown, cfg.hotkey.clone())
        };
        if !already {
            crate::translate::with_config_write(app, |c| c.dot_guide_shown = true);
        }
        (!already, hk)
    };
    let inner = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = inner.get_webview_window("icon") else {
            crate::platform::debug_log("[dot] 找不到预建的 icon 窗口");
            return;
        };
        // 常驻尺寸与 tauri.conf.json / tauri.windows.conf.json 统一为 36×36；
        // 仅在目标尺寸真正变化（如引导态 240×78 ↔ 常态 36×36）时才调 set_size，
        // 避免 Windows 透明 WebView2 在隐藏态反复 resize 后立刻 show 露出一帧/常驻黑矩形框
        let (want_w, want_h) = if guide { DOT_GUIDE_SIZE } else { DOT_NORMAL_SIZE };
        let scale = win.scale_factor().unwrap_or(1.0);
        let need_resize = win
            .inner_size()
            .map(|cur| needs_dot_resize(cur.width as f64 / scale, cur.height as f64 / scale, want_w, want_h))
            .unwrap_or(true);
        if need_resize {
            let _ = win.set_size(tauri::LogicalSize::new(want_w, want_h));
        }
        let (x, y) = crate::geometry::clamp_to_screen(&inner, "icon", ax + 8, ay + 12);
        let moved = win.set_position(tauri::PhysicalPosition::new(x, y));
        let outer = win.outer_size();
        if let Ok(size) = &outer {
            *DOT_RECT.lock() = Some((x, y, size.width, size.height));
        }
        // chip 在窗口内的逻辑偏移 (2,2)：静止态 16×16、展开态 28×28（同左上角，见 SelectionIcon
        // 样式），按 scale 换算成物理像素
        let chip_xy = (2.0 * scale).round() as i32;
        let chip_w = (16.0 * scale).round() as u32;
        let chip_w_expanded = (28.0 * scale).round() as u32;
        *DOT_CHIP_RECT.lock() = Some((x + chip_xy, y + chip_xy, chip_w, chip_w));
        *DOT_CHIP_EXPANDED_RECT.lock() =
            Some((x + chip_xy, y + chip_xy, chip_w_expanded, chip_w_expanded));
        let shown = win.show();
        let _ = inner.emit(
            "dot-state",
            DotState { near: false, guide, hotkey },
        );
        crate::platform::debug_log(&format!(
            "[dot] show guide={guide} ({x},{y}) size={outer:?} set_position={moved:?} show={shown:?}"
        ));
    });
}

/// 光标是否落在缓存的小点矩形内；只在钩子回调用，只碰 GetCursorPos + 内存读，绝不做跨线程窗口查询
pub(crate) fn cursor_on_dot_rect() -> bool {
    let Some((x, y, w, h)) = *DOT_RECT.lock() else {
        return false;
    };
    let (cx, cy) = crate::platform::cursor_pos();
    cx >= x && cx < x + w as i32 && cy >= y && cy < y + h as i32
}

/// 光标是否落在指定窗口内（物理像素）。取不到窗口/位置按不在处理
pub(crate) fn cursor_on_window(app: &AppHandle, label: &str) -> bool {
    let Some(win) = app.get_webview_window(label) else {
        return false;
    };
    // 藏起来的窗口还留着上次的位置尺寸，不判可见的话卡片收起后那块屏幕区域就再也划不出小点
    if !win.is_visible().unwrap_or(false) {
        return false;
    }
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return false;
    };
    let (x, y) = crate::platform::cursor_pos();
    x >= pos.x && x < pos.x + size.width as i32 && y >= pos.y && y < pos.y + size.height as i32
}

/// 点划词轻提示：把上次探测到的选区交给弹窗卡片（与热键同一合流点，绝不碰剪贴板）
#[tauri::command]
pub(crate) fn translate_selection_dot(app: AppHandle) -> Result<(), String> {
    let (cx, cy) = crate::platform::cursor_pos();
    let text = app
        .state::<SessionManager>()
        .take_dot_text(now_ms())
        .ok_or("没有缓存的选中文本")?;
    hide_selection_dot(&app);
    SessionManager::show_card(&app, &text, cx, cy, super::SOURCE_ICON);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dot_size_invariant_and_resize_guard() {
        assert_eq!(DOT_NORMAL_SIZE, (36.0, 36.0));
        // 已是 36×36（或 1px 舍入误差内）绝不触发冗余 set_size
        assert!(!needs_dot_resize(36.0, 36.0, 36.0, 36.0));
        assert!(!needs_dot_resize(36.5, 35.4, 36.0, 36.0));
        // 引导态 ↔ 常态尺寸变化时才触发 set_size
        assert!(needs_dot_resize(36.0, 36.0, 240.0, 78.0));
        assert!(needs_dot_resize(240.0, 78.0, 36.0, 36.0));
    }
}
