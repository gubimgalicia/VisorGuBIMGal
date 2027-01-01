//! The Windows part of the shell: window, single instance, WebView2, dialogs, file streams.
//! Everything runs on the UI thread. Work that shows a modal dialog is queued and run from the
//! message loop (`WM_APP_RUN_JOBS`), never inside a WebView2 event handler, and never while the
//! shell state is borrowed: a dialog pumps messages and the window procedure needs that state.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};

use serde_json::{json, Value};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CoTaskMemPWSTR, CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, WebMessageReceivedEventHandler,
    WebResourceRequestedEventHandler, WindowCloseRequestedEventHandler,
};
use windows::core::{w, Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, UpdateWindow, HBRUSH};
use windows::Win32::System::Com::*;
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::HiDpi::{
    GetDpiForSystem, GetDpiForWindow, SetProcessDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::disk_cache::DiskCache;
use crate::kernel_bridge::{self, BridgeHooks, UploadStore};
use crate::kernel_runtime::KernelRuntime;
use crate::i18n::{tr, trf, Msg};
use crate::logic::{self, FileRegistry, FileToken, PendingFiles};
use crate::updater::{self, UpdateChannel, UpdateManifest, UpdateStatus};

const CLASS_NAME: PCWSTR = w!("VisorGuBIMGalWindow");
const POPUP_CLASS_NAME: PCWSTR = w!("VisorGuBIMGalPopupWindow");
const MUTEX_NAME: PCWSTR = w!("Local\\VisorGuBIMGal.Instance");
const WM_APP_RUN_JOBS: u32 = WM_APP + 1;
/// Background of the window and of the WebView before the page paints (#0f172a).
const BG: (u8, u8, u8) = (0x0f, 0x17, 0x2a);

struct Shell {
    env: ICoreWebView2Environment,
    controller: ICoreWebView2Controller,
    webview: ICoreWebView2,
    registry: FileRegistry,
    pending: PendingFiles,
    dev_url: Option<String>,
    /// Packaged frontend directory (`Some` when serving via `app.gubim.localhost`).
    app_dir: Option<PathBuf>,
    /// Open secondary WebView2 windows (e.g. detached 4D Gantt planner), keyed by HWND.
    child_windows: HashMap<isize, ICoreWebView2Controller>,
    /// Origin allowed to read `gubim-file.localhost` (the app, or the dev server).
    allow_origin: String,
    /// Native x86-64 BIM/CAD kernel runtime (E8).
    kernel: Arc<KernelRuntime>,
    /// Ephemeral binary uploads from JS (`POST https://gubim-file.localhost/__kernel_upload`).
    uploads: UploadStore,
    next_upload_id: u64,
    /// Active WebView2 SharedBuffers kept alive until JS acknowledges release.
    shared_buffers: HashMap<u64, ICoreWebView2SharedBuffer>,
    /// Fallback binary replies when `ICoreWebView2Environment12`/`ICoreWebView2_17` is unavailable.
    bin_fallback: HashMap<u64, Vec<u8>>,
    next_buf_id: u64,
    /// Dual-channel signed updater state (E6).
    update_channel: UpdateChannel,
    update_status: UpdateStatus,
    pending_update: Option<UpdateManifest>,
    update_busy: bool,
    /// Files the user picked for plugins, kept across sessions in `grants_file`.
    grants: logic::FileGrants,
    grants_file: PathBuf,
    /// Microsoft 365 document URLs the user allowed plugins to fetch this session.
    approved_cloud_urls: HashSet<String>,
}

thread_local! {
    static SHELL: RefCell<Option<Shell>> = const { RefCell::new(None) };
    static UI_JOBS: RefCell<VecDeque<Box<dyn FnOnce()>>> = RefCell::new(VecDeque::new());
}

type BgJob = Box<dyn FnOnce() + Send>;
static BG_JOBS: OnceLock<Mutex<VecDeque<BgJob>>> = OnceLock::new();
static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);

fn main_hwnd() -> HWND {
    HWND(MAIN_HWND.load(Ordering::Acquire) as *mut c_void)
}

fn bg_jobs_queue() -> &'static Mutex<VecDeque<BgJob>> {
    BG_JOBS.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn wake_ui_loop() {
    let hwnd = main_hwnd();
    if !hwnd.0.is_null() {
        unsafe {
            let _ = PostMessageW(Some(hwnd), WM_APP_RUN_JOBS, WPARAM(0), LPARAM(0));
        }
    }
}

/// Runs `f` on the shell state. `None` before it exists, or if it is already borrowed further
/// up the stack (a re-entrant call), which the code below is arranged never to need.
fn with_shell<R>(f: impl FnOnce(&mut Shell) -> R) -> Option<R> {
    SHELL.with(|s| s.try_borrow_mut().ok()?.as_mut().map(f))
}

/// Schedules a UI-thread job that may capture `!Send` COM interfaces (must be called on UI thread).
fn post_ui_job(job: impl FnOnce() + 'static) {
    UI_JOBS.with(|j| j.borrow_mut().push_back(Box::new(job)));
    wake_ui_loop();
}

/// Schedules a `Send` job onto the UI thread from any thread (including background kernel threads).
fn post_job(job: impl FnOnce() + Send + 'static) {
    if let Ok(mut q) = bg_jobs_queue().lock() {
        q.push_back(Box::new(job));
    }
    wake_ui_loop();
}

fn run_jobs() {
    while let Some(job) = UI_JOBS.with(|j| j.borrow_mut().pop_front()) {
        job();
    }
    loop {
        let next = bg_jobs_queue().lock().ok().and_then(|mut q| q.pop_front());
        let Some(job) = next else { break };
        job();
    }
}

fn external_cache_dir() -> PathBuf {
    std::env::temp_dir().join("visor_gubim_ext_cache")
}

fn release_all_buffers(shell: &mut Shell) {
    for (_, sb) in shell.shared_buffers.drain() {
        unsafe {
            let _ = sb.Close();
        }
    }
    shell.bin_fallback.clear();
    if let Ok(mut up) = shell.uploads.lock() {
        up.clear();
    }
    let _ = std::fs::remove_dir_all(external_cache_dir());
}

pub fn fatal(message: &str) {
    unsafe {
        MessageBoxW(None, &HSTRING::from(message), w!("VisorGuBIMGal"), MB_ICONERROR | MB_OK);
    }
}

