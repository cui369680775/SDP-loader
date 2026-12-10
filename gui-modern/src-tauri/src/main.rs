#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Once;
use std::thread;
use std::time::Duration;
#[cfg(desktop)]
use tauri::Manager;

#[derive(Debug, Deserialize)]
struct RunConfig {
    host: String,
    port: i64,
    csv_path: String,
    public_key: String,
    wireguard_key_strategy: Option<String>,
    wireguard_peer_public_key: Option<String>,
    wireguard_endpoint: Option<String>,
    duration_sec: i64,
    concurrency: i64,
    timeout_sec: i64,
    mode: String,
    insecure: bool,
    precheck_enabled: bool,
    precheck_target: i64,
    precheck_concurrency: i64,
    access_policy_rps: i64,
}

const DEFAULT_WIREGUARD_KEY_STRATEGY: &str = "static";
const DEFAULT_WIREGUARD_PEER_PUBLIC_KEY: &str = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=";

#[derive(Debug, Serialize)]
struct EnsureServicesResp {
    root_dir: String,
    manager_running: bool,
    agent_running: bool,
    manager_started: bool,
    agent_started: bool,
    version_mismatch: bool,
    version_hint: String,
}

#[derive(Debug, Serialize)]
struct DiagnoseResp {
    root_dir: String,
    manager_port_open: bool,
    agent_port_open: bool,
    manager_pid: Option<u32>,
    agent_pid: Option<u32>,
    version_mismatch: bool,
    version_hint: String,
}

#[derive(Debug, Serialize)]
struct DeliveryReadinessResp {
    ready: bool,
    root_dir: String,
    missing_bins: Vec<String>,
}

#[derive(Debug, Serialize)]
struct CsvPreviewResp {
    path: String,
    content: String,
    row_count: usize,
    truncated: bool,
}

#[tauri::command]
fn build_loader_command(run: RunConfig, scenario_file: String) -> String {
    let wireguard_key_strategy = run
        .wireguard_key_strategy
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_WIREGUARD_KEY_STRATEGY);
    let wireguard_peer_public_key = run
        .wireguard_peer_public_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_WIREGUARD_PEER_PUBLIC_KEY);
    let wireguard_endpoint = run
        .wireguard_endpoint
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    format!(
        "./quic-loader -host={} -port={} -csv={} -public-key={} -wireguard-key-strategy={} -wireguard-peer-public-key={} -wireguard-endpoint={} -duration={}s -concurrency={} -timeout={}s -mode={} -scenario=full -insecure={} -precheck={} -precheck-target={} -precheck-concurrency={} -access-policy-rps={} -scenario-file={}",
        run.host,
        run.port,
        run.csv_path,
        run.public_key,
        wireguard_key_strategy,
        wireguard_peer_public_key,
        wireguard_endpoint,
        run.duration_sec,
        run.concurrency,
        run.timeout_sec,
        run.mode,
        run.insecure,
        run.precheck_enabled,
        run.precheck_target,
        run.precheck_concurrency,
        run.access_policy_rps,
        scenario_file
    )
}

