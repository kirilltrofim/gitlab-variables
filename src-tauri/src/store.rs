//! Настройки программы: адрес GitLab лежит в файле, токен в хранилище паролей системы.
use futures_util::future::{FutureExt, LocalBoxFuture};
use gitlab_variables_server::{
    env::{get_env, set_env},
    gitlab::Config,
    server::Store,
    types::{Error, Result},
};
use keyring::Entry;
use std::{cell::{Cell, RefCell}, fs, io, path::PathBuf};
use tokio::task::spawn_blocking;

const SERVICE: &str = "com.gitlab-variables.desktop";

pub struct Settings {
    file: PathBuf,
    /// Адрес и токен после первого чтения. Если хранилища в системе нет, он живёт только здесь.
    secret: RefCell<Option<String>>,
    kept: Cell<Kept>,
    warn: Box<dyn Fn(&str)>,
}

/// Лежит ли в хранилище токен
#[derive(Clone, Copy, Default, PartialEq)]
enum Kept {
    No,
    Yes,
    /// Хранилище не ответило: его нет или оно заблокировано
    #[default]
    Unknown,
}

fn entry() -> keyring::Result<Entry> {
    Entry::new(SERVICE, "gitlab-token")
}

fn read_token() -> keyring::Result<Option<String>> {
    match entry().and_then(|e| e.get_password()) {
        Err(keyring::Error::NoEntry) => Ok(None),
        x => x.map(Some),
    }
}

fn delete_token() -> keyring::Result<()> {
    match entry().and_then(|e| e.delete_credential()) {
        Err(keyring::Error::NoEntry) => Ok(()),
        x => x,
    }
}

/// Токен хранится вместе с адресом: к другому GitLab он попасть не должен.
fn own_token(secret: &str, url: &str) -> String {
    secret.split_once('\n').filter(|(own, _)| *own == url).map(|(_, token)| token.to_string()).unwrap_or_default()
}

impl Settings {
    pub fn new(folder: PathBuf, warn: Box<dyn Fn(&str)>) -> Self {
        Settings { file: folder.join(".env"), secret: RefCell::default(), kept: Cell::default(), warn }
    }

    fn text(&self) -> io::Result<String> {
        match fs::read_to_string(&self.file) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
            x => x,
        }
    }

    fn write_url(&self, url: &str) -> io::Result<()> {
        let text = set_env(&self.text()?, &[("GITLAB_URL", url)]);
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder)?;
        }
        // пишем рядом и подменяем: при сбое прежний файл останется целым
        let draft = self.file.with_extension("new");
        fs::write(&draft, text)?;
        fs::rename(&draft, &self.file)
    }
}

impl Store for Settings {
    fn load(&self) -> LocalBoxFuture<'_, Result<Config>> {
        async {
            let text = self.text().map_err(|e| Error::new(500, format!("Не удалось прочитать файл .env ({e}).")))?;
            let url = get_env(&text, "GITLAB_URL");
            let known = self.secret.borrow().clone();
            let secret = match known {
                Some(secret) => secret,
                // система может спросить у человека разрешение: сервер в это время не должен стоять
                None => match spawn_blocking(read_token).await.map_err(|e| Error::own(e.to_string()))? {
                    Ok(found) => {
                        self.kept.set(if found.is_some() { Kept::Yes } else { Kept::No });
                        self.secret.borrow_mut().get_or_insert(found.unwrap_or_default()).clone()
                    }
                    // не запоминаем: «Обновить» попробует прочитать ещё раз
                    Err(e) => {
                        eprintln!("Хранилище паролей недоступно: {e}");
                        String::new()
                    }
                },
            };
            // адрес в файле могли поменять руками, поэтому сверяем каждый раз
            let token = own_token(&secret, &url);
            Ok(Config { url, token, deploy_jobs: get_env(&text, "DEPLOY_JOBS") })
        }
        .boxed_local()
    }

    fn save(&self, url: Option<String>, token: String) -> LocalBoxFuture<'_, Result<()>> {
        async move {
            if let Some(url) = url {
                self.write_url(&url).map_err(|e| Error::new(500, format!("Не удалось записать файл .env ({e}).")))?;
            }
            let text = self.text().map_err(|e| Error::new(500, format!("Не удалось прочитать файл .env ({e}).")))?;
            let secret = (!token.is_empty()).then(|| format!("{}\n{token}", get_env(&text, "GITLAB_URL")));
            let leaving = secret.is_none();
            let own = secret.clone().unwrap_or_default();
            // если новый токен не сохранился, прежний не должен вернуться после перезапуска
            let (saved, deleted) = spawn_blocking(move || {
                let saved = secret.is_some_and(|x| entry().and_then(|e| e.set_password(&x)).is_ok());
                (saved, if saved { Ok(()) } else { delete_token() })
            })
            .await
            .map_err(|e| Error::own(e.to_string()))?;
            let was = self.kept.get();
            match &deleted {
                Ok(()) => self.kept.set(if saved { Kept::Yes } else { Kept::No }),
                Err(e) if leaving && was == Kept::Yes => {
                    return Err(Error::new(500, format!("Не удалось удалить токен из хранилища паролей ({e}).")));
                }
                Err(e) => eprintln!("Хранилище паролей недоступно: {e}"),
            }
            let left = deleted.is_err() && was != Kept::No;
            if !leaving && !saved {
                let tail = if left { " Прежний токен мог остаться в хранилище." } else { "" };
                (self.warn)(&format!("Токен не удалось сохранить в хранилище паролей. При следующем запуске его придётся ввести снова.{tail}"));
            } else if leaving && left {
                (self.warn)("Хранилище паролей не отвечает. Если токен сохраняли раньше, он мог там остаться: проверьте запись gitlab-token.");
            }
            *self.secret.borrow_mut() = Some(own);
            Ok(())
        }
        .boxed_local()
    }
}

#[test]
fn token_belongs_to_its_address() {
    let secret = "https://a.test\ntoken";
    assert_eq!(own_token(secret, "https://a.test"), "token");
    assert_eq!(own_token(secret, "https://b.test"), "");
    assert_eq!(own_token("token", ""), "");
    assert_eq!(own_token("", ""), "");
}
