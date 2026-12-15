<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png">
    <img src="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png" width="240" alt="WTQ Pool">
  </picture>
</p>

<h1 align="center">WTQ Pool</h1>

<p align="center"><sub>DeepSeek Harness edition · <a href="https://github.com/chengzhi-c/pi-desktop-wtq-pool">PI-Desktop edition</a></sub></p>

<p align="center"><b>Use local WorkBuddy, Trae and Qoder accounts in DeepSeek Harness and switch accounts when one becomes unavailable.</b></p>

<p align="center">
  <b>English</b> | <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#features">Features</a> ·
  <a href="#settings">Settings</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/issues">Issues</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-wtq-pool"><img src="https://img.shields.io/npm/v/dsh-wtq-pool?style=flat-square&amp;label=npm&amp;color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-wtq-pool"><img src="https://img.shields.io/npm/d18m/dsh-wtq-pool?style=flat-square&amp;label=downloads&amp;color=cb3837" alt="npm downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/chengzhi-c/dsh-wtq-pool?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/releases"><img src="https://img.shields.io/github/v/release/chengzhi-c/dsh-wtq-pool?style=flat-square&amp;label=release" alt="release"></a>
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/stargazers"><img src="https://img.shields.io/github/stars/chengzhi-c/dsh-wtq-pool?style=flat-square" alt="GitHub stars"></a>
</p>

> This project is for educational use only. Unofficial clients may trigger account restrictions. Review the risks and the relevant service terms before use.

The plugin registers providers separately by vendor and region. When an account is rate-limited, out of credits or signed out, requests switch accounts according to that source's rules.

## Install

Supports DeepSeek Harness `0.2.0`, `0.2.2`, the `0.2.3` series starting at `0.2.3-alpha.2`, and the `0.3` series starting at `0.3.0-rc.1`, including prereleases allowed by `engines.dsh`. The plugin requires Node `^22.19.0 || >=24.0.0`. The DSH `0.3` series requires Node `^24.22.3 || >=26.13.1`.

### Desktop app

On the **Plugins** page, select **Add plugin** → **Install third-party plugin**, enter `dsh-wtq-pool` and install, then enable the plugin.

### CLI

Requires the DSH CLI (`@deepseek-ai/dsh`). The CLI manages non-desktop profiles such as `web` and `tui`; the `desktop` profile is reserved by the desktop app, so install there through its plugin page.

```powershell
dsh plugin --profile web add dsh-wtq-pool
```

`web` is the DSH profile; replace it with the profile you use. Open **dsh-wtq-pool** on the **Plugins** page. After upgrading from 1.1.x to 1.2.0, provider IDs changed to `wtqpool-*`; select your models again.

## Usage

Sign in to WorkBuddy, Trae or Qoder, then select **Detect accounts again**. WorkBuddy supports multiple sign-ins. In China, sign in to Trae CN or TRAE SOLO CN. Each account appears once. Enterprise Flagship users can also use a Trae CLI sign-in to access models. Qoder and Trae support multiple saved accounts in the plugin. Saved accounts remain available when the desktop app switches accounts, and each account can be enabled, disabled, removed from the pool or restored.

WorkBuddy 5.6+ `$wbEncrypted` sign-ins need a decryption key from the local WorkBuddy installation. On Windows, only signed installations with a supported key on a fixed local drive are used; decryption is skipped when the host runs elevated. On macOS, the local app is run to read the key without signature verification; root processes on macOS and Linux also skip decryption. Use a trusted installation.

### Add an account

- **Qoder**: choose a region, select **Add account**, and authorize on the official website. Repeat for additional accounts. **Save / import** also saves the current desktop sign-in or imports JSON.
- **Trae**: select **Save / import** → **Save current sign-in**, switch accounts in Trae, and save again. JSON import is also available. Saved copies use the existing account selection and failover rules.
- When accounts are read, saved Trae/Qoder credentials expiring within five minutes renew if a usable refresh token is available. Renewal failures appear on the account card; credentials without refresh tokens remain usable until expiry.

JSON files are limited to 32 KiB in UTF-8 bytes and accept one account, an array, or `{credentials: [...]}`. Trae accepts native sign-in objects (`token`, `userId`, `account`) or plugin credentials (`accessToken`, `userId`, `edition`); SOLO accounts need `edition: "solo"` or `"solo-sg"`. International Trae renewal also needs the original sign-in's HTTPS `host` on a `trae.ai` domain.

