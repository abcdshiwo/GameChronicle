use std::env;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows_sys::Win32::System::Console::{
    AttachConsole, FreeConsole, GenerateConsoleCtrlEvent, SetConsoleCtrlHandler, CTRL_BREAK_EVENT,
};

use crate::job_object::JobObject;
use crate::runtime::{
    allocate_port_pair, build_python_env, probe_gamechronicle_status, read_log_tail,
    resolve_python_exe, DEFAULT_PORT, HOST,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// Manages the lifecycle of GameChronicle's local Python FastAPI backend behind the Rust proxy.
pub struct BackendManager {
    pub app_root: PathBuf,
    pub front_port: u16,
    pub backend_port: u16,
    owned_process: AtomicBool,
    shutting_down: AtomicBool,
    pub ready_flag: Arc<AtomicBool>,
    pub failed_flag: Arc<AtomicBool>,
    job: Mutex<Option<JobObject>>,
    child: Mutex<Option<Child>>,
}

impl BackendManager {
    pub fn new(app_root: PathBuf) -> Self {
        let alloc = allocate_port_pair(DEFAULT_PORT);
        let owned = !alloc.attach_existing;
        Self {
            app_root,
            front_port: alloc.front_port,
            backend_port: alloc.backend_port,
            owned_process: AtomicBool::new(owned),
            shutting_down: AtomicBool::new(false),
            ready_flag: Arc::new(AtomicBool::new(!owned)),
            failed_flag: Arc::new(AtomicBool::new(false)),
            job: Mutex::new(None),
            child: Mutex::new(None),
        }
    }

    /// Public front-facing URL served by the Rust static/proxy gateway.
    pub fn front_url(&self) -> String {
        format!("http://{HOST}:{}", self.front_port)
    }

    pub fn is_ready(&self) -> bool {
        self.ready_flag.load(Ordering::Acquire)
    }

    pub fn has_failed(&self) -> bool {
        self.failed_flag.load(Ordering::Acquire)
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    /// Starts the headless Python server (if not attaching to an existing instance)
    /// and blocks until `GET /api/status` responds HTTP 200 or times out.
    pub fn start_and_wait(&self, timeout: Duration) -> Result<(), String> {
        self.failed_flag.store(false, Ordering::Release);
        if !self.owned_process.load(Ordering::Acquire) {
            if probe_gamechronicle_status(self.backend_port, Duration::from_millis(800)).is_some() {
                self.ready_flag.store(true, Ordering::Release);
                return Ok(());
            }
            self.owned_process.store(true, Ordering::Release);
        }

        if let Err(e) = self.spawn_backend_process() {
            self.failed_flag.store(true, Ordering::Release);
            return Err(e);
        }
        match self.wait_until_healthy(timeout) {
            Ok(()) => Ok(()),
            Err(e) => {
                self.failed_flag.store(true, Ordering::Release);
                Err(e)
            }
        }
    }

    fn spawn_backend_process(&self) -> Result<(), String> {
        let main_py = self.app_root.join("main.py");
        if !main_py.is_file() {
            return Err(format!(
                "未找到 main.py（当前搜索目录：{}）",
                self.app_root.display()
            ));
        }

        let py_exe = resolve_python_exe(&self.app_root).ok_or_else(|| {
            format!(
                "未找到可用的 Python 运行时。\n已检查：\n- {}\n- {}\n- 系统 PATH",
                self.app_root.join("runtime/python/python.exe").display(),
                self.app_root.join(".venv/Scripts/python.exe").display()
            )
        })?;

        let data_dir = self.app_root.join("data");
        let _ = fs::create_dir_all(&data_dir);
        let log_path = data_dir.join("gamechronicle.log");

        let stdout_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("无法打开日志文件 {}: {e}", log_path.display()))?;
        let stderr_file = stdout_file
            .try_clone()
            .map_err(|e| format!("无法复制日志句柄: {e}"))?;

        let job = JobObject::new().map_err(|e| format!("创建 Windows Job Object 失败: {e}"))?;

        let mut cmd = Command::new(&py_exe);
        cmd.arg(&main_py)
            .arg("--headless")
            .arg("--no-browser")
            .arg("--port")
            .arg(self.backend_port.to_string())
            .arg("--wait-port")
            .arg("10")
            .current_dir(&self.app_root)
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout_file))
            .stderr(Stdio::from(stderr_file))
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);

        cmd.env_clear();
        for (k, v) in build_python_env(env::vars(), self.backend_port, &py_exe) {
            cmd.env(k, v);
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("启动 Python 后端失败 ({}): {e}", py_exe.display()))?;

        let pid = child.id();
        let _ = job.assign_pid(pid);

        *self.job.lock().unwrap() = Some(job);
        *self.child.lock().unwrap() = Some(child);
        self.ready_flag.store(false, Ordering::Release);
        Ok(())
    }

    pub fn wait_until_healthy(&self, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.is_shutting_down() {
                return Err("应用正在退出".to_string());
            }
            if probe_gamechronicle_status(self.backend_port, Duration::from_millis(350)).is_some() {
                self.ready_flag.store(true, Ordering::Release);
                return Ok(());
            }
            let exited = {
                let mut guard = self.child.lock().unwrap();
                if let Some(child) = guard.as_mut() {
                    match child.try_wait() {
                        Ok(Some(status)) => Some(status),
                        _ => None,
                    }
                } else {
                    None
                }
            };
            if let Some(status) = exited {
                std::thread::sleep(Duration::from_millis(400));
                if probe_gamechronicle_status(self.backend_port, Duration::from_millis(450)).is_some() {
                    self.ready_flag.store(true, Ordering::Release);
                    return Ok(());
                }
                let tail = read_log_tail(&self.app_root, 16);
                let mut msg = format!("Python 后端提前退出（退出码：{status}）。");
                if !tail.is_empty() {
                    msg.push_str("\n\n最近日志 (data/gamechronicle.log)：\n");
                    msg.push_str(&tail);
                }
                return Err(msg);
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        let tail = read_log_tail(&self.app_root, 16);
        let mut msg = format!(
            "等待本地服务 http://{HOST}:{} 就绪超时（{}s）。",
            self.backend_port,
            timeout.as_secs()
        );
        if !tail.is_empty() {
            msg.push_str("\n\n最近日志 (data/gamechronicle.log)：\n");
            msg.push_str(&tail);
        }
        Err(msg)
    }

    /// Restarts the backend cleanly with fresh Job Object & PID tracking.
    pub fn restart(&self) -> Result<(), String> {
        self.ready_flag.store(false, Ordering::Release);
        self.failed_flag.store(false, Ordering::Release);
        if self.owned_process.load(Ordering::Acquire) {
            self.stop_owned_only();
            std::thread::sleep(Duration::from_millis(300));
            self.spawn_backend_process()?;
            return self.wait_until_healthy(Duration::from_secs(30));
        }
        if self.post_api("/api/system/restart").is_ok() {
            std::thread::sleep(Duration::from_millis(900));
            if self.wait_until_healthy(Duration::from_secs(25)).is_ok() {
                return Ok(());
            }
        }
        self.owned_process.store(true, Ordering::Release);
        self.spawn_backend_process()?;
        self.wait_until_healthy(Duration::from_secs(30))
    }

    /// Gracefully stops the owned Python backend (attempting `CTRL_BREAK_EVENT` first for
    /// clean Uvicorn teardown & SQLite WAL checkpoint, then terminating the Job Object).
    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        self.ready_flag.store(false, Ordering::Release);
        self.stop_owned_only();
    }

    fn stop_owned_only(&self) {
        if !self.owned_process.load(Ordering::Acquire) {
            return;
        }
        let child_opt = self.child.lock().unwrap().take();
        if let Some(mut child) = child_opt {
            let pid = child.id();
            send_ctrl_break(pid);
            let deadline = Instant::now() + Duration::from_millis(2500);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(job) = self.job.lock().unwrap().take() {
            job.terminate();
            drop(job);
        }
    }

    /// Sends a local HTTP POST request directly to the Python backend FastAPI server.
    pub fn post_api(&self, path: &str) -> Result<String, String> {
        let addr: SocketAddr = format!("{HOST}:{}", self.backend_port)
            .parse()
            .map_err(|e| format!("invalid addr: {e}"))?;
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
            .map_err(|e| format!("connect failed: {e}"))?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(8)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        let req = format!(
            "POST {path} HTTP/1.1\r\nHost: {HOST}:{port}\r\nOrigin: http://{HOST}:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            port = self.backend_port
        );
        stream
            .write_all(req.as_bytes())
            .map_err(|e| format!("write failed: {e}"))?;
        let mut buf = Vec::with_capacity(2048);
        let _ = stream.read_to_end(&mut buf);
        let text = String::from_utf8_lossy(&buf).into_owned();
        let first_line = text.lines().next().unwrap_or_default();
        if first_line.contains(" 200 ") || first_line.contains(" 204 ") {
            let body = text
                .split("\r\n\r\n")
                .nth(1)
                .unwrap_or_default()
                .trim()
                .to_string();
            Ok(body)
        } else {
            Err(format!("HTTP error: {first_line}"))
        }
    }

    /// Queries `/api/status` and returns whether automatic tracking is currently paused.
    pub fn query_paused(&self) -> Option<bool> {
        let val = probe_gamechronicle_status(self.backend_port, Duration::from_millis(700))?;
        val.get("paused")
            .and_then(|v| v.as_bool())
            .or_else(|| {
                val.get("tracker")
                    .and_then(|t| t.get("paused"))
                    .and_then(|v| v.as_bool())
            })
    }
}

