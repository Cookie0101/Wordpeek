//! 窗口生命周期：按需创建/置前、高度自适应命令、居中。从 main.rs 整体迁出（纯移动不改逻辑）。

use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Listener, Manager};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::geometry;

/// 透明无边框浮层窗口白名单（划词小点 / 截图遮罩 / HUD）：
/// 严禁设置原生主题重绘、标题栏底色或非透明背景，防止 Windows WebView2 退化成深色黑框
pub(crate) const TRANSPARENT_OVERLAY_LABELS: [&str; 3] = ["icon", "screenshot", "hud"];

/// 判断窗口标签是否属于透明无边框浮层窗
pub(crate) fn is_transparent_overlay_label(label: &str) -> bool {
    matches!(label, "icon" | "screenshot" | "hud")
}

/// set_size 后回读确认：tao 收到 WM_DPICHANGED 会往事件循环异步排「保持逻辑尺寸」重设任务，
/// 可能覆盖刚 set 的值；被改就重设，尺寸落地（±1px）或重试耗尽才返回。
/// 与前端 selection 处理器的「outerSize 连续两次稳定」轮询是同一套对付 churn 的思路
pub(crate) fn settle_size(win: &tauri::WebviewWindow, want_w: f64, want_h: f64) {
    for _ in 0..3 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        let (Ok(cur), Ok(scale)) = (win.inner_size(), win.scale_factor()) else {
            return;
        };
        let cur = (cur.width as f64 / scale, cur.height as f64 / scale);
        if (cur.0 - want_w).abs() < 1.0 && (cur.1 - want_h).abs() < 1.0 {
            return;
        }
        let _ = win.set_size(tauri::LogicalSize::new(want_w, want_h));
    }
}

/// 前端量好内容高度后调用：只调高不调宽，按算出的新外框重新钳位（不依赖 set_size 后回读，那是异步消息）；
/// 返回实际生效高度（可能被钳小），前端据此判断 is-capped，未顶上限不出滚动条，避免高度动画中闪条
#[tauri::command]
pub(crate) fn fit_window(app: AppHandle, label: String, height: f64, viewport: Option<f64>) -> Result<f64, String> {
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口不存在: {label}"))?;
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let inner = win.inner_size().map_err(|e| e.to_string())?;
    // 最大化状态下绝不改尺寸或位置，避免把用户最大化的窗口强行缩回内容高
    if win.is_maximized().unwrap_or(false) {
        return Ok(inner.height as f64 / scale);
    }
    let outer = win.outer_size().map_err(|e| e.to_string())?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    // 标题栏/边框占掉的逻辑像素：无边框弹窗为 0，带标题栏的窗口约 31
    let chrome_w = outer.width.saturating_sub(inner.width) as f64 / scale;
    let chrome_h = outer.height.saturating_sub(inner.height) as f64 / scale;
    // 高度上限用窗口所在屏的工作区；work_area_at 给物理像素，内容高度是逻辑像素，先除以 scale 再钳制
    let (_, _, _, work_h) = crate::platform::work_area_at(pos.x + 8, pos.y + 8);
    // 带标题栏的窗口里窗口高 ≠ webview 视口高（前端拿到的 100vh 少一条标题栏）需补差值，无边框弹窗为 0；
    // 差值只测一次并缓存：前端上报的视口高可能落后于刚 set_size 的窗口，现算会把差值越滚越大
    let chrome_extra = viewport.map(|vh| geometry::viewport_inset(&label, inner.height as f64 / scale, vh)).unwrap_or(0.0);
    let inner_w = geometry::snap_to_scale(inner.width as f64 / scale, scale);
    let inner_h = geometry::snap_to_scale(
        geometry::fit_height(
            height + chrome_extra,
            if work_h > 0 { work_h as f64 / scale } else { 0.0 },
            chrome_h,
        ),
        scale,
    );
    win.set_size(tauri::LogicalSize::new(inner_w, inner_h))
        .map_err(|e| e.to_string())?;
    settle_size(&win, inner_w, inner_h);

    // 新外框尺寸 = 客户区 + 边框/标题栏，换算成物理像素再钳位；否则 150% 缩放下卡片伸出屏幕底且无滚动条（issue #8）
    let new_w = geometry::to_physical(inner_w + chrome_w, scale);
    let new_h = geometry::to_physical(inner_h + chrome_h, scale);
    let (nx, ny) = match geometry::usable_rect_at(&win, pos.x + 8, pos.y + 8) {
        Some(rect) => geometry::clamp_rect_to_monitor(rect, new_w, new_h, pos.x, pos.y),
        None => (pos.x, pos.y),
    };
    win.set_position(tauri::PhysicalPosition::new(nx, ny))
        .map_err(|e| e.to_string())?;
    Ok(inner_h)
}