Qoder accepts native sessions (`token`, `user.id`) or plugin credentials (`token`, `userID`, `region`). Renewal needs both `refreshToken` (or `refresh_token`) and `machineID` (also accepts `machineId` and `machine_id`). **Add account** browser authorization supplies these fields. Imported accounts must match the selected region.

**Save current sign-in** counts unique accounts and reports entries skipped for missing user IDs. Viable imported, authorized, and renewed copies are preserved; import or authorize again to replace them. If the connection check reports a damaged saved-account file, restore `source-signins/trae.json` or `qoder.json` in the plugin data directory from a backup, or move the damaged file aside and import again.

**WorkBuddy**: add an account through the official sign-in page, or import an `.info` file containing `{auth, account}`. Run this from a source checkout:

```powershell
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pluginData = Join-Path $dshHome "dsh-wtq-pool"
$accountFile = Read-Host "Sign-in file path"
node .\tools\import-signins.cjs --data $pluginData --from $accountFile
```

Optional arguments: `--region cn|global|all`, `--dry-run`, `--force`.

Files in `signins/` (WorkBuddy) and `source-signins/` (Trae/Qoder) contain usable access and refresh tokens; protect them as account passwords. Trae/Qoder **Delete** deletes only the plugin copy; the current desktop sign-in remains visible. Desktop sign-ins are saved only when requested. Deleting a plugin-managed sign-in requires a second confirmation; the desktop app's active sign-in cannot be deleted from the panel.

### Panel

**Account pool** manages sign-ins and account status. **Models** controls published models and display options. **Connection check** reports gateways, catalogues, addresses and host registration. **Growth centre** manages WorkBuddy rewards.

Automatic check-in supports domestic WorkBuddy and Trae accounts, is off by default, runs at 09:00 Beijing time and can be changed in the panel. Desktop and saved Trae accounts share the device by default. Enable per-account check-in to give each account its own stable device ID. Check-in and **Run now** may use make-up cards or lottery draws.

**Refresh now** renews plugin-managed WorkBuddy sign-ins issued at least six hours ago or expiring within five minutes; the desktop app renews sign-ins it manages.

Expand an account in the growth centre to see this month’s login status. Green marks active days and gray marks inactive days. Hover over a day to see its date. The growth centre supports streak and travel rewards, destination selection, a single lottery draw and make-up check-ins. **Run now** handles cat travel and growth rewards in one pass. Actions that spend cards, trips or lottery chances require confirmation. Feature availability varies by region.

## Features

- Sort accounts by token expiry, credit balance or name in either direction. Select a row for details, or expand and collapse the entire region at once.
- Account distribution: priority, round robin and expiring credits first. Priority starts at the selected account, proceeds downward and wraps to the top.
- Composer credits show the current account's balance. Click the balance to switch accounts.
- Each model group publishes up to 64 models; catalogues refresh on demand and gateways return SSE `chat.completion.chunk` responses.

### Failover and recovery

| Condition | Handling |
| --- | --- |
| Invalid request or Trae/Qoder model missing from the catalogue | Return 400 or 404 without sending a chat request |
| WorkBuddy rate limit, upstream 5xx or host unavailable | Try the next account; rate limits follow the upstream wait time or configured cooldown |
| WorkBuddy exhausted credits | Hold the account for up to six hours; a positive balance or manual cooldown reset releases the hold |
| WorkBuddy expired sign-in | Hold the account for up to six hours; successful refresh, a new sign-in or manual cooldown reset releases the hold |
| WorkBuddy plan excludes a model (11158) | Disable that model on the account for 24 hours; return 400 if no account supports it |
| Trae/Qoder authentication failure, rate limit, exhausted credits or empty response | Try the next sign-in and lower its priority for the cooldown; a sole sign-in is still used |
| Trae/Qoder upstream 5xx | Return the upstream failure |

Trae/Qoder cooldowns default to 60 seconds and can be set up to 24 hours. WorkBuddy refreshes once after an expired sign-in; domestic error 11128 retries once for the channel check without holding the account.

## Settings

