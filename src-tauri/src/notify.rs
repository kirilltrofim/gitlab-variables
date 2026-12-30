//! Уведомления системы о том, чем закончились деплой и сборка.
use tauri::AppHandle;

#[cfg(windows)]
const APP: &str = "com.gitlab-variables.desktop";

/// Windows показывает уведомления только известных ей программ. Установщика нет, поэтому называемся сами.
#[cfg(windows)]
pub fn prepare(_: &AppHandle) -> tauri::Result<()> {
    let named = windows_registry::CURRENT_USER
        .create(format!(r"Software\Classes\AppUserModelId\{APP}"))
        .and_then(|key| key.set_string("DisplayName", crate::TITLE));
    if let Err(e) = named {
        eprintln!("Уведомлений не будет: {e}");
    }
    Ok(())
}

#[cfg(windows)]
pub fn send(app: &AppHandle, title: &str, text: &str) {
    use tauri_winrt_notification::Toast;
    let own = app.clone();
    let toast = Toast::new(APP).title(title).text1(text).on_activated(move |_| {
        crate::show(&own);
        Ok(())
    });
    if let Err(e) = toast.show() {
        eprintln!("Не удалось показать уведомление: {e}");
    }
}

#[cfg(not(windows))]
pub fn prepare(app: &AppHandle) -> tauri::Result<()> {
    app.plugin(tauri_plugin_notification::init())
}

#[cfg(not(windows))]
pub fn send(app: &AppHandle, title: &str, text: &str) {
    use tauri_plugin_notification::NotificationExt;
    // на Linux текст читается как разметка, а имена задач и веток приходят из GitLab
    let text = if cfg!(target_os = "linux") {
        text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    } else {
        text.into()
    };
    if let Err(e) = app.notification().builder().title(title).body(text).show() {
        eprintln!("Не удалось показать уведомление: {e}");
    }
}