/// 摆到主屏工作区中央（Dock/菜单栏/任务栏不遮挡）；不用 win.center()：按整屏居中且隐藏时可能 no-op。
/// 若上次持久化的尺寸大于当前主屏工作区（如外接大屏切回笔记本屏），先按工作区上限缩进再居中
fn center_window(win: &tauri::WebviewWindow, min_size: Option<(f64, f64)>) {
    let Ok(Some(mon)) = win.primary_monitor() else {
        return;
    };
    let p = mon.position();
    let s = mon.size();
    let full = (p.x, p.y, s.width as i32, s.height as i32);
    let Some(rect) = geometry::clamp_rect_prefer_work(
        crate::platform::work_area_at(p.x + full.2 / 2, p.y + full.3 / 2),
        Some(full),
    ) else {
        return;
    };
    if let (Ok(inner), Ok(outer), Ok(scale)) = (win.inner_size(), win.outer_size(), win.scale_factor()) {
        let chrome_w = outer.width.saturating_sub(inner.width) as f64 / scale;
        let chrome_h = outer.height.saturating_sub(inner.height) as f64 / scale;
        let (min_w, min_h) = min_size.unwrap_or((120.0, 60.0));
        let max_w = (rect.2 as f64 / scale - chrome_w - 24.0).max(min_w);
        let max_h = (rect.3 as f64 / scale - chrome_h - 24.0).max(min_h);
        let cur_w = inner.width as f64 / scale;
        let cur_h = inner.height as f64 / scale;
        if cur_w > max_w + 1.0 || cur_h > max_h + 1.0 {
            let _ = win.set_size(tauri::LogicalSize::new(cur_w.min(max_w), cur_h.min(max_h)));
        }
    }
    let Ok(os) = win.outer_size() else {
        return;
    };
    let x = rect.0 + (rect.2 - os.width as i32) / 2;
    let y = rect.1 + (rect.3 - os.height as i32) / 2;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
}

/// 藏起窗口并返回藏之前的真实可见性（供事后恢复）
pub(crate) fn hide_window(app: &AppHandle, label: &str) -> bool {
    match app.get_webview_window(label) {
        Some(w) if w.is_visible().unwrap_or(false) => {
            let _ = w.hide();
            true
        }
        _ => false,
    }
}

/// 按记录的可见性恢复窗口（和 hide_window 配对，各调用点共用同一对 label）
pub(crate) fn show_window(app: &AppHandle, label: &str, was_visible: bool) {
    if was_visible {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.show();
        }
    }
}

/// 开始翻译就把设置窗关掉：截图/输入/划词都会激活 App，激活时 macOS 会把还开着的设置窗
/// 一起带到卡片下面（用户看到的「设置页面跟一起弹出来」）；设置窗本来就是用完即弃（点 ✕ 即销毁）
pub(crate) fn close_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.close();
    }
}

// 仅第一次关闭给前端留出保存时间。重复关闭走系统默认路径，不能一直被拦截。
#[derive(Default)]
struct SettingsClose {
    requested: AtomicBool,
    destroyed: AtomicBool,
}

impl SettingsClose {
    fn begin(&self) -> bool {
        !self.requested.swap(true, Ordering::SeqCst)
    }

    fn should_finish(&self) -> bool {
        !self.destroyed.load(Ordering::SeqCst)
    }
}

fn install_settings_close(win: &tauri::WebviewWindow) {
    static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);
    let state = std::sync::Arc::new(SettingsClose::default());
    let app = win.app_handle().clone();
    win.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => state.destroyed.store(true, Ordering::SeqCst),
        tauri::WindowEvent::CloseRequested { api, .. } if state.begin() => {
            let Some(window) = app.get_webview_window("settings") else { return };
            // 每次只接收本次请求的回执，旧窗口的迟到消息不能关闭新窗口。
            let reply = format!("settings-close-ready-{}", NEXT_REQUEST.fetch_add(1, Ordering::Relaxed));
            let (tx, rx) = tokio::sync::oneshot::channel();
            let listener = app.once(reply.clone(), move |_| { let _ = tx.send(()); });
            if app.emit_to("settings", "settings-close-request", reply).is_err() {
                app.unlisten(listener);
                return;
            }
            api.prevent_close();
            let state = state.clone();
            tauri::async_runtime::spawn(async move {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), rx).await;
                window.app_handle().unlisten(listener);
                if state.should_finish() {
                    if let Err(err) = window.destroy() {
                        eprintln!("[settings] 销毁窗口失败，可再次关闭: {err}");
                    }
                }
            });
        }
        _ => {}
    });
}

