//! 清理已被移除的 Our Free Model（免费模型插件）留下的旧文件与进程。
//!
//! 新版本不再打包、也不再启动这个插件；升级安装后只需要做一次「扫尾」：
//! 1. 旧插件可能还有一次孤儿 Node 进程在运行（上一次应用崩溃 / 被强杀留下的）。
//!    只结束**能证明属于这个旧插件**的进程（锁文件 pid + 命令行里出现该数据目录），
//!    与旧实现的安全边界一致；读不出命令行时保守地不动手；
//! 2. 删除扩展数据目录 `<appData>/extensions/our-free-model`（含 data / runtime / 日志）；
//! 3. 删除旧安装目录里随包带的 `resources/ofm` 与旧版为插件准备的 `resources/node`。
//!
//! 这个模块只有「删除/回收」能力，没有任何启动、下载或模型路由入口。清理是幂等的：
//! 目录已经不存在时直接返回成功，不制造额外写入。

use std::path::{Path, PathBuf};
use std::process::Stdio;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use serde::Serialize;
use tauri::{AppHandle, Manager};

const LEGACY_EXTENSION_DIR: &str = "extensions/our-free-model";
const LEGACY_RESOURCE_DIRS: [&str; 2] = ["ofm", "node"];

#[derive(Serialize, Clone, Debug, Default)]
pub struct LegacyFreeModelCleanupReport {
    pub killed_pid: Option<u32>,
    pub extension_removed: bool,
    pub bundled_resources_removed: bool,
    pub errors: Vec<String>,
}

fn legacy_extension_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::app_data_dir_path(app)
        .map_err(|e| format!("取不到应用数据目录：{e}"))?
        .join(LEGACY_EXTENSION_DIR))
}

/// 只删掉确实存在的目录/文件；并发场景下目标刚好消失（NotFound）不算失败。
fn remove_path_if_exists(path: &Path) -> Result<bool, String> {
    if path.is_dir() {
        match std::fs::remove_dir_all(path) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    } else if path.is_file() {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    } else {
        Ok(false)
    }
}

fn lock_holder_pid(data_dir: &Path) -> Option<u32> {
    let text = std::fs::read_to_string(data_dir.join("service.lock")).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&text).ok()?;
    parsed.get("pid").and_then(|v| v.as_u64()).and_then(|v| u32::try_from(v).ok())
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("tasklist")
            .arg("/FI")
            .arg(format!("PID eq {pid}"))
            .arg("/NH")
            .creation_flags(0x0800_0000) /* CREATE_NO_WINDOW */
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).contains(&pid.to_string()))
            .unwrap_or(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
        true
    }
}

fn process_command_line(pid: u32) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let script = format!("(Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\").CommandLine");
        let out = std::process::Command::new("powershell")
            .arg("-NoProfile")
            .arg("-NonInteractive")
            .arg("-Command")
            .arg(script)
            .creation_flags(0x0800_0000) /* CREATE_NO_WINDOW */
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() { None } else { Some(text) }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
        None
    }
}

/// 旧插件进程的命令行里会出现它的数据目录（`node.exe <...> --data-dir <dir>`）。
/// 归一化分隔符与大小写；只有能证明是这个数据目录的进程才允许结束。
fn is_legacy_plugin_command(command_line: &str, data_dir: &Path) -> bool {
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();
    let dir = norm(&data_dir.to_string_lossy());
    !dir.is_empty() && norm(command_line).contains(&dir)
}

/// 尽力结束旧插件留下的锁持有者。无法证明身份 / 读不到命令行时不动手。
async fn stop_leftover_plugin(data_dir: &Path) -> Option<u32> {
    let pid = lock_holder_pid(data_dir)?;
    let command_line = process_command_line(pid)?;
    if !is_legacy_plugin_command(&command_line, data_dir) {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = tokio::process::Command::new("taskkill")
            .arg("/PID")
            .arg(pid.to_string())
            .arg("/T")
            .arg("/F")
            .creation_flags(0x0800_0000) /* CREATE_NO_WINDOW */
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .await;
        for _ in 0..30 {
            if !pid_alive(pid) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let _ = std::fs::remove_file(data_dir.join("service.lock"));
        Some(pid)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
        None
    }
}

/// 启动迁移入口：停旧进程、删旧扩展数据与旧安装资源。失败项放进 `errors` 供界面如实告警。
#[tauri::command]
pub async fn cleanup_legacy_free_model_plugin(
    app: AppHandle,
) -> Result<LegacyFreeModelCleanupReport, String> {
    let mut report = LegacyFreeModelCleanupReport::default();

    let extension = legacy_extension_dir(&app)?;
    if extension.exists() {
        let data_dir = extension.join("data");
        report.killed_pid = stop_leftover_plugin(&data_dir).await;
        // 锁文件或运行时文件偶尔需要一点时间释放；失败时留给下一次启动重试。
        match remove_path_if_exists(&extension) {
            Ok(removed) => report.extension_removed = removed,
            Err(e) => report.errors.push(format!("旧版插件数据目录删除失败（{}）：{e}", extension.display())),
        }
    }

    if let Ok(resource_dir) = app.path().resource_dir() {
        for name in LEGACY_RESOURCE_DIRS {
            let legacy = resource_dir.join("resources").join(name);
            if !legacy.exists() {
                continue;
            }
            match remove_path_if_exists(&legacy) {
                Ok(removed) => report.bundled_resources_removed = report.bundled_resources_removed || removed,
                Err(e) => report.errors.push(format!("旧版插件安装资源删除失败（{}）：{e}", legacy.display())),
            }
        }
    } else {
        report.errors.push("取不到资源目录，旧版插件安装资源未能检查".to_string());
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_plugin_command_must_include_its_data_dir() {
        let data = Path::new(r"C:\data\extensions\our-free-model\data");
        assert!(is_legacy_plugin_command(
            r#"node.exe C:\data\extensions\our-free-model\cli.mjs --data-dir C:\data\extensions\our-free-model\data"#,
            data
        ));
        assert!(!is_legacy_plugin_command(
            r#"node.exe C:\other\app\cli.mjs --data-dir C:\data\extensions\other\data"#,
            data
        ));
        assert!(!is_legacy_plugin_command("", data));
    }

    #[test]
    fn resource_cleanup_targets_removed_plugin_runtime_only() {
        assert_eq!(LEGACY_RESOURCE_DIRS, ["ofm", "node"]);
        assert_eq!(LEGACY_EXTENSION_DIR, "extensions/our-free-model");
    }
}
