const THINK_MODES = [
  { value: "auto", label: "推演 · 智能" },
  { value: "on", label: "推演 · 深度" },
  { value: "off", label: "推演 · 关闭" },
];
const CTX_MODES = [
  { value: 16384, label: "记忆 · 16K" },
  { value: 32768, label: "记忆 · 32K" },
  { value: 65536, label: "记忆 · 64K" },
];

const state = {
  model: "qwen3.8:27b",
  models: [{ name: "qwen3.8:27b" }],
  ollamaOnline: false,
  thinkIdx: 0,
  ctxIdx: 1,
  running: false,
  activeRunId: null,
  clearedRunId: null,
  conversationOpen: false,
  readingPosition: 0,
  followStream: true,
  turns: new Map(),
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderRichProse(text) {
  const parts = String(text ?? "").split(/```(\w*)\n?([\s\S]*?)```/g);
  let out = "";
  for (let i = 0; i < parts.length; i += 3) {
    const plain = parts[i] || "";
    if (plain) {
      let h = escapeHtml(plain);
      h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
      h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      out += h;
    }
    if (i + 2 < parts.length) {
      const lang = parts[i + 1] || "code";
      const code = (parts[i + 2] || "").replace(/\n$/, "");
      out += `<div class="code-block-wrap">
        <div class="code-block-head">
          <span>${escapeHtml(lang)}</span>
          <button class="code-copy-btn" type="button" data-copy="1">COPY</button>
        </div>
        <pre class="code-block-pre"><code>${escapeHtml(code)}</code></pre>
      </div>`;
    }
  }
  return out;
}

// ==========================================================
// 1. BOOT THE RUNE CORE (ENERGY HEART + CRYSTAL SHELL)
// ==========================================================
const rootStyle = document.documentElement.style;
const toolbar = document.querySelector(".kinetic-bar");
const toolbarControls = Array.from(toolbar.querySelectorAll("button"));
const formButtons = toolbarControls.filter(btn => btn.hasAttribute("data-form"));
const tierButtons = toolbarControls.filter(btn => btn.hasAttribute("data-tier"));
const TIER_LABELS = { calm: "CALM", run: "ENERGIZED", overload: "OVERLOAD", rampage: "RAMPAGE" };

// Tier thresholds, in seconds of sustained generation. Reasoning heats the
// core half again as fast as answering; a pause lets it cool.
const HEAT_OVERLOAD = 12;
const HEAT_RAMPAGE = 32;
const core = {
  tier: "calm",
  form: "merged",
  pinned: false,     // the user chose a tier by hand for this run
  heat: 0,
  phase: "idle",
  lastDelta: 0,
  contextPressure: 0,
  ticker: null,
  clock: null,
};

let crystalEngine = null;
let lastEmber = "";

function applyTier(tier) {
  core.tier = tier;
  crystalEngine?.setTier(tier);
  document.body.dataset.tier = tier;
  tierButtons.forEach((btn) => {
    const selected = btn.dataset.tier === tier;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-pressed", String(selected));
  });
  $("coreStateText").textContent = TIER_LABELS[tier];
}

function applyForm(form) {
  core.form = form;
  crystalEngine?.setForm(form);
  formButtons.forEach((btn) => {
    const selected = btn.dataset.form === form;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-pressed", String(selected));
  });
}

function heatTier() {
  // Dropping a tier takes a little more cooling than reaching it did.
  const slack = 3;
  let tier = "run";
  if (core.heat >= HEAT_RAMPAGE || (core.tier === "rampage" && core.heat >= HEAT_RAMPAGE - slack)) tier = "rampage";
  else if (core.heat >= HEAT_OVERLOAD || (core.tier !== "run" && core.heat >= HEAT_OVERLOAD - slack)) tier = "overload";
  if (tier === "run" && core.contextPressure >= 0.85) tier = "overload";
  return tier;
}

// How long the current run has been going, shown on the top line.
function showRunClock(seconds) {
  const clock = $("runClock");
  clock.classList.toggle("hidden", seconds === null);
  if (seconds === null) return;
  const minutes = Math.floor(seconds / 60);
  clock.textContent = `${String(minutes).padStart(2, "0")}:${(seconds - minutes * 60).toFixed(1).padStart(4, "0")}`;
}

function startHeatTicker() {
  stopHeatTicker();
  const step = 0.25;
  const began = performance.now();
  showRunClock(0);
  core.clock = setInterval(() => showRunClock((performance.now() - began) / 1000), 100);
  core.ticker = setInterval(() => {
    const streaming = performance.now() - core.lastDelta < 700;
    if (streaming) core.heat = Math.min(HEAT_RAMPAGE + 12, core.heat + step * (core.phase === "thinking" ? 1.5 : 1));
    else core.heat = Math.max(0, core.heat - step * 2);
    if (!core.pinned) {
      const tier = heatTier();
      if (tier !== core.tier) applyTier(tier);
    }
  }, step * 1000);
}

function stopHeatTicker() {
  clearInterval(core.ticker);
  clearInterval(core.clock);
  core.ticker = core.clock = null;
  showRunClock(null);
}

// A session has ended, been stopped or been cleared: seal the crystal and let it rest.
function settleCore() {
  stopHeatTicker();
  core.heat = 0;
  core.pinned = false;
  core.phase = "idle";
  applyForm("merged");
  applyTier("calm");
}

function updateSceneFeedback(frameInfo) {
  if (typeof frameInfo.magnification === "number") {
    const close = frameInfo.magnification > 1.01;
    $("lensBtn").textContent = close ? "全景" : "近看";
    $("lensBtn").title = close ? "返回完整视图" : "近距离观察晶面与核心";
  }
  if (typeof frameInfo.emberIntensity === "number") {
    if (document.body.classList.contains("scene-loading")) {
      // The renderer sends its first light reading after drawing the stage.
      document.body.classList.remove("scene-loading");
      $("crystalCanvas").removeAttribute("aria-hidden");
    }
    const ember = frameInfo.emberIntensity.toFixed(2);
    if (lastEmber !== ember) {
      rootStyle.setProperty("--ember-intensity", ember);
      lastEmber = ember;
    }
    // The composer's rim takes the colour of the core's light.
    if (frameInfo.rim) rootStyle.setProperty("--reflected-rim", frameInfo.rim);
  }
  if (frameInfo.manualForm) applyForm(frameInfo.manualForm);
}

async function initializeScene() {
  try {
    const { RuneCoreScene } = await import("./core/RuneCoreScene.js");
    crystalEngine = new RuneCoreScene($("crystalCanvas"), updateSceneFeedback);
    crystalEngine.setEngaged(state.conversationOpen);
    crystalEngine.setTier(core.tier);
    crystalEngine.setForm(core.form);
  } catch (error) {
    console.warn("H.E.L.I.O.S. switched to the static core.", error);
    document.body.classList.replace("scene-loading", "still-mode");
    $("interactionHint").textContent = "静态核心";
    $("crystalRenderMode").textContent = "静态核心";
    $("crystalInfo").textContent = "当前设备显示符文晶核静帧。本地模型、对话与遥测仍可使用。";
  }
  window.HELIOS_CORE = crystalEngine;
}
$("lensBtn").addEventListener("click", () => {
  if (crystalEngine) crystalEngine.setMagnification(crystalEngine.magnification > 1.01 ? 1 : 1.60);
});

applyForm("merged");
applyTier("calm");

function setToolbarTabStop(control) {
  toolbarControls.forEach(btn => { btn.tabIndex = btn === control ? 0 : -1; });
}
setToolbarTabStop(formButtons[0]);
toolbar.addEventListener("focusin", event => {
  if (toolbarControls.includes(event.target)) setToolbarTabStop(event.target);
});
toolbar.addEventListener("keydown", event => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const visible = toolbarControls.filter(btn => btn.getClientRects().length);
  const index = visible.indexOf(event.target);
  if (index < 0) return;
  let next;
  switch (event.key) {
    case "Home": next = 0; break;
    case "End": next = visible.length - 1; break;
    case "ArrowLeft": case "ArrowUp": next = (index - 1 + visible.length) % visible.length; break;
    case "ArrowRight": case "ArrowDown": next = (index + 1) % visible.length; break;
    default: return;
  }
  event.preventDefault();
  visible[next].focus();
});