/// 已存在则 show+置前；没建过就在事件循环线程按需创建为隐藏态（内容就绪后前端自己 show），首次创建居中。
/// macOS 用 Overlay 标题栏（交通灯浮在自绘头部上）；drag_drop: true 加 disable_drag_drop_handler（设置窗要拖拽排序）；
/// borderless: true 建为无边框透明置顶小窗（划词切换 HUD），已存在时只 show 不抢焦点
fn spawn_or_show_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    url: &str,
    w: f64,
    h: f64,
    min_size: Option<(f64, f64)>,
    resizable: bool,
    drag_drop: bool,
    borderless: bool,
) {
    if let Some(win) = app.get_webview_window(label) {
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
        let _ = win.show();
        if !borderless {
            let _ = win.set_focus();
        }
        return;
    }
    let for_builder = app.clone();
    let owned_label = label.to_string();
    let owned_title = title.to_string();
    let owned_url = url.to_string();
    // Windows 上 webview 窗口必须在事件循环线程创建，托盘/快捷键/齿轮回调不保证在主线程
    let spawn = app.run_on_main_thread(move || {
        // 多个打开请求可能同时通过外层检查，主线程创建前再确认一次。
        if for_builder.get_webview_window(&owned_label).is_some() {
            return;
        }
        // macOS 分支会重新赋值 builder，Windows 构建下可能才是 unused_mut
        #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
        let mut builder = tauri::WebviewWindowBuilder::new(
            &for_builder,
            &owned_label,
            tauri::WebviewUrl::App(owned_url.into()),
        )
        .title(&owned_title)
        .inner_size(w, h)
        .resizable(resizable)
        .visible(false);
        if let Some((mw, mh)) = min_size {
            builder = builder.min_inner_size(mw, mh);
        }
        if drag_drop {
            builder = builder.disable_drag_drop_handler();
        }
        if borderless {
            builder = builder
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .shadow(false);
        }
        #[cfg(target_os = "macos")]
        {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
        }
        match builder.build() {
            Ok(win) => {
                if owned_label == "settings" {
                    install_settings_close(&win);
                }
                if borderless || is_transparent_overlay_label(&owned_label) {
                    // Windows 上无边框透明窗（含按需创建的 hud）必须同步关闭 Win11 系统圆角并锁死透明底色，
                    // 避免 DWM 叠出圆角或深色黑框
                    #[cfg(windows)]
                    crate::platform::disable_rounding(&win);
                    let _ = win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                }
                center_window(&win, min_size);
            }
            Err(e) => eprintln!("[{owned_label}] 创建窗口失败: {e}"),
        }
    });
    if let Err(e) = spawn {
        eprintln!("[{label}] 调度创建失败: {e}");
    }
}

/// HUD 最新文案：新建窗口的首帧由页面挂载后 hud_take_text 领取（建窗 emit 早于监听注册）
static HUD_TEXT: Mutex<Option<String>> = Mutex::new(None);

/// 屏幕中央胶囊回执，1.2s 自动关。系统 toast 显示约 7s 且连按排队、macOS 样式不可控，
/// 自绘 HUD 两端一致；复用同一窗口只盖文案重计时，最后一条必是最新事件；close 销毁自回收 renderer
pub(crate) fn show_hud(app: &AppHandle, text: &str) {
    *HUD_TEXT.lock() = Some(text.to_string());
    if let Some(win) = app.get_webview_window("hud") {
        let _ = win.show();
        let _ = app.emit("hud_text", text);
        return;
    }
    // shortcut: close 在途的同帧再按可能走新建分支丢一次 emit，但新窗挂载领到的仍是最新文案
    spawn_or_show_window(app, "hud", "Wordpeek", "/?page=hud", 360.0, 72.0, None, false, false, true);
}

/// HUD 页面挂载后领首帧文案（取走即清空，避免下次重建重复显示旧提示）
#[tauri::command]
pub(crate) fn hud_take_text() -> Option<String> {
    HUD_TEXT.lock().take()
}

