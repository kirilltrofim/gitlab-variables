# Кеш и временные файлы Rust на диске проекта: source src-tauri/env.sh
root=$(cygpath -m "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)")/target
export CARGO_HOME=$root/cargo-home TMP=$root/tmp TEMP=$root/tmp npm_config_cache=$root/npm-cache
mkdir -p "$CARGO_HOME" "$TMP"