/// Spawns a lightweight background watcher that tolerates in-app self-restarts
/// (triggered by `app/updater.py`) and invokes `on_recovered` once `/api/status` returns.
pub fn spawn_restart_watcher<F>(backend: Arc<BackendManager>, on_recovered: F)
where
    F: Fn() + Send + 'static,
{
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(2));
            if backend.is_shutting_down() {
                break;
            }
            if !backend.is_ready() {
                continue;
            }
            let exited = {
                let mut guard = backend.child.lock().unwrap();
                match guard.as_mut() {
                    Some(child) => matches!(child.try_wait(), Ok(Some(_))),
                    None => false,
                }
            };
            if exited {
                *backend.child.lock().unwrap() = None;
                backend.ready_flag.store(false, Ordering::Release);
                if backend.wait_until_healthy(Duration::from_secs(25)).is_ok() {
                    on_recovered();
                } else if !backend.is_shutting_down()
                    && backend.spawn_backend_process().is_ok()
                    && backend.wait_until_healthy(Duration::from_secs(25)).is_ok()
                {
                    on_recovered();
                }
            }
        }
    });
}

fn send_ctrl_break(pid: u32) {
    unsafe {
        if AttachConsole(pid) != 0 {
            let _ = SetConsoleCtrlHandler(None, 1);
            let _ = GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid);
            let _ = FreeConsole();
            let _ = SetConsoleCtrlHandler(None, 0);
        }
    }
}

pub fn data_dir(app_root: &Path) -> PathBuf {
    app_root.join("data")
}