/// 系统标题栏跟窗口 body 同色（前端每次主题落地时把当前 --paper/--wash/--ink 传上来）。
/// Win11 默认给标题栏铺壁纸调的 Mica 色，和纸面/外壳灰差一截，看上去像没对齐；
/// Win10 及更早不认这些属性，调用失败静默忽略
#[tauri::command]
pub(crate) fn set_caption_color(window: tauri::WebviewWindow, bg: String, fg: String) {
    // 无边框透明小窗（划词弹窗/图标/截图/HUD）没有 NC 区域，严禁写入 DWM 标题栏颜色
    if is_transparent_overlay_label(window.label()) || !window.is_decorated().unwrap_or(false) {
        return;
    }
    #[cfg(windows)]
    {
        use ::windows::Win32::Foundation::{COLORREF, HWND};
        use ::windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        };
        use ::windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        };
        // DWM 要的是 0x00bbggrr，不是 CSS 的 0xrrggbb
        let parse = |hex: &str| -> Option<COLORREF> {
            let h = hex.trim().trim_start_matches('#');
            let n = u32::from_str_radix(h, 16).ok().filter(|_| h.len() == 6)?;
            Some(COLORREF((n & 0x00ff00) | ((n >> 16) & 0xff) | ((n & 0xff) << 16)))
        };
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(hwnd.0 as *mut core::ffi::c_void);
        for (attr, hex) in [
            (DWMWA_CAPTION_COLOR, &bg),
            (DWMWA_BORDER_COLOR, &bg),
            (DWMWA_TEXT_COLOR, &fg),
        ] {
            let Some(color) = parse(hex) else {
                continue;
            };
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    attr,
                    &color as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<COLORREF>() as u32,
                );
            }
        }
        // 属性写完要一次 NC 重算，否则窗口还挂着旧标题栏的合成表面
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
    #[cfg(not(windows))]
    let _ = (window, bg, fg);
}

/// 显示设置窗口（齿轮按钮/托盘菜单共用）。点 ✕ 即销毁回收常驻 renderer；
/// 一级菜单与窗口尺寸/最大化态均持久化，重开自动恢复
#[tauri::command]
pub(crate) fn open_settings(app: AppHandle) {
    // 单实例 WM_COPYDATA、托盘及同步 IPC 回调都可能运行在窗口线程。
    // 先退出当前消息处理，再由工作线程投递建窗任务，避免同步嵌套创建 WebView2。
    tauri::async_runtime::spawn_blocking(move || show_settings(app));
}

fn show_settings(app: AppHandle) {
    let layout = app
        .state::<crate::translate::SharedConfig>()
        .lock()
        .settings_window
        .clone();
    spawn_or_show_window(
        &app,
        "settings",
        "Wordpeek 设置",
        "/?page=settings",
        layout.width,
        layout.height,
        Some((560.0, 420.0)),
        true,
        true,
        false,
    );
}

