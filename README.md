<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png">
    <img src="https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/logo.png" width="240" alt="WTQ Pool">
  </picture>
</p>

<h1 align="center">WTQ Pool</h1>

<p align="center"><sub>DeepSeek Harness 版 · <a href="https://github.com/chengzhi-c/pi-desktop-wtq-pool">PI-Desktop 版</a></sub></p>

<p align="center"><b>在 DeepSeek Harness 中使用 WorkBuddy、Trae、Qoder 账号和豆包工作模型。</b></p>

<p align="center">
  <a href="README.en.md">English</a> | <b>简体中文</b>
</p>

<p align="center">
  <a href="#安装">安装</a> ·
  <a href="#使用">使用</a> ·
  <a href="#豆包工作">豆包工作</a> ·
  <a href="#功能">功能</a> ·
  <a href="#设置">设置</a> ·
  <a href="#预览">预览</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/issues">问题反馈</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-wtq-pool"><img src="https://img.shields.io/npm/v/dsh-wtq-pool?style=flat-square&amp;label=npm&amp;color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-wtq-pool"><img src="https://img.shields.io/npm/d18m/dsh-wtq-pool?style=flat-square&amp;label=downloads&amp;color=cb3837" alt="npm downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/chengzhi-c/dsh-wtq-pool?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/releases"><img src="https://img.shields.io/github/v/release/chengzhi-c/dsh-wtq-pool?style=flat-square&amp;label=release" alt="release"></a>
  <a href="https://github.com/chengzhi-c/dsh-wtq-pool/stargazers"><img src="https://img.shields.io/github/stars/chengzhi-c/dsh-wtq-pool?style=flat-square" alt="GitHub stars"></a>
</p>

> 本项目仅供学习使用。非官方客户端可能触发厂商的账号风控或限制。使用前请评估风险并遵守对应服务条款。

插件按厂商和区域注册模型组。WorkBuddy、Trae、Qoder 和豆包工作都支持按各自的使用方式自动选择账号，也可以指定账号。

## 安装

支持 DeepSeek Harness `0.2.0`、`0.2.2`、`0.2.3-alpha.2` 起的 `0.2.3` 系列、`0.3.0-rc.1` 起的 `0.3` 系列，以及 `0.4.0-rc.1` 起的 `0.4` 系列。插件自身要求 Node `^22.19.0 || >=24.0.0`。

### 桌面版

在 DeepSeek Harness「插件」页选择「添加插件」→「安装第三方插件」，输入 `dsh-wtq-pool` 并安装，然后启用插件。

### 命令行

需要已安装 DSH CLI（`@deepseek-ai/dsh`）。CLI 只管理 `web`、`tui` 等非桌面 profile；`desktop` profile 由桌面应用独占，请在应用内安装。

```powershell
dsh plugin --profile web add dsh-wtq-pool
```

`web` 是 profile 名，按实际使用的 profile 替换。安装后在「插件」页打开 WTQ Pool。从 1.1.x 升级到 1.2.0 后，提供商 ID 改为 `wtqpool-*`，请重新选择模型。

## 使用

登录 WorkBuddy、Trae 或 Qoder 后，在面板中点击「重新检测账号」。WorkBuddy 支持多个登录。国内 Trae 可使用 Trae CN 或 TRAE SOLO CN 登录，同一账号只显示一行。企业旗舰版用户也可通过 Trae CLI 登录使用模型。Qoder 和 Trae 可在插件内保存多个账号；切换桌面登录后，已保存的账号仍保留。Trae、Qoder 账号可单独启用、停用或移出账号池，并可恢复已移出的账号。

WorkBuddy 5.6 起的 `$wbEncrypted` 登录需要本机 WorkBuddy 的解密密钥。Windows 只使用固定本地磁盘上签名有效且公钥受支持的安装，管理员进程跳过解密；macOS 会运行本机应用读取密钥，不校验签名，macOS 和 Linux 的 root 进程跳过解密。请使用可信的 WorkBuddy 安装。

### 添加账号

