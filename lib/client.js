window.__ModuleLoader__.load({
	id: "dsh-wtq-pool",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		//#region \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		//#endregion
		let react = require("react");
		react = __toESM(react, 1);
		let react_dom = require("react-dom");
		//#region src/panel-route.ts
		/** Shared by the host routes, settings frame and composer requests. */
		const PANEL_BASE = "/plugins/dsh-wtq-pool";
		//#endregion
		//#region src/client/panel-url.ts
		/** The panel's URL, carrying the appearance the embedding page is showing. */
		function panelUrl(appearance) {
			const params = new URLSearchParams({
				base: appearance.base === "dark" ? "dark" : "light",
				lang: appearance.lang.toLowerCase().startsWith("en") ? "en" : "zh-CN"
			});
			return `${PANEL_BASE}/panel?${params.toString()}`;
		}
		//#endregion
		//#region src/client/composer.tsx
		/**
		* The composer credit readout.
		*
		* Sits in the composer's tool row and shows the balance of the account that will
		* serve the next request, but only while the selected model belongs to this
		* plugin. That condition is the point: the row is shared with the shell's own
		* controls, so a plugin that drew there unconditionally would be occupying space
		* the user did not ask it to occupy. The model picker's directory resolves
		* both explicit selections and the default model for a new session.
		*
		* Everything shown comes from the plugin's own host half over the panel bridge:
		* this module makes no upstream call of its own and never reads a token.
		*
		* @module dsh-wtq-pool/client/composer
		*/
		const composerZh = {
			"composer.title": "账号积分",
			"composer.newChat": "新会话",
			"composer.automatic": "自动选择",
			"composer.enable": "启用并切换",
			"composer.account": "账号",
			"composer.balance": "积分",
			"composer.switching": "切换中…",
			"composer.click": "点击后可以更换账号",
			"composer.refresh": "刷新积分",
			"composer.refreshing": "正在刷新…",
			"composer.refused": "无法使用此账号。请刷新后重试。",
			"composer.saved": "已设为优先账号。积分面板恢复后自动生效。",
			"composer.unavailable": "账号已设为优先，但当前不可用（冷却或已停用）。恢复后自动生效。",
			"composer.planQuota": "套餐",
			"composer.addOnQuota": "资源包",
			"composer.never": "不过期",
			"composer.monthly": "月度"
		};
		const composerEn = {
			"composer.title": "Account credits",
			"composer.newChat": "New chat",
			"composer.automatic": "Auto-select",
			"composer.enable": "Enable & switch",
			"composer.account": "Account",
			"composer.balance": "Credits",
			"composer.switching": "Switching…",
			"composer.click": "Click to change accounts",
			"composer.refresh": "Refresh credits",
			"composer.refreshing": "Refreshing…",
			"composer.refused": "This account cannot be used. Refresh and try again.",
			"composer.saved": "Set as the preferred account. It will take effect when the credits panel recovers.",
			"composer.unavailable": "Set as the preferred account, but it is currently unavailable (cooling down or disabled). It will take effect when available.",
			"composer.planQuota": "Plan",
			"composer.addOnQuota": "Add-on",
			"composer.never": "never expires",
			"composer.monthly": "monthly"
		};
		/**
		* How often the readout re-reads a cached balance, once it has one.
		*
		* A credit balance moves on the scale of model calls, not seconds, and the host
		* answers from the account probe's own cache - so this is a poll of a cached
		* value, not an upstream read per tick. The host half is what guarantees that:
		* `xd.composerPoints` answers from cache, and the only network it can start is
		* the one background refresh that fills a stale cache.
		*/
		const REFRESH_INTERVAL_MS = 3e5;
		/**
		* How often the readout asks again while it has no number yet.
		*
		* The host answers `total: null` for an account whose credits it has not read
		* yet - the first seconds after a session starts, while the account probe is
		* still filling its cache. That is "not read yet", not "no credits": treating it
		* as final would leave the readout showing a dash for a full refresh interval,
		* which is the whole of the time the user is looking at it.
		*/
		const WARMUP_INTERVAL_MS = 5e3;
		/** How long the faster cadence may run before the readout settles down. */
		const WARMUP_WINDOW_MS = 12e4;
		/**
		* The id the readout registers under.
		*
		* Stable and namespaced so a reload replaces its own entry rather than adding a
		* second one beside it.
		*/
		const COMPOSER_SLOT_ID = "dsh-wtq-pool-composer-points";
		function packageText(pack, t) {
			const name = pack.packageName || t(pack.nameKey === "credits.planQuota" ? "composer.planQuota" : pack.nameKey === "credits.addOnQuota" ? "composer.addOnQuota" : "composer.balance");
			const at = pack.expiresAtMs;
			let when = "";
			if (typeof at === "number" && at > Date.now()) {
				const date = new Date(at);
				when = date.getMonth() + 1 + "/" + date.getDate();
			} else if (pack.neverExpires === true) when = t("composer.never");
			else if (pack.monthly === true) when = t("composer.monthly");
			const remain = typeof pack.remain === "number" ? formatCredits(pack.remain) : "—";
			return name + " " + remain + (when === "" ? "" : " · " + when);
		}
		/**
		* How long one panel-channel call may take from the client side.
		*
		* The refresh channel spends up to its own server-side budget re-probing
		* accounts; everything else answers from cache. The figure covers the former
		* with margin, so a cache read never times out while a real pass still fits.
		*/
		const INVOKE_TIMEOUT_MS = 2e4;
		/**
		* Ask the plugin's own host half one channel, over the panel bridge's route.
		*
		* The fetch carries its own deadline: the host side bounds what a channel may
		* spend, but the panel bridge itself imposes no call-length cap, so a stuck
		* route would otherwise leave the readout's promise pending forever.
		*/
		async function invoke(channel, payload) {
			const response = await fetch(`${PANEL_BASE}/invoke`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				credentials: "same-origin",
				body: JSON.stringify({
					channel,
					payload
				}),
				signal: AbortSignal.timeout(INVOKE_TIMEOUT_MS)
			});
			const body = await response.json().catch((error) => {
				if (response.ok) throw error;
				return {};
			});
			if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
			return body.result ?? {};
		}
		/** Group the digits so a four-figure balance stays readable in a narrow row. */
		function formatCredits(value) {
			return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(void 0, { maximumFractionDigits: 2 });
		}
		/** The one balance the readout shows, or undefined when there is none yet. */
		function balanceOf(document) {
			return document !== null && typeof document.total === "number" ? document.total : void 0;
		}
		/** The margin kept between the popup and the edge of the window. */
		const PANEL_MARGIN = 8;
		/** The popup's own width cap, in px. */
		const PANEL_MAX_WIDTH = 360;
		/**
		* The width the popup is padded out to, in px.
		*
		* The stylesheet sizes the box to its contents, and a real row is only an
		* address and a balance, so the box collapsed to roughly 220px and read as
		* cramped next to the composer. A floor keeps that space without forcing the
		* box wide for rows that do not need it.
		*/
		const PANEL_MIN_WIDTH = 280;
		/** How tall the popup is allowed to get, in px. */
		const PANEL_MAX_HEIGHT = 320;
		/**
		* Where the popup sits, given its trigger's box.
		*
		* Uses the roomier side of the trigger and caps the height to that space so
		* the account list stays reachable in a short window.
		*
		* Keep the trigger's right alignment while leaving room for the account table.
		* A theme can move the trigger to the left when the sidebar collapses; shift
		* the popup right there instead of squeezing it into the trigger's left margin.
		*/
		function positionStyle(rect) {
			const zoom = (Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1) * (Number.parseFloat(getComputedStyle(document.body).zoom) || 1);
			const viewportWidth = window.innerWidth / zoom;
			const top = rect.top / zoom;
			const bottom = rect.bottom / zoom;
			const above = Math.max(0, top - 16);
			const below = Math.max(0, window.innerHeight / zoom - bottom - 16);
			const opensAbove = above >= below;
			const right = Math.max(PANEL_MARGIN, Math.min((window.innerWidth - rect.right) / zoom, viewportWidth - PANEL_MAX_WIDTH - PANEL_MARGIN));
			const width = Math.max(0, Math.min(PANEL_MAX_WIDTH, viewportWidth - right - PANEL_MARGIN));
			const floor = Math.min(PANEL_MIN_WIDTH, width);
			return {
				right: right + "px",
				minWidth: floor + "px",
				maxWidth: width + "px",
				top: (opensAbove ? top - PANEL_MARGIN : bottom + PANEL_MARGIN) + "px",
				maxHeight: Math.min(PANEL_MAX_HEIGHT, opensAbove ? above : below),
				transform: opensAbove ? "translateY(-100%)" : void 0
			};
		}
		const CSS = `
.xd-points{position:relative;display:inline-flex;align-items:center;min-width:0}
.xd-points-btn{border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1;display:inline-flex;align-items:center;gap:5px;padding:4px 7px;border-radius:999px;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xd-points-btn:hover{background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12))}
.xd-points-mark{display:inline-block;width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:var(--dsw-alias-state-success-primary,#4f9f7c)}
.xd-points-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;max-width:${PANEL_MAX_WIDTH}px;max-height:${PANEL_MAX_HEIGHT}px;overflow:auto;padding:8px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#1c1d21);color:var(--dsw-alias-label-primary,#e8e8ea);box-shadow:0 8px 28px rgba(0,0,0,.28);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25))}
.xd-points-table{width:100%;border-collapse:collapse;font-size:11px;line-height:1.4}
.xd-points-table th{text-align:left;font-weight:600;padding:4px 6px;color:var(--dsw-alias-label-tertiary,#8b8d93)}
.xd-points-table td{padding:4px 6px;vertical-align:top}
/* The row reuses the trigger's button, which is sized for a chip standing alone
   in the composer: its 12px type, 1px leading and 220px cap all fight the cell,
   and its padding would stack on the cell's and double the row's height. Those
   are restated for the table, so the row follows the popup's own type and a long
   account name is bounded by the cell instead of stretching the panel. */
.xd-points-table .xd-points-btn{font-size:inherit;line-height:inherit;padding:0;max-width:250px}
.xd-points-name{overflow:hidden;text-overflow:ellipsis}
.xd-points-enable{color:#4f9f7c;flex:none}
/* The selected row's name is a disabled button. The hosts disagree about how to
   dim one - PI-Desktop has a global button:disabled rule that fades it, DeepSeek
   Harness has none - so the fade is stated here and both read the same. */
.xd-points-table .xd-points-btn:disabled{opacity:.5}
/* A fixed green rather than the host's success token: that one resolves to a
   saturated #22c55e here, which reads brighter than the same dot in the
   PI-Desktop build of this plugin. The two panels are one product, so they carry
   one colour. */
.xd-points-dot{display:inline-block;width:6px;height:6px;margin-right:6px;border-radius:50%;background:#4f9f7c;vertical-align:middle}
.xd-points-row{cursor:pointer}
.xd-points-row:hover{background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12))}
.xd-points-row.is-disabled{cursor:default}
.xd-points-packs{margin:2px 0 0;padding:0;list-style:none;color:var(--dsw-alias-label-tertiary,#8b8d93)}
.xd-points-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.xd-points-refresh{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b8d93);font:inherit;font-size:12px;padding:3px 8px;border-radius:999px;cursor:pointer}
.xd-points-refresh:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#e8e8ea)}
.xd-points-refresh:disabled{opacity:.5;cursor:default}
`;
		/**
		* Inject the readout's stylesheet once per document.
		*
		* Keyed on the tag's own data attribute so a plugin reload does not stack a
		* second copy, and guarded because the module is evaluated where a document may
		* not exist at all.
		*/
		function injectStyle() {
			if (typeof document === "undefined") return;
			const id = "dsh-wtq-pool/composer-points.css";
			if (document.querySelector(`style[data-plugin-css="${id}"]`) !== null) return;
			const tag = document.createElement("style");
			tag.dataset["plugin"] = "dsh-wtq-pool";
			tag.dataset["pluginCss"] = id;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		injectStyle();
		/**
		* The readout.
		*
		* Returns nothing at all - not a hidden node - while the switch is off or the
		* selected model is another plugin's. The row is shared, so the honest state is
		* to be absent from it.
		*/
		function ComposerPoints({ directory }) {
			const t = (key) => {
				return (typeof document !== "undefined" && document.documentElement.lang.toLowerCase().startsWith("en") ? composerEn : composerZh)[key] ?? composerEn[key] ?? key;
			};
			const subscribe = react.useCallback((listener) => directory.subscribe(listener), [directory]);
			const getSelection = react.useCallback(() => directory.getSnapshot().current, [directory]);
			const selection = react.useSyncExternalStore(subscribe, getSelection);
			const provider = selection?.provider ?? "";
			const model = selection?.model ?? "";
			const route = provider + "\n" + model;
			const routeRef = react.useRef({ route });
			if (routeRef.current.route !== route) routeRef.current = { route };
			const [points, setPoints] = react.useState(null);
			const [busy, setBusy] = react.useState(false);
			const [refreshing, setRefreshing] = react.useState(false);
			const [open, setOpen] = react.useState(false);
			const [errorFor, setErrorFor] = react.useState("");
			const [error, setError] = react.useState("");
			const rootRef = react.useRef(null);
			const panelRef = react.useRef(null);
			const restartPollRef = react.useRef(() => {});
			react.useEffect(() => {
				setPoints(null);
				if (provider === "" || model === "") return void 0;
				let stopped = false;
				let timer = 0;
				let request = 0;
				let startedAt = null;
				let lastVisibleRefresh = 0;
				const schedule = (retrySoon) => {
					startedAt = retrySoon ? startedAt ?? Date.now() : null;
					const warming = startedAt !== null && Date.now() - startedAt < WARMUP_WINDOW_MS;
					window.clearTimeout(timer);
					timer = window.setTimeout(pull, warming ? WARMUP_INTERVAL_MS : REFRESH_INTERVAL_MS);
				};
				const pull = () => {
					const current = ++request;
					invoke("xd.composerPoints", {
						provider,
						model
					}).then((next) => {
						if (stopped || current !== request) return;
						if (next.enabled === false) {
							setPoints(null);
							setOpen(false);
							schedule(next.ours === true && typeof next.contextWindow !== "number");
							return;
						}
						const shown = next.show === true ? next : null;
						setPoints(shown);
						if (shown === null) setOpen(false);
						schedule(next.ours === true && (typeof next.contextWindow !== "number" || next.show === true && typeof next.total !== "number"));
					}).catch(() => {
						if (stopped || current !== request) return;
						setPoints(null);
						setOpen(false);
						schedule(true);
					});
				};
				restartPollRef.current = () => {
					window.clearTimeout(timer);
					startedAt = null;
					pull();
				};
				const refreshWhenVisible = () => {
					if (document.visibilityState !== "visible") return;
					const now = Date.now();
					if (now - lastVisibleRefresh < 250) return;
					lastVisibleRefresh = now;
					restartPollRef.current();
				};
				window.addEventListener("focus", refreshWhenVisible);
				document.addEventListener("visibilitychange", refreshWhenVisible);
				pull();
				return () => {
					stopped = true;
					window.clearTimeout(timer);
					window.removeEventListener("focus", refreshWhenVisible);
					document.removeEventListener("visibilitychange", refreshWhenVisible);
					restartPollRef.current = () => {};
					if (routeRef.current.route === route) routeRef.current = { route };
				};
			}, [provider, model]);
			react.useEffect(() => {
				if (!open) return void 0;
				const onPointer = (event) => {
					const target = event.target;
					if (!(target instanceof Node)) return;
					if (rootRef.current?.contains(target) === true) return;
					if (panelRef.current?.contains(target) === true) return;
					setOpen(false);
				};
				const onKey = (event) => {
					if (event.key === "Escape") setOpen(false);
				};
				const onViewport = (event) => {
					const target = event.target;
					if (target instanceof Node && panelRef.current?.contains(target) === true) return;
					setOpen(false);
				};
				document.addEventListener("pointerdown", onPointer, true);
				document.addEventListener("keydown", onKey);
				window.addEventListener("scroll", onViewport, true);
				window.addEventListener("resize", onViewport);
				return () => {
					document.removeEventListener("pointerdown", onPointer, true);
					document.removeEventListener("keydown", onKey);
					window.removeEventListener("scroll", onViewport, true);
					window.removeEventListener("resize", onViewport);
				};
			}, [open]);
			react.useEffect(() => {
				setOpen(false);
				setError("");
				setErrorFor("");
				setBusy(false);
				setRefreshing(false);
			}, [provider, model]);
			react.useEffect(() => {
				if (errorFor === "") return;
				if ((points?.accounts ?? []).find((account) => account.id === errorFor)?.active === true) {
					setError("");
					setErrorFor("");
				}
			}, [points, errorFor]);
			if (points === null) return null;
			const balance = balanceOf(points);
			const pickDisabled = (account) => busy || account.preferred && !account.needsModel;
			const pick = (account) => {
				if (pickDisabled(account)) return;
				const requestedRoute = routeRef.current;
				setBusy(true);
				setError("");
				setErrorFor("");
				invoke("xd.composerPrefer", {
					provider,
					model,
					source: points.source ?? "",
					region: points.region ?? "",
					accountId: account.id
				}).then((next) => {
					if (routeRef.current !== requestedRoute) return;
					setBusy(false);
					if (next.saved !== true) {
						setError(t("composer.refused"));
						return;
					}
					const shown = next.show === true ? next : null;
					if (shown === null && account.id !== "") {
						setError(t("composer.saved"));
						setErrorFor(account.id);
						return;
					}
					setPoints(shown);
					restartPollRef.current();
					if (next.unavailable === true) {
						setError(t("composer.unavailable"));
						setErrorFor(account.id);
						return;
					}
					setOpen(false);
				}).catch((failure) => {
					if (routeRef.current !== requestedRoute) return;
					setBusy(false);
					setError(failure instanceof Error ? failure.message : String(failure));
				});
			};
			const refresh = () => {
				if (refreshing || busy) return;
				const requestedRoute = routeRef.current;
				setRefreshing(true);
				setError("");
				invoke("xd.composerRefresh", {
					provider,
					model
				}).then((next) => {
					if (routeRef.current !== requestedRoute) return;
					setRefreshing(false);
					if (next.show === true) setPoints(next);
					restartPollRef.current();
				}).catch((failure) => {
					if (routeRef.current !== requestedRoute) return;
					setRefreshing(false);
					setError(failure instanceof Error ? failure.message : String(failure));
				});
			};
			let accounts = Array.isArray(points.accounts) ? points.accounts : [];
			const multi = accounts.length > 1;
			const title = points.source === "doubao-work" && multi ? t("composer.newChat") + " · " + t("composer.title") : t("composer.title");
			if (multi || accounts[0]?.preferred) {
				const automatic = points.automatic === true;
				const previewNewChat = points.source === "doubao-work" && automatic;
				if (previewNewChat) accounts = accounts.map((account) => ({
					...account,
					active: false
				}));
				accounts = [{
					id: "",
					label: previewNewChat && points.label ? t("composer.automatic") + " · " + points.label : t("composer.automatic"),
					active: previewNewChat,
					preferred: automatic,
					total: automatic ? balance : void 0
				}, ...accounts];
			}
			const rect = open && rootRef.current !== null ? rootRef.current.getBoundingClientRect() : null;
			return react.createElement("span", {
				className: "xd-points",
				ref: rootRef
			}, react.createElement("button", {
				type: "button",
				className: "xd-points-btn",
				title: multi ? title : t("composer.click"),
				"aria-expanded": open,
				onClick: () => {
					if (!open && points.source === "doubao-work") restartPollRef.current();
					setOpen(!open);
				}
			}, react.createElement("span", {
				className: "xd-points-mark",
				"aria-hidden": "true"
			}), balance === void 0 ? "—" : formatCredits(balance)), open && rect !== null && typeof document !== "undefined" ? (0, react_dom.createPortal)(react.createElement("div", {
				className: "xd-points-panel",
				ref: panelRef,
				role: "dialog",
				"aria-label": title,
				style: positionStyle(rect)
			}, react.createElement("div", { className: "xd-points-bar" }, react.createElement("span", null, title), react.createElement("button", {
				type: "button",
				className: "xd-points-refresh",
				disabled: refreshing || busy,
				onClick: refresh
			}, refreshing ? t("composer.refreshing") : t("composer.refresh"))), error === "" ? null : react.createElement("p", { role: "alert" }, error), busy ? react.createElement("p", { role: "status" }, t("composer.switching")) : null, react.createElement("table", { className: "xd-points-table" }, react.createElement("thead", null, react.createElement("tr", null, react.createElement("th", null, t("composer.account")), react.createElement("th", null, t("composer.balance")))), react.createElement("tbody", null, accounts.map((account) => react.createElement("tr", {
				key: account.id,
				className: "xd-points-row" + (pickDisabled(account) ? " is-disabled" : ""),
				onClick: () => pick(account)
			}, react.createElement("td", null, account.active === true ? react.createElement("span", {
				className: "xd-points-dot",
				"aria-hidden": "true"
			}) : null, react.createElement("button", {
				type: "button",
				className: "xd-points-btn",
				title: account.label ?? "",
				"aria-current": account.preferred === true ? "true" : void 0,
				disabled: pickDisabled(account)
			}, react.createElement("span", { className: "xd-points-name" }, account.label ?? "—"), account.needsModel ? react.createElement("span", { className: "xd-points-enable" }, t("composer.enable")) : null)), react.createElement("td", null, typeof account.total === "number" ? formatCredits(account.total) : account.plan ?? "—", points.source === "qoder" && Array.isArray(account.packages) ? react.createElement("ul", { className: "xd-points-packs" }, account.packages.map((pack, index) => react.createElement("li", { key: index }, packageText(pack, t)))) : null)))))), document.body) : null);
		}
		//#endregion
		//#region src/ids.ts
		/** Client plugin slots use <package name>#<loader row id>. */
		const PLUGIN_NAME = "dsh-wtq-pool";
		/** Must match cordis.patch.yml and the settings namespace. */
		const ROW_ID = "llm-dsh-xdpool";
		//#endregion
		//#region src/client/index.tsx
		/**
		* The card this plugin puts on the Plugins page.
		*
		* The card is deliberately thin: it frames the panel, and the panel itself is
		* the whole surface. A card that re-implemented the pool in React would be a
		* second surface to keep in step with the first, so the card owns text,
		* placement and the state a settings form needs - nothing else.
		*
		* @module dsh-wtq-pool/client
		*/
		const inject = ["slots", "locale"];
		/** The locale namespace this card's copy lives under. */
		const NAMESPACE = "settings.dsh-wtq-pool";
		const zh = {
			"row.title": "WTQ Pool",
			"row.desc": "接入 WorkBuddy、Trae、Qoder 和豆包工作账号，并在面板中管理账号与模型。",
			"card.title": "账号池",
			"card.open": "重新载入面板",
			"card.fullscreen": "全屏",
			"card.exitFullscreen": "退出全屏",
			"card.frameTitle": "账号池面板",
			"card.missing": "面板资源缺失。重新安装插件可恢复。",
			"card.probeFailed": "面板打开失败：",
			"card.networkError": "网络连接失败"
		};
		const en = {
			"row.title": "WTQ Pool",
			"row.desc": "Connect WorkBuddy, Trae, Qoder and Doubao Work accounts and manage accounts and models in one panel.",
			"card.title": "Account pool",
			"card.open": "Reload panel",
			"card.fullscreen": "Full screen",
			"card.exitFullscreen": "Exit full screen",
			"card.frameTitle": "Account pool panel",
			"card.missing": "Panel assets are missing. Reinstall the plugin to restore them.",
			"card.probeFailed": "The panel did not open:",
			"card.networkError": "Network error"
		};
		/**
		* The embedded panel.
		*
		* The frame keeps the panel's page and the Plugins page apart: the panel was
		* written as a whole page, and the frame is the boundary that lets it stay one.
		*
		* The frame is only mounted for the full page. The row's inline summary is asked
		* for on the list itself, where a 70vh frame would be the wrong control
		* entirely - the host supplies `view` for exactly that distinction.
		*/
		function PanelCard({ t, view }) {
			const card = react.useRef(null);
			const [fullscreen, setFullscreen] = react.useState(false);
			const [generation, setGeneration] = react.useState(0);
			const [recoveries, setRecoveries] = react.useState(0);
			const [missing, setMissing] = react.useState(false);
			const [probeFailure, setProbeFailure] = react.useState(null);
			react.useEffect(() => {
				const sync = () => setFullscreen(document.fullscreenElement === card.current);
				document.addEventListener("fullscreenchange", sync);
				return () => document.removeEventListener("fullscreenchange", sync);
			}, []);
			const appearance = react.useMemo(() => {
				const root = document.documentElement;
				return {
					base: root.dataset["base"] === "dark" || root.dataset["base"] === void 0 && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
					lang: root.lang === "" ? "zh-CN" : root.lang
				};
			}, [generation]);
			react.useEffect(() => {
				if (view === "summary") return void 0;
				const controller = new AbortController();
				const { signal } = controller;
				let retry;
				setMissing(false);
				setProbeFailure(null);
				const attempts = 3;
				const probe = (remaining) => {
					fetch(`${PANEL_BASE}/panel.css`, { signal }).then((response) => {
						if (signal.aborted) return;
						if (response.ok) {
							if (remaining < attempts) setRecoveries((value) => value + 1);
							setMissing(false);
							setProbeFailure(null);
							return;
						}
						if (remaining > 1) {
							retry = setTimeout(() => probe(remaining - 1), 500);
							return;
						}
						if (response.status === 404) {
							setMissing(true);
							setProbeFailure(null);
							return;
						}
						response.text().then((body) => {
							if (signal.aborted) return;
							let detail = "";
							try {
								const parsed = JSON.parse(body);
								detail = typeof parsed.error === "string" ? parsed.error : "";
							} catch {}
							setMissing(true);
							setProbeFailure(detail === "" ? `HTTP ${response.status}` : `HTTP ${response.status}: ${detail}`);
						}).catch(() => {
							if (signal.aborted) return;
							setMissing(true);
							setProbeFailure(`HTTP ${response.status}`);
						});
					}).catch(() => {
						if (signal.aborted) return;
						if (remaining > 1) {
							retry = setTimeout(() => probe(remaining - 1), 500);
							return;
						}
						setMissing(true);
						setProbeFailure(t("card.networkError"));
					});
				};
				probe(attempts);
				return () => {
					controller.abort();
					if (retry !== void 0) clearTimeout(retry);
				};
			}, [view, generation]);
			if (view === "summary") return react.createElement("p", { style: SUMMARY_STYLE }, t("row.desc"));
			return react.createElement("section", {
				ref: card,
				style: fullscreen ? {
					...CARD_STYLE,
					...FULLSCREEN_STYLE,
					colorScheme: appearance.base
				} : CARD_STYLE
			}, react.createElement("header", { style: HEAD_STYLE }, react.createElement("div", null, react.createElement("strong", null, t("card.title"))), react.createElement("div", { style: ACTIONS_STYLE }, react.createElement("button", {
				type: "button",
				style: BUTTON_STYLE,
				onClick: () => {
					setGeneration((value) => value + 1);
				}
			}, t("card.open")), react.createElement("button", {
				type: "button",
				style: BUTTON_STYLE,
				onClick: () => fullscreen ? document.exitFullscreen() : card.current.requestFullscreen()
			}, t(fullscreen ? "card.exitFullscreen" : "card.fullscreen")))), missing ? react.createElement("div", { style: MISSING_STYLE }, probeFailure === null ? t("card.missing") : `${t("card.probeFailed")} ${probeFailure}`) : react.createElement("iframe", {
				key: generation + recoveries,
				title: t("card.frameTitle"),
				src: panelUrl(appearance),
				style: FRAME_STYLE
			}));
		}
		const SUMMARY_STYLE = {
			margin: 0,
			opacity: .75,
			fontSize: 13
		};
		const CARD_STYLE = {
			display: "flex",
			flexDirection: "column",
			gap: 12,
			height: "90dvh"
		};
		const FULLSCREEN_STYLE = {
			height: "100dvh",
			padding: 12,
			boxSizing: "border-box",
			background: "var(--dsw-alias-bg-layer-1, Canvas)",
			color: "var(--dsw-alias-label-primary, CanvasText)"
		};
		const HEAD_STYLE = {
			display: "flex",
			alignItems: "flex-start",
			justifyContent: "space-between",
			flexShrink: 0,
			gap: 12
		};
		const ACTIONS_STYLE = {
			display: "flex",
			flexWrap: "wrap",
			justifyContent: "flex-end",
			gap: 8
		};
		const BUTTON_STYLE = {
			flex: "0 0 auto",
			cursor: "pointer"
		};
		const FRAME_STYLE = {
			display: "block",
			width: "100%",
			flex: "1 1 0",
			minHeight: 0,
			border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25))",
			borderRadius: 10,
			background: "transparent",
			boxSizing: "border-box"
		};
		const MISSING_STYLE = {
			...FRAME_STYLE,
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			margin: 0,
			padding: "0 16px",
			opacity: .75,
			fontSize: 13,
			textAlign: "center"
		};
		/**
		* Register the card on the Plugins page.
		*
		* Two seats, because the host keys them differently and shows them in different
		* places: the bundle page (opened from the plugin's own card) keys on the
		* package name, and the row page (the "Configure" control beside the plugin's
		* loader row) keys on `<package name>#<row id>`. Registering both is what puts
		* the panel where the plugin is configured rather than in the generic settings
		* list.
		*
		* Every step is guarded: a slot this host line does not declare must cost the
		* card, not the provider. The host services keep serving either way.
		*/
		function apply(ctx) {
			try {
				ctx.effect(() => ctx.locale.register(NAMESPACE, {
					zh: {
						...zh,
						...composerZh
					},
					en: {
						...en,
						...composerEn
					}
				}), "dsh-wtq-pool: copy");
			} catch (error) {
				console.error("[dsh-wtq-pool] the copy did not register (the labels fall back to their keys):", error);
			}
			const seat = (slotName, key) => {
				try {
					ctx.slots.inject(slotName, () => ctx.slots.register({
						name: slotName,
						key,
						locale: NAMESPACE
					}, PanelCard));
				} catch (error) {
					console.error(`[dsh-wtq-pool] the card did not mount into ${slotName} (the providers are unaffected):`, error);
				}
			};
			seat("plugins.bundle.config", PLUGIN_NAME);
			seat("plugins.row.config", `${PLUGIN_NAME}#${ROW_ID}`);
			ctx.inject(["slots", "modelDirectories"], (scope) => {
				const slots = scope.get("slots");
				const models = scope.get("modelDirectories");
				slots.inject("conversation.input.left", () => slots.register({
					name: "conversation.input.left",
					id: COMPOSER_SLOT_ID,
					order: 4,
					inject: (sessionId) => ({ directory: models.directoryFor(sessionId).store })
				}, ComposerPoints));
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
