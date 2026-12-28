"use strict";

/**
 * dsh-wtq-pool - panel logic.
 *
 * The panel owns no data and makes no network request: everything it shows
 * comes from the plugin's main process through `window.pluginBridge.invoke`,
 * and every channel name matches a case in `onPanelInvoke` (src/host.ts).
 *
 * All API-derived text is written with textContent / createElement, never
 * innerHTML, so a model id or an upstream error can never inject markup.
 */

// ------------------------------------------------------------------ bridge

var bridge = window.pluginBridge || null;

function invoke(channel, payload) {
  if (!bridge || typeof bridge.invoke !== "function") {
    return Promise.reject(new Error("panel bridge unavailable"));
  }
  return bridge.invoke(channel, payload || {});
}

// ------------------------------------------------------------------ locale

var EN = {
  "tab.pool": "Pool",
  "tab.models": "Models",
  "tab.check": "Connection check",
  "tab.growth": "Growth centre",
  "tabs.sources": "Account source",
  "tabs.views": "Plugin views",
  "tabs.regions": "Account region",
  "activity.title": "Recent results",
  "risk.title": "Account usage",
  "risk.note": "Unofficial clients may trigger account restrictions. Follow each vendor's terms of service.",
  "host.missing": "Unsynced model groups: {count}. Reload the plugin.",
  "btn.rescan": "Detect accounts again",
  "btn.reset": "Clear all cooldowns",
  "btn.refresh": "Refresh",
  "btn.checkin": "Check in",
  "btn.checkinDone": "Checked in today",
  "btn.save": "Save",
  "btn.discard": "Discard changes",
  "btn.doctor": "Run connection check",
  "btn.copy": "Copy report",
  "copy.ok": "Copied",
  "copy.failedSelected": "Copy failed. The report is selected; press Ctrl+C.",
  "copy.failed": "Copy failed",
  "region.cn": "China",
  "region.park": "Disable {region}",
  "region.unpark": "Enable {region}",
  "region.parked": "{region} disabled",
  "region.parkedShort": "Disabled",
  "region.global": "Global",
  "region.cnShort": "CN",
  "pool.summary": "Accounts: {count} · Cooling: {cooling}",
  "pool.allCooling": "All accounts are rate-limited. Requests wait until an account leaves cooldown.",
  "pool.refused": "Re-authentication required: {count}",
  "pool.allRefused": "The upstream rejected every account sign-in. Select Add account to sign in again and restore service.",
  "pool.restricted": "Restricted accounts: {count}",
  "pool.allRestricted": "The upstream restricted all accounts. Appeal in the WorkBuddy console or add another account.",
  "pool.allSwitchedOff": "All accounts are disabled. Enable at least one account to serve requests.",
  "pool.checkinAll": "Check in every account",
  "pool.checkinAllHint": "Collect daily check-in rewards for this source",
  "pool.checkinAllBusy": "Checking in…",
  "pool.checkinAllDone": "Checked in: {count} accounts",
  "pool.checkinAllNone": "No rewards to collect",
  "pool.checkinAllFailed": "Checked in {count}, {failed} failed",
  "pool.emptyRegion": "No account is signed in for {region}.",
  "pool.emptyHint": "Sign in to that edition in the WorkBuddy desktop app, then select Detect accounts again.",
  "pool.sourceOff": "The WorkBuddy source is switched off in plugin settings.",
  "login.add": "Add account",
  "login.addHint": "Sign in to WorkBuddy in the browser. The account is added after sign-in completes.",
  "login.starting": "Opening sign-in…",
  "login.openAgain": "Open sign-in link",
  "login.waiting": "Complete sign-in in the browser. The panel will add the account automatically.",
  "login.timeout": "Sign-in did not complete. Request a new sign-in link.",
  "login.noLink": "The plugin did not return a sign-in link.",
  "login.added": "Added {name}",
  "login.addedNoName": "Account added",
  "source.saveCurrent": "Save current sign-in",
  "source.import": "Import JSON",
  "source.manageAdd": "Save / import",
  "source.saved": "Saved",
  "source.savedCount": "Saved {count} account(s)",
  "source.savedSkipped": "Saved {count} account(s); skipped {skipped} without a user ID",
  "source.renewMachineId": "Automatic renewal needs a machine ID. Sign in through Add account, or import machineID with the account.",
  "source.deleteSavedConfirm": "Delete the saved sign-in for {name}?",
  "source.desktopRemains": "Desktop sign-in stays.",
  "source.renewFailed": "Token renewal failed. Sign in again or import a fresh credential.",
  "source.importLimit": "The account JSON file must be no larger than 32 KiB.",
  "trae.title": "Trae",
  "trae.off": "The Trae source is switched off in plugin settings.",
  "qoder.title": "Qoder",
  "qoder.off": "The Qoder source is switched off in plugin settings.",
  "doubao.title": "Doubao Work",
  "doubao.off": "Doubao Work is disabled.",
  "doubao.cancelLogin": "Cancel sign-in",
  "doubao.openLogin": "Focus sign-in page",
  "doubao.loginWaiting": "Sign in to Doubao in your browser.",
  "doubao.loginFailed": "Could not sign in to Doubao Work.",
  "doubao.choosePlaceholder": "Choose an account",
  "doubao.needsLogin": "Add a Doubao Work account in the account pool.",
  "doubao.reconnect": "Add expired Doubao accounts again to reconnect.",
  "doubao.chooseAccountStatus": "Choose an account in the account pool.",
  "doubao.refreshModels": "Refresh models",
  "doubao.deleteConfirm": "Delete {name}’s saved sign-in and model settings? Existing Doubao chats for this account can no longer be continued.",
  "doubao.refreshQuota": "Refresh credits",
  "doubao.checkinUnavailable": "No check-in",
  "doubao.checkinBrowserUnavailable": "A Chromium browser is required for check-in.",
  "doubao.checkinReview": "Unconfirmed",
  "doubao.rewardFailed": "Reward failed",
  "doubao.checkinReviewHint": "Verify your reward on Doubao.",
  "doubao.checkinFailed": "Check-in failed.",
  "doubao.checkinStatus": "Recheck",
  "doubao.modelsEmpty": "Refresh models to load the catalogue for this account.",
  "doubao.modelsSaved": "Doubao Work model selection saved.",
  "doubao.adapter": "DeepSeek Harness native adapter",
  "source.enable": "Enable {source}",
  "source.disable": "Disable {source}",
  "source.noAccounts": "no local sign-in found",
  "source.traeSlots": "Save each desktop sign-in before switching accounts, or import account JSON. Saved accounts stay in this plugin and renew when a valid refresh token is available.",
  "source.qoderSlots": "Add accounts through browser sign-in, save a desktop sign-in, or import account JSON. Saved accounts stay in this plugin.",
  "source.traeCheckin": "A device can claim one daily check-in. After one account claims, other accounts show “Checked in on this device”.",
  "source.traeCheckinIndependent": "Each account uses its own stable check-in device ID.",
  "source.expired": "token expired",
  "workbuddy.title": "WorkBuddy",
  "models.noGateway": "This source has no active gateway.",
  "models.noDirectory": "Unable to load this source's model list.",
  "source.accountCount": "Accounts: {count}",
  "source.checkinDone": "Reward collected",
  "source.checkinSkipped": "Claimed today",
  "source.planTitle": "Plan",
  "source.planTrial": "trial",
  "source.quotaUnknown": "usage unavailable",
  "source.quotaFailed": "Quota refresh failed",
  "source.checkedIn": "Checked in today",
  "source.claimable": "Available today",
  "source.deviceCheckedIn": "This device checked in today",
  "badge.next": "next up",
  "badge.cooling": "cooling",
  "badge.revoked": "Sign-in required",
  "badge.healthy": "healthy",
  "acct.token": "token {time}",
  "acct.tokenExpiring": "token expires in {min} min",
  "time.minutes": "{count} min",
  "time.hours": "{count} h",
  "time.days": "{count} d",
  "acct.noExpiry": "no token expiry reported",
  "acct.coolUntil": "cooling until {time}",
  "acct.holdUntil": "held until {time}",
  "acct.restrictedUntil": "restricted by the upstream until {time}",
  "acct.restrictedHint": "The upstream restricted this account (11140: unusual activity). The pool retries every six hours. Submit an appeal in the WorkBuddy console.",
  "badge.restricted": "restricted",
  "acct.signInRefused": "Sign in again using Add account.",
  "acct.hits": "Rate limits: {hits}",
  "acct.choose": "Use credits from",
  "acct.automatic": "Automatic (follow account usage)",
  "acct.unavailable": "Selected account unavailable (automatic fallback)",
  "acct.expired": "sign-in expired",
  "acct.archivedHint": "The desktop app no longer has a sign-in file for this account. The pool uses the saved token until it expires. Sign in again in WorkBuddy to renew it.",
  "acct.choiceCredits": "{label} · {credits} credits",
  "badge.preferred": "selected",
  "acct.off": "Switched off",
  "acct.switchOn": "Use this account again",
  "acct.inPool": "In the rotation",
  "acct.switchOff": "Keep this account out of the pool for now",
  "acct.remove": "Remove",
  "acct.removeHint": "Removes the account from the pool. Restore it under “Removed accounts”.",
  "acct.delete": "Delete",
  "acct.deleteConfirm": "Delete {name}'s local sign-in and archive? A rescan will not restore it.",
  "acct.deleteConfirmAgain": "Confirm",
  "acct.stateError": "Could not change this account: {message}",
  "pool.switchedOff": "Disabled: {count}",
  "removed.title": "Removed accounts",
  "removed.restore": "Restore",
  "acct.modelCool": "{model} cooling until {time}",
  "credits.title": "Credits",
  "credits.limits": "Usage limits",
  "credits.resetsAt": "resets {time}",
  "checkin.today": "+{credit} credits today",
  "credits.unavailable": "Unable to load credits",
  "credits.package": "{remain} / {size}",
  "credits.monthly": "monthly",
  "credits.refreshAt": "refreshes {time}",
  "credits.expiresAt": "expires {date}",
  "credits.noExpiry": "No expiry",
  "credits.expiringSoon": "{amount} credits expire within 3 days",
  "credits.planQuota": "Plan credits",
  "credits.addOnQuota": "Add-on credits",
  "credits.expand": "Expand",
  "credits.collapse": "Collapse",
  "credits.keepAtLeast": "Keep at least",
  "credits.keepUnit": "credits",
  "credits.keepSave": "Save",
  "credits.keepHint": "The pool stops using this account when its balance reaches this value.",
  "credits.keepBadge": "Keep ≥ {credits}",
  "checkin.title": "Daily check-in",
  "checkin.streak": "{days}-day streak",
  "checkin.daily": "+{credit} credits/day",
  "checkin.bonus": "Day {days} bonus: +{credit} credits",
  "checkin.claimed": "claimed +{credit} credits",
  "checkin.claiming": "Checking in…",
  "models.serviceModels": "Models for this service",
  "models.fetchModelList": "Fetch list",
  "models.modelsLoading": "Fetching model list…",
  "models.searchModel": "Search models…",
  "models.selectAll": "Select all",
  "models.deselectAll": "Deselect all",
  "models.modelConfigurations": "Model settings",
  "models.searchChosen": "Search added models…",
  "models.noModelsChosen": "Select at least one model.",
  "models.noChosenMatch": "No added model matches.",
  "models.removeModel": "Remove model",
  "models.advanced": "Advanced",
  "models.alias": "Alias",
  "models.aliasPlaceholder": "Example: fast",
  "models.aliasHelp": "Used in the model list. Requests continue to use the model ID.",
  "models.window": "Context window",
  "models.windowFollows": "Follows the catalogue until you enter a custom value.",
  "models.maxOutput": "Max output",
  "models.outputHelp": "Maximum length of a single model reply.",
  "doubao.outputBudget": "Output budget",
  "doubao.outputBudgetHelp": "Sent as a prompt hint. The model may exceed it.",
  // The ceiling is the model's own figure. The host sizes its context budget and
  // compaction threshold from the declared number, so a larger value made it
  // wait for room the upstream never had.
  "models.overCeiling": "The model accepts at most {limit}. The larger value was ignored.",
  "models.levels": "Thinking levels",
  "models.defaultLevel": "Default thinking level",
  "models.capabilities": "Attachments",
  "models.imageInput": "Images",
  "models.empty": "No models in the catalogue.",
  "models.noMatch": "No models match the filter.",
  "models.capped": "Not published",
  "models.cappedHint": "Each provider publishes up to {count} models. Additional selections are not included in the model picker.",
  "models.zeroEnabled": "Enable at least one model before saving.",
  "models.dirty": "Unsaved changes",
  "models.saving": "Saving…",
  "models.saved": "Model selection saved",
  "models.saveError": "Could not save: {message}",
  "models.declarationFailed": "Settings saved. Updating the model declaration failed. Reload the plugin to retry.",
  "models.conflict": "Another window changed the same setting for {model}. Discard changes to load the saved values.",
  "models.listChanged": "The model list changed. Review your selection and save again.",
  "models.reload": "The model list changed. Reload the plugin to synchronize it.",
  "models.addressDrift": "The published address differs from the address bound in this run. Reload the plugin.",
  "dist.title": "Account usage",
  "list.title": "Sort accounts",
  "list.default": "Default",
  "list.token": "Token",
  "list.credits": "Credits",
  "list.name": "Name",
  "list.tokenAsc": "Token expiry ascending; switch to descending",
  "list.tokenDesc": "Token expiry descending; switch to ascending",
  "list.creditsDesc": "Credits descending; switch to ascending",
  "list.creditsAsc": "Credits ascending; switch to descending",
  "list.nameAsc": "Name ascending; switch to descending",
  "list.nameDesc": "Name descending; switch to ascending",
  "list.expand": "Expand all",
  "list.collapse": "Collapse all",
  "dist.priority": "Priority",
  "dist.roundRobin": "Round-robin",
  "dist.expiry": "Expiring credits first",
  "dist.hintPriority": "Start at the selected account, switch downward when unavailable, then wrap to the top.",
  "dist.hintRoundRobin": "Distribute requests across all accounts.",
  "dist.hintExpiry": "Use credits near expiry first.",
  "dist.hintSourcePriority": "Start at the selected account, switch downward when unavailable, then wrap to the top.",
  "dist.hintSourceRoundRobin": "Distribute each request across accounts. A selected account takes priority.",
  "dist.hintSourceExpiry": "Use credits near expiry first. A selected account takes priority.",
  "auto.title": "Daily check-in",
  "auto.on": "On",
  "auto.off": "Off",
  "auto.perAccountDevice": "Per-account check-in",
  "auto.perAccountDeviceHint": "Enabled: each Trae account uses its own stable device ID and can check in separately. Disabled: accounts share the desktop device ID, and only one account per device can claim each day.",
  "auto.hours": "Beijing time",
  "auto.hoursHint": "9,21",
  "auto.badHours": "Enter whole hours from 0 to 23, for example 9 or 9,21.",
  "auto.hoursSave": "Save",
  "auto.runNow": "Run now",
  "auto.runNowHint": "Run the same tasks as the scheduled check-in.",
  "auto.running": "Running…",
  "auto.lastManual": "Last manual run at {slot} · Accounts: {count}",
  "auto.lastAuto": "Last run at {slot} · Accounts: {count}",
  "auto.lastFailedAt": "Last run at {slot} failed: {message}",
  "auto.neverRun": "No runs yet",
  "auto.rowWorkbuddy": "WorkBuddy",
  "auto.rowTravel": "Travel",
  "auto.rowTrae": "Trae",
  "auto.rowDoubao": "Doubao Work",
  "auto.rowCounts": "{label}: collected {claimed} · skipped {skipped} · failed {failed}",
  "auto.rowGrowth": "Growth: streak tiers {streak} · draws {lottery} · failed {failed}",
  "auto.rowKeepAlive": "Token keep-alive {when}: {refreshed} refreshed · {fresh} already fresh · {failed} failed · {noToken} with no refresh token",
  "auto.rowTravelCounts": "{label}: {departed} sent · {claimed} claimed",
  "auto.rowTravelAutoCounts": "{label}: {departed} sent · {claimed} claimed · failed {failed}",
  "auto.hint": "Collects daily rewards for WorkBuddy, domestic Trae desktop accounts and Doubao Work, plus WorkBuddy streak rewards. Streak rewards may consume make-up cards and lottery draws. Cat travel is available for domestic accounts only. Claimed slots are skipped; missed slots are collected during a later run that day.",
  "keepAlive.runNow": "Refresh now",
  "keepAlive.running": "Refreshing…",
  "keepAlive.label": "Refresh sign-ins",
  "keepAlive.hint": "Renews plugin-managed sign-ins. The desktop app renews sign-ins it manages.",
  "growth.claim": "Claim",
  "growth.calendar": "This month",
  "growth.loggedIn": "Logged in",
  "growth.notLoggedIn": "Not logged in",
  "growth.futureDay": "Upcoming",
  "growth.makeup": "Make-up for this day",
  "growth.makeupConfirm": "Spend one make-up card on {date}?",
  "growth.destination": "Destination",
  "growth.depart": "Dispatch",
  "growth.travelSent": "Travel dispatched",
  "growth.makeupDone": "Day made up",
  "growth.departConfirm": "Dispatch to {place}? This uses one daily trip.",
  "growth.travelClaim": "Claim travel credits",
  "growth.travelLimit": "Daily travel limit reached",
  "growth.travelArrived": "Arrived",
  "growth.travelReady": "Ready to dispatch",
  "growth.traveling": "Traveling · {place} · arrives {time}",
  "growth.draw": "Draw · {count} remaining",
  "growth.drawConfirm": "Spend one lottery chance?",
  "growth.confirmTitle": "Confirm action",
  "growth.confirm": "Confirm",
  "growth.cancel": "Cancel",
  "growth.actionDone": "Completed · +{credit} credits",
  "growth.refreshFailed": "Could not refresh the growth centre",
  "growth.physicalPrize": "Add a delivery address in the official Growth Centre.",
  "growth.runConfirm": "Run travel and growth rewards for enabled accounts? This may use a daily trip, make-up cards and all lottery chances.",
  "auto.enableConfirm": "Enable scheduled rewards? WorkBuddy runs may send a trip, use make-up cards and use all lottery chances.",
  "auto.runConfirm": "Run check-in and rewards now? WorkBuddy may send a trip, use make-up cards and use all lottery chances.",
  "growth.title": "Growth centre",
  "growth.running": "Running…",
  "growth.read": "Read state",
  "growth.reading": "Reading…",
  "growth.readHint": "Refresh streak tiers and available rewards",
  "growth.detailsFailed": "Unable to load some details",
  "growth.run": "Run now",
  "growth.runHint": "Run travel and collect growth rewards",
  "growth.stateNone": "State not read",
  "growth.stateStale": "State is outdated after the last run. Read it again.",
  "growth.stateSummary": "Accounts: {accounts} · Redeemable tiers: {tiers} · Make-up cards: {cards} · Draws: {chances}",
  "growth.groupCount": "Accounts: {count}",
  "growth.stateFailed": "Accounts with load errors: {failed}",
  "growth.rowDays": "Streak: {days} days",
  "growth.rowSummary": "Streak: {days} days · Next tier in {remaining} days",
  "growth.rowHold": "Redeemable tiers: {tiers} · Make-up cards: {cards} · Draws: {chances}",
  "growth.rowHoldNoLottery": "Redeemable tiers: {tiers} · Make-up cards: {cards}",
  "growth.rowTiers": "Streak tiers",
  "growth.tierDays": "{days} days",
  "growth.rowTier": "Day {days} · +{credit} credits +{energy} energy",
  "growth.tierClaimed": "Claimed",
  "growth.tierLocked": "Locked",
  "growth.rowNothing": "No rewards available",
  "growth.rowFailed": "Unable to load this account",
  "growth.onlyWorkbuddy": "The growth centre applies to WorkBuddy accounts.",
  "growth.runNone": "No rewards collected",
  "growth.runLine": "{when} · +{credit} credits · make-up {makeup} · streak {streak} · draws {lottery}",
  "growth.runFailed": "{when}: failed steps {failed}",
  "growth.busy": "A check-in task is running. Try again when it finishes.",
  "composer.title": "Composer credits",
  "composer.hint": "Shows the active account's credits on the left while a model from this plugin is selected. Click the readout to change accounts.",
  "composer.show": "Show credits",
  "composer.hide": "Hide credits",
  "check.title": "Connection check",
  "check.details": "Details",
  "check.running": "Checking connections…",
  "check.pass": "PASS",
  "check.fail": "FAIL",
  "foot.shim": "Endpoint",
  "foot.shimOff": "Not listening",
  "foot.rosterStale": "{region} needs attention: {detail}",
  "foot.npm": "npm",
  "foot.github": "GitHub",
  "foot.docs": "Docs",
  "foot.license": "License",
  "err.bridge": "The panel connection is unavailable.",
  "err.busy": "Another panel operation is running. Try again after it finishes.",
  "err.stale": "The plugin was reloaded. Refresh to load the current state.",
  "tag.free": "Free",
  "tag.rate": "x{rate}",
  "tag.membership": "Membership required",
  "state.loading": "Loading…",
  "state.refreshing": "Checking…",
  "probe.pending": "Reading…",
  "btn.refreshing": "Refreshing…",
  "models.staleSelection": "{region} contains selected models that are no longer available. The full model list is shown; select models and save again.",
};