formButtons.forEach((btn) => {
  btn.addEventListener("click", () => applyForm(btn.dataset.form));
});
tierButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    // A hand-picked tier holds until the current run ends.
    core.pinned = true;
    applyTier(btn.dataset.tier);
  });
});

// ==========================================================
// 2. TOP BAR & STATUS DRAWER CONTROLS
// ==========================================================
function setSheetOpen(open) {
  const sheet = $("statusSheet");
  if (sheet.classList.contains("open") === open) return;
  sheet.classList.toggle("open", open);
  sheet.inert = !open;
  $("scrim").classList.toggle("hidden", !open);
  $("hudToggleBtn").setAttribute("aria-expanded", String(open));
  document.querySelectorAll(".topbar, .kinetic-bar, #stage, .bottom-dock").forEach((el) => { el.inert = open; });
  (open ? $("closeSheetBtn") : $("hudToggleBtn")).focus();
}

$("hudToggleBtn").addEventListener("click", () =>
  setSheetOpen(!$("statusSheet").classList.contains("open"))
);
$("closeSheetBtn").addEventListener("click", () => setSheetOpen(false));
$("scrim").addEventListener("click", () => setSheetOpen(false));
$("statusSheet").addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    event.preventDefault();
    $("closeSheetBtn").focus();
  }
});