#[tauri::command]
fn ensure_local_services() -> Result<EnsureServicesResp, String> {
    let root = resolve_workspace_root()?;
    let manager_exe = runtime_bin(&root, "quic-agent-manager.exe");
    let agent_exe = runtime_bin(&root, "quic-remote-agent.exe");
    let loader_exe = runtime_bin(&root, "quic-loader.exe");
    let business_loader_exe = runtime_bin(&root, "business-loader.exe");
    let seed_loader_exe = runtime_bin(&root, "seed-loader.exe");
    let work_dir = root.join("result").join("remote-jobs");
    let bundle_dir = resolve_bundle_dir(&root);
    let manager_data_dir = persistent_manager_data_dir(&root);
    migrate_legacy_manager_data(&root, &manager_data_dir)?;

    let mut manager_running = is_port_open("127.0.0.1:60443");
    let mut agent_running = is_port_open("127.0.0.1:60442");
    let mut manager_started = false;
    let mut agent_started = false;
    let mut manager_attempt_ms = 0i64;
    let mut agent_attempt_ms = 0i64;

    if !manager_running {
        if !manager_exe.exists() {
            return Err(format!("manager not found: {}", manager_exe.display()));
        }
        let mut cmd = Command::new(&manager_exe);
        cmd.current_dir(&root)
            .arg("-port")
            .arg("60443")
            .arg("-work-dir")
            .arg(manager_data_dir.to_string_lossy().to_string())
            .arg("-store")
            .arg(
                manager_data_dir
                    .join("agents.json")
                    .to_string_lossy()
                    .to_string(),
            )
            .arg("-history-store")
            .arg(
                manager_data_dir
                    .join("run-history.json")
                    .to_string_lossy()
                    .to_string(),
            )
            .arg("-local-agent-bin")
            .arg(agent_exe.to_string_lossy().to_string())
            .arg("-local-loader-bin")
            .arg(loader_exe.to_string_lossy().to_string())
            .arg("-local-business-loader-bin")
            .arg(business_loader_exe.to_string_lossy().to_string())
            .arg("-local-seed-loader-bin")
            .arg(seed_loader_exe.to_string_lossy().to_string())
            .arg("-local-work-dir")
            .arg(work_dir.to_string_lossy().to_string())
            .arg("-bundle-dir")
            .arg(bundle_dir.to_string_lossy().to_string());
        attach_log(&mut cmd, &manager_data_dir.join("manager.log"));
        manager_attempt_ms = wall_clock_ms();
        let pid = spawn_detached(cmd)?;
        write_runtime_pid(&root, "manager.pid", pid);
        manager_started = true;
        manager_running = wait_port("127.0.0.1:60443", 50, 100);
    }

    if !manager_running {
        return Err(startup_failure(
            "manager start failed on 60443",
            &manager_data_dir.join("manager.log"),
            manager_attempt_ms.saturating_sub(2000),
        ));
    }

    if !agent_running {
        // Prefer manager-managed startup to keep one process owner.
        agent_attempt_ms = wall_clock_ms();
        let ok = call_manager_ensure();
        if !ok {
            if !agent_exe.exists() {
                return Err(format!("agent not found: {}", agent_exe.display()));
            }
            let mut cmd = Command::new(&agent_exe);
            cmd.current_dir(&root)
                .arg("-listen")
                .arg(":60442")
                .arg("-loader-bin")
                .arg(loader_exe.to_string_lossy().to_string())
                .arg("-business-loader-bin")
                .arg(business_loader_exe.to_string_lossy().to_string())
                .arg("-seed-loader-bin")
                .arg(seed_loader_exe.to_string_lossy().to_string())
                .arg("-work-dir")
                .arg(work_dir.to_string_lossy().to_string());
            attach_log(&mut cmd, &manager_data_dir.join("local-agent.log"));
            let pid = spawn_detached(cmd)?;
            write_runtime_pid(&root, "agent.pid", pid);
            agent_started = true;
        } else {
            agent_started = true;
        }
        agent_running = wait_port("127.0.0.1:60442", 50, 100);
    }

    if !agent_running {
        return Err(startup_failure(
            "agent start failed on 60442",
            &manager_data_dir.join("local-agent.log"),
            agent_attempt_ms.saturating_sub(2000),
        ));
    }

    let (version_mismatch, version_hint) = local_version_mismatch_hint(&root)?;

    Ok(EnsureServicesResp {
        root_dir: root.to_string_lossy().to_string(),
        manager_running,
        agent_running,
        manager_started,
        agent_started,
        version_mismatch,
        version_hint,
    })
}

fn persistent_manager_data_dir(root: &Path) -> PathBuf {
    manager_data_dir_from(
        root,
        std::env::var_os("LOCALAPPDATA")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from),
    )
}

fn manager_data_dir_from(root: &Path, local_app_data: Option<PathBuf>) -> PathBuf {
    local_app_data
        .map(|base| base.join("SDPPerfLoad").join("manager-data"))
        .unwrap_or_else(|| root.parent().unwrap_or(root).join("manager-data"))
}

fn migrate_legacy_manager_data(root: &Path, target_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(target_dir)
        .map_err(|error| format!("create manager data directory failed: {error}"))?;
    let legacy_dir = root.join("manager-data");
    for name in ["agents.json", "run-history.json"] {
        let source = legacy_dir.join(name);
        let target = target_dir.join(name);
        if source.exists() && !target.exists() {
            fs::copy(&source, &target).map_err(|error| {
                format!(
                    "migrate {} to persistent manager data failed: {error}",
                    name
                )
            })?;
        }
    }
    Ok(())
}

#[tauri::command]
fn restart_local_services() -> Result<EnsureServicesResp, String> {
    stop_process_by_listen_port(60442)?;
    stop_process_by_listen_port(60443)?;
    // Wait a short moment for ports to be released.
    thread::sleep(Duration::from_millis(500));
    ensure_local_services()
}

#[tauri::command]
fn diagnose_local_services() -> Result<DiagnoseResp, String> {
    let root = resolve_workspace_root()?;
    let manager_pid = get_listening_pid(60443)?;
    let agent_pid = get_listening_pid(60442)?;
    let (version_mismatch, version_hint) = local_version_mismatch_hint(&root)?;

    Ok(DiagnoseResp {
        root_dir: root.to_string_lossy().to_string(),
        manager_port_open: manager_pid.is_some(),
        agent_port_open: agent_pid.is_some(),
        manager_pid,
        agent_pid,
        version_mismatch,
        version_hint,
    })
}