var ZH = {
  "tab.pool": "账号池",
  "tab.models": "模型",
  "tab.check": "连接检查",
  "tab.growth": "成长中心",
  "tabs.sources": "账号来源",
  "tabs.views": "插件页面",
  "tabs.regions": "账号区域",
  "activity.title": "最近结果",
  "risk.title": "账号使用说明",
  "risk.note": "非官方客户端可能触发账号风控，请遵守厂商服务条款。",
  "host.missing": "未同步的模型组：{count}。请重新加载插件。",
  "btn.rescan": "重新检测账号",
  "btn.reset": "清除所有冷却",
  "btn.refresh": "刷新",
  "btn.checkin": "签到",
  "btn.checkinDone": "今日已签到",
  "btn.save": "保存",
  "btn.discard": "放弃修改",
  "btn.doctor": "运行连接检查",
  "btn.copy": "复制报告",
  "copy.ok": "已复制",
  "copy.failedSelected": "复制失败。报告已选中，请按 Ctrl+C。",
  "copy.failed": "复制失败",
  "region.cn": "国内版",
  "region.park": "停用{region}",
  "region.unpark": "启用{region}",
  "region.parked": "已停用{region}",
  "region.parkedShort": "已停用",
  "region.global": "国际版",
  "region.cnShort": "国内版",
  "pool.summary": "{count} 个账号 · {cooling} 个冷却中",
  "pool.allCooling": "所有账号均已限流。请求将在有账号退出冷却后继续。",
  "pool.refused": "{count} 个需重新登录",
  "pool.allRefused": "上游已拒绝所有账号的登录。请点击「添加账号」重新登录，以恢复服务。",
  "pool.restricted": "{count} 个被上游限制",
  "pool.allRestricted": "上游已限制所有账号。请在 WorkBuddy 官方后台申诉，或添加其他账号。",
  "pool.allSwitchedOff": "所有账号均已停用。请至少启用一个账号以继续提供服务。",
  "pool.checkinAll": "全部签到",
  "pool.checkinAllHint": "领取当前来源的每日签到奖励",
  "pool.checkinAllBusy": "签到中…",
  "pool.checkinAllDone": "已签到 {count} 个账号",
  "pool.checkinAllNone": "没有可领取的奖励",
  "pool.checkinAllFailed": "已签到 {count} 个，{failed} 个失败",
  "pool.emptyRegion": "{region} 暂无登录账号。",
  "pool.emptyHint": "请在该版本的 WorkBuddy 桌面应用中登录，然后点击「重新检测账号」。",
  "pool.sourceOff": "WorkBuddy 来源已在插件设置中停用。",
  "login.add": "添加账号",
  "login.addHint": "在浏览器中登录 WorkBuddy。登录完成后，账号将自动加入账号池。",
  "login.starting": "正在打开登录…",
  "login.openAgain": "打开登录链接",
  "login.waiting": "请在浏览器中完成登录。面板将自动添加该账号。",
  "login.timeout": "登录未完成。请重新获取登录链接。",
  "login.noLink": "未获取到登录链接。",
  "login.added": "已添加 {name}",
  "login.addedNoName": "账号已添加",
  "source.saveCurrent": "保存当前登录",
  "source.import": "导入 JSON",
  "source.manageAdd": "保存 / 导入",
  "source.saved": "已保存",
  "source.savedCount": "已保存 {count} 个账号",
  "source.savedSkipped": "已保存 {count} 个账号，跳过 {skipped} 个缺少用户 ID 的登录",
  "source.renewMachineId": "自动续期缺少机器标识。请通过「添加账号」重新授权，或导入含 machineID 的账号。",
  "source.deleteSavedConfirm": "删除插件保存的 {name} 登录？",
  "source.desktopRemains": "桌面登录保留。",
  "source.renewFailed": "令牌续期失败，请重新登录或导入新凭证。",
  "source.importLimit": "账号 JSON 文件不能超过 32 KiB。",
  "trae.title": "Trae",
  "trae.off": "Trae 来源已在插件设置中停用。",
  "qoder.title": "Qoder",
  "qoder.off": "Qoder 来源已在插件设置中停用。",
  "doubao.title": "豆包工作",
  "doubao.off": "豆包工作来源已停用。",
  "doubao.cancelLogin": "取消登录",
  "doubao.openLogin": "切换到登录页",
  "doubao.loginWaiting": "请在浏览器中完成豆包登录。",
  "doubao.loginFailed": "豆包工作登录失败。",
  "doubao.choosePlaceholder": "选择账号",
  "doubao.needsLogin": "请先在账号池添加豆包工作账号。",
  "doubao.reconnect": "部分豆包账号的本机登录已失效，请重新添加对应账号。",
  "doubao.chooseAccountStatus": "请先在账号池选择要使用的账号。",
  "doubao.refreshModels": "刷新模型",
  "doubao.deleteConfirm": "删除 {name} 的本机登录和模型设置？删除后，该账号原有的豆包对话将无法继续。",
  "doubao.refreshQuota": "刷新积分",
  "doubao.checkinUnavailable": "暂无签到",
  "doubao.checkinBrowserUnavailable": "签到需要可用的 Chromium 浏览器。",
  "doubao.checkinReview": "待核验",
  "doubao.rewardFailed": "奖励发放失败",
  "doubao.checkinReviewHint": "请在豆包核对签到奖励。",
  "doubao.checkinFailed": "签到失败。",
  "doubao.checkinStatus": "复查签到状态",
  "doubao.modelsEmpty": "刷新模型以获取当前账号的可用模型。",
  "doubao.modelsSaved": "已保存豆包工作模型选择。",
  "doubao.adapter": "DeepSeek Harness 原生适配器",
  "source.enable": "启用{source}",
  "source.disable": "停用{source}",
  "source.traeSlots": "切换桌面账号前保存当前登录，或导入账号 JSON。已保存的账号保留在插件中，有效刷新令牌可用于续期。",
  "source.qoderSlots": "支持浏览器登录、保存桌面登录和导入账号 JSON。已添加的账号保留在插件中。",
  "source.traeCheckin": "每台设备每天只能领取一次签到奖励。一个账号领取后，其他账号将显示「本机今日已签到」。",
  "source.traeCheckinIndependent": "每个账号使用独立的稳定签到设备号。",
  "source.expired": "令牌已过期",
  "workbuddy.title": "WorkBuddy",
  "models.noGateway": "该来源没有可用网关。",
  "models.noDirectory": "无法读取该来源的模型列表。",
  "source.accountCount": "{count} 个账号",
  "source.checkinDone": "已领取今日奖励",
  "source.planTitle": "套餐",
  "source.planTrial": "试用中",
  "source.checkinSkipped": "今日已领取",
  "source.quotaUnknown": "额度数据不可用",
  "source.quotaFailed": "额度刷新失败",
  "source.checkedIn": "今日已签到",
  "source.claimable": "今日可签到",
  "source.noAccounts": "未找到本机登录",
  "source.deviceCheckedIn": "本机今日已签到",
  "badge.next": "下一个",
  "badge.cooling": "冷却中",
  "badge.revoked": "需重新登录",
  "badge.healthy": "可用",
  "acct.token": "令牌 {time}",
  "acct.tokenExpiring": "令牌将在 {min} 分钟后过期",
  "time.minutes": "{count} 分钟",
  "time.hours": "{count} 小时",
  "time.days": "{count} 天",
  "acct.noExpiry": "令牌没有报告有效期",
  "acct.coolUntil": "冷却至 {time}",
  "acct.holdUntil": "暂停至 {time}",
  "acct.restrictedUntil": "被上游限制，直至 {time}",
  "acct.restrictedHint": "上游已限制此账号（11140：账号异常）。账号池每六小时重试一次。请前往 WorkBuddy 官方后台提交申诉。",
  "badge.restricted": "已限制",
  "acct.signInRefused": "请通过「添加账号」重新登录。",
  "acct.hits": "已触发 {hits} 次限流",
  "acct.choose": "使用哪个账号的额度",
  "acct.automatic": "自动选择（按使用方式）",
  "acct.unavailable": "所选账号暂不可用（自动切换）",
  "acct.expired": "登录已过期",
  "acct.archivedHint": "桌面应用已无此账号的登录文件。账号池将使用已保存的令牌，直至令牌过期。可在 WorkBuddy 中重新登录以续期。",
  "acct.choiceCredits": "{label} · {credits} 积分",
  "badge.preferred": "已选",
  "acct.off": "已停用",
  "acct.switchOn": "重新使用该账号",
  "acct.inPool": "参与轮换",
  "acct.switchOff": "暂时不使用该账号",
  "acct.remove": "移除",
  "acct.removeHint": "将账号移出账号池；可在「已移除的账号」中恢复。",
  "acct.delete": "删除",
  "acct.deleteConfirm": "删除 {name} 的本机登录和归档？重新扫描无法恢复。",
  "acct.deleteConfirmAgain": "确认",
  "acct.stateError": "账号设置失败：{message}",
  "pool.switchedOff": "{count} 个已停用",
  "removed.title": "已移除的账号",
  "removed.restore": "恢复",
  "acct.modelCool": "{model} 冷却至 {time}",
  "credits.title": "积分",
  "credits.limits": "使用限额",
  "credits.resetsAt": "{time} 重置",
  "checkin.today": "今日 +{credit} 积分",
  "credits.unavailable": "无法读取积分",
  "credits.package": "{remain} / {size}",
  "credits.monthly": "月包",
  "credits.refreshAt": "{time} 刷新",
  "credits.expiresAt": "{date} 过期",
  "credits.noExpiry": "不过期",
  "credits.expiringSoon": "{amount} 积分将在 3 天内过期",
  "credits.planQuota": "套餐内积分",
  "credits.addOnQuota": "资源包积分",
  "credits.expand": "展开",
  "credits.collapse": "收起",
  "credits.keepAtLeast": "至少保留",
  "credits.keepUnit": "积分",
  "credits.keepSave": "保存",
  "credits.keepHint": "余额达到此值后，账号池将停止使用该账号。",
  "credits.keepBadge": "最低保留 {credits}",
  "checkin.title": "每日签到",
  "checkin.streak": "连签 {days} 天",
  "checkin.daily": "每天 +{credit} 积分",
  "checkin.bonus": "第 {days} 天额外 +{credit}",
  "checkin.claimed": "已领取 +{credit} 积分",
  "checkin.claiming": "签到中…",
  "models.serviceModels": "该服务的模型",
  "models.fetchModelList": "获取列表",
  "models.modelsLoading": "正在获取模型列表…",
  "models.searchModel": "搜索模型…",
  "models.selectAll": "全选",
  "models.deselectAll": "取消全选",
  "models.modelConfigurations": "模型设置",
  "models.searchChosen": "搜索已添加模型…",
  "models.noModelsChosen": "请至少选择一个模型。",
  "models.noChosenMatch": "没有匹配的已选模型。",
  "models.removeModel": "移除模型",
  "models.advanced": "高级",
  "models.alias": "别名",
  "models.aliasPlaceholder": "例如：fast",
  "models.aliasHelp": "用于模型列表显示；请求仍使用模型 ID。",
  "models.window": "上下文窗口",
  "models.windowFollows": "默认跟随模型目录；输入自定义值后固定为该值。",
  "models.maxOutput": "最大输出",
  "models.outputHelp": "单次模型回复的最大长度。",
  "doubao.outputBudget": "输出预算",
  "doubao.outputBudgetHelp": "作为长度提示发送，模型可能超出预算。",
  "models.overCeiling": "该模型最多接受 {limit}。较大的数值已忽略。",
  "models.levels": "思考等级",
  "models.defaultLevel": "默认思考等级",
  "models.capabilities": "附件",
  "models.imageInput": "图片",
  "models.empty": "模型目录中没有模型。",
  "models.noMatch": "没有匹配的模型。",
  "models.capped": "未发布",
  "models.cappedHint": "每个提供商最多发布 {count} 个模型。超出部分不会出现在模型选择器中。",
  "models.zeroEnabled": "至少启用一个模型才能保存。",
  "models.dirty": "有未保存的修改",
  "models.saving": "保存中…",
  "models.saved": "模型选择已保存",
  "models.saveError": "保存失败：{message}",
  "models.declarationFailed": "设置已保存，模型声明更新失败。请重新加载插件后重试。",
  "models.conflict": "其他窗口已修改 {model} 的同一项设置。点击“放弃修改”可载入已保存的值。",
  "models.listChanged": "模型列表已变化，请核对后重新保存。",
  "models.reload": "模型列表已变化。请重新加载插件以同步。",
  "models.addressDrift": "对外公布的地址与本次运行绑定的地址不一致。请重新加载插件。",
  "dist.title": "账号使用方式",
  "list.title": "账号排序",
  "list.default": "默认",
  "list.token": "令牌",
  "list.credits": "积分",
  "list.name": "名称",
  "list.tokenAsc": "令牌到期正序，切换为倒序",
  "list.tokenDesc": "令牌到期倒序，切换为正序",
  "list.creditsDesc": "积分倒序，切换为正序",
  "list.creditsAsc": "积分正序，切换为倒序",
  "list.nameAsc": "名称正序，切换为倒序",
  "list.nameDesc": "名称倒序，切换为正序",
  "list.expand": "全部展开",
  "list.collapse": "全部折叠",
  "dist.priority": "优先使用",
  "dist.roundRobin": "轮流使用",
  "dist.expiry": "优先使用临期积分",
  "dist.hintPriority": "从选中账号向下使用，不可用时切换，末尾接回顶部。",
  "dist.hintRoundRobin": "将请求分配到各个账号。",
  "dist.hintExpiry": "优先消耗即将到期的一次性积分。",
  "dist.hintSourcePriority": "从选中账号向下使用，不可用时切换，末尾接回顶部。",
  "dist.hintSourceRoundRobin": "将请求分配到各账号；已选账号优先。",
  "dist.hintSourceExpiry": "优先使用临期积分；已选账号优先。",
  "auto.title": "自动签到",
  "auto.on": "开启",
  "auto.off": "关闭",
  "auto.perAccountDevice": "账号独立签到",
  "auto.perAccountDeviceHint": "开启后，每个 Trae 账号使用独立且稳定的设备号，可分别签到；关闭后共用桌面设备号，每台设备每天只能有一个账号领取。",
  "composer.title": "输入框积分",
  "composer.hint": "选中本插件模型时，输入框左侧显示当前账号积分。点击读数后可以更换账号。",
  "composer.show": "显示积分",
  "composer.hide": "隐藏积分",
  "auto.hours": "北京时间",
  "auto.hoursHint": "9,21",
  "auto.hoursSave": "保存时间",
  "auto.runNow": "立即运行",
  "auto.runNowHint": "执行与定时签到相同的任务。",
  "auto.running": "运行中…",
  "auto.lastManual": "上次手动运行（{slot}） · {count} 个账号",
  "auto.lastAuto": "上次运行（{slot}） · {count} 个账号",
  "auto.lastFailedAt": "上次运行（{slot}）失败：{message}",
  "auto.neverRun": "暂无运行记录",
  "auto.rowWorkbuddy": "WorkBuddy",
  "auto.rowTravel": "猫猫旅行",
  "auto.rowTrae": "Trae",
  "auto.rowDoubao": "豆包工作",
  "auto.rowCounts": "{label}：领取 {claimed} · 跳过 {skipped} · 失败 {failed}",
  "auto.rowGrowth": "成长：连登 {streak} 档 · 抽奖 {lottery} 次 · 失败 {failed} 次",
  "auto.rowTravelCounts": "{label}：派出 {departed} · 领奖 {claimed}",
  "auto.rowTravelAutoCounts": "{label}：派出 {departed} · 领奖 {claimed} · 失败 {failed}",
  "auto.hint": "按设定时间为 WorkBuddy、Trae 国内桌面账号和豆包工作签到，并领取 WorkBuddy 连登奖励。连登奖励可能消耗补签卡和抽奖次数；猫猫旅行仅限国内账号。已领取的时段会跳过，遗漏的时段将在当天后续运行中补领。",
  "auto.rowKeepAlive": "令牌保活 {when}：刷新 {refreshed} 个 · 已是最新 {fresh} 个 · 失败 {failed} 个 · 无刷新令牌 {noToken} 个",
  "keepAlive.runNow": "立即刷新",
  "keepAlive.running": "刷新中…",
  "keepAlive.label": "登录续期",
  "keepAlive.hint": "续期插件管理的登录。桌面应用管理的登录由原应用续期。",
  "growth.claim": "领取",
  "growth.calendar": "本月登录",
  "growth.loggedIn": "已登录",
  "growth.notLoggedIn": "未登录",
  "growth.futureDay": "尚未到来",
  "growth.makeup": "补签此日",
  "growth.makeupConfirm": "消耗 1 张补签卡，补签 {date}？",
  "growth.destination": "旅行地点",
  "growth.depart": "派遣旅行",
  "growth.travelSent": "已派遣旅行",
  "growth.makeupDone": "补签完成",
  "growth.departConfirm": "派往「{place}」？将使用 1 次今日旅行机会。",
  "growth.travelClaim": "领取旅行积分",
  "growth.travelLimit": "今日旅行次数已达上限",
  "growth.travelArrived": "已到达",
  "growth.travelReady": "待出发",
  "growth.traveling": "旅行中 · {place} · {time} 到达",
  "growth.draw": "抽奖 · 剩余 {count} 次",
  "growth.drawConfirm": "将消耗 1 次抽奖机会，确认抽奖？",
  "growth.confirmTitle": "确认操作",
  "growth.confirm": "确认",
  "growth.cancel": "取消",
  "growth.actionDone": "操作完成 · +{credit} 积分",
  "growth.refreshFailed": "成长状态刷新失败",
  "growth.physicalPrize": "请在官方成长中心填写收货地址。",
  "growth.runConfirm": "为启用的账号执行旅行和成长奖励？可能消耗当日旅行次数、补签卡和全部抽奖次数。",
  "auto.enableConfirm": "开启定时领取？启用 WorkBuddy 时，每轮可能派遣旅行、消耗补签卡并耗尽全部抽奖次数。",
  "auto.runConfirm": "立即签到并领奖？WorkBuddy 可能派遣旅行、消耗补签卡并耗尽全部抽奖次数。",
  "growth.title": "成长中心",
  "growth.running": "运行中…",
  "growth.read": "读取状态",
  "growth.reading": "读取中…",
  "growth.readHint": "刷新连登档位和可领取奖励",
  "growth.detailsFailed": "部分详情读取失败",
  "growth.run": "立即执行",
  "growth.runHint": "执行猫猫旅行和成长奖励",
  "growth.stateNone": "尚未读取状态",
  "growth.stateStale": "上次运行后状态已过期。请重新读取。",
  "growth.stateSummary": "{accounts} 个账号 · 可兑换 {tiers} 档 · 补签卡 {cards} 张 · 抽奖 {chances} 次",
  "growth.groupCount": "{count} 个账号",
  "growth.stateFailed": "{failed} 个账号的数据无法读取",
  "growth.rowDays": "连登 {days} 天",
  "growth.rowSummary": "连登 {days} 天 · 距下一档还差 {remaining} 天",
  "growth.rowHold": "可兑换 {tiers} 档 · 补签卡 {cards} 张 · 抽奖 {chances} 次",
  "growth.rowHoldNoLottery": "可兑换 {tiers} 档 · 补签卡 {cards} 张",
  "growth.rowTiers": "连登档位",
  "growth.tierDays": "{days} 天",
  "growth.rowTier": "{days} 天 · +{credit} 积分 +{energy} 能量",
  "growth.tierClaimed": "已领取",
  "growth.tierLocked": "未解锁",
  "growth.rowNothing": "暂无可领取项",
  "growth.rowFailed": "无法读取此账号",
  "growth.onlyWorkbuddy": "成长中心仅适用于 WorkBuddy 账号。",
  "growth.runNone": "本次运行未领取到奖励",
  "growth.runLine": "{when} · +{credit} 积分 · 补签 {makeup} · 连登 {streak} · 抽奖 {lottery}",
  "growth.runFailed": "{when}：{failed} 个步骤失败",
  "growth.busy": "签到任务正在运行，请等待完成。",
  "auto.badHours": "请输入 0–23 的整数小时，例如 9 或 9,21。",
  "check.title": "连接检查",
  "check.details": "详细信息",
  "check.running": "正在检查连接…",
  "check.pass": "通过",
  "check.fail": "未通过",
  "foot.shim": "端点",
  "foot.shimOff": "未监听",
  "foot.rosterStale": "{region} 状态异常：{detail}",
  "foot.npm": "npm",
  "foot.github": "GitHub",
  "foot.docs": "文档",
  "foot.license": "许可",
  "err.bridge": "面板连接不可用。",
  "err.busy": "面板正在执行其他操作。请等待完成。",
  "err.stale": "插件已重新加载。请刷新以获取当前数据。",
  "tag.free": "免费",
  "tag.rate": "x{rate}",
  "tag.membership": "需会员",
  "state.loading": "加载中…",
  "state.refreshing": "检测中…",
  "probe.pending": "读取中…",
  "btn.refreshing": "刷新中…",
  "models.staleSelection": "{region} 的已选模型包含已下线项。当前显示完整模型列表，请重新选择并保存。",
};

var locale = document.documentElement.lang || "zh-CN";
var TABLE = locale === "en" ? EN : ZH;
function t(key, vars) {
  var text = TABLE[key] !== undefined ? TABLE[key] : (EN[key] !== undefined ? EN[key] : key);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, function (match, name) {
    return vars[name] === undefined ? match : String(vars[name]);
  });
}

// Doubao's quota API reports these labels in Chinese; show English names in the
// English panel instead of leaving them untranslated.
var DOUBAO_EN_LABELS = {
  "积分": "Credits",
  "会员": "Membership",
  "创作额度包": "Creation packs",
  "活动赠送": "Rewards",
  "基础额度": "Base credits",
  "加购额度": "Top-up credits",
  "5 小时额度": "5-hour limit",
  "每周额度": "Weekly limit",
  "每月额度": "Monthly limit",
  "月度积分": "Monthly credits",
  "签到奖励": "Check-in reward",
  "创作积分": "Creation credits",
  "订阅": "Subscription",
  "企业": "Enterprise",
};
function doubaoPanelLabel(value) {
  return TABLE === EN && typeof value === "string" && DOUBAO_EN_LABELS[value] ? DOUBAO_EN_LABELS[value] : value;
}

// ---------------------------------------------------------------- helpers

function $(id) { return document.getElementById(id); }

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function iconLabel(node, label) {
  node.textContent = "";
  node.className += node.className.includes("icon-only") ? "" : " icon-only";
  node.appendChild(el("span", "sr-only", label));
  node.title = label;
}