- **Qoder**：选择国内版或国际版，点击「添加账号」，在官方网页完成授权。可重复添加多个账号，也可通过「保存 / 导入」保存当前桌面登录或导入 JSON。
- **Trae**：点击「保存 / 导入」→「保存当前登录」，再到 Trae 切换账号并重复保存；也可导入 JSON。插件保留各账号的副本，并使用现有账号选择和自动切换规则。
- 已保存的 Trae、Qoder 登录在读取账号时，若访问令牌将在五分钟内到期且有可用刷新令牌，会自动续期。续期失败会显示在账号卡片上；无刷新令牌的登录使用至到期。

JSON 文件最多 32 KiB（UTF-8 字节），接受单个账号、账号数组或 `{credentials: [...]}`。Trae 接受原始登录对象（`token`、`userId`、`account`）或插件格式（`accessToken`、`userId`、`edition`）；SOLO 账号需带 `edition: "solo"` 或 `"solo-sg"`。国际版 Trae 自动续期还需原登录对象中的 HTTPS `host`（`trae.ai` 域名），应保留该字段。

Qoder 接受原始会话（`token`、`user.id`）或插件格式（`token`、`userID`、`region`）。自动续期需同时提供 `refreshToken`（或 `refresh_token`）和 `machineID`（也接受 `machineId`、`machine_id`）；可通过「添加账号」浏览器授权获取完整凭证。导入区域必须与面板当前区域一致。

「保存当前登录」按账号去重，跳过缺少用户 ID 的条目并显示数量。已导入、授权或续期成功的可用副本会保留；要替换它们，请重新导入或授权。连接检查若提示保存文件损坏，可从备份恢复插件数据目录中的 `source-signins/trae.json` 或 `qoder.json`，或将损坏文件移出后重新导入。

**WorkBuddy**：通过面板官方登录页添加账号，或导入含 `{auth, account}` 的 `.info` 文件。从源码仓库运行：

```powershell
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pluginData = Join-Path $dshHome "dsh-wtq-pool"
$accountFile = Read-Host "账号文件路径"
node .\tools\import-signins.cjs --data $pluginData --from $accountFile
```

可选参数：`--region cn|global|all`、`--dry-run`、`--force`。

`signins/`（WorkBuddy）和 `source-signins/`（Trae、Qoder）含可用的访问令牌和刷新令牌，应按账号密码保护。Trae、Qoder 的「删除」仅删除插件副本，桌面应用当前登录仍会显示；未保存的桌面登录不会自动写入插件账号池。删除插件管理的登录需要再次确认；桌面应用当前使用的登录不能从面板删除。

### 面板

在「插件」页打开 WTQ Pool 卡片，或点击该插件旁的「配置」。在顶部选择来源，再切换页签。WorkBuddy、Trae 和 Qoder 可分别启停国内版和国际版。用左右方向键、Home 或 End 移动页签焦点，按 Enter 或空格打开。

- **账号池**可指定账号、设置使用方式、查看额度和到期时间。展开 WorkBuddy 积分明细可设置最低保留积分，填入 `0` 取消保留。「登录续期」中的「立即刷新」处理签发满六小时或五分钟内到期的插件管理 WorkBuddy 登录。桌面登录由对应应用续期。
- **模型**支持分别搜索模型目录和已选模型。全选框只作用于当前筛选结果。WorkBuddy 可「获取列表」，豆包工作可「刷新模型」。在「高级」中编辑显示别名、上下文窗口、输出预算、思考档位和图片输入。至少保留一个模型后保存。同一项被其他窗口修改时，面板保留草稿并提示冲突，可用「放弃修改」载入已保存的值。
- **连接检查**在首次进入时运行，列出各来源的账号及模型、网关监听和发布地址、宿主注册状态。调整设置后可重新运行，展开「详细信息」或复制报告。
- **成长中心**位于 WorkBuddy 下。「读取状态」刷新奖励信息。展开账号可查看连登档位与本月登录日历，绿色表示已登录，灰色表示未登录。可领取连登奖励、用补签卡补签，国内账号还可选择旅行地点、派遣、领取旅行积分和抽奖。「立即执行」批量处理旅行和成长奖励。

### 签到与奖励