pub fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| format!("COM: {e}"))?;
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let files = logic::collect_ifc_args(&args);
    // The handle stays open for the life of the process: it is what marks the first instance.
    let _mutex = unsafe { CreateMutexW(None, true, MUTEX_NAME) };
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        forward_to_running_instance(&files);
        return Ok(());
    }

    let dev_url = logic::flag_value(&args, "dev-url");
    let resolved_app_dir = match &dev_url {
        Some(_) => None,
        None => Some(app_dir(&args)?),
    };
    let hwnd = create_window()?;
    MAIN_HWND.store(hwnd.0 as isize, Ordering::Release);

    let env = create_environment()?;
    let controller = create_controller(&env, hwnd)?;
    let webview = unsafe { controller.CoreWebView2() }.map_err(|e| e.to_string())?;
    configure(&controller, &webview).map_err(|e| e.to_string())?;

    let allow_origin = match &dev_url {
        Some(dev) => origin_of(dev),
        None => logic::app_origin(),
    };
    let cache_dir = match std::env::var_os("GUBIM_DESKTOP_CACHE_DIR") {
        Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
        _ => Some(DiskCache::default_dir()),
    };
    let update_channel = updater::load_channel();
    let grants_file = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("VisorGuBIMGal")
        .join("file-grants.json");
    let mut shell = Shell {
        env,
        controller,
        webview: webview.clone(),
        registry: FileRegistry::default(),
        pending: PendingFiles::default(),
        dev_url: dev_url.clone(),
        app_dir: resolved_app_dir.clone(),
        child_windows: HashMap::new(),
        allow_origin,
        kernel: Arc::new(KernelRuntime::new(cache_dir)),
        uploads: Arc::new(Mutex::new(HashMap::new())),
        next_upload_id: 1,
        shared_buffers: HashMap::new(),
        bin_fallback: HashMap::new(),
        next_buf_id: 1,
        update_channel,
        update_status: UpdateStatus::idle(update_channel),
        pending_update: None,
        update_busy: false,
        grants: logic::FileGrants::load(&grants_file),
        grants_file,
        approved_cloud_urls: HashSet::new(),
    };
    for path in &files {
        if let Some(tok) = shell.registry.register(path) {
            shell.pending.offer(tok);
        }
    }
    SHELL.with(|s| *s.borrow_mut() = Some(shell));

    add_handlers(&webview).map_err(|e| e.to_string())?;
    resize_webview(hwnd);

    let start_url = match (&dev_url, &resolved_app_dir) {
        (Some(dev), _) => dev.clone(),
        (None, Some(dir)) => {
            let wv3: ICoreWebView2_3 = webview.cast().map_err(|e| e.to_string())?;
            unsafe {
                wv3.SetVirtualHostNameToFolderMapping(
                    &HSTRING::from(logic::APP_HOST),
                    &HSTRING::from(dir.as_os_str()),
                    COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS,
                )
            }
            .map_err(|e| e.to_string())?;
            format!("{}/index.html", logic::app_origin())
        }
        (None, None) => unreachable!(),
    };
    unsafe {
        webview.Navigate(&HSTRING::from(start_url)).map_err(|e| e.to_string())?;
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = UpdateWindow(hwnd);
    }

    let mut msg = MSG::default();
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}

/// The build folder to serve: `--app-dir`, else `app` next to the executable.
fn app_dir(args: &[String]) -> Result<PathBuf, String> {
    let dir = match logic::flag_value(args, "app-dir") {
        Some(d) => PathBuf::from(d),
        None => std::env::current_exe()
            .map_err(|e| e.to_string())?
            .parent()
            .map(|p| p.join("app"))
            .unwrap_or_default(),
    };
    // canonicalize gives a verbatim `\\?\D:\...` path; WebView2's folder mapping serves
    // index.html from it but fails every sub-path (ERR_INVALID_URL), so use the plain form.
    let dir = std::fs::canonicalize(&dir)
        .map(|p| logic::without_verbatim_prefix(&p))
        .unwrap_or(dir);
    if !dir.join("index.html").is_file() {
        return Err(trf(Msg::AppNotFound, &[&dir.display()]));
    }
    Ok(dir)
}

fn origin_of(url: &str) -> String {
    let after_scheme = url.find("://").map(|i| i + 3).unwrap_or(0);
    let end = url[after_scheme..].find('/').map(|i| after_scheme + i).unwrap_or(url.len());
    url[..end].to_string()
}

// ------------------------------------------------------------------------------------------
// Single instance

fn forward_to_running_instance(files: &[PathBuf]) {
    let absolute: Vec<PathBuf> = files
        .iter()
        .map(|p| std::fs::canonicalize(p).unwrap_or_else(|_| p.clone()))
        .collect();
    let payload = logic::encode_open_request(&absolute);
    // The first instance may still be creating its window: wait up to 5 s for it.
    for _ in 0..50 {
        if let Ok(target) = unsafe { FindWindowW(CLASS_NAME, PCWSTR::null()) } {
            unsafe {
                let mut pid = 0u32;
                GetWindowThreadProcessId(target, Some(&mut pid));
                let _ = AllowSetForegroundWindow(pid);
                let cds = COPYDATASTRUCT {
                    dwData: logic::COPYDATA_OPEN_FILES,
                    cbData: (payload.len() * 2) as u32,
                    lpData: payload.as_ptr() as *mut c_void,
                };
                let mut result = 0usize;
                let _ = SendMessageTimeoutW(
                    target,
                    WM_COPYDATA,
                    WPARAM(0),
                    LPARAM(&cds as *const _ as isize),
                    SMTO_ABORTIFHUNG,
                    10_000,
                    Some(&mut result),
                );
            }
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Files from a second instance: queue them until the page asks, or send them as events.
fn receive_files(paths: Vec<PathBuf>) {
    let events = with_shell(|s| {
        let mut out = Vec::new();
        for p in paths.iter().filter(|p| logic::is_ifc_path(p)) {
            if let Some(tok) = s.registry.register(p) {
                if let Some(ready) = s.pending.offer(tok) {
                    out.push(logic::open_file_event(&ready));
                }
            }
        }
        out
    })
    .unwrap_or_default();
    for ev in events {
        post_to_page(&ev);
    }
}

fn bring_to_front(hwnd: HWND) {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
    }
}

// ------------------------------------------------------------------------------------------
// Window

fn create_window() -> Result<HWND, String> {
    unsafe {
        let instance: HINSTANCE = GetModuleHandleW(None).map_err(|e| e.to_string())?.into();
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hIcon: LoadIconW(Some(instance), PCWSTR(1 as _)).unwrap_or_default(),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hbrBackground: HBRUSH(CreateSolidBrush(COLORREF(
                (BG.2 as u32) << 16 | (BG.1 as u32) << 8 | BG.0 as u32,
            ))
            .0),
            lpszClassName: CLASS_NAME,
            ..Default::default()
        };
        if RegisterClassExW(&class) == 0 {
            return Err("RegisterClassExW".into());
        }
        let scale = |v: i32| v * GetDpiForSystem() as i32 / 96;
        let title = format!("VisorGuBIMGal v{} — Visor BIM/GIS", updater::current_version());
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            CLASS_NAME,
            &HSTRING::from(title),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            scale(1440),
            scale(900),
            None,
            None,
            Some(instance),
            None,
        )
        .map_err(|e| e.to_string())
    }
}

fn resize_webview(hwnd: HWND) {
    let mut rect = RECT::default();
    unsafe {
        let _ = GetClientRect(hwnd, &mut rect);
    }
    with_shell(|s| unsafe {
        let _ = s.controller.SetBounds(rect);
    });
}

extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_SIZE => {
            let minimized = wparam.0 as u32 == SIZE_MINIMIZED;
            with_shell(|s| unsafe {
                let _ = s.controller.SetIsVisible(!minimized);
            });
            if !minimized {
                resize_webview(hwnd);
            }
            LRESULT(0)
        }
        WM_MOVE | WM_MOVING => {
            with_shell(|s| unsafe {
                let _ = s.controller.NotifyParentWindowPositionChanged();
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_ACTIVATE | WM_SETFOCUS => {
            with_shell(|s| unsafe {
                let _ = s.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_GETMINMAXINFO => {
            let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96) as i32;
            let info = lparam.0 as *mut MINMAXINFO;
            if !info.is_null() {
                unsafe {
                    (*info).ptMinTrackSize = POINT { x: 1024 * dpi / 96, y: 640 * dpi / 96 };
                }
            }
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let r = lparam.0 as *const RECT;
            if !r.is_null() {
                unsafe {
                    let r = *r;
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
            LRESULT(0)
        }
        WM_COPYDATA => {
            let cds = lparam.0 as *const COPYDATASTRUCT;
            if cds.is_null() {
                return LRESULT(0);
            }
            let cds = unsafe { &*cds };
            if cds.dwData != logic::COPYDATA_OPEN_FILES {
                return LRESULT(0);
            }
            let data = if cds.lpData.is_null() || cds.cbData == 0 {
                Vec::new()
            } else {
                unsafe {
                    std::slice::from_raw_parts(cds.lpData as *const u16, cds.cbData as usize / 2)
                        .to_vec()
                }
            };
            bring_to_front(hwnd);
            // Answer the sender at once; registering and messaging the page can wait.
            post_job(move || receive_files(logic::decode_open_request(&data)));
            LRESULT(1)
        }
        WM_APP_RUN_JOBS => {
            run_jobs();
            LRESULT(0)
        }
        WM_DESTROY => {
            let open_children: Vec<isize> = with_shell(|s| {
                s.child_windows.keys().copied().collect()
            })
            .unwrap_or_default();
            for raw_hwnd in open_children {
                unsafe {
                    let _ = DestroyWindow(HWND(raw_hwnd as *mut c_void));
                }
            }
            SHELL.with(|s| {
                if let Ok(mut s) = s.try_borrow_mut() {
                    if let Some(mut shell) = s.take() {
                        release_all_buffers(&mut shell);
                        for (_, ctrl) in shell.child_windows.drain() {
                            unsafe {
                                let _ = ctrl.Close();
                            }
                        }
                        unsafe {
                            let _ = shell.controller.Close();
                        }
                    }
                }
            });
            MAIN_HWND.store(0, Ordering::Release);
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

static POPUP_CLASS_READY: OnceLock<bool> = OnceLock::new();

fn create_popup_window(title: &str) -> Result<HWND, String> {
    unsafe {
        let instance: HINSTANCE = GetModuleHandleW(None).map_err(|e| e.to_string())?.into();
        let ready = *POPUP_CLASS_READY.get_or_init(|| {
            let class = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(popup_window_proc),
                hInstance: instance,
                hIcon: LoadIconW(Some(instance), PCWSTR(1 as _)).unwrap_or_default(),
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                hbrBackground: HBRUSH(CreateSolidBrush(COLORREF(
                    (BG.2 as u32) << 16 | (BG.1 as u32) << 8 | BG.0 as u32,
                ))
                .0),
                lpszClassName: POPUP_CLASS_NAME,
                ..Default::default()
            };
            RegisterClassExW(&class) != 0
        });
        if !ready {
            return Err("RegisterClassExW(popup)".into());
        }
        let scale = |v: i32| v * GetDpiForSystem() as i32 / 96;
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            POPUP_CLASS_NAME,
            &HSTRING::from(title),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            scale(1280),
            scale(720),
            None,
            None,
            Some(instance),
            None,
        )
        .map_err(|e| e.to_string())
    }
}

fn resize_child_webview(hwnd: HWND) {
    let mut rect = RECT::default();
    unsafe {
        let _ = GetClientRect(hwnd, &mut rect);
    }
    let key = hwnd.0 as isize;
    with_shell(|s| {
        if let Some(ctrl) = s.child_windows.get(&key) {
            unsafe {
                let _ = ctrl.SetBounds(rect);
            }
        }
    });
}

extern "system" fn popup_window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let key = hwnd.0 as isize;
    match msg {
        WM_SIZE => {
            let minimized = wparam.0 as u32 == SIZE_MINIMIZED;
            with_shell(|s| {
                if let Some(ctrl) = s.child_windows.get(&key) {
                    unsafe {
                        let _ = ctrl.SetIsVisible(!minimized);
                    }
                }
            });
            if !minimized {
                resize_child_webview(hwnd);
            }
            LRESULT(0)
        }
        WM_MOVE | WM_MOVING => {
            with_shell(|s| {
                if let Some(ctrl) = s.child_windows.get(&key) {
                    unsafe {
                        let _ = ctrl.NotifyParentWindowPositionChanged();
                    }
                }
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_ACTIVATE | WM_SETFOCUS => {
            with_shell(|s| {
                if let Some(ctrl) = s.child_windows.get(&key) {
                    unsafe {
                        let _ = ctrl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                    }
                }
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_GETMINMAXINFO => {
            let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96) as i32;
            let info = lparam.0 as *mut MINMAXINFO;
            if !info.is_null() {
                unsafe {
                    (*info).ptMinTrackSize = POINT { x: 720 * dpi / 96, y: 440 * dpi / 96 };
                }
            }
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let r = lparam.0 as *const RECT;
            if !r.is_null() {
                unsafe {
                    let r = *r;
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            with_shell(|s| {
                if let Some(ctrl) = s.child_windows.remove(&key) {
                    unsafe {
                        let _ = ctrl.Close();
                    }
                }
            });
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

fn open_internal_popup_window(args: ICoreWebView2NewWindowRequestedEventArgs, name: &str) {
    let Ok(deferral) = (unsafe { args.GetDeferral() }) else {
        return;
    };
    let Some((env, app_dir_opt)) = with_shell(|s| (s.env.clone(), s.app_dir.clone())) else {
        unsafe {
            let _ = deferral.Complete();
        }
        return;
    };
    let title = format!("VisorGuBIMGal v{} — {name}", updater::current_version());
    let Ok(popup_hwnd) = create_popup_window(&title) else {
        unsafe {
            let _ = args.SetHandled(true);
            let _ = deferral.Complete();
        }
        return;
    };

    let raw_popup_hwnd = popup_hwnd.0 as isize;
    let args_cb = args.clone();
    let deferral_cb = deferral.clone();

    let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
        move |code, controller_opt| {
            let hwnd = HWND(raw_popup_hwnd as *mut c_void);
            let finish = || -> windows::core::Result<()> {
                code?;
                let controller = controller_opt.ok_or_else(|| windows::core::Error::from(E_POINTER))?;
                let child_wv = unsafe { controller.CoreWebView2()? };
                configure(&controller, &child_wv)?;
                if let Some(dir) = &app_dir_opt {
                    if let Ok(wv3) = child_wv.cast::<ICoreWebView2_3>() {
                        unsafe {
                            let _ = wv3.SetVirtualHostNameToFolderMapping(
                                &HSTRING::from(logic::APP_HOST),
                                &HSTRING::from(dir.as_os_str()),
                                COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS,
                            );
                        }
                    }
                }
                let mut tok = 0i64;
                unsafe {
                    child_wv.add_NavigationStarting(
                        &NavigationStartingEventHandler::create(Box::new(|_, nav_args| {
                            let Some(nav_args) = nav_args else { return Ok(()) };
                            let uri = read_pwstr(|p| nav_args.Uri(p)).unwrap_or_default();
                            let dev = with_shell(|s| s.dev_url.clone()).flatten();
                            if !logic::is_app_url(&uri, dev.as_deref()) {
                                nav_args.SetCancel(true)?;
                                open_external(&uri);
                            }
                            Ok(())
                        })),
                        &mut tok,
                    )?;
                    child_wv.add_NewWindowRequested(
                        &NewWindowRequestedEventHandler::create(Box::new(|_, nw_args| {
                            let Some(nw_args) = nw_args else { return Ok(()) };
                            let uri = read_pwstr(|p| nw_args.Uri(p)).unwrap_or_default();
                            nw_args.SetHandled(true)?;
                            open_external(&uri);
                            Ok(())
                        })),
                        &mut tok,
                    )?;
                    child_wv.add_WindowCloseRequested(
                        &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                            let _ = DestroyWindow(HWND(raw_popup_hwnd as *mut c_void));
                            Ok(())
                        })),
                        &mut tok,
                    )?;
                }
                with_shell(|s| {
                    s.child_windows.insert(raw_popup_hwnd, controller);
                });
                resize_child_webview(hwnd);
                unsafe {
                    args_cb.SetNewWindow(&child_wv)?;
                    args_cb.SetHandled(true)?;
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let _ = UpdateWindow(hwnd);
                }
                Ok(())
            };
            if finish().is_err() {
                unsafe {
                    let _ = DestroyWindow(hwnd);
                    let _ = args_cb.SetHandled(true);
                }
            }
            unsafe {
                let _ = deferral_cb.Complete();
            }
            Ok(())
        },
    ));

    let res = unsafe { env.CreateCoreWebView2Controller(popup_hwnd, &handler) };
    if res.is_err() {
        unsafe {
            let _ = DestroyWindow(popup_hwnd);
            let _ = args.SetHandled(true);
            let _ = deferral.Complete();
        }
    }
}

// ------------------------------------------------------------------------------------------
// WebView2

fn create_environment() -> Result<ICoreWebView2Environment, String> {
    // GUBIM_DESKTOP_DATA_DIR: a throwaway profile for the browser checks.
    let data_dir = match std::env::var_os("GUBIM_DESKTOP_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("VisorGuBIMGal")
            .join("WebView2"),
    };
    let _ = std::fs::create_dir_all(&data_dir);
    let data_dir = HSTRING::from(data_dir.as_os_str());
    let options: ICoreWebView2EnvironmentOptions = CoreWebView2EnvironmentOptions::default().into();
    let (tx, rx) = mpsc::channel();
    CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data_dir, &options, &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |code, env| {
            let _ = tx.send(code.and_then(|_| env.ok_or_else(|| E_POINTER.into())));
            Ok(())
        }),
    )
    .map_err(|_| missing_runtime_message())?;
    rx.recv()
        .map_err(|e| e.to_string())?
        .map_err(|_| missing_runtime_message())
}

fn missing_runtime_message() -> String {
    "No se encontró Microsoft Edge WebView2 Runtime. Instálalo desde \
     https://developer.microsoft.com/microsoft-edge/webview2/ y vuelve a abrir la aplicación."
        .into()
}

fn create_controller(env: &ICoreWebView2Environment, hwnd: HWND) -> Result<ICoreWebView2Controller, String> {
    let (tx, rx) = mpsc::channel();
    let env = env.clone();
    CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            env.CreateCoreWebView2Controller(hwnd, &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |code, controller| {
            let _ = tx.send(code.and_then(|_| controller.ok_or_else(|| E_POINTER.into())));
            Ok(())
        }),
    )
    .map_err(|e| format!("WebView2: {e}"))?;
    rx.recv().map_err(|e| e.to_string())?.map_err(|e| format!("WebView2: {e}"))
}

fn configure(controller: &ICoreWebView2Controller, webview: &ICoreWebView2) -> windows::core::Result<()> {
    unsafe {
        if let Ok(c2) = controller.cast::<ICoreWebView2Controller2>() {
            c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: BG.0, G: BG.1, B: BG.2 })?;
        }
        let settings = webview.Settings()?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        if !cfg!(debug_assertions) {
            settings.SetAreDevToolsEnabled(false)?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
        }
        controller.SetIsVisible(true)?;
    }
    Ok(())
}

/// Reads a string a WebView2 getter returns through a `PWSTR` out-parameter.
fn read_pwstr(f: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> Option<String> {
    let mut p = PWSTR::null();
    f(&mut p).ok()?;
    if p.is_null() {
        return None;
    }
    Some(CoTaskMemPWSTR::from(p).to_string())
}

fn post_to_page(json: &str) {
    let webview = with_shell(|s| s.webview.clone());
    if let Some(wv) = webview {
        unsafe {
            let _ = wv.PostWebMessageAsJson(&HSTRING::from(json));
        }
    }
}

fn emit_updater_status(status: &UpdateStatus) {
    post_to_page(&json!({ "event": "updater-status", "status": status }).to_string());
}

/// Posts a binary payload to JS via `WebView2 SharedBuffer` (`ICoreWebView2_17`), falling back
/// to an ephemeral `https://gubim-file.localhost/__kernel_bin/<id>` response on older runtimes.
fn post_binary_on_ui(id: u64, meta: Value, bytes: Vec<u8>) {
    let byte_len = bytes.len();
    let posted_via_sb = with_shell(|s| {
        let buf_id = s.next_buf_id;
        s.next_buf_id += 1;
        let sb_attempt: windows::core::Result<ICoreWebView2SharedBuffer> = (|| unsafe {
            let env12: ICoreWebView2Environment12 = s.env.cast()?;
            let wv17: ICoreWebView2_17 = s.webview.cast()?;
            let sb = env12.CreateSharedBuffer((byte_len.max(1)) as u64)?;
            if byte_len > 0 {
                let mut ptr: *mut u8 = std::ptr::null_mut();
                sb.Buffer(&mut ptr)?;
                if ptr.is_null() {
                    return Err(E_POINTER.into());
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, byte_len);
            }
            let payload = json!({
                "id": id,
                "ok": true,
                "bufId": buf_id,
                "byteLength": byte_len,
                "meta": meta,
            })
            .to_string();
            wv17.PostSharedBufferToScript(
                &sb,
                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                &HSTRING::from(payload),
            )?;
            Ok(sb)
        })();
        match sb_attempt {
            Ok(sb) => {
                s.shared_buffers.insert(buf_id, sb);
                None
            }
            Err(_) => {
                s.bin_fallback.insert(buf_id, bytes);
                Some(logic::reply_ok(
                    id,
                    json!({
                        "fallbackBinId": buf_id,
                        "byteLength": byte_len,
                        "meta": meta,
                    }),
                ))
            }
        }
    });
    if let Some(Some(fallback_json)) = posted_via_sb {
        post_to_page(&fallback_json);
    }
}

fn open_external(url: &str) {
    if !logic::is_external_web_url(url) {
        return;
    }
    // Debug builds only: the browser checks must not open the user's browser, so they name a
    // file the URL is appended to instead.
    #[cfg(debug_assertions)]
    if let Some(log) = std::env::var_os("GUBIM_DESKTOP_TEST_EXTERNAL_LOG") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(log) {
            let _ = writeln!(f, "{url}");
        }
        return;
    }
    unsafe {
        ShellExecuteW(None, w!("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL);
    }
}

fn add_handlers(webview: &ICoreWebView2) -> windows::core::Result<()> {
    let mut token = 0i64;
    unsafe {
        // Only the app may load in the window; links elsewhere open in the user's browser.
        webview.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let uri = read_pwstr(|p| args.Uri(p)).unwrap_or_default();
                let dev = with_shell(|s| s.dev_url.clone()).flatten();
                if logic::is_app_url(&uri, dev.as_deref()) {
                    with_shell(|s| {
                        s.pending.page_reloading();
                        release_all_buffers(s);
                    });
                } else {
                    args.SetCancel(true)?;
                    open_external(&uri);
                }
                Ok(())
            })),
            &mut token,
        )?;
        webview.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let uri = read_pwstr(|p| args.Uri(p)).unwrap_or_default();
                let dev = with_shell(|s| s.dev_url.clone()).flatten();
                if let Some(name) = logic::internal_popup_name(&uri, dev.as_deref()) {
                    open_internal_popup_window(args, name);
                } else {
                    args.SetHandled(true)?;
                    open_external(&uri);
                }
                Ok(())
            })),
            &mut token,
        )?;
        webview.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let source = read_pwstr(|p| args.Source(p)).unwrap_or_default();
                let dev = with_shell(|s| s.dev_url.clone()).flatten();
                if !logic::is_app_url(&source, dev.as_deref()) {
                    return Ok(());
                }
                if let Some(req) = read_pwstr(|p| args.WebMessageAsJson(p))
                    .and_then(|j| logic::parse_request(&j))
                {
                    handle_request(req);
                }
                Ok(())
            })),
            &mut token,
        )?;
        webview.AddWebResourceRequestedFilter(
            &HSTRING::from(format!("https://{}/*", logic::FILE_HOST)),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        )?;
        // Every page load too: cancelling in NavigationStarting does not stop WebView2 from
        // sending the request, so a load of anything but the app is answered here, never sent.
        webview.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT)?;
        webview.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    handle_resource(args);
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

