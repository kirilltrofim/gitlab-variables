//! Мелочи, которые в JavaScript есть из коробки.
use icu_collator::{Collator, CollatorBorrowed, options::CollatorOptions};
use serde_json::Value;
use std::{cmp::Ordering, time::SystemTime};

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// Выполняет задачи не больше чем по `n` одновременно. После первой ошибки новых не начинает.
pub async fn pool<T, E>(items: impl IntoIterator<Item = T>, n: usize, f: impl AsyncFn(T) -> Result<(), E>) -> Result<(), E> {
    use futures_util::{StreamExt, TryStreamExt, stream};
    stream::iter(items).map(Ok).try_for_each_concurrent(n, |x| f(x)).await
}

/// То же для задач, которые сами разбираются со своими ошибками.
pub async fn each<T>(items: impl IntoIterator<Item = T>, n: usize, f: impl AsyncFn(T)) {
    use futures_util::{StreamExt, stream};
    stream::iter(items).for_each_concurrent(n, |x| f(x)).await
}

thread_local! {
    static COLLATOR: CollatorBorrowed<'static> =
        Collator::try_new(icu_locale::locale!("ru").into(), CollatorOptions::default()).expect("вшитые правила сортировки");
}
/// Как `localeCompare`
pub fn compare(a: &str, b: &str) -> Ordering {
    COLLATOR.with(|c| c.compare(a, b))
}

/// Как `encodeURIComponent`
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
pub fn id(v: &Value) -> i64 {
    v["id"].as_i64().unwrap_or(0)
}
pub fn yes(v: &Value, key: &str) -> bool {
    v[key].as_bool().unwrap_or(false)
}
pub fn short(sha: &str) -> String {
    sha.chars().take(8).collect()
}

/// Как `toISOString`
pub fn iso(t: time::OffsetDateTime) -> String {
    let format = time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
    t.to_offset(time::UtcOffset::UTC).format(format).unwrap_or_default()
}

pub fn random(buf: &mut [u8]) -> crate::types::Result<()> {
    aws_lc_rs::rand::fill(buf).map_err(|_| crate::types::Error::own("Система не дала случайных чисел."))
}