国内 WorkBuddy、国内 Trae 桌面及已保存账号、豆包工作支持单个签到和「全部签到」。后者只处理当前来源的每日奖励。Trae 按设备每天领取一次，打开「账号独立签到」后，各账号使用独立设备号。

「自动签到」默认关闭，默认时间为北京时间 09:00。可输入多个整点，例如 `9,21`，点击时间旁的保存按钮生效。定时任务包含每日签到和国内 WorkBuddy 成长奖励。「立即运行」还会在国内 WorkBuddy 启用时处理国际账号的成长奖励。「最近结果」按来源显示领取、跳过和失败数。开启定时任务、手动整轮运行或单独消耗补签卡、旅行和抽奖机会时，面板会先确认。

## 豆包工作

点击「添加账号」，按官方网页提示扫码或使用验证码登录。添加账号和每日签到使用 Chrome、Edge 等 Chromium 浏览器，也可设置 `DOUBAO_BROWSER_PATH` 指定浏览器。插件核验账号后加密保存登录信息。展开账号卡可查看使用限额、重置时间和今日签到奖励，点击积分行查看分类余额和到期时间。「刷新积分」可更新额度。点击「签到」领取奖励，结果待确认时可点击「复查签到状态」；也可点击来源标题旁的「全部签到」领取所有账号的奖励。已有账号在浏览器暂不可用时，仍可使用该账号已支持的模型、对话和额度查询。

豆包工作支持对话和工作任务模型，以及 Harness 工具调用。在「模型」页点击「刷新模型」，勾选要使用的模型并保存。每个账号单独保存模型设置。在「高级」中可设置别名、默认思考档位，覆盖图片输入，分别调整上下文窗口和输出预算；图片能力默认按模型目录识别。暂时下线的模型重新上线后会恢复之前的设置。工作任务模型按豆包工作任务协议执行多步骤工作，本机文件和命令继续交给 Harness 工具在用户电脑执行。启用工具时，思考过程可流式显示。插件先校验首轮回复中的工具调用，再显示正文。若请求模型纠正调用，则只显示新回复的正文。通过校验的调用交给 Harness 执行。切换对话和任务模式时会新建豆包云端会话，并带上当前上下文。输出预算是给模型的长度提示，实际回复可能更长。模型页编辑当前选定账号的独立设置，标题会标出该账号。

在「使用哪个账号的额度」中选择一个豆包工作账号，或选择「自动选择（按使用方式）」让账号池按来源的分配方式分配请求。自动模式会合并各账号已启用的模型，每次请求使用实际目标账号自己的模型设置，已有会话沿用首次分配的账号。切换账号后请新建会话，切回原账号即可继续之前的对话。

## 功能

- 账号列表可按积分或名称排序。WorkBuddy、Trae 和 Qoder 还支持按令牌到期时间排序。点账号可展开详情，也可一次展开或折叠全部账号。
- 「账号使用方式」可选「优先使用」「轮流使用」或「优先使用临期积分」。「优先使用」从选中账号向下尝试，末尾接回顶部。
- 使用 WorkBuddy、Trae、Qoder 或豆包工作时，点击输入框中的积分读数即可切换账号。豆包有多个账号时，读数显示新会话的预计余额。选择「启用并切换」会为目标账号启用当前模型。选「自动选择」可恢复账号池分配。
- 豆包工作会发布账号目录中的对话模型与工作任务模型，每个模型按目录声明的模式发送请求。
- WorkBuddy、Trae 和 Qoder 每组最多发布 64 个模型，网关使用 SSE 流式响应。豆包工作在指定账号模式下提供该账号已启用的模型，自动模式会合并账号池中各账号已启用的模型。

### 账号切换与恢复

| 情况 | 处理方式 |
| --- | --- |
| 请求无效，或 Trae、Qoder 模型不在目录 | 返回 400 或 404，不发送对话请求 |
| WorkBuddy 限流、5xx 或主机不可达 | 尝试下一个账号；限流按上游等待时间或冷却处理 |
| WorkBuddy 额度耗尽 | 最长暂停六小时；读到正余额或手动清除冷却后恢复 |
| WorkBuddy 登录失效 | 最长暂停六小时；成功刷新令牌、重新登录或手动清除冷却后恢复 |
| WorkBuddy 套餐不支持模型（11158） | 该账号对此模型暂停 24 小时；全部账号均不支持时返回 400 |
| Trae、Qoder 登录失效、限流、额度耗尽或空响应 | 尝试下一个登录，并按冷却降低优先级；仅剩一个登录时仍会使用 |
| Trae、Qoder 上游 5xx | 返回上游错误 |

