//! Язык сообщений, которые программа показывает сама. Страница переводит свои тексты без нас.
use std::sync::{
    LazyLock,
    atomic::{AtomicBool, Ordering},
};

static ENGLISH: AtomicBool = AtomicBool::new(false);
type Pair = (String, String);
/// Тот же список, что у страницы: он записан как обычный JSON
static MESSAGES: LazyLock<Vec<Pair>> = LazyLock::new(|| {
    let file = include_str!("../../../web/messages.js");
    let from = file.find("MESSAGES = ").expect("начало списка") + "MESSAGES = ".len();
    let to = from + file[from..].find("\n];").expect("конец списка") + 2;
    serde_json::from_str(&file[from..to]).expect("список сообщений")
});

pub fn set(english: bool) {
    ENGLISH.store(english, Ordering::Relaxed);
}
pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}
/// Текст на выбранном языке
pub fn tr(text: &str) -> String {
    if english() { translate(text) } else { text.into() }
}

/// Куски текста на месте `{}`, если шаблон подошёл
fn holes<'a>(text: &'a str, ru: &str) -> Option<Vec<&'a str>> {
    let ru: Vec<&str> = ru.split("{}").collect();
    let [first, middle @ .., last] = &ru[..] else { return (text == ru[0]).then(Vec::new) };
    let mut rest = text.strip_prefix(first)?.strip_suffix(last)?;
    let mut found = vec![];
    for x in middle {
        let (hole, tail) = rest.split_once(x)?;
        found.push(hole);
        rest = tail;
    }
    found.push(rest);
    Some(found)
}
pub fn translate(text: &str) -> String {
    if !text.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c) || c == 'ё' || c == 'Ё') {
        return text.into();
    }
    for (ru, en) in MESSAGES.iter() {
        if let Some(found) = holes(text, ru) {
            let mut found = found.into_iter();
            return en.split("{}").map(|x| x.to_string() + &found.next().map(translate).unwrap_or_default()).collect();
        }
    }
    text.into()
}

#[cfg(test)]
mod tests {
    use super::translate;

    /// Главное, чтобы список страницы читался и отсюда, а шаблоны работали так же
    #[test]
    fn translates_like_the_page() {
        for (ru, en) in [
            ("Деплой прошёл", "Deploy finished"),
            ("acme/api, main: deploy-prod", "acme/api, main: deploy-prod"),
            ("acme/api, main. Задеплоено: deploy-dev", "acme/api, main. Deployed: deploy-dev"),
            ("acme/api, main: deploy-prod. GitLab не отвечает, проверьте деплой там.", "acme/api, main: deploy-prod. GitLab does not respond, check the deploy there."),
            ("Успешно: 2, неудачно: 2. acme/api, main. deploy-prod: деплой упал", "Succeeded: 2, failed: 2. acme/api, main. deploy-prod: deploy failed"),
            ("Неизвестный текст", "Неизвестный текст"),
        ] {
            assert_eq!(translate(ru), en);
        }
    }
}