fn handle_request(req: logic::HostRequest) {
    if req.cmd.starts_with("kernel:") {
        let Some((runtime, uploads)) = with_shell(|s| (Arc::clone(&s.kernel), Arc::clone(&s.uploads)))
        else {
            return;
        };
        let hooks = BridgeHooks {
            resolve_token: Box::new(|tok| {
                with_shell(|s| s.registry.resolve(tok).map(Path::to_path_buf)).flatten()
            }),
            release_shared_buffer: Box::new(|buf_id| {
                with_shell(|s| {
                    if let Some(sb) = s.shared_buffers.remove(&buf_id) {
                        unsafe {
                            let _ = sb.Close();
                        }
                    }
                    s.bin_fallback.remove(&buf_id);
                });
            }),
            post_json: Arc::new(|json: String| {
                post_job(move || post_to_page(&json));
            }),
            post_binary: Arc::new(|id: u64, meta: Value, bytes: Vec<u8>| {
                post_job(move || post_binary_on_ui(id, meta, bytes));
            }),
        };
        let _ = kernel_bridge::handle_kernel_command(&req, &runtime, &uploads, hooks);
        return;
    }

    let id = req.id;
    match req.cmd.as_str() {
        // Fire and forget: the page tells the shell its language (C18); no reply.
        "setLocale" => {
            if let Some(tag) = req.args.get("locale").and_then(Value::as_str) {
                crate::i18n::set_lang_tag(tag);
            }
        }
        "takePendingFiles" => {
            let files = with_shell(|s| s.pending.take_all()).unwrap_or_default();
            post_to_page(&logic::reply_ok(id, json!(files)));
        }
        // A path the user already gave the shell (picked, double-clicked, on the command line).
        // Any other path is refused, so a page cannot read files the user never chose.
        "registerIfcPath" => {
            let path = req.args.get("path").and_then(Value::as_str).map(PathBuf::from);
            let any_path = register_any_path_for_tests();
            let tok = path.filter(|p| logic::is_ifc_path(p)).and_then(|p| {
                with_shell(|s| {
                    if any_path || s.registry.is_granted(&p) {
                        s.registry.register(&p)
                    } else {
                        None
                    }
                })
                .flatten()
            });
            post_to_page(&logic::reply_ok(id, json!(tok)));
        }
        // A file the page already has: grant it, so a later session may open it again by its grant id.
        "keepFile" => {
            let grant_id = req.args.get("token").and_then(Value::as_str).and_then(|token| {
                with_shell(|s| {
                    let path = s.registry.resolve(token)?.to_path_buf();
                    let grant_id = s.grants.grant(&path)?;
                    s.grants.save(&s.grants_file).ok()?;
                    Some(grant_id)
                })
                .flatten()
            });
            post_to_page(&logic::reply_ok(id, json!(grant_id)));
        }
        "pickIfcFiles" => post_job(move || {
            let hwnd = main_hwnd();
            let picked = pick_ifc_files(hwnd);
            let tokens: Vec<FileToken> = with_shell(|s| {
                picked.iter().filter_map(|p| s.registry.register(p)).collect()
            })
            .unwrap_or_default();
            post_to_page(&logic::reply_ok(id, json!(tokens)));
        }),
        "pickFile" => {
            let title = req.args.get("title").and_then(Value::as_str).map(str::to_string);
            let filter_name = req.args.get("filterName").and_then(Value::as_str).map(str::to_string);
            let extensions: Vec<String> = req
                .args
                .get("extensions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|e| e.trim().trim_start_matches('.').to_string())
                        .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
                        .collect()
                })
                .unwrap_or_default();
            post_job(move || {
                let hwnd = main_hwnd();
                let picked = pick_single_file(hwnd, title.as_deref(), filter_name.as_deref(), &extensions);
                // The user chose this file: grant it, so a plugin may open it again later by its
                // grant id. The page never learns the path.
                let reply = picked.and_then(|p| {
                    with_shell(|s| {
                        let grant_id = s.grants.grant(&p)?;
                        let _ = s.grants.save(&s.grants_file);
                        let tok = s.registry.register(&p)?;
                        Some(json!({
                            "token": tok.token,
                            "name": tok.name,
                            "size": tok.size,
                            "sourceKind": "local",
                            "grantId": grant_id,
                        }))
                    })
                    .flatten()
                });
                post_to_page(&logic::reply_ok(id, json!(reply)));
            });
        }
        "fetchExternalFile" => {
            let source = req
                .args
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .trim_matches('"')
                .to_string();
            let allowed_exts: Vec<String> = req
                .args
                .get("allowedExtensions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
                        .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
                        .collect()
                })
                .filter(|v: &Vec<String>| !v.is_empty())
                .unwrap_or_else(|| vec!["xlsx".to_string()]);
            if source.is_empty() {
                post_to_page(&logic::reply_err(id, tr(Msg::NoSourceGiven)));
                return;
            }
            if logic::looks_like_url(&source) {
                fetch_cloud_document(id, source, allowed_exts);
            } else {
                open_granted_file(id, &source, &allowed_exts);
            }
        }
        "updaterGetState" => {
            let status = with_shell(|s| s.update_status.clone())
                .unwrap_or_else(|| UpdateStatus::idle(UpdateChannel::Stable));
            post_to_page(&logic::reply_ok(id, json!(status)));
        }
        "updaterSetChannel" => {
            let raw = req.args.get("channel").and_then(Value::as_str).unwrap_or("");
            let Some(channel) = UpdateChannel::parse(raw) else {
                post_to_page(&logic::reply_err(id, "Canal de actualización no válido."));
                return;
            };
            let busy = with_shell(|s| s.update_busy).unwrap_or(false);
            if busy {
                post_to_page(&logic::reply_err(id, "Hay una actualización en curso."));
                return;
            }
            if let Err(err) = updater::save_channel(channel) {
                post_to_page(&logic::reply_err(id, &err));
                return;
            }
            let status = UpdateStatus::idle(channel);
            with_shell(|s| {
                s.update_channel = channel;
                s.pending_update = None;
                s.update_status = status.clone();
            });
            emit_updater_status(&status);
            post_to_page(&logic::reply_ok(id, json!(status)));
        }
        "updaterCheck" => {
            let state = with_shell(|s| {
                if s.update_busy {
                    return Err(Box::new(s.update_status.clone()));
                }
                s.update_busy = true;
                let checking = UpdateStatus::checking(s.update_channel);
                s.update_status = checking.clone();
                Ok((s.update_channel, checking))
            });
            let (channel, checking) = match state {
                Some(Ok(v)) => v,
                Some(Err(existing)) => {
                    post_to_page(&logic::reply_ok(id, json!(existing)));
                    return;
                }
                None => {
                    post_to_page(&logic::reply_err(id, "Carcasa no disponible."));
                    return;
                }
            };
            emit_updater_status(&checking);
            std::thread::spawn(move || {
                let outcome = updater::check_channel(channel);
                post_job(move || {
                    let status = with_shell(|s| {
                        s.update_busy = false;
                        // Ignore stale result if channel changed while checking.
                        if s.update_channel != channel {
                            return s.update_status.clone();
                        }
                        let next = match outcome {
                            Ok(Some(manifest)) => {
                                let st = UpdateStatus::available(channel, &manifest);
                                s.pending_update = Some(manifest);
                                st
                            }
                            Ok(None) => {
                                s.pending_update = None;
                                UpdateStatus::up_to_date(channel)
                            }
                            Err(ref err) if err == "no-release" => {
                                s.pending_update = None;
                                UpdateStatus::up_to_date(channel)
                            }
                            Err(msg) => {
                                s.pending_update = None;
                                UpdateStatus::error(channel, msg)
                            }
                        };
                        s.update_status = next.clone();
                        next
                    })
                    .unwrap_or_else(|| UpdateStatus::idle(channel));
                    emit_updater_status(&status);
                    post_to_page(&logic::reply_ok(id, json!(status)));
                });
            });
        }
        "updaterInstall" => {
            let start = with_shell(|s| {
                if s.update_busy {
                    return Err("Hay una actualización en curso.".to_string());
                }
                let Some(manifest) = s.pending_update.clone() else {
                    return Err("No hay ninguna actualización verificada pendiente.".to_string());
                };
                let channel = s.update_channel;
                s.update_busy = true;
                let st = UpdateStatus::downloading(channel, &manifest, 0, manifest.size);
                s.update_status = st.clone();
                Ok((channel, manifest, st))
            });
            let (channel, manifest, initial) = match start {
                Some(Ok(v)) => v,
                Some(Err(msg)) => {
                    post_to_page(&logic::reply_err(id, &msg));
                    return;
                }
                None => {
                    post_to_page(&logic::reply_err(id, "Carcasa no disponible."));
                    return;
                }
            };
            emit_updater_status(&initial);
            post_to_page(&logic::reply_ok(id, json!(true)));

            std::thread::spawn(move || {
                let manifest_for_progress = manifest.clone();
                let downloaded = updater::download_and_verify_installer(
                    channel,
                    &manifest,
                    |done, total| {
                        let st = UpdateStatus::downloading(channel, &manifest_for_progress, done, total);
                        post_job(move || {
                            with_shell(|s| s.update_status = st.clone());
                            emit_updater_status(&st);
                        });
                    },
                );
                post_job(move || match downloaded {
                    Ok(installer_path) => {
                        let installing = UpdateStatus::installing(channel, &manifest);
                        with_shell(|s| s.update_status = installing.clone());
                        emit_updater_status(&installing);
                        match updater::launch_silent_installer(&installer_path) {
                            Ok(()) => {
                                let hwnd = main_hwnd();
                                if !hwnd.0.is_null() {
                                    unsafe {
                                        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                                    }
                                }
                            }
                            Err(msg) => {
                                let err_st = UpdateStatus::error(channel, msg);
                                with_shell(|s| {
                                    s.update_busy = false;
                                    s.update_status = err_st.clone();
                                });
                                emit_updater_status(&err_st);
                            }
                        }
                    }
                    Err(msg) => {
                        let err_st = UpdateStatus::error(channel, msg);
                        with_shell(|s| {
                            s.update_busy = false;
                            s.update_status = err_st.clone();
                        });
                        emit_updater_status(&err_st);
                    }
                });
            });
        }
        other => post_to_page(&logic::reply_err(id, &trf(Msg::UnknownCommand, &[&other]))),
    }
}