/// 显示输入翻译窗口（托盘菜单/快捷键共用）。点 ✕ 即销毁，回收常驻 WebView2 renderer（~60MB）；
/// 支持自由缩放、最大化与上次尺寸恢复
pub(crate) fn open_input_window(app: &AppHandle) {
    // 先关掉设置窗：输入窗抢前台时 App 激活会把它一起带到卡片下面
    close_settings(app);
    let layout = app
        .state::<crate::translate::SharedConfig>()
        .lock()
        .input_window
        .clone();
    spawn_or_show_window(
        app,
        "input",
        "Wordpeek 输入翻译",
        "/?page=input",
        layout.width,
        layout.height,
        Some((460.0, 320.0)),
        true,
        false,
        false,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparent_overlay_label_matches_only_overlay_windows() {
        for label in TRANSPARENT_OVERLAY_LABELS {
            assert!(is_transparent_overlay_label(label), "{label} 应判为透明浮层窗");
        }
        assert!(is_transparent_overlay_label("icon"));
        assert!(is_transparent_overlay_label("screenshot"));
        assert!(is_transparent_overlay_label("hud"));

        for regular in ["main", "settings", "input", "", "ICON", "overlay"] {
            assert!(
                !is_transparent_overlay_label(regular),
                "{regular:?} 不应判为透明浮层窗"
            );
        }
    }

    fn assert_transparent_windows_in_config(raw: &str, file_name: &str) {
        let doc: serde_json::Value =
            serde_json::from_str(raw).unwrap_or_else(|e| panic!("{file_name} 解析失败: {e}"));
        let windows = doc["app"]["windows"]
            .as_array()
            .unwrap_or_else(|| panic!("{file_name} 缺少 app.windows 数组"));

        let icon = windows
            .iter()
            .find(|w| w["label"].as_str() == Some("icon"))
            .unwrap_or_else(|| panic!("{file_name} 缺少 icon 窗口配置"));
        assert_eq!(icon["width"].as_u64(), Some(36), "{file_name} icon 宽度必须为 36");
        assert_eq!(icon["height"].as_u64(), Some(36), "{file_name} icon 高度必须为 36");
        assert_eq!(icon["transparent"].as_bool(), Some(true), "{file_name} icon 必须 transparent: true");
        assert_eq!(icon["decorations"].as_bool(), Some(false), "{file_name} icon 必须 decorations: false");
        assert_eq!(icon["shadow"].as_bool(), Some(false), "{file_name} icon 必须 shadow: false");
        assert_eq!(icon["resizable"].as_bool(), Some(false), "{file_name} icon 必须 resizable: false");
        assert_eq!(icon["url"].as_str(), Some("/?page=icon"), "{file_name} icon URL 必须为 /?page=icon");

        let screenshot = windows
            .iter()
            .find(|w| w["label"].as_str() == Some("screenshot"))
            .unwrap_or_else(|| panic!("{file_name} 缺少 screenshot 窗口配置"));
        assert_eq!(
            screenshot["transparent"].as_bool(),
            Some(true),
            "{file_name} screenshot 必须 transparent: true"
        );
        assert_eq!(
            screenshot["decorations"].as_bool(),
            Some(false),
            "{file_name} screenshot 必须 decorations: false"
        );
        assert_eq!(
            screenshot["shadow"].as_bool(),
            Some(false),
            "{file_name} screenshot 必须 shadow: false"
        );
        assert_eq!(
            screenshot["url"].as_str(),
            Some("/?page=screenshot"),
            "{file_name} screenshot URL 必须为 /?page=screenshot"
        );
    }

    #[test]
    fn tauri_configs_preserve_transparent_overlay_window_invariants() {
        let base_conf = include_str!("../tauri.conf.json");
        let win_conf = include_str!("../tauri.windows.conf.json");
        assert_transparent_windows_in_config(base_conf, "tauri.conf.json");
        assert_transparent_windows_in_config(win_conf, "tauri.windows.conf.json");

        // CSP 必须放行 img-src data: 以支持本地编码的背景图与截图定格图
        let doc: serde_json::Value = serde_json::from_str(base_conf).unwrap();
        let csp = doc["app"]["security"]["csp"].as_str().unwrap_or("");
        assert!(
            csp.contains("img-src") && csp.contains("data:"),
            "tauri.conf.json CSP 应允许 data: 图片: {csp}"
        );
    }

    #[test]
    fn settings_close_only_defers_once_and_never_targets_a_reopened_window() {
        let first = super::SettingsClose::default();
        assert!(first.begin());
        assert!(first.should_finish());
        assert!(!first.begin(), "首次销毁失败后，重试必须走原生关闭");
        first.destroyed.store(true, std::sync::atomic::Ordering::SeqCst);
        let reopened = super::SettingsClose::default();
        assert!(reopened.begin());
        assert!(!first.should_finish());
        assert!(reopened.should_finish());
    }

    #[test]
    fn default_capability_allows_window_destroy_for_close_requested_handlers() {
        // 前端注册 onCloseRequested 后，Tauri v2 会在回调结束时调用 window.destroy()；
        // 缺少 core:window:allow-destroy 会导致设置窗点关闭毫无反应
        let raw = include_str!("../capabilities/default.json");
        let doc: serde_json::Value =
            serde_json::from_str(raw).expect("capabilities/default.json 解析失败");
        let perms = doc["permissions"]
            .as_array()
            .expect("capabilities/default.json 缺少 permissions 数组");
        let has = |p: &str| perms.iter().any(|v| v.as_str() == Some(p));
        assert!(has("core:window:allow-close"), "必须包含 core:window:allow-close");
        assert!(
            has("core:window:allow-destroy"),
            "必须包含 core:window:allow-destroy，否则 onCloseRequested 无法销毁窗口"
        );
        assert!(
            has("core:window:allow-is-maximized"),
            "必须包含 core:window:allow-is-maximized，供自适应高度跳过最大化状态"
        );
        assert!(
            has("core:window:allow-maximize"),
            "必须包含 core:window:allow-maximize，供恢复窗口最大化状态"
        );
    }
}
