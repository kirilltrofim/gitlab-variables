use serde::{Deserialize, Deserializer, Serialize};

/// Переменная в том виде, в каком её видит интерфейс. У скрытой `value` пустое.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Variable {
    /// Полный путь проекта или группы
    pub e: String,
    pub key: String,
    pub value: String,
    pub env: String,
    pub mask: bool,
    pub prot: bool,
    pub hidden: bool,
    #[serde(rename = "type")]
    pub kind: VarType,
    pub raw: bool,
    pub desc: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VarType {
    EnvVar,
    File,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Kind {
    #[serde(rename = "p")]
    Project,
    #[serde(rename = "g")]
    Group,
}

/// Проект или группа. `edit: false` у групп, которые нужны только для дерева.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entity {
    pub id: String,
    pub path: String,
    pub t: Kind,
    pub gid: i64,
    pub edit: bool,
}

/// Правка из черновика: `before: null` это создание, `after: null` удаление.
#[derive(Clone, Debug, Deserialize)]
pub struct Item {
    // оба поля обязательны: забытое `after` не должно превратиться в удаление
    #[serde(deserialize_with = "Option::deserialize")]
    pub before: Option<Variable>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub after: Option<Variable>,
    /// Переменные групп, которые проект получит вместо удаляемой копии
    #[serde(default, deserialize_with = "present")]
    pub need: Option<Vec<Need>>,
}

fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<Need>>, D::Error> {
    Vec::deserialize(d).map(Some)
}

#[derive(Clone, Debug, Deserialize)]
pub struct Need {
    pub e: String,
    pub key: String,
    pub env: String,
    pub value: String,
    pub prot: bool,
    pub hidden: bool,
    #[serde(rename = "type")]
    pub kind: VarType,
    pub raw: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct ItemResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Snapshot {
    pub entities: Vec<Entity>,
    pub vars: Vec<Variable>,
    pub unread: Vec<Unread>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Unread {
    pub path: String,
    pub error: String,
}

pub fn slot(key: &str, env: &str) -> String {
    format!("{key}\n{env}")
}
impl Variable {
    pub fn slot(&self) -> String {
        slot(&self.key, &self.env)
    }
}

/// `status`: код ответа GitLab, 0 если ответа не было, `None` у собственных ошибок программы.
#[derive(Clone, Debug)]
pub struct Error {
    pub status: Option<u16>,
    pub message: String,
}
impl Error {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Error { status: Some(status), message: message.into() }
    }
    pub fn own(message: impl Into<String>) -> Self {
        Error { status: None, message: message.into() }
    }
    /// GitLab точно отказал: код от `from` до 499
    pub fn refused(&self, from: u16) -> bool {
        self.status.is_some_and(|s| (from..500).contains(&s))
    }
}
pub type Result<T, E = Error> = std::result::Result<T, E>;
