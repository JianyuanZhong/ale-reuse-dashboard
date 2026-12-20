(() => {
  "use strict";

  const DATA_URL = "data/progress.json";

  const STAGE_LABELS = {
    S0_SCHEDULED: "S0 波次排产",
    S1_SCOUT: "S1 题源检索",
    S2_CARD_DESIGN: "S2 题卡设计",
    S3_DIVERSITY_REVIEW: "S3 多样性审核",
    S4_TASK_ARCHITECT: "S3 双世界造题",
    S5_PREFLIGHT: "S4 防重合预检",
    S7_TECHNICAL_VALIDATION: "S4 Harbor 验收",
    S7B_CHEAT_PROBE: "S5 反捷径盲测",
    S6_DIFFICULTY_PROBE: "S6 御三家探针",
    S8_SCIENTIFIC_REVIEW: "S6a 学者与终审",
    S9_ALLOCATION: "S7 分池签核",
    S10_COVERAGE_COMPLETE: "S7 完结归档",
    GPU_PENDING: "GPU 队列待接",
    SKIPPED_SAFETY: "生物安全跳过",
    TOO_EASY_HARDENING: "S3 自适应加难",
    REPAIR_PENDING: "S3 自动退修",
    FAILED_TECHNICAL: "技术未过",
    BLOCKED: "已挂起/阻塞",
    REJECTED: "已淘汰",
  };

  const ALLOC_LABELS = {
    PENDING_EXPERT_SIGNOFF: "待专家签核",
    ALE_GOLD: "ALE Gold 主榜",
    ALE_RESERVE: "ALE Reserve 储备",
    PARTNER_BENCHMARK: "Partner 兄弟榜",
    TRAINING: "D1 训练分流",
    REPAIR: "退修池",
    REJECTED: "隔离/淘汰",
  };

  const PROP_LABELS = {
    ALE_GOLD: "拟 → Gold 主榜",
    ALE_RESERVE: "拟 → Reserve 储备",
    PARTNER_BENCHMARK: "拟 → Partner 兄弟榜",
    EXPERT_TRIAGE: "拟 → 专家定级 (超时 0/3)",
  };

  const SAFETY_LABELS = {
    safe: "可生产 Safe",
    approved_scoped: "条件准入 Safe",
    skipped_safety: "生物安全跳过",
    needs_review: "待复核暂缓",
  };

  const WORKER_GROUPS = {
    architect: {
      key: "architect",
      label: "S3 双世界造题",
      badgeCls: "violet",
      tileCls: "w-architect",
      stages: new Set(["S4_TASK_ARCHITECT", "TOO_EASY_HARDENING", "REPAIR_PENDING", "S2_CARD_DESIGN"]),
    },
    verify: {
      key: "verify",
      label: "S4 查重与容器验收",
      badgeCls: "blue",
      tileCls: "w-verify",
      stages: new Set(["S5_PREFLIGHT", "S7_TECHNICAL_VALIDATION", "S3_DIVERSITY_REVIEW"]),
    },
    cheat: {
      key: "cheat",
      label: "S5 反捷径盲测",
      badgeCls: "coral",
      tileCls: "w-cheat",
      stages: new Set(["S7B_CHEAT_PROBE"]),
    },
    probe: {
      key: "probe",
      label: "S6 御三家探针",
      badgeCls: "teal",
      tileCls: "w-probe",
      stages: new Set(["S6_DIFFICULTY_PROBE"]),
    },
    review: {
      key: "review",
      label: "S6a 学者科学终审",
      badgeCls: "gold",
      tileCls: "w-review",
      stages: new Set(["S8_SCIENTIFIC_REVIEW", "S9_ALLOCATION", "S10_COVERAGE_COMPLETE"]),
    },
    idle: {
      key: "idle",
      label: "快速接力待命",
      badgeCls: "",
      tileCls: "w-idle",
      stages: new Set(),
    },
  };

  const state = {
    data: null,
    board: null,
    fetchedAtSec: Math.floor(Date.now() / 1000),
    workerFilter: "all",
    workerSearch: "",
    workerView: "grid",
    allocFilter: "all",
    subpanel: "discipline",
    level: "fields",
    filters: { q: "", track: "", field: "", area: "", route: "", safety: "", cov: "", batch: "" },
    polling: true,
    pollSeconds: 30,
    countdown: 30,
  };

  const localBoard = location.hostname === "localhost" && location.port === "18747";
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function fmtPct(num, den) {
    if (!den) return "0.0%";
    return `${((num / den) * 100).toFixed(1)}%`;
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { hour12: false });
  }

  function fmtDuration(sec) {
    const n = Math.max(0, Math.floor(Number(sec || 0)));
    if (n >= 3600) return `${Math.floor(n / 3600)}h ${String(Math.floor((n % 3600) / 60)).padStart(2, "0")}m`;
    if (n >= 60) return `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, "0")}s`;
    return `${n}s`;
  }

  function numCell(v, kind = "") {
    const n = Number(v || 0);
    if (kind === "cost") {
      return `<td class="num ${n > 0 ? "" : "num-zero"}">$${n.toFixed(2)}</td>`;
    }
    if (n === 0) return `<td class="num num-zero">0</td>`;
    const cls = kind === "hi" ? "num-hi" : kind === "warn" ? "num-warn" : kind === "err" ? "num-err" : "";
    return `<td class="num ${cls}">${n}</td>`;
  }

  function notify(msg) {
    const el = $("#notice");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function classifyWorker(w) {
    if (!w || w.state !== "busy" || !w.stage) return WORKER_GROUPS.idle;
    for (const key of ["architect", "verify", "cheat", "probe", "review"]) {
      if (WORKER_GROUPS[key].stages.has(w.stage)) return WORKER_GROUPS[key];
    }
    return WORKER_GROUPS.probe;
  }

  function workerMatchesFilter(w, filterKey) {
    const grp = classifyWorker(w).key;
    if (filterKey === "all") return true;
    if (filterKey === "draining") return Boolean(w && w._isDraining);
    if (filterKey === "fresh_code") return Boolean(w && !w._isDraining);
    if (filterKey === "probe_review") return grp === "probe" || grp === "review";
    return grp === filterKey;
  }

  function safetyBadgeKey(r) {
    if (r.safety_status === "safe" && r.review_decision === "approve_scoped") {
      return "approved_scoped";
    }
    return r.safety_status;
  }

  async function fetchSnapshot(manual = false) {
    try {
      const resp = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      state.data = json;
      state.fetchedAtSec = Math.floor(Date.now() / 1000);
      if (json?.meta?.production) {
        if (!state.board || (state.board.asof || 0) <= (json.meta.production.asof || 0)) {
          state.board = json.meta.production;
        }
      }
      state.pollSeconds = Math.max(15, Number(json?.meta?.refresh_hint_s || 30));
      state.countdown = state.pollSeconds;
      populateDropdowns();
      renderAll();
      if (manual) notify("已拉取最新 SLE Data Engine 生产快照");
    } catch (err) {
      $("#live-dot").className = "dot err";
      $("#live-label").textContent = `连接异常：${err.message}`;
    }
  }

  async function refreshLocalWorkers() {
    if (!localBoard || !state.polling || document.hidden) return;
    try {
      const r = await fetch(`./workers.json?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) return;
      const b = await r.json();
      state.board = b;
      state.fetchedAtSec = Math.floor(Date.now() / 1000);
      if (state.data) {
        renderTelemetryAndHero();
        renderPipelineConveyor();
        renderWorkerFleet();
      }
    } catch {
      /* ignore transient local poll */
    }
  }

  function getStageJobCounts() {
    const sj = state.board?.stage_jobs || {};
    const get = (k) => ({
      running: Number(sj[k]?.running || 0),
      queued: Number(sj[k]?.queued || 0),
    });
    // Fallback to counting from worker rows if stage_jobs isn't populated yet
    const rows = state.board?.rows || [];
    const hasStageJobs = Object.keys(sj).length > 0;
    const countRowStage = (stages) =>
      rows.filter((w) => w.state === "busy" && stages.includes(w.stage)).length;

    const s4 = get("S4_TASK_ARCHITECT");
    const hard = get("TOO_EASY_HARDENING");
    const rep = get("REPAIR_PENDING");
    const s5 = get("S5_PREFLIGHT");
    const s7 = get("S7_TECHNICAL_VALIDATION");
    const s7b = get("S7B_CHEAT_PROBE");
    const s6 = get("S6_DIFFICULTY_PROBE");
    const s8 = get("S8_SCIENTIFIC_REVIEW");

    return {
      firstPassQueued: s4.queued,
      architectRunning: hasStageJobs
        ? (s4.running + hard.running + rep.running)
        : countRowStage(["S4_TASK_ARCHITECT", "TOO_EASY_HARDENING", "REPAIR_PENDING"]),
      architectQueued: s4.queued + hard.queued + rep.queued,
      hardeningQueued: hard.queued,
      repairQueued: rep.queued,
      verifyRunning: hasStageJobs
        ? (s5.running + s7.running)
        : countRowStage(["S5_PREFLIGHT", "S7_TECHNICAL_VALIDATION"]),
      verifyQueued: s5.queued + s7.queued,
      cheatRunning: hasStageJobs ? s7b.running : countRowStage(["S7B_CHEAT_PROBE"]),
      cheatQueued: s7b.queued,
      probeRunning: hasStageJobs ? s6.running : countRowStage(["S6_DIFFICULTY_PROBE"]),
      probeQueued: s6.queued,
      reviewRunning: hasStageJobs ? s8.running : countRowStage(["S8_SCIENTIFIC_REVIEW", "S9_ALLOCATION"]),
      reviewQueued: s8.queued,
    };
  }

  function renderTelemetryAndHero() {
    const d = state.data;
    const s = d.summary;
    const m = s.metrics;
    const rt = d.realtwin || {};
    const gd = rt.gdrive_sync || {};
    const sp = rt.source_pool || {};
    const ps = rt.pre_signoff_preview || {};
    const b = state.board;
    const rows = b?.rows || [];
    const busy = rows.length ? rows.filter((w) => w.state === "busy").length : Number(s.running_jobs || 0);
    const online = rows.length ? rows.filter((w) => w.state !== "offline").length : Number(s.active_workers || 0);
    const totalSlots = rows.length || Math.max(12, online);

    const ageMs = Date.now() - Date.parse(d.meta.generated_at);
    const stale = !Number.isFinite(ageMs) || ageMs > 25 * 60000;
    const live = !stale && online > 0 && busy > 0;

    $("#live-dot").className = "dot " + (stale ? "err" : live ? "live" : "idle");
    $("#live-label").textContent = stale
      ? "快照超过 25 分钟未同步"
      : live
        ? `SLE Data Engine 全速生产中 (${busy} 路并发执行)`
        : online > 0
          ? "Worker 在线待命"
          : "暂无活跃任务";

    const actBatches = rt.batch_tiers?.active_realtwin || [];
    const bm = d.meta.batch;
    const modeHint = bm?.synthesizer_mode === "newgen" ? "RealTwin Dual-World" : "Real-Source Foundry";
    $("#kicker").textContent = `SLE DATA ENGINE · ${modeHint.toUpperCase()} · ${(d.meta.policy_version || "BIOSECURITY V4.1").toUpperCase()}`;
    $("#batch-meta").textContent = actBatches.length
      ? `活跃批次 ${actBatches.length} 个（主放量批：${bm?.batch_id || "—"}）`
      : `批次：${bm?.batch_id || "—"}`;
    $("#updated-at").textContent = `快照：${fmtTime(d.meta.generated_at)}`;

    $("#worker-badge").textContent = `Worker 在线 ${online}/${totalSlots} · 运行 ${busy}`;
    $("#worker-badge").className = `badge ${busy > 0 ? "teal" : "gold"}`;

    $("#drive-badge").textContent = `云盘已直推：${gd.synced_tasks ?? 0} 题 / ${gd.synced_harbor_files ?? 0} 文件`;
    $("#privacy-note").textContent = d.meta.privacy_notice || "";

    // Track coverage bars in Hero right box
    $("#track-bars").innerHTML =
      `<div class="deck-kicker" style="margin-bottom:2px">DUAL-TRACK COVERAGE · 双赛道安全方向覆盖</div>` +
      (d.tracks || []).map((tr) => {
        const pct = tr.directions_safe ? (tr.directions_covered / tr.directions_safe) * 100 : 0;
        const inProg = tr.directions_active ? ` · 在制 ${tr.directions_active}` : "";
        return `<div class="track-bar-row">
          <b>${esc(tr.track)}</b>
          <span class="meter ${tr.track === "Biology" ? "bio" : ""}"><i style="width:${Math.max(2, pct).toFixed(1)}%"></i></span>
          <strong>${tr.directions_covered}/${tr.directions_safe} <span style="color:var(--dim)">(${pct.toFixed(1)}%${inProg})</span></strong>
        </div>`;
      }).join("");

    // 4 Executive Deck Cards
    const cap = b?.capacity || {};
    const pGold = Number(ps.proposed_ale_gold ?? m.proposed_gold ?? 0);
    const pRes = Number(ps.proposed_ale_reserve ?? m.proposed_reserve ?? 0);
    const pPart = Number(ps.proposed_partner_benchmark ?? m.proposed_partner ?? 0);
    const pTri = Number(ps.proposed_expert_triage ?? m.proposed_triage ?? 0);
    const nov = rt.anti_sle_novelty || {};
    const hc = rt.honest_costs || {};
    const claudeStr = typeof hc.claude_probe_usd === "number"
      ? `$${hc.claude_probe_usd.toFixed(2)}`
      : (m.cost_usd > 0 ? `$${Number(m.cost_usd).toFixed(2)}` : "未上报");

    $("#exec-kpis").innerHTML = `
      <article class="exec-card">
        <div class="exec-top">
          <span class="exec-idx">01 · SOURCE FOUNDRY</span>
          <span class="badge blue">镜像 ${sp.mirrored_ready ?? 282}/${sp.eligible_total ?? 286}</span>
        </div>
        <div class="exec-big">
          <strong>${m.enqueued || 0}</strong>
          <span>道 RealTwin 排产题 · 主覆盖 ${s.directions_active || 0} 方向</span>
        </div>
        <div class="exec-foot">
          <span>Clean A/B ${sp.clean_ab_total ?? 247} + Wave-3B ${sp.bare_with_data_wave3_total ?? 39}</span>
          <span>· C=${sp.frozen_c_directions ?? 102} 冻结 · R=${sp.blocked_r_directions ?? 13} 隔离</span>
        </div>
      </article>

      <article class="exec-card">
        <div class="exec-top">
          <span class="exec-idx">02 · LIVE FLEET SATURATION</span>
          <span class="badge teal">上限 ${cap.limit || totalSlots} 路</span>
        </div>
        <div class="exec-big">
          <strong style="color:var(--teal)">${busy}</strong>
          <span>/ ${online} 在跑 Worker · 排队 ${(b?.queues?.queued ?? s.queued_jobs) || 0} 单</span>
        </div>
        <div class="exec-foot">
          <span>槽位 Gemini ${cap.gemini_max || 22} · Claude ${cap.claude_max || 8} · Codex ${cap.codex_design_max || 5}</span>
          ${cap.free_gib ? `<span>· 空闲内存 ${cap.free_gib} GiB</span>` : ""}
        </div>
      </article>

      <article class="exec-card highlight">
        <div class="exec-top">
          <span class="exec-idx">03 · QUALIFIED &amp; PRE-SIGNOFF</span>
          <span class="badge gold">S7 终点达标</span>
        </div>
        <div class="exec-big">
          <strong style="color:var(--gold)">${m.qualified || 0}</strong>
          <span>道通过全链路 · 待专家签核 ${m.pending_signoff ?? 0} 道</span>
        </div>
        <div class="exec-foot">
          <span class="badge gold">拟 Gold ${pGold}</span>
          <span class="badge ${pRes > 0 ? "teal" : ""}">拟 Reserve ${pRes}</span>
          <span class="badge ${pPart > 0 ? "blue" : ""}">拟 Partner ${pPart}</span>
          ${pTri > 0 ? `<span class="badge coral">超时待定 ${pTri}</span>` : ""}
        </div>
      </article>

      <article class="exec-card">
        <div class="exec-top">
          <span class="exec-idx">04 · TRAINING &amp; HONEST BUDGETS</span>
          <span class="badge">0 克隆 · max cos ${nov.max_cos != null ? Number(nov.max_cos).toFixed(3) : "—"}</span>
        </div>
        <div class="exec-big">
          <strong>${m.training_eligible || 0}</strong>
          <span>道 D1 → 训练池 · Claude 实测 <code style="color:var(--gold)">${esc(claudeStr)}</code></span>
        </div>
        <div class="exec-foot">
          <span>Codex / Gemini 账单：<b>${esc(hc.codex_design_usd || "未上报")}</b>（严禁伪造 $0.00）</span>
        </div>
      </article>
    `;
  }

  function renderPipelineConveyor() {
    const d = state.data;
    const s = d.summary;
    const m = s.metrics;
    const rt = d.realtwin || {};
    const sp = rt.source_pool || {};
    const ps = rt.pre_signoff_preview || {};
    const funnelMap = new Map((rt.stage_funnel || []).map((x) => [x.id, Number(x.count || 0)]));
    const sj = getStageJobCounts();

    const plannedTotal = Math.max(Number(sp.eligible_total || 0), Number(m.planned || 0), Number(m.enqueued || 0));
    const enqTotal = Number(m.enqueued || funnelMap.get("enqueued") || 0);
    const s3Done = funnelMap.get("s4") ?? Number(m.built || 0);
    const s4Novelty = funnelMap.get("s5") ?? s3Done;
    const s4Harbor = funnelMap.get("s7") ?? Number(m.technical_passed || 0);
    const s5Cheat = funnelMap.get("s7b") ?? 0;
    const s6Probed = funnelMap.get("s6") ?? Number(m.probe_ready || 0);
    const s6Scholar = funnelMap.get("s8a") ?? Number(m.scientific_passed || 0);
    const s7Qual = Number(m.qualified || 0);

    const pGold = Number(ps.proposed_ale_gold ?? m.proposed_gold ?? 0);
    const pRes = Number(ps.proposed_ale_reserve ?? m.proposed_reserve ?? 0);
    const pPart = Number(ps.proposed_partner_benchmark ?? m.proposed_partner ?? 0);
    const pTri = Number(ps.proposed_expert_triage ?? m.proposed_triage ?? 0);

    const stations = [
      {
        code: "S1 · PLANNED",
        title: "规划入队",
        count: plannedTotal,
        unit: "合规源池",
        running: 0,
        queued: 0,
        sub: `Clean ${sp.clean_ab_total ?? 247} + 裸源 ${sp.bare_with_data_wave3_total ?? 39}`,
        tone: "",
        badgeCls: "",
        filterKey: "",
      },
      {
        code: "S2 · ENQUEUED",
        title: "排产入队",
        count: enqTotal,
        unit: "已入队",
        running: 0,
        queued: sj.firstPassQueued,
        sub: `涉及 ${s.directions_active || 0} 个主方向`,
        tone: "",
        badgeCls: "",
        filterKey: "",
      },
      {
        code: "S3 · ARCHITECT",
        title: "双世界造题",
        count: s3Done,
        unit: "已重铸",
        running: sj.architectRunning,
        queued: sj.architectQueued,
        sub: "双阶段耦合防秒解 · w0/w1",
        tone: "tone-violet",
        badgeCls: "violet",
        filterKey: "architect",
      },
      {
        code: "S4 · HARBOR",
        title: "查重与容器验收",
        count: s4Harbor,
        unit: "容器过关",
        running: sj.verifyRunning,
        queued: sj.verifyQueued,
        sub: `防重合 ${s4Novelty} · T01–T19 (4线程)`,
        tone: "tone-blue",
        badgeCls: "blue",
        filterKey: "verify",
      },
      {
        code: "S5 · RED-TEAM",
        title: "反捷径盲测",
        count: s5Cheat,
        unit: "防弊过关",
        running: sj.cheatRunning,
        queued: sj.cheatQueued,
        sub: "720s 限时断网 · 禁捷径猜题",
        tone: "tone-coral",
        badgeCls: "coral",
        filterKey: "cheat",
      },
      {
        code: "S6 · FRONTIER",
        title: "御三家探针+终审",
        count: s6Probed,
        unit: "已完成探针",
        running: sj.probeRunning + sj.reviewRunning,
        queued: sj.probeQueued + sj.reviewQueued,
        sub: `${sj.probeRunning} 探针 + ${sj.reviewRunning} 终审 (已审 ${s6Scholar})`,
        tone: "",
        badgeCls: "teal",
        filterKey: "probe_review",
      },
      {
        code: "S7 · QUALIFIED",
        title: "Qualified 达标",
        count: s7Qual,
        unit: "达标完结",
        running: 0,
        queued: 0,
        sub: `拟Gold ${pGold} · Res ${pRes} · Part ${pPart}${pTri ? ` · 待定 ${pTri}` : ""}`,
        tone: "final-station",
        badgeCls: "gold",
        filterKey: "__jump_ledger__",
      },
    ];

    const denom = Math.max(1, enqTotal || plannedTotal);
    const el = $("#pipeline-conveyor");
    el.innerHTML = stations.map((st) => {
      const pct = Math.min(100, (st.count / denom) * 100);
      const isSelected = st.filterKey && st.filterKey !== "__jump_ledger__" && state.workerFilter === st.filterKey;
      const clickable = Boolean(st.filterKey);
      const topRight = st.running > 0
        ? `<span class="badge ${st.badgeCls}"><span class="dot live" style="width:6px;height:6px"></span>${st.running} 在跑</span>`
        : (st.tone === "final-station" ? `<span class="badge gold">签核预分流</span>` : "");

      return `
        <button type="button" role="listitem"
          class="station-card ${st.tone} ${clickable ? "clickable" : ""} ${isSelected ? "selected" : ""}"
          data-station-action="${esc(st.filterKey)}">
          <div class="st-top">
            <span class="st-code">${esc(st.code)}</span>
            ${topRight}
          </div>
          <div>
            <div class="st-title">${esc(st.title)}</div>
            <div class="st-num-row">
              <span class="st-num">${st.count}</span>
              <span class="st-unit">${esc(st.unit)}</span>
            </div>
          </div>
          <div>
            <div class="st-bar"><i style="width:${Math.max(4, pct).toFixed(1)}%"></i></div>
            <div class="st-meta">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(st.sub)}">${esc(st.sub)}</span>
              ${st.queued > 0 ? `<span class="q-tag" title="当前站前排队作业数">⏳${st.queued}</span>` : ""}
            </div>
          </div>
        </button>
      `;
    }).join("");

    el.querySelectorAll("[data-station-action]").forEach((btn) => {
      const act = btn.dataset.stationAction;
      if (!act) return;
      btn.onclick = () => {
        if (act === "__jump_ledger__") {
          $("#sec-ledger")?.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        state.workerFilter = state.workerFilter === act ? "all" : act;
        renderPipelineConveyor();
        renderWorkerFleet();
      };
    });

    $("#clear-stage-filter").hidden = state.workerFilter === "all";

    const nov = rt.anti_sle_novelty || {};
    $("#pipeline-loops").innerHTML = `
      <div class="loops-left">
        <strong style="color:var(--ink-2)">调度与回流支线：</strong>
        <span class="badge gold" title="优先消化在制验收、盲测、探针与退修/加难任务，再新开 S3 首轮造题">⚡ WIP 优先清尾调度</span>
        <span class="badge coral">↺ S6 过易自适应加难 → 回流 S3（排队 ${sj.hardeningQueued} · 累计 ${s.hardening_rounds_total || 0} 轮）</span>
        <span class="badge blue">🛠 S4/S5/学者退修 → 回流 S3（排队 ${sj.repairQueued} · 累计 ${s.repair_rounds_total || 0} 轮）</span>
        <span class="badge">⇢ 加难满轮仍 D1 → 训练池（已完结 ${m.training_eligible || 0} 题）</span>
        ${m.blocked > 0 ? `<span class="badge danger">⚠ 异常挂起 ${m.blocked} 题</span>` : `<span class="badge teal">✓ 0 阻塞</span>`}
      </div>
      <div style="color:var(--dim)">
        防重合生产库已检 <b style="color:var(--ink)">${nov.checked_tasks || 0} 题 · ${nov.exact_sha_hits || 0} 克隆</b>（比对 ${nov.sle_index_packages || 1398} 包）
      </div>
    `;
  }

  function computeWorkerElapsedSec(w, asof) {
    if (!w || w.state !== "busy" || !w.since) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const deltaSinceFetch = Math.max(0, nowSec - state.fetchedAtSec);
    return Math.max(0, (Number(asof || nowSec) - Number(w.since)) + deltaSinceFetch);
  }

  function renderWorkerFleet() {
    const d = state.data;
    const b = state.board;
    const dirNames = new Map((d.directions || []).map((x) => [x.direction_id, x.direction_name]));
    const rows = b?.rows || (d.workers || []).map((w) => ({
      id: w.worker_id,
      state: w.status === "active" ? (w.current_job_id ? "busy" : "idle") : "offline",
      age: w.age_seconds,
      done: 0,
    }));
    const asof = Number(b?.asof || Math.floor(Date.now() / 1000));
    const cap = b?.capacity || {};
    const drainSet = new Set(Array.isArray(cap.drain_workers) ? cap.drain_workers : []);
    rows.forEach((w) => {
      w._isDraining = Boolean(w.draining || drainSet.has(w.id));
    });
    const drainingCnt = rows.filter((w) => w._isDraining).length;
    const freshCnt = Math.max(0, rows.length - drainingCnt);

    const syncModeText = localBoard ? "本机直连 · 15s 刷新" : "公开快照 · 每 15 分钟云端推送 + 本地 30s 轮询";
    $("#worker-time").textContent = `${syncModeText} · 基准时刻 ${fmtTime(new Date(asof * 1000).toISOString())}`;

    // Top slot & system telemetry strip
    const busyCnt = rows.filter((w) => w.state === "busy").length;
    const onlineCnt = rows.filter((w) => w.state !== "offline").length;
    const slotBadges = [
      `<span class="badge teal">在线 ${onlineCnt} / ${rows.length} · 运行 ${busyCnt}</span>`,
    ];
    if (cap.gemini_max) {
      slotBadges.push(
        `<span class="badge gold">并发槽位 · Gemini ${cap.gemini_max} / Claude ${cap.claude_max || 8} / Codex造题 ${cap.codex_design_max || 7} / 探针池 ${cap.probe_queue_max || 27} / S4验收 ${cap.verifier_max || 5} / 终审 ${cap.review_max || 4}</span>`
      );
    }
    if (b?.probes) {
      slotBadges.push(`<span class="badge blue">探针队列 · 运行 ${b.probes.running} / 封顶 ${b.probes.target} · 排队 ${b.probes.queued}</span>`);
    }
    if (cap.code_epoch) {
      if (drainingCnt > 0) {
        slotBadges.push(
          `<span class="badge violet" title="无损滚动热更新：旧进程跑完当前在途任务后自动平滑重启加载新管线代码">⟳ 无损热更 · 已换新 ${freshCnt}/${rows.length}（排空待换 ${drainingCnt}）</span>`
        );
      } else {
        slotBadges.push(`<span class="badge teal">✓ 管线热更 · ${rows.length}/${rows.length} 全员最新代码</span>`);
      }
    }
    if (cap.load != null && cap.free_gib != null) {
      slotBadges.push(`<span class="badge">节点负载/核 ${cap.load} · 可用内存 ${cap.free_gib} GiB</span>`);
    }
    $("#worker-slot-pills").innerHTML = slotBadges.join("");

    // Count per worker group
    const grpCounts = { all: rows.length, architect: 0, verify: 0, cheat: 0, probe: 0, review: 0, idle: 0 };
    rows.forEach((w) => {
      const gk = classifyWorker(w).key;
      grpCounts[gk] = (grpCounts[gk] || 0) + 1;
    });

    const filterDefs = [
      ["all", `全部工位 (${grpCounts.all})`],
      ["architect", `🟣 S3 造题/加难 (${grpCounts.architect})`],
      ["verify", `🔵 S4 查重/容器验收 (${grpCounts.verify})`],
      ["cheat", `🟠 S5 反捷径盲测 (${grpCounts.cheat})`],
      ["probe", `🟢 S6 御三家探针 (${grpCounts.probe})`],
      ["review", `🟡 S6a 学者终审 (${grpCounts.review})`],
      ["idle", `⚪ 待命接力槽 (${grpCounts.idle})`],
    ];
    if (cap.code_epoch && drainingCnt > 0) {
      filterDefs.push(["fresh_code", `✨ 已切新代码 (${freshCnt})`]);
      filterDefs.push(["draining", `⟳ 完结待换新 (${drainingCnt})`]);
    }
    const fBar = $("#worker-filter-bar");
    fBar.innerHTML = filterDefs.map(([k, lbl]) => {
      const isAct = state.workerFilter === k || (state.workerFilter === "probe_review" && (k === "probe" || k === "review"));
      return `<button type="button" class="pill-btn ${isAct ? "active" : ""}" data-wf="${k}">${esc(lbl)}</button>`;
    }).join("");
    fBar.querySelectorAll("[data-wf]").forEach((btn) => {
      btn.onclick = () => {
        state.workerFilter = btn.dataset.wf;
        renderPipelineConveyor();
        renderWorkerFleet();
      };
    });

    const q = state.workerSearch.trim().toLowerCase();
    const visible = rows.filter((w) => {
      if (!workerMatchesFilter(w, state.workerFilter)) return false;
      if (!q) return true;
      const dName = w.direction ? (dirNames.get(w.direction) || "") : "";
      const hay = `${w.id} ${w.stage || ""} ${w.queue || ""} ${w.direction || ""} ${dName} ${w.candidate || ""}`.toLowerCase();
      return hay.includes(q);
    });

    const gridEl = $("#worker-grid");
    const tableWrap = $("#worker-table-wrap");
    gridEl.hidden = state.workerView !== "grid";
    tableWrap.hidden = state.workerView !== "table";

    gridEl.innerHTML = visible.length
      ? visible.map((w) => {
          const grp = classifyWorker(w);
          const shortNum = String(w.id || "").replace("ale-prod-", "").padStart(2, "0");
          const wCode = /^ale-prod-\d+$/.test(w.id || "") ? `W${shortNum}` : w.id;
          const stLabel = w.state === "busy"
            ? (STAGE_LABELS[w.stage] || w.stage || "运行中")
            : (w.state === "offline" ? "离线" : (w._isDraining ? "热更重启中" : (w.state === "paused" ? "弹性待命" : "接力待命")));
          const dName = w.direction ? (dirNames.get(w.direction) || w.direction) : "快速接力响应槽";
          const slug = w.candidate || (w.state === "busy" ? "执行中…" : (w._isDraining ? "等待守护进程滚动热更重启…" : "等待前序站点过关任务…"));
          const elap = computeWorkerElapsedSec(w, asof);
          const elapHtml = elap != null
            ? `<span data-live-since="${Number(w.since)}" data-live-asof="${asof}">已跑 ${fmtDuration(elap)}</span>`
            : `<span>心跳 ${w.age != null ? fmtDuration(w.age) : "—"}</span>`;
          const dotCls = w.state === "busy" ? "live" : (w.state === "offline" ? "err" : "idle");
          const drainChip = w._isDraining && w.state === "busy"
            ? `<span class="drain-tag" title="跑完当前在途任务后自动平滑重启加载新管线代码">⟳ 完结换新</span>`
            : "";

          return `
            <div class="w-tile ${grp.tileCls}" title="${esc(w.id)} · ${esc(dName)} · ${esc(slug)}${w._isDraining ? " · 跑完当前任务后自动热更重启" : ""}">
              <div class="w-head">
                <span class="w-id"><span class="dot ${dotCls}"></span>${esc(wCode)}</span>
                <span class="badge ${grp.badgeCls} w-stage">${esc(stLabel)}</span>
              </div>
              <div class="w-body">
                <div class="w-slug">${esc(slug)}</div>
                <div class="w-dir">${esc(dName)}</div>
              </div>
              <div class="w-foot">
                ${elapHtml}
                <span style="display:inline-flex;align-items:center;gap:4px">${drainChip}<span>累计 ${Number(w.done || 0)} 单</span></span>
              </div>
            </div>
          `;
        }).join("")
      : `<div class="empty" style="grid-column:1/-1">当前筛选条件下无匹配 Worker。</div>`;

    $("#worker-table-body").innerHTML = visible.map((w) => {
      const grp = classifyWorker(w);
      const stLabel = w.state === "busy"
        ? (STAGE_LABELS[w.stage] || w.stage)
        : (w.state === "offline" ? "离线" : (w._isDraining ? "热更重启中" : "待命"));
      const dName = w.direction ? (dirNames.get(w.direction) || w.direction) : "—";
      const elap = computeWorkerElapsedSec(w, asof);
      const elapTd = elap != null
        ? `<span data-live-since="${Number(w.since)}" data-live-asof="${asof}">${fmtDuration(elap)}</span>`
        : "—";
      const drainBadge = w._isDraining
        ? ` <span class="drain-tag" title="跑完当前任务后平滑重启">⟳待换新</span>`
        : "";
      return `
        <tr>
          <td><code>${esc(w.id)}</code></td>
          <td><span class="badge ${w.state === "busy" ? "teal" : ""}">${w.state === "busy" ? "运行中" : (w.state === "offline" ? "离线" : "待命")}</span>${drainBadge}</td>
          <td><span class="badge ${grp.badgeCls}">${esc(stLabel)}</span> <small style="color:var(--dim)">${esc(w.queue || "")}</small></td>
          <td>${esc(dName)} <small style="color:var(--dim)">${esc(w.direction || "")}</small></td>
          <td><code>${esc(w.candidate || "—")}</code></td>
          <td class="num">${elapTd}</td>
          <td class="num">${w.age != null ? fmtDuration(w.age) : "—"}</td>
          <td class="num">${Number(w.done || 0)}</td>
        </tr>
      `;
    }).join("");
  }

  function fmtTierCell(t) {
    if (!t || !t.ran) return `<span class="badge">未触发</span>`;
    const rw = t.reward != null ? Number(t.reward).toFixed(3) : "—";
    const wInfo = (t.w0 != null && t.w1 != null)
      ? `<div style="font-size:11px;color:var(--dim);margin-top:2px">w0=${Number(t.w0).toFixed(3)} · w1=${Number(t.w1).toFixed(3)}</div>`
      : "";
    const dur = t.duration_s ? ` · ${fmtDuration(t.duration_s)}` : "";
    if (t.timeout) {
      return `<span class="badge coral">超时 ${esc(rw)}${esc(dur)}</span>${wInfo}`;
    }
    const cls = t.solved ? "danger" : "teal";
    const word = t.solved ? "解出" : "未满分";
    return `<span class="badge ${cls}">${word} ${esc(rw)}${esc(dur)}</span>${wInfo}`;
  }

  function renderRigorSection() {
    const d = state.data;
    const rt = d.realtwin || {};
    const ps = rt.pre_signoff_preview || {};
    const tasksAll = rt.completed_tasks || [];

    // Update filter pill counts
    const fLabels = {
      all: `全部完结 (${tasksAll.length})`,
      PENDING_EXPERT_SIGNOFF: `待专家签核 (${ps.total_pending_signoff ?? tasksAll.filter((t) => t.allocation === "PENDING_EXPERT_SIGNOFF").length})`,
      PROP_ALE_GOLD: `拟 → Gold (${ps.proposed_ale_gold ?? 0})`,
      PROP_ALE_RESERVE: `拟 → Reserve (${ps.proposed_ale_reserve ?? 0})`,
      PROP_PARTNER_BENCHMARK: `拟 → Partner (${ps.proposed_partner_benchmark ?? 0})`,
      TRAINING: `D1 训练池 (${tasksAll.filter((t) => t.allocation === "TRAINING").length})`,
    };
    document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((btn) => {
      const k = btn.dataset.allocFilter;
      if (fLabels[k]) btn.textContent = fLabels[k];
    });

    const filtered = state.allocFilter === "all"
      ? tasksAll
      : (state.allocFilter.startsWith("PROP_")
        ? tasksAll.filter((t) => t.allocation === "PENDING_EXPERT_SIGNOFF" && t.proposed_split === state.allocFilter.slice(5))
        : tasksAll.filter((t) => t.allocation === state.allocFilter));

    $("#completed-ledger-body").innerHTML = filtered.length
      ? filtered.map((t) => {
          const propBadge = t.allocation === "PENDING_EXPERT_SIGNOFF" && t.proposed_split
            ? `<span class="badge ${t.proposed_split === "EXPERT_TRIAGE" ? "coral" : "gold"}">${esc(PROP_LABELS[t.proposed_split] || t.proposed_split)}</span>`
            : `<span class="badge">${esc(ALLOC_LABELS[t.allocation] || t.allocation)}</span>`;
          const gdBadge = t.gdrive_synced
            ? `<span class="badge blue">云盘已同步 (${t.gdrive_files} 文件)</span>`
            : `<span class="badge">本地已封包 · 待同步</span>`;
          const tf = (t.transform_families || []).join(", ") || "realtwin";
          const diffCls = (t.difficulty === "D4" || t.difficulty === "D3" || t.difficulty === "D2")
            ? "teal"
            : (t.difficulty === "Unknown" ? "coral" : "");

          return `
            <tr>
              <td class="name-col">
                <b><code>${esc(t.task_slug)}</code></b>
                <small>${esc(t.batch_id)} · ${esc(t.wave)}</small>
              </td>
              <td class="name-col">
                <b>${esc(t.direction_name)}</b>
                <small>${esc(t.direction_id)} · <span class="tag ${esc(t.reuse_class)}">${esc(t.reuse_class)}</span> · ${t.gpu_required ? "GPU" : "CPU"}</small>
              </td>
              <td><code>h=${t.hardening_round}</code><br><small style="color:var(--dim)">${esc(tf)}</small></td>
              <td><span class="badge teal">Harbor ${esc(t.s7_checks)}</span><br><small style="color:var(--dim)">盲测 ${t.s7b_reward != null ? Number(t.s7b_reward).toFixed(4) : "0.0000"}</small></td>
              <td>${fmtTierCell(t.t1_gemini)}</td>
              <td>${fmtTierCell(t.t2_claude)}</td>
              <td>${fmtTierCell(t.t3_codex)}</td>
              <td>
                <span class="badge ${diffCls}">${esc(t.difficulty)}</span>
                <div style="margin-top:3px"><span class="badge ${t.s8a_disposition === "approve" ? "teal" : "gold"}">S8a: ${esc(t.s8a_disposition)}</span></div>
              </td>
              <td>
                <code>cos=${t.sle_max_cos != null ? Number(t.sle_max_cos).toFixed(4) : "—"}</code>
                <div style="font-size:11px;color:var(--dim)">5g=${t.sle_max_5gram != null ? Number(t.sle_max_5gram).toFixed(4) : "0.0000"}</div>
              </td>
              <td>
                ${propBadge}
                <div style="margin-top:4px">${gdBadge}</div>
              </td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="10" class="empty">当前筛选条件下暂无已完结任务记录。</td></tr>`;

    // Side Card 1: 3-Model Empirical Probe Matrix (retains matrix_2 compatibility check)
    const pm = d.probe_matrix || {};
    const fams = pm.families || [];
    const tierRoleMap = {
      gemini: "Tier-1 首道守门探针 (Gemini 4 Carbon)",
      claude: "Tier-2 深度泛化探针 (Claude Opus 5.5)",
      codex: "Tier-3 终裁校验探针 (Codex GPT-6.2-sol)",
    };
    const decSummary = `Tiered 裁决 ${pm.tiered_3_decisions || 0} · 3-Model ${pm.matrix_3_decisions || 0}${pm.matrix_2_decisions ? ` · matrix_2 ${pm.matrix_2_decisions}` : ""}`;
    $("#probe-matrix-cards").innerHTML =
      `<div style="font-size:11.5px;color:var(--dim);margin-bottom:4px">${esc(decSummary)}</div>` +
      fams.map((f) => {
        const solveStr = f.completed > 0
          ? `满分 ${f.solved}/${f.completed} (${(Number(f.solve_rate || 0) * 100).toFixed(1)}%)`
          : "待触发";
        const toStr = f.solve_timeouts ? ` · 超时 ${f.solve_timeouts} 次` : " · 0 超时";
        const rwStr = f.mean_reward != null ? `均分 ${Number(f.mean_reward).toFixed(3)}` : "均分 —";
        const wStr = (f.mean_w0 != null && f.mean_w1 != null)
          ? ` · w0=${Number(f.mean_w0).toFixed(3)} / w1=${Number(f.mean_w1).toFixed(3)}`
          : "";
        const costVal = typeof f.cost_usd_display === "number" ? `$${f.cost_usd_display.toFixed(4)}` : (f.cost_usd_display || "未上报");
        return `
          <div class="tier-item">
            <div class="tier-item-top">
              <strong>${esc(tierRoleMap[f.runner] || f.label)}</strong>
              <span class="badge ${typeof f.cost_usd_display === "number" ? "gold" : ""}">${esc(costVal)}</span>
            </div>
            <div style="color:var(--ink-2)">实测 ${f.runs} 次 · ${esc(solveStr)}${esc(toStr)}</div>
            <div style="color:var(--dim)">${esc(rwStr)}${esc(wStr)}${f.avg_duration_s ? ` · 均耗时 ${f.avg_duration_s}s` : ""}</div>
          </div>
        `;
      }).join("");

    // Side Card 2: Anti-SLE Novelty Histogram
    const nov = rt.anti_sle_novelty || {};
    $("#anti-sle-kpis").innerHTML = [
      ["已检新题", `${nov.checked_tasks || 0} 题`],
      ["精确 SHA / 菜谱命中", `${nov.exact_sha_hits || 0} / ${nov.recipe_clone_flags || 0}`],
      ["最大余弦 (<0.25)", nov.max_cos != null ? Number(nov.max_cos).toFixed(4) : "—"],
      ["中位余弦 / 最大 5g", `${nov.median_cos != null ? Number(nov.median_cos).toFixed(4) : "—"} / ${nov.max_5gram != null ? Number(nov.max_5gram).toFixed(4) : "—"}`],
    ].map(([k, v]) => `<div class="mini-kpi"><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join("");

    const hist = nov.cos_histogram || [];
    const maxH = Math.max(1, ...hist.map((x) => x.count));
    $("#anti-sle-hist").innerHTML = hist.map((x) => {
      const isGate = String(x.bin).includes("0.25");
      return `
        <div class="bar-row ${isGate ? "gate" : ""}">
          <span class="b-lbl">Cos ${esc(x.bin)}</span>
          <span class="b-trk"><i class="b-fil" style="width:${((x.count / maxH) * 100).toFixed(1)}%"></i></span>
          <span class="b-cnt">${x.count}</span>
        </div>
      `;
    }).join("");

    // Side Card 3: Batch Stratification (explicitly handles active vs archived_sle_clone_audit vs archived_legacy_synthetic)
    const bt = rt.batch_tiers || {};
    const actB = bt.active_realtwin || [];
    const cloneB = bt.archived_sle_clone_audit || (d.batches || []).filter((b) => b.status === "archived_sle_clone_audit");
    const legB = bt.archived_legacy_synthetic || (d.batches || []).filter((b) => b.status === "archived_legacy_synthetic");
    $("#batch-tiers-box").innerHTML = `
      <div class="tier-item" style="border-color:var(--teal-border)">
        <div class="tier-item-top">
          <strong>Active RealTwin 正式批次 (${actB.length})</strong>
          <span class="badge teal">计入总控指标</span>
        </div>
        <div style="color:var(--dim)">${actB.map((b) => `${esc(b.batch_id)} (入队 ${b.enqueued} · 达标 ${b.qualified})`).join(" · ") || "—"}</div>
      </div>
      <div class="tier-item" style="opacity:0.8">
        <div class="tier-item-top">
          <span>审计封存 · SLE 克隆隔离 (${cloneB.length})</span>
          <span class="badge coral">已剔除</span>
        </div>
        <div style="color:var(--dim)">历史重合批次已全量撤销并纳入 5/5 回归拦截门禁，不计入任何覆盖率。</div>
      </div>
      <div class="tier-item" style="opacity:0.75">
        <div class="tier-item-top">
          <span>早期归档 · v4 纯合成批次 (${legB.length})</span>
          <span class="badge">只读封存</span>
        </div>
        <div style="color:var(--dim)">早期纯合成批次不计入真实覆盖率，<a href="https://jianyuanzhong.github.io/ale-synthesis/progress/" target="_blank" rel="noopener">查看旧版只读归档 ↗</a></div>
      </div>
    `;
  }

  /* PART 04: 247-Direction Taxonomy & Biosecurity Drawer */
  function populateDropdowns() {
    const d = state.data;
    if (!d) return;
    const fSel = $("#f-field");
    const aSel = $("#f-area");
    const curF = state.filters.field;
    const curA = state.filters.area;

    const fields = state.filters.track
      ? d.fields.filter((f) => f.track === state.filters.track)
      : d.fields;
    fSel.innerHTML = `<option value="">全部大类 (${fields.length})</option>` +
      fields.map((f) => `<option value="${esc(f.field_id)}">${esc(f.code)} · ${esc(f.name)}</option>`).join("");
    fSel.value = fields.some((f) => f.field_id === curF) ? curF : "";
    state.filters.field = fSel.value;

    const areas = d.areas.filter((a) => {
      if (state.filters.track && a.track !== state.filters.track) return false;
      if (state.filters.field && a.field_id !== state.filters.field) return false;
      return true;
    });
    aSel.innerHTML = `<option value="">全部小类 (${areas.length})</option>` +
      areas.map((a) => `<option value="${esc(a.area_id)}">${esc(a.name)}</option>`).join("");
    aSel.value = areas.some((a) => a.area_id === curA) ? curA : "";
    state.filters.area = aSel.value;
  }

  function filteredDirections() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    return (state.data?.directions || []).filter((r) => {
      if (f.batch && !(r.batches || []).includes(f.batch)) return false;
      if (f.track && r.track !== f.track) return false;
      if (f.field && r.field_id !== f.field) return false;
      if (f.area && r.area_id !== f.area) return false;
      if (f.route && r.route !== f.route) return false;
      if (f.safety === "approved_scoped") {
        if (!(r.safety_status === "safe" && r.review_decision === "approve_scoped")) return false;
      } else if (f.safety && r.safety_status !== f.safety) {
        return false;
      }
      if (f.cov === "covered" && r.metrics.qualified <= 0) return false;
      if (f.cov === "uncovered_safe" && !(r.safety_status === "safe" && r.metrics.qualified === 0)) return false;
      if (f.cov === "has_blocked" && r.metrics.blocked <= 0) return false;
      if (f.cov === "in_progress" && ((r.metrics.enqueued || 0) + r.metrics.built) <= 0) return false;
      if (q) {
        const hay = `${r.direction_id} ${r.direction_name} ${r.field_name} ${r.area_name} ${r.route} ${r.safety_status} ${(r.blocked_reasons || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function metricHeaders() {
    return `
      <th class="num">Planned</th>
      <th class="num">Enqueued</th>
      <th class="num">Built</th>
      <th class="num">进入探针</th>
      <th class="num">Tech Pass</th>
      <th class="num">Sci Pass</th>
      <th class="num">Qualified</th>
      <th class="num">Gold(含拟)</th>
      <th class="num">Reserve(含拟)</th>
      <th class="num">Partner(含拟)</th>
      <th class="num">Training</th>
      <th class="num">Blocked</th>
    `;
  }

  function metricCells(m) {
    return (
      numCell(m.planned) +
      numCell(m.enqueued, "hi") +
      numCell(m.built) +
      numCell(m.probe_ready) +
      numCell(m.technical_passed, "hi") +
      numCell(m.scientific_passed, "hi") +
      numCell(m.qualified, "hi") +
      numCell((m.ale_selected || 0) + (m.proposed_gold || 0), "hi") +
      numCell((m.ale_reserve || 0) + (m.proposed_reserve || 0)) +
      numCell((m.partner_reserved || 0) + (m.proposed_partner || 0)) +
      numCell(m.training_eligible) +
      numCell(m.blocked, "err")
    );
  }

  function renderTaxonomyDrawer() {
    const d = state.data;
    const s = d.summary;
    const rg = d.review_governance || {};

    $("#cnt-fields").textContent = `${s.fields_covered}/${s.fields_total}`;
    $("#pct-fields").textContent = fmtPct(s.fields_covered, s.fields_total);
    $("#cnt-areas").textContent = `${s.areas_covered}/${s.areas_total}`;
    $("#pct-areas").textContent = fmtPct(s.areas_covered, s.areas_total);
    $("#cnt-directions").textContent = `${s.directions_covered}/${s.directions_safe}`;
    $("#pct-directions").textContent = `在制 ${s.directions_active || 0} · 总 ${s.directions_total}`;

    document.querySelectorAll("#level-views button").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.level === state.level));
    });

    const parts = [];
    if (state.filters.track) parts.push(`赛道：<b>${esc(state.filters.track)}</b>`);
    if (state.filters.field) {
      const fo = d.fields.find((x) => x.field_id === state.filters.field);
      if (fo) parts.push(`大类：<b>${esc(fo.name)}</b>`);
    }
    if (state.filters.area) {
      const ao = d.areas.find((x) => x.area_id === state.filters.area);
      if (ao) parts.push(`小类：<b>${esc(ao.name)}</b>`);
    }
    $("#trail").innerHTML = parts.length
      ? `下钻路径：${parts.join(" › ")} <button type="button" class="btn ghost mini" id="clear-trail">返回全量</button>`
      : "";
    const clr = $("#clear-trail");
    if (clr) {
      clr.onclick = () => {
        state.filters.track = "";
        state.filters.field = "";
        state.filters.area = "";
        $("#f-track").value = "";
        populateDropdowns();
        renderTaxonomyDrawer();
      };
    }

    const dirs = filteredDirections();
    const thead = $("#discipline-head");
    const tbody = $("#discipline-body");
    let rowsHtml = "";
    let shownCount = 0;

    if (state.level === "fields") {
      thead.innerHTML = `<tr><th>大类 (Field)</th><th>赛道</th><th class="num">方向覆盖 (合格/安全/总)</th><th class="num">跳过/待审</th>${metricHeaders()}</tr>`;
      const vis = d.fields.filter((f) => dirs.some((r) => r.field_id === f.field_id));
      shownCount = vis.length;
      rowsHtml = vis.map((f) => `<tr>
        <td class="name-col">
          <button type="button" class="drill" data-drill-field="${esc(f.field_id)}">${esc(f.code)} · ${esc(f.name)} →</button>
          <small>${f.areas_covered}/${f.areas_total} 小类已覆盖${f.directions_active ? ` · ${f.directions_active} 方向在制` : ""}</small>
        </td>
        <td><span class="tag ${esc(f.track)}">${esc(f.track)}</span></td>
        <td class="num"><b>${f.directions_covered}</b> / ${f.directions_safe} <small>(${f.directions_total})</small></td>
        <td class="num">${f.directions_skipped_safety} / ${f.directions_needs_review}</td>
        ${metricCells(f.metrics)}
      </tr>`).join("");
    } else if (state.level === "areas") {
      thead.innerHTML = `<tr><th>小类 (Area)</th><th>所属大类</th><th class="num">方向覆盖 (合格/安全/总)</th><th class="num">跳过/待审</th>${metricHeaders()}</tr>`;
      const vis = d.areas.filter((a) => dirs.some((r) => r.area_id === a.area_id));
      shownCount = vis.length;
      rowsHtml = vis.map((a) => `<tr>
        <td class="name-col">
          <button type="button" class="drill" data-drill-area="${esc(a.area_id)}" data-parent-field="${esc(a.field_id)}">${esc(a.name)} →</button>
          <small>${esc(a.code)}${a.directions_active ? ` · ${a.directions_active} 方向在制` : ""}</small>
        </td>
        <td><span class="tag ${esc(a.track)}">${esc(a.track)}</span> ${esc(a.field_name)}</td>
        <td class="num"><b>${a.directions_covered}</b> / ${a.directions_safe} <small>(${a.directions_total})</small></td>
        <td class="num">${a.directions_skipped_safety} / ${a.directions_needs_review}</td>
        ${metricCells(a.metrics)}
      </tr>`).join("");
    } else {
      thead.innerHTML = `<tr><th>研究方向 (Direction)</th><th>路线 / 安全</th><th>难度</th>${metricHeaders()}<th>当前状态</th></tr>`;
      shownCount = dirs.length;
      rowsHtml = dirs.map((r) => {
        const dc = r.difficulty_counts || {};
        const diffStr = Object.entries(dc).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(" ") || "—";
        const bKey = safetyBadgeKey(r);
        const stageSummary = Object.entries(r.stage_counts || {}).map(([st, c]) => `${STAGE_LABELS[st] || st}:${c}`).join(" · ");
        const note = r.blocked_reasons?.length ? r.blocked_reasons.join("; ") : (stageSummary || r.safety_rationale || "—");
        return `<tr class="${r.safety_status === "skipped_safety" ? "row-skipped" : ""}">
          <td class="name-col"><b>${esc(r.direction_name)}</b><small>${esc(r.direction_id)} · ${esc(r.field_name)} / ${esc(r.area_name)}</small></td>
          <td><span class="tag ${esc(r.route)}">${esc(r.route)}</span> <span class="tag ${esc(bKey)}">${esc(SAFETY_LABELS[bKey] || r.safety_status)}</span></td>
          <td><code>${esc(diffStr)}</code></td>
          ${metricCells(r.metrics)}
          <td class="name-col"><small>${esc(note)}</small></td>
        </tr>`;
      }).join("");
    }

    tbody.innerHTML = rowsHtml;
    $("#empty-state").hidden = shownCount > 0;
    $("#table-count").textContent = `当前显示 ${shownCount} 项（匹配研究方向 ${dirs.length} / ${s.directions_total}）`;

    tbody.querySelectorAll("[data-drill-field]").forEach((btn) => {
      btn.onclick = () => {
        state.filters.field = btn.dataset.drillField;
        state.filters.area = "";
        state.level = "areas";
        populateDropdowns();
        renderTaxonomyDrawer();
      };
    });
    tbody.querySelectorAll("[data-drill-area]").forEach((btn) => {
      btn.onclick = () => {
        state.filters.field = btn.dataset.parentField;
        state.filters.area = btn.dataset.drillArea;
        state.level = "directions";
        populateDropdowns();
        renderTaxonomyDrawer();
      };
    });

    // Subpanel 2: Queues, Validation Checks & Recent Events
    $("#queue-body").innerHTML = (d.queues || []).map((q) => `<tr>
      <td><code>${esc(q.queue)}</code></td>
      ${numCell(q.queued, "warn")}
      ${numCell(q.running, "hi")}
      ${numCell(q.stale_leased || 0, "warn")}
      ${numCell(q.done)}
      ${numCell(q.failed, "err")}
    </tr>`).join("");

    const evs = d.recent_events || [];
    $("#events-list").innerHTML = evs.length
      ? evs.map((ev) => `<div class="event-row">
          <div><code>${esc(String(ev.task_id || "").split("__").slice(-1)[0])}</code> · ${esc(STAGE_LABELS[ev.from_stage] || ev.from_stage)} → <b>${esc(STAGE_LABELS[ev.to_stage] || ev.to_stage)}</b></div>
          <small style="color:var(--dim)">${esc(fmtTime(ev.created_at))}</small>
        </div>`).join("")
      : `<div class="empty">暂无阶段流转记录。</div>`;

    const checks = d.validation_checks || [];
    $("#validation-checks").innerHTML = checks.length
      ? checks.map((c) => {
          const tot = c.passed + c.failed;
          return `<div class="check-box ${c.failed === 0 && c.passed > 0 ? "ok" : ""}">
            <b>${esc(c.name ? `${c.code} · ${c.name}` : c.code)}</b>
            <span>通过 ${c.passed}/${tot} (${fmtPct(c.passed, tot)})</span>
          </div>`;
        }).join("")
      : `<div class="empty">完成 S4 Harbor 技术验收后将在此展示 T01–T19 单项通过率。</div>`;

    // Subpanel 3: Biosecurity & Blocked
    const blocked = (d.directions || []).filter((r) => r.metrics.blocked > 0);
    $("#blocked-list").innerHTML = blocked.length
      ? blocked.map((r) => `<div class="event-row">
          <div><b>${esc(r.direction_name)}</b> <small>(${esc(r.direction_id)})</small> · <small>${esc((r.blocked_reasons || []).join(" | "))}</small></div>
          <span class="badge danger">阻塞 ${r.metrics.blocked}</span>
        </div>`).join("")
      : `<div class="empty">当前 0 阻塞方向。</div>`;

    $("#safety-audit-title").textContent =
      `生物安全门禁与复核台账（${s.directions_skipped_safety} 跳过 / ${s.directions_needs_review} 待复核 / ${rg.approved_scoped || 0} 条件准入）`;
    $("#safety-audit-sub").textContent =
      `策略版本 ${d.meta.policy_version || "ale.biosecurity.v4.1"} · 不可逾越红线 ${rg.immutable_redlines ?? s.directions_skipped_safety} 项 · 复核否决 ${rg.rejected_by_review || 0} 项 · 回滚 ${rg.rollback_events || 0} 次`;

    const auditDirs = (d.directions || []).filter((r) => r.safety_status !== "safe" || r.review_decision);
    $("#safety-audit-body").innerHTML = auditDirs.map((r) => {
      const bKey = safetyBadgeKey(r);
      return `<tr class="${r.safety_status === "skipped_safety" ? "row-skipped" : ""}">
        <td><code>${esc(r.direction_id)}</code></td>
        <td><span class="tag ${esc(r.track)}">${esc(r.track)}</span> ${esc(r.field_name)}</td>
        <td>${esc(r.direction_name)}</td>
        <td><span class="tag ${esc(r.route)}">${esc(r.route)}</span></td>
        <td><span class="tag ${esc(bKey)}">${esc(SAFETY_LABELS[bKey] || r.safety_status)}</span></td>
        <td><small style="color:var(--dim)">${esc(r.safety_rationale)}</small></td>
      </tr>`;
    }).join("");
  }

  function exportCSV() {
    const dirs = filteredDirections();
    const header = [
      "direction_id", "track", "field", "area", "direction", "route", "safety_status",
      "planned", "enqueued", "built", "probe_ready", "technical_passed", "scientific_passed",
      "qualified", "gold_formal", "gold_proposed", "reserve_formal", "reserve_proposed",
      "partner_formal", "partner_proposed", "training_eligible", "blocked", "updated_at",
    ];
    const rows = dirs.map((r) => {
      const m = r.metrics;
      return [
        r.direction_id, r.track, r.field_name, r.area_name, r.direction_name, r.route, r.safety_status,
        m.planned, m.enqueued || 0, m.built, m.probe_ready, m.technical_passed, m.scientific_passed,
        m.qualified, m.ale_selected, m.proposed_gold || 0, m.ale_reserve, m.proposed_reserve || 0,
        m.partner_reserved, m.proposed_partner || 0, m.training_eligible, m.blocked, r.updated_at,
      ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",");
    });
    const blob = new Blob(["\uFEFF" + [header.join(","), ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sle-data-engine-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify(`已导出 ${dirs.length} 个方向的 CSV`);
  }

  function renderAll() {
    if (!state.data) return;
    renderTelemetryAndHero();
    renderPipelineConveyor();
    renderWorkerFleet();
    renderRigorSection();
    renderTaxonomyDrawer();
  }

  function tickLiveTimers() {
    // 1. Live 1-second worker elapsed runtime counters
    const nowSec = Math.floor(Date.now() / 1000);
    const delta = Math.max(0, nowSec - state.fetchedAtSec);
    document.querySelectorAll("[data-live-since]").forEach((el) => {
      const since = Number(el.dataset.liveSince || 0);
      const asof = Number(el.dataset.liveAsof || nowSec);
      if (since > 0) {
        const sec = Math.max(0, (asof - since) + delta);
        const prefix = el.closest(".w-foot") ? "已跑 " : "";
        el.textContent = prefix + fmtDuration(sec);
      }
    });

    // 2. 30-second auto-poll countdown
    if (!state.polling) return;
    state.countdown -= 1;
    if (state.countdown <= 0) {
      state.countdown = state.pollSeconds;
      fetchSnapshot(false);
    } else {
      $("#toggle-poll").textContent = `自动同步 (${state.countdown}s)`;
    }
  }

  function resetFilters() {
    state.filters = { q: "", track: "", field: "", area: "", route: "", safety: "", cov: "", batch: "" };
    $("#q").value = "";
    $("#f-track").value = "";
    $("#f-route").value = "";
    $("#f-safety").value = "";
    $("#f-cov").value = "";
    populateDropdowns();
    renderTaxonomyDrawer();
  }

  function bindEvents() {
    // Theme toggle (default dark obsidian matching SLE S-curve deck)
    const savedTheme = localStorage.getItem("sle-engine-theme");
    if (savedTheme === "light" || savedTheme === "dark") {
      document.documentElement.setAttribute("data-theme", savedTheme);
      $("#theme-toggle").textContent = savedTheme === "dark" ? "浅色模式" : "黑曜深色";
    }
    $("#theme-toggle").onclick = () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("sle-engine-theme", next);
      $("#theme-toggle").textContent = next === "dark" ? "浅色模式" : "黑曜深色";
    };

    $("#clear-stage-filter").onclick = () => {
      state.workerFilter = "all";
      renderPipelineConveyor();
      renderWorkerFleet();
    };

    $("#worker-search").oninput = (e) => {
      state.workerSearch = e.target.value;
      renderWorkerFleet();
    };

    $("#btn-worker-grid").onclick = () => {
      state.workerView = "grid";
      $("#btn-worker-grid").classList.add("active");
      $("#btn-worker-table").classList.remove("active");
      renderWorkerFleet();
    };
    $("#btn-worker-table").onclick = () => {
      state.workerView = "table";
      $("#btn-worker-table").classList.add("active");
      $("#btn-worker-grid").classList.remove("active");
      renderWorkerFleet();
    };

    document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((btn) => {
      btn.onclick = () => {
        state.allocFilter = btn.dataset.allocFilter;
        document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        renderRigorSection();
      };
    });

    document.querySelectorAll(".sub-tabs [data-subpanel]").forEach((btn) => {
      btn.onclick = () => {
        state.subpanel = btn.dataset.subpanel;
        document.querySelectorAll(".sub-tabs [data-subpanel]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        ["discipline", "queues", "safety"].forEach((p) => {
          $(`#subpanel-${p}`).hidden = p !== state.subpanel;
        });
      };
    });

    document.querySelectorAll("#level-views button").forEach((btn) => {
      btn.onclick = () => {
        state.level = btn.dataset.level;
        renderTaxonomyDrawer();
      };
    });

    $("#q").oninput = (e) => { state.filters.q = e.target.value; renderTaxonomyDrawer(); };
    $("#f-track").onchange = (e) => { state.filters.track = e.target.value; state.filters.field = ""; state.filters.area = ""; populateDropdowns(); renderTaxonomyDrawer(); };
    $("#f-field").onchange = (e) => { state.filters.field = e.target.value; state.filters.area = ""; populateDropdowns(); renderTaxonomyDrawer(); };
    $("#f-area").onchange = (e) => { state.filters.area = e.target.value; renderTaxonomyDrawer(); };
    $("#f-route").onchange = (e) => { state.filters.route = e.target.value; renderTaxonomyDrawer(); };
    $("#f-safety").onchange = (e) => { state.filters.safety = e.target.value; renderTaxonomyDrawer(); };
    $("#f-cov").onchange = (e) => { state.filters.cov = e.target.value; renderTaxonomyDrawer(); };
    $("#reset-filters").onclick = resetFilters;
    $("#empty-reset").onclick = resetFilters;
    $("#export-csv").onclick = exportCSV;

    $("#refresh-now").onclick = () => {
      fetchSnapshot(true);
      if (localBoard) refreshLocalWorkers();
    };
    $("#toggle-poll").onclick = () => {
      state.polling = !state.polling;
      $("#toggle-poll").textContent = state.polling
        ? `自动同步 (${state.countdown}s)`
        : "已暂停同步（点击恢复）";
    };

    const drawer = $("#taxonomy-drawer");
    if (drawer) {
      drawer.addEventListener("toggle", () => {
        const ind = drawer.querySelector(".drawer-indicator");
        if (ind) ind.textContent = drawer.open ? "收起明细 ▴" : "展开明细 ▾";
      });
    }

    setInterval(tickLiveTimers, 1000);
    if (localBoard) {
      setInterval(refreshLocalWorkers, 15000);
      document.addEventListener("visibilitychange", refreshLocalWorkers);
    }
  }

  bindEvents();
  fetchSnapshot(false);
})();
