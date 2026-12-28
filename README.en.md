<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png">
    <img src="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png" width="240" alt="WTQ Pool">
  </picture>
</p>

<h1 align="center">WTQ Pool</h1>

<p align="center"><sub>DeepSeek Harness edition · <a href="https://github.com/chengzhi-c/pi-desktop-wtq-pool">PI-Desktop edition</a></sub></p>

<p align="center"><b>Use WorkBuddy, Trae and Qoder accounts and Doubao Work models in DeepSeek Harness.</b></p>

<p align="center">
  <b>English</b> | <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#doubao-work">Doubao Work</a> ·
  <a href="#features">Features</a> ·
  <a href="#settings">Settings</a> ·
  <a href="#preview">Preview</a> ·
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

WTQ Pool groups models by source and region. WorkBuddy, Trae, Qoder and Doubao Work can select accounts according to their usage mode, or use a specified account.

## Install

Supports DeepSeek Harness `0.2.0`, `0.2.2`, the `0.2.3` series starting at `0.2.3-alpha.2`, the `0.3` series starting at `0.3.0-rc.1`, and the `0.4` series starting at `0.4.0-rc.1`. The plugin itself requires Node `^22.19.0 || >=24.0.0`.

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

Open the WTQ Pool card on **Plugins** or choose **Configure** beside the plugin. Select a source, then a tab. WorkBuddy, Trae and Qoder each have separate China and Global switches. Use Left, Right, Home or End to move between tabs and Enter or Space to open one.

- **Pool** lets you choose an account, set its usage mode and inspect credits and expiry dates. Expand a WorkBuddy credit balance to set a reserve. Enter `0` to clear it. Under **Refresh sign-ins**, **Refresh now** renews plugin-managed WorkBuddy sign-ins issued at least six hours ago or expiring within five minutes. Desktop apps renew their own sign-ins.
- **Models** has separate searches for the catalogue and selected models. The header checkbox changes only the filtered rows. Use **Fetch list** for WorkBuddy or **Refresh models** for Doubao Work. Under **Advanced**, edit display aliases, context windows, output budgets, thinking levels and image input. Keep at least one model enabled. If another window changes the same setting, the panel keeps your draft and reports a conflict. **Discard changes** loads the saved values.
- **Connection check** runs on first entry. It reports accounts, models, listening and published gateway addresses, and host registration. Run it again after changing settings, expand **Details** or copy the report.
- **Growth centre** is available under WorkBuddy. **Read state** refreshes rewards. Expand an account to view streak tiers and the monthly calendar. Green marks active days and gray marks inactive days. Claim streak rewards or use a make-up card on a missed day. Domestic accounts can also choose a destination, dispatch a trip, claim travel credits and draw a prize. **Run now** handles travel and growth rewards in one pass.

### Daily check-in and rewards

Domestic WorkBuddy, domestic Trae desktop and saved accounts, and Doubao Work support individual check-in. **Check in every account** collects daily rewards for the current source only. Trae allows one claim per device each day. **Per-account check-in** gives each account a stable device ID of its own.

Scheduled check-in is off by default. The default time is 09:00 Beijing time. To set multiple hours, enter a list such as `9,21` and save it beside the time field. Scheduled runs include daily check-in and domestic WorkBuddy growth rewards. With domestic WorkBuddy enabled, **Run now** also handles international WorkBuddy growth rewards. **Recent results** lists claims, skips and failures by source. The panel asks for confirmation when you enable the schedule, start a full run or spend a card, trip or draw.

## Doubao Work

Click **Add account** and sign in on the official page with a QR code or verification code. Adding an account and daily check-in require a Chromium browser such as Chrome or Edge on this computer. Set `DOUBAO_BROWSER_PATH` to choose a browser. The plugin verifies the account and encrypts the saved sign-in. Expand the account card to see usage limits and today’s check-in reward. Expand the balance for credit categories and expiry dates. **Refresh credits** updates the figures. Click **Check in** to claim it or **Recheck** to verify a pending claim. **Check in every account** beside the source heading claims the reward for every account. Existing accounts can still use the models they already support, chat, and credit queries while the browser is temporarily unavailable.