$("thinkCycleBtn").addEventListener("click", () => {
  state.thinkIdx = (state.thinkIdx + 1) % THINK_MODES.length;
  const item = THINK_MODES[state.thinkIdx];
  $("thinkCycleBtn").textContent = item.label;
  $("thinkCycleBtn").classList.toggle("active", item.value !== "off");
});

$("ctxCycleBtn").addEventListener("click", () => {
  state.ctxIdx = (state.ctxIdx + 1) % CTX_MODES.length;
  const item = CTX_MODES[state.ctxIdx];
  $("ctxCycleBtn").textContent = item.label;
  $("valCtxLimit").textContent = item.value.toLocaleString();
  $("valFree").textContent = item.value.toLocaleString();
});

function setModelMenuOpen(open) {
  $("modelMenu").classList.toggle("hidden", !open);
  $("modelTrigger").setAttribute("aria-expanded", String(open));
}

function renderModelMenu() {
  const menu = $("modelMenu");
  menu.innerHTML =
    state.models
      .map(
        (m) => `
      <button class="model-opt ${m.name === state.model ? "active" : ""}" data-model="${escapeHtml(m.name)}" type="button">
        <span>${escapeHtml(m.name)}</span>
        ${m.size_gb ? `<span class="model-size">${escapeHtml(m.size_gb)} GB</span>` : ""}
      </button>`
      )
      .join("") +
    `<button class="model-opt" data-refresh="1" type="button">重新检测本地 Ollama</button>`;

  menu.querySelectorAll("[data-model]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.model = btn.dataset.model;
      $("modelNameLabel").textContent = state.model;
      $("valActiveModel").textContent = state.model;
      setModelMenuOpen(false);
      $("modelTrigger").focus();
      renderModelMenu();
    });
  });

  menu.querySelector("[data-refresh]")?.addEventListener("click", async () => {
    setModelMenuOpen(false);
    $("modelTrigger").focus();
    await loadOllamaStatus();
  });
}

$("modelTrigger").addEventListener("click", (e) => {
  e.stopPropagation();
  setModelMenuOpen($("modelMenu").classList.contains("hidden"));
});
document.addEventListener("click", () => setModelMenuOpen(false));