// ------------------------------------------------------------------------------------------
// gubim-file.localhost: reading local IFC files and saving exports

fn cors_headers(origin: &str) -> String {
    format!(
        "Access-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\nTiming-Allow-Origin: {origin}\r\n\
         Cache-Control: no-store"
    )
}

fn respond(args: &ICoreWebView2WebResourceRequestedEventArgs, status: i32, reason: &str, body: Option<IStream>, extra: &str) {
    let Some((env, origin)) = with_shell(|s| (s.env.clone(), s.allow_origin.clone())) else {
        return;
    };
    let mut headers = cors_headers(&origin);
    if !extra.is_empty() {
        headers.push_str("\r\n");
        headers.push_str(extra);
    }
    unsafe {
        if let Ok(resp) = env.CreateWebResourceResponse(
            body.as_ref(),
            status,
            &HSTRING::from(reason),
            &HSTRING::from(headers),
        ) {
            let _ = args.SetResponse(&resp);
        }
    }
}

fn text_stream(text: &str) -> Option<IStream> {
    unsafe { SHCreateMemStream(Some(text.as_bytes())) }
}

fn handle_resource(args: ICoreWebView2WebResourceRequestedEventArgs) {
    let Ok(request) = (unsafe { args.Request() }) else { return };
    let uri = read_pwstr(|p| unsafe { request.Uri(p) }).unwrap_or_default();
    let method = read_pwstr(|p| unsafe { request.Method(p) }).unwrap_or_default();

    if !uri.starts_with(&format!("https://{}/", logic::FILE_HOST)) {
        // A page load (the DOCUMENT filter): the app's own pass untouched, the rest never leave.
        let dev = with_shell(|s| s.dev_url.clone()).flatten();
        if !logic::is_app_url(&uri, dev.as_deref()) {
            respond(&args, 403, "Forbidden", text_stream(""), "Content-Type: text/plain");
        }
        return;
    }
    if method.eq_ignore_ascii_case("OPTIONS") {
        respond(&args, 204, "No Content", None, "");
        return;
    }
    if logic::is_kernel_upload_url(&uri) {
        if !method.eq_ignore_ascii_case("POST") {
            respond(&args, 405, "Method Not Allowed", None, "");
            return;
        }
        let body = unsafe { request.Content() }.ok().map(|s| read_stream(&s)).unwrap_or_default();
        let upload_id = with_shell(|s| {
            let id = format!("u-{}", s.next_upload_id);
            s.next_upload_id += 1;
            if let Ok(mut map) = s.uploads.lock() {
                map.insert(id.clone(), body);
            }
            id
        });
        match upload_id {
            Some(id) => respond(&args, 200, "OK", text_stream(&id), "Content-Type: text/plain; charset=utf-8"),
            None => respond(&args, 500, "Internal Server Error", text_stream("Host unavailable"), "Content-Type: text/plain"),
        }
        return;
    }
    if let Some(buf_id) = logic::kernel_bin_id_from_url(&uri) {
        let bytes = with_shell(|s| s.bin_fallback.remove(&buf_id)).flatten();
        match bytes {
            Some(data) => respond(
                &args,
                200,
                "OK",
                unsafe { SHCreateMemStream(Some(&data)) },
                &format!("Content-Type: application/octet-stream\r\nContent-Length: {}", data.len()),
            ),
            None => respond(&args, 404, "Not Found", text_stream("Not found"), "Content-Type: text/plain"),
        }
        return;
    }
    if let Some(query) = logic::save_query_from_url(&uri) {
        if !method.eq_ignore_ascii_case("POST") {
            respond(&args, 405, "Method Not Allowed", None, "");
            return;
        }
        let save = logic::parse_save_query(query);
        let body = unsafe { request.Content() }.ok().map(|s| read_stream(&s)).unwrap_or_default();
        // The dialog is modal: answer from the message loop, holding the request open meanwhile.
        let Ok(deferral) = (unsafe { args.GetDeferral() }) else { return };
        post_ui_job(move || {
            let hwnd = main_hwnd();
            let (status, reason, text) = match save_file(hwnd, &save, &body) {
                Ok(true) => (200, "OK", "1".to_string()),
                Ok(false) => (200, "OK", "0".to_string()),
                Err(e) => (500, "Internal Server Error", e),
            };
            respond(&args, status, reason, text_stream(&text), "Content-Type: text/plain; charset=utf-8");
            unsafe {
                let _ = deferral.Complete();
            }
        });
        return;
    }
    let Some(token) = logic::file_token_from_url(&uri) else {
        respond(&args, 404, "Not Found", text_stream("Not found"), "Content-Type: text/plain");
        return;
    };
    let path = with_shell(|s| s.registry.resolve(&token).map(Path::to_path_buf)).flatten();
    let Some(path) = path else {
        respond(&args, 404, "Not Found", text_stream("Not found"), "Content-Type: text/plain");
        return;
    };
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    // One bounded range per request (logic::MAX_RANGE): WebView2 copies a whole response several
    // times inside this process, so the page reads the file range by range (E4).
    let (start, end) = match logic::parse_range(&uri, size) {
        Ok(r) => r,
        Err(status) => {
            respond(&args, status as i32, "Bad Range", text_stream("Bad range"), "Content-Type: text/plain");
            return;
        }
    };
    match read_range(&path, start, end) {
        Ok(bytes) => respond(
            &args,
            200,
            "OK",
            unsafe { SHCreateMemStream(Some(&bytes)) },
            &format!("Content-Type: application/octet-stream
Content-Length: {}", bytes.len()),
        ),
        Err(_) => respond(&args, 500, "Internal Server Error", text_stream("Read error"), "Content-Type: text/plain"),
    }
}

fn read_range(path: &Path, start: u64, end: u64) -> std::io::Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = vec![0u8; (end - start) as usize];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn read_stream(stream: &IStream) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let mut read = 0u32;
        let hr = unsafe { stream.Read(buf.as_mut_ptr() as *mut c_void, buf.len() as u32, Some(&mut read)) };
        if hr.is_err() || read == 0 {
            break;
        }
        out.extend_from_slice(&buf[..read as usize]);
    }
    out
}