Doubao Work supports dialogue and work-task models and Harness tool calls. Under **Models**, click **Refresh models**, select the models you want and save. Each account has its own settings. Under **Advanced**, set an alias and default thinking level, override image input and adjust the context window and output budget independently; image support is detected from the model catalog by default. Work-task models use Doubao's work-task protocol for multi-step work. Harness tools run local file and command operations on the user's computer. With tools enabled, reasoning can stream as it arrives. The plugin checks tool calls in the initial reply before displaying the text. If it asks the model to correct a call, only the revised reply text is shown. Harness receives validated calls for execution. Switching between dialogue and task modes starts a new Doubao conversation with the current context. Settings for models that are temporarily offline are restored when they return. The budget is a length hint and replies may exceed it. The Models page edits the selected account’s settings and shows that account in the heading.

Under **Use credits from**, choose one Doubao Work account or select **Automatic (follow account usage)** to distribute requests through the account pool using the source’s configured distribution. Automatic mode publishes the union of models enabled on each account, and each request uses the target account’s own model settings. A conversation stays with its original account. After switching accounts, start a new conversation or switch back to resume an earlier one.

## Features

- Sort accounts by credit balance or name. WorkBuddy, Trae and Qoder also support sorting by token expiry. Select a row for details, or expand and collapse all accounts at once.
- Under **Account usage**, choose **Priority**, **Round-robin** or **Expiring credits first**. Priority starts at the selected account, proceeds down the list and wraps to the top.
- For WorkBuddy, Trae, Qoder and Doubao Work, click the credit balance in the composer to switch accounts. With multiple Doubao accounts, the balance previews the account for a new chat. Choose **Enable & switch** to enable the selected model on another account, or **Auto-select** to resume pool routing.
- Doubao Work publishes dialogue and work-task models from the account catalogue. Each model uses its listed request mode.
- WorkBuddy, Trae and Qoder publish up to 64 models per group and stream replies over SSE. Doubao Work lists models enabled for the selected account, or the union of enabled models in automatic account-pool mode.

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

