<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="">

# GitLab Variables

**Every CI/CD variable of every GitLab project, in one table.**

Find it, fix it everywhere at once, then redeploy only the services it affects. A small portable desktop app: no server, no installation.

[![Release](https://img.shields.io/github/v/release/kirilltrofim/gitlab-variables)](https://github.com/kirilltrofim/gitlab-variables/releases/latest)
[![CI](https://github.com/kirilltrofim/gitlab-variables/actions/workflows/ci.yml/badge.svg)](https://github.com/kirilltrofim/gitlab-variables/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[**Windows**](https://github.com/kirilltrofim/gitlab-variables/releases/latest/download/gitlab-variables-windows-x64.exe) · [**Linux**](https://github.com/kirilltrofim/gitlab-variables/releases/latest/download/gitlab-variables-linux-x64.AppImage) · [**macOS**](https://github.com/kirilltrofim/gitlab-variables/releases/latest/download/gitlab-variables-macos.dmg) (added a little later than the others)

English · [Русский](README.ru.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/variables-dark.png">
  <img src=".github/images/variables-light.png" alt="A table of CI/CD variables with one key opened: nine places, two different values">
</picture>

The interface is in English and Russian. It follows your system language, and one button switches it.

## Why

GitLab shows variables one project at a time. If `DATABASE_URL` lives in twenty projects, changing it means opening twenty settings pages, and you still can't tell where an old value was left behind.

GitLab Variables puts them all side by side. You see where a key is set, which values differ, and what will change before anything is sent to GitLab.

## Features

### Edit many places at once

- One table for all projects and groups you maintain, with a column for each environment.
- Places that hold the same value get the same letter, so the odd one out is easy to spot.
- Changes collect in a draft. You review them, then apply. Nothing reaches GitLab before that.
- Add, rename, copy or delete a variable across projects, and undo any step of the draft.

### See what needs attention

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/home-dark.png">
  <img src=".github/images/home-light.png" alt="Home screen: failed builds, branches waiting for deploy, and service status">
</picture>

Failed builds, branches waiting for a deploy and the status of each service, on one screen.

### Deploy without opening pipelines

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/deploy-dark.png">
  <img src=".github/images/deploy-light.png" alt="Deploy screen: services in rows, master, develop and the latest feature branch in columns">
</picture>

- Run deploy jobs for many services together, or rebuild a branch from its latest commit.
- After you change a variable, one button selects the services that now receive a different value.
- The desktop app sends a system notification when a deploy or build you started has finished.

### Generate secrets on your computer

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/generator-dark.png">
  <img src=".github/images/generator-light.png" alt="Generator screen with password options and five generated values">
</picture>

Passwords, tokens, SSH and PEM keys, PFX certificates, UUID, ULID and more. Nothing leaves your computer until you save the value to a variable.

### And also

- **Find in code:** search the projects that receive a variable to see where it is used.
- **Same values:** find one secret stored under different names.
- **Keyboard first:** press `?` for the full list of shortcuts.
- **Light and dark themes.**

## Get started

1. Download the file for your system from [Releases](https://github.com/kirilltrofim/gitlab-variables/releases/latest).
2. In GitLab, create a personal access token with the `api` scope. For a fine-grained token, see [the permissions it needs](#fine-grained-token-permissions).
3. Open the app and enter your GitLab address and the token.

GitLab.com and self-managed GitLab both work. You see projects where you are a Maintainer and groups where you are an Owner.

### First launch

The files are not code-signed, so your system may warn you.

- **Windows:** in the SmartScreen window, choose **More info**, then **Run anyway**. The app needs WebView2, which Windows 11 already has.
- **Linux:** run `chmod +x gitlab-variables-linux-x64.AppImage`, then open the file. Ubuntu 22.04 or newer.
- **macOS:** drag the app to Applications and try to open it once. Then go to **System Settings → Privacy & Security** and choose **Open Anyway**. This build is made and tested automatically, but its window has not been checked by hand yet.

To check a download, compare it with `SHA256SUMS.txt` in the same release.

## Security

- The app talks only to the GitLab address you enter. It has no server of its own and collects no statistics.
- The desktop app keeps the token in the system password store: Windows Credential Manager, macOS Keychain or the Secret Service on Linux. If there is no store, you enter the token at each start.
- The local page is available only from your computer.
- Hidden variables stay hidden: GitLab never returns their values.
- Don't shut the computer down while changes are being applied. The app closes without asking, and a variable's value may be lost.

<details>
<summary><b id="fine-grained-token-permissions">Fine-grained token permissions</b></summary>

Access: `All groups and projects I have access to`.

| Tab | Resource | Rights | Needed for |
| --- | --- | --- | --- |
| Group and project | CI/CD, Variable | Create, Read, Update, Delete | Variables |
| Group and project | Pipeline, Job | Read pipelines; read, run and retry jobs | Deploy |
| Group and project | Pipeline, Branch | Create pipelines; read branches | Rebuild |
| Group and project | Global Search | Use | Find in code |
| User | Project, Group | Read | Always |

</details>

## Run with Node.js

You can also run it in a browser. This needs Node.js 24 or newer:

```sh
npm install
npm start
```

Open the link printed in the terminal: it carries a key made for this run, so other programs and users on the computer cannot open the page. In this mode the token is stored as plain text in `.env`, which Git ignores.

### Deploy jobs with other names

A deploy job is one with `deploy` in its name or stage. If yours are named differently, add a regular expression to `.env`: `DEPLOY_JOBS=^(release|rollout-prod)$`. The desktop app reads the same line from `.env` in its settings folder: `%APPDATA%\com.gitlab-variables.desktop` on Windows, `~/.config/com.gitlab-variables.desktop` on Linux, `~/Library/Application Support/com.gitlab-variables.desktop` on macOS.

To look around without GitLab, run `npm run demo` and open http://127.0.0.1:4181. All the data there is made up.

## Development

| Command | What it does |
| --- | --- |
| `npm test`, `npm run check` | Tests and type checks |
| `npm run test:rust` | The same tests against the Rust server, plus a comparison of both servers |
| `npm run app` | Builds the desktop app. Needs [Rust](https://rustup.rs) |

The page in `web/` is shared. The server exists twice, in `server/` for Node.js and in `src-tauri/server` for the app, so a change in one needs the same change in the other.

To release a version, raise `version` in `src-tauri/Cargo.toml` and push a matching tag such as `v0.1.1`. GitHub Actions tests it, builds the files for Windows and Linux and publishes them. The macOS file is added to the same release as soon as GitHub has a free Mac. If it is still missing after five hours, press **Re-run failed jobs** in the Release run.

## License

[MIT](LICENSE). The layout and design tokens are based on Infisical and Cipher, also MIT; the notice is in `web/app.css`.

This is an unofficial project. It is not affiliated with GitLab Inc.
