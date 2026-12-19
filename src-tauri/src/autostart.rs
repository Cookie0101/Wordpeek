//! 开机自启管理（零额外依赖）：
//! - Windows：读写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `Wordpeek` 键值
//! - macOS：读写 `~/Library/LaunchAgents/com.wordpeek.desktop.plist`

#[cfg(windows)]
mod imp {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE,
        REG_SZ,
    };

    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const VALUE_NAME: &str = "Wordpeek";

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn is_enabled() -> bool {
        let subkey = to_wide(RUN_SUBKEY);
        let name = to_wide(VALUE_NAME);
        let mut hkey = HKEY::default();
        unsafe {
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                0,
                KEY_READ,
                &mut hkey,
            )
            .is_err()
            {
                return false;
            }
            let mut size: u32 = 0;
            let ok = RegQueryValueExW(
                hkey,
                PCWSTR(name.as_ptr()),
                None,
                None,
                None,
                Some(&mut size),
            )
            .is_ok();
            let _ = RegCloseKey(hkey);
            // 至少包含一个非空字符 + NUL（> 2 字节）
            ok && size > 2
        }
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let subkey = to_wide(RUN_SUBKEY);
        let name = to_wide(VALUE_NAME);
        let mut hkey = HKEY::default();
        unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(subkey.as_ptr()),
                0,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            )
            .ok()
            .map_err(|e| format!("打开注册表启动项失败: {e}"))?;

            let res = if enabled {
                let exe = std::env::current_exe()
                    .map_err(|e| format!("获取程序路径失败: {e}"))?;
                let cmd = super::format_windows_run_value(&exe.to_string_lossy());
                let wide = to_wide(&cmd);
                let bytes = std::slice::from_raw_parts(
                    wide.as_ptr() as *const u8,
                    wide.len() * std::mem::size_of::<u16>(),
                );
                RegSetValueExW(hkey, PCWSTR(name.as_ptr()), 0, REG_SZ, Some(bytes))
                    .ok()
                    .map_err(|e| format!("写入开机自启失败: {e}"))
            } else {
                let err = RegDeleteValueW(hkey, PCWSTR(name.as_ptr()));
                if err.is_ok() || err == ERROR_FILE_NOT_FOUND {
                    Ok(())
                } else {
                    Err(format!("移除开机自启失败: {:?}", err))
                }
            };
            let _ = RegCloseKey(hkey);
            res
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::path::PathBuf;

    fn plist_path() -> Result<PathBuf, String> {
        let home = std::env::var("HOME").map_err(|_| "无法定位用户主目录".to_string())?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join("com.wordpeek.desktop.plist"))
    }

    pub fn is_enabled() -> bool {
        plist_path().is_ok_and(|p| p.exists())
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let path = plist_path()?;
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("获取程序路径失败: {e}"))?;
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)
                    .map_err(|e| format!("创建 LaunchAgents 目录失败: {e}"))?;
            }
            let xml = super::format_macos_plist(&exe.to_string_lossy());
            std::fs::write(&path, xml).map_err(|e| format!("写入开机自启配置失败: {e}"))?;
        } else if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("移除开机自启配置失败: {e}"));
            }
        }
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn is_enabled() -> bool {
        false
    }
    pub fn set_enabled(_enabled: bool) -> Result<(), String> {
        Err("当前平台暂不支持开机自启".into())
    }
}

/// Windows Run 键值加双引号，避免安装路径含空格时启动失败
pub(crate) fn format_windows_run_value(exe_path: &str) -> String {
    let trimmed = exe_path.trim().trim_matches('"');
    format!("\"{trimmed}\"")
}

/// macOS LaunchAgent plist 内容（含 XML 基础转义）
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn format_macos_plist(exe_path: &str) -> String {
    let escaped = exe_path
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.wordpeek.desktop</string>
  <key>ProgramArguments</key>
  <array>
    <string>{escaped}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
    )
}

#[tauri::command]
pub(crate) fn get_autostart() -> bool {
    imp::is_enabled()
}

#[tauri::command]
pub(crate) fn set_autostart(enabled: bool) -> Result<bool, String> {
    imp::set_enabled(enabled)?;
    Ok(imp::is_enabled())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_run_value_quotes_path_with_spaces() {
        assert_eq!(
            format_windows_run_value(r"C:\Program Files\Wordpeek\wordpeek.exe"),
            r#""C:\Program Files\Wordpeek\wordpeek.exe""#
        );
        // 已有引号不重复包裹
        assert_eq!(
            format_windows_run_value(r#""C:\Wordpeek\wordpeek.exe""#),
            r#""C:\Wordpeek\wordpeek.exe""#
        );
    }

    #[test]
    fn macos_plist_escapes_special_chars() {
        let xml = format_macos_plist("/Applications/A&B/Wordpeek.app/Contents/MacOS/wordpeek");
        assert!(xml.contains("<string>com.wordpeek.desktop</string>"));
        assert!(xml.contains("A&amp;B"));
        assert!(xml.contains("<key>RunAtLoad</key>"));
    }
}