All four sources and **Composer credits** are on by default. Account usage defaults to **Priority** and the rate-limit cooldown defaults to 60 seconds. Toggle sources and composer credits in **Pool**. Adjust the cooldown in DSH settings. See the [settings source](https://github.com/chengzhi-c/dsh-wtq-pool/blob/main/src/index.ts) for the complete list and defaults.

## Ports

| Source | Domestic | International |
| --- | ---: | ---: |
| WorkBuddy | `42831` | `42841` |
| Trae | `42851` | `42861` |
| Qoder | `42871` | `42881` |

If a preferred port is occupied, the gateway uses an ephemeral port and runtime registration and the panel report the actual address; if a port is taken after reservation but before listening, that model group is not published. The PI-Desktop edition uses a separate range starting at `41831`; the editions keep settings and credentials separately, and sharing a credential can let refresh-token rotation invalidate an older copy in another edition or the desktop app.

## Privacy and data

The plugin sends conversation content to the selected vendor. Direct requests from the Doubao Work adapter include the Harness application name and version in the User-Agent header.

Doubao Work exposes only allowlisted local Harness tools declared with a unique name for the current turn. When tools are enabled, their names, descriptions, parameter JSON Schemas, and annotations inside them such as defaults, examples, and comments are sent to `www.doubao.com` so the model can select and populate tools. Do not place credentials or unrelated internal information in those fields.

Doubao Work stores conversation links locally in `doubao-work/conversations/conversation-bindings.json` to resume Harness conversations on Doubao Work. It does not store message bodies. The file contains local Harness session IDs, account IDs, the Doubao user ID, cloud conversation/section/local-conversation IDs, message indexes, and HMAC-SHA256 digests of context messages, tool definitions and system signatures keyed by the current account’s `sessionid` or `sessionid_ss` cookie. The plain JSON file relies on local permissions for the plugin data directory. DSH handles host-session deletion without a plugin callback, so the local ownership marker persists. Deleting an account clears the saved sign-in, model settings, cloud conversation identifiers and context digests. Existing bindings retain only the local Harness session ID and account ID. To delete cloud conversations, use the Doubao client or website.

Requests also carry the selected vendor's account and device identifiers (account uid, machine id, device id). Doubao task requests also include the computer name and the absolute path of a temporary workspace, which may contain the system username. Doubao Work model, chat, credit and check-in requests use the saved browser session at `www.doubao.com`. Its official sign-in page uses `accounts.doubao.com` and `www.doubao.com`. Generation stops on `710022004`. Check the official Doubao site for verification prompts. Account, model catalog and credit queries can retry once through a temporary official page. That browser profile is deleted after the request. Check-in runs in a separate Chromium profile. Set `DOUBAO_BROWSER_PATH` to use a specific browser. Image bytes use Doubao's temporary STS credentials and are sent only to hosts under `byteimg.com`, `bytedance.com`, `bytedancevod.com`, `bytecdn.cn`, `volces.com`, or `doubao.com`. On macOS, reading a Qoder sign-in accesses the login Keychain and may prompt for access.

Gateways listen only on `127.0.0.1`, but local processes and OS users can still call them and spend account quota. WorkBuddy, Trae and Qoder sign-in files and token archives have no additional encryption and rely on OS file permissions; restrict the plugin data directory ACL on Windows. Doubao Work sessions are stored in `doubao-work/state.json`, protected with current-user DPAPI on Windows and AES-256-GCM with a local key file on other systems. Protect the whole plugin data directory.

The data directory is `~/.dsh/dsh-wtq-pool/`, or `$DSH_HOME/dsh-wtq-pool/` when `DSH_HOME` is set. `signins/`, `source-signins/` and `credentials-archive.json` contain usable sign-in tokens; filenames may include billing identity. Archives remain for 30 days after the later recorded access or refresh expiry; records without an expiry are cleared when deleted.

WorkBuddy panel **Delete** removes a plugin-owned sign-in and its archive entry and prevents an old desktop snapshot from rejoining; **Remove** only excludes it from distribution. External links open on click; sign-in pages and token requests use only these vendor hosts:

- WorkBuddy: `copilot.tencent.com`, `www.codebuddy.cn`, `www.codebuddy.ai`, `www.workbuddy.ai`
- Trae: renewal uses the credential’s HTTPS `trae.cn` / `trae.com.cn` / `trae.ai` domain or subdomain; chat and usage use `api.trae.cn`, `solo.trae.cn`, `trae-api-cn.mchost.guru`, `coresg-normal.trae.ai`, `growsg-normal.trae.ai`
- Qoder: browser authorization uses `qoder.cn` / `qoder.com`; token and model requests use `gateway.qoder.com.cn`, `openapi.qoder.com.cn`, `api3.qoder.sh`, `openapi.qoder.sh`
- Doubao Work: official sign-in uses `accounts.doubao.com` and `www.doubao.com`; model, chat, credit, check-in and image metadata requests use `www.doubao.com`; image bytes are uploaded only to `byteimg.com`, `bytedance.com`, `bytedancevod.com`, `bytecdn.cn`, `volces.com` or `doubao.com`

## Preview

[Light preview](https://chengzhi-c.github.io/dsh-wtq-pool/?lang=en) · [Dark preview](https://chengzhi-c.github.io/dsh-wtq-pool/?lang=en&theme=dark)

The preview loads the actual panel with sample accounts, credits, check-ins, model settings and connection reports. Reload to reset. Use the installed plugin for sign-in, file imports and account switching from the composer. To preview locally, run `node docs/serve.cjs` at the repository root and open the [local preview](http://127.0.0.1:8124/?lang=en).

![WorkBuddy account pool](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-pool.png)

![WorkBuddy growth centre](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-growth.png)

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

## License

This project is licensed under MIT; see [LICENSE](./LICENSE).