async function loadOllamaStatus() {
  try {
    const res = await fetch("/api/ollama/status");
    const data = await res.json();
    state.ollamaOnline = Boolean(data.online);
    $("ollamaDot").className = `led-dot ${data.online ? "online" : ""}`;
    $("ollamaStatusText").textContent = data.online ? "ONLINE" : "SHELL READY";
    $("ollamaStatusText").className = `sd-badge ${data.online ? "ok" : ""}`;
    $("valHost").textContent = (data.host || "127.0.0.1:11434").replace(/^https?:\/\//, "");
    state.models = data.models && data.models.length ? data.models : [{ name: "qwen3.8:27b" }];
    state.model = data.preferred_model || state.models[0].name;
    $("modelNameLabel").textContent = state.model;
    $("valActiveModel").textContent = state.model;
    renderModelMenu();
  } catch {
    renderModelMenu();
  }
}

// ==========================================================
// 3. LIVE OLLAMA SSE STREAM -> CRYSTAL KINETIC CHOREOGRAPHY
// ==========================================================
const streamScroll = $("timelineScroll");
function rememberScroll() {
  if (!state.conversationOpen) return;
  state.readingPosition = streamScroll.scrollTop;
  state.followStream = streamScroll.scrollHeight - streamScroll.clientHeight - streamScroll.scrollTop < 32;
}
streamScroll.addEventListener("scroll", rememberScroll, { passive: true });

function scrollStream() {
  if (state.conversationOpen && state.followStream) streamScroll.scrollTop = streamScroll.scrollHeight;
}

function setConversationOpen(open) {
  if (!open) rememberScroll();
  state.conversationOpen = open;
  const hasHistory = $("timeline").childElementCount > 0;
  crystalEngine?.setEngaged(open);
  if (open) crystalEngine?.setMagnification(1);
  document.body.classList.toggle("engaged", open);
  if (open && $("lensBtn").tabIndex === 0) {
    const active = formButtons.find(btn => btn.classList.contains("active"));
    setToolbarTabStop(active || formButtons[0]);
  }
  document.body.classList.toggle("has-history", hasHistory);
  streamScroll.classList.toggle("hidden", !open);
  $("clearRunBtn").classList.toggle("hidden", !open);
  const switchBtn = $("viewSwitchBtn");
  switchBtn.classList.toggle("hidden", !hasHistory);
  switchBtn.setAttribute("aria-expanded", String(open));
  switchBtn.textContent = open ? "查看晶体" : "返回对话";
  if (open) streamScroll.scrollTop = state.followStream ? streamScroll.scrollHeight : state.readingPosition;
}
$("viewSwitchBtn").addEventListener("click", () => setConversationOpen(!state.conversationOpen));

function ensureTurn(stepId) {
  if (state.turns.has(stepId)) return state.turns.get(stepId);
  const wrap = document.createElement("div");
  wrap.className = "turn-ai";
  $("timeline").appendChild(wrap);
  const entry = { wrap, thinkEl: null, thinkText: "", thinkStart: null, proseEl: null, proseBuf: "" };
  state.turns.set(stepId, entry);
  return entry;
}

$("timeline").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-copy]");
  if (!btn) return;
  const pre = btn.closest(".code-block-wrap")?.querySelector("pre");
  if (pre && navigator.clipboard) {
    await navigator.clipboard.writeText(pre.textContent || "");
    btn.textContent = "COPIED";
    setTimeout(() => (btn.textContent = "COPY"), 1400);
  }
});

function handleEvent(ev) {
  const { type, payload: p } = ev;
  if (p.run_id && p.run_id === state.clearedRunId) return;

  if (type === "run_started") {
    state.running = true;
    state.activeRunId = p.run_id;
    $("stopBtn").classList.remove("hidden");
    $("sendBtn").classList.add("hidden");
    // Work begins: the plates leave the crystal and start writing.
    core.heat = 0;
    core.pinned = false;
    core.phase = "prefilling";
    applyForm("runes");
    applyTier("run");
    startHeatTicker();
    const u = document.createElement("div");
    u.className = "turn-user";
    u.textContent = p.prompt;
    $("timeline").appendChild(u);
    state.followStream = true;
    setConversationOpen(true);
    return;
  }

  if (type === "llm_phase_changed") {
    if (!state.running) return;
    core.phase = p.phase;
    if (p.phase === "thinking") {
      // Reasoning is written out in runes around the bare core.
      applyForm("runes");
    } else if (p.phase === "responding") {
      // The answer: every plate returns and the crystal runs as one.
      applyForm("merged");
    }
    return;
  }

  if (type === "thinking_delta") {
    const turn = ensureTurn(p.step_id);
    if (!turn.thinkEl) {
      turn.thinkStart = Date.now();
      const fold = document.createElement("div");
      fold.className = "thought-fold";
      fold.innerHTML = `
        <button class="thought-head" type="button">
          <span class="th-k">THOUGHT</span>
          <span class="th-prev"></span>
          <span class="th-k" data-role="tm">0.0s</span>
        </button>
        <div class="th-body"></div>
      `;
      fold.querySelector(".thought-head").addEventListener("click", () => fold.classList.toggle("open"));
      turn.wrap.appendChild(fold);
      turn.thinkEl = fold;
    }
    turn.thinkText += p.delta;
    const secs = ((Date.now() - turn.thinkStart) / 1000).toFixed(1);
    turn.thinkEl.querySelector(".th-prev").textContent = turn.thinkText.replace(/\s+/g, " ").trim();
    turn.thinkEl.querySelector('[data-role="tm"]').textContent = `${secs}s`;
    turn.thinkEl.querySelector(".th-body").textContent = turn.thinkText;
    core.lastDelta = performance.now();
    crystalEngine?.tokenPulse(1);
    scrollStream();
    return;
  }

  if (type === "text_delta") {
    const turn = ensureTurn(p.step_id);
    if (!turn.proseEl) {
      const el = document.createElement("div");
      el.className = "ai-prose";
      turn.wrap.appendChild(el);
      turn.proseEl = el;
    }
    turn.proseBuf += p.delta;
    turn.proseEl.innerHTML = renderRichProse(turn.proseBuf);
    core.lastDelta = performance.now();
    crystalEngine?.tokenPulse(0.6);
    scrollStream();
    return;
  }

  if (type === "guard_triggered") {
    crystalEngine?.lock();
    applyForm("merged");
    const notice = document.createElement("div");
    notice.className = "sys-notice";
    notice.textContent = p.detail || p.title;
    $("timeline").appendChild(notice);
    scrollStream();
    return;
  }

  if (type === "context_metrics_updated") {
    const numCtx = p.num_ctx || CTX_MODES[state.ctxIdx].value;
    const used = p.total_used || 0;
    const pct = Math.min(100, Math.round((used / numCtx) * 100));
    $("inspCtxPct").textContent = `${pct}%`;
    $("ctxMeterFill").style.width = `${pct}%`;
    $("valTotalUsed").textContent = used.toLocaleString();
    $("valFree").textContent = Math.max(0, numCtx - used).toLocaleString();
    $("valPrefill").textContent = `${p.prefill_s ?? "—"}s`;
    $("valDecode").textContent = `${p.decode_tps ?? "—"} tok/s`;
    $("valThinkRatio").textContent = `${Math.round((p.think_ratio || 0) * 100)}%`;
    core.contextPressure = used / numCtx;
    $("inspKvBadge").textContent = p.kv_cache || "STANDBY";
    $("inspKvBadge").className = `sd-badge ${p.kv_cache === "HIT" ? "ok" : ""}`;
    return;
  }

  if (type === "run_finished") {
    state.running = false;
    state.activeRunId = null;
    $("stopBtn").classList.add("hidden");
    $("sendBtn").classList.remove("hidden");
    settleCore();
    scrollStream();
  }
}

