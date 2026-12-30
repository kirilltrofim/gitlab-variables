#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Окно программы: поднимает сервер на 127.0.0.1 и показывает его страницу.
mod notify;
mod store;

use gitlab_variables_server::{
    gitlab::connections,
    lang::{self, tr},
    server::{Notify, Options, page_key, start},
};
use std::{
    path::PathBuf,
    rc::Rc,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::{NewWindowResponse, PageLoadEvent},
};
use tokio::{sync::mpsc::UnboundedSender, task::LocalSet};

const TITLE: &str = "GitLab Variables";
/// Порт постоянный: настройки страницы браузер хранит отдельно для каждого адреса
const PORT: u16 = 4182;

/// Связь с сервером, который живёт в своём потоке
struct Link {
    /// Вопрос «есть ли незаконченная работа»
    ask: UnboundedSender<mpsc::Sender<bool>>,
    /// Окно уже спросило человека, можно закрывать
    agreed: AtomicBool,
    asking: AtomicBool,
    /// Окно с вопросом не открылось: в следующий раз закрываемся без него
    broken: AtomicBool,
}

/// Возвращает адрес страницы вместе с ключом.
fn serve(app: AppHandle, folder: PathBuf) -> Result<(Url, Link), String> {
    let (ready, started) = mpsc::channel();
    let (ask, mut asked) = tokio::sync::mpsc::unbounded_channel::<mpsc::Sender<bool>>();
    let key = page_key().map_err(|e| e.message)?;
    let page = key.clone();
    thread::spawn(move || {
        let run = async {
            let http = connections().build().map_err(|e| e.to_string())?;
            let own = app.clone();
            let warn = Box::new(move |text: &str| notify::send(&own, TITLE, &tr(text)));
            let notify: Notify = Rc::new(move |title, text| notify::send(&app, title, text));
            let store = Rc::new(store::Settings::new(folder, warn));
            let options = |port| Options { port, every: Duration::from_secs(10), http: http.clone(), key: Some(key.clone()), notify: Some(notify.clone()) };
            let server = match start(store.clone(), options(PORT)).await {
                Ok(s) => s,
                Err(_) => start(store, options(0)).await.map_err(|e| e.to_string())?,
            };
            let _ = ready.send(Ok(server.address));
            while let Some(answer) = asked.recv().await {
                let _ = answer.send(server.working());
            }
            Ok::<_, String>(())
        };
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build();
        let done = runtime.map_err(|e| e.to_string()).and_then(|r| LocalSet::new().block_on(&r, run));
        if let Err(e) = done {
            let _ = ready.send(Err(e));
        }
    });
    let address = started.recv().map_err(|e| e.to_string())??;
    let url = format!("http://{address}/open/{page}").parse().map_err(|_| "Неверный адрес страницы.")?;
    Ok((url, Link { ask, agreed: AtomicBool::new(false), asking: AtomicBool::new(false), broken: AtomicBool::new(false) }))
}