Edit settings on the plugin page or DSH settings page: source switches, WorkBuddy distribution, cooldowns, automatic check-in and composer credits. Complete definitions and defaults are in the [settings source](https://github.com/chengzhi-c/dsh-wtq-pool/blob/main/src/index.ts).

## Ports

| Source | Domestic | International |
| --- | ---: | ---: |
| WorkBuddy | `42831` | `42841` |
| Trae | `42851` | `42861` |
| Qoder | `42871` | `42881` |

If a preferred port is occupied, the gateway uses an ephemeral port and runtime registration and the panel report the actual address; if a port is taken after reservation but before listening, that model group is not published. The PI-Desktop edition uses a separate range starting at `41831`; the editions keep settings and credentials separately, and sharing a credential can let refresh-token rotation invalidate an older copy in another edition or the desktop app.

## Privacy and data

The plugin sends conversation content to the selected vendor and does not save local chat history. Requests also carry the selected vendor's account and device identifiers (account uid, machine id, device id), as the vendor's own desktop client does. On macOS, reading a Qoder sign-in accesses the login Keychain and may prompt for access.

Gateways listen only on `127.0.0.1`, but local processes and OS users can still call them and spend account quota. Sign-in files and token archives have no additional encryption and rely on OS file permissions; restrict the plugin data directory ACL on Windows.

The data directory is `~/.dsh/dsh-wtq-pool/`, or `$DSH_HOME/dsh-wtq-pool/` when `DSH_HOME` is set. `signins/`, `source-signins/` and `credentials-archive.json` contain usable sign-in tokens; filenames may include billing identity. Archives remain for 30 days after the later recorded access or refresh expiry; records without an expiry are cleared when deleted.

WorkBuddy panel **Delete** removes a plugin-owned sign-in and its archive entry and prevents an old desktop snapshot from rejoining; **Remove** only excludes it from distribution. External links open on click; sign-in pages and token requests use only these vendor hosts:

- WorkBuddy: `copilot.tencent.com`, `www.codebuddy.cn`, `www.codebuddy.ai`, `www.workbuddy.ai`
- Trae: renewal uses the credential’s HTTPS `trae.cn` / `trae.com.cn` / `trae.ai` domain or subdomain; chat and usage use `api.trae.cn`, `solo.trae.cn`, `trae-api-cn.mchost.guru`, `coresg-normal.trae.ai`, `growsg-normal.trae.ai`
- Qoder: browser authorization uses `qoder.cn` / `qoder.com`; token and model requests use `gateway.qoder.com.cn`, `openapi.qoder.com.cn`, `api3.qoder.sh`, `openapi.qoder.sh`

## Preview

![Account pool](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-pool.png)

![Growth centre](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-growth.png)

The [live preview](https://chengzhi-c.github.io/dsh-wtq-pool/) runs the actual panel code with demo data.

## Development

```sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run typecheck:client
pnpm test
```

`src/` contains plugin logic, `renderer/` the plain JavaScript panel and `lib/` the `tsdown` build shipped in the package. Rebuild `lib/` after changing `src/`. `typecheck` checks the plugin sources; `typecheck:client` checks the client code. Tests use Node's built-in runner and run offline.

## Credits

| Project | Reference |
| --- | --- |
| [XDTrees/dsh-xdpool](https://github.com/XDTrees/dsh-xdpool) | WorkBuddy pool and porting base |
| [corrinehu/dsh-workbuddy-connect](https://github.com/corrinehu/dsh-workbuddy-connect) | Loopback endpoint security model |
| [dingminhua/dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) | WorkBuddy API and error classification |
| [dingminhua/dsh-connect-trae](https://github.com/dingminhua/dsh-connect-trae) | Trae protocol |
| [eghrhegpe/dsh-connect-qoder](https://github.com/eghrhegpe/dsh-connect-qoder) | Qoder protocol |
| [ardeyouxipianyi/workbuddy2api-hub](https://github.com/ardeyouxipianyi/workbuddy2api-hub) | Growth centre, account retention and international activity reports |

Copyright and license notices for ported code shipped with the plugin are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Other projects are listed as references.

## License

This project is licensed under MIT; see [LICENSE](./LICENSE). Third-party notices for ported code shipped with the plugin are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