#[tauri::command]
fn check_delivery_readiness() -> Result<DeliveryReadinessResp, String> {
    let root = resolve_root_candidate()?;
    let mut missing = Vec::new();
    for name in [
        "quic-loader.exe",
        "business-loader.exe",
        "seed-loader.exe",
        "quic-remote-agent.exe",
        "quic-agent-manager.exe",
    ] {
        if !runtime_bin(&root, name).exists() {
            missing.push(name.to_string());
        }
    }
    Ok(DeliveryReadinessResp {
        ready: missing.is_empty(),
        root_dir: root.to_string_lossy().to_string(),
        missing_bins: missing,
    })
}

#[tauri::command]
fn save_download_file(filename: String, content: String) -> Result<Option<String>, String> {
    let Some(path) = prompt_save_path(&filename)? else {
        return Ok(None);
    };
    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Binary sibling of `save_download_file`.
///
/// Text exports write a String straight to disk, which would corrupt a zip, so
/// the generated .docx travels base64-encoded and is decoded back to bytes here.
#[tauri::command]
fn save_download_file_base64(filename: String, content_base64: String) -> Result<Option<String>, String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    let bytes = STANDARD
        .decode(content_base64.trim())
        .map_err(|e| format!("文件内容解码失败: {e}"))?;
    let Some(path) = prompt_save_path(&filename)? else {
        return Ok(None);
    };
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Opens the system save dialog and returns the chosen path, or None when the
/// user cancelled. Both exporters share this so 文本 and binary saves behave
/// identically (including the cancel/cancelled-dialog distinction below).
fn prompt_save_path(filename: &str) -> Result<Option<PathBuf>, String> {
    let safe_name = filename
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect::<String>();
    let script = format!(
        // Load System.Windows.Forms from the .NET Framework directory by path.
        // On machines with a newer .NET WindowsDesktop runtime, Add-Type/
        // LoadWithPartialName resolves System.Windows.Forms 10.x, which cannot
        // be loaded into the .NET Framework CLR that powers powershell.exe:
        // Add-Type "succeeds" and every type lookup then fails with
        // "Cannot find type [System.Windows.Forms.SaveFileDialog]".
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; $forms = Join-Path $env:SystemRoot 'Microsoft.NET\\Framework64\\v4.0.30319\\System.Windows.Forms.dll'; if (-not (Test-Path -LiteralPath $forms)) {{ $forms = Join-Path $env:SystemRoot 'Microsoft.NET\\Framework\\v4.0.30319\\System.Windows.Forms.dll' }}; if (Test-Path -LiteralPath $forms) {{ [void][System.Reflection.Assembly]::LoadFile($forms) }} else {{ Add-Type -AssemblyName System.Windows.Forms }}; $dialog = New-Object System.Windows.Forms.SaveFileDialog; $dialog.FileName = '{}'; $dialog.OverwritePrompt = $true; if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($dialog.FileName) }} else {{ [Console]::Out.Write('{}') }}",
        safe_name.replace('\\', "_").replace('\'', "_"),
        SAVE_DIALOG_CANCELLED
    );
    let mut command = Command::new(windows_powershell_path());
    // 只加 CREATE_NO_WINDOW：不给这个控制台进程分配控制台窗口，导出时就不会闪一下黑框。
    // 不能用 apply_hidden_process（含 DETACHED_PROCESS），那会连带把 WinForms 保存窗口一起藏掉，
    // 也不能靠 -WindowStyle Hidden——那是进程起来之后再隐藏，闪屏已经发生了。
    command.args(["-NoProfile", "-STA", "-Command", &script]);
    apply_no_console_window(&mut command);
    let output = command
        .output()
        .map_err(|e| format!("打开保存窗口失败: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "打开保存窗口失败: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let selected = String::from_utf8(output.stdout)
        .map_err(|e| format!("保存窗口返回路径解码失败: {e}"))?
        .trim()
        .to_string();
    if selected == SAVE_DIALOG_CANCELLED {
        return Ok(None);
    }
    if selected.is_empty() {
        // 对话框没返回任何结果：不能当成「用户取消」静默吞掉，否则导出看起来毫无反应。
        return Err("保存窗口没有返回结果，导出未完成".to_string());
    }
    Ok(Some(PathBuf::from(selected)))
}

/// Windows PowerShell 5.1 (the .NET Framework host). `powershell` may resolve
/// to a PowerShell 7 shim on machines where both are installed, and the save
/// dialog script depends on the .NET Framework build of WinForms.
#[cfg(target_os = "windows")]
fn windows_powershell_path() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let exe = PathBuf::from(root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if exe.exists() {
            return exe;
        }
    }
    PathBuf::from("powershell")
}

#[cfg(not(target_os = "windows"))]
fn windows_powershell_path() -> PathBuf {
    PathBuf::from("powershell")
}

/// 用户在保存对话框里点了取消时 PowerShell 回传的标记，用来和「对话框根本没起来」区分开。
const SAVE_DIALOG_CANCELLED: &str = "__QUIC_LOADER_SAVE_CANCELLED__";