/// Ссылки на GitLab открываем в обычном браузере: там человек уже вошёл.
fn open_outside(url: &Url) {
    if ["http", "https"].contains(&url.scheme())
        && let Err(e) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
    {
        eprintln!("Не удалось открыть браузер: {e}");
    }
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Страница сама знает о черновике: спрашиваем её так же, как браузер перед закрытием вкладки.
const UNSAVED: &str =
    "(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; })()";

/// Закрывает окно. Если пропадёт черновик или работа, сначала спрашивает.
fn close(w: WebviewWindow) {
    let link = w.state::<Link>();
    if link.broken.load(Ordering::SeqCst) {
        return finish(&w);
    }
    if link.asking.swap(true, Ordering::SeqCst) {
        if let Some(q) = w.get_webview_window("ask") {
            let _ = q.set_focus();
        }
        return;
    }
    let (tx, working) = mpsc::channel();
    let _ = link.ask.send(tx);
    let (tx, unsaved) = mpsc::channel();
    let _ = w.eval_with_callback(UNSAVED, move |x| {
        let _ = tx.send(x == "true");
    });
    // ответы приходят через главный поток, поэтому ждём их в другом
    thread::spawn(move || {
        // нет ответа, значит, не знаем, что пропадёт: тогда тоже спрашиваем
        let wait = Duration::from_secs(3);
        let page = match (working.recv_timeout(wait), unsaved.recv_timeout(wait)) {
            (Ok(true), _) => "/working",
            (_, Ok(true)) => "/unsaved",
            (Ok(false), Ok(false)) => return finish(&w),
            _ => "/unknown",
        };
        if let Err(e) = ask(&w, page) {
            eprintln!("Не удалось показать вопрос: {e}");
            w.state::<Link>().broken.store(true, Ordering::SeqCst);
            w.state::<Link>().asking.store(false, Ordering::SeqCst);
        }
    });
}

/// Страница с вопросом. Ответ она даёт переходом по ссылке, доступа к программе у неё нет.
fn ask_page(path: &str) -> tauri::http::Response<Vec<u8>> {
    let text = match path {
        "/working" => {
            "Программа ещё применяет изменения или ждёт сборку, чтобы запустить деплой. Если закрыть её сейчас, работа прервётся."
        }
        "/unknown" => "Программа не отвечает. Если закрыть её сейчас, неприменённые изменения и начатая работа пропадут.",
        _ => "Есть неприменённые изменения. Если закрыть программу, они пропадут.",
    };
    let page = [("{text}", text), ("{title}", "Закрыть программу?"), ("{close}", "Закрыть"), ("{stay}", "Не закрывать")]
        .iter()
        .fold(include_str!("ask.html").replace("{lang}", if lang::english() { "en" } else { "ru" }), |page, (at, text)| page.replace(at, &tr(text)));
    let mut page = tauri::http::Response::new(page.into_bytes());
    let kind = tauri::http::HeaderValue::from_static("text/html; charset=utf-8");
    page.headers_mut().insert(tauri::http::header::CONTENT_TYPE, kind);
    page
}

/// Показывает вопрос в своём окне поверх главного.
fn ask(w: &WebviewWindow, page: &str) -> Result<(), Box<dyn std::error::Error>> {
    let (width, height) = (460.0, 200.0);
    let scale = w.scale_factor()?;
    let (at, size) = (w.outer_position()?.to_logical::<f64>(scale), w.outer_size()?.to_logical::<f64>(scale));
    let main = w.clone();
    WebviewWindowBuilder::new(w, "ask", WebviewUrl::CustomProtocol(format!("ask://localhost{page}").parse()?))
        .title(TITLE)
        .inner_size(width, height)
        .position(at.x + (size.width - width) / 2.0, at.y + (size.height - height) / 2.0)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .parent(w)?
        .on_navigation(move |to| {
            match to.path() {
                "/close" => finish(&main),
                "/stay" => {
                    if let Some(q) = main.get_webview_window("ask") {
                        let _ = q.close();
                    }
                }
                _ => return true,
            }
            false
        })
        .build()?;
    Ok(())
}
fn finish(w: &WebviewWindow) {
    w.state::<Link>().agreed.store(true, Ordering::SeqCst);
    // на Linux и macOS окно с вопросом само за главным не закроется, а с ним останется и программа
    if let Some(q) = w.get_webview_window("ask") {
        let _ = q.close();
    }
    let _ = w.close();
}

/// На macOS Cmd+Q из стандартного меню завершает программу без вопросов, поэтому меню своё.
fn mac_menu(app: &AppHandle) -> tauri::Result<()> {
    let quit = MenuItem::with_id(app, "quit", tr("Завершить"), true, Some("Cmd+Q"))?;
    let own = Submenu::with_items(app, TITLE, true, &[&PredefinedMenuItem::hide(app, None)?, &quit])?;
    // без этих пунктов на macOS не работают сочетания для копирования и вставки
    let edit = Submenu::with_items(
        app,
        tr("Правка"),
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&own, &edit])?)?;
    Ok(())
}
fn mac_quit(app: &AppHandle) {
    app.on_menu_event(|app, e| {
        if e.id() == "quit"
            && let Some(w) = app.get_webview_window("main")
        {
            close(w);
        }
    });
}

fn main() {
    tauri::Builder::default()
        // первым: вторая копия должна закончиться раньше, чем поднимет сервер
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .register_uri_scheme_protocol("ask", |_, request| ask_page(request.uri().path()))
        .setup(|app| {
            // пока страница не сообщила выбранный язык, берём язык системы
            let system = sys_locale::get_locale().unwrap_or_default().to_lowercase();
            lang::set(!["ru", "be", "uk", "kk"].iter().any(|x| system.starts_with(x)));
            let (url, link) = serve(app.handle().clone(), app.path().app_config_dir()?)?;
            app.manage(link);
            notify::prepare(app.handle())?;
            if cfg!(target_os = "macos") {
                mac_menu(app.handle())?;
                mac_quit(app.handle());
            }
            let origin = url.origin();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title(TITLE)
                .inner_size(1320.0, 860.0)
                .min_inner_size(420.0, 480.0)
                // значения переменных не должны попадать в подсказки автозаполнения
                .general_autofill_enabled(false)
                // без этого на Linux не работают кнопки копирования
                .enable_clipboard_access()
                .on_navigation(move |to| {
                    let own = to.origin() == origin;
                    if !own {
                        open_outside(to);
                    }
                    own
                })
                .on_page_load(|w, page| {
                    // со страницей пришёл и выбранный на ней язык
                    if cfg!(target_os = "macos")
                        && page.event() == PageLoadEvent::Finished
                        && let Err(e) = mac_menu(w.app_handle())
                    {
                        eprintln!("Не удалось обновить меню: {e}");
                    }
                })
                .on_new_window(|to, _| {
                    open_outside(&to);
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "ask" {
                if let WindowEvent::Destroyed = event {
                    window.state::<Link>().asking.store(false, Ordering::SeqCst);
                }
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event
                && !window.state::<Link>().agreed.load(Ordering::SeqCst)
                && let Some(w) = window.get_webview_window("main")
            {
                api.prevent_close();
                close(w);
            }
        })
        .run(tauri::generate_context!())
        .expect("окно программы");
}
