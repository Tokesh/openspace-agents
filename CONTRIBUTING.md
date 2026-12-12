# Contributing

Thanks for looking! Agent Office is small on purpose: no dependencies, no build step.

## Run it

```bash
npm run demo   # http://localhost:4777, fake news and runs
npm test
```

Every change should keep `npm test` green. If you touch movement or furniture in `public/scene.js`, also run `npm run test:long`.

## Where things live

| File | What's inside |
|---|---|
| `server.js` | HTTP API, agent runner (process groups, interactive stdin), GitHub news, read marks |
| `public/scene.js` | the pixel office: sprites, pathfinding, behaviours, lighting |
| `public/app.js` | sidebar, news, question dialog |
| `examples/agents/` | employees copied into `agents/` on first run |
| `test/` | scene simulation (`harness.js` runs `scene.js` in a VM with a fake canvas), server and runner tests |

## Good first contributions

- **English UI.** All strings are in Russian right now, inline in `public/app.js`, `public/index.html`, `public/scene.js` and server messages. Pulling them into a small dictionary with `ru` and `en` would help most.
- More example agents in `examples/agents/`.
- Launchers for Linux and Windows (like the macOS `.command` files).
- GitLab or other news sources.

## Pull requests

Keep them focused, describe what changed and how you checked it. Screenshots help for anything visual.