#[cfg(target_os = "windows")]
fn apply_no_console_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW：只影响控制台窗口，进程自己创建的 GUI 窗口照常显示。
    cmd.creation_flags(0x0800_0000);
}

#[cfg(not(target_os = "windows"))]
fn apply_no_console_window(_cmd: &mut Command) {}

#[tauri::command]
fn read_csv_preview(csv_path: String) -> Result<CsvPreviewResp, String> {
    let path = resolve_csv_path(&csv_path)?;
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("读取 CSV 失败: {} ({})", path.to_string_lossy(), e))?;
    let mut row_count = 0usize;
    let mut non_empty = 0usize;
    for line in content
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
    {
        if line.trim().is_empty() {
            continue;
        }
        if non_empty > 0 {
            row_count += 1;
        }
        non_empty += 1;
    }
    Ok(CsvPreviewResp {
        path: path.to_string_lossy().to_string(),
        content,
        row_count,
        truncated: false,
    })
}

fn resolve_workspace_root() -> Result<PathBuf, String> {
    if let Ok(root) = std::env::var("QUIC_LOADER_ROOT") {
        let p = PathBuf::from(root);
        let normalized = fs::canonicalize(&p).unwrap_or(p);
        if has_required_bins(&normalized) {
            return Ok(normalized);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::current_dir() {
        candidates.push(dir);
    }
    if let Ok(mut exe) = std::env::current_exe() {
        exe.pop();
        candidates.push(exe.clone());
        candidates.push(exe.join(".."));
        candidates.push(exe.join("..").join(".."));
        candidates.push(exe.join("..").join("..").join(".."));
        candidates.push(exe.join("..").join("..").join("..").join(".."));
    }

    for cand in candidates {
        let normalized = fs::canonicalize(&cand).unwrap_or(cand);
        if has_required_bins(&normalized) {
            return Ok(normalized);
        }
    }

    Err("未找到运行时目录。请复制完整发布目录，确保 tools 下包含 quic-loader.exe / business-loader.exe / seed-loader.exe / quic-remote-agent.exe / quic-agent-manager.exe，或设置 QUIC_LOADER_ROOT 指向发布目录。".to_string())
}

fn resolve_root_candidate() -> Result<PathBuf, String> {
    if let Ok(root) = std::env::var("QUIC_LOADER_ROOT") {
        let p = PathBuf::from(root);
        return Ok(fs::canonicalize(&p).unwrap_or(p));
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::current_dir() {
        candidates.push(dir);
    }
    if let Ok(mut exe) = std::env::current_exe() {
        exe.pop();
        candidates.push(exe.clone());
        candidates.push(exe.join(".."));
        candidates.push(exe.join("..").join(".."));
        candidates.push(exe.join("..").join("..").join(".."));
        candidates.push(exe.join("..").join("..").join("..").join(".."));
    }
    let mut best: Option<(usize, PathBuf)> = None;
    for cand in candidates {
        let normalized = fs::canonicalize(&cand).unwrap_or(cand);
        let mut score = 0usize;
        for name in [
            "quic-loader.exe",
            "business-loader.exe",
            "seed-loader.exe",
            "quic-remote-agent.exe",
            "quic-agent-manager.exe",
        ] {
            if runtime_bin(&normalized, name).exists() {
                score += 1;
            }
        }
        match &best {
            None => best = Some((score, normalized)),
            Some((cur, _)) if score > *cur => best = Some((score, normalized)),
            _ => {}
        }
    }
    if let Some((_, path)) = best {
        return Ok(path);
    }
    Err("无法定位发布目录。请复制完整发布目录后运行 sdp_perfload.exe，或设置 QUIC_LOADER_ROOT 指向发布目录。".to_string())
}

fn has_required_bins(dir: &Path) -> bool {
    runtime_bin(dir, "quic-loader.exe").exists()
        && runtime_bin(dir, "business-loader.exe").exists()
        && runtime_bin(dir, "seed-loader.exe").exists()
        && runtime_bin(dir, "quic-remote-agent.exe").exists()
        && runtime_bin(dir, "quic-agent-manager.exe").exists()
}

fn runtime_bin(root: &Path, name: &str) -> PathBuf {
    let tools_path = root.join("tools").join(name);
    if tools_path.exists() {
        return tools_path;
    }
    let local_bin_path = root.join("bin").join(name);
    if local_bin_path.exists() {
        return local_bin_path;
    }
    root.join(name)
}

fn resolve_csv_path(csv_path: &str) -> Result<PathBuf, String> {
    let raw = csv_path.trim();
    if raw.is_empty() {
        return Err("CSV 路径为空".to_string());
    }
    let path = PathBuf::from(raw);
    if path.is_absolute() {
        return Ok(fs::canonicalize(&path).unwrap_or(path));
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(root) = resolve_root_candidate() {
        roots.push(root);
    }
    if let Ok(dir) = std::env::current_dir() {
        roots.push(dir.clone());
        if let Some(parent) = dir.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    if let Ok(mut exe) = std::env::current_exe() {
        exe.pop();
        roots.push(exe.clone());
        for _ in 0..4 {
            if !exe.pop() {
                break;
            }
            roots.push(exe.clone());
        }
    }
    for root in &roots {
        let candidate = root.join(&path);
        if candidate.exists() {
            return Ok(fs::canonicalize(&candidate).unwrap_or(candidate));
        }
    }
    let base = roots
        .into_iter()
        .next()
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));
    Ok(fs::canonicalize(base.join(path)).unwrap_or_else(|_| base.join(raw)))
}

fn is_port_open(addr: &str) -> bool {
    TcpStream::connect(addr).is_ok()
}

fn wait_port(addr: &str, attempts: usize, sleep_ms: u64) -> bool {
    for _ in 0..attempts {
        if is_port_open(addr) {
            return true;
        }
        thread::sleep(Duration::from_millis(sleep_ms));
    }
    false
}

fn wall_clock_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

/// A start failure plus the last line the child logged after this attempt.
///
/// The bare port number tells the operator nothing: Manager and Agent die on
/// license refusals, bind conflicts and missing loader binaries, and the GUI
/// window has no console to show that output. Without a log line the plain
/// prefix is kept so the message stays honest.
fn startup_failure(prefix: &str, log_path: &Path, since_ms: i64) -> String {
    match last_log_line_after(log_path, since_ms) {
        Some(line) => format!("{prefix}: {line}"),
        None => prefix.to_string(),
    }
}

/// The most recent log line stamped at or after `since_ms`.
///
/// The time filter keeps an older fatal line from being blamed on this
/// attempt, and only the tail is read so a multi-megabyte log stays cheap.
fn last_log_line_after(log_path: &Path, since_ms: i64) -> Option<String> {
    let raw = fs::read(log_path).ok()?;
    let start = raw.len().saturating_sub(256 * 1024);
    String::from_utf8_lossy(&raw[start..])
        .lines()
        .filter_map(|line| {
            let at = log_line_timestamp(line)?;
            (at >= since_ms).then(|| line.trim().to_string())
        })
        .filter(|line| !line.is_empty())
        .last()
}

fn call_manager_ensure() -> bool {
    match http_status("127.0.0.1", 60443, "POST", "/api/local-agent/ensure") {
        Ok(code) => code >= 200 && code < 300,
        Err(_) => false,
    }
}

fn http_status(host: &str, port: u16, method: &str, path: &str) -> Result<u16, String> {
    let mut stream =
        TcpStream::connect((host, port)).map_err(|e| format!("connect failed: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| format!("set timeout failed: {e}"))?;
    let req = format!(
        "{} {} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        method, path, host, port
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write request failed: {e}"))?;
    let mut buf = String::new();
    stream
        .read_to_string(&mut buf)
        .map_err(|e| format!("read response failed: {e}"))?;
    let first = buf.lines().next().ok_or("empty response")?;
    let code = first
        .split_whitespace()
        .nth(1)
        .ok_or("malformed status line")?
        .parse::<u16>()
        .map_err(|e| format!("parse status code failed: {e}"))?;
    Ok(code)
}

fn spawn_detached(mut cmd: Command) -> Result<u32, String> {
    #[cfg(target_os = "windows")]
    {
        apply_hidden_process(&mut cmd);
    }
    cmd.spawn()
        .map(|child| child.id())
        .map_err(|e| format!("spawn failed: {e}"))
}

// attach_log redirects a child's stdout/stderr into an append-only log file.
// The GUI is a windowed process without a console, so without this the
// child's `log` output (including [error] lines about a corrupt
// agents.json) is silently discarded. Files above 5 MiB are rotated to a
// single *.old generation first.
fn attach_log(cmd: &mut Command, log_path: &Path) {
    if let Some(dir) = log_path.parent() {
        let _ = fs::create_dir_all(dir);
        if let Ok(meta) = fs::metadata(log_path) {
            if meta.len() > 5 * 1024 * 1024 {
                if let Some(name) = log_path.file_name() {
                    let mut old = name.to_os_string();
                    old.push(".old");
                    let _ = fs::rename(log_path, dir.join(old));
                }
            }
        }
    }
    let file = match fs::OpenOptions::new().create(true).append(true).open(log_path) {
        Ok(file) => file,
        Err(err) => {
            eprintln!("open log {} failed: {err}", log_path.display());
            return;
        }
    };
    let err_file = match file.try_clone() {
        Ok(file) => file,
        Err(err) => {
            eprintln!("clone log handle {} failed: {err}", log_path.display());
            return;
        }
    };
    cmd.stdout(Stdio::from(file));
    cmd.stderr(Stdio::from(err_file));
}

#[cfg(target_os = "windows")]
fn apply_hidden_process(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    // CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS | CREATE_NO_WINDOW
    cmd.creation_flags(0x0000_0200 | 0x0000_0008 | 0x0800_0000);
}

#[cfg(not(target_os = "windows"))]
fn apply_hidden_process(_cmd: &mut Command) {}

fn runtime_pid_dir(root: &Path) -> PathBuf {
    root.join("result").join("local-runtime")
}

fn write_runtime_pid(root: &Path, filename: &str, pid: u32) {
    let dir = runtime_pid_dir(root);
    let _ = fs::create_dir_all(&dir);
    let _ = fs::write(dir.join(filename), pid.to_string());
}

fn read_runtime_pid(root: &Path, filename: &str) -> Option<u32> {
    fs::read_to_string(runtime_pid_dir(root).join(filename))
        .ok()
        .and_then(|value| value.trim().parse::<u32>().ok())
}

fn clear_runtime_pid(root: &Path, filename: &str) {
    let _ = fs::remove_file(runtime_pid_dir(root).join(filename));
}

fn stop_local_runtime_on_exit() {
    let Ok(root) = resolve_workspace_root() else {
        return;
    };

    if is_port_open("127.0.0.1:60443") {
        let _ = http_post_status("127.0.0.1", 60443, "/api/local-runtime/stop");
        // The stop endpoint shuts down the Manager after replying. Keep the
        // fallback wait short so a slow/half-closed socket cannot hold the
        // desktop process open after its window has already been hidden.
        let _ = wait_port_closed("127.0.0.1:60443", 8, 50);
    }

    stop_runtime_pid_if_matches_port(&root, "agent.pid", 60442);
    stop_runtime_pid_if_matches_port(&root, "manager.pid", 60443);
}

static EXIT_CLEANUP_STARTED: Once = Once::new();

fn schedule_local_runtime_cleanup(window: tauri::Window) {
    EXIT_CLEANUP_STARTED.call_once(|| {
        let _ = thread::Builder::new()
            .name("local-runtime-cleanup".to_string())
            .spawn(move || {
                stop_local_runtime_on_exit();
                let _ = window.destroy();
            });
    });
}

fn stop_runtime_pid_if_matches_port(root: &Path, filename: &str, port: u16) {
    let Some(pid) = read_runtime_pid(root, filename) else {
        return;
    };
    let listening_pid = get_listening_pid(port).ok().flatten();
    if listening_pid == Some(pid) {
        let mut cmd = Command::new("taskkill");
        cmd.arg("/PID").arg(pid.to_string()).arg("/F");
        apply_hidden_process(&mut cmd);
        let _ = cmd.status();
    }
    clear_runtime_pid(root, filename);
}

fn wait_port_closed(addr: &str, attempts: usize, sleep_ms: u64) -> bool {
    for _ in 0..attempts {
        if !is_port_open(addr) {
            return true;
        }
        thread::sleep(Duration::from_millis(sleep_ms));
    }
    !is_port_open(addr)
}

fn http_post_status(host: &str, port: u16, path: &str) -> Result<u16, String> {
    let mut stream =
        TcpStream::connect((host, port)).map_err(|e| format!("connect failed: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(750)))
        .map_err(|e| format!("set timeout failed: {e}"))?;
    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        path, host, port
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write request failed: {e}"))?;
    let mut buf = String::new();
    stream
        .read_to_string(&mut buf)
        .map_err(|e| format!("read response failed: {e}"))?;
    let first = buf.lines().next().ok_or("empty response")?;
    let code = first
        .split_whitespace()
        .nth(1)
        .ok_or("malformed status line")?
        .parse::<u16>()
        .map_err(|e| format!("parse status code failed: {e}"))?;
    Ok(code)
}

fn stop_process_by_listen_port(port: u16) -> Result<(), String> {
    if let Some(pid) = get_listening_pid(port)? {
        let mut cmd = Command::new("taskkill");
        cmd.arg("/PID").arg(pid.to_string()).arg("/F");
        apply_hidden_process(&mut cmd);
        let status = cmd
            .status()
            .map_err(|e| format!("taskkill failed for {}: {}", port, e))?;
        if !status.success() {
            return Err(format!("failed to stop process listening on {}", port));
        }
    }
    Ok(())
}

fn local_version_mismatch_hint(root: &Path) -> Result<(bool, String), String> {
    let _ = root;
    if let Ok(body) = http_get_body("127.0.0.1", 60443, "/api/local-agent/version") {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
            let mismatch = v.get("mismatch").and_then(|x| x.as_bool()).unwrap_or(false);
            if mismatch {
                let reason = v
                    .get("reason")
                    .and_then(|x| x.as_str())
                    .unwrap_or("binary_newer_than_process");
                return Ok((true, format!("local service version mismatch: {}", reason)));
            }
        }
    }
    Ok((false, String::new()))
}

fn http_get_body(host: &str, port: u16, path: &str) -> Result<String, String> {
    let mut stream =
        TcpStream::connect((host, port)).map_err(|e| format!("connect failed: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| format!("set timeout failed: {e}"))?;
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
        path, host, port
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write request failed: {e}"))?;
    let mut raw = String::new();
    stream
        .read_to_string(&mut raw)
        .map_err(|e| format!("read response failed: {e}"))?;
    let split = raw
        .find("\r\n\r\n")
        .ok_or("malformed http response: missing header delimiter")?;
    Ok(raw[split + 4..].to_string())
}

fn get_listening_pid(port: u16) -> Result<Option<u32>, String> {
    let mut cmd = Command::new("netstat");
    cmd.arg("-ano").arg("-p").arg("tcp");
    apply_hidden_process(&mut cmd);
    let out = cmd.output().map_err(|e| format!("query pid failed: {e}"))?;
    let s = String::from_utf8_lossy(&out.stdout);
    let needle = format!(":{}", port);
    for line in s.lines() {
        let line_trim = line.trim();
        if line_trim.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line_trim.split_whitespace().collect();
        if parts.len() < 5 {
            continue;
        }
        let local_addr = parts[1];
        let state = parts[3].to_ascii_uppercase();
        if !local_addr.ends_with(&needle) || state != "LISTENING" {
            continue;
        }
        if let Ok(pid) = parts[4].parse::<u32>() {
            return Ok(Some(pid));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::manager_data_dir_from;
    use std::path::{Path, PathBuf};

    #[test]
    fn manager_data_uses_local_app_data_outside_release_directory() {
        let root = Path::new(r"D:\release\desktop-windows-amd64");
        let local_app_data = PathBuf::from(r"C:\Users\tester\AppData\Local");

        assert_eq!(
            manager_data_dir_from(root, Some(local_app_data.clone())),
            local_app_data.join("SDPPerfLoad").join("manager-data")
        );
    }

    #[test]
    fn manager_data_falls_back_to_release_parent() {
        let root = Path::new(r"D:\release\desktop-windows-amd64");

        assert_eq!(
            manager_data_dir_from(root, None),
            PathBuf::from(r"D:\release\manager-data")
        );
    }
}

/// Bundle dirs are versioned as sdp-agent-v<version>-<arch>, e.g.
/// sdp-agent-v0.6.7-amd64. Prefer the newest versioned dir and keep the
/// legacy quic-remote-bundle-linux-amd64 name as a fallback.
fn resolve_bundle_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dist = root.join("dist");
    if let Ok(entries) = std::fs::read_dir(&dist) {
        let mut versioned: Vec<std::path::PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.starts_with("sdp-agent-v"))
                        .unwrap_or(false)
            })
            .collect();
        versioned.sort();
        if let Some(latest) = versioned.pop() {
            return latest;
        }
    }
    let legacy = dist.join("quic-remote-bundle-linux-amd64");
    if legacy.exists() {
        return legacy;
    }
    dist.join("sdp-agent-v0.6.7-amd64")
}

// ---------------------------------------------------------------------------
// License
//
// Manager and Agent refuse to start without a valid license, so the shell is
// the only component still alive at that moment. It therefore has to read and
// replace the license file itself instead of asking the Manager API.
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LicenseFileResp {
    path: String,
    content: Option<String>,
}

/// Mirrors `internal/agentconfig.DefaultPath` plus `internal/license.PathBeside`
/// so shell, Manager and Agent resolve one location without extra arguments.
fn license_file_path() -> PathBuf {
    if let Ok(config) = std::env::var("SDP_AGENT_CONFIG") {
        let config = config.trim();
        if !config.is_empty() {
            match Path::new(config).parent() {
                Some(dir) if !dir.as_os_str().is_empty() => return dir.join("license.dat"),
                _ => return PathBuf::from("license.dat"),
            }
        }
    }
    if cfg!(target_os = "windows") {
        if let Ok(base) = std::env::var("ProgramData") {
            let base = base.trim();
            if !base.is_empty() {
                return Path::new(base).join("sdp-perf-agent").join("license.dat");
            }
        }
        return PathBuf::from("license.dat");
    }
    PathBuf::from("/etc/sdp-perf-agent/license.dat")
}

#[tauri::command]
fn read_license_file() -> Result<LicenseFileResp, String> {
    let path = license_file_path();
    let content = match fs::read_to_string(&path) {
        Ok(value) => Some(value),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => {
            return Err(format!(
                "读取许可证失败: {} ({})",
                path.to_string_lossy(),
                err
            ))
        }
    };
    Ok(LicenseFileResp {
        path: path.to_string_lossy().to_string(),
        content,
    })
}

#[tauri::command]
fn import_license(content: String) -> Result<String, String> {
    let path = license_file_path();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建许可证目录失败: {e}"))?;
    }
    // Write beside the target and rename, so an interrupted import can never
    // leave a half-written license that would lock the operator out.
    let temp = path.with_extension("dat.tmp");
    fs::write(&temp, content.as_bytes()).map_err(|e| format!("写入许可证失败: {e}"))?;
    if let Err(err) = fs::rename(&temp, &path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("替换许可证失败: {err}"));
    }
    Ok(path.to_string_lossy().to_string())
}

/// Parses the `2026/09/28 21:02:08` prefix the standard library `log` package
/// writes. Shared by the license gate and by start-failure reporting.
fn log_line_timestamp(line: &str) -> Option<i64> {
    let prefix: String = line.trim().chars().take(19).collect();
    let naive = chrono::NaiveDateTime::parse_from_str(&prefix, "%Y/%m/%d %H:%M:%S").ok()?;
    let local = naive.and_local_timezone(chrono::Local).single()?;
    Some(local.timestamp_millis())
}

/// The Manager's most recent "license check failed" line, restricted to those
/// written at or after `since_ms`.
///
/// The filter matters: manager.log is append-only, so without it a refusal from
/// an earlier attempt would keep opening the license gate long after the
/// operator fixed the file.
#[tauri::command]
fn read_license_startup_failure(since_ms: i64) -> String {
    // Manager's fatal line is redirected into manager.log by attach_log, which
    // is how the shell learns *why* the service refused to start (a tampered
    // signature, for instance, looks perfectly valid when dates are only read
    // from the payload).
    let root = match resolve_workspace_root() {
        Ok(root) => root,
        Err(_) => return String::new(),
    };
    let log_path = persistent_manager_data_dir(&root).join("manager.log");
    let raw = match fs::read(&log_path) {
        Ok(raw) => raw,
        Err(_) => return String::new(),
    };
    let start = raw.len().saturating_sub(256 * 1024);
    String::from_utf8_lossy(&raw[start..])
        .lines()
        .filter(|line| line.contains("license check failed"))
        .filter(|line| log_line_timestamp(line).map_or(true, |at| at >= since_ms))
        .last()
        .map(|line| line.trim().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn open_offline_bundle_folder() -> Result<String, String> {
    let root = resolve_workspace_root()?;
    let mut candidate = resolve_bundle_dir(&root);
    if !candidate.exists() {
        candidate = root.join("dist");
    }
    if !candidate.exists() {
        candidate = root.clone();
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&candidate)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&candidate)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&candidate)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    Ok(candidate.to_string_lossy().to_string())
}

/// 把主窗口收进当前显示器的可用区域。
///
/// 窗口默认 1600x940，遇到 1024x768 这类小屏（远程桌面、笔记本外接、
/// 虚拟机控制台）会超出屏幕：右侧内容被裁、底部操作条压在任务栏下面，
/// 用户看到的就是"页面没有完全展示"。这里在启动时按屏幕可用尺寸夹一次，
/// 并保证不超出最小可用尺寸，避免窗口小到无法操作。
#[cfg(desktop)]
fn fit_main_window_to_screen(window: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = window.current_monitor() else { return };
    let scale = monitor.scale_factor();
    let size = monitor.size().to_logical::<f64>(scale);
    let position = monitor.position().to_logical::<f64>(scale);
    // 预留任务栏与窗口边框：Windows 上可用高度通常比物理高度少 40~80px。
    let max_width = (size.width - 16.0).max(1024.0);
    let max_height = (size.height - 80.0).max(640.0);
    let current = window.outer_size().map(|value| value.to_logical::<f64>(scale)).ok();
    let width = current.map(|value| value.width.min(max_width)).unwrap_or(max_width);
    let height = current.map(|value| value.height.min(max_height)).unwrap_or(max_height);
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    // 夹小之后如果仍越界，把窗口挪回显示器内（多屏时也适用）。
    let max_x = position.x + size.width - width - 8.0;
    let max_y = position.y + size.height - height - 8.0;
    let current_pos = window.outer_position().map(|value| value.to_logical::<f64>(scale)).ok();
    if let Some(pos) = current_pos {
        let x = pos.x.min(max_x).max(position.x + 8.0);
        let y = pos.y.min(max_y).max(position.y + 8.0);
        if (x - pos.x).abs() > 1.0 || (y - pos.y).abs() > 1.0 {
            let _ = window.set_position(tauri::LogicalPosition::new(x, y));
        }
    }
}

#[cfg(not(desktop))]
fn fit_main_window_to_screen(_window: &tauri::WebviewWindow) {}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                fit_main_window_to_screen(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                schedule_local_runtime_cleanup(window.clone());
            }
        })
        .invoke_handler(tauri::generate_handler![
            build_loader_command,
            ensure_local_services,
            restart_local_services,
            diagnose_local_services,
            check_delivery_readiness,
            save_download_file,
            save_download_file_base64,
            read_csv_preview,
            open_offline_bundle_folder,
            read_license_file,
            import_license,
            read_license_startup_failure
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