Trae、Qoder 冷却默认 60 秒，最长 24 小时。WorkBuddy 登录失效时刷新令牌并重试一次；国内版 11128 渠道校验错误仅重试一次，不暂停账号。

## 设置

四个来源和「输入框积分」默认开启，账号使用方式默认「优先使用」，限流冷却默认 60 秒。可在账号池切换来源和积分显示，在 DSH 设置中调整冷却时间。完整定义与默认值见 [设置源码](https://github.com/chengzhi-c/dsh-wtq-pool/blob/main/src/index.ts)。

## 端口

| 来源 | 国内 | 国际 |
| --- | ---: | ---: |
| WorkBuddy | `42831` | `42841` |
| Trae | `42851` | `42861` |
| Qoder | `42871` | `42881` |

端口被占用时网关使用临时端口，运行时注册的模型组和面板会显示实际地址；端口在预留后、监听前被抢占时，本次不发布该模型组。PI-Desktop 版使用 `41831` 起始的独立端口范围；两版设置和凭证分开，共用同一登录凭证时，刷新令牌轮换可能使另一版或桌面应用中的旧凭证失效。

## 隐私与数据

插件将对话内容发送给所选厂商。豆包工作适配器直连请求的 User-Agent 包含 Harness 的应用名称和版本。

豆包工作只向模型提供本轮声明、名称唯一且在支持名单内的 Harness 本机工具。启用工具时，提供给模型的工具名、描述、参数 JSON Schema 以及其中的默认值、示例、注释等标注会发送到 `www.doubao.com`，供模型选择工具并填写参数；请勿在这些字段中放入凭据或无关的内部信息。

插件在本机保存会话关联信息，不保存消息正文。豆包工作使用 `doubao-work/conversations/conversation-bindings.json` 保存 Harness 与豆包工作会话的对应关系。文件包含本机 Harness 会话 ID、账号 ID、豆包 userId、云端会话/章节/本地会话 ID、消息索引，以及以当前账号 `sessionid` 或 `sessionid_ss` Cookie 为密钥计算的上下文消息、工具和系统签名 HMAC-SHA256 摘要。文件以明文 JSON 保存，受插件数据目录的本机文件权限保护。DSH 在宿主侧删除会话，插件缺少对应回调，本机归属标记会保留。删除豆包工作账号会清除本机登录、模型设置、云端会话标识和上下文摘要，已有绑定仅保留 Harness 会话 ID 和账号 ID。云端会话可在豆包客户端或官网删除。

请求携带所选厂商的账号与设备标识（账号 UID、机器码、设备 ID）。豆包任务模式还会发送本机名称和临时工作目录的绝对路径，路径可能包含系统用户名。豆包工作目录、对话、积分和签到使用插件保存的网页登录会话访问 `www.doubao.com`；官方登录页使用 `accounts.doubao.com` 与 `www.doubao.com`。生成请求遇到 `710022004` 时会停止，请在豆包官网查看验证提示。读取账号、模型目录或积分时如遇此错误，插件可通过临时官方页面重试一次，并在请求后清理浏览器配置目录。签到使用独立的 Chromium 资料目录；设置 `DOUBAO_BROWSER_PATH` 可指定浏览器。图片上传按豆包提供的短期 STS 凭据签名，仅向 `byteimg.com`、`bytedance.com`、`bytedancevod.com`、`bytecdn.cn`、`volces.com` 或 `doubao.com` 域名上传图片字节。macOS 读取 Qoder 登录时会访问登录钥匙串，系统可能请求授权。

网关仅监听 `127.0.0.1`，但同机进程和系统用户仍可调用并消耗账号额度。WorkBuddy、Trae、Qoder 的登录文件和令牌归档未额外加密，依赖系统文件权限保护；Windows 下请限制插件数据目录 ACL。豆包工作会话存于 `doubao-work/state.json`，Windows 使用当前用户 DPAPI，其他系统使用 AES-256-GCM 和本地密钥文件；请同样保护整个插件数据目录。

数据目录为 `~/.dsh/dsh-wtq-pool/`，或 `$DSH_HOME/dsh-wtq-pool/`（设置了 `DSH_HOME` 时）。`signins/`、`source-signins/` 与 `credentials-archive.json` 含可用登录令牌，登录文件名可能含账号计费身份；归档在访问或刷新令牌中较晚的到期时间后保留 30 天，未记录到期时间的归档在删除账号时清除。

WorkBuddy 面板「删除」会清除插件管理的登录及归档，并阻止旧桌面快照重新加入；「移除」只将账号排除出分发。外部链接需点击后打开，登录页和令牌请求仅使用以下厂商主机：

- WorkBuddy：`copilot.tencent.com`、`www.codebuddy.cn`、`www.codebuddy.ai`、`www.workbuddy.ai`
- Trae：登录对象指定的 HTTPS `trae.cn` / `trae.com.cn` / `trae.ai` 域名或子域用于续期；对话和额度使用 `api.trae.cn`、`solo.trae.cn`、`trae-api-cn.mchost.guru`、`coresg-normal.trae.ai`、`growsg-normal.trae.ai`
- Qoder：浏览器授权使用 `qoder.cn` / `qoder.com`；令牌与模型请求使用 `gateway.qoder.com.cn`、`openapi.qoder.com.cn`、`api3.qoder.sh`、`openapi.qoder.sh`
- 豆包工作：官方登录页使用 `accounts.doubao.com` 与 `www.doubao.com`；模型目录、对话、积分、签到和图片元数据使用 `www.doubao.com`；图片字节只上传到 `byteimg.com`、`bytedance.com`、`bytedancevod.com`、`bytecdn.cn`、`volces.com` 或 `doubao.com`

## 预览

[亮色预览](https://chengzhi-c.github.io/dsh-wtq-pool/) · [暗色预览](https://chengzhi-c.github.io/dsh-wtq-pool/?theme=dark)

预览加载仓库中的实际面板，账号、积分、签到、模型保存和连接报告使用演示数据。刷新页面可重置。登录、文件导入和输入框切换账号请在安装插件后使用。在源码仓库运行 `node docs/serve.cjs`，打开 [本机预览](http://127.0.0.1:8124/)。

![WorkBuddy 账号池](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-pool.png)

![WorkBuddy 成长中心](https://github.com/chengzhi-c/dsh-wtq-pool/raw/main/docs/preview-growth.png)

## 开发

```sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run typecheck:client
pnpm test
```

`src/` 保存插件逻辑，`renderer/` 保存原生 JavaScript 面板，`lib/` 为 `tsdown` 生成的发布代码。修改 `src/` 后重建 `lib/`。`typecheck` 检查插件源码；`typecheck:client` 检查客户端代码。测试使用 Node 内置测试运行器，离线执行。

## 致谢

| 项目 | 参考内容 |
| --- | --- |
| [XDTrees/dsh-xdpool](https://github.com/XDTrees/dsh-xdpool) | WorkBuddy 账号池及移植基础 |
| [corrinehu/dsh-workbuddy-connect](https://github.com/corrinehu/dsh-workbuddy-connect) | 回环端点安全模型 |
| [dingminhua/dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) | WorkBuddy 接口与错误分类 |
| [dingminhua/dsh-connect-trae](https://github.com/dingminhua/dsh-connect-trae) | Trae 协议 |
| [eghrhegpe/dsh-connect-qoder](https://github.com/eghrhegpe/dsh-connect-qoder) | Qoder 协议 |
| [ardeyouxipianyi/workbuddy2api-hub](https://github.com/ardeyouxipianyi/workbuddy2api-hub) | 成长中心、多账号凭证留存与国际版活跃上报 |

## 许可

本项目采用 MIT 许可，见 [LICENSE](./LICENSE)。
