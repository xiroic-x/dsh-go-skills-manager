# dsh-go-skills-manager

[中文](./README.md) | **English**

A skills manager for dsh-go (the DSH mobile app), adapted and trimmed from the open-source [skills-manager](https://github.com/shenysun/skills-manager) (MIT). For the full upstream documentation — architecture, ADRs, the complete CLI reference and the Dashboard — see the **[official upstream README](https://github.com/shenysun/skills-manager#readme)**.

The plugin is submitted to the [dsh-go-market](https://github.com/ccch1mneyyy/dsh-go-market) catalog. It works out of the box: **toggle skills globally, pin them to a single workspace, update and run health checks right from the panel**, or just ask the agent in chat ("install a skill", "update my skills") and the bundled skills-manager skill takes over.

## Install

Pick any of the three:

**Option 1 — plugin market (recommended):** search `dsh-go-skills-manager` in the dsh-go app's plugin market and install. The market pins exact versions and carries integrity info.

**Option 2 — CLI via npm:**

```sh
dsh plugin --profile web add dsh-go-skills-manager
```

Pin a version:

```sh
dsh plugin --profile web add dsh-go-skills-manager@1.0.5
```

**Option 3 — install from source (no npm):**

```sh
git clone https://github.com/xiroic-x/dsh-go-skills-manager.git
cd dsh-go-skills-manager
npm install --omit=dev
dsh plugin --profile web add .
```

npm page: <https://www.npmjs.com/package/dsh-go-skills-manager> — issues: <https://github.com/xiroic-x/dsh-go-skills-manager/issues>.

After installing, **restart the engine once** (the "Engine" page in the app) for the panel to appear; find it under "All features" / the conversation "Plugins" tab → "Skills".

## How it works

```
~/.skills-manager/          ← hub: the single content authority (skills/ + registry.yaml)
        │ distribute
        ├─ global:  ~/.dsh/skills/<skill>        (symlink, one copy in the hub)
        └─ project: <workspace>/.dsh/skills/<skill> (copy; /sdcard has no symlinks)
```

- **Global toggle** = user-level distribute / undistribute (symlink attach/detach; the DSH engine watcher picks it up, no restart needed)
- **Workspace pinning** = project-level distribution, effective only in that workspace (the engine natively scans `<workspace>/.dsh/skills`)
- **Update anchoring** = the tree SHA of the skill's own upstream subdirectory; unrelated upstream commits never trigger a download
- **Bundled CLI** = a trimmed skills-manager shipped with the plugin (~0.5 MB), single-shot processes, zero daemons

## Panel entry

- "All features" / the conversation "Plugins" tab / the plugin's own entry → "Skills manager"
- Tap a skill row = global on/off; multi-select to pin to the current workspace; "Doctor" and "Update all"

## GitHub proxy (optional)

If git access to GitHub is slow or blocked, enter an acceleration proxy in the "Proxy" box at the bottom of the panel — any prefix-style proxy such as `https://your-proxy.example` (compatible with common CF-GitHub-Proxy / ghproxy implementations). Install/update rewrites to `<proxy>/https://github.com/...`; submit empty to go direct again. The setting is stored in the hub (`~/.skills-manager/.skills/gh-proxy.txt`), only affects github.com URLs, and the `SKILLS_GH_PROXY` env var works from a terminal too.

## CLI (bundled, usable from a terminal)

```sh
node cli/dist/cli.js add <owner/repo> -s <subpath> -y   # install (with security scan)
node cli/dist/cli.js update                             # update (SHA-anchored)
node cli/dist/cli.js list                               # installed skills (JSON)
node cli/dist/cli.js doctor                             # health checks
node cli/dist/cli.js distribute --to project --project <workspace> -a dsh-go -s <skill>
```

For every command and the design documents (ADRs), see the [official upstream README](https://github.com/shenysun/skills-manager#readme).

## Growth-proof design (stays clean the more you use it)

`cli/gc.sh` runs asynchronously after every operation (self-throttled to once per 24h, millisecond checks):

| Item | Limit |
|---|---|
| distribute backups | expire after 7 days |
| activity / distributions logs | tail-truncated at 256 KiB |
| detection log | truncated at 128 KiB |
| V8 compile cache | rebuilt above 4 MiB |

## Rebuild from source

`src/` contains the trimmed upstream sources (dashboard, sync, preset/categories, backup, archive, adopt, migrate-*, trigger, audit commands and 7 runtime dependencies removed; the CLI runtime needs only commander + yaml). Build on a native Linux filesystem — the fuse-mounted /sdcard cannot install build dependencies:

```sh
scripts/build.sh   # installs typescript, compiles, copies the catalog snapshot, strips sourceMaps
```

## License & credits

MIT — see [LICENSE](./LICENSE): upstream © [shenysun](https://github.com/shenysun/skills-manager), dsh-go adaptation © [xiroic-x](https://github.com/xiroic-x).

<!-- Upstream official README reference: https://github.com/shenysun/skills-manager#readme -->
