//! Файл настроек в формате `.env`

/// Меняет строки `.env`, не трогая остальные и комментарии.
pub fn set_env(text: &str, values: &[(&str, &str)]) -> String {
    let mut lines: Vec<String> = text.split_inclusive('\n').map(String::from).collect();
    for (key, value) in values {
        let mut found = false;
        for line in &mut lines {
            if name(line) == Some(key) {
                let end = &line[line.trim_end_matches(['\r', '\n']).len()..];
                *line = format!("{key}={value}{end}");
                found = true;
            }
        }
        if !found {
            if let Some(last) = lines.last_mut().filter(|l| !l.ends_with('\n')) {
                last.push('\n');
            }
            lines.push(format!("{key}={value}\n"));
        }
    }
    lines.concat()
}

fn name(line: &str) -> Option<&str> {
    let (name, _) = line.split_once('=')?;
    let name = name.trim_matches([' ', '\t']);
    let bare = name.strip_prefix("export").filter(|n| n.starts_with([' ', '\t'])).map(|n| n.trim_start_matches([' ', '\t']));
    Some(bare.unwrap_or(name)).filter(|n| !n.is_empty() && !n.starts_with('#'))
}

/// Значение из `.env`. Побеждает последняя строка с этим именем.
pub fn get_env(text: &str, key: &str) -> String {
    let Some(line) = text.lines().rfind(|l| name(l) == Some(key)) else { return String::new() };
    let value = line.split_once('=').map_or("", |(_, v)| v).trim();
    for quote in ['"', '\'', '`'] {
        if let Some((inside, _)) = value.strip_prefix(quote).and_then(|v| v.split_once(quote)) {
            return inside.trim().into();
        }
    }
    value.split('#').next().unwrap_or("").trim().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_like_node() {
        let text = "# A=0\r\nA=1\nexport  B = \"x # y\" # z\nC='q'\nD=plain # c\nE=\nA=2\nF=^(a|b)$\n";
        let got = ["A", "B", "C", "D", "E", "F", "G"].map(|k| get_env(text, k));
        assert_eq!(got, ["2", "x # y", "q", "plain", "", "^(a|b)$", ""]);
    }
}