function helpNote(label, text, id) {
  var details = el("details", "help-note");
  var trigger = el("summary", "ic-info");
  iconLabel(trigger, label);
  if (id) {
    trigger.id = id;
    details.open = openAccountNotes.has(id);
    trigger.addEventListener("click", function (event) {
      event.preventDefault();
      details.open = !details.open;
      if (details.open) openAccountNotes.add(id);
      else openAccountNotes.delete(id);
    });
  }
  details.appendChild(trigger);
  details.appendChild(el("p", "help-content", text));
  return details;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function show(node, visible) { node.hidden = !visible; }

function num(value, fallback) {
  var n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function formatStamp(iso) {
  if (!iso) return "";
  var d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function formatDayStamp(ms) {
  var d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  // A pool can be good for a year or more, and "10-21" alone reads as this
  // year; the year shows up only when it is not the one on screen now.
  var now = new Date();
  var text = String(d.getMonth() + 1) + "-" + String(d.getDate());
  return d.getFullYear() === now.getFullYear() ? text : d.getFullYear() + "-" + text;
}

function tokenExpiryMs(value) {
  return value ? new Date(value).getTime() : NaN;
}

function tokenChip(expiry) {
  var remaining = tokenExpiryMs(expiry) - Date.now();
  if (!Number.isFinite(remaining)) return el("span", null, t("acct.noExpiry"));
  if (remaining <= 0) return el("span", "finding-fail", t("source.expired"));
  var minutes = Math.ceil(remaining / 60000);
  if (minutes <= 10) return el("span", "finding-fail", t("acct.tokenExpiring", { min: minutes }));
  var hours = Math.round(minutes / 60);
  var time = minutes < 60 ? t("time.minutes", { count: minutes })
    : hours < 48 ? t("time.hours", { count: hours }) : t("time.days", { count: Math.round(hours / 24) });
  return el("span", null, t("acct.token", { time: time }));
}

/**
 * The chips one roster row carries.
 *
 * `tone` picks the colour; the caller renders each one as a badge.
 */
function tagOf(model) {
  var out = [];
  if (model.multiplier === 0) out.push({ text: t("tag.free"), tone: "free" });
  else if (typeof model.multiplier === "number") {
    out.push({ text: t("tag.rate", { rate: model.multiplier.toFixed(2) }), tone: "" });
  }
  if (model.requiredPlans && model.requiredPlans.length > 0) {
    out.push({ text: t("tag.membership"), tone: "", title: model.requiredPlans.join(" / ") });
  }
  return out;
}

/**
 * The banner text currently shown, so a later pass can tell its own message
 * from one another action put up (or cleared).
 */
var bannerText = "";

/**
 * Show the banner. A failure reaching the panel arrives wrapped in whatever
 * envelope the bridge used; the reason itself is what the user needs, so the
 * envelope is stripped here once instead of at every call site.
 */
function note(message, kind) {
  var banner = $("banner");
  if (!message) { show(banner, false); banner.textContent = ""; bannerText = ""; return; }
  banner.textContent = String(message)
    .replace(/^Error invoking remote method '[^']*':\s*/, "")
    .replace(/^Error:\s*/, "");
  bannerText = banner.textContent;
  banner.className = kind === "warn" ? "banner warn" : kind === "success" ? "banner success" : "banner";
  show(banner, true);
}

function announce(message) {
  var live = $("live");
  live.textContent = "";
  window.setTimeout(function () { live.textContent = message; }, 20);
}

// ------------------------------------------------------------------- state

var state = null;
var activeRegion = "cn";
/** Trae's and Qoder's own region rows; WorkBuddy's stays in `activeRegion`. */
var activeSourceRegion = { trae: "cn", qoder: "cn" };

/** The region one source's page currently shows. */
function activeRegionOf(source) {
  return source === "workbuddy" ? activeRegion : (activeSourceRegion[source] || "cn");
}

/** Remember one source's region; the draft follows it (see renderModels). */
function setActiveRegion(source, region) {
  if (source === "workbuddy") activeRegion = region;
  else activeSourceRegion[source] = region;
}
/**
 * Unsaved model edits, one per page (source + region).
 *
 * A single slot threw the edits away the moment the user looked at another page:
/**
 * The growth centre's last read, and whether one is in flight.
 *
 * The host keeps the result and hands it back with the status document, so a
 * repaint or a fresh panel paints the figures it already has; a *read* is only
 * issued when those figures are gone or old. Holding the read only here meant
 * every panel reload asked the user to go press a button to see what had just
 * been on screen.
 */
var growthState = null;
var growthReading = false;
/** The account whose delete button is armed, and the timer that disarms it. */
var pendingDelete = null;
var deleteTimer = 0;
var growthReadEpoch = 0;
/** How long a read stays current before entering the page refreshes it. */
var PANEL_STALE_MS = 2 * 60 * 1000;

/** A completed run may have spent rewards still shown in the cache. */
function growthRanSinceRead() {
  var last = growthLastRun();
  return last !== null && Date.parse(last.at) > growthState?.readAt;
}

function growthStale() {
  var readAt = growthState?.readAt;
  return typeof readAt !== "number" || growthRanSinceRead() || Math.abs(Date.now() - readAt) > PANEL_STALE_MS;
}
/** Which growth rows are expanded, keyed by account id. */
var openGrowth = {};
var growthDestinations = new Map();

/** One editable draft per source and account or region. */
var drafts = {};
/** model id -> { enabled, alias, window, output, images, levels, defaultLevel, open } */
var draft = null;
/** The page `draft` belongs to, so discarding drops that page's edits alone. */
var draftSlot = null;
var busy = null;           // id of the control awaiting a response
var checkinBusy = null;
// Set when the host answers "still running" to a batch claim. The polling loop
// clears the banner once the pass lands, so it does not say "checking in" for
// the rest of the session.
var checkinBusyNote = false;
/** Set while a panel login is waiting on the browser, so its button reads as busy. */
var loginBusy = false;
var loginSource = "workbuddy";
/** The URL of the login in flight, so the button can offer it again. */
var loginUrl = "";
/** Timer id of the poll loop; cleared when a login ends or the page goes away. */
var loginTimer = 0;
var doctorResult = null;
/** Hours text typed but not yet saved, so a poll cannot overwrite it. */
var autoHoursDraft = null;
var openCredits = {};
var openAccounts = new Set();
var openAccountNotes = new Set();
var ACCOUNT_SORTS = ["default", "tokenAsc", "tokenDesc", "creditsDesc", "creditsAsc", "nameAsc", "nameDesc"];
var ACCOUNT_SORT_KEY = "wtq-pool.account-sort";
var accountSort = "default";
try {
  var savedSort = window.localStorage.getItem(ACCOUNT_SORT_KEY);
  if (ACCOUNT_SORTS.includes(savedSort)) accountSort = savedSort;
} catch { /* An embedded panel can have storage disabled. */ }
/** The warning the header banner is currently showing, so it can be cleared. */
var headerWarning = "";
var reserveDrafts = {};

// ----------------------------------------------------------------- render

function regionLabel(region, short) {
  if (region === "global") return t("region.global");
  return t(short ? "region.cnShort" : "region.cn");
}

function accountsOf(region) {
  return (state && state.accounts ? state.accounts : []).filter(function (a) { return a.region === region; });
}

/**
 * A rate limit, as opposed to a hold the pool decided on its own.
 *
 * `cooling` is set for all three states, so a summary that counts it directly
 * tells the user to wait out a window that does not exist: a refused sign-in
 * needs a fresh login and a vendor restriction needs an appeal. Three summary
 * lines counted it directly and each read "cooling" over a parked account.
 */
function isCooling(account) {
  return account.cooling === true && account.hold !== "session" && account.hold !== "restricted";
}



function modelsOf(region) {
  return (state && state.models ? state.models : []).filter(function (m) { return m.region === region; });
}

function renderHeader() {
  var workbuddy = activeSource === "workbuddy";
  var doubao = activeSource === "doubao";
  var current = doubao ? state?.doubao : workbuddy ? state : state?.[activeSource];
  var accounts = current?.accounts || [];
  // A held sign-in is not a rate limit: counting it as cooling understated how
  // many accounts the pool had actually lost, and the summary read "0 cooling"
  // over a pool where half the rows could not answer.
  // Three states, three counts: a refused sign-in, a vendor restriction and a
  // rate limit all read as `cooling` upstream, and lumping them together told
  // the user to wait out a window that does not exist.
  var cooling = accounts.filter(isCooling).length;
  var refused = accounts.filter(function (a) { return a.hold === "session"; }).length;
  var restricted = accounts.filter(function (a) { return a.hold === "restricted"; }).length;
  // A pool whose every account is refused, restricted or switched off has
  // nobody to serve a turn, so the dot must not read healthy just because none
  // of them is cooling.
  var healthy = doubao
    ? sourceOn("doubao") && current?.activeAccountId && !current.error
      && current.models?.some(function (model) { return model.enabled; })
    : accounts.some(function (a) {
      return !a.disabled && !a.expired && !isCooling(a) && a.hold !== "session" && a.hold !== "restricted";
    });
  var refreshing = state !== null && state.refreshing === true;
  var dot = $("healthDot");
  dot.className = "dot " + (state === null ? "idle" : (healthy ? "ok" : "idle")) + (refreshing ? " busy" : "");
  // The progress line hangs off the fixed header, so the poll loop never
  // restarts its animation — the class only comes and goes.
  $("topBar").classList.toggle("refreshing", refreshing || busy === "refresh");

  $("barTitle").textContent = "WTQ Pool";
  var sub = state === null
    ? t("state.loading")
    : t("pool.summary", { count: accounts.length, cooling: cooling })
      + (refused > 0 ? " · " + t("pool.refused", { count: refused }) : "")
      + (restricted > 0 ? " · " + t("pool.restricted", { count: restricted }) : "");
  if (current && !workbuddy) {
    sub = t("source.accountCount", { count: accounts.length });
    var selected = doubao && !current.automatic && accounts.find(function (account) { return account.id === current.activeAccountId; });
    if (selected) sub += " · " + selected.label;
  }
  // The first paint comes from cache while detection runs behind it, so say so
  // instead of leaving the user to wonder why the numbers are not final yet.
  if (state && state.refreshing === true) sub = sub + " · " + t("state.refreshing");
  $("barSub").textContent = sub;

  show($("rescanBtn"), !doubao);
  show($("resetBtn"), !doubao);
  iconLabel($("rescanBtn"), t("btn.rescan"));
  iconLabel($("resetBtn"), t("btn.reset"));
  iconLabel($("refreshBtn"), busy === "refresh" ? t("btn.refreshing") : t("btn.refresh"));
  $("rescanBtn").disabled = busy !== null || pageInteractionLocks > 0;
  $("resetBtn").disabled = busy !== null || pageInteractionLocks > 0;
  $("refreshBtn").disabled = busy !== null || pageInteractionLocks > 0 || (doubao && readingDoubaoAccounts.size > 0);
  // The host discovers a provider's models from this plugin's endpoint, so a
  // changed list usually lands by itself; the banner still fires when the
  // declaration could not be written at all, or when the saved selection no
  // longer matches the live roster (which is why a save can look ignored).
  //
  // Address drift outranks both: it is the state that surfaces to the user as
  // net::ERR_CONNECTION_REFUSED, and a model issue is invisible until it is
  // fixed anyway.
  var stale = state && state.staleSelectionRegions ? state.staleSelectionRegions : [];
  var warning = state && state.addressDrift === true ? t("models.addressDrift")
    : state && state.declaration && state.declaration.ok === false ? t("models.reload")
      : stale.length > 0 ? t("models.staleSelection", { region: regionLabel(stale[0], false) })
        : "";
  // Cleared, not just set: these conditions are all fixed from outside the panel
  // - a restart, a re-save - so a banner left standing after one of them goes
  // away would keep naming a problem the state document no longer reports. Only
  // the banner this pass itself last showed is cleared, so a message another
  // action put up is not wiped by the poll landing behind it.
  if (warning !== headerWarning || (warning !== "" && bannerText === "")) {
    headerWarning = warning;
    note(warning === "" ? null : warning, "warn");
  }
}

/** Whether one source is switched on in the document; an absent flag means off. */
function sourceOn(source) {
  return state !== null && state.enabled !== false && (state.sources || {})[source] === true;
}
/** The selected source: the top-level tab, one page of every view at a time. */
var activeSource = "workbuddy";
/** Which view page is on screen; the growth tab is hidden off WorkBuddy. */
var activeTab = "pool";

/**
 * Mirror the source tabs onto everything that is per source: the pool's three
 * groups and the one model page. The model page reads the selected source
 * itself (see modelPage), so switching a tab only has to name it.
 */
function renderSourceTabs() {
  var tabs = document.querySelectorAll("#sourceTabs .tab");
  for (var i = 0; i < tabs.length; i += 1) {
    var on = tabs[i].getAttribute("data-source") === activeSource;
    tabs[i].classList.toggle("active", on);
    tabs[i].setAttribute("aria-pressed", on ? "true" : "false");
  }
  var groups = document.querySelectorAll("#poolView .source-group");
  for (var j = 0; j < groups.length; j += 1) {
    groups[j].hidden = groups[j].getAttribute("data-source") !== activeSource;
  }
  show($("keepAliveCard"), activeSource === "workbuddy");
  show($("composerCard"), true);
  renderHeader();
  renderModelRegionTabs();
  renderModels();
  renderFooter();
  // The growth page is WorkBuddy's, so leaving that source has to take its tab
  // with it and drop back to the pool rather than leave a selected tab whose
  // view is the one just hidden.
  labelTabs();
  if (activeSource !== "workbuddy" && activeTab === "growth") selectTab("pool");
}

/**
 * Every region a source can have. The document lists only the active ones, and
 * a parked region has to stay visible - otherwise its own switch is the only
 * way back and it would have disappeared with the region.
 */
var SOURCE_REGIONS = { workbuddy: ["cn", "global"], trae: ["cn", "ai"], qoder: ["cn", "global"], doubao: ["work"] };

/** Each source's display name, so its switch says which source it turns off. */
var SOURCE_TITLES = {
  workbuddy: "workbuddy.title",
  trae: "trae.title",
  qoder: "qoder.title",
  doubao: "doubao.title",
};

/** Whether the user parked one region (国内版 / 国际版) of one source. */
function regionParked(source, region) {
  var parked = state && state.disabledRegions ? state.disabledRegions : [];
  return parked.indexOf(source + ":" + region) >= 0;
}

/** Park or unpark one source region; the plugin stops or starts that gateway. */
function setRegionEnabled(source, region, enabled) {
  return runBusy("region", function () {
    return invoke("xd.setRegionEnabled", { source: source, region: region, enabled: enabled });
  }).catch(function () {});
}

/** The 停用 / 启用 button a region carries at the bottom right of its content. */
function regionToggle(source, region) {
  var parked = regionParked(source, region);
  var name = sourceRegionLabel(region);
  var button = el("button", "small " + (parked ? "primary" : "park"),
    parked ? t("region.unpark", { region: name }) : t("region.park", { region: name }));
  button.type = "button";
  button.disabled = busy !== null;
  button.addEventListener("click", function () { setRegionEnabled(source, region, parked); });
  return button;
}

/**
 * A parked region's notice and its switch.
 *
 * The tag is a parameter rather than fixed because this block lands in two kinds
 * of container: the accounts column is a `div`, while the model roster is a
 * `ul` and only accepts list items.
 */
function parkedRegionBlock(source, region, tag) {
  var block = el(tag || "div", "empty");
  block.appendChild(el("p", null, t("region.parked", { region: sourceRegionLabel(region) })));
  block.appendChild(regionToggle(source, region));
  return block;
}

/** The bottom of one region's content: the switch that parks it. */
function regionFoot(source, region) {
  var foot = el("div", "region-foot");
  foot.appendChild(regionToggle(source, region));
  return foot;
}

/**
 * The bottom of one source's content: the switch that turns the whole source
 * off. It sits with the region switch rather than beside the title, where one
 * stray click switched three sources' worth of gateways off.
 */
function sourceFoot(source) {
  var foot = el("div", "source-switch");
  foot.appendChild(sourceToggle(source, sourceOn(source)));
  return foot;
}

/**
 * The region pills of one source: one entry per active region, with that
 * region's account count. Clicking one shows that region's accounts (and, for
 * WorkBuddy, that region's model roster).
 */
function fillRegionNav(nav, source, regions, accounts, active) {
  clear(nav);
  nav.setAttribute("role", "group");
  nav.setAttribute("aria-label", t("tabs.regions"));
  regions.forEach(function (region) {
    var on = region === active;
    var button = el("button", on ? "active" : "");
    button.id = (nav.id || source + "-regions") + "-" + region;
    button.type = "button";
    button.disabled = busy !== null;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.textContent = sourceRegionLabel(region);
    if (regionParked(source, region)) button.appendChild(el("span", "muted", " " + t("region.parkedShort")));
    var count = accounts.filter(function (account) { return account.region === region; }).length;
    button.appendChild(el("span", "muted", " " + count));
    button.addEventListener("click", function () {
      setActiveRegion(source, region);
      render();
    });
    nav.appendChild(button);
  });
  return nav;
}

/** A fresh region row for a page that is rebuilt on every render. */
function sourceRegionNav(source, regions, accounts) {
  return fillRegionNav(el("div", "regions"), source, regions, accounts, activeRegionOf(source));
}

function sourcePreferredPicker(source, region, accounts) {
  var preferred = state[source]?.preferred?.[region] || "";
  return accountPicker(source, accounts, "sourceAccountChoice-" + source + "-" + region, preferred, function (id) {
    setPreferredSourceAccount(source, region, id);
  });
}

function accountPicker(source, accounts, id, preferred, onChange) {
  var card = el("div", "card");
  var label = el("label", "field-label", t("acct.choose"));
  label.htmlFor = id;
  var picker = el("select", "text-input");
  picker.id = id;
  picker.setAttribute("aria-label", label.textContent);
  var automatic = el("option", null, t("acct.automatic"));
  automatic.value = "";
  picker.appendChild(automatic);
  var selectable = source === "workbuddy" ? accounts.filter(function (row) { return !row.disabled; }) : accounts;
  selectable.forEach(function (account) {
    var balance = accountBalance(account);
    var name = Number.isFinite(balance) ? t("acct.choiceCredits", { label: account.label, credits: formatCredits(balance) }) : account.label;
    var option = el("option", null, name);
    option.value = account.id;
    if (account.expired || account.disabled) {
      option.disabled = true;
      option.textContent = account.label + " · " + t(account.disabled ? "acct.off" : "acct.expired");
    }
    picker.appendChild(option);
  });
  if (preferred == null || (preferred && !selectable.some(function (account) { return account.id === preferred; }))) {
    var missing = el("option", null, t(preferred ? "acct.unavailable" : "doubao.choosePlaceholder"));
    missing.disabled = true;
    picker.prepend(missing);
    missing.selected = true;
  } else {
    picker.value = preferred;
  }
  picker.disabled = busy !== null || (!selectable.length && !preferred);
  picker.addEventListener("change", function () { onChange(picker.value); });
  card.append(label, picker, distributionControl(source, accounts));
  return card;
}

/** Remember which account serves one source region. */
function setPreferredSourceAccount(source, region, accountId) {
  return runBusy("source-account", function () {
    return invoke("xd.preferSourceAccount", { source: source, region: region, accountId: accountId });
  }).catch(function () {});
}
function sourceRegionLabel(region) {
  if (region === "work") return t("doubao.title");
  return region === "cn" ? t("region.cn") : t("region.global");
}

/** WorkBuddy's region row, in the pool page's own markup. */
function renderRegionTabs() {
  // Every region the source has, not only the running ones: a parked region has
  // to keep its own pill, or its switch would be unreachable.
  var regions = sourceOn("workbuddy") ? SOURCE_REGIONS.workbuddy : [];
  if (regions.length === 0) { activeRegion = ""; clear($("regionTabs")); return; }
  if (regions.indexOf(activeRegion) < 0) activeRegion = regions[0];
  fillRegionNav($("regionTabs"), "workbuddy", regions, (state && state.accounts) || [], activeRegion);
}

function renderModelRegionTabs() {
  if (activeSource === "doubao") { clear($("modelRegionTabs")); return; }
  if (!sourceOn(activeSource)) { clear($("modelRegionTabs")); return; }
  var source = activeSource;
  var accounts = source === "workbuddy"
    ? ((state && state.accounts) || [])
    : (((state || {})[source] || {}).accounts || []);
  fillRegionNav($("modelRegionTabs"), source, SOURCE_REGIONS[source], accounts, activeRegionOf(source));
}
function renderWorkbuddyHead() {
  var host = $("workbuddyHead");
  clear(host);
  if (state === null) return;
  var accounts = state.accounts || [];
  host.appendChild(el("strong", null, t("workbuddy.title")));
  host.appendChild(el("span", "muted", t("source.accountCount", { count: accounts.length })));
  var actions = el("div", "source-head-actions");
  host.appendChild(actions);

  // Collecting every reward is the reason a multi-account pool exists, so it is
  // one button rather than a click per account card. It acts on the whole pool,
  // so it stays while any region still has a campaign and goes when none does.
  var offerCheckin = accounts.some(function (account) {
    return account.checkin && (account.checkin.active === true || account.checkin.todayCheckedIn === true);
  });
  var claimable = accounts.filter(function (account) {
    return account.disabled !== true && account.checkin && account.checkin.active === true
      && account.checkin.todayCheckedIn !== true;
  }).length;
  if (offerCheckin) actions.appendChild(checkinAllButton("workbuddy", claimable));

  // Adding an account from here, rather than only from the desktop app: a user
  // with no WorkBuddy install on this machine had no way into the pool at all.
  // It sits beside the check-in button because it is the other action that
  // concerns every account rather than one. While a login is waiting it offers
  // the link again — the browser tab is the easiest thing to lose, and a login
  // whose URL is gone looks broken rather than unfinished.
  var waiting = loginBusy && loginSource === "workbuddy";
  var addButton = el("button", "ghost small " + (waiting ? "is-busy" : "ic-plus"),
    waiting ? t("login.openAgain") : t("login.add"));
  addButton.type = "button";
  addButton.id = "loginAddBtn";
  addButton.title = t("login.addHint");
  addButton.disabled = busy !== null || checkinBusy !== null || (loginBusy && !waiting);
  addButton.addEventListener("click", function () {
    if (waiting) reopenLogin(addButton);
    else startLogin("workbuddy", addButton);
  });
  actions.appendChild(addButton);
}

/** The pool's health line, minus the head row's summary and check-in button. */
function renderPoolStrip() {
  var strip = $("poolStrip");
  clear(strip);
  var accounts = accountsOf(activeRegion);
  var refused = accounts.filter(function (a) { return a.hold === "session"; }).length;
  var restricted = accounts.filter(function (a) { return a.hold === "restricted"; }).length;
  var off = accounts.filter(function (a) { return a.disabled === true; }).length;
  // Only the accounts that can serve a turn right now are counted. A
  // switched-off account is not rate-limited, and a refused sign-in is parked,
  // so counting either would read "every account is rate-limited" over a row
  // that also said "1 switched off". A pool whose serving accounts are all
  // cooling really does pause, and one with nothing switched on says so on the
  // line below rather than here.
  var usable = accounts.filter(function (a) { return a.disabled !== true && !a.cooling; }).length;
  var noteText = accounts.length === 0
    ? ""
    : off === accounts.length
      ? t("pool.allSwitchedOff")
      : usable <= 0
        ? (restricted > 0 && refused === 0 ? t("pool.allRestricted") : refused > 0 ? t("pool.allRefused") : t("pool.allCooling"))
        : "";
  if (noteText) strip.appendChild(el("span", "muted", noteText));
  if (refused > 0) strip.appendChild(el("span", "finding-fail", t("pool.refused", { count: refused })));
  if (restricted > 0) strip.appendChild(el("span", "finding-fail", t("pool.restricted", { count: restricted })));
  if (off > 0) strip.appendChild(el("span", "muted", t("pool.switchedOff", { count: off })));
}

/**
 * The button that turns a whole source off.
 *
 * It sits at the bottom of that source's content rather than beside the title,
 * where a stray click cannot switch the gateways off, and it names the source so
 * it cannot be read as a region's switch.
 */
function sourceToggle(source, on) {
  var label = t(on ? "source.disable" : "source.enable", { source: t(SOURCE_TITLES[source]) });
  var button = el("button", "small " + (on ? "park" : "primary"), label);
  button.type = "button";
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.disabled = busy !== null || state?.enabled === false;
  button.addEventListener("click", function () {
    if (state?.enabled === false) return;
    setSource(source, !on);
  });
  return button;
}

function sourceHead(titleKey, count) {
  var head = el("div", "source-head");
  head.append(el("strong", null, t(titleKey)), el("span", "muted", t("source.accountCount", { count: count })), el("div", "source-head-actions"));
  return head;
}

function checkinAllButton(source, claimable, hint) {
  var running = checkinBusy === source;
  var button = el("button", "ghost small checkin-all " + (running ? "is-busy" : "ic-calendar"),
    t(running ? "pool.checkinAllBusy" : "pool.checkinAll"));
  button.type = "button";
  button.title = t(hint || "pool.checkinAllHint");
  button.disabled = busy !== null || checkinBusy !== null || claimable === 0;
  button.addEventListener("click", function () { claimSourceCheckins(source, button); });
  return button;
}

function sourceGroupHead(source, titleKey, count, claimable, offerCheckin) {
  var head = sourceHead(titleKey, count);
  var actions = head.querySelector(".source-head-actions");
  if (offerCheckin) actions.appendChild(checkinAllButton(source, claimable));
  var disabled = busy !== null || checkinBusy !== null || !sourceOn(source) || regionParked(source, activeRegionOf(source));
  if (source === "qoder") {
    var waiting = loginBusy && loginSource === source;
    var login = el("button", "ghost small " + (waiting ? "is-busy" : "ic-plus"), t(waiting ? "login.openAgain" : "login.add"));
    login.type = "button";
    login.disabled = disabled || (loginBusy && !waiting);
    login.addEventListener("click", function () { if (waiting) reopenLogin(login); else startLogin(source, login); });
    actions.appendChild(login);
  }
  var add = el("button", "ghost small " + (source === "trae" ? "ic-plus" : "ic-download"), t("source.manageAdd"));
  add.type = "button";
  add.title = t("source.manageAdd");
  add.disabled = disabled;
  add.addEventListener("click", function () { sourceAccountDialog(source); });
  actions.appendChild(add);
  return head;
}

/** Whether the account has an active or collected check-in. */
function checkinOffered(checkin) {
  return checkin !== undefined && checkin !== null
    && (checkin.active === true || checkin.todayCheckedIn === true);
}

function accountBalance(account) {
  return (account.credits || account.usage?.credits)?.total;
}

function sortedAccounts(accounts, order) {
  if (order === "default") return accounts;
  var direction = order.endsWith("Desc") ? -1 : 1;
  if (order.startsWith("name")) {
    var collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    return accounts.slice().sort(function (a, b) { return direction * collator.compare(a.label, b.label); });
  }
  var valueOf = order.startsWith("token") ? function (account) { return tokenExpiryMs(account.expiresAt); } : accountBalance;
  return accounts.slice().sort(function (a, b) {
    var left = valueOf(a), right = valueOf(b);
    if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
    if (!Number.isFinite(right)) return -1;
    return direction * (left - right);
  });
}

function setFoldLabel(button, expanded) {
  button.textContent = t(expanded ? "list.collapse" : "list.expand");
  button.setAttribute("aria-expanded", String(expanded));
}

function setAccountOpen(card, open) {
  card.open = open;
  if (open) openAccounts.add(card.dataset.accountKey);
  else {
    openAccounts.delete(card.dataset.accountKey);
    var credits = card.querySelector(".credits-inline.open");
    if (credits) setCreditsOpen(credits, card.dataset.accountKey, false);
  }
}

function accountDisclosure(source, account, status, showToken) {
  var key = sourceCheckinKey(source, account);
  var card = el("details", "card account" + (account.disabled || account.expired ? " card-off" : ""));
  card.dataset.accountKey = key;
  card.open = openAccounts.has(key);
  var summary = el("summary", "account-summary");
  summary.id = "account-summary-" + key;
  var name = el("span", "acct-label", account.label);
  name.title = account.label;
  summary.appendChild(name);
  if (account.app && account.app !== account.label) summary.appendChild(el("span", "muted", account.app));
  if (account.active || account.preferred || state?.[source]?.preferred?.[account.region] === account.id) {
    summary.appendChild(el("span", "badge next", t(account.active ? "badge.next" : "badge.preferred")));
  }
  if (status) summary.appendChild(status);
  if (showToken !== false && !account.expired) {
    var token = tokenChip(account.expiresAt);
    token.classList.add("acct-token");
    token.title = token.textContent;
    summary.appendChild(token);
  }
  var balance = accountBalance(account);
  var plan = account.usage?.plan?.name;
  var hasBalance = Number.isFinite(balance);
  var showPlan = !hasBalance && !!plan;
  var quota = el("span", "acct-balance" + (showPlan ? "" : " ic-coins"));
  var unit = t(showPlan ? "source.planTitle" : "credits.title");
  var value = hasBalance ? formatCredits(balance) : plan || "—";
  quota.title = unit + " " + value;
  quota.append(el("span", "sr-only", unit + " "), el("span", null, value));
  summary.appendChild(quota);
  card.appendChild(summary);
  summary.addEventListener("click", function (event) {
    // A poll can rebuild this row before the browser delivers its queued toggle event.
    event.preventDefault();
    setAccountOpen(card, !card.open);
    var group = card.closest(".source-group");
    if (group) {
      var fold = group.querySelector(".account-fold");
      if (fold) setFoldLabel(fold, !group.querySelector("details.account:not([open])"));
    }
  });
  return card;
}

function accountDeleteButton(source, account) {
  var doubao = source === "doubao";
  var key = sourceCheckinKey(source, account);
  var workbuddy = source === "workbuddy";
  var message = t(workbuddy ? "acct.deleteConfirm" : doubao ? "doubao.deleteConfirm" : "source.deleteSavedConfirm", { name: account.label });
  if (!workbuddy && account.local) message += " " + t("source.desktopRemains");
  var armed = pendingDelete === key;
  var label = t(armed ? "acct.deleteConfirmAgain" : "acct.delete");
  var button = el("button", "acct-delete" + (armed ? " confirming" : " ic-trash icon-only"));
  if (armed) button.textContent = label;
  button.id = "acct-" + key + "-delete";
  button.type = "button";
  button.setAttribute("aria-label", armed ? message : label + ": " + account.label);
  button.title = message;
  button.disabled = busy !== null || checkinBusy !== null || account.checkin?.running === true;
  button.addEventListener("click", function () {
    if (busy !== null || checkinBusy !== null) return;
    // Keep confirmation across polling redraws, scoped to this source and account.
    if (pendingDelete !== key) {
      pendingDelete = key;
      note(message, "warn");
      render();
      if (deleteTimer !== 0) clearTimeout(deleteTimer);
      deleteTimer = setTimeout(function () {
        deleteTimer = 0;
        if (pendingDelete !== key) return;
        pendingDelete = null;
        if (bannerText === message) note(null);
        render();
      }, 8000);
      return;
    }
    if (deleteTimer !== 0) { clearTimeout(deleteTimer); deleteTimer = 0; }
    pendingDelete = null;
    if (bannerText === message) note(null);
    if (workbuddy) {
      setAccountState(account.id, "deleted");
    } else if (doubao) {
      runBusy("doubao-delete", function () {
        return invoke("xd.doubao.deleteAccount", { accountId: account.id });
      }).catch(function () {});
    } else {
      runBusy("source-delete", function () {
        return invoke("xd.deleteSourceAccount", { source: source, accountId: account.id })
          .then(function (answer) { return answer.state; });
      }).catch(function () {});
    }
  });
  return button;
}

function accountStateButtons(source, region, account) {
  var off = account.disabled === true;
  var rowKey = source === "workbuddy" ? "acct-" + account.id : "acct-" + sourceCheckinKey(source, account);
  var controls = el("div", "acct-controls");
  var toggle = el("button", "acct-toggle" + (off ? "" : " on"));
  toggle.id = rowKey + "-toggle";
  toggle.type = "button";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", off ? "false" : "true");
  toggle.setAttribute("aria-label", t("acct.inPool") + ": " + account.label);
  toggle.title = off ? t("acct.switchOn") : t("acct.switchOff");
  toggle.disabled = busy !== null;
  toggle.appendChild(el("span", "acct-toggle-dot"));
  toggle.addEventListener("click", function () {
    setAccountState(account.id, off ? "enabled" : "disabled", source, region);
  });
  controls.appendChild(toggle);

  var remove = el("button", "acct-remove ic-minus");
  iconLabel(remove, t("acct.remove"));
  remove.id = rowKey + "-remove";
  remove.type = "button";
  remove.setAttribute("aria-label", t("acct.remove") + ": " + account.label);
  remove.title = t("acct.removeHint");
  remove.disabled = busy !== null;
  remove.addEventListener("click", function () {
    setAccountState(account.id, "removed", source, region);
  });
  controls.appendChild(remove);
  return controls;
}

/** One non-pool account card: its own quota figure and today's check-in. */
function sourceAccountCard(account, kind) {
  var inactive = account.disabled || account.expired;
  var status = inactive ? el("span", "badge off", t(account.disabled ? "acct.off" : "source.expired"))
    : account.usageError ? el("span", "finding-fail", t("source.quotaFailed"))
    : el("span", "badge ok", t("badge.healthy"));
  var card = accountDisclosure(kind, account, status);
  var head = el("div", "card-head");
  if (account.email) head.appendChild(el("span", "muted", account.email));
  head.appendChild(el("span", "region-tag", kind === "trae"
    ? (account.region === "ai" ? t("region.global") : t("region.cn"))
    : (account.region === "global" ? t("region.global") : t("region.cn"))));
  if (account.managed) head.appendChild(el("span", "badge", t("source.saved")));
  var controls = accountStateButtons(kind, account.region, account);
  if (account.managed) controls.appendChild(accountDeleteButton(kind, account));
  head.appendChild(controls);
  card.appendChild(head);
  if (account.refreshErrorReason === "missing-machine-id") card.appendChild(el("p", "hint finding-fail", t("source.renewMachineId")));
  else if (account.refreshError) card.appendChild(el("p", "hint finding-fail", t("source.renewFailed")));

  // Quota reads like the pool's own card and is drawn by the same code: every
  // credit pool is a row with its own expiry, which is the only place the
  // check-in reward's date exists. Trae's international region bills by plan
  // rather than by credits, so its card shows the plan name instead.
  var usage = account.usage || {};
  if (usage.credits) {
    // `keepEmpty`: a source account shows every pool the route named — Qoder's
    // 0/0 plan included, because that row is the one that says it never
    // expires. The expansion is the same one the pool's cards have.
    card.appendChild(creditsBlock(usage.credits, sourceCheckinKey(kind, account), { keepEmpty: true }));
  } else if (usage.plan || inactive || !account.usageError) {
    var plan = usage.plan || null;
    var quota = el("div", "credits");
    var quotaHead = el("div", "credits-head static");
    quotaHead.appendChild(el("span", "card-title", t("source.planTitle")));
    if (plan && plan.name) {
      quotaHead.appendChild(el("span", "credit-total", plan.name));
      if (plan.inTrial) quotaHead.appendChild(el("span", "badge free", t("source.planTrial")));
    } else {
      quotaHead.appendChild(el("span", "muted", t("source.quotaUnknown")));
    }
    quota.appendChild(quotaHead);
    card.appendChild(quota);
  }

  var checkin = account.checkin;
  if (kind === "trae" && account.checkinError) {
    var failedCheckin = el("div", "checkin");
    failedCheckin.appendChild(el("span", "card-title", t("checkin.title")));
    failedCheckin.appendChild(el("span", "hint finding-fail", account.checkinError));
    card.appendChild(failedCheckin);
  } else if (kind === "trae" && checkinOffered(checkin)) {
    var row = el("div", "checkin");
    row.appendChild(el("span", "card-title", t("checkin.title")));
    // Trae allows one check-in per device per day, so an account can be unclaimed
    // while this machine's turn is already spent: the badge and the button then
    // say so instead of offering a click the upstream will refuse (9095).
    var doneToday = checkin.todayCheckedIn === true;
    var deviceDone = doneToday !== true && checkin.deviceCheckedIn === true;
    var badgeClass = "badge " + (doneToday ? "free" : "next");
    row.appendChild(el("span", badgeClass, doneToday
      ? t("source.checkedIn")
      : deviceDone ? t("source.deviceCheckedIn") : t("source.claimable")));
    if (!doneToday && checkin.active && checkin.amount > 0) {
      row.appendChild(el("span", "muted", checkin.amount + " "
        + (checkin.unit === undefined || checkin.unit === "credits" ? t("credits.keepUnit") : checkin.unit)));
    }
    // The per-account claim the pool's own cards have; the source-wide button in
    // the head stays the one-click path for every account of this source.
    var busyHere = checkinBusy === sourceCheckinKey(kind, account);
    var idleLabel = doneToday ? t("btn.checkinDone")
      : deviceDone ? t("source.deviceCheckedIn") : t("btn.checkin");
    var checkedIn = doneToday || deviceDone;
    var claim = el("button", "small " + (busyHere ? "primary is-busy" : checkedIn ? "ic-check" : "primary ic-calendar"),
      busyHere ? t("checkin.claiming") : idleLabel);
    if (checkedIn) iconLabel(claim, idleLabel);
    claim.type = "button";
    claim.id = "checkin-" + sourceCheckinKey(kind, account);
    claim.setAttribute("aria-label", (busyHere ? t("checkin.claiming") : idleLabel) + ": " + account.label);
    claim.disabled = account.disabled === true || busyHere || checkinBusy !== null || busy !== null
      || checkin.active !== true || doneToday || deviceDone
      || account.expired === true;
    claim.addEventListener("click", function () { claimSourceCheckin(kind, account, claim); });
    row.appendChild(claim);
    card.appendChild(row);
  }
  return card;
}

/** One Trae/Qoder gateway row flattened for the model pickers. */
function traeQoderGatewayRows() {
  var out = [];
  var trae = (state && state.trae) || {};
  var qoder = (state && state.qoder) || {};
  (Array.isArray(trae.gateways) ? trae.gateways : []).forEach(function (gateway) {
    out.push({ source: "trae", key: "trae:" + gateway.region, region: gateway.region, port: gateway.port,
      roster: Array.isArray(gateway.roster) ? gateway.roster : [], selection: gateway.selection || null, lastError: gateway.lastError });
  });
  (Array.isArray(qoder.gateways) ? qoder.gateways : []).forEach(function (gateway) {
    out.push({ source: "qoder", key: "qoder:" + gateway.region, region: gateway.region, port: gateway.port,
      roster: Array.isArray(gateway.roster) ? gateway.roster : [], selection: gateway.selection || null, lastError: gateway.lastError });
  });
  return out;
}

/** The one gateway row serving a source's region; null when it has none. */
function sourceGatewayRow(source, region) {
  var rows = traeQoderGatewayRows().filter(function (row) {
    return row.source === source && row.region === region;
  });
  return rows.length > 0 ? rows[0] : null;
}

/** One gateway's column title: its region, then the port it serves on. */
function gatewayLabel(row) {
  var region = row.source === "trae"
    ? (row.region === "ai" ? t("region.global") : t("region.cn"))
    : (row.region === "global" ? t("region.global") : t("region.cn"));
  return region + " · " + row.port;
}

function modelPage() {
  var source = activeSource;
  // The plugin reports how many models one provider may declare, so the panel
  // never keeps a number of its own that a later change could disagree with.
  var cap = Number(state && state.modelCap) > 0 ? Number(state.modelCap) : 0;
  if (source === "workbuddy") {
    return {
      source: source,
      region: activeRegion,
      label: t("models.serviceModels"),
      list: modelsOf(activeRegion),
      selection: ((state || {}).selectionByRegion || {})[activeRegion] || {},
      key: activeRegion,
      error: "",
      cap: cap,
    };
  }
  if (source === "doubao") {
    var doubao = (state && state.doubao) || {};
    var directModels = Array.isArray(doubao.models) ? doubao.models.map(function (model) {
      return Object.assign({}, model, {
        nativeContextWindow: model.nativeContextWindow || model.contextWindow,
        nativeMaxOutputTokens: model.nativeMaxOutputTokens || model.maxTokens,
        contextWindowOptions: model.contextWindowOptions ?? model.contextLengthOptions,
        nativeSupportsImages: model.nativeImages ?? (model.images === true),
      });
    }) : [];
    var anchor = (doubao.accounts || []).find(function (account) { return account.id === doubao.activeAccountId; });
    return {
      source: source,
      region: "work",
      label: doubao.automatic && anchor ? t("doubao.title") + " · " + anchor.label : t("doubao.title"),
      list: directModels,
      selection: doubao.selection || { enabledModelIds: directModels.filter(function (model) { return model.enabled; }).map(function (model) { return model.id; }) },
      key: doubao.key || ("doubao:" + (doubao.activeAccountId || "none")),
      error: doubao.error || "",
      cap: 0,
    };
  }
  var row = sourceGatewayRow(source, activeRegionOf(source));
  if (row === null) {
    return { source: source, region: activeRegionOf(source), label: "", list: [], selection: {}, key: "", error: "", cap: cap };
  }
  return {
    source: source,
    region: row.region,
    label: gatewayLabel(row),
    list: row.roster,
    selection: row.selection || {},
    key: row.key,
    error: row.lastError || "",
    cap: cap,
  };
}

/** Per-source strings for the non-pool sections. */
var SOURCE_SECTIONS = {
  trae: { title: "trae.title", off: "trae.off",
    note: "source.traeSlots" },
  qoder: { title: "qoder.title", off: "qoder.off",
    note: "source.qoderSlots" },
};

var doubaoLoginTimer = 0;

var readingDoubaoAccounts = new Set();

/** Rows of one account list keyed by ID; each list object is indexed once. */
var accountRowsByList = new WeakMap();

function doubaoAccountById(id) {
  var accounts = state.doubao?.accounts;
  if (!accounts) return;
  var rows = accountRowsByList.get(accounts);
  if (!rows) {
    rows = new Map();
    accounts.forEach(function (row) { if (row && typeof row.id === "string") rows.set(row.id, row); });
    accountRowsByList.set(accounts, rows);
  }
  return rows.get(id);
}

/** Quota results arriving together repaint once per frame. */
var accountRenderQueued = false;

function queueAccountRender() {
  if (accountRenderQueued) return;
  accountRenderQueued = true;
  var flush = function () { accountRenderQueued = false; render(); };
  if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(flush);
  else if (typeof window.setTimeout === "function") window.setTimeout(flush, 0);
  else flush();
}

function applyDoubaoReading(row, reading) {
  row.quota = reading.quota;
  var currentAt = Date.parse(row.checkin?.checkedAt) || 0;
  var latestAt = Date.parse(reading.checkin?.checkedAt) || 0;
  if (!row.checkin?.running && latestAt >= currentAt) row.checkin = reading.checkin;
}

// A deletion can return an older balance for an account that stayed in the list.
function keepNewerDoubaoReadings(accounts) {
  accounts?.forEach(function (row) {
    var current = doubaoAccountById(row.id);
    if (Date.parse(current?.quota?.updatedAt) > (Date.parse(row.quota?.updatedAt) || 0)) {
      applyDoubaoReading(row, current);
    }
  });
}

async function refreshDoubaoQuota(accountId) {
  if (!pageIsVisible() || readingDoubaoAccounts.has(accountId)) return;
  readingDoubaoAccounts.add(accountId);
  try {
    var result = await invoke("xd.doubao.refreshQuota", { accountId: accountId });
    if (!pageIsVisible()) return;
    var latest = result.doubao.accounts[0];
    if (latest?.id !== accountId) return;
    var current = doubaoAccountById(accountId);
    if (!current || current.checkin?.running || busy === "checkin-" + sourceCheckinKey("doubao", current)) return;
    if (Date.parse(current.quota?.updatedAt) > Date.parse(latest.quota?.updatedAt)) return;

    applyDoubaoReading(current, latest);
    // A poll started before this row arrived may still carry the old balance.
    stateRevision += 1;
  } finally {
    readingDoubaoAccounts.delete(accountId);
  }
}

function refreshDoubaoAccounts(force) {
  if (!pageIsVisible() || activeSource !== "doubao" || !sourceOn("doubao") || (!force && activeTab !== "pool")) return;
  if (checkinBusy !== null) return;
  var accounts = state.doubao?.accounts || [];
  var fresh = Date.now() - PANEL_STALE_MS;
  var started = false;
  accounts.forEach(async function (account) {
    if (account.checkin?.running || busy === "checkin-" + sourceCheckinKey(activeSource, account)) return;
    if (!force && Date.parse(account.quota?.updatedAt) >= fresh) return;
    if (readingDoubaoAccounts.has(account.id)) return;
    started = true;
    try {
      await refreshDoubaoQuota(account.id);
    } catch (error) {
      var current = doubaoAccountById(account.id);
      if (current && activeSource === "doubao" && pageIsVisible()) note(current.label + " · " + error.message, "warn");
    } finally {
      if (readingDoubaoAccounts.size === 0 && pageIsVisible()) queueAccountRender();
    }
  });
  if (started) render();
}

function doubaoLoginActive(login) {
  return login?.state === "starting" || login?.state === "waiting";
}

function scheduleDoubaoLoginPoll() {
  if (doubaoLoginTimer || !pageIsVisible() || !doubaoLoginActive(state?.doubao?.login)) return;
  doubaoLoginTimer = window.setTimeout(async function () {
    if (!pageIsVisible()) { doubaoLoginTimer = 0; return; }
    var revision = stateRevision;
    try {
      var result = await invoke("xd.doubao.pollLogin");
      if (revision === stateRevision && pageIsVisible()) {
        adopt(result.state);
        if (!doubaoLoginActive(result.state.doubao?.login)) refreshDoubaoAccounts();
      }
    } catch (error) {
      if (revision === stateRevision && pageIsVisible()) note(error.message, "warn");
    } finally {
      doubaoLoginTimer = 0;
    }
    if (pageIsVisible()) render();
  }, 1500);
}

function updateDoubaoLogin(channel) {
  return runBusy("doubao-login", async function () {
    var login = await invoke(channel);
    var info = Object.assign({}, state.doubao, { login: login });
    adopt(Object.assign({}, state, { doubao: info }));
  }).catch(function () {});
}

function startDoubaoLogin() {
  return updateDoubaoLogin("xd.doubao.startLogin");
}

function cancelDoubaoLogin() {
  return updateDoubaoLogin("xd.doubao.cancelLogin");
}

function appendDoubaoNotice(host, message, summaryKey, id, className) {
  if (TABLE === EN && /\p{Script=Han}/u.test(message)) {
    host.classList.add("field-head");
    if (summaryKey) host.appendChild(el("span", className, t(summaryKey)));
    host.appendChild(helpNote(t("check.details"), message, id));
  } else {
    host.appendChild(el("span", className, message));
  }
}

function renderDoubaoStrip() {
  var host = $("doubaoStrip");
  clear(host);
  if (!state) return;
  var info = state.doubao || {};
  var accounts = info.accounts || [];
  var enabled = sourceOn("doubao");
  var login = info.login || {};
  var signingIn = doubaoLoginActive(login);
  var head = sourceHead("doubao.title", accounts.length);
  var actions = head.querySelector(".source-head-actions");
  if (enabled && accounts.length > 0) {
    var claimable = accounts.filter(function (account) {
      var flags = doubaoCheckinFlags(account.checkin, info.checkinSupported === false);
      return !flags.done && !flags.unavailable && account.checkin?.running !== true;
    }).length;
    var hint = info.checkinSupported === false ? "doubao.checkinBrowserUnavailable" : "pool.checkinAllHint";
    actions.appendChild(checkinAllButton("doubao", claimable, hint));
  }
  var add = el("button", "ghost small " + (signingIn ? "is-busy" : "ic-plus"), t(signingIn ? "doubao.openLogin" : "login.add"));
  add.type = "button";
  add.disabled = !enabled || busy !== null || checkinBusy !== null || (loginBusy && loginSource !== "doubao");
  add.addEventListener("click", startDoubaoLogin);
  actions.appendChild(add);
  if (signingIn) {
    var cancel = el("button", "ghost small", t("doubao.cancelLogin"));
    cancel.type = "button";
    cancel.disabled = busy !== null;
    cancel.addEventListener("click", cancelDoubaoLogin);
    actions.appendChild(cancel);
  }
  var fetching = busy === "fetch-doubao";
  var refresh = el("button", "ghost small " + (fetching ? "is-busy" : "ic-refresh"), t(fetching ? "btn.refreshing" : "doubao.refreshModels"));
  refresh.type = "button";
  refresh.disabled = !enabled || !info.activeAccountId || busy !== null;
  refresh.addEventListener("click", fetchModelList);
  actions.appendChild(refresh);
  host.appendChild(head);
  if (!enabled) {
    host.append(el("p", "hint", t("doubao.off")), sourceFoot("doubao"));
    return;
  }
  var message = signingIn ? login.message : info.error || (login.state === "error" && login.message) || (info.needsLogin && t("doubao.reconnect"));
  if (message) {
    var status = el("div", signingIn ? "hint" : "hint warn");
    if (signingIn || !info.error) {
      appendDoubaoNotice(status, message, signingIn ? "doubao.loginWaiting" : "doubao.loginFailed", "doubao-login-note");
    } else status.textContent = message;
    status.setAttribute("role", "status");
    host.appendChild(status);
  }
  if (accounts.length) {
    var rows = sortedAccounts(accounts.map(function (account) {
      var row = doubaoAccountRow(account);
      row.checkinSupported = info.checkinSupported !== false;
      return row;
    }), accountSort);
    var preferred = info.automatic ? "" : info.activeAccountId;
    var picker = accountPicker("doubao", rows, "sourceAccountChoice-doubao", preferred, function (accountId) {
      runBusy("doubao-account", function () { return invoke("xd.doubao.selectAccount", { accountId: accountId }); }).catch(function () {});
    });
    var list = el("div", "source-accounts");
    rows.forEach(function (account) {
      if (info.automatic) account.preferred = false;
      list.appendChild(doubaoAccountCard(account));
    });
    host.append(picker, list);
  }
  host.appendChild(sourceFoot("doubao"));
}

function doubaoAccountRow(account) {
  var quota = account.quota;
  var credits = quota && {
    total: quota.available,
    expiringSoon: quota.expiringSoon,
    packages: quota.windows.map(function (limit) {
      var pack = { packageName: limit.name, category: limit.category, limit: limit.limit, remain: limit.remaining, size: limit.total, unit: limit.unit };
      if (limit.resetAt) pack[limit.rolling ? "refreshAtMs" : "expiresAtMs"] = Date.parse(limit.resetAt);
      return pack;
    }),
  };
  return { id: account.id, label: account.label, preferred: account.active, credits: credits, checkin: account.checkin };
}

/** The states a saved Doubao Work check-in presents in the panel. */
function doubaoCheckinFlags(checkin, unsupported) {
  var saved = checkin || {};
  var done = saved.todayCheckedIn === true || saved.status === "success" || saved.status === "already";
  var rewardFailed = saved.code === "CHECKIN_REWARD_FAILED";
  var review = !done && (rewardFailed || saved.code === "CHECKIN_UNCONFIRMED" || saved.submitted === true);
  var reward = done ? saved.todayCredit ?? saved.reward : saved.dailyCredit ?? saved.reward;
  var unavailable = !done && (unsupported === true || (!review && saved.status === "unavailable"));
  return {
    done: done,
    rewardFailed: rewardFailed,
    review: review,
    unavailable: unavailable,
    reward: reward,
  };
}

function doubaoAccountCard(account) {
  var key = sourceCheckinKey("doubao", account);
  var saved = account.checkin || {};
  var flags = doubaoCheckinFlags(saved, account.checkinSupported === false);
  var done = flags.done;
  var rewardFailed = flags.rewardFailed;
  var review = flags.review;
  var unavailable = flags.unavailable;
  var running = saved.running === true || busy === "checkin-" + key
    || (checkinBusy === "doubao" && !done && !unavailable);
  var badge = null;
  if (done) badge = el("span", "badge free", t("source.checkedIn"));
  else if (rewardFailed) badge = el("span", "badge cool", t("doubao.rewardFailed"));
  else if (review) badge = el("span", "badge next", t("doubao.checkinReview"));
  else if (unavailable) badge = el("span", "badge off", t("doubao.checkinUnavailable"));
  else if (saved.status === "pending" && !running) badge = el("span", "badge next", t("source.claimable"));
  var card = accountDisclosure("doubao", account, badge, false);
  if (badge) badge.classList.add("checkin-status");
  var controls = el("div", "acct-controls");
  var reading = busy === "quota-" + key || readingDoubaoAccounts.has(account.id);
  var refresh = el("button", "small " + (reading ? "is-busy" : "ic-refresh"), t(reading ? "btn.refreshing" : "doubao.refreshQuota"));
  refresh.type = "button";
  refresh.id = "quota-" + key;
  refresh.title = refresh.textContent;
  refresh.disabled = busy !== null || running || reading;
  refresh.setAttribute("aria-label", refresh.textContent + ": " + account.label);
  refresh.addEventListener("click", function () {
    runBusy("quota-" + key, function () { return refreshDoubaoQuota(account.id); }).catch(function () {});
  });
  controls.append(refresh, accountDeleteButton("doubao", account));
  card.appendChild(creditsBlock(account.credits || {}, key, { keepEmpty: true, controls: controls }));

  var row = el("div", "checkin");
  row.appendChild(el("span", "card-title", t("checkin.title")));
  var reward = flags.reward;
  if (!done && !review && !unavailable && reward > 0) row.appendChild(el("span", "muted", t("checkin.today", { credit: formatCredits(reward) })));
  var label = running ? t("checkin.claiming")
    : review ? t("doubao.checkinStatus") : t(done ? "btn.checkinDone" : "btn.checkin");
  var button = el("button", "small doubao-checkin-button " + (running ? "ghost is-busy" : done ? "ic-check" : review ? "ghost ic-refresh" : "primary ic-calendar"), label);
  button.type = "button";
  button.id = "checkin-" + key;
  button.disabled = running || done || unavailable || busy !== null || checkinBusy !== null;
  button.setAttribute("aria-label", label + ": " + account.label);
  if (done) iconLabel(button, label);
  button.addEventListener("click", function () {
    runBusy("checkin-" + key, function () {
      return invoke("xd.doubao.checkin", { accountId: account.id, reviewOnly: review });
    }).catch(function () {});
  });
  if (review || !unavailable) row.appendChild(button);
  if (done && reward > 0) row.appendChild(el("span", "muted", t("checkin.claimed", { credit: formatCredits(reward) })));
  var browserHint = unavailable && account.checkinSupported === false && t("doubao.checkinBrowserUnavailable");
  if (browserHint) row.appendChild(el("span", "muted", browserHint));
  var message = saved.message || (unavailable && !browserHint && t("doubao.checkinUnavailable"));
  if (message && !running) {
    var noteId = "checkin-note-" + key;
    if (rewardFailed) {
      row.appendChild(helpNote(t("check.details"), message, noteId));
    } else {
      var failed = saved.status === "error" && !review;
      var summary = review ? "doubao.checkinReviewHint" : failed ? "doubao.checkinFailed"
        : unavailable ? "doubao.checkinUnavailable" : null;
      appendDoubaoNotice(row, message, summary, noteId, failed ? "hint warn" : "muted");
    }
  }
  card.appendChild(row);
  return card;
}

var shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });

// A local re-render can reuse a snapshot from before midnight or a pack's expiry.
function sourceAccountAt(source, account, now) {
  var checkin = account.checkin;
  if (source === "trae" && checkin?.day && checkin.day !== shanghaiDay.format(now)) {
    account = { ...account, checkin: { ...checkin, todayCheckedIn: false, deviceCheckedIn: false } };
  }
  var credits = account.usage?.credits;
  if (!credits?.packages) return account;
  var packages = credits.packages.filter(function (pack) {
    return pack.expiresAtMs === undefined || pack.expiresAtMs > now;
  });
  if (packages.length === credits.packages.length) return account;
  var total = credits.total;
  if (source === "qoder") {
    if (packages.length === 0) return { ...account, usage: undefined };
    total = packages.reduce(function (sum, pack) { return sum + pack.remain; }, 0);
  }
  return { ...account, usage: { credits: { total, packages } } };
}

/**
 * One non-pool source's section: its region row, that region's account cards
 * with their own quota and check-in, then that region's gateway, and at the
 * bottom the switches - the region's own, and the source's.
 */
function renderSourceStrip(source) {
  var host = $(source + "Strip");
  clear(host);
  if (state === null) return;
  var section = SOURCE_SECTIONS[source];
  var info = state[source] || {};
  var now = Date.now();
  var accounts = (Array.isArray(info.accounts) ? info.accounts : []).map(function (account) {
    return sourceAccountAt(source, account, now);
  });
  var regions = SOURCE_REGIONS[source];
  var on = sourceOn(source);
  var claimable = accounts.filter(function (account) {
    return source === "trae" && account.disabled !== true && !account.expired && account.region === "cn" && account.checkin
      && account.checkin.active === true && account.checkin.todayCheckedIn !== true
      // A device that already claimed today leaves the other accounts nothing
      // to collect, so they must not be counted here either - the single
      // account rows grey their button out for the same reason.
      && account.checkin.deviceCheckedIn !== true;
  }).length;
  if (regions.indexOf(activeRegionOf(source)) < 0) setActiveRegion(source, regions[0]);
  var region = activeRegionOf(source);
  // The source-wide button follows the accounts of the region on screen: it
  // appears where one of them has a check-in surface, and stays off a region
  // whose accounts carry none, where it would read as an action on nothing.
  var offerCheckin = source === "trae" && accounts.some(function (account) {
    return account.region === region && account.disabled !== true && checkinOffered(account.checkin);
  });
  host.appendChild(sourceGroupHead(source, section.title, accounts.length, on ? claimable : 0, offerCheckin));
  if (!on) {
    host.appendChild(el("p", "hint", t(section.off)));
    // The switch stays here while the source is off, because that is the only
    // state in which it is needed.
    host.appendChild(sourceFoot(source));
    return;
  }
  host.appendChild(sourceRegionNav(source, regions, accounts));
  renderRemoved(host, source, region);
  var rules = section.note ? t(section.note) : "";
  if (offerCheckin) rules += "\n" + traeCheckinHint();
  if (rules) host.firstChild.querySelector(".source-head-actions").appendChild(helpNote(t(section.title), rules));
  if (regionParked(source, region)) {
    host.appendChild(parkedRegionBlock(source, region));
    host.appendChild(sourceFoot(source));
    return;
  }

  var mine = sortedAccounts(accounts.filter(function (account) { return account.region === region; }), accountSort);
  // Which account serves this region: the pool has the same control, so a source
  // with more than one sign-in in a region is not stuck with the first one.
  host.appendChild(sourcePreferredPicker(source, region, mine));
  if (mine.length === 0) host.appendChild(el("p", "hint muted", t("source.noAccounts")));
  if (mine.length > 0) {
    var list = el("div", "source-accounts");
    mine.forEach(function (account) { list.appendChild(sourceAccountCard(account, source)); });
    host.appendChild(list);
  }

  // The region's own switch sits at the bottom of its content.
  host.appendChild(regionFoot(source, region));
  host.appendChild(sourceFoot(source));
}

/** Collect today's reward for just one source's pool. */
async function claimSourceCheckins(source, trigger) {
  if (busy !== null || checkinBusy !== null) return;
  checkinBusy = source;
  var feedback = markControlBusy(trigger, t("pool.checkinAllBusy"));
  lockPageInteraction();
  var payload;
  try {
    payload = await invoke("xd.checkinAll", { source: source });
    if (payload.state) adopt(payload.state);
    note(null);
  } catch (error) {
    note(String(error && error.message ? error.message : error));
    return;
  } finally {
    checkinBusy = null;
    clearControlBusy(feedback);
    unlockPageInteraction();
    render();
  }
  if (payload.running === true) {
    checkinBusyNote = true;
    note(t("pool.checkinAllBusy"));
    pollCheckinLog(0);
    return;
  }
  var counts = source === "workbuddy" ? payload : payload[source];
  var claimed = num(counts?.claimed, 0);
  var failed = num(counts?.failed, 0);
  if (failed > 0) note(t("pool.checkinAllFailed", { count: claimed, failed: failed }) + checkinReason(counts), "warn");
  else if (claimed === 0) note(t("pool.checkinAllNone"));
  else announce(t("pool.checkinAllDone", { count: claimed }));
}

function sourceAccountDialog(source) {
  var region = activeRegionOf(source);
  var dialog = el("dialog", "growth-confirm");
  var title = t(SOURCE_TITLES[source]) + " · " + sourceRegionLabel(region);
  dialog.setAttribute("aria-label", title);
  dialog.appendChild(el("h2", "", title));
  var actions = el("div", "source-account-actions");
  var save = el("button", "primary", t("source.saveCurrent"));
  save.type = "button";
  save.title = t(SOURCE_SECTIONS[source].note);
  var label = el("label", "field-label", t("source.import"));
  var input = el("input", "text-input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.id = "source-import-file";
  label.htmlFor = input.id;
  var cancel = el("button", "ghost", t("growth.cancel"));
  cancel.type = "button";
  cancel.addEventListener("click", function () { dialog.close(); });
  var errorLine = el("p", "hint finding-fail");
  errorLine.setAttribute("role", "alert");
  errorLine.hidden = true;
  async function saveAccounts(file) {
    if (busy !== null) return;
    busy = "source-import";
    save.disabled = input.disabled = true;
    errorLine.hidden = true;
    try {
      var payload = { source: source, region: region };
      if (file) {
        if (file.size > 32 * 1024) throw new Error(t("source.importLimit"));
        payload.text = await file.text();
      }
      var answer = await invoke("xd.saveSourceAccounts", payload);
      adopt(answer.state);
      note(t(answer.skipped > 0 ? "source.savedSkipped" : "source.savedCount", { count: answer.count, skipped: answer.skipped }), answer.skipped > 0 ? "warn" : "success");
      dialog.close();
    } catch (error) {
      errorLine.textContent = error.message || String(error);
      errorLine.hidden = false;
    } finally {
      busy = null;
      save.disabled = input.disabled = false;
      input.value = "";
      render();
    }
  }
  save.addEventListener("click", function () { saveAccounts(); });
  input.addEventListener("change", function () { if (input.files[0]) saveAccounts(input.files[0]); });
  actions.append(save, cancel);
  dialog.append(actions, label, input, errorLine);
  dialog.addEventListener("close", function () { dialog.remove(); });
  document.body.appendChild(dialog);
  dialog.showModal();
}

/** How often a started login is polled while the browser has not finished. */
var LOGIN_POLL_MS = 3000;
var LOGIN_OPEN_COOLDOWN_MS = 800;
/** How long the panel keeps polling before it tells the user to start again. */
var LOGIN_GIVE_UP_MS = 15 * 60 * 1000;
var loginReopenUntil = 0;

/**
 * Add a WorkBuddy account by signing in through the browser.
 *
 * The region is the one on screen: the pool is split by gateway, so an account
 * added here belongs to the region the user is looking at rather than to
 * whichever one the login page happens to default to.
 */
function startLogin(source, trigger) {
  if (busy !== null || checkinBusy !== null || loginBusy) return;
  source = source === "qoder" ? "qoder" : "workbuddy";
  var realm = activeRegionOf(source) === "global" ? "global" : "cn";
  notePress(trigger || document.activeElement);
  loginSource = source;
  loginUrl = "";
  loginReopenUntil = 0;
  loginBusy = true;
  var feedback = markControlBusy(trigger || controlUnder(document.activeElement), t("login.starting"));
  lockPageInteraction();
  return Promise.resolve().then(function () {
    return invoke(source === "qoder" ? "xd.startQoderLogin" : "xd.startLogin", { realm: realm, region: realm });
  }).then(function (answer) {
    loginUrl = answer && typeof answer.authUrl === "string" ? answer.authUrl : "";
    if (loginUrl === "") throw new Error(t("login.noLink"));
    // This page is a real browser tab, so the link opens the way its own footer
    // links do: a new tab, leaving the panel where it is.
    window.open(loginUrl, "_blank", "noopener,noreferrer");
  }).then(function () {
    // The first open is one of the cooldown's opens too: a click on the offered
    // link right after must not open a second browser tab.
    loginReopenUntil = Date.now() + LOGIN_OPEN_COOLDOWN_MS;
    clearControlBusy(feedback);
    unlockPageInteraction();
    note(t("login.waiting"));
    render();
    pollLogin(realm, Date.now() + (source === "qoder" ? 5 * 60 * 1000 : LOGIN_GIVE_UP_MS));
  }).catch(function (error) {
    loginBusy = false;
    loginReopenUntil = 0;
    clearControlBusy(feedback);
    unlockPageInteraction();
    note(String(error && error.message ? error.message : error));
    render();
  });
}

/**
 * Ask the plugin whether the browser has finished, and again shortly if not.
 *
 * The loop is the panel's own: the plugin holds no timer, so a page that is
 * closed stops asking instead of leaving a poll running against a state nobody
 * is watching.
 */
function pollLogin(realm, giveUpAt) {
  window.clearTimeout(loginTimer);
  loginTimer = window.setTimeout(function () {
    if (!loginBusy) return;
    if (Date.now() > giveUpAt) {
      loginBusy = false;
      note(t("login.timeout"));
      render();
      return;
    }
    invoke(loginSource === "qoder" ? "xd.pollQoderLogin" : "xd.pollLogin", { realm: realm, region: realm }).then(function (answer) {
      if (!loginBusy) return;
      if (answer && answer.status === "ok") {
        loginBusy = false;
        note(null);
        adopt(answer.state);
        render();
        announce(answer.nickname
          ? t("login.added", { name: answer.nickname })
          : t("login.addedNoName"));
        return;
      }
      pollLogin(realm, giveUpAt);
    }).catch(function (error) {
      loginBusy = false;
      note(String(error && error.message ? error.message : error));
      render();
    });
  }, LOGIN_POLL_MS);
}

/**
 * Offer the login link again.
 *
 * The browser tab is the easiest thing to lose — closed, or the click never
 * landed — and a login whose URL is gone looks broken rather than unfinished.
 */
function reopenLogin(trigger) {
  if (loginUrl === "" || Date.now() < loginReopenUntil) return;
  loginReopenUntil = Date.now() + LOGIN_OPEN_COOLDOWN_MS;
  var feedback = markControlBusy(trigger || controlUnder(document.activeElement), t("login.starting"));
  window.open(loginUrl, "_blank", "noopener,noreferrer");
  window.setTimeout(function () { clearControlBusy(feedback); }, LOGIN_OPEN_COOLDOWN_MS);
}

function checkinReason(counts) {
  return counts.failed > 0 && counts.reason ? " · " + counts.reason : "";
}

/** The busy key of one source account row: source, region and account ID together. */
function sourceCheckinKey(source, account) {
  return source + ":" + (account.region ? account.region + ":" : "") + account.id;
}

/**
 * Collect one Trae account's reward.
 *
 * The row names the account (source, region, ID); the plugin re-reads the
 * account's own status before claiming, so a second click cannot collect twice.
 */
function claimSourceCheckin(source, account, trigger) {
  if (busy !== null || checkinBusy !== null) return Promise.resolve();
  checkinBusy = sourceCheckinKey(source, account);
  var feedback = markControlBusy(trigger, t("checkin.claiming"));
  lockPageInteraction();
  return Promise.resolve().then(function () {
    return invoke("xd.sourceCheckin", { source: source, accountId: account.id, region: account.region });
  })
    .then(function (payload) {
      checkinBusy = null;
      clearControlBusy(feedback);
      unlockPageInteraction();
      if (payload && payload.state) adopt(payload.state);
      note(null);
      var result = payload && payload.result ? payload.result : {};
      // A skipped claim can carry the upstream's own reason (Trae answers 9095
      // "this device already checked in today"), which is worth reading. It is
      // shown on the visible page, not only announced to the screen reader, so
      // the button does not look inert.
      //
      // A click can also land on a row the automatic pass has already collected:
      // the host answers `skipped` with `todayCheckedIn`. The account is in the
      // state the click asked for, so that is a success here, not the "already
      // collected" wording that made the click look like it did nothing.
      if (result.outcome === "claimed" || result.todayCheckedIn === true) note(t("source.checkinDone"));
      else if (result.deviceCheckedIn === true) note(t("source.deviceCheckedIn"));
      else note(result.reason || t("source.checkinSkipped"));
      render();
    }).catch(function (error) {
      checkinBusy = null;
      clearControlBusy(feedback);
      unlockPageInteraction();
      note(String(error && error.message ? error.message : error));
      render();
    });
}

/**
 * The account-usage control of one source, built into that source's account
 * picker so the two choices sit together: which account serves this region,
 * and how requests spread while that choice is automatic.
 */
function distributionControl(source, accounts) {
  var block = el("div", "dist-inline");
  var usage = el("div");
  usage.appendChild(el("div", "field-label", t("dist.title")));
  var workbuddy = source === "workbuddy";
  var modes = [["priority", "dist.priority"], ["round-robin", "dist.roundRobin"], ["expiry", "dist.expiry"]];
  var current = (workbuddy
    ? (state && state.distribution)
    : (state && state[source] && state[source].distribution)) || "priority";
  var hintKeys = workbuddy
    ? { "round-robin": "dist.hintRoundRobin", expiry: "dist.hintExpiry" }
    : { "round-robin": "dist.hintSourceRoundRobin", expiry: "dist.hintSourceExpiry" };
  var seg = el("div", "seg");
  modes.forEach(function (pair) {
    var button = el("button", current === pair[0] ? "active" : "", t(pair[1]));
    button.type = "button";
    button.title = t(hintKeys[pair[0]] || (workbuddy ? "dist.hintPriority" : "dist.hintSourcePriority"));
    button.id = "distribution-" + source + "-" + pair[0];
    button.setAttribute("aria-pressed", current === pair[0] ? "true" : "false");
    button.disabled = busy !== null;
    button.addEventListener("click", function () { setDistribution(source, pair[0]); });
    seg.appendChild(button);
  });
  usage.appendChild(seg);
  block.appendChild(usage);
  block.appendChild(accountListTools(source, accounts));
  return block;
}

function accountListTools(source, accounts) {
  var tools = el("div", "list-tools");
  var sort = el("select", "select account-sort");
  sort.id = "account-sort-" + source;
  var label = el("label", "field-label", t("list.title"));
  label.htmlFor = sort.id;
  var orders = source === "doubao" ? ["default", "credits", "name"] : ["default", "token", "credits", "name"];
  orders.forEach(function (order) {
    var option = el("option", null, t("list." + order));
    option.value = order;
    sort.appendChild(option);
  });
  var current = orders.includes(accountSort.replace(/Asc$|Desc$/, "")) ? accountSort : "default";
  var descending = current.endsWith("Desc");
  sort.value = current.replace(/Asc$|Desc$/, "");
  sort.addEventListener("change", function () {
    accountSort = sort.value === "default" ? "default" : sort.value + (descending ? "Desc" : "Asc");
    try { window.localStorage.setItem(ACCOUNT_SORT_KEY, accountSort); } catch { /* Session state still applies. */ }
    render();
  });
  var direction = el("button", "small icon-only account-sort-direction");
  direction.type = "button";
  direction.id = "account-sort-direction-" + source;
  direction.disabled = current === "default";
  direction.title = t("list." + current);
  direction.setAttribute("aria-label", direction.title);
  var icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  var lines = document.createElementNS(icon.namespaceURI, "path");
  lines.setAttribute("d", descending ? "M2 3h6M2 6h4M2 9h2M12 3v10m-2-2 2 2 2-2" : "M2 3h2M2 6h4M2 9h6M12 13V3m-2 2 2-2 2 2");
  icon.appendChild(lines);
  direction.appendChild(icon);
  direction.addEventListener("click", function () {
    accountSort = sort.value + (descending ? "Asc" : "Desc");
    try { window.localStorage.setItem(ACCOUNT_SORT_KEY, accountSort); } catch { /* Session state still applies. */ }
    render();
  });
  var fold = el("button", "small account-fold");
  fold.type = "button";
  fold.id = "account-fold-" + source;
  fold.disabled = accounts.length === 0;
  setFoldLabel(fold, accounts.length > 0 && accounts.every(function (account) {
    return openAccounts.has(sourceCheckinKey(source, account));
  }));
  fold.addEventListener("click", function () {
    var cards = fold.closest(".source-group").querySelectorAll("details.account");
    var open = Array.from(cards).some(function (card) { return !card.open; });
    cards.forEach(function (card) { setAccountOpen(card, open); });
    setFoldLabel(fold, open);
  });
  tools.append(label, sort, direction, fold);
  return tools;
}


function traeCheckinHint() {
  return t(state?.autoCheckin?.perAccountDevice === true ? "source.traeCheckinIndependent" : "source.traeCheckin");
}

/**
 * The daily automatic check-in: one switch, one list of hours, one status line.
 *
 * The hours box is left alone while it has focus, so a state refresh (the panel
 * polls while a background pass runs) never eats what is being typed.
 *
 * The on/off buttons are static nodes for a sharper reason: rebuilt on every
 * render, a button destroyed while it holds focus loses it, and the browser then
 * scrolls the replacement into view — the shake every click produced. So they are
 * painted once here and only their state is updated.
 */
function renderAutoCheckin() {
  $("autoTitle").textContent = t("auto.title");
  var auto = (state && state.autoCheckin) || { enabled: false, hours: [9] };
  var host = $("autoControl");
  var busyControl = busy === "autoCheckin" && runBusyFeedback ? runBusyFeedback.button : null;
  // Built once; afterwards only the state moves.
  if (host.childElementCount === 0) {
    [[true, "auto.on"], [false, "auto.off"]].forEach(function (pair) {
      var button = el("button", "", t(pair[1]));
      button.type = "button";
      button.setAttribute("data-auto", String(pair[0]));
      button.addEventListener("click", async function () {
        if (button.getAttribute("aria-pressed") === "true") return;
        if (pair[0] && !await confirmGrowth(t("auto.enableConfirm"))) return;
        setAutoCheckin({ enabled: pair[0] });
      });
      host.appendChild(button);
    });
  }
  Array.prototype.forEach.call(host.querySelectorAll("button[data-auto]"), function (button) {
    var on = button.getAttribute("data-auto") === "true";
    // The wording is repainted here rather than only at creation: these nodes
    // survive a language switch, and text set once would stay in the old one.
    if (busyControl !== button) {
      button.textContent = t(on ? "auto.on" : "auto.off");
      button.className = auto.enabled === on ? "active" : "";
    }
    button.setAttribute("aria-pressed", auto.enabled === on ? "true" : "false");
    button.disabled = busy !== null;
  });
  var deviceMode = $("traeCheckinMode");
  var independent = auto.perAccountDevice === true;
  if (busyControl !== deviceMode) {
    deviceMode.textContent = t("auto.perAccountDevice");
    deviceMode.className = independent ? "active" : "";
  }
  deviceMode.title = traeCheckinHint();
  deviceMode.setAttribute("aria-label", t(busyControl === deviceMode ? "models.saving" : "auto.perAccountDevice"));
  deviceMode.setAttribute("aria-pressed", independent ? "true" : "false");
  deviceMode.disabled = busy !== null || checkinBusy !== null || auto.running === true;
  $("autoPerAccountDeviceHint").textContent = t("auto.perAccountDeviceHint");

  $("autoHoursLabel").textContent = t("auto.hours");
  var input = $("autoHours");
  input.placeholder = t("auto.hoursHint");
  if (document.activeElement !== input) {
    input.value = autoHoursDraft !== null ? autoHoursDraft : (auto.hours || []).join(",");
  }
  var save = $("autoHoursSave");
  if (busyControl !== save) iconLabel(save, t("auto.hoursSave"));
  save.disabled = busy !== null;
  // Not bound here: this button is a static node, so a listener added on every
  // render would outlive it and stack up - one click firing one request per
  // render the panel had ever drawn. The handler reads the hours field when it
  // runs, so binding it once in `bind` is enough.
  var run = $("autoRunNow");
  var pending = auto.last !== undefined && auto.last !== null && auto.last.pending === true;
  var passRunning = state !== null && state.growth !== undefined && state.growth !== null && state.growth.running === true;
  run.textContent = busy === "checkin" || pending || passRunning ? t("auto.running") : t("auto.runNow");
  run.classList.toggle("ic-play", busy !== "checkin");
  run.classList.toggle("is-busy", busy === "checkin");
  run.title = t("auto.runNowHint");
  run.disabled = busy !== null || checkinBusy !== null || pending || passRunning;

  // The keep-alive row: one button, run by hand. It is a static node, so the
  // handler lives in `bind`. Its own card, its own log: it renews tokens rather
  // than collecting rewards and has no hour to set, so it shares nothing with
  // the schedule beside the accounts both walk. The head carries no second
  // reading of the last run - the row below already says when, and two labels
  // for one fact is how one of them ends up stale.
  var keepAliveRun = $("tokenKeepAliveRun");
  keepAliveRun.textContent = busy === "keepAlive" ? t("keepAlive.running") : t("keepAlive.runNow");
  keepAliveRun.classList.toggle("ic-refresh", busy !== "keepAlive");
  keepAliveRun.classList.toggle("is-busy", busy === "keepAlive");
  keepAliveRun.disabled = busy !== null;
  $("keepAliveTitle").textContent = t("keepAlive.label");
  $("keepAliveHint").textContent = t("keepAlive.hint");
  $("autoHint").textContent = t("auto.hint");
  paintAutoNote($("autoNote"), { last: auto.last });
  paintKeepAliveNote($("keepAliveNote"), state && state.keepAlive);
}

/**
 * The composer readout switch, on its own card.
 *
 * A button rather than a checkbox: the button names the action it performs, so
 * "显示积分" while it is off and "隐藏积分" while it is on — which says both
 * what pressing it will do and which way it currently stands, and leaves no
 * second label in the card head saying the same thing again.
 *
 * Only painted here. The click handler lives in `bind`, because the button is a
 * static node: a listener added on every render would outlive the render that
 * added it and stack up, one request per pass the panel had ever drawn.
 */
function renderComposerPoints() {
  var on = state !== null && state.showComposerPoints === true;
  $("composerTitle").textContent = t("composer.title");
  var button = $("showComposerPoints");
  button.textContent = t(on ? "composer.hide" : "composer.show");
  button.className = "small ic-eye" + (on ? " on" : "");
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.disabled = busy !== null;
  $("composerPointsHint").textContent = t("composer.hint");
}

/**
 * The check-in log: one row per source, each with a state dot.
 *
 * A single line with separators was unreadable once three sources reported, so
 * each source gets its own row. The dot carries the outcome at a glance — green
 * when something was collected, amber when it was skipped, red when it failed —
 * and the numbers stay on the row for anyone who wants them.
 *
 * A manual run is marked as one: the scheduled pass fires at an hour nobody is
 * watching, so the row says which kind of run it is describing.
 */
function autoNoteRows(auto) {
  var last = auto.last;
  if (!last) return [{ text: t("auto.neverRun"), tone: "" }];
  // Opening stub: sources have not answered yet. A finished "0 accounts" row
  // here is what "run now" painted and then never replaced.
  if (last.pending === true && last.travel == null && last.trae == null && last.doubao == null) {
    return [{ text: t("auto.running"), tone: "" }];
  }
  var slot = String(last.slot).replace("T", " ");
  if (last.error) return [{ text: t("auto.lastFailedAt", { slot: slot, message: last.error }), tone: "fail" }];
  var rows = [];
  if (last.pending === true) rows.push({ text: t("auto.running"), tone: "" });
  // The head count is every source's claimed accounts, matching the rows
  // below; `last.claimed` alone is WorkBuddy's share and read as a total.
  var claimedTotal = (Number(last.claimed) || 0)
    + (last.trae ? Number(last.trae.claimed) || 0 : 0)
    + (last.doubao ? Number(last.doubao.claimed) || 0 : 0);
  rows.push({
    text: t(last.manual === true ? "auto.lastManual" : "auto.lastAuto",
      { slot: slot, count: claimedTotal }),
    tone: last.pending === true ? "" : "ok",
  });
  var push = function (label, counts) {
    if (!counts) return;
    var claimed = Number(counts.claimed) || 0;
    var failed = Number(counts.failed) || 0;
    var skipped = Number(counts.skipped) || 0;
    rows.push({
      text: t("auto.rowCounts", {
        label: label,
        claimed: claimed,
        skipped: skipped,
        failed: failed,
      }) + checkinReason(counts),
      tone: failed > 0 ? "fail" : claimed > 0 ? "ok" : skipped > 0 ? "skip" : "",
    });
  };
  var pushTravel = function (counts) {
    if (!counts) return;
    var claimed = Number(counts.claimed) || 0;
    var failed = Number(counts.failed) || 0;
    rows.push({
      text: t("auto.rowTravelAutoCounts", {
        label: t("auto.rowTravel"),
        departed: Number(counts.departed) || 0,
        claimed: claimed,
        failed: failed,
      }) + checkinReason(counts),
      tone: failed > 0 ? "fail" : claimed > 0 ? "ok" : "",
    });
  };
  if (last.workbuddy !== false
    && (last.claimed !== undefined || last.skipped !== undefined || last.failed !== undefined)) {
    push(t("auto.rowWorkbuddy"), last);
  }
  pushTravel(last.travel);
  if (last.growth) {
    var growth = last.growth;
    var detail = growth.detail || {};
    var streakTiers = Number(growth.streak) || 0;
    var lottery = num(detail.lottery, 0);
    var failed = num(detail.failed, 0) > 0 ? num(detail.failed, 0) : num(growth.failed, 0);
    rows.push({
      text: t("auto.rowGrowth", {
        streak: streakTiers,
        lottery: lottery,
        failed: failed,
      }),
      tone: failed > 0 ? "fail" : streakTiers > 0 || lottery > 0 ? "ok" : "",
    });
  }
  push(t("auto.rowTrae"), last.trae);
  push(t("auto.rowDoubao"), last.doubao);
  return rows;
}

/**
 * The keep-alive's own line: what its last run did, and when.
 *
 * A duty of its own rather than a stage of the check-in pass, so it reports on
 * its own card and says when it last ran - on every path, including the ones
 * that have nothing to say about a check-in pass. Its record is the only proof
 * the button did anything, and a restart clears the pass log without touching
 * it.
 */
function keepAliveNoteRow(keepAlive) {
  if (!keepAlive) return null;
  return {
    text: t("auto.rowKeepAlive", {
      when: formatStamp(keepAlive.at),
      refreshed: Number(keepAlive.refreshed) || 0,
      fresh: Number(keepAlive.fresh) || 0,
      failed: Number(keepAlive.failed) || 0,
      noToken: Number(keepAlive.noToken) || 0,
    }),
    tone: Number(keepAlive.failed) > 0 || Number(keepAlive.noToken) > 0 ? "fail"
      : Number(keepAlive.refreshed) > 0 ? "ok" : "",
  };
}

/** Paint the keep-alive log as rows, so the caller does not build markup inline. */
function paintKeepAliveNote(host, keepAlive) {
  var atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 4;
  var rowCount = host.childElementCount;
  clear(host);
  var row = keepAliveNoteRow(keepAlive);
  // No run yet leaves the box out of the card rather than drawing an empty
  // frame: the card head already says it has not run, and an empty bordered box
  // reads as a log that failed to load.
  host.hidden = row === null;
  if (row !== null) {
    var line = el("div", "log-line" + (row.tone ? " " + row.tone : ""));
    line.appendChild(el("span", "log-dot"));
    line.appendChild(el("span", "log-text", row.text));
    host.appendChild(line);
  }
  if (host.childElementCount !== rowCount || atBottom) host.scrollTop = host.scrollHeight;
}

/** Paint the check-in log as rows, so the caller does not build markup inline. */
function paintAutoNote(host, auto) {
  // A user who scrolled up to read an older line must not be pulled back to the
  // bottom by every 2 s poll; only a new pass (row count change) or a box that
  // was already at the bottom follows the tail.
  var atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 4;
  var rowCount = host.childElementCount;
  clear(host);
  autoNoteRows(auto).forEach(function (row) {
    var line = el("div", "log-line" + (row.tone ? " " + row.tone : ""));
    line.appendChild(el("span", "log-dot"));
    line.appendChild(el("span", "log-text", row.text));
    host.appendChild(line);
  });
  if (host.childElementCount !== rowCount || atBottom) host.scrollTop = host.scrollHeight;
}

/** The tier status word, from the flat field the upstream reports it in. */
var STATUS_KEY = { claimed: "growth.tierClaimed", locked: "growth.tierLocked" };

/**
 * The growth centre, on its own page beside the pool and the models.
 *
 * Two buttons, because the two halves answer different questions: what the
 * centre holds right now (a read, safe to press any time) and what a pass
 * would collect (which spends a make-up card and a draw). Collapsing them into
 * one button would spend those two without showing them first.
 */
function renderGrowth() {
  $("growthTitle").textContent = t("growth.title");
  var growth = (state && state.growth) || {};
  var running = growth.running === true;
  $("growthState").textContent = running ? t("growth.running") : "";
  var read = $("growthRead");
  iconLabel(read, growthReading ? t("growth.reading") : t("growth.read"));
  read.classList.toggle("ic-refresh", !growthReading);
  read.classList.toggle("is-busy", growthReading);
  read.title = t("growth.readHint");
  read.disabled = busy !== null || running || growthReading;
  var run = $("growthRun");
  run.textContent = busy === "growth" ? t("growth.running") : t("growth.run");
  run.classList.toggle("ic-play", busy !== "growth");
  run.classList.toggle("is-busy", busy === "growth");
  run.title = t("growth.runHint");
  run.disabled = busy !== null || running || growthReading;
  if (running) pollGrowthRun();
  else stopGrowthPoll();
  $("growthText").textContent = growthStateText();
  var accounts = $("growthAccounts");
  var keep = placeOf(accounts);
  paintGrowthAccounts(accounts);
  restorePlace(accounts, keep);
  paintGrowthNote($("growthNote"));
}

/** The totals line above the rows, summed from the rows the read returned. */
function growthStateText() {
  // A run since the last read leaves the rows holding figures from before it, so
  // the stale wording names what to do rather than claiming nothing was read.
  if (growthState === null) {
    return t(growthLastRun() !== null ? "growth.stateStale" : "growth.stateNone");
  }
  // The scheduled pass records its growth half inside the pass it belongs to, so
  // the run time comes from the same place the log line does. Requiring
  // `state.growth.last` as well kept the stale wording off exactly that case: a
  // scheduled pass leaves no `growth.last` behind, so the card kept presenting
  // figures the pass had already spent as current.
  if (growthStale() && growthLastRun() !== null) return t("growth.stateStale");
  var rows = (growthState.rows || []).filter(function (row) { return row.failed !== true; });
  var sum = function (key) {
    return rows.reduce(function (total, row) { return total + num(row[key], 0); }, 0);
  };
  var parts = [t("growth.stateSummary", {
    accounts: num(growthState.accounts, 0),
    tiers: sum("tiers"),
    cards: sum("makeupCards"),
    chances: rows.some(function (row) { return row.lotteryError !== undefined; }) ? "—" : sum("lottery"),
  })];
  if (num(growthState.failed, 0) > 0) {
    parts.push(t("growth.stateFailed", { failed: num(growthState.failed, 0) }));
  }
  return parts.join(" · ");
}
/**
 * One account's row: a head carrying the account's own state and what it
 * holds, and a body with the tiers a run would collect.
 *
 * The expand/collapse is the credits block's own shape, reused rather than
 * restyled: a head button, a caret, and a body shown in place. Toggling in
 * place matters here too — a rebuild would drop the button that was clicked
 * and forget where the page was scrolled to.
 */
function growthRow(row) {
  var key = "growth:" + row.id;
  var open = openGrowth[key] === true;
  var wrap = el("div", "credits" + (open ? " open" : ""));

  var head = el("button", "credits-head");
  head.type = "button";
  head.id = "growth-row-" + row.id;
  head.setAttribute("aria-expanded", open ? "true" : "false");
  head.title = open ? t("credits.collapse") : t("credits.expand");
  // The realm is the group heading above the row, so the head opens with the
  // account's own state instead: unread, holding something a run would
  // collect, or holding nothing left.
  head.appendChild(el("span", "growth-dot" + growthRowTone(row)));
  head.appendChild(el("span", "card-title", row.label));
  var hasLottery = row.region === "cn";
  var lottery = row.lotteryError === undefined ? num(row.lottery, 0) : "—";
  var held = hasLottery
    ? t("growth.rowHold", { tiers: num(row.tiers, 0), cards: num(row.makeupCards, 0), chances: lottery })
    : t("growth.rowHoldNoLottery", { tiers: num(row.tiers, 0), cards: num(row.makeupCards, 0) });
  if (row.lotteryError !== undefined) held += " · " + row.lotteryError;
  var metrics = el("span", "growth-metrics");
  metrics.title = held;
  metrics.appendChild(el("span", "sr-only", held));
  var heldMetrics = [["gift", num(row.tiers, 0)], ["calendar", num(row.makeupCards, 0)]];
  if (hasLottery) heldMetrics.push(["dice", lottery]);
  heldMetrics.forEach(function (item) {
    var metric = el("span", "metric ic-" + item[0], String(item[1]));
    metric.setAttribute("aria-hidden", "true");
    metrics.appendChild(metric);
  });
  head.appendChild(metrics);
  head.appendChild(el("span", "caret", "›"));
  wrap.appendChild(head);

  var body = el("div", "credits-body");
  body.hidden = !open;
  if (row.failed === true) {
    body.appendChild(el("p", "hint warn", t("growth.rowFailed")));
  } else {
    if (num(row.days, 0) > 0 || row.nextTier) {
      body.appendChild(el("span", "growth-status growth-streak ic-activity", t(row.nextTier ? "growth.rowSummary" : "growth.rowDays", {
        days: num(row.days, 0),
        remaining: num(row.nextTierRemaining, 0),
      })));
    }
    body.appendChild(el("p", "field-label", t("growth.rowTiers")));
    var tiers = row.tierList || [];
    if (tiers.length === 0) {
      body.appendChild(el("p", "hint", t("growth.rowNothing")));
    }
    tiers.forEach(function (tier) {
      // A tier that can be redeemed now is the one line worth reading at a
      // glance, so it takes the log line's own dot and full-strength text.
      var ready = tier.status === "unlocked";
      var line = el("div", "growth-tier" + (ready ? " ok" : ""));
      var tierText = t("growth.rowTier", {
        days: num(tier.days, 0),
        credit: num(tier.credit, 0),
        energy: num(tier.energy, 0),
      });
      line.appendChild(el("strong", "", t("growth.tierDays", { days: num(tier.days, 0) })));
      var rewards = el("span", "growth-metrics");
      rewards.title = tierText;
      rewards.appendChild(el("span", "sr-only", tierText));
      [["coins", tier.credit], ["activity", tier.energy]].forEach(function (item) {
        if (num(item[1], 0) === 0) return;
        var metric = el("span", "metric ic-" + item[0], "+" + item[1]);
        metric.setAttribute("aria-hidden", "true");
        rewards.appendChild(metric);
      });
      line.appendChild(rewards);
      if (!ready) {
        var status = t(STATUS_KEY[tier.status] || "growth.tierLocked");
        var mark = el("span", "tier-state metric ic-" + (tier.status === "claimed" ? "check" : "lock"));
        mark.title = status;
        mark.appendChild(el("span", "sr-only", status));
        line.appendChild(mark);
      }
      if (ready) {
        var claim = growthButton(row, t("growth.claim"), "streak", tier.tier);
        claim.className += " tier-claim";
        claim.setAttribute("aria-label", t("growth.claim") + " · " + tierText + " · " + row.label);
        line.appendChild(claim);
      }
      body.appendChild(line);
    });
  }
  paintGrowthExtras(body, row);
  wrap.appendChild(body);

  head.addEventListener("click", function () {
    var shown = openGrowth[key] !== true;
    openGrowth[key] = shown;
    wrap.className = "credits" + (shown ? " open" : "");
    head.setAttribute("aria-expanded", shown ? "true" : "false");
    head.title = shown ? t("credits.collapse") : t("credits.expand");
    body.hidden = !shown;
    if (shown) {
      if (!row.details) loadGrowthDetails(row);
      render();
    }
  });
  return wrap;
}

/**
 * The row head's state, as a class suffix: a read that failed, a holding a
 * run would collect something from, or nothing left to collect.
 */
function growthRowTone(row) {
  if (row.failed === true) return " fail";
  var held = num(row.tiers, 0) + num(row.makeupCards, 0) + num(row.lottery, 0);
  return held > 0 ? " ok" : "";
}

/**
 * The account rows, grouped by realm, or the note that says the centre is not
 * this source's.
 *
 * The two editions claim on different schedules and hold different cards, so
 * they are split under their own heading rather than mixed into one list
 * where the realm was a badge on each row.
 */
function paintGrowthAccounts(host) {
  clear(host);
  if (activeSource !== "workbuddy") {
    host.appendChild(el("p", "hint", t("growth.onlyWorkbuddy")));
    return;
  }
  if (growthState === null) return;
  var rows = growthState.rows || [];
  if (rows.length === 0) {
    host.appendChild(el("p", "hint", t("source.noAccounts")));
    return;
  }
  var order = SOURCE_REGIONS.workbuddy.slice();
  rows.forEach(function (row) {
    if (order.indexOf(row.region) < 0) order.push(row.region);
  });
  order.forEach(function (region) {
    var group = rows.filter(function (row) { return row.region === region; });
    if (group.length === 0) return;
    var head = el("p", "growth-group", regionLabel(region));
    head.appendChild(el("span", "muted", t("growth.groupCount", { count: group.length })));
    host.appendChild(head);
    group.forEach(function (row) { host.appendChild(growthRow(row)); });
  });
}

/** The last growth run, whichever entry point started it. */
function growthLastRun() {
  var growth = (state && state.growth) || {};
  var auto = (state && state.autoCheckin) || {};
  var scheduled = auto.last && auto.last.growth ? { at: auto.last.at, ...auto.last.growth, travel: auto.last.travel } : null;
  if (!growth.last) return scheduled;
  if (!scheduled) return growth.last;
  // The scheduled pass and a manual run both leave a record. Taking
  // `growth.last` unconditionally showed the older one after a pass.
  var manualAt = Date.parse(growth.last.at);
  var scheduledAt = Date.parse(scheduled.at);
  if (!Number.isFinite(scheduledAt)) return growth.last;
  if (!Number.isFinite(manualAt)) return scheduled;
  return scheduledAt > manualAt ? scheduled : growth.last;
}

/** Paint the growth log as rows, the way the check-in log above it is painted. */
function paintGrowthNote(host) {
  var atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 4;
  var rowCount = host.childElementCount;
  clear(host);
  var run = growthLastRun();
  if (run === null) return;
  var detail = run.detail || {};
  var when = formatStamp(run.at);
  var credit = num(run.credit, 0);
  var rows = [];
  if (credit > 0 || num(detail.makeup, 0) + num(detail.streak, 0) + num(detail.lottery, 0) > 0) {
    rows.push({
      text: t("growth.runLine", {
        when: when,
        credit: credit,
        makeup: num(detail.makeup, 0),
        streak: num(detail.streak, 0),
        lottery: num(detail.lottery, 0),
      }),
      tone: "ok",
    });
  }
  var travel = run.travel || {};
  var departed = num(travel.departed, 0);
  var claimed = num(travel.claimed, 0);
  if (departed > 0 || claimed > 0) {
    rows.push({ text: t("auto.rowTravelCounts", { label: t("auto.rowTravel"), departed: departed, claimed: claimed }), tone: "ok" });
  }
  var failed = (num(detail.failed, 0) || num(run.failed, 0)) + num(travel.failed, 0);
  if (failed > 0) {
    rows.push({ text: t("growth.runFailed", { when: when, failed: failed }), tone: "fail" });
  }
  if (rows.length === 0) rows.push({ text: t("growth.runNone"), tone: "" });
  rows.forEach(function (row) {
    var line = el("div", "log-line" + (row.tone ? " " + row.tone : ""));
    line.appendChild(el("span", "log-dot"));
    line.appendChild(el("span", "log-text", row.text));
    host.appendChild(line);
  });
  if (host.childElementCount !== rowCount || atBottom) host.scrollTop = host.scrollHeight;
}

function growthActionsDisabled() {
  return busy !== null || growthReading || state?.growth?.running === true || growthRanSinceRead();
}

function growthButton(row, label, action, value, confirmText) {
  var icon = { streak: "check", travelClaim: "gift", lottery: "dice" }[action];
  var button = el("button", (["streak", "travelClaim"].includes(action) ? "small primary" : "small") + (icon ? " ic-" + icon : ""), label);
  button.type = "button";
  button.disabled = growthActionsDisabled();
  button.setAttribute("aria-label", label + " · " + row.label);
  button.addEventListener("click", function () { runGrowthAction(row, action, value, confirmText); });
  return button;
}

async function runGrowthAction(row, action, value, confirmText) {
  if (growthActionsDisabled()) return;
  if (confirmText && !await confirmGrowth(confirmText)) return;
  var message;
  var refreshError;
  await runBusy("growth-action", async function () {
    try {
      var answer = await invoke("xd.growthAction", { id: row.id, action: action, value: value });
      var receipt = answer.result;
      var credit = Number(receipt.credit_granted ?? receipt.reward_credit ?? receipt.credit ?? 0);
      message = receipt.prize_name || t("growth.actionDone", { credit: credit });
      if (action === "travelDepart") message = t("growth.travelSent");
      if (action === "makeup") message = t("growth.makeupDone");
      if (receipt.prize_type === "physical") message += " · " + t("growth.physicalPrize");
    } finally {
      refreshError = await readGrowth(true);
    }
  }).then(function () {
    if (refreshError) message += " · " + t("growth.refreshFailed") + ": " + refreshError;
    if (activeTab === "growth") note(message, refreshError ? "warn" : "success");
    announce(message);
  }).catch(function () {});
}

function confirmGrowth(message) {
  var opener = runBusyControl;
  return new Promise(function (resolve) {
    var dialog = el("dialog", "growth-confirm");
    dialog.setAttribute("aria-label", t("growth.confirmTitle"));
    dialog.appendChild(el("h2", "", t("growth.confirmTitle")));
    dialog.appendChild(el("p", "", message));
    var form = el("form", "growth-actions");
    form.method = "dialog";
    var cancel = el("button", "ghost", t("growth.cancel"));
    cancel.value = "cancel";
    cancel.autofocus = true;
    var accept = el("button", "", t("growth.confirm"));
    accept.value = "accept";
    form.append(cancel, accept);
    dialog.appendChild(form);
    dialog.addEventListener("close", function () {
      var accepted = dialog.returnValue === "accept";
      dialog.remove();
      if (accepted) runBusyControl = opener;
      resolve(accepted);
    }, { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
  });
}

function loadGrowthDetails(row) {
  if (row.detailsLoading) return;
  row.detailsLoading = true;
  return invoke("xd.growthDetails", { id: row.id }).then(function (answer) {
    row.details = answer.details;
  }).catch(function (error) {
    row.details = { errors: { details: String(error.message || error) } };
  }).finally(function () {
    row.detailsLoading = false;
    if (growthState && growthState.rows.includes(row)) render();
  });
}

function paintGrowthExtras(body, row) {
  if (!openGrowth["growth:" + row.id]) return;
  if (!row.details) {
    body.appendChild(el("p", "hint", t("growth.reading")));
    loadGrowthDetails(row);
    return;
  }
  var details = row.details;
  var errors = details.errors || {};
  var heading = el("div", "growth-section-head");
  heading.appendChild(el("h3", "", t("growth.calendar")));
  var refresh = el("button", "small ghost ic-refresh");
  iconLabel(refresh, t("growth.read"));
  refresh.type = "button";
  refresh.disabled = row.detailsLoading;
  refresh.addEventListener("click", function () { loadGrowthDetails(row); });
  heading.appendChild(refresh);
  body.appendChild(heading);
  if (details.heatmap) paintGrowthCalendar(body, row, details.heatmap);

  var travel = details.travel || {};
  var trip = travel.status;
  if (trip && details.buddy) {
    var section = el("div", "growth-section");
    var travelHead = el("div", "growth-section-head");
    travelHead.appendChild(el("h3", "", t("auto.rowTravel")));
    if (trip.state === "traveling") {
      travelHead.appendChild(el("span", "growth-status traveling ic-route", t("growth.traveling", {
        place: trip.location && trip.location.name || "",
        time: trip.arrive_at ? formatStamp(new Date(Number(trip.arrive_at) * 1000).toISOString()) : "—",
      })));
    } else if (trip.state === "arrived") {
      travelHead.appendChild(el("span", "growth-status arrived ic-check", t("growth.travelArrived")));
    } else if (trip.state === "idle") {
      if (trip.daily_limit_reached) {
        travelHead.appendChild(el("span", "growth-status limit ic-calendar", t("growth.travelLimit")));
      } else {
        travelHead.appendChild(el("span", "growth-status ready ic-route", t("growth.travelReady")));
      }
    }
    section.appendChild(travelHead);
    if (trip.state === "arrived") {
      var claim = el("div", "growth-actions growth-travel-actions");
      claim.appendChild(growthButton(row, t("growth.travelClaim"), "travelClaim"));
      section.appendChild(claim);
    } else if (trip.state === "idle" && !trip.daily_limit_reached
      && Array.isArray(travel.locations) && travel.locations.length) {
      var controls = el("div", "growth-travel-controls");
      var label = el("label", "growth-destination ic-pin");
      var select = el("select", "");
      select.id = "growth-destination-" + row.id;
      label.htmlFor = select.id;
      label.appendChild(el("span", "sr-only", t("growth.destination")));
      var destination = growthDestinations.get(row.id);
      travel.locations.forEach(function (location) {
        var option = el("option", "", location.name);
        option.value = location.id;
        if (option.value === destination) option.selected = true;
        select.appendChild(option);
      });
      select.addEventListener("change", function () { growthDestinations.set(row.id, select.value); });
      var depart = el("button", "ic-send growth-depart", t("growth.depart"));
      depart.type = "button";
      depart.disabled = growthActionsDisabled();
      depart.addEventListener("click", function () {
        runGrowthAction(row, "travelDepart", Number(select.value),
          t("growth.departConfirm", { place: select.selectedOptions[0].textContent }));
      });
      label.appendChild(select);
      controls.append(label, depart);
      section.appendChild(controls);
    }
    body.appendChild(section);
  }
  if (details.lottery && details.lottery.module && details.lottery.module.enabled && Number(details.lottery.chances) > 0) {
    var actions = el("div", "growth-actions");
    actions.appendChild(growthButton(row, t("growth.draw", { count: details.lottery.chances }), "lottery", undefined, t("growth.drawConfirm")));
    body.appendChild(actions);
  }
  if (Object.keys(errors).length > 0) body.appendChild(el("p", "hint warn", t("growth.detailsFailed")));
}

function paintGrowthCalendar(host, row, heatmap) {
  var today = heatmap.today?.date?.slice(0, 10) || shanghaiDay.format(Date.now());
  var month = today.slice(0, 7);
  var cells = new Map((heatmap.cells || []).map(function (cell) { return [cell.date.slice(0, 10), cell]; }));
  var days = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
  var grid = el("div", "growth-calendar");
  for (var index = 1; index <= days; index++) {
    var date = month + "-" + String(index).padStart(2, "0");
    var cell = cells.get(date);
    var active = !!cell && Number(cell.score) > 0;
    var canMakeup = !active && date < today && row.makeupCards > 0;
    var day = canMakeup ? growthButton(row, "", "makeup", date, t("growth.makeupConfirm", { date: date })) : el("span", "");
    day.className = "growth-day" + (active ? " logged-in" : "");
    var status = t(active ? "growth.loggedIn" : date > today ? "growth.futureDay" : "growth.notLoggedIn");
    day.title = date + " · " + status + (canMakeup ? " · " + t("growth.makeup") : "");
    if (canMakeup) day.setAttribute("aria-label", day.title);
    else day.appendChild(el("span", "sr-only", day.title));
    grid.appendChild(day);
  }
  host.appendChild(grid);
}


function readGrowth(afterAction, trigger) {
  // `growthReading` alone, not the panel-wide `busy`: a finished run re-reads
  // its own rows from inside `runBusy`, while `busy` still says "growth".
  if (growthReading) return Promise.resolve();
  growthReading = true;
  var locksPage = !afterAction && trigger !== undefined && busy === null;
  var feedback = locksPage ? markControlBusy(trigger || $("growthRead"), t("growth.reading")) : null;
  if (locksPage) lockPageInteraction();
  return Promise.resolve().then(function () { return invoke("xd.growthState"); }).then(async function (answer) {
    // Replace the rows and their open details together, without collapsing the page between responses.
    if (answer.readEpoch >= growthReadEpoch && answer.growth && growthState) {
      var expanded = answer.growth.rows.filter(function (row) { return openGrowth["growth:" + row.id]; });
      await Promise.all(expanded.map(loadGrowthDetails));
    }
    if (answer.readEpoch >= growthReadEpoch) {
      growthReadEpoch = answer.readEpoch;
      growthState = answer.growth;
    }
    growthReading = false;
    clearControlBusy(feedback);
    if (locksPage) unlockPageInteraction();
    render();
  }).catch(function (error) {
    growthReading = false;
    clearControlBusy(feedback);
    if (locksPage) unlockPageInteraction();
    var reason = String(error && error.message ? error.message : error);
    if (afterAction) {
      growthState = null;
      return reason;
    }
    note(reason);
    render();
  });
}

/** Run the growth centre on its own. */
function runGrowth() {
  if (busy !== null || growthReading) return Promise.resolve();
  growthPollFailures = 0;
  return runBusy("growth", function () {
    return invoke("xd.growthRun").then(function (payload) {
      // The run answers with the document beside its own counts, and this card
      // is its only reader: `runBusy` adopts a bare document, which this answer
      // is not. Adopting it here keeps the pool, the models and the check-in
      // card following the pass like every other run.
      if (payload && payload.state) adopt(payload.state);
      if (payload && payload.running === true) {
        // The pass outran the answer and is still going: the card follows it
        // through the document, exactly like the check-in pass.
        announce(t("growth.running"));
        return payload;
      }
      // The pass just spent whatever the state line was describing, so the
      // rows are read again rather than left showing what is now collected.
      return readGrowth();
    });
  }).catch(function (error) {
    var message = String(error && error.message ? error.message : error);
    note(/BUSY|already running/i.test(message) ? t("growth.busy") : message);
  });
}
function renderAccounts() {
  var host = $("accounts");
  // Every control in here repaints this column, and the column has no scroller
  // of its own — it rides in the document. Without recording the offset first,
  // expanding a credits detail near the bottom of a long list flings the page
  // back to the first card. Same record-and-restore the roster pane uses.
  var keep = placeOf(host);
  paintAccounts(host);
  restorePlace(host, keep);
}

function paintAccounts(host) {
  clear(host);
  // The first paint has no document yet. Answering with nothing left the column
  // blank below the header, which read the same as a source with no accounts.
  if (state === null) {
    host.appendChild(el("div", "empty", t("state.loading")));
    host.firstChild.setAttribute("aria-busy", "true");
    return;
  }
  var accounts = sortedAccounts(accountsOf(activeRegion), accountSort);
  // A parked region has no accounts to show: it says so, and offers its switch.
  if (activeRegion !== "" && regionParked("workbuddy", activeRegion)) {
    host.appendChild(parkedRegionBlock("workbuddy", activeRegion));
    host.appendChild(sourceFoot("workbuddy"));
    return;
  }
  var preferred = state?.preferredAccountIds?.[activeRegion] || "";
  host.appendChild(accountPicker("workbuddy", accounts, "accountChoice", preferred, setPreferredAccount));
  if (accounts.length === 0) {
    var empty = el("div", "empty");
    if (!sourceOn("workbuddy")) {
      empty.appendChild(el("p", null, t("pool.sourceOff")));
    } else {
      empty.appendChild(el("p", null, t("pool.emptyRegion", { region: regionLabel(activeRegion, false) })));
      empty.appendChild(el("p", "hint", t("pool.emptyHint")));
    }
    host.appendChild(empty);
    renderRemoved(host);
    if (activeRegion !== "") host.appendChild(regionFoot("workbuddy", activeRegion));
    host.appendChild(sourceFoot("workbuddy"));
    return;
  }
  accounts.forEach(function (account) { host.appendChild(accountCard(account)); });
  renderRemoved(host);
  // The region's own switch sits at the bottom of its content.
  if (activeRegion !== "") host.appendChild(regionFoot("workbuddy", activeRegion));
  host.appendChild(sourceFoot("workbuddy"));
}

/**
 * Accounts the user removed, each with a button that brings it back.
 *
 * Shown because "remove" would otherwise be a one-way door: the account stops
 * being scanned, so there is nothing left in the account list to click.
 */
function renderRemoved(host, source, region) {
  var sourceName = source || "workbuddy";
  var selectedRegion = region || activeRegion;
  var entries = sourceName === "workbuddy"
    ? state && state.removedAccounts
    : state && state[sourceName] && state[sourceName].removedAccounts;
  var removed = (Array.isArray(entries) ? entries : []).filter(function (entry) {
    return entry.region === selectedRegion;
  });
  if (removed.length === 0) return;
  var card = el("div", "card removed");
  var head = el("div", "card-head");
  head.appendChild(el("span", "card-title", t("removed.title")));
  head.appendChild(el("span", "count-chip", String(removed.length)));
  card.appendChild(head);
  removed.forEach(function (entry) {
    var row = el("div", "removed-row");
    row.appendChild(el("span", "removed-label", entry.label));
    var restore = el("button", "pane-action ic-rewind", t("removed.restore"));
    restore.type = "button";
    restore.disabled = busy !== null;
    restore.addEventListener("click", function () {
      setAccountState(entry.id, "restored", sourceName, selectedRegion);
    });
    row.appendChild(restore);
    card.appendChild(row);
  });
  host.appendChild(card);
}

function accountCard(account) {
  var off = account.disabled === true;
  // The upstream refused this sign-in and a forced refresh could not save it.
  // The row says so in its own words: the account is not waiting out a window,
  // and only a new sign-in brings it back.
  var refused = account.hold === "session";
  var restricted = account.hold === "restricted";

  // Listed but out of rotation: the app overwrote this account's sign-in with
  // the next one, so the card stays readable but says why it is not picked.
  var archived = account.archived === true;
  var status = el("span", "badge " + (off ? "off" : refused ? "dead" : restricted || account.cooling ? "cool" : "ok"),
    off ? t("acct.off") : refused ? t("badge.revoked") : restricted ? t("badge.restricted") : account.cooling ? t("badge.cooling") : t("badge.healthy"));
  var card = accountDisclosure("workbuddy", account, status);
  var head = el("div", "card-head");
  head.appendChild(el("span", "region-tag", regionLabel(account.region, true)));

  var controls = accountStateButtons("workbuddy", account.region, account);
  if (account.own === true) controls.appendChild(accountDeleteButton("workbuddy", account));
  head.appendChild(controls);
  card.appendChild(head);

  if (archived) head.appendChild(helpNote(t("risk.title"), t("acct.archivedHint"), "archive-note-" + account.id));
  if (refused) card.appendChild(el("div", "acct-alert hint finding-fail", t("acct.signInRefused")));
  if (restricted) card.appendChild(el("div", "acct-alert hint finding-fail", t("acct.restrictedHint")));

  var meta = el("div", "model-meta");
  if (account.cooling && account.cooldownUntil) {
    // A hold is not a rate limit: it names the moment the pool stops waiting,
    // not a window the upstream set.
    meta.appendChild(el("span", "finding-fail", t(refused ? "acct.holdUntil" : restricted ? "acct.restrictedUntil" : "acct.coolUntil", { time: formatStamp(account.cooldownUntil) })));
  }
  if (num(account.rateLimitHits, 0) > 0 && !refused && !restricted) {
    meta.appendChild(el("span", null, t("acct.hits", { hits: account.rateLimitHits })));
  }
  if (!account.cooling) {
    (account.modelCooldowns || []).forEach(function (mc) {
      meta.appendChild(el("span", "finding-fail", t("acct.modelCool", { model: mc.modelId, time: formatStamp(mc.until) })));
    });
  }
  if (meta.childElementCount) card.appendChild(meta);

  // A cold cache on the fast path: the main process has not read this
  // account's billing data yet, so say so instead of showing nothing.
  if (account.probePending === true) {
    card.appendChild(el("div", "hint muted", t("probe.pending")));
  } else if (refused) {
    // No read was spent on this account, so there is no credits figure and no
    // upstream error to show: the hold above is the whole story.
  } else if (account.creditsError) {
    card.appendChild(el("div", "hint finding-fail", t("credits.unavailable") + ": " + account.creditsError));
  } else if (account.credits) {
    card.appendChild(creditsBlock(account.credits, account.id, { floor: account }));
  }

  var checkinCard = checkinBlock(account);
  if (checkinCard) card.appendChild(checkinCard);
  return card;
}

function setCreditsOpen(wrap, key, shown) {
  openCredits[key] = shown;
  wrap.classList.toggle("open", shown);
  var head = wrap.querySelector(".credits-head");
  head.setAttribute("aria-expanded", shown ? "true" : "false");
  head.title = shown ? t("credits.collapse") : t("credits.expand");
  wrap.querySelector(".credits-body").hidden = !shown;
}

function creditsBlock(credits, key, options) {
  var settings = options || {};

  // Same rule as the upstream parser: a pack with nothing left in it is not
  // shown and not counted. `remain`, not `size` — a drained 50-credit month has
  // a size of 50 and would otherwise survive this filter as an empty row.
  var packages = (credits.packages || []).filter(function (pack) {
    return settings.keepEmpty === true || !(typeof pack.remain === "number" && pack.remain <= 0);
  });

  var expandable = packages.length > 0 || settings.floor || credits.expiringSoon > 0;
  var open = expandable && openCredits[key] === true;
  var wrap = el("div", "credits" + (open ? " open" : ""));
  if (settings.controls) wrap.classList.add("credits-inline");
  var head = expandable ? el("button", "credits-head") : el("div", "credits-head static");
  head.appendChild(el("span", "card-title", t("credits.title")));
  if (typeof credits.total === "number") {
    head.appendChild(el("span", "credit-total", formatCredits(credits.total)));
  } else if (!expandable || settings.controls) {
    head.appendChild(el("span", "muted", t("source.quotaUnknown")));
  }
  var nearestExpiry = typeof credits.nearestExpiryMs === "number" && credits.nearestExpiryMs > Date.now()
    ? credits.nearestExpiryMs
    : null;
  for (var packageIndex = 0; packageIndex < packages.length; packageIndex += 1) {
    var pack = packages[packageIndex];
    if (pack.limit || pack.remain === 0) continue;
    var packExpiry = typeof pack.expiresAtMs === "number" && pack.expiresAtMs > Date.now() ? pack.expiresAtMs : null;
    if (packExpiry && (nearestExpiry === null || packExpiry < nearestExpiry)) nearestExpiry = packExpiry;
  }
  if (nearestExpiry !== null) {
    var expirySoon = nearestExpiry - Date.now() < PACK_SOON_MS;
    head.appendChild(el("span", "credit-expiry ic-calendar" + (expirySoon ? " soon" : ""),
      t("credits.expiresAt", { date: formatDayStamp(nearestExpiry) })));
  }
  var points = packages.filter(function (pack) { return !pack.limit; });
  if (points.length > 0) {
    head.appendChild(el("span", "count-chip ic-coins", String(points.length)));
  }
  if (settings.floor) {
    var reserve = num(settings.floor.creditReserve, 0);
    if (reserve > 0) {
      head.appendChild(el("span", "badge keep", t("credits.keepBadge", { credits: reserve.toLocaleString() })));
    }
  }
  wrap.appendChild(head);
  if (settings.controls) wrap.appendChild(settings.controls);
  if (!expandable) return wrap;
  head.type = "button";
  head.id = "credits-" + key;
  head.setAttribute("aria-expanded", open ? "true" : "false");
  head.title = open ? t("credits.collapse") : t("credits.expand");
  head.appendChild(el("span", "caret", "›"));

  head.addEventListener("click", function () {
    // Toggled in place, not repainted: a rebuild removes the very button the
    // click used, and the page then forgets where it was scrolled to — the
    // accounts column has no scroller of its own. The state is read back on
    // every click, because this handler outlives the render that built it.
    setCreditsOpen(wrap, key, body.hidden);
  });
  var body = el("div", "credits-body");
  body.hidden = !open;
  points.forEach(function (pack) { body.appendChild(packRow(pack, !!settings.controls)); });
  if (typeof credits.expiringSoon === "number" && credits.expiringSoon > 0) {
    body.appendChild(el("div", "hint warn",
      t("credits.expiringSoon", { amount: formatCredits(credits.expiringSoon) })));
  }
  if (points.length < packages.length) {
    body.appendChild(el("div", "limit-title", t("credits.limits")));
    packages.forEach(function (pack) { if (pack.limit) body.appendChild(packRow(pack, true)); });
  }
  // The floor is an account setting, not a package detail, so it stays available
  // even when the billing read came back empty.
  if (settings.floor) body.appendChild(reserveRow(settings.floor));
  wrap.appendChild(body);
  return wrap;
}

/**
 * The credit floor for one account: an explicit save, not a blur side effect.
 *
 * The field is a draft; Save only lights up once the number differs from what
 * the host last reported, and the outcome is shown next to the button instead of
 * being written silently.
 */
function reserveRow(account) {
  var saved = num(account.creditReserve, 0);
  var wrap = el("div", "reserve");
  var label = el("label", "reserve-label", t("credits.keepAtLeast"));
  var input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.step = "1";
  input.className = "reserve-input";
  input.id = "reserve-" + account.id;
  label.htmlFor = input.id;
  input.value = reserveDrafts[account.id] === undefined ? String(saved) : reserveDrafts[account.id];
  input.setAttribute("aria-label", t("credits.keepAtLeast"));
  input.disabled = busy !== null;
  var unit = el("span", "reserve-unit", t("credits.keepUnit"));
  var button = el("button", "reserve-save ic-check");
  iconLabel(button, t("credits.keepSave"));
  button.type = "button";
  button.id = "reserve-save-" + account.id;

  var next;
  function updateSave() {
    next = /^\d+$/.test(input.value) ? Number(input.value) : NaN;
    button.disabled = busy !== null || !Number.isSafeInteger(next) || next === saved;
  }
  function save() {
    if (!button.disabled) setCreditReserve(account.id, next);
  }
  updateSave();
  input.addEventListener("input", function () {
    reserveDrafts[account.id] = input.value;
    updateSave();
  });
  button.addEventListener("click", save);
  input.addEventListener("keydown", function (event) {
    if (event.key === "Enter") save();
  });

  wrap.appendChild(label);
  wrap.appendChild(input);
  wrap.appendChild(unit);
  wrap.appendChild(button);
  wrap.appendChild(helpNote(t("credits.keepAtLeast"), t("credits.keepHint"), "reserve-note-" + account.id));
  return wrap;
}

/** One package line: name, remaining/size, and when it refreshes or expires. */
function packRow(pack, detailed) {
  var row = el("div", "pack");
  var name = doubaoPanelLabel(pack.nameKey === undefined ? pack.packageName : t(pack.nameKey));
  var category = doubaoPanelLabel(pack.category);
  var title = el("span", "pack-name");
  if (category && category !== name) title.appendChild(el("span", "pack-category", category));
  title.append(name || "—");
  var amount = formatCredits(pack.remain);
  if (pack.unit === "%") amount += "%";
  else if (pack.size !== undefined) amount = t("credits.package", { remain: amount, size: formatCredits(pack.size) });
  row.append(title, el("span", "pack-num", amount), packWhen(pack, detailed));
  return row;
}

/**
 * The window an expiry is worth flagging, shared by a pack's own date and the
 * account-wide one so both light up together.
 */
var PACK_SOON_MS = 3 * 24 * 60 * 60 * 1000;

/** The package expiry or renewal date reported by the upstream. */
function packWhen(pack, detailed) {
  if (!pack.monthly && pack.refreshAtMs > 0) {
    var time = formatDayStamp(pack.refreshAtMs) + " " + formatStamp(pack.refreshAtMs);
    return el("span", "pack-when", t(detailed ? "credits.resetsAt" : "credits.refreshAt", { time: time }));
  }
  if (pack.monthly === true) {
    if (typeof pack.refreshAtMs !== "number" || pack.refreshAtMs <= 0) {
      return el("span", "pack-when", t("credits.monthly"));
    }
    return el("span", "pack-when", t("credits.refreshAt", { time: formatDayStamp(pack.refreshAtMs) }));
  }
  if (pack.neverExpires === true) return el("span", "pack-when", t("credits.noExpiry"));
  if (typeof pack.expiresAtMs !== "number" || pack.expiresAtMs <= 0) return el("span", "pack-when", detailed ? "—" : "");
  // Same lower bound as the round above: an expiry already in the past is not
  // "soon", it is spent, and without this a stale row kept its warning badge.
  var soon = pack.expiresAtMs > Date.now() && pack.expiresAtMs - Date.now() < PACK_SOON_MS;
  return el("span", soon ? "pack-when pack-soon" : "pack-when", t("credits.expiresAt", {
    date: formatDayStamp(pack.expiresAtMs) + (detailed ? " " + formatStamp(pack.expiresAtMs) : ""),
  }));
}

function checkinBlock(account) {
  // A held sign-in is not read at all, so an error here would be the previous
  // read's; the account card already carries the hold and its remedy.
  if (account.checkinError && account.hold !== "session") {
    var failed = el("div", "checkin");
    failed.appendChild(el("span", "card-title", t("checkin.title")));
    failed.appendChild(el("span", "hint finding-fail", account.checkinError));
    return failed;
  }
  var checkin = account.checkin;
  // A region without a daily campaign reports no active check-in. Drawing the
  // title, a "no check-in" line and a disabled button for it only makes the
  // card look broken, so the whole block stays away.
  if (!checkin || (checkin.active !== true && checkin.todayCheckedIn !== true)) return null;

  var wrap = el("div", "checkin");
  wrap.appendChild(el("span", "card-title", t("checkin.title")));

  if (checkin.streakDays > 0) wrap.appendChild(el("span", "muted", t("checkin.streak", { days: checkin.streakDays })));
  if (!checkin.todayCheckedIn && checkin.dailyCredit > 0) wrap.appendChild(el("span", "muted", t("checkin.daily", { credit: checkin.dailyCredit })));
  // The milestone line names the day the bonus lands on, which is what upstream
  // reports as `nextStreakDay`; the bonus is granted when that day arrives.
  if (checkin.isStreakDay && checkin.streakBonusCredit > 0) {
    var milestone = checkin.nextStreakDay > 0 ? checkin.nextStreakDay : checkin.streakDays;
    wrap.appendChild(el("span", "badge free", t("checkin.bonus", { days: milestone, credit: checkin.streakBonusCredit })));
  }

  var busyHere = checkinBusy === account.id;
  // Upstream ships the button's own label when the campaign renames it.
  var idleLabel = checkin.todayCheckedIn ? t("btn.checkinDone") : t("btn.checkin");
  var button = el("button", "small " + (busyHere ? "primary is-busy" : checkin.todayCheckedIn ? "ic-check" : "primary ic-calendar"), busyHere ? t("checkin.claiming") : idleLabel);
  if (checkin.todayCheckedIn) iconLabel(button, idleLabel);
  button.type = "button";
  button.id = "checkin-" + sourceCheckinKey("workbuddy", account);
  button.setAttribute("aria-label", (busyHere ? t("checkin.claiming") : idleLabel) + ": " + account.label);
  // A whole-pool claim is in flight: this account is covered by it, so the
  // per-account button must not fire a second claim.
  button.disabled = checkin.todayCheckedIn || busyHere || busy !== null || checkinBusy !== null;
  button.addEventListener("click", function () { claimCheckin(account.id, button); });
  wrap.appendChild(button);

  if (checkin.todayCheckedIn && checkin.todayCredit > 0) {
    wrap.appendChild(el("span", "muted", t("checkin.claimed", { credit: checkin.todayCredit })));
  }
  return wrap;
}

/**
 * Where a control sat, and what would identify it after a rebuild.
 *
 * Rebuilding a column replaces every control in it — including the one a click
 * just focused. Chromium answers that removal by dropping the column's scroll
 * to the top and focus to <body>, so ticking a row near the end of a long
 * roster flings the pane back to the first row. Record the scroller offset and
 * where focus sat, then look both up again once the host is repopulated. A
 * column with no scroller of its own (the accounts one) rides along in the
 * document, and that offset travels with it too.
 */
function placeOf(host) {
  var active = document.activeElement;
  var keep = { line: host.scrollTop, page: pageScroll(), place: null };
  if (!active || !host.contains(active)) return keep;
  keep.place = controlRecord(active, host);
  return keep;
}

/**
 * The record that finds `node` again inside `host` after a rebuild.
 *
 * By identity where the control has an id, by position where the population is
 * unchanged, and by label otherwise — most controls here are built fresh on
 * every render and never carry an id, so the label is the only handle a later
 * pass has on the one the user actually pressed. Null for a control that is
 * none of the three kinds this panel focuses.
 */
function controlRecord(node, host) {
  var kind = node.tagName === "INPUT" ? "input"
    : node.tagName === "SELECT" ? "select"
      : node.tagName === "BUTTON" ? "button" : node.tagName === "SUMMARY" ? "summary" : null;
  if (!kind) return null;
  var group = host.querySelectorAll(kind);
  // A whole-panel render changes how many buttons exist, so an index recorded
  // before it can point at a different control afterwards — the focus would land
  // on the wrong button, which reads as the panel jumping somewhere the user
  // never clicked. The id, and failing that the label, is what survives that.
  var id = typeof node.id === "string" && node.id !== "" ? node.id : "";
  return {
    kind: kind,
    at: Array.prototype.indexOf.call(group, node),
    total: group.length,
    id: id,
    label: id === "" ? (node.textContent || "").trim() : "",
  };
}

/**
 * The control a record names, or null when this pass did not rebuild it.
 *
 * The id is matched by scanning the group rather than by building a `#id`
 * selector: the ids here are derived from account ids, and one holding a
 * character CSS reads specially would make the selector throw mid-render.
 */
function locateControl(host, place) {
  if (!place) return null;
  var group = host.querySelectorAll(place.kind);
  if (place.id !== "") {
    for (var at = 0; at < group.length; at += 1) {
      if (group[at].id === place.id) return group[at];
    }
    return null;
  }
  if (group.length === place.total) return group[place.at] || null;
  if (place.label === "") return null;
  for (var i = 0; i < group.length; i += 1) {
    if ((group[i].textContent || "").trim() === place.label) return group[i];
  }
  return null;
}

function restorePlace(host, keep) {
  host.scrollTop = keep.line;
  pageScrollTo(keep.page);
  if (!keep.place) return;
  var again = locateControl(host, keep.place);
  if (!again || !again.focus) return;
  // A control disabled by the very render pass that just ran cannot take focus:
  // the browser refuses it, the focus falls to the body, and the panel reads as
  // having jumped. There is no synchronous way around it — clearing `disabled`
  // for the focus call does not make the element focusable, and neither does a
  // temporary `tabindex` — so the focus is simply left where it is in that case.
  // The shake itself is still gone, because the scroll position is restored
  // above; what is lost is the focus ring on a control the user just pressed and
  // which is now inert anyway.
  if (again.disabled === true) return;
  again.focus({ preventScroll: true });
}

/**
 * The button, input or select an event landed on.
 *
 * Both the pointer and the keyboard path need the same answer: most controls are
 * rebuilt on every render, so the element itself cannot be the memory.
 */
function controlUnder(node) {
  while (node && node !== document.body) {
    if (node.tagName === "BUTTON" || node.tagName === "INPUT" || node.tagName === "SELECT" || node.tagName === "SUMMARY") return node;
    node = node.parentNode;
  }
  return null;
}

/**
 * The control the user last pressed, so a render pass that disabled it can hand
 * the focus back once it is live again. See `render`.
 */
var lastPressed = null;

/**
 * Record a press, for the focus hand-back in `render`.
 *
 * The whole locator is kept, not just the id: most controls here are built
 * fresh on every render and never carry one, so an id-only memory silently
 * skipped exactly the buttons the hand-back exists for.
 */
function notePress(node) {
  var body = document.body;
  lastPressed = node && body && body.contains(node) ? controlRecord(node, body) : null;
}

/** The document's own offset: a column with no scroller rides along in it. */
function pageScroll() {
  var root = document.scrollingElement || document.documentElement || document.body;
  return root && typeof root.scrollTop === "number" ? root.scrollTop : 0;
}

function pageScrollTo(top) {
  var root = document.scrollingElement || document.documentElement || document.body;
  if (root) root.scrollTop = top;
}

function renderModels(page = modelPage()) {
  var list = page.list;
  var previousSlot = draftSlot;
  draftSlot = page.source + "\u0000" + page.key;
  var previous = drafts[draftSlot];
  if (!previous || previous.revision !== stateRevision) {
    drafts[draftSlot] = { revision: stateRevision, draft: draftFor(list, page.selection, previous?.draft) };
  }
  draft = drafts[draftSlot].draft;

  $("modelListTitle").textContent = page.label;
  var doubao = page.source === "doubao";
  var fetching = doubao ? busy === "fetch-doubao" : busy === "fetch";
  var fetchButton = $("modelFetchBtn");
  show(fetchButton, page.source === "workbuddy" || doubao);
  iconLabel(fetchButton, t(fetching ? "models.modelsLoading" : doubao ? "doubao.refreshModels" : "models.fetchModelList"));
  fetchButton.classList.toggle("ic-download", !fetching);
  fetchButton.classList.toggle("is-busy", fetching);
  fetchButton.disabled = busy !== null || fetching || (doubao && (!sourceOn("doubao") || !state?.doubao?.activeAccountId));
  $("modelSearch").placeholder = t("models.searchModel");
  // A placeholder is not an accessible name: it disappears as soon as the box
  // has text in it, so the field announced itself as an unlabelled search.
  $("modelSearch").setAttribute("aria-label", t("models.searchModel"));
  var filter = $("modelSearch").value.trim().toLowerCase();
  var host = $("models");
  var keep = placeOf(host);
  clear(host);
  var published = publishedModels(list, page.cap);
  paintPageHint(page, published);

  var shown = list.filter(function (model) { return matchesModelSearch(model, filter); });
  if (list.length === 0) {
    // A <ul> whose only child is a <div> is an empty list to a screen reader,
    // and the empty state sits 40px in because the list indentation applies to
    // it too. The roster's own rows are list items, so this is one as well.
    host.appendChild(regionParked(page.source, page.region)
      ? parkedRegionBlock(page.source, page.region, "li")
      : el("li", "empty", state === null ? t("state.loading") : emptyRosterText(page)));
  } else if (shown.length === 0) {
    host.appendChild(el("li", "empty", t("models.noMatch")));
  }

  // The header box reflects the visible rows, matching the host: clearing the
  // search and ticking the box selects everything, filtering narrows it.
  var shownEnabled = shown.filter(function (model) { return draft[model.id] && draft[model.id].enabled; }).length;
  var selectAll = $("modelSelectAll");
  selectAll.disabled = busy !== null || shown.length === 0;
  selectAll.checked = shown.length > 0 && shownEnabled === shown.length;
  selectAll.indeterminate = shownEnabled > 0 && shownEnabled < shown.length;
  selectAll.title = selectAll.checked ? t("models.deselectAll") : t("models.selectAll");
  selectAll.setAttribute("aria-label", selectAll.title);

  shown.forEach(function (model) { host.appendChild(modelListRow(model, published)); });
  restorePlace(host, keep);
  renderChosen(list, previousSlot === draftSlot);
}

function emptyRosterText(page) {
  if (page.source === "doubao") {
    var info = state.doubao || {};
    if (!sourceOn("doubao")) return t("doubao.off");
    if (busy === "fetch-doubao") return t("models.modelsLoading");
    if (!info.accounts?.length) return t("doubao.needsLogin");
    if (!info.activeAccountId) return t("doubao.chooseAccountStatus");
    return page.error ? t("models.noDirectory") : t("doubao.modelsEmpty");
  }
  if (!sourceOn(page.source)) {
    return t(page.source === "workbuddy" ? "pool.sourceOff" : SOURCE_SECTIONS[page.source].off);
  }
  if (page.source === "workbuddy") return t("models.empty");
  // An empty roster that carries a directory error is a failed read, not a
  // missing gateway: the two need opposite remedies, so they get their own
  // sentences instead of sharing one that is always half wrong.
  return page.error !== "" ? t("models.noDirectory") : t("models.noGateway");
}

/**
 * The line under the columns: a gateway's own last error, or the note that
 * says how many models one provider may declare. Empty for a healthy pool.
 */
function paintPageHint(page, published) {
  var hint = $("modelPageHint");
  if (page.error !== "") {
    hint.className = "hint warn";
    hint.textContent = page.error;
  } else if (page.cap > 0 && published.size >= page.cap) {
    hint.className = "hint";
    hint.textContent = t("models.cappedHint", { count: page.cap });
  } else {
    hint.className = "hint";
    hint.textContent = "";
  }
}

/** The ids the desktop will really list: the ticked ones, in roster order, capped. */
function publishedModels(list, cap) {
  var out = new Set();
  for (var model of list) {
    if (draft[model.id]?.enabled) out.add(model.id);
    if (cap > 0 && out.size >= cap) break;
  }
  return out;
}

/** One row of the roster: a checkbox, the model's own name, its id and limits. */
function modelListRow(model, published) {
  var entry = draft[model.id];
  var row = el("li", "row");
  // The sheet opens on the right-hand column, and nothing on the roster said
  // which model it belonged to: the row washes only for "ticked", so the one
  // being edited looked like every other. The marker reads the same `entry.open`
  // the right column expands on, so the two cannot disagree. This paints it on
  // the rebuild; `paintEditingRow` repaints it in place when the sheet is toggled
  // from the right column, which needs the id on the element.
  row.setAttribute("data-model-id", model.id);
  if (entry && entry.open === true) row.classList.add("is-editing");
  var display = modelDisplay(model) || model.id;
  var label = el(entry.enabled ? "button" : "label", "row-label");

  var box = document.createElement("input");
  box.type = "checkbox";
  box.className = "row-check";
  box.checked = entry.enabled;
  box.disabled = busy !== null;
  box.addEventListener("change", function () {
    entry.enabled = box.checked;
    // An unticked model has no sheet, so the open state goes with the tick, the
    // way the × control drops both: left behind, the roster kept marking a row
    // that had nothing open, and a rebuild put the sheet back on a model the user
    // had just taken out of the selection.
    if (!entry.enabled) closeSheetOf(model.id);
    renderModels();
  });
  if (entry.enabled) {
    box.setAttribute("aria-label", display);
    row.appendChild(box);
    label.type = "button";
    label.disabled = box.disabled;
    label.appendChild(el("span", "sr-only", t("models.modelConfigurations") + ": "));
    label.addEventListener("click", function () { openModelSheet(model); });
  } else {
    label.appendChild(box);
  }

  var copy = el("span", "row-copy");
  // The name only. Qoder's ids are internal codes (`qmodel_38max`) and the
  // others repeat the name, so a second column of text never told the user
  // anything the row did not already say.
  var lead = el("span", "row-id", display);
  lead.title = display;
  copy.appendChild(lead);
  label.appendChild(copy);

  label.appendChild(el("span", "row-limits", modelLimits(model, entry)));

  var chips = tagOf(model);
  // A tick the desktop will never show is still a tick, so the row names the
  // reason instead of letting it look like a model that was dropped. An
  // unticked row is unpublished because it is unticked, not because of the cap.
  if (entry.enabled && !published.has(model.id)) chips.push({ text: t("models.capped"), tone: "" });
  if (chips.length > 0) {
    var chipHost = el("span", "row-tags");
    chips.forEach(function (chip) {
      var badge = el("span", "badge " + chip.tone, chip.text);
      if (chip.title) {
        badge.title = chip.title;
        badge.appendChild(el("span", "sr-only", " (" + chip.title + ")"));
      }
      chipHost.appendChild(badge);
    });
    label.appendChild(chipHost);
  }

  if (entry.enabled) {
    var hint = el("span", "row-open-hint", "›");
    hint.setAttribute("aria-hidden", "true");
    label.appendChild(hint);
  }

  row.appendChild(label);
  return row;
}

function closeSheetOf(id) {
  draft[id].open = false;
}

/**
 * Open one model's sheet and close the rest.
 *
 * One at a time: the roster's mark means "this is the model whose editor is open",
 * and two marked rows cannot both be that.
 */
function openSheetOf(id) {
  var entry = draft[id];
  if (!entry) return;
  Object.keys(draft).forEach(closeSheetOf);
  entry.open = true;
}

/**
 * Open or close one model's sheet from the right-hand column.
 *
 * The roster marker is repainted in place rather than by rebuilding the list: a
 * rebuild is what `openModelSheet` costs from the left, and doing that here would
 * throw away the roster's scroll offset and the focus inside the sheet every time
 * the sheet is collapsed.
 */
function toggleModelSheet(id) {
  var entry = draft[id];
  if (!entry) return;
  if (entry.open === true) closeSheetOf(id);
  else openSheetOf(id);
  renderChosen();
  paintEditingRow();
}

/**
 * Bring the roster's editing marker in step with the draft.
 *
 * One model has a sheet open, and that id can change from either column, so the
 * mark is repainted for every row rather than added to one: a row left marked
 * after the sheet moved read as the model being edited when it was not.
 */
function paintEditingRow() {
  var rows = $("models").querySelectorAll("[data-model-id]");
  for (var index = 0; index < rows.length; index += 1) {
    var entry = draft[rows[index].getAttribute("data-model-id")];
    if (entry && entry.open === true) rows[index].classList.add("is-editing");
    else rows[index].classList.remove("is-editing");
  }
}

function matchesModelSearch(model, filter) {
  return !filter || [model.id, model.nativeName, model.name, model.alias].some(function (text) {
    return text?.toLowerCase().includes(filter);
  });
}

function openModelSheet(model) {
  var id = model.id;
  var entry = draft[id];
  if (!entry || !entry.enabled) return;
  var search = $("chosenSearch");
  if (!matchesModelSearch(model, search.value.trim().toLowerCase())) search.value = "";
  openSheetOf(id);
  // Both columns: the left one is what draws the editing marker.
  renderModels();
  // The expanded row, not `#chosen`: that element is the scroller itself, and
  // `scrollIntoView` on it moves its ancestors, so a sheet below the fold opened
  // without coming into view. The rows sit inside the list, and are matched
  // through the attribute rather than a selector because a model id is not a CSS
  // identifier.
  var rows = $("chosen").querySelectorAll("[data-model-id]");
  for (var index = 0; index < rows.length; index += 1) {
    if (rows[index].getAttribute("data-model-id") !== id) continue;
    if (rows[index].scrollIntoView) rows[index].scrollIntoView({ block: "nearest" });
    break;
  }
}

/** The sheet view: every enabled model's editor, the selected one expanded. */
function renderChosen(list = modelPage().list, samePage = true) {
  $("modelEditTitle").textContent = t("models.modelConfigurations");
  $("chosenSearch").placeholder = t("models.searchChosen");
  $("chosenSearch").setAttribute("aria-label", t("models.searchChosen"));

  var updateSaveBar = paintSaveBar.bind(null, list);
  updateSaveBar();
  var chosen = list.filter(function (model) { return draft[model.id] && draft[model.id].enabled; });
  $("modelEditCount").textContent = String(chosen.length);

  var host = $("chosen");
  var keep = placeOf(host);
  var active = document.activeElement;
  var removeAt = -1;
  if (keep.place && active.classList.contains("chosen-remove")) {
    if (samePage) removeAt = Array.prototype.indexOf.call(host.querySelectorAll(".chosen-remove"), active);
    else keep.place = null;
  }
  clear(host);

  var filter = $("chosenSearch").value.trim().toLowerCase();
  var shown = chosen.filter(function (model) { return matchesModelSearch(model, filter); });
  if (shown.length === 0) {
    var empty = chosen.length === 0;
    host.appendChild(el("div", "empty", t(empty ? "models.noModelsChosen" : "models.noChosenMatch")));
    restorePlace(host, keep);
    if (keep.place) $(empty ? "modelSearch" : "chosenSearch").focus({ preventScroll: true });
    return;
  }

  var host_ul = el("ul", "chosen-list");
  shown.forEach(function (model) { host_ul.appendChild(modelSheetRow(model, active, updateSaveBar)); });
  host.appendChild(host_ul);
  if (busy !== null) {
    host.querySelectorAll("input, select, button").forEach(function (control) { control.disabled = true; });
  }
  if (removeAt >= 0 && !locateControl(host, keep.place)) {
    var buttons = host.querySelectorAll(".chosen-remove:enabled");
    if (buttons.length) keep.place.id = buttons[Math.min(removeAt, buttons.length - 1)].id;
  }
  restorePlace(host, keep);
}

/** The name a model shows everywhere: the user's alias when set, else the catalog's. */
function modelDisplay(model) {
  var alias = typeof model.alias === "string" ? model.alias.trim() : "";
  return alias !== "" ? alias : model.name;
}

/** One model's sheet row: summary line plus the collapsible field body. */
function modelSheetRow(model, active, updateSaveBar) {
  var entry = draft[model.id];
  var expanded = entry.open === true;
  var row = el("li", "chosen-row");
  row.setAttribute("data-model-id", model.id);

  var head = el("div", "chosen-head");
  // The name, the same as the roster row: the id it is filed under is not shown
  // anywhere in the panel, and the limits after it carry the settings.
  var display = modelDisplay(model) || model.id;
  var headId = el("span", "chosen-id", display);
  headId.title = display;
  head.appendChild(headId);
  head.appendChild(el("span", "chosen-limits", modelLimits(model, entry)));

  var advanced = el("button", expanded ? "chosen-advanced on" : "chosen-advanced", t("models.advanced"));
  advanced.type = "button";
  advanced.id = "model-advanced-" + model.id;
  advanced.setAttribute("aria-label", advanced.textContent + ": " + display);
  advanced.setAttribute("aria-expanded", expanded ? "true" : "false");
  advanced.addEventListener("click", function () {
    toggleModelSheet(model.id);
  });
  head.appendChild(advanced);

  var remove = el("button", "chosen-remove", "×");
  remove.type = "button";
  remove.id = "model-remove-" + model.id;
  remove.title = t("models.removeModel");
  remove.setAttribute("aria-label", remove.title + ": " + display);
  remove.addEventListener("click", function () {
    entry.enabled = false;
    // Removing the model being edited returns to the roster.
    closeSheetOf(model.id);
    renderModels();
  });
  head.appendChild(remove);
  row.appendChild(head);

  if (!expanded) return row;
  row.appendChild(modelSheetBody(model, entry, active, updateSaveBar));
  return row;
}

/**
 * The presets the host's own model editor offers, so a value picked here lands
 * on the same ladder. Kept in this order: the chips render left to right.
 */
var CONTEXT_WINDOW_PRESETS = [
  { tokens: 128000 },
  { tokens: 256000 },
  { tokens: 312000 },
  { tokens: 500000 },
  { tokens: 1000000 },
];
var MAX_OUTPUT_PRESETS = [
  { tokens: 4000 },
  { tokens: 8000 },
  { tokens: 16000 },
  { tokens: 32000 },
  { tokens: 128000 },
];
/** Every level the host's reasoning menu can carry, in its own order. */
var THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function withinCeiling(saved, ceiling) {
  if (typeof saved !== "number") return null;
  if (typeof ceiling !== "number" || ceiling <= 0) return saved;
  return Math.min(saved, ceiling);
}

var MODEL_OVERRIDE_FIELDS = Object.entries({
  alias: "alias", window: "contextWindow", output: "maxOutputTokens",
  images: "supportsImages", levels: "thinkingLevels", defaultLevel: "defaultThinkingLevel",
});
var MODEL_DRAFT_FIELDS = ["enabled", ...MODEL_OVERRIDE_FIELDS.map(function ([field]) { return field; })];

function fieldEdited(entry, field, baseline = entry.saved) {
  var value = entry[field];
  var saved = baseline[field];
  if (field === "alias") return value.trim() !== saved;
  if (field === "levels") return value?.join(",") !== saved?.join(",");
  return value !== saved;
}

function draftFor(list, selection, previous) {
  var enabled = selection.enabledModelIds && new Set(selection.enabledModelIds);
  var overrides = selection.overrides || {};
  // A loading or partial roster can temporarily omit a model with pending edits.
  var out = previous || Object.create(null);
  list.forEach(function (model) {
    var override = overrides[model.id] || {};
    var saved = {
      enabled: !enabled || enabled.has(model.id),
      alias: typeof override.alias === "string" ? override.alias : "",
      window: typeof override.contextWindow === "number" ? override.contextWindow : null,
      output: typeof override.maxOutputTokens === "number" ? override.maxOutputTokens : null,
      images: typeof override.supportsImages === "boolean" ? override.supportsImages : null,
      levels: Array.isArray(override.thinkingLevels) ? override.thinkingLevels : null,
      defaultLevel: typeof override.defaultThinkingLevel === "string" ? override.defaultThinkingLevel : null,
    };
    var entry = { ...saved, saved: saved, open: false };
    var prior = out[model.id];
    if (prior) {
      MODEL_DRAFT_FIELDS.forEach(function (field) {
        var typing = prior[field + "Edit"];
        if (!typing && !fieldEdited(prior, field)) return;
        var changed = fieldEdited(entry, field, prior.saved);
        entry[field] = prior[field];
        // Polling must not move the starting value of an edit past a conflicting save.
        if (changed && (typing || fieldEdited(entry, field))) {
          saved[field] = prior.saved[field];
          entry.conflict = true;
        }
      });
      entry.windowEdit = prior.windowEdit;
      entry.outputEdit = prior.outputEdit;
      entry.open = prior.open && entry.enabled;
    }
    out[model.id] = entry;
  });
  return out;
}

/**
 * The highest window a model accepts.
 *
 * Trae sells Max as a second, larger tier, so a model's default window is not its
 * ceiling. The Max figure is published beside the default; a model without one has
 * only the default, which is then its ceiling.
 */
function windowCeiling(model) {
  var max = model.maxContextWindow;
  var dev = model.nativeContextWindow;
  return typeof max === "number" && max > 0 && (typeof dev !== "number" || max > dev) ? max : dev;
}

/** The highest output budget the model grants at the window the draft is using. */
function outputCeiling(model, entry) {
  if (model.outputBudgetCeiling) return model.outputBudgetCeiling;
  if (!model.outputTiers) return model.nativeMaxOutputTokens;
  var size = effectiveWindow(model, entry);
  return model.outputTiers.find(function (tier) { return size <= tier.contextWindow; }).maxTokens;
}

// Keep the requested budget in the draft and derive the active limits from the menu.
function effectiveWindow(model, entry) {
  return withinCeiling(entry.window, windowCeiling(model)) ?? model.nativeContextWindow;
}
// Only the editable prompt budget has a default below its ceiling.
function defaultOutput(model, ceiling) {
  return model.outputBudgetCeiling ? Math.min(model.nativeMaxOutputTokens, ceiling) : ceiling;
}
function effectiveOutput(model, entry) {
  var ceiling = outputCeiling(model, entry);
  return Math.min(entry.output ?? defaultOutput(model, ceiling), ceiling);
}
function modelLimits(model, entry) {
  return formatTokens(effectiveWindow(model, entry)) + " · " + formatTokens(effectiveOutput(model, entry));
}
function effectiveImages(model, entry) {
  return entry.images === null ? model.nativeSupportsImages === true : entry.images;
}

// Include the model's default and ceiling when they fall between standard presets.
function paintPresets(wrap, presets, value, onPick, ceiling, defaultWindow) {
  var limit = typeof ceiling === "number" && ceiling > 0 ? ceiling : Infinity;
  var chips = presets.filter(function (preset) { return preset.tokens <= limit; });
  var has = function (tokens) { return chips.some(function (chip) { return chip.tokens === tokens; }); };
  [defaultWindow, limit].forEach(function (tokens) {
    if (!Number.isFinite(tokens) || tokens <= 0 || has(tokens)) return;
    chips.push({ tokens: tokens });
  });
  chips.sort(function (a, b) { return a.tokens - b.tokens; });
  // A field commits between pointerdown and click. Keep the pressed chip alive.
  wrap.querySelectorAll("button").forEach(function (chip) {
    if (!has(Number(chip.value))) chip.remove();
  });
  var next = wrap.firstChild;
  chips.forEach(function (preset) {
    var chip = next;
    if (chip && Number(chip.value) === preset.tokens) {
      next = chip.nextSibling;
    } else {
      chip = el("button", "preset", formatTokens(preset.tokens));
      chip.type = "button";
      chip.value = String(preset.tokens);
      chip.addEventListener("click", function () { onPick(preset.tokens); });
      wrap.insertBefore(chip, next);
    }
    chip.classList.toggle("active", preset.tokens === value);
    chip.setAttribute("aria-pressed", preset.tokens === value ? "true" : "false");
  });
}

/** A labelled field with optional help available by pointer or keyboard. */
function field(labelKey, helpKey, control) {
  var wrap = el("div", "field");
  var head = el("div", "field-head");
  head.appendChild(el("span", "field-label", t(labelKey)));
  // The label is a span beside the control, not a <label>, so the accessible
  // name has to be carried by the control itself.
  control.setAttribute("aria-label", t(labelKey));
  if (helpKey) {
    head.appendChild(helpNote(t(labelKey), t(helpKey)));
  }
  wrap.appendChild(head);
  wrap.appendChild(control);
  return wrap;
}

/** A checkbox row: one box, its label, and a change handler. */
function checkRow(labelKey, checked, onChange) {
  var label = el("label", "check");
  var box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.addEventListener("change", function () { onChange(box.checked); });
  label.appendChild(box);
  label.appendChild(el("span", null, t(labelKey)));

  return label;
}

// The sheet edits a draft. Saving sends the whole selection.
function modelSheetBody(model, entry, active, updateSaveBar) {
  var body = el("div", "sheet-body");

  // Number inputs expose no selection range. Reuse the focused node and bind it to the new draft.
  function sheetInput(name) {
    var id = "model-" + name + "-" + model.id;
    var input = active?.id === id ? active : document.createElement("input");
    input.id = id;
    return input;
  }

  // Alias
  var aliasInput = sheetInput("alias");
  aliasInput.type = "text";
  aliasInput.className = "text-input";
  aliasInput.value = entry.alias;
  aliasInput.placeholder = t("models.aliasPlaceholder");
  // An overlong alias makes the host reject the entire selection.
  aliasInput.maxLength = 120;
  aliasInput.oninput = function () {
    entry.alias = aliasInput.value;
    updateSaveBar();
  };
  body.appendChild(field("models.alias", "models.aliasHelp", aliasInput));

  function setWindow(tokens) {
    entry.window = tokens === model.nativeContextWindow ? null : tokens;
    entry.windowEdit = null;
    paintLimits();
  }
  var windowSize = effectiveWindow(model, entry);
  var windowCap = windowCeiling(model);
  var windowInput = numberInput(sheetInput("window"), entry, "windowEdit", windowSize, windowCap, setWindow, updateSaveBar);
  var windowCol = field("models.window", "models.windowFollows", windowInput);
  var contextPresets = model.contextWindowOptions?.length ? model.contextWindowOptions : CONTEXT_WINDOW_PRESETS;
  var windowPresets = el("div", "preset-row");
  windowCol.insertBefore(windowPresets, windowInput);

  var outputCap = outputCeiling(model, entry);
  var output = effectiveOutput(model, entry);
  var outputDefault;
  function setOutput(tokens) {
    entry.outputEdit = null;
    entry.output = tokens === outputDefault ? null : tokens;
    paintLimits();
  }
  var outputInput = numberInput(sheetInput("output"), entry, "outputEdit", output, outputCap, setOutput, updateSaveBar);
  var promptBudget = activeSource === "doubao";
  var outputLabel = promptBudget ? "doubao.outputBudget" : "models.maxOutput";
  var outputHelp = promptBudget ? "doubao.outputBudgetHelp" : "models.outputHelp";
  var outputCol = field(outputLabel, outputHelp, outputInput);
  var outputPresets = el("div", "preset-row");
  outputCol.insertBefore(outputPresets, outputInput);

  function paintLimits() {
    // Removing the old sheet during a refresh can fire change on its input.
    if (draft[model.id] !== entry) return;
    windowSize = effectiveWindow(model, entry);
    outputCap = outputCeiling(model, entry);
    output = effectiveOutput(model, entry);
    if (!entry.windowEdit) windowInput.defaultValue = windowInput.value = String(windowSize);
    if (!entry.outputEdit) outputInput.defaultValue = outputInput.value = String(output);
    outputInput.max = String(tokenLimit(outputCap));
    paintChips();
    var limits = modelLimits(model, entry);
    document.querySelectorAll(".row-limits, .chosen-limits").forEach(function (node) {
      if (node.closest("[data-model-id]").getAttribute("data-model-id") === model.id) node.textContent = limits;
    });
    updateSaveBar();
  }

  function paintChips() {
    outputDefault = defaultOutput(model, outputCap);
    paintPresets(windowPresets, contextPresets, windowSize, setWindow, windowCap, model.nativeContextWindow);
    var presets = promptBudget ? MAX_OUTPUT_PRESETS.filter(function (chip) {
      return chip.tokens !== Math.round(outputDefault / 1000) * 1000;
    }) : MAX_OUTPUT_PRESETS;
    paintPresets(outputPresets, presets, output, setOutput, promptBudget ? undefined : outputCap, outputDefault);
  }
  paintChips();

  var pair = el("div", "field-pair");
  pair.appendChild(windowCol);
  pair.appendChild(outputCol);
  body.appendChild(pair);

  // A partial menu limits the visible choices, but the draft can outlive it.
  var nativeLevels = model.nativeThinkingLevels || [];
  var available = activeSource === "workbuddy" ? THINKING_LEVELS : nativeLevels;
  var selectedLevels = entry.levels ?? nativeLevels;
  var levels = available.filter(function (level) { return selectedLevels.includes(level); });
  if (levels.length === 0) levels = nativeLevels;
  if (levels.length > 0) {
    var levelsWrap = el("div", "field");
    var levelsHead = el("div", "field-head");
    levelsHead.appendChild(el("span", "field-label", t("models.levels")));

    var defaultWrap = el("span", "default-level");
    defaultWrap.appendChild(el("span", "field-label", t("models.defaultLevel")));
    var defaultSelect = document.createElement("select");
    defaultSelect.className = "select";
    defaultSelect.setAttribute("aria-label", t("models.defaultLevel"));
    levels.forEach(function (level) {
      var option = document.createElement("option");
      option.value = level;
      option.textContent = level;
      defaultSelect.appendChild(option);
    });
    var chosenDefault = levels.includes(entry.defaultLevel) ? entry.defaultLevel : model.defaultThinkingLevel;
    defaultSelect.value = levels.includes(chosenDefault) ? chosenDefault : levels[0];
    defaultSelect.addEventListener("change", function () {
      entry.defaultLevel = defaultSelect.value;
      updateSaveBar();
    });
    defaultWrap.appendChild(defaultSelect);
    levelsHead.appendChild(defaultWrap);
    levelsWrap.appendChild(levelsHead);

    var levelRow = el("div", "level-row");
    available.forEach(function (level) {
      var on = levels.indexOf(level) >= 0;
      var chip = el("button", on ? "level active" : "level", level);
      chip.type = "button";
      chip.setAttribute("aria-pressed", on ? "true" : "false");
      chip.addEventListener("click", function () {
        var next = levels.slice();
        var at = next.indexOf(level);
        if (at >= 0) next.splice(at, 1);
        else next.push(level);
        next = available.filter(function (candidate) { return next.indexOf(candidate) >= 0; });
        // An empty set would mean "no reason menu", which the host cannot
        // express, so clearing every chip restores the catalog's own set.
        entry.levels = next.length === 0 ? null : next;
        if (entry.defaultLevel !== null && entry.levels !== null && entry.levels.indexOf(entry.defaultLevel) < 0) {
          entry.defaultLevel = null;
        }
        renderChosen();
      });
      levelRow.appendChild(chip);
    });
    levelsWrap.appendChild(levelRow);
    body.appendChild(levelsWrap);
  }

  if (activeSource !== "doubao" || model.id !== "image-gen") {
    var attach = el("div", "field");
    attach.appendChild(el("div", "field-head", t("models.capabilities")));
    var attachRow = el("div", "check-row");
    attachRow.appendChild(checkRow("models.imageInput", effectiveImages(model, entry), function (next) {
      entry.images = next === model.nativeSupportsImages ? null : next;
      renderChosen();
    }));
    attach.appendChild(attachRow);
    body.appendChild(attach);
  }

  return body;
}


// The host rejects the entire selection if a single budget exceeds this limit.
var MAX_TOKEN_BUDGET = 0xffffffff;

function tokenLimit(ceiling) {
  return typeof ceiling === "number" && ceiling > 0
    ? Math.min(Math.round(ceiling), MAX_TOKEN_BUDGET)
    : MAX_TOKEN_BUDGET;
}

function numberInput(input, entry, editKey, committed, ceiling, onChange, updateSaveBar) {
  input.type = "number";
  input.className = "num-input";
  input.max = String(tokenLimit(ceiling));
  input.min = "1";
  input.step = "1";
  input.defaultValue = String(committed);
  input.value = entry[editKey]?.text ?? input.defaultValue;
  input.oninput = function () {
    // A poll can temporarily lower the model limit before this edit loses focus.
    entry[editKey] = input.value === input.defaultValue ? null : { text: input.value, limit: Number(input.max) };
    updateSaveBar();
  };
  function commit() {
    var edit = entry[editKey];
    if (!edit) return;
    if (edit.text === "") {
      onChange(null);
      return;
    }
    var next = Number(edit.text);
    var limit = Math.max(edit.limit, Number(input.max));
    if (!Number.isSafeInteger(next) || next <= 0 || next > limit) {
      input.value = input.defaultValue;
      entry[editKey] = null;
      updateSaveBar();
      if (next > limit) note(t("models.overCeiling", { limit: String(limit) }));
      return;
    }
    onChange(next);
  }
  input.onchange = commit;
  // Restored text is assigned by script, so Enter and blur can arrive without change.
  input.onblur = commit;
  input.onkeydown = function (event) {
    if (event.key === "Enter") commit();
  };
  return input;
}

/** Trim trailing zeros from a decimal string: "1.50" -> "1.5", "1.00" -> "1". */
function trimFraction(value) {
  if (value.indexOf(".") < 0) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * A token count, formatted the way the model sheet reads it.
 *
 * One decimal at the K scale and two at the M scale, because 1,000,000 /
 * 1,048,576 / 1,050,000 are indistinguishable at one decimal and rounding them
 * together would overstate the smaller ones.
 */
function formatTokens(tokens) {
  var n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n < 1000) return String(n);
  var thousands = n / 1000;
  if (Number(thousands.toFixed(1)) < 1000) {
    return trimFraction(thousands.toFixed(1)) + "K";
  }
  return trimFraction((n / 1000000).toFixed(2)) + "M";
}

function formatCredits(value) {
  return Number.isFinite(value) ? value.toLocaleString(undefined, { maximumSignificantDigits: 15 }) : "—";
}

/**
 * Show or hide the save bar and keep its buttons in step with `busy`.
 *
 * Both branches have to write the button state. A save that makes the draft
 * clean (deselecting a model, say) hides the bar on the very render that ends
 * the save, so an early return here would leave the button reading "saving"
 * and disabled forever - the data lands, but the panel never says so.
 */
function paintSaveBar(list) {
  var dirty = list.some(function (model) {
    var entry = draft[model.id];
    if (entry.windowEdit || entry.outputEdit) return true;
    return MODEL_DRAFT_FIELDS.some(function (field) { return fieldEdited(entry, field); });
  });
  var saving = busy === "save";
  show($("savebar"), dirty);
  $("saveBtn").textContent = saving ? t("models.saving") : t("btn.save");
  $("saveBtn").classList.toggle("ic-check", !saving);
  $("saveBtn").classList.toggle("is-busy", saving);
  $("discardBtn").textContent = t("btn.discard");
  $("saveBtn").disabled = busy !== null;
  $("discardBtn").disabled = busy !== null;
  if (dirty) $("saveNote").textContent = t("models.dirty");
}

/**
 * The gateways are up and this plugin declared them, but the host refused the
 * registration - the usual case being a reload that raced the last declaration.
 * The state document carries the ids that are still missing, and a plugin
 * reload re-runs the registration, so that is what the line asks for. Nothing
 * is published by the panel to fix it.
 */
function renderHostHint() {
  var missing = state && Array.isArray(state.unpublishedDeclarations) ? state.unpublishedDeclarations : [];
  show($("hostHint"), missing.length > 0);
  if (missing.length === 0) return;
  $("hostHint").textContent = t("host.missing", { count: missing.length });
}

function renderDoctor() {
  $("checkTitle").textContent = t("check.title");
  $("reportDetails").textContent = t("check.details");
  $("reportDetails").parentElement.hidden = doctorResult === null;
  var checking = busy === "doctor";
  var run = $("doctorBtn");
  run.textContent = t(checking ? "check.running" : "btn.doctor");
  run.classList.toggle("ic-activity", !checking);
  run.classList.toggle("is-busy", checking);
  run.disabled = busy !== null;
  iconLabel($("copyBtn"), t("btn.copy"));
  $("copyBtn").disabled = checking || doctorResult === null;

  var host = $("findings");
  host.setAttribute("aria-busy", String(checking));
  clear(host);
  if (doctorResult === null) {
    $("report").textContent = "";
    return;
  }
  (doctorResult.findings || []).forEach(function (finding) {
    var row = el("div", "finding");
    var mark = el("span", finding.ok ? "finding-pass ic-check" : "finding-fail ic-x");
    mark.title = t(finding.ok ? "check.pass" : "check.fail");
    mark.appendChild(el("span", "sr-only", mark.title));
    row.appendChild(mark);
    row.appendChild(el("span", "finding-id", finding.id));
    row.appendChild(el("span", "finding-detail", finding.detail));
    host.appendChild(row);
  });
  $("report").textContent = doctorResult.report || "";
}

/**
 * The endpoint the footer names: the pool's own shim for WorkBuddy, that
 * source's gateway for Trae and Qoder. A WorkBuddy address says nothing about
 * the model list above it, which is what the page is about.
 */
function footerEndpoint() {
  if (activeSource === "doubao") {
    return sourceOn("doubao") ? { on: true, url: t("doubao.adapter") } : { on: false, text: t("doubao.off") };
  }
  if (activeSource === "workbuddy") {
    var shim = state.shims ? state.shims[activeRegion] : null;
    return shim && shim.running
      ? { on: true, url: shim.baseUrl }
      : { on: false, text: t("foot.shimOff") };
  }
  var row = sourceGatewayRow(activeSource, activeRegionOf(activeSource));
  return row
    ? { on: true, url: "http://127.0.0.1:" + row.port + "/v1" }
    : { on: false, text: t("foot.shimOff") };
}

function renderFooter() {
  var foot = $("foot");
  var endpointOpen = foot.querySelector(".foot-check")?.open === true;
  clear(foot);
  if (state === null) return;
  var endpoint = footerEndpoint();
  var endpointDetails = el("details", "foot-check");
  endpointDetails.open = endpointOpen;
  var endpointTrigger = el("summary", "ic-info");
  iconLabel(endpointTrigger, t("check.title"));
  var endpointChip = el("span", "endpoint-chip" + (endpoint.on ? "" : " off"));
  endpointChip.append(
    el("span", "", t("foot.shim")),
    el("code", "", endpoint.on ? endpoint.url : endpoint.text),
  );
  endpointDetails.append(endpointTrigger, endpointChip);
  foot.appendChild(endpointDetails);
  // Either the gateway could not sign in, or it is still serving a roster from
  // an earlier read. Both are worth saying out loud; the message leads with the
  // reason so it does not have to guess which of the two it is. Only the pool's
  // gateway carries one, and only while the pool is on screen: the other two
  // report theirs in their own strip.
  var rosterWarning = activeSource === "workbuddy" && state.warnings ? state.warnings[activeRegion] : undefined;
  if (rosterWarning) {
    foot.appendChild(el("span", "muted",
      t("foot.rosterStale", { region: regionLabel(activeRegion, false), detail: rosterWarning })));
  }
}

function render() {
  // Every render pass rebuilds most of the panel, so the element holding focus
  // is destroyed and the browser scrolls its replacement into view — the shake a
  // click produces. Record what had focus and where the page was, and put both
  // back afterwards. The same guard the account and model columns already use,
  // lifted to the whole panel.
  var keep = placeOf(document.body);
  renderHeader();
  renderAutoCheckin();
  renderGrowth();
  renderComposerPoints();
  renderHostHint();
  renderRegionTabs();
  renderModelRegionTabs();
  renderWorkbuddyHead();
  renderPoolStrip();
  renderSourceStrip("trae");
  renderSourceStrip("qoder");
  renderDoubaoStrip();
  scheduleDoubaoLoginPoll();
  renderAccounts();
  renderModels();
  renderDoctor();
  renderFooter();
  restorePlace(document.body, keep);
  // A control the pass itself disabled cannot be refocused — the browser refuses
  // focus on a disabled element, and no amount of clearing the flag inside one
  // task changes that. So the control the user last pressed is remembered, and
  // when the busy pass ends the focus is handed back to it. Without this the
  // focus sat on the body after every click, and keyboard users lost their place.
  // The memory is cleared once the focus is back, so a later click on empty space
  // stays where it was instead of being pulled onto that button by the next poll.
  if (lastPressed !== null && document.activeElement === document.body) {
    var back = locateControl(document.body, lastPressed);
    if (back && !back.disabled && back.focus) {
      back.focus({ preventScroll: true });
      lastPressed = null;
    }
  }
  // A pending pass whose poll was stopped (or never started) gets its watcher
  // back here: every state adoption ends in this render, and the log row is the
  // only thing that reports the pass as running. Once the pass has landed there
  // is nothing left to watch, so the banner it set is cleared here as well.
  if (state && state.autoCheckin && state.autoCheckin.last && state.autoCheckin.last.pending === true) {
    pollCheckinLog(checkinPollAttempts);
  } else if (checkinBusyNote) {
    checkinBusyNote = false;
    if (bannerText === t("pool.checkinAllBusy")) note(null);
  }
}

// ---------------------------------------------------------------- actions

var stateRevision = 0;

function adopt(next) {
  if (next && typeof next === "object") {
    var wasRunning = state?.growth?.running === true;
    state = next;
    stateRevision += 1;
    if (!loginBusy || loginSource === "doubao") {
      loginBusy = doubaoLoginActive(next.doubao?.login);
      if (loginBusy) loginSource = "doubao";
    }
    var growth = next.growth;
    if (growth && growth.readEpoch >= growthReadEpoch) {
      // A same-epoch poll may have started before the explicit read finished.
      if (growth.readEpoch > growthReadEpoch || growthState === null) growthState = growth.read;
      growthReadEpoch = growth.readEpoch;
    }
    // Any of the status polls can be the first to see the pass finish.
    if (wasRunning && !growth?.running && activeTab === "growth" && growthStale()) readGrowth();
  }
}

var busyControlSnapshots = new WeakMap();
var pageInteractionLocks = 0;

function lockPageInteraction() {
  if (pageInteractionLocks++ > 0) return;
  var page = document.querySelector(".page");
  if (page) {
    page.inert = true;
    page.setAttribute("aria-busy", "true");
  }
  ["rescanBtn", "resetBtn", "refreshBtn"].forEach(function (buttonId) {
    var control = $(buttonId);
    if (control) control.disabled = true;
  });
}

function unlockPageInteraction() {
  if (pageInteractionLocks <= 0) return;
  pageInteractionLocks -= 1;
  if (pageInteractionLocks > 0) return;
  var page = document.querySelector(".page");
  if (page) {
    page.inert = false;
    page.removeAttribute("aria-busy");
  }
}

function markControlBusy(button, label) {
  if (!button || button.tagName !== "BUTTON") return null;
  var previous = busyControlSnapshots.get(button);
  if (previous) return previous;
  var feedback = {
    button: button,
    className: button.className,
    disabled: button.disabled,
    title: button.title,
    ariaBusy: button.getAttribute("aria-busy"),
    children: label ? Array.prototype.slice.call(button.childNodes) : null,
  };
  var icon = /(?:^|\s)(ic-[\w-]+)(?=\s|$)/.exec(feedback.className);
  if (icon) button.classList.remove(icon[1]);
  button.classList.add("is-busy");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  if (label) {
    if (button.classList.contains("icon-only")) iconLabel(button, label);
    else button.textContent = label;
  }
  busyControlSnapshots.set(button, feedback);
  return feedback;
}

function clearControlBusy(feedback) {
  if (!feedback || busyControlSnapshots.get(feedback.button) !== feedback) return;
  feedback.button.className = feedback.className;
  feedback.button.disabled = feedback.disabled;
  feedback.button.title = feedback.title;
  if (feedback.children) {
    while (feedback.button.firstChild) feedback.button.removeChild(feedback.button.firstChild);
    feedback.children.forEach(function (child) { feedback.button.appendChild(child); });
  }
  if (feedback.ariaBusy === null) feedback.button.removeAttribute("aria-busy");
  else feedback.button.setAttribute("aria-busy", feedback.ariaBusy);
  busyControlSnapshots.delete(feedback.button);
}

var runBusyControl = null;
var runBusyFeedback = null;

function immediateBusyLabel(id) {
  if (id === "refresh") return t("btn.refreshing");
  if (id === "doctor") return t("check.running");
  if (id === "fetch" || id === "fetch-doubao") return t("models.modelsLoading");
  if (id === "growth") return t("growth.running");
  if (id === "autoCheckin") return t("models.saving");
  if (id === "checkin") return t("auto.running");
  if (id === "keepAlive") return t("keepAlive.running");
  if (id.indexOf("checkin-") === 0) return t("checkin.claiming");
  if (id.indexOf("quota-") === 0) return t("btn.refreshing");
  return "";
}

function runBusy(id, work) {
  // A second action while one is running must answer here, once: every caller
  // answers with its own `.catch(function () {})`, so rejecting only here would
  // make the click do nothing and say nothing. The banner is raised here so a
  // busy panel answers every control the same way.
  if (busy !== null || pageInteractionLocks > 0) {
    note(t("err.busy"), "warn");
    return Promise.reject(new Error("panel is busy"));
  }
  var pressedControl = runBusyControl;
  runBusyControl = null;
  if (!pressedControl) {
    var activeControl = controlUnder(document.activeElement);
    pressedControl = activeControl && activeControl.getAttribute("role") !== "tab"
      && !activeControl.hasAttribute("data-source")
      ? activeControl : id === "doctor" ? $("doctorBtn") : null;
  }
  notePress(pressedControl || document.activeElement);
  busy = id;
  runBusyFeedback = markControlBusy(pressedControl, immediateBusyLabel(id));
  lockPageInteraction();
  renderHeader();
  var revision = stateRevision;
  return work().then(function (result) {
    busy = null;
    clearControlBusy(runBusyFeedback);
    runBusyFeedback = null;
    unlockPageInteraction();
    if (revision !== stateRevision) keepNewerDoubaoReadings(result?.doubao?.accounts);
    // A host answer may still be detecting behind the click. Adopt it through
    // the same polling path the initial open uses, but only when it actually
    // reports that state: most settings/reset answers omit `refreshing`, and
    // adopting those here must not cancel a poll already running.
    var rendered = false;
    if (result && result.accounts && typeof result.refreshing === "boolean") {
      adoptAndMaybePoll(result, 0);
      rendered = true;
    } else if (result && result.accounts) {
      adopt(result);
    }
    if (result && result.stale === true) note(t("err.stale"), "warn");
    else note(null);
    if (!rendered) render();
    pollCheckinLog(0);
    return result;
  }).catch(function (error) {
    busy = null;
    clearControlBusy(runBusyFeedback);
    runBusyFeedback = null;
    unlockPageInteraction();
    note(String(error && error.message ? error.message : error));
    render();
    pollCheckinLog(0);
    throw error;
  });
}

/**
 * Panel poll timer for the background detection pass.
 *
 * The main process answers an open from cache and refreshes behind it, so the
 * panel has to come back for the refreshed document rather than assume the
 * first answer was final.
 */
var refreshPoll = null;
var REFRESH_POLL_MS = 1200;

function stopPolling() {
  if (refreshPoll !== null) {
    window.clearTimeout(refreshPoll);
    refreshPoll = null;
  }
}

/**
 * Adopt one document, then keep asking while the main process reports that a
 * detection pass is still running. Bounded so a permanently failing refresh
 * cannot spin forever.
 */
function adoptAndMaybePoll(next, attempts) {
  adopt(next);
  render();
  if (!next || next.refreshing !== true || !pageIsVisible()) { stopPolling(); return; }
  if (attempts >= 15) {
    // Giving up on the pass, not on the document. Leaving `refreshing` set here
    // left the header saying "detecting…" for good: nothing else comes back for
    // it, so the flag had to be cleared by the one who stopped watching.
    stopPolling();
    adopt(next && typeof next === "object" ? Object.assign({}, next, { refreshing: false }) : next);
    render();
    return;
  }
  stopPolling();
  refreshPoll = window.setTimeout(function () {
    // Hidden pages keep no watch: the pass behind this poll belongs to the
    // plugin, and a page nobody is looking at does not need the document.
    if (!pageIsVisible()) { stopPolling(); return; }
    // Keep the timer id until the reply. Other updates can change stateRevision within one pass.
    var poll = refreshPoll;
    var revision = stateRevision;
    invoke("xd.state").then(function (again) {
      if (refreshPoll !== poll) return;
      refreshPoll = null;
      if (revision !== stateRevision) {
        if (state && state.refreshing === true) adoptAndMaybePoll(state, attempts + 1);
        return;
      }
      adoptAndMaybePoll(again, attempts + 1);
    }).catch(function () {
      if (refreshPoll !== poll) return;
      refreshPoll = null;
      if (!state || state.refreshing !== true) return;
      adopt(Object.assign({}, state, { refreshing: false }));
      render();
    });
  }, REFRESH_POLL_MS);
}

var checkinPoll = null;
var CHECKIN_POLL_MS = 2000;
var CHECKIN_POLL_LIMIT = 90;
var CHECKIN_POLL_SLOW_MS = 10000;
/**
 * How many intermittent polls in a row may fail before the watch gives up.
 *
 * The watch exists to keep a long pass's row from reading "running" all day,
 * but it re-armed itself on every failure without ever clearing the flag it was
 * watching, so a plugin that had stopped answering left a 10 s poll running for
 * the life of the page. Three failures in a row is a dead channel, not a slow
 * pass.
 */
var CHECKIN_POLL_MAX_FAILURES = 3;
var checkinPollAttempts = 0;
var checkinPollAt = null;
var checkinPollFailures = 0;

function stopCheckinPoll() {
  if (checkinPoll !== null) {
    window.clearTimeout(checkinPoll);
    checkinPoll = null;
  }
}

var growthPoll = null;
var GROWTH_POLL_MS = CHECKIN_POLL_MS;
var GROWTH_POLL_MAX_FAILURES = CHECKIN_POLL_MAX_FAILURES;
var growthPollFailures = 0;

function stopGrowthPoll() {
  if (growthPoll !== null) {
    window.clearTimeout(growthPoll);
    growthPoll = null;
  }
}

/**
 * Keep asking for the document while a growth pass is still running.
 *
 * The host answers "run now" after its budget even when the pass continues and
 * leaves `growth.running` set. Without this watch the card's button stayed
 * disabled after that answer, so once the pass landed there was no way to start
 * another one.
 */
function pollGrowthRun() {
  if (!state || !state.growth || state.growth.running !== true || !pageIsVisible()) {
    stopGrowthPoll();
    return;
  }
  // A pending check-in pass already has `pollCheckinLog` asking for the same
  // document, and that watch clears once the pass lands.
  if (state.autoCheckin && state.autoCheckin.last && state.autoCheckin.last.pending === true) {
    stopGrowthPoll();
    return;
  }
  if (busy !== null) { stopGrowthPoll(); return; }
  if (growthPoll !== null) return;
  growthPoll = window.setTimeout(function () {
    growthPoll = null;
    var revision = stateRevision;
    invoke("xd.state").then(function (again) {
      if (revision !== stateRevision) { pollGrowthRun(); return; }
      if (busy !== null) { stopGrowthPoll(); return; }
      adopt(again);
      growthPollFailures = 0;
      render();
    }).catch(function () {
      if (revision !== stateRevision) return;
      growthPollFailures += 1;
      if (growthPollFailures < GROWTH_POLL_MAX_FAILURES) { pollGrowthRun(); return; }
      stopGrowthPoll();
      if (state && state.growth && state.growth.running === true) {
        adopt(Object.assign({}, state, { growth: Object.assign({}, state.growth, { running: false }) }));
        render();
      }
    });
  }, GROWTH_POLL_MS);
}

/**
 * Whether this page is worth polling for.
 *
 * The panel is a page in the host's window, not a background service: when it is
 * hidden nobody is watching what a poll would bring back, so both loops stop and
 * the next render re-arms whatever is still running.
 */
function pageIsVisible() {
  return document.hidden !== true;
}

/** Keep reading the log while a check-in pass is still marked pending. */
function pollCheckinLog(attempts) {
  var last = state && state.autoCheckin && state.autoCheckin.last;
  if (!last || last.pending !== true || !pageIsVisible()) {
    if (checkinBusyNote) {
      checkinBusyNote = false;
      if (bannerText === t("pool.checkinAllBusy")) note(null);
    }
    stopCheckinPoll();
    return;
  }
  // Progress is counted per pass: a new `at` starts a fresh fast window, and a
  // failure count from the previous pass would otherwise cut the new one short.
  var stamp = typeof last.at === "string" ? last.at : "";
  if (stamp !== checkinPollAt) { checkinPollAt = stamp; attempts = 0; checkinPollFailures = 0; }
  checkinPollAttempts = attempts;
  // A pass running beside another action is not a reason to stop watching it,
  // but the poll must not run while that action re-renders. `runBusy` calls
  // back here when it finishes, so dropping the timer now is safe.
  if (busy !== null && busy !== "checkin") { stopCheckinPoll(); return; }
  if (checkinPoll !== null) return;
  // Past the fast window the pass is either long or wedged; keep a slow watch
  // instead of giving up, or the row reads "running" for the rest of the day.
  var delay = attempts >= CHECKIN_POLL_LIMIT ? CHECKIN_POLL_SLOW_MS : CHECKIN_POLL_MS;
  checkinPoll = window.setTimeout(function () {
    checkinPoll = null;
    var revision = stateRevision;
    invoke("xd.state").then(function (again) {
      if (revision !== stateRevision) { pollCheckinLog(attempts + 1); return; }
      // Another action adopted the state; its own render re-arms the watch.
      if (busy !== null && busy !== "checkin") { stopCheckinPoll(); return; }
      adopt(again);
      // Set before `render()`: its tail re-arms this loop with whatever
      // `checkinPollAttempts` holds, and `checkinPoll !== null` from there made
      // the recursive call below return without doing anything - so the count
      // never advanced and the slow window was never reached.
      checkinPollAttempts = attempts + 1;
      checkinPollFailures = 0;
      render();
    }).catch(function () {
      if (revision !== stateRevision) return;
      // A failing channel leaves the flag set, so re-arming here without a bound
      // polled forever. The watch gives up and clears what it was watching, the
      // same way `adoptAndMaybePoll` does.
      checkinPollFailures += 1;
      if (checkinPollFailures < CHECKIN_POLL_MAX_FAILURES) { pollCheckinLog(attempts + 1); return; }
      stopCheckinPoll();
      if (state && state.autoCheckin && state.autoCheckin.last) {
        adopt(Object.assign({}, state, {
          autoCheckin: Object.assign({}, state.autoCheckin, {
            last: Object.assign({}, state.autoCheckin.last, { pending: false }),
          }),
        }));
        render();
      }
    });
  }, delay);
}

function refresh() {
  return runBusy("refresh", function () {
    // The Refresh button asks for a completed detection pass, not the cache.
    return invoke("xd.state", { wait: true });
  }).then(function () { refreshDoubaoAccounts(true); }).catch(function () {});
}

function rescan() {
  return runBusy("rescan", function () { return invoke("xd.rescan"); })
    .then(function (next) { announce(t("pool.summary", {
      count: (next.accounts || []).length,
      cooling: (next.accounts || []).filter(isCooling).length,
    })); })
    .catch(function () {});
}

function clearCooldowns() {
  return runBusy("reset", function () { return invoke("xd.resetCooldowns"); }).catch(function () {});
}

function setPreferredAccount(accountId) {
  return runBusy("account", function () {
    return invoke("xd.preferAccount", { region: activeRegion, accountId: accountId });
  }).catch(function () {});
}

/**
 * Switch one account off, on, out of the pool, or back into it.
 *
 * Every branch answers with the whole status document, so the panel redraws
 * from what was actually stored rather than from what was clicked.
 */
function setAccountState(accountId, next, source, region) {
  if (busy !== null) return Promise.resolve();
  return runBusy("account", function () {
    return invoke("xd.setAccountState", {
      ...(source === "trae" || source === "qoder" ? { source: source } : {}),
      region: region || activeRegion,
      accountId: accountId,
      state: next,
    });
  }).catch(function (error) {
    note(t("acct.stateError", { message: error && error.message ? error.message : String(error) }));
  });
}

/** Save the credit floor for one account; 0 clears it. */
function setCreditReserve(accountId, reserve) {
  if (busy !== null) return Promise.resolve();
  return runBusy("reserve", function () {
    return invoke("xd.setCreditReserve", { region: activeRegion, accountId: accountId, reserve: reserve }).then(function (next) {
      delete reserveDrafts[accountId];
      return next;
    });
  }).catch(function (error) {
    note(t("acct.stateError", { message: error && error.message ? error.message : String(error) }));
  });
}

/** Save one source's usage mode; WorkBuddy's pool applies it live. */
function setDistribution(source, next) {
  var workbuddy = source === "workbuddy";
  return runBusy("distribution", function () {
    return invoke(
      workbuddy ? "xd.distribution" : "xd.sourceDistribution",
      workbuddy ? { region: activeRegion, distribution: next } : { source: source, distribution: next }
    );
  }).catch(function () {});
}

function setComposerPoints(enabled) {
  return runBusy("composer", function () {
    return invoke("xd.setComposerPoints", { enabled: enabled === true });
  }).catch(function () {});
}

/** Switch one source (workbuddy / trae / qoder) on or off; the answer is the refreshed document. */
function setSource(source, enabled) {
  if (state?.enabled === false) return Promise.resolve();
  return runBusy("source", function () {
    return invoke("xd.setSource", { source: source, enabled: enabled });
  }).then(function () { if (enabled) refreshDoubaoAccounts(); }).catch(function () {});
}


/**
 * Read the hours box: a comma-separated list of whole hours, or null when
 * something in it is not an hour. An empty box means "keep the default", which
 * is what the background side does with an empty list too.
 */
function parseCheckinHours(text) {
  var parts = String(text).split(",").map(function (part) { return part.trim(); })
    .filter(function (part) { return part !== ""; });
  var hours = [];
  for (var i = 0; i < parts.length; i += 1) {
    if (!/^\d{1,2}$/.test(parts[i])) return null;
    var hour = Number(parts[i]);
    if (hour > 23) return null;
    if (hours.indexOf(hour) < 0) hours.push(hour);
  }
  return hours;
}

/** Send only the edited field; another panel may have changed the rest. */
function setAutoCheckin(patch) {
  return runBusy("autoCheckin", function () {
    return invoke("xd.setAutoCheckin", patch).then(function (result) {
      if (patch.hours) autoHoursDraft = null;
      return result;
    });
  }).catch(function () {});
}

/** Run one keep-alive pass by hand. */
function runKeepAliveNow() {
  return runBusy("keepAlive", function () {
    return invoke("xd.keepAlive", {});
  }).catch(function () {});
}

function claimCheckin(accountId, trigger) {
  // The same guard the other three claim paths carry: a claim started on top of
  // a rescan or a refresh is two passes writing the same document.
  if (busy !== null || checkinBusy !== null) return Promise.resolve();
  checkinBusy = accountId;
  var feedback = markControlBusy(trigger, t("checkin.claiming"));
  lockPageInteraction();
  return Promise.resolve().then(function () { return invoke("xd.checkin", { accountId: accountId }); }).then(function (payload) {
    checkinBusy = null;
    clearControlBusy(feedback);
    unlockPageInteraction();
    if (payload && payload.state) adopt(payload.state);
    note(null);
    render();
    if (payload && payload.result && payload.result.credit > 0) {
      note(t("checkin.claimed", { credit: payload.result.credit }));
    }
  }).catch(function (error) {
    checkinBusy = null;
    clearControlBusy(feedback);
    unlockPageInteraction();
    note(String(error && error.message ? error.message : error));
    render();
  });
}

/**
 * Tick or untick every row the current filter shows.
 *
 * Scoped to the visible rows on purpose: the header box sits above a filtered
 * list, so "select all" that touched hidden rows would contradict what is on
 * screen (the host does the same).
 */
function toggleAllVisible() {
  var wanted = $("modelSelectAll").checked;
  var filter = $("modelSearch").value.trim().toLowerCase();
  var page = modelPage();
  page.list.forEach(function (model) {
    if (!matchesModelSearch(model, filter)) return;
    var entry = draft[model.id];
    if (!entry) return;
    entry.enabled = wanted;
    // Unticking through the header drops the sheet exactly as the row's own tick
    // does, or the roster keeps marking a model the header just took out.
    if (!wanted) closeSheetOf(model.id);
  });
  renderModels(page);
}

/**
 * Fetch the pool's list: re-read the desktop sign-ins, then re-read its
 * catalog from the upstream.
 *
 * Both halves matter here. The pool's roster comes from WorkBuddy's own
 * catalogue, which is read per signed-in account, so a new account and a
 * changed upstream roster are discovered by the same gesture - which is what
 * the button reads as. Trae and Qoder re-read their own directory on their
 * clock, so this button is theirs to hide, not to fake.
 */

function fetchModelList() {
  if (activeSource === "doubao") {
    return runBusy("fetch-doubao", function () { return invoke("xd.doubao.refreshModels"); }).catch(function () {});
  }
  return runBusy("fetch", function () { return invoke("xd.rescan"); }).catch(function () {});
}

/**
 * Ask the plugin for a live model roster, silently, once per panel.
 *
 * Opening the panel is when the list has to be right: a roster read that timed
 * out while the host was starting leaves the plugin's static fallback in force,
 * and the model page then listed the fallback's own models and reported the
 * user's saved choice as retired - on every start, until a manual fetch. The
 * model page keeps its own "fetch list" button for a deliberate re-read.
 */
var modelRosterRequested = false;
function requestModelRoster() {
  if (bridge === null) return;
  if (activeSource === "doubao") {
    var info = state?.doubao;
    if (busy === null && sourceOn("doubao") && info?.activeAccountId && !info.models.length) fetchModelList();
    return;
  }
  if (modelRosterRequested) return;
  modelRosterRequested = true;
  var revision = stateRevision;
  invoke("xd.fetchModels").then(function (next) {
    if (revision !== stateRevision) {
      modelRosterRequested = false;
      return;
    }
    adoptAndMaybePoll(next, 0);
  }).catch(function (error) {
    modelRosterRequested = false;
    if (revision === stateRevision) note(error.message, "warn");
  });
}

function discardDraft() {
  // Only the page in view: another page's unsaved edits are not this button's to
  // throw away.
  if (draftSlot !== null) delete drafts[draftSlot];
  draft = null;
  draftSlot = null;
  renderModels();
  note(null);
}

async function submitModels(opened, submittedDraft) {
  adopt(await invoke("xd.state"));
  var page = modelPage();
  var shown = new Set(opened.list.map(function (model) { return model.id; }));
  page.list = page.list.filter(function (model) { return shown.has(model.id); });
  if (page.source !== opened.source || page.key !== opened.key || page.list.length !== shown.size) {
    throw new Error(t("models.listChanged"));
  }
  var entries = draftFor(page.list, page.selection, submittedDraft);
  var doubao = page.source === "doubao";
  var enabledModelIds = [];
  var enabledEdits = Object.create(null);
  var enabledBaselines = Object.create(null);
  var overrides = Object.create(null);
  var overrideEdits = Object.create(null);
  var overrideBaselines = Object.create(null);
  page.list.forEach(function (model) {
    var entry = entries[model.id];
    if (entry.conflict) throw new Error(t("models.conflict", { model: model.id }));
    if (entry.enabled) enabledModelIds.push(model.id);
    // Only the ticks and fields this page changed are submitted for the shared
    // sources, so another window's save of the same roster is not undone by
    // this page's snapshot. Doubao checks the saved revision instead.
    if (!doubao) {
      if (entry.enabled !== entry.saved.enabled) {
        enabledEdits[model.id] = entry.enabled;
        enabledBaselines[model.id] = entry.saved.enabled;
      }
      var partial = {};
      var edits = [];
      var baseline = {};
      MODEL_OVERRIDE_FIELDS.forEach(function ([field, name]) {
        if (!fieldEdited(entry, field)) return;
        var value = entry[field];
        if (value !== null) {
          if (field === "window") value = effectiveWindow(model, entry);
          if (field === "output" && !model.outputTiers) value = effectiveOutput(model, entry);
        }
        if (field === "alias") value = value.trim();
        if (value !== null && value !== "") partial[name] = value;
        edits.push(name);
        baseline[name] = Array.isArray(entry.saved[field]) ? entry.saved[field].slice() : entry.saved[field];
      });
      if (edits.length) {
        overrideEdits[model.id] = edits;
        overrideBaselines[model.id] = baseline;
      }
      if (Object.keys(partial).length > 0) overrides[model.id] = partial;
      return;
    }
    // Only a field that differs from the catalog is stored: an untouched row
    // must not freeze today's catalog numbers into the settings file.
    var override = {};
    var alias = entry.alias.trim();
    if (alias !== "") override.alias = alias;
    if (entry.window !== null) override.contextWindow = entry.window;
    if (entry.output !== null) override.maxOutputTokens = entry.output;
    if (entry.images !== null) override.supportsImages = entry.images;
    var nativeLevels = Array.isArray(model.nativeThinkingLevels) ? model.nativeThinkingLevels : [];
    if (entry.levels !== null) {
      var chosenLevels = entry.levels.filter(function (level) { return nativeLevels.indexOf(level) >= 0; });
      if (chosenLevels.length > 0) override.thinkingLevels = chosenLevels;
    }
    var availableLevels = override.thinkingLevels ?? nativeLevels;
    if (entry.defaultLevel !== null && availableLevels.indexOf(entry.defaultLevel) >= 0) {
      override.defaultThinkingLevel = entry.defaultLevel;
    }
    if (Object.keys(override).length > 0) overrides[model.id] = override;
  });

  if (enabledModelIds.length === 0) throw new Error(t("models.zeroEnabled"));
  var selection = { enabledModelIds: enabledModelIds, overrides: overrides };
  var request = doubao
    ? { ...selection, accountId: state.doubao.activeAccountId, modelRevision: state.doubao.modelRevision }
    : {
        gateway: page.key,
        selection: selection,
        overrideEdits: overrideEdits,
        enabledEdits: enabledEdits,
        overrideBaselines: overrideBaselines,
        enabledBaselines: enabledBaselines,
      };
  // The host keeps stored settings for models missing from this page's catalog.
  request.knownModelIds = page.list.map(function (model) { return model.id; });
  return invoke(doubao ? "xd.doubao.saveModels" : "xd.saveModels", request);
}

function saveModels() {
  if (busy !== null) return;
  var page = modelPage();
  var doubao = page.source === "doubao";
  var submittedDraft = draft;
  busy = "save";
  var feedback = markControlBusy($("saveBtn"), t("models.saving"));
  lockPageInteraction();
  renderHeader();
  return submitModels(page, submittedDraft).then(function (next) {
    busy = null;
    clearControlBusy(feedback);
    unlockPageInteraction();
    adopt(next);
    // Only the submitted rows were saved. Refresh them from the host's reply.
    page.list.forEach(function (model) { delete submittedDraft[model.id]; });
    draft = null;
    draftSlot = null;
    render();
    if (!doubao && next.declaration?.ok === false) {
      var reason = next.declaration.error;
      note(t("models.declarationFailed") + (reason ? " " + reason : ""));
      return;
    }
    if (doubao) note(t("doubao.modelsSaved"), "success");
    else announce(t("models.saved"));
  }).catch(function (error) {
    busy = null;
    clearControlBusy(feedback);
    unlockPageInteraction();
    render();
    note(t("models.saveError", { message: String(error && error.message ? error.message : error) }));
  });
}

function runDoctor() {
  return runBusy("doctor", function () { return invoke("xd.doctor"); }).then(function (result) {
    doctorResult = result;
    $("copyHint").textContent = "";
    if (result.status?.doubao) adopt(Object.assign({}, state, { doubao: result.status.doubao }));
    render();
  }).catch(function () {});
}

/**
 * Copy the doctor report.
 *
 * The browser's own clipboard is the only writer here: this page is served over
 * a loopback address, which is a secure context, and the click that got here is
 * the user gesture it needs. When it is refused the report is selected in the
 * page instead, so Ctrl+C still gets it out.
 */
function copyReport() {
  if (doctorResult === null) return;
  var report = doctorResult;
  var text = report.report || "";
  // Takes the key to show, not a boolean: the two failure cases need different
  // words, and translating here keeps every message in the dictionary.
  var done = function (key) {
    if (doctorResult === report) $("copyHint").textContent = t(key);
  };
  // The report is a <pre>, which has neither select() nor setSelectionRange():
  // both are input-only. A Range over its contents is what actually selects
  // rendered text, and that is the only way to make the hint's promise true.
  var selectReport = function () {
    if (doctorResult !== report) return false;
    var box = $("report");
    if (!box || typeof window.getSelection !== "function" || typeof document.createRange !== "function") return false;
    try {
      box.parentElement.open = true;
      var range = document.createRange();
      range.selectNodeContents(box);
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString() !== "";
    } catch (error) {
      return false;
    }
  };
  // The hint claims the report is selected, so say so only when it really is:
  // an unselected report would send the user looking for something that is
  // not there.
  var failed = function () { done(selectReport() ? "copy.failedSelected" : "copy.failed"); };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(text).then(function () { done("copy.ok"); }, failed);
    return;
  }
  failed();
}

// -------------------------------------------------------------------- tabs

function selectTab(name) {
  var changed = activeTab !== name;
  activeTab = name;
  var views = { pool: "poolView", models: "modelsView", check: "checkView", growth: "growthView" };
  Object.keys(views).forEach(function (key) {
    show($(views[key]), key === name);
  });
  var tabs = document.querySelectorAll("#viewTabs .subtab");
  for (var i = 0; i < tabs.length; i += 1) {
    var isActive = tabs[i].getAttribute("data-tab") === name;
    tabs[i].className = isActive ? "subtab active" : "subtab";
    tabs[i].setAttribute("aria-selected", isActive ? "true" : "false");
    tabs[i].tabIndex = isActive ? 0 : -1;
  }
  // Each page starts at its own top. Carrying the previous page's offset over
  // landed the user mid-roster after leaving the pool scrolled to its third
  // account.
  if (changed) pageScrollTo(0);
  // Entering the tab while another action runs would raise the busy banner and
  // silently skip the doctor; the next entry retries.
  if (name === "check" && doctorResult === null && busy === null) runDoctor();
  // The model page shows a roster, so entering it is the moment to make sure
  // that roster is the vendor's and not this plugin's own fallback.
  if (name === "models") requestModelRoster();
  if (name === "pool" && changed) refreshDoubaoAccounts();
  // Entering the growth page is a refresh, not a prompt to go press a button: the
  // figures the card shows are read on entry, and the cached ones are shown while
  // that read is in flight. A read costs one request per account and claims
  // nothing, so the throttle is what keeps tab-hopping from becoming a burst.
  // A pass already walking those accounts is waited out: a check-in pass runs the
  // growth half itself, and a read beside it would double the requests.
  if (name === "growth" && busy === null && !growthReading && !state?.growth?.running && growthStale()) {
    readGrowth();
    renderGrowth();
  }
}

/** Move focus inside a tablist without changing the selected view. */
function moveTabFocus(list, current, key) {
  var tabs = Array.prototype.filter.call(list.querySelectorAll('[role="tab"]'), function (tab) {
    return !tab.hidden && !tab.disabled;
  });
  var index = tabs.indexOf(current);
  if (index < 0 || tabs.length < 2) return false;
  var targetIndex;
  if (key === "ArrowRight") targetIndex = (index + 1) % tabs.length;
  else if (key === "ArrowLeft") targetIndex = (index + tabs.length - 1) % tabs.length;
  else if (key === "Home") targetIndex = 0;
  else if (key === "End") targetIndex = tabs.length - 1;
  else return false;
  current.tabIndex = -1;
  tabs[targetIndex].tabIndex = 0;
  tabs[targetIndex].focus();
  return true;
}

function labelTabs() {
  $("sourceTabs").setAttribute("aria-label", t("tabs.sources"));
  $("sourceTabs").querySelector('[data-source="doubao"]').textContent = t("doubao.title");
  $("viewTabs").setAttribute("aria-label", t("tabs.views"));
  var tabs = document.querySelectorAll("#viewTabs .subtab");
  for (var i = 0; i < tabs.length; i += 1) {
    var key = tabs[i].getAttribute("data-tab");
    tabs[i].textContent = t("tab." + key);
    tabs[i].title = t("tab." + key);
    // The growth centre is WorkBuddy's alone: a tab that leads to a page
    // reading "not this source" is worse than no tab at all.
    tabs[i].hidden = key === "growth" && activeSource !== "workbuddy";
  }
  // The risk note is static markup too, on the line with the source tabs.
  $("riskNote").textContent = t("risk.note");
  document.querySelectorAll("[data-help-label]").forEach(function (node) {
    iconLabel(node, t(node.getAttribute("data-help-label")));
  });
  // The footer links are static markup, so their labels follow the locale here
  // rather than through the render pass.
  document.querySelectorAll(".activity-log > summary span").forEach(function (node) { node.textContent = t("activity.title"); });
  var labels = document.querySelectorAll(".foot-links [data-foot-label]");
  for (var j = 0; j < labels.length; j += 1) {
    labels[j].textContent = t("foot." + labels[j].getAttribute("data-foot-label"));
    labels[j].className = "sr-only";
    labels[j].parentElement.title = labels[j].textContent;
  }
}

// -------------------------------------------------------------------- init

function bind() {
  // A hidden page stops polling; showing it again re-arms whatever the current
  // document says is still running.
  document.addEventListener("visibilitychange", function () {
    if (!pageIsVisible()) {
      window.clearTimeout(doubaoLoginTimer);
      doubaoLoginTimer = 0;
      stopPolling();
      stopCheckinPoll();
      stopGrowthPoll();
      return;
    }
    refreshDoubaoAccounts();
    scheduleDoubaoLoginPoll();
    if (state && state.refreshing === true) adoptAndMaybePoll(state, 0);
    else if (state && state.autoCheckin && state.autoCheckin.last && state.autoCheckin.last.pending === true) {
      checkinPollFailures = 0;
      pollCheckinLog(0);
    }
    if (state && state.growth && state.growth.running === true) {
      growthPollFailures = 0;
      pollGrowthRun();
    }
  });
  $("refreshBtn").addEventListener("click", refresh);
  $("rescanBtn").addEventListener("click", rescan);
  $("resetBtn").addEventListener("click", clearCooldowns);
  $("doctorBtn").addEventListener("click", runDoctor);
  $("copyBtn").addEventListener("click", copyReport);
  $("saveBtn").addEventListener("click", saveModels);
  $("discardBtn").addEventListener("click", discardDraft);
  $("modelSearch").addEventListener("input", function () { renderModels(); });
  $("chosenSearch").addEventListener("input", function () { renderChosen(); });
  $("modelSelectAll").addEventListener("change", toggleAllVisible);
  $("modelFetchBtn").addEventListener("click", fetchModelList);
  // The composer readout switch: bound once here because the button is a static
  // node, and the new state is the opposite of what the last render said.
  var composerToggle = $("showComposerPoints");
  if (composerToggle) {
    composerToggle.addEventListener("click", function () {
      setComposerPoints(state === null || state.showComposerPoints !== true);
    });
  }
  // Bound once, with the state read at click time: this is a static node, so the
  // handler cannot live in the render pass that redraws it.
  $("autoHours").addEventListener("input", function () {
    autoHoursDraft = $("autoHours").value;
  });
  $("autoHoursSave").addEventListener("click", function () {
    var hours = parseCheckinHours($("autoHours").value);
    if (hours === null) {
      note(t("auto.badHours"));
      return;
    }
    setAutoCheckin({ hours: hours });
  });
  $("traeCheckinMode").addEventListener("click", function () {
    setAutoCheckin({ perAccountDevice: !state?.autoCheckin?.perAccountDevice });
  });
  // The manual pass runs the same work the scheduled hour runs, so it is busy for
  // as long as that takes — the button reports it rather than sitting idle.
  $("autoRunNow").addEventListener("click", async function () {
    if (!await confirmGrowth(t("auto.runConfirm"))) return;
    runBusy("checkin", function () { return invoke("xd.runCheckinNow"); })
      .then(function () { pollCheckinLog(0); })
      .catch(function () {});
  });
  // The keep-alive's one control, bound once for the same reason. There is no
  // schedule behind it, so the button is the only thing that runs a pass.
  $("tokenKeepAliveRun").addEventListener("click", function () {
    runKeepAliveNow();
  });
  // Bound once, like the check-in button above: the render pass rebuilds most of
  // the panel, and a listener added per pass would fire one request per render.
  $("growthRead").addEventListener("click", function () { readGrowth(false, $("growthRead")); });
  $("growthRun").addEventListener("click", async function () { if (await confirmGrowth(t("growth.runConfirm"))) runGrowth(); });

  // One listener for every control in the panel, rather than one per button: the
  // render pass rebuilds most of them, so per-button listeners would have to be
  // re-attached on every pass. Capture phase, so it runs before the button's own
  // handler and records the press even when that handler is about to disable it.
  document.addEventListener("pointerdown", function (event) {
    notePress(controlUnder(event.target));
  }, true);
  // Keyboard activation fires click without a pointerdown, so the same memory
  // has to be filled here or Enter/Space lost the focus on the next render.
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    notePress(controlUnder(event.target));
  }, true);
  // Remember which control launched an action until its click/change handler
  // consumes it, so runBusy can paint that control before the full render.
  var rememberBusyControl = function (event) {
    var control = controlUnder(event.target);
    if (!control || control.getAttribute("role") === "tab") return;
    runBusyControl = control;
    window.setTimeout(function () {
      if (runBusyControl === control) runBusyControl = null;
    }, 0);
  };
  document.addEventListener("click", rememberBusyControl, true);
  document.addEventListener("change", rememberBusyControl, true);

  var viewTabs = document.querySelectorAll("#viewTabs .subtab");
  for (var i = 0; i < viewTabs.length; i += 1) {
    (function (button) {
      button.addEventListener("click", function () { selectTab(button.getAttribute("data-tab")); });
      button.addEventListener("keydown", function (event) {
        if (moveTabFocus($('viewTabs'), button, event.key)) event.preventDefault();
      });
    })(viewTabs[i]);
  }
  var viewTabList = $("viewTabs");
  viewTabList.addEventListener("focusout", function (event) {
    if (viewTabList.contains(event.relatedTarget)) return;
    var tabs = viewTabList.querySelectorAll('[role="tab"]');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].tabIndex = tabs[i].getAttribute("aria-selected") === "true" ? 0 : -1;
    }
  });

  // A source tab owns both the pool page and the models page, so switching it
  // re-renders whichever of the two is on screen.
  var sourceTabs = document.querySelectorAll("#sourceTabs .tab");
  for (var j = 0; j < sourceTabs.length; j += 1) {
    (function (button) {
      button.addEventListener("click", function () {
        activeSource = button.getAttribute("data-source");
        var wasPool = activeTab === "pool";
        renderSourceTabs();
        if (wasPool) refreshDoubaoAccounts();
        if (activeSource === "doubao" && activeTab === "models") requestModelRoster();
      });
    })(sourceTabs[j]);
  }
}

function boot() {
  labelTabs();
  bind();
  if (bridge === null) {
    note(t("err.bridge"));
    return;
  }
  // First paint comes from cache; the poll below picks up the refresh the main
  // process runs behind it, which is what keeps opening the panel fast.
  // A first read can also fail while the plugin is still activating: the panel
  // route exists from the moment the entry applies, but its host half may not
  // have finished starting. A few bounded retries cover that window; anything
  // still failing after them is a real error and renders as one.
  var bootAttempts = 0;
  function requestFirstState() {
    invoke("xd.state").then(function (next) {
      adoptAndMaybePoll(next, 0);
      pollCheckinLog(0);
      // After the first document, so a panel opened while the plugin process is
      // still starting does not burn its one roster request on a dead bridge.
      requestModelRoster();
    }).catch(function (error) {
      bootAttempts += 1;
      if (bootAttempts < 4) {
        setTimeout(requestFirstState, 600);
        return;
      }
      note(String(error && error.message ? error.message : error));
      render();
    });
  }
  requestFirstState();
}

boot();