// ------------------------------------------------------------------------------------------
// Native dialogs

fn shell_item_path(item: &IShellItem) -> Option<PathBuf> {
    unsafe {
        let p = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const c_void));
        s.map(PathBuf::from)
    }
}

fn pick_ifc_files(owner: HWND) -> Vec<PathBuf> {
    unsafe {
        let Ok(dialog) = CoCreateInstance::<_, IFileOpenDialog>(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
        else {
            return Vec::new();
        };
        let name = HSTRING::from(tr(Msg::IfcFilterName));
        let spec = HSTRING::from("*.ifc");
        let filters = [COMDLG_FILTERSPEC { pszName: PCWSTR(name.as_ptr()), pszSpec: PCWSTR(spec.as_ptr()) }];
        let _ = dialog.SetFileTypes(&filters);
        let _ = dialog.SetTitle(&HSTRING::from(tr(Msg::OpenIfcTitle)));
        let opts = dialog.GetOptions().unwrap_or_default();
        let _ = dialog.SetOptions(opts | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM);
        if dialog.Show(Some(owner)).is_err() {
            return Vec::new();
        }
        let Ok(items) = dialog.GetResults() else { return Vec::new() };
        let count = items.GetCount().unwrap_or(0);
        (0..count)
            .filter_map(|i| items.GetItemAt(i).ok())
            .filter_map(|item| shell_item_path(&item))
            .collect()
    }
}

fn pick_single_file(
    owner: HWND,
    title: Option<&str>,
    filter_name: Option<&str>,
    extensions: &[String],
) -> Option<PathBuf> {
    unsafe {
        let dialog = CoCreateInstance::<_, IFileOpenDialog>(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        if !extensions.is_empty() {
            let label = HSTRING::from(filter_name.unwrap_or(tr(Msg::AnyFilesFilterName)));
            let spec = HSTRING::from(
                extensions.iter().map(|e| format!("*.{e}")).collect::<Vec<_>>().join(";"),
            );
            let filters = [COMDLG_FILTERSPEC { pszName: PCWSTR(label.as_ptr()), pszSpec: PCWSTR(spec.as_ptr()) }];
            let _ = dialog.SetFileTypes(&filters);
        }
        if let Some(t) = title {
            let _ = dialog.SetTitle(&HSTRING::from(t));
        }
        let opts = dialog.GetOptions().unwrap_or_default();
        let _ = dialog.SetOptions(opts | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM);
        dialog.Show(Some(owner)).ok()?;
        let item = dialog.GetResult().ok()?;
        shell_item_path(&item)
    }
}

/// Opens a file the user granted earlier through `pickFile`, named by grant id or exact path.
/// Anything else is refused without touching the disk (no probing, no UNC connection).
fn open_granted_file(id: u64, source: &str, allowed_exts: &[String]) {
    let reply = with_shell(|s| {
        let Some((grant_id, path)) = s.grants.resolve(source) else {
            return Err(
                tr(Msg::FileNotGranted)
                    .to_string(),
            );
        };
        if !logic::has_allowed_extension(&path, allowed_exts) {
            return Err(trf(Msg::ExtNotAllowed, &[&allowed_exts.join(", ")]));
        }
        let tok = s
            .registry
            .register(&path)
            .ok_or_else(|| tr(Msg::ChosenFileGone).to_string())?;
        Ok(json!({
            "token": tok.token,
            "name": tok.name,
            "size": tok.size,
            "sourceKind": "local",
            "grantId": grant_id,
        }))
    })
    .unwrap_or_else(|| Err(tr(Msg::HostUnavailable).to_string()));
    match reply {
        Ok(v) => post_to_page(&logic::reply_ok(id, v)),
        Err(msg) => post_to_page(&logic::reply_err(id, &msg)),
    }
}

/// Fetches a Microsoft 365 / OneDrive workbook for a plugin: `https` Microsoft hosts only, and only
/// after the user allows that URL (once per session) in a native dialog.
fn fetch_cloud_document(id: u64, url: String, allowed_exts: Vec<String>) {
    if !logic::is_allowed_cloud_url(&url) {
        post_to_page(&logic::reply_err(
            id,
            tr(Msg::CloudUrlOnly),
        ));
        return;
    }
    // The dialog is modal: ask from the message loop, like the other dialogs.
    post_job(move || {
        let approved = with_shell(|s| s.approved_cloud_urls.contains(&url)).unwrap_or(false);
        if !approved {
            if !confirm_cloud_fetch(main_hwnd(), &url) {
                post_to_page(&logic::reply_err(id, tr(Msg::DownloadCancelled)));
                return;
            }
            with_shell(|s| s.approved_cloud_urls.insert(url.clone()));
        }
        std::thread::spawn(move || {
            let outcome = run_cloud_fetch(&url, &allowed_exts);
            post_job(move || match outcome {
                Ok((path, kind, display_name)) => {
                    match with_shell(|s| s.registry.register(&path)).flatten() {
                        Some(t) => post_to_page(&logic::reply_ok(
                            id,
                            json!({
                                "token": t.token,
                                "name": display_name.unwrap_or(t.name),
                                "size": t.size,
                                "sourceKind": kind,
                            }),
                        )),
                        None => post_to_page(&logic::reply_err(
                            id,
                            tr(Msg::RegisterFetchedFailed),
                        )),
                    }
                }
                Err(msg) => post_to_page(&logic::reply_err(id, &msg)),
            });
        });
    });
}

/// Asks the user whether a plugin may open this Microsoft 365 document with their session.
fn confirm_cloud_fetch(owner: HWND, url: &str) -> bool {
    let text = trf(Msg::ConfirmCloudFetch, &[&url]);
    let answer = unsafe {
        MessageBoxW(
            Some(owner),
            &HSTRING::from(text),
            w!("VisorGuBIMGal"),
            MB_ICONQUESTION | MB_YESNO | MB_DEFBUTTON2,
        )
    };
    answer == IDYES
}

/// Maximum time allowed for PowerShell / Excel COM to materialize a cloud workbook snapshot.
const CLOUD_FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Debug shell only: `GUBIM_DESKTOP_TEST_REGISTER_ANY` lets `registerIfcPath` take any `.ifc`
/// path, so `test/e2e/desktop-check.mjs` (D3) can read a large file without opening it as a model.
/// A release shell never does.
fn register_any_path_for_tests() -> bool {
    cfg!(debug_assertions) && std::env::var_os("GUBIM_DESKTOP_TEST_REGISTER_ANY").is_some()
}

/// Ends the hidden Excel a timed-out cloud fetch started. `taskkill` only acts if that process id
/// is still an `EXCEL.EXE`, so a reused id never ends another program.
fn kill_excel(pid: u32) {
    if pid == 0 {
        return;
    }
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string(), "/FI", "IMAGENAME eq EXCEL.EXE"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

/// Resolves an allowed Microsoft 365 URL to a local file: a synced OneDrive / SharePoint folder,
/// else a read-only snapshot saved by Excel. The URL travels in an environment variable and the
/// script is fixed (`logic::CLOUD_FETCH_SCRIPT`), so no URL can run as PowerShell code.
fn run_cloud_fetch(
    url: &str,
    allowed_exts: &[String],
) -> Result<(PathBuf, &'static str, Option<String>), String> {
    let url_no_query = url.split(['?', '#']).next().unwrap_or(url);
    let url_name = url_no_query
        .rsplit('/')
        .next()
        .map(logic::percent_decode)
        .filter(|s| !s.is_empty());

    let mut hash: u64 = 14695981039346656037;
    for b in url_no_query.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    let cache_dir = external_cache_dir();
    let _ = std::fs::create_dir_all(&cache_dir);
    let dest_path = cache_dir.join(format!(
        "workbook_{hash:016x}_{}.xlsx",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));

    use std::io::Read as _;
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut child = std::process::Command::new("powershell")
        .args(logic::powershell_args(logic::CLOUD_FETCH_SCRIPT))
        .env(logic::CLOUD_SRC_ENV, url)
        .env(logic::CLOUD_DEST_ENV, &dest_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| trf(Msg::PowershellLaunchFailed, &[&e]))?;

    let child_out = child.stdout.take();
    let mut child_err = child.stderr.take();
    // The script prints Excel's process id as soon as it starts it (`EXCELPID|n`), so a timeout
    // can end that Excel too: Excel is a COM server started by Windows, not a child of PowerShell,
    // and would otherwise stay open, hidden, after PowerShell is killed.
    let excel_pid = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let excel_pid_seen = Arc::clone(&excel_pid);
    let out_reader = std::thread::spawn(move || {
        use std::io::BufRead as _;
        let mut buf = Vec::new();
        if let Some(s) = child_out {
            let mut reader = std::io::BufReader::new(s);
            let mut line = Vec::new();
            while matches!(reader.read_until(b'\n', &mut line), Ok(n) if n > 0) {
                if let Some(pid) = logic::parse_excel_pid(&String::from_utf8_lossy(&line)) {
                    excel_pid_seen.store(pid, std::sync::atomic::Ordering::Relaxed);
                }
                buf.extend_from_slice(&line);
                line.clear();
            }
        }
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut s) = child_err {
            let _ = s.read_to_end(&mut buf);
        }
        buf
    });

    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if started.elapsed() >= CLOUD_FETCH_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    kill_excel(excel_pid.load(std::sync::atomic::Ordering::Relaxed));
                    let _ = std::fs::remove_file(&dest_path);
                    return Err(tr(Msg::CloudTimeout).into());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => {
                let _ = child.kill();
                kill_excel(excel_pid.load(std::sync::atomic::Ordering::Relaxed));
                let _ = std::fs::remove_file(&dest_path);
                return Err(trf(Msg::PowershellWaitFailed, &[&e]));
            }
        }
    };

    let stdout_bytes = out_reader.join().unwrap_or_default();
    let stderr_bytes = err_reader.join().unwrap_or_default();

    if !status.success() {
        let _ = std::fs::remove_file(&dest_path);
        let err = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        let out = String::from_utf8_lossy(&stdout_bytes).trim().to_string();
        let detail = if !err.is_empty() { err } else { out };
        return Err(trf(Msg::CloudFetchFailed, &[&detail]));
    }

    let stdout = String::from_utf8_lossy(&stdout_bytes);
    let last_line = stdout.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("");
    if let Some(rest) = last_line.strip_prefix("ONEDRIVE|") {
        if let Some((mount_raw, file_raw)) = rest.split_once('|') {
            let mount = PathBuf::from(mount_raw.trim());
            let local = PathBuf::from(file_raw.trim());
            if logic::is_within_dir(&local, &mount) {
                if !logic::has_allowed_extension(&local, allowed_exts) {
                    return Err(trf(Msg::ExtNotAllowed, &[&allowed_exts.join(", ")]));
                }
                return Ok((local, "onedrive", url_name));
            }
        }
    }
    if logic::is_within_dir(&dest_path, &cache_dir) {
        if !logic::has_allowed_extension(&dest_path, allowed_exts) {
            let _ = std::fs::remove_file(&dest_path);
            return Err(trf(Msg::ExtNotAllowed, &[&allowed_exts.join(", ")]));
        }
        return Ok((dest_path, "cloud_office", url_name));
    }
    let _ = std::fs::remove_file(&dest_path);
    Err(tr(Msg::NoSnapshot).into())
}