function connectSSE() {
  const es = new EventSource("/api/events");
  for (const t of [
    "run_started",
    "llm_phase_changed",
    "thinking_delta",
    "text_delta",
    "context_metrics_updated",
    "guard_triggered",
    "run_finished",
  ]) {
    es.addEventListener(t, (e) => {
      try {
        handleEvent(JSON.parse(e.data));
      } catch {}
    });
  }
}

// ==========================================================
// 4. COMPOSER & KEYSTROKE PULSE
// ==========================================================
const input = $("promptInput");

input.addEventListener("input", () => {
  crystalEngine?.typing();
  const ready = Boolean(input.value.trim());
  $("sendBtn").classList.toggle("ready", ready);
  $("sendBtn").disabled = !ready;
  input.style.height = "auto";
  input.style.height = `${Math.min(112, input.scrollHeight)}px`;
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    setSheetOpen(false);
    if (!$("modelMenu").classList.contains("hidden")) {
      setModelMenuOpen(false);
      $("modelTrigger").focus();
    }
  }
});

async function sendDirective() {
  const prompt = input.value.trim();
  if (!prompt || state.running) return;
  input.value = "";
  input.style.height = "auto";
  $("sendBtn").classList.remove("ready");
  $("sendBtn").disabled = true;
  crystalEngine?.typing();

  await fetch("/api/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      model: state.model,
      num_ctx: CTX_MODES[state.ctxIdx].value,
      think_mode: THINK_MODES[state.thinkIdx].value,
    }),
  });
}

$("sendBtn").addEventListener("click", sendDirective);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    sendDirective();
  }
});

$("stopBtn").addEventListener("click", async () => {
  await fetch("/api/stop", { method: "POST", body: "{}" });
});

function showOverview() {
  setConversationOpen(false);
  crystalEngine?.setMagnification(1);
  if (!state.running) settleCore();
}

$("clearRunBtn").addEventListener("click", async () => {
  const btn = $("clearRunBtn");
  const runId = state.activeRunId;
  btn.disabled = true;
  try {
    const res = await fetch("/api/clear", { method: "POST", body: "{}" });
    if (!res.ok) throw new Error();
    state.clearedRunId = runId;
    state.activeRunId = null;
    state.running = false;
    state.turns.clear();
    $("timeline").replaceChildren();
    $("stopBtn").classList.add("hidden");
    $("sendBtn").classList.remove("hidden");
    showOverview();
    input.focus();
  } catch {
    const notice = document.createElement("div");
    notice.className = "sys-notice";
    notice.setAttribute("role", "alert");
    notice.textContent = "无法清空对话，请检查本地服务后重试。";
    $("timeline").appendChild(notice);
    scrollStream();
  } finally {
    btn.disabled = false;
  }
});
$("homeBtn").addEventListener("click", () => {
  setSheetOpen(false);
  showOverview();
});

initializeScene();
loadOllamaStatus();
connectSSE();
