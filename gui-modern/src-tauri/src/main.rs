#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;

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
    let work_dir = root.join("result").join("remote-jobs");

    let mut manager_running = is_port_open("127.0.0.1:18081");
    let mut agent_running = is_port_open("127.0.0.1:18080");
    let mut manager_started = false;
    let mut agent_started = false;

    if !manager_running {
        if !manager_exe.exists() {
            return Err(format!("manager not found: {}", manager_exe.display()));
        }
        let mut cmd = Command::new(&manager_exe);
        cmd.current_dir(&root)
            .arg("-port")
            .arg("18081")
            .arg("-local-agent-bin")
            .arg(agent_exe.to_string_lossy().to_string())
            .arg("-local-loader-bin")
            .arg(loader_exe.to_string_lossy().to_string())
            .arg("-local-business-loader-bin")
            .arg(business_loader_exe.to_string_lossy().to_string())
            .arg("-local-work-dir")
            .arg(work_dir.to_string_lossy().to_string());
        spawn_detached(cmd)?;
        manager_started = true;
        manager_running = wait_port("127.0.0.1:18081", 15, 200);
    }

    if !manager_running {
        return Err("manager start failed on 18081".to_string());
    }

    if !agent_running {
        // Prefer manager-managed startup to keep one process owner.
        let ok = call_manager_ensure();
        if !ok {
            if !agent_exe.exists() {
                return Err(format!("agent not found: {}", agent_exe.display()));
            }
            let mut cmd = Command::new(&agent_exe);
            cmd.current_dir(&root)
                .arg("-listen")
                .arg(":18080")
                .arg("-loader-bin")
                .arg(loader_exe.to_string_lossy().to_string())
                .arg("-business-loader-bin")
                .arg(business_loader_exe.to_string_lossy().to_string())
                .arg("-work-dir")
                .arg(work_dir.to_string_lossy().to_string());
            spawn_detached(cmd)?;
            agent_started = true;
        } else {
            agent_started = true;
        }
        agent_running = wait_port("127.0.0.1:18080", 15, 200);
    }

    if !agent_running {
        return Err("agent start failed on 18080".to_string());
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

#[tauri::command]
fn restart_local_services() -> Result<EnsureServicesResp, String> {
    stop_process_by_listen_port(18080)?;
    stop_process_by_listen_port(18081)?;
    // Wait a short moment for ports to be released.
    thread::sleep(Duration::from_millis(500));
    ensure_local_services()
}

#[tauri::command]
fn diagnose_local_services() -> Result<DiagnoseResp, String> {
    let root = resolve_workspace_root()?;
    let manager_pid = get_listening_pid(18081)?;
    let agent_pid = get_listening_pid(18080)?;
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
fn write_download_file(filename: String, content: String) -> Result<String, String> {
    let root = resolve_root_candidate()?;
    let out_dir = root.join("result").join("exports");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let safe_name = filename
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect::<String>();
    let path = out_dir.join(safe_name);
    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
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

    Err("未找到运行时目录。请复制完整发布目录，确保 tools 下包含 quic-loader.exe / business-loader.exe / quic-remote-agent.exe / quic-agent-manager.exe，或设置 QUIC_LOADER_ROOT 指向发布目录。".to_string())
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
        && runtime_bin(dir, "quic-remote-agent.exe").exists()
        && runtime_bin(dir, "quic-agent-manager.exe").exists()
}

fn runtime_bin(root: &Path, name: &str) -> PathBuf {
    let tools_path = root.join("tools").join(name);
    if tools_path.exists() {
        return tools_path;
    }
    root.join(name)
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

fn call_manager_ensure() -> bool {
    match http_status("127.0.0.1", 18081, "POST", "/api/local-agent/ensure") {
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

fn spawn_detached(mut cmd: Command) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS | CREATE_NO_WINDOW
        cmd.creation_flags(0x0000_0200 | 0x0000_0008 | 0x0800_0000);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("spawn failed: {e}"))
}

fn stop_process_by_listen_port(port: u16) -> Result<(), String> {
    if let Some(pid) = get_listening_pid(port)? {
        let status = Command::new("taskkill")
            .arg("/PID")
            .arg(pid.to_string())
            .arg("/F")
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
    if let Ok(body) = http_get_body("127.0.0.1", 18081, "/api/local-agent/version") {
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
    let out = Command::new("netstat")
        .arg("-ano")
        .arg("-p")
        .arg("tcp")
        .output()
        .map_err(|e| format!("query pid failed: {e}"))?;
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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            build_loader_command,
            ensure_local_services,
            restart_local_services,
            diagnose_local_services,
            check_delivery_readiness,
            write_download_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