/// Shows the save dialog and writes the file. `Ok(false)` when the user cancels.
fn save_file(owner: HWND, req: &logic::SaveRequest, bytes: &[u8]) -> Result<bool, String> {
    let target = save_target(owner, req);
    let Some(target) = target else { return Ok(false) };
    std::fs::write(&target, bytes).map_err(|e| trf(Msg::WriteFailed, &[&target.display(), &e]))?;
    Ok(true)
}

fn save_target(owner: HWND, req: &logic::SaveRequest) -> Option<PathBuf> {
    // Debug builds only: the browser checks cannot click a native dialog, so they name a folder.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("GUBIM_DESKTOP_TEST_SAVE_DIR") {
        let name = if req.default_name.is_empty() { "salida".to_string() } else { req.default_name.clone() };
        return Some(PathBuf::from(dir).join(name));
    }
    unsafe {
        let dialog = CoCreateInstance::<_, IFileSaveDialog>(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let label = HSTRING::from(if req.filter_name.is_empty() { "Archivo" } else { &req.filter_name });
        let spec = HSTRING::from(
            req.extensions.iter().map(|e| format!("*.{e}")).collect::<Vec<_>>().join(";"),
        );
        if !req.extensions.is_empty() {
            let filters = [COMDLG_FILTERSPEC { pszName: PCWSTR(label.as_ptr()), pszSpec: PCWSTR(spec.as_ptr()) }];
            let _ = dialog.SetFileTypes(&filters);
            let _ = dialog.SetDefaultExtension(&HSTRING::from(req.extensions[0].as_str()));
        }
        if !req.default_name.is_empty() {
            let _ = dialog.SetFileName(&HSTRING::from(req.default_name.as_str()));
        }
        let opts = dialog.GetOptions().unwrap_or_default();
        let _ = dialog.SetOptions(opts | FOS_OVERWRITEPROMPT | FOS_FORCEFILESYSTEM);
        dialog.Show(Some(owner)).ok()?;
        let item = dialog.GetResult().ok()?;
        shell_item_path(&item)
    }
}
