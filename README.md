# OpenSpace

A pixel-art office where every employee is one of your AI agents or scripts. Launch them with a click, answer their questions in a game-style dialog, and keep an eye on GitHub news — replies to your PRs, comments on PRs you reviewed, new issues — on the office board.

[Русская версия](README.ru.md)

![The office in demo mode](docs/screenshot.png)

- **Agents are plain files.** Each employee is `agents/<id>.md`: a Claude Code prompt (optionally with a skill) or any shell command from your machine.
- **Scripts can ask questions.** When an interactive script waits for input (`Apply? [y/N]`), a `?` appears above the employee and a dialog opens with Yes / No buttons.
- **GitHub news on the wall.** Notifications plus new issues from the repositories you pick, with read marks that sync back to GitHub.
- **No dependencies.** One Node.js file for the server and plain HTML, CSS and canvas in the browser. Nothing to install besides Node 18+.

> The interface is currently in Russian. An English UI is the most wanted contribution — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Quick start

```bash
git clone https://github.com/Tokesh/openspace-agents.git
cd openspace-agents
npm run demo     # fake news and fake runs, nothing is executed
npm start        # the real thing
```

Then open http://localhost:4777. On macOS you can also double-click `Демо.command` (demo) or `Запустить офис.command` (real mode).

On the first run the office creates `agents/` with three example employees from [`examples/agents`](examples/agents):

| Employee | Type | What it shows |
|---|---|---|
| Courier | script | runs `gh search prs --author=@me` |
| Reviewer | Claude Code | a prompt with `allowedTools: Bash(gh:*)` |
| Asker | interactive script | the question dialog |

## Agents

Create employees in the "Новый сотрудник" tab or in any editor:

```markdown
---
name: Triager
role: Sorts new issues
color: #e8a33d
type: claude            # claude = Claude Code, script = any command
skill: my-triage-skill  # optional
cwd: ~                  # working directory
allowedTools: Bash(gh:*),Read,Grep
---

Prompt text…
```

| Field | Meaning |
|---|---|
| `type: claude` | runs `claude -p "<prompt>"`. Requires [Claude Code](https://claude.com/claude-code); set `claudeCommand` in `config.json` if it's not on PATH |
| `allowedTools` | what Claude may do without asking. It runs in the background and can't ask you, so anything not allowed simply won't happen |
| `type: script` + `command` | runs any command or script |
| `interactive: true` | the script asks questions; the office passes your answers to its stdin. Without it, the script gets EOF on any question |

The office shows the exact command before each run. Logs go to `runs/`. "Archive" moves the file to `agents/_archive/` instead of deleting it.

## GitHub news

The office takes your token from the GitHub CLI if you're logged in (`gh auth login`). Otherwise create a classic token with `notifications` and `repo` scopes and put it into `config.json → githubToken` (see [`config.example.json`](config.example.json)).

Repositories to watch are managed in the news tab ("Репозитории"): paste `owner/name` or a GitHub link. The list is saved to `config.json → repos`.

## Tests

```bash
npm test            # about two minutes
npm run test:long   # the same on 20 different random "lives" of the office
```

The scene tests simulate minutes of office life in a fake canvas and check every frame: nobody walks through desks, employees don't overlap or get stuck, a working employee sits exactly at their desk. Server tests cover the API, process trees (Stop kills child processes too), interactive scripts in bash and Python, and the read-state of news.

## Security

The server listens on `127.0.0.1` only. State-changing requests require a custom header, so other websites can't launch your agents. Only commands from files in `agents/` can be run, and static files are served only from `public/`. Your `config.json`, `agents/`, `runs/` and read marks are git-ignored.

## License

[MIT](LICENSE). Fonts Pixelify Sans and Rubik are loaded from Google Fonts (OFL).
