(() => {
  "use strict";

  const DATA_URL = "data/progress.json";
  const STAGE_LABELS = {
    S0_SCHEDULED: "S0 排产调度",
    S1_SCOUT: "S1 题源检索",
    S2_CARD_DESIGN: "S2 题卡设计",
    S3_DIVERSITY_REVIEW: "S3 多样性审核",
    S4_TASK_ARCHITECT: "S4 RealTwin 重铸",
    S5_PREFLIGHT: "S5 防 SLE 预检",
    S7_TECHNICAL_VALIDATION: "S7 Harbor 技术验收",
    S7B_CHEAT_PROBE: "S7b 反捷径盲测",
    S6_DIFFICULTY_PROBE: "S6 分层三模型探针",
    S8_SCIENTIFIC_REVIEW: "S8a/S8 学者与规则终审",
    S9_ALLOCATION: "S9 签核/训练分流",
    S10_COVERAGE_COMPLETE: "S10 完结归档",
    GPU_PENDING: "GPU 队列待接",
    SKIPPED_SAFETY: "生物安全跳过",
    TOO_EASY_HARDENING: "过易自适应加难",
    REPAIR_PENDING: "自动退修中",
    FAILED_TECHNICAL: "技术失败",
    BLOCKED: "已阻塞",
    REJECTED: "已淘汰",
  };
  const ALLOC_LABELS = {
    PENDING_EXPERT_SIGNOFF: "待专家签核 (Signoff)",
    ALE_GOLD: "ALE Gold",
    ALE_RESERVE: "ALE Reserve",
    PARTNER_BENCHMARK: "兄弟 Benchmark",
    TRAINING: "训练分流 (D1)",
    REPAIR: "退修池",
    REJECTED: "隔离/淘汰",
  };
  const DIFF_LABELS = {
    D4: "D4 · 0/3 解出",
    D3: "D3 · 1/3 解出",
    D2: "D2 · 2/3 解出",
    D1: "D1 · T1 解出 (转训练)",
    Unknown: "Unknown · 含超时待复核 (≠D4)",
  };
  const SAFETY_LABELS = {
    safe: "可生产",
    approved_scoped: "条件准入 Safe",
    skipped_safety: "生物安全跳过",
    needs_review: "待复核暂缓",
  };

  const state = {
    data: null,
    panel: "discipline",
    level: "fields",
    allocFilter: "all",
    filters: { q: "", track: "", field: "", area: "", route: "", safety: "", cov: "", batch: "" },
    polling: true,
    pollSeconds: 30,
    countdown: 30,
    timerId: null,
  };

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

  function fmtCost(v) {
    return `$${Number(v || 0).toFixed(2)}`;
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { hour12: false });
  }

  function numCell(v, kind = "") {
    const n = Number(v || 0);
    if (kind === "cost") {
      return `<td class="num ${n > 0 ? "" : "num-zero"}">${fmtCost(n)}</td>`;
    }
    if (n === 0) return `<td class="num num-zero">0</td>`;
    const cls = kind === "hi" ? "num-hi" : kind === "warn" ? "num-warn" : kind === "err" ? "num-err" : "";
    return `<td class="num ${cls}">${n}</td>`;
  }

  function notify(msg) {
    const el = $("#notice");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, 2600);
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
      state.pollSeconds = Math.max(10, Number(json?.meta?.refresh_hint_s || 30));
      state.countdown = state.pollSeconds;
      populateDropdowns();
      renderAll();
      if (manual) notify("已刷新最新进度快照");
    } catch (err) {
      $("#live-dot").className = "dot err";
      $("#live-label").textContent = `加载失败：${err.message}`;
    }
  }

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

  function renderHeaderStatus() {
    const d = state.data;
    const s = d.summary;
    const m = d.meta;
    const staleLeased = Number(s.stale_leased_jobs || 0);
    const age = Date.now() - Date.parse(m.generated_at);
    const stale = !Number.isFinite(age) || age > 25 * 60000;
    const live = !stale && s.active_workers > 0 && s.running_jobs > 0;
    $("#live-dot").className = "dot " + (stale ? "err" : live ? "live" : "idle");
    $("#live-label").textContent = stale ? "快照已过期，以下为历史状态"
      : staleLeased > 0 ? "存在待回收任务"
      : live ? "合成运行中"
      : s.active_workers > 0 ? "Worker 待命"
      : s.queued_jobs > 0 ? "有任务排队，暂无在线 Worker" : "当前无运行任务";

    const batchCount = Number(m.batches_count || 0);
    const latestBatch = m.batch?.batch_id || "—";
    $("#batch-meta").textContent = batchCount > 1
      ? `累计 ${batchCount} 批次 · 最新：${latestBatch}`
      : `批次：${latestBatch} (${m.batch?.status || "—"})`;
    $("#updated-at").textContent = `快照：${fmtTime(m.generated_at)}`;

    $("#worker-badge").textContent = `活跃 Worker：${s.active_workers}${s.stale_workers ? ` / 离线 ${s.stale_workers}` : ""}`;
    $("#worker-badge").className = `pill ${s.active_workers > 0 ? "ok" : (s.stale_workers > 0 ? "warn" : "muted")}`;

    const qParts = [`${s.running_jobs} 运行`, `${s.queued_jobs} 排队`];
    if (staleLeased > 0) qParts.push(`${staleLeased} 待回收`);
    if (s.failed_jobs > 0) qParts.push(`${s.failed_jobs} 失败`);
    $("#queue-badge").textContent = `作业：${qParts.join(" / ")}`;
    $("#queue-badge").className = `pill ${s.failed_jobs > 0 ? "danger" : (s.running_jobs > 0 ? "ok" : (staleLeased > 0 ? "warn" : "muted"))}`;
    $("#privacy-note").textContent = m.privacy_notice || "";
  }

  function renderHero() {
    const d = state.data;
    const s = d.summary;
    const m = s.metrics;
    const rg = d.review_governance || {};
    const enqueued = Number(m.enqueued || 0);
    const activeDirs = Number(s.directions_active || 0);

    const bm = d.meta.batch;
    const kickerMode = !bm ? "ALE 247 REALTWIN SCALE-UP PRODUCTION"
      : (bm.synthesizer_mode === "newgen" ? `ALE 247 · REALTWIN NEWGEN (Dual-World Twin + Anti-SLE Gate) · ${bm.batch_id}`
        : (bm.synthesizer_mode === "source_reuse" ? `ALE 247 · REAL-SOURCE REUSE · ${bm.batch_id}`
          : "ALE V4 FULL-SCALE PRODUCTION"));
    $("#kicker").textContent = `${kickerMode} · ${d.meta.policy_version || d.meta.taxonomy_version}`;
    $("#hero-summary").innerHTML =
      `共规划 <strong>${s.directions_total}</strong> 个研究方向（<strong>${s.fields_total}</strong> 大类 / <strong>${s.areas_total}</strong> 小类），` +
      `安全可生产 <strong>${s.directions_safe}</strong> 个方向（含条件准入 <strong>${rg.approved_scoped || 0}</strong> 个，${s.routes_mode === "source_reuse" ? `真实题源入队 <strong>${m.planned}</strong> 题（C 空白冻结 ${s.routes.C} · P 待补 ${s.routes.P}）` : `首轮总预算 <strong>${m.planned}</strong> 题`}）。` +
      `当前已排产入队 <strong>${enqueued}</strong> 题（涉及 <strong>${activeDirs}</strong> 个方向），` +
      `已产出最终合格题 <strong>${m.qualified}</strong> 道，覆盖 <strong>${s.fields_covered}/${s.fields_total}</strong> 大类、` +
      `<strong>${s.areas_covered}/${s.areas_total}</strong> 小类、<strong>${s.directions_covered}/${s.directions_safe}</strong> 安全方向。`;

    $("#safety-pills").innerHTML = [
      `<span class="pill ok">可生产 Safe：${s.directions_safe}${rg.approved_scoped ? `（含条件准入 ${rg.approved_scoped}）` : ""}</span>`,
      `<span class="pill danger">生物安全跳过：${s.directions_skipped_safety}${rg.rejected_by_review ? `（${rg.immutable_redlines} 红线 + ${rg.rejected_by_review} 复核否决）` : ""}</span>`,
      `<span class="pill warn">待复核暂缓：${s.directions_needs_review}</span>`,
      `<span class="pill muted">${s.routes_mode === "source_reuse" ? "复用对齐" : "路线"} A:${s.routes.A} · B:${s.routes.B} · P:${s.routes.P} · C:${s.routes.C} · R:${s.routes.R}</span>`,
    ].join("");

    const batches = d.batches || [];
    const bStrip = $("#batches-strip");
    if (batches.length > 0) {
      bStrip.hidden = false;
      bStrip.innerHTML = `<span class="b-title">批次动态：</span>` + batches.map((b) => {
        const active = state.filters.batch === b.batch_id;
        const modeTag = b.probe_mode === "tiered_3" ? "Tiered 3-Model" : (b.probe_mode === "matrix_3" ? "3-Model 矩阵" : (b.probe_mode === "matrix_2" ? "2-Model 矩阵（Codex 待补）" : "Codex 探针"));
        const isArchived = b.status === "archived_legacy_synthetic" || b.status === "archived_sle_clone_audit";
        const archTag = b.status === "archived_sle_clone_audit" ? "已归档·SLE克隆审计 · " : (b.status === "archived_legacy_synthetic" ? "已归档·纯合成 · " : "正式活跃 · ");
        const synthName = b.synthesizer_mode === "newgen" ? "RealTwin 全新造题" : (b.synthesizer_mode === "source_reuse" ? "真实题源复用" : (b.synthesizer_mode === "agent" ? "Agent 合成" : "模板合成"));
        const synthTag = archTag + synthName;
        return `<button type="button" class="batch-chip ${active ? "active" : ""}" style="${isArchived ? "opacity:0.65;border-style:dashed;" : ""}" data-batch-filter="${esc(b.batch_id)}" title="点击筛选该批次涉及的研究方向">
          <b>${esc(b.batch_id)}</b>
          <span>${esc(modeTag)} · ${esc(synthTag)}</span>
          <span>入队 ${b.enqueued} · 合格 ${b.qualified} · 运行 ${b.running_jobs}</span>
        </button>`;
      }).join("") + (state.filters.batch ? `<button type="button" class="plain mini" id="clear-batch-filter">查看全部活跃批次</button>` : "");

      bStrip.querySelectorAll("[data-batch-filter]").forEach((btn) => {
        btn.onclick = () => {
          const bid = btn.dataset.batchFilter;
          state.filters.batch = state.filters.batch === bid ? "" : bid;
          state.level = "directions";
          renderAll();
        };
      });
      const clrB = $("#clear-batch-filter");
      if (clrB) {
        clrB.onclick = () => {
          state.filters.batch = "";
          renderAll();
        };
      }
    } else {
      bStrip.hidden = true;
    }

    $("#track-bars").innerHTML = d.tracks.map((tr) => {
      const pct = tr.directions_safe ? (tr.directions_covered / tr.directions_safe) * 100 : 0;
      const actSub = tr.directions_active ? ` · 在制 ${tr.directions_active}` : "";
      return `<button type="button" class="track-row" data-track-jump="${esc(tr.track)}">
        <b>${esc(tr.track)}</b>
        <span class="bar ${tr.track === "Biology" ? "bio" : ""}"><i style="width:${pct.toFixed(1)}%"></i></span>
        <strong>${tr.directions_covered} <small>/ ${tr.directions_safe} (${pct.toFixed(1)}%${actSub})</small></strong>
      </button>`;
    }).join("");

    document.querySelectorAll("[data-track-jump]").forEach((btn) => {
      btn.onclick = () => {
        state.filters.track = btn.dataset.trackJump;
        state.filters.field = "";
        state.filters.area = "";
        $("#f-track").value = state.filters.track;
        populateDropdowns();
        renderDiscipline();
      };
    });
  }

  function renderKPIs() {
    const m = state.data.summary.metrics;
    const s = state.data.summary;
    const enq = Number(m.enqueued || 0);
    const pGold = Number(m.proposed_gold || 0);
    const pRes = Number(m.proposed_reserve || 0);
    const pPart = Number(m.proposed_partner || 0);
    const pTri = Number(m.proposed_triage || 0);
    const fmtSplitVal = (formal, prop) => {
      const f = Number(formal || 0), p = Number(prop || 0);
      return (f === 0 && (m.pending_signoff || 0) > 0) ? `${f} (拟 ${p})` : (p > 0 ? `${f} (+拟 ${p})` : f);
    };
    const signoffSub = `拟 Gold ${pGold} · Reserve ${pRes} · Partner ${pPart}` + (pTri > 0 ? ` · 待定 ${pTri}` : "");
    const items = [
      ["Planned 规划入队", m.planned, s.routes_mode === "source_reuse" ? `A:${s.routes.A} · B:${s.routes.B} 真实池（C:${s.routes.C} 冻结）` : `安全方向 ${s.directions_safe} × 5`, ""],
      ["Enqueued 已排产入队", enq, s.directions_active_with_secondary && s.directions_active_with_secondary > (s.directions_active || 0) ? `主 ${s.directions_active || 0} · 主+副覆盖 ${s.directions_active_with_secondary} 方向` : `涉及 ${s.directions_active || 0} 个研究方向`, enq > 0 ? "accent" : ""],
      ["Designed 已设计题卡", m.designed, enq ? `占已入队 ${fmtPct(m.designed, enq)}` : fmtPct(m.designed, m.planned), ""],
      ["Built 已构建题包", m.built, enq ? `占已入队 ${fmtPct(m.built, enq)}` : fmtPct(m.built, m.planned), ""],
      ["累计进入探针", m.probe_ready, "当前活跃批 · 按题去重", ""],
      ["全量批 · 等待探针", "—", "只计排队中的作业", "accent", "probe-wait"],
      ["全量批 · 探针运行中", "—", "当前占用 / 目标槽位", "accent", "probe-run"],
      ["Probe Passed 难度达标", m.probe_passed, "通过 S6 前沿探针", "accent"],
      ["Too Easy 过易待加难", m.too_easy, `累计加难 ${s.hardening_rounds_total} 轮`, m.too_easy ? "warn" : ""],
      ["Technical Passed 技术通过", m.technical_passed, "通过 S7 Harbor T01–T19", "accent"],
      ["Scientific Passed 科学通过", m.scientific_passed, "通过 S8a 学者 + S8 终审", "accent"],
      ["Qualified 达标完结", m.qualified, `覆盖 ${s.directions_covered} 安全方向`, "accent"],
      ["Pending Signoff 待专家签核", m.pending_signoff ?? 0, signoffSub, "accent"],
      ["ALE Gold 主榜 (正式/拟)", fmtSplitVal(m.ale_selected, pGold), "每方向前 2 道 D4/D3（签核转正）", pGold > 0 || m.ale_selected > 0 ? "accent" : ""],
      ["ALE Reserve 储备 (正式/拟)", fmtSplitVal(m.ale_reserve, pRes), "同方向第 3+ 道 D4/D3 溢出池", pRes > 0 || m.ale_reserve > 0 ? "accent" : ""],
      ["Partner Reserved 兄弟榜 (正式/拟)", fmtSplitVal(m.partner_reserved, pPart), "D2 (2/3 解出) 签核分流池", pPart > 0 || m.partner_reserved > 0 ? "accent" : ""],
      ["Training Eligible 训练分流", m.training_eligible, "D1 + S8a 学者卷宗完备", ""],
      ["Claude 实测费用 (USD)", (!s.cost_reported && m.probe_ready > 0) ? "未上报" : `$${Number(m.cost_usd || 0).toFixed(4)}`, "Codex / Gemini 网关：未上报", ""],
      ["Blocked / 挂起", m.blocked, `Hard-Gate ${m.blocked_hard_gate || 0} · GPU 待接 ${m.gpu_pending || 0} · 退修 ${s.repair_rounds_total} 轮`, m.blocked ? "danger" : ""],
    ];
    $("#kpi-grid").innerHTML = items.map(([label, val, sub, cls, key]) =>
      `<div class="kpi ${cls}" data-probe="${key||''}">
        <span class="k-label">${esc(label)}</span>
        <span class="k-val">${esc(val)}</span>
        <span class="k-sub">${esc(sub)}</span>
      </div>`
    ).join("");
  }

  function renderAnalytics() {
    const d = state.data;
    const maxFunnel = Math.max(1, ...d.funnel.map((x) => x.count));
    $("#funnel-chart").innerHTML = d.funnel.map((x) => {
      const w = (x.count / maxFunnel) * 100;
      const cls = x.stage === "BLOCKED" || x.stage === "REJECTED" || x.stage === "FAILED_TECHNICAL"
        ? "danger"
        : (x.kind === "control" ? "control" : "");
      return `<div class="bar-item ${cls}">
        <span class="b-name" title="${esc(x.stage)}">${esc(STAGE_LABELS[x.stage] || x.stage)}</span>
        <span class="b-track"><span class="b-fill" style="width:${w.toFixed(1)}%"></span></span>
        <span class="b-num">${x.count}</span>
      </div>`;
    }).join("");

    const diffEntries = Object.entries(d.difficulty);
    const maxDiff = Math.max(1, ...diffEntries.map(([, v]) => v));
    $("#difficulty-chart").innerHTML = diffEntries.map(([k, v]) => {
      const cls = k === "D1" ? "control" : (k === "Unknown" ? "bio" : "");
      return `<div class="bar-item ${cls}">
        <span class="b-name">${esc(DIFF_LABELS[k] || k)}</span>
        <span class="b-track"><span class="b-fill" style="width:${((v / maxDiff) * 100).toFixed(1)}%"></span></span>
        <span class="b-num">${v}</span>
      </div>`;
    }).join("");

    const allocEntries = Object.entries(d.allocations);
    const maxAlloc = Math.max(1, ...allocEntries.map(([, v]) => v));
    $("#allocation-chart").innerHTML = allocEntries.map(([k, v]) => {
      const cls = k === "REJECTED" ? "danger" : (k === "REPAIR" ? "control" : (k === "PARTNER_BENCHMARK" ? "bio" : ""));
      return `<div class="bar-item ${cls}">
        <span class="b-name">${esc(ALLOC_LABELS[k] || k)}</span>
        <span class="b-track"><span class="b-fill" style="width:${((v / maxAlloc) * 100).toFixed(1)}%"></span></span>
        <span class="b-num">${v}</span>
      </div>`;
    }).join("");

    const ps = d.realtwin?.pre_signoff_preview;
    const psEl = $("#pre-signoff-strip");
    if (psEl) {
      if (ps && ps.total_pending_signoff >= 0) {
        const pills = [
          `<span class="pill ok">预分流 · 拟 Gold <b>${ps.proposed_ale_gold || 0}</b></span>`,
          `<span class="pill ${ps.proposed_ale_reserve > 0 ? "ok" : "muted"}">拟 Reserve <b>${ps.proposed_ale_reserve || 0}</b></span>`,
          `<span class="pill ${ps.proposed_partner_benchmark > 0 ? "ok" : "muted"}">拟 Partner <b>${ps.proposed_partner_benchmark || 0}</b></span>`,
        ];
        if ((ps.proposed_expert_triage || 0) > 0) {
          pills.push(`<span class="pill warn">超时 0/3 待专家定级 <b>${ps.proposed_expert_triage}</b></span>`);
        }
        psEl.innerHTML = pills.join("");
      } else {
        psEl.innerHTML = "";
      }
    }

    const pm = d.probe_matrix;
    const pStrip = $("#probe-matrix-strip");
    if (pm && Array.isArray(pm.families)) {
      pStrip.innerHTML =
        `<div class="pm-head"><b>S6 御三家分层探针实测回执（全程禁联网隔离）</b><span>Tiered 3-Model 裁决 ${pm.tiered_3_decisions || 0} 次 · 3-Model 矩阵 ${pm.matrix_3_decisions || 0} 次 · 2-Model ${pm.matrix_2_decisions || 0} 次</span></div>` +
        `<div class="pm-grid">` +
        pm.families.map((f) => {
          const rateStr = f.completed > 0 ? `${f.solved}/${f.completed} 满分 (${(Number(f.solve_rate || 0) * 100).toFixed(1)}%)` : "待运行";
          const toPct = f.runs > 0 && f.timeout_rate != null ? ` (${(Number(f.timeout_rate) * 100).toFixed(1)}%)` : "";
          const toStr = f.solve_timeouts ? ` · 超时 ${f.solve_timeouts} 次${toPct}` : " · 0 超时";
          const rwStr = f.mean_reward != null ? `均分 ${Number(f.mean_reward).toFixed(3)}` : "均分 —";
          const wStr = (f.mean_w0 != null && f.mean_w1 != null) ? ` · w0=${Number(f.mean_w0).toFixed(3)} / w1=${Number(f.mean_w1).toFixed(3)}` : "";
          const durStr = f.avg_duration_s > 0 ? `均耗时 ${f.avg_duration_s}s` : "";
          const costStr = typeof f.cost_usd_display === "number" ? `$${f.cost_usd_display.toFixed(4)}` : (f.cost_usd_display || "未上报");
          return `<div class="pm-card">
            <b>${esc(f.label)}</b>
            <span>实测 ${f.runs} 次 · ${esc(rateStr)}${esc(toStr)}</span>
            <span>${esc(rwStr)}${esc(wStr)}</span>
            <span>${esc(durStr ? durStr + " · " : "")}费用：<b>${esc(costStr)}</b></span>
          </div>`;
        }).join("") +
        `</div>`;
    } else {
      pStrip.innerHTML = "";
    }

    const s = d.summary;
    const rg = d.review_governance || {};
    $("#loop-counters").innerHTML =
      `<span>自动加难累计 <b>${s.hardening_rounds_total}</b> 轮</span>` +
      `<span>自动退修累计 <b>${s.repair_rounds_total}</b> 轮</span>` +
      `<span>探针/技术重试 <b>${s.technical_retries_total}</b> 次</span>` +
      `<span>安全条件准入 <b>${rg.approved_scoped || 0}</b> 项 / 回滚 <b>${rg.rollback_events || 0}</b> 次</span>`;
  }

  function filteredDirections() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    return state.data.directions.filter((r) => {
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
      if (f.cov === "in_progress" && ((r.metrics.enqueued || 0) + r.metrics.designed + r.metrics.built) <= 0) return false;
      if (q) {
        const hay = `${r.direction_id} ${r.direction_name} ${r.field_name} ${r.area_name} ${r.route} ${r.safety_status} ${r.review_decision || ""} ${(r.batches || []).join(" ")} ${(r.blocked_reasons || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderTrail() {
    const parts = [];
    if (state.filters.batch) parts.push(`批次：<b>${esc(state.filters.batch)}</b>`);
    if (state.filters.track) parts.push(`赛道：<b>${esc(state.filters.track)}</b>`);
    if (state.filters.field) {
      const fo = state.data.fields.find((x) => x.field_id === state.filters.field);
      if (fo) parts.push(`大类：<b>${esc(fo.name)}</b>`);
    }
    if (state.filters.area) {
      const ao = state.data.areas.find((x) => x.area_id === state.filters.area);
      if (ao) parts.push(`小类：<b>${esc(ao.name)}</b>`);
    }
    $("#trail").innerHTML = parts.length
      ? `当前路径：${parts.join(" › ")} <button type="button" class="plain" id="clear-trail">返回全量</button>`
      : "";
    const clr = $("#clear-trail");
    if (clr) {
      clr.onclick = () => {
        state.filters.batch = "";
        state.filters.track = "";
        state.filters.field = "";
        state.filters.area = "";
        $("#f-track").value = "";
        populateDropdowns();
        renderAll();
      };
    }
  }

  function metricHeaders() {
    return `
      <th class="num">Planned</th>
      <th class="num">Enqueued</th>
      <th class="num">Designed</th>
      <th class="num">Built</th>
      <th class="num">累计进入探针</th>
      <th class="num">Probe Pass</th>
      <th class="num">Too Easy</th>
      <th class="num">Tech Pass</th>
      <th class="num">Sci Pass</th>
      <th class="num">Qualified</th>
      <th class="num">ALE</th>
      <th class="num">Reserve</th>
      <th class="num">Partner</th>
      <th class="num">Training</th>
      <th class="num">Cost</th>
      <th class="num">Blocked</th>
    `;
  }

  function metricCells(m) {
    return (
      numCell(m.planned) +
      numCell(m.enqueued, "hi") +
      numCell(m.designed) +
      numCell(m.built) +
      numCell(m.probe_ready) +
      numCell(m.probe_passed, "hi") +
      numCell(m.too_easy, "warn") +
      numCell(m.technical_passed, "hi") +
      numCell(m.scientific_passed, "hi") +
      numCell(m.qualified, "hi") +
      numCell((m.ale_selected || 0) + (m.proposed_gold || 0), "hi") +
      numCell((m.ale_reserve || 0) + (m.proposed_reserve || 0)) +
      numCell((m.partner_reserved || 0) + (m.proposed_partner || 0)) +
      numCell(m.training_eligible) +
      numCell(m.cost_usd, "cost") +
      numCell(m.blocked, "err")
    );
  }

  function renderDiscipline() {
    const d = state.data;
    const s = d.summary;
    $("#cnt-fields").textContent = `${s.fields_covered} / ${s.fields_total}`;
    $("#pct-fields").textContent = fmtPct(s.fields_covered, s.fields_total);
    $("#cnt-areas").textContent = `${s.areas_covered} / ${s.areas_total}`;
    $("#pct-areas").textContent = fmtPct(s.areas_covered, s.areas_total);
    $("#cnt-directions").textContent = `${s.directions_covered} / ${s.directions_safe}`;
    $("#pct-directions").textContent = `在制 ${s.directions_active || 0} · 总 ${s.directions_total}`;

    document.querySelectorAll("#level-views button").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.level === state.level));
    });

    renderTrail();
    const dirs = filteredDirections();
    const dirSet = new Set(dirs.map((x) => x.direction_id));

    const thead = $("#discipline-head");
    const tbody = $("#discipline-body");
    let rowsHtml = "";
    let shownCount = 0;

    if (state.level === "fields") {
      thead.innerHTML = `<tr><th>大类 (Field)</th><th>赛道</th><th class="num">方向覆盖 (合格/安全/总)</th><th class="num">跳过/待审</th>${metricHeaders()}</tr>`;
      const visibleFields = d.fields.filter((f) =>
        dirs.some((r) => r.field_id === f.field_id)
      );
      shownCount = visibleFields.length;
      rowsHtml = visibleFields.map((f) => `<tr>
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
      const visibleAreas = d.areas.filter((a) =>
        dirs.some((r) => r.area_id === a.area_id)
      );
      shownCount = visibleAreas.length;
      rowsHtml = visibleAreas.map((a) => `<tr>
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
      thead.innerHTML = `<tr><th>研究方向 (Direction)</th><th>路线 / 安全</th><th>难度分布</th>${metricHeaders()}<th>阶段 / 备注</th></tr>`;
      shownCount = dirs.length;
      rowsHtml = dirs.map((r) => {
        const dc = r.difficulty_counts || {};
        const diffStr = Object.entries(dc).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(" ") || "—";
        const rowCls = r.safety_status === "skipped_safety" ? "row-skipped" : (r.safety_status === "needs_review" ? "row-review" : "");
        const stageSummary = Object.entries(r.stage_counts || {}).map(([st, c]) => `${STAGE_LABELS[st] || st}:${c}`).join(" · ");
        const note = r.blocked_reasons?.length
          ? r.blocked_reasons.join("; ")
          : (stageSummary || (r.safety_status !== "safe" || r.review_decision ? r.safety_rationale : (r.direction_status || "—")));
        const bKey = safetyBadgeKey(r);
        return `<tr class="${rowCls}">
          <td class="name-col">
            <b>${esc(r.direction_name)}</b>
            <small>${esc(r.direction_id)} · ${esc(r.field_name)} / ${esc(r.area_name)}</small>
          </td>
          <td>
            <span class="tag ${esc(r.route)}">${esc(r.route)}</span>
            <span class="tag ${esc(bKey)}">${esc(SAFETY_LABELS[bKey] || r.safety_status)}</span>
          </td>
          <td><code>${esc(diffStr)}</code></td>
          ${metricCells(r.metrics)}
          <td class="name-col"><small>${esc(note)}</small></td>
        </tr>`;
      }).join("");
    }

    tbody.innerHTML = rowsHtml;
    $("#empty-state").hidden = shownCount > 0;
    $("#table-count").textContent =
      `当前显示 ${shownCount} 条${state.level === "fields" ? "大类" : state.level === "areas" ? "小类" : "研究方向"}（匹配方向 ${dirSet.size} / ${s.directions_total}）`;

    tbody.querySelectorAll("[data-drill-field]").forEach((btn) => {
      btn.onclick = () => {
        state.filters.field = btn.dataset.drillField;
        state.filters.area = "";
        state.level = "areas";
        populateDropdowns();
        renderDiscipline();
      };
    });
    tbody.querySelectorAll("[data-drill-area]").forEach((btn) => {
      btn.onclick = () => {
        state.filters.field = btn.dataset.parentField;
        state.filters.area = btn.dataset.drillArea;
        state.level = "directions";
        populateDropdowns();
        renderDiscipline();
      };
    });
  }

  const workerCSS=document.createElement("style");
  workerCSS.textContent=`
    .two-col>.card,.split-sub>*,.analytics-grid>.card,.bar-list,.intro>*,.comparison,.track-row>*{min-width:0}
    .b-fill,.track-fill{display:block;max-width:100%}
    .tag-cloud .pill{white-space:normal;overflow-wrap:anywhere}
    #workers small{color:var(--dim)}
    #workers td{font-variant-numeric:tabular-nums}
    #workers td:nth-child(1){color:var(--green-dark)}
    @media(max-width:760px){
      #workers{scroll-margin-top:12px!important;padding:12px}
      #workers .table-scroll{border:0}
      #workers table,#workers tbody{display:block}
      #workers thead{display:none}
      #workers tr{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;border:1px solid var(--line);border-radius:9px;margin-bottom:8px;padding:10px}
      #workers td{padding:0;border:0;white-space:normal;font-size:12px;overflow-wrap:anywhere}
      #workers td:first-child{grid-column:1/3;font-size:14px}
      #workers td:nth-child(2){text-align:right}
      #workers td:nth-child(3),#workers td:nth-child(4){grid-column:1/-1}
      #workers td:nth-child(3) br{display:none}
      #workers td:nth-child(3) small{margin-left:6px}
      #workers td:nth-child(n+5){border-top:1px solid var(--line);padding-top:5px}
      #workers td:nth-child(n+5):before{display:block;font-size:11px;color:var(--dim)}
      #workers td:nth-child(5):before{content:"已运行"}
      #workers td:nth-child(6):before{content:"心跳间隔"}
      #workers td:nth-child(7):before{content:"完成作业"}
    }`;
  document.head.append(workerCSS);
  const localBoard = location.hostname === "localhost" && location.port === "18747";
  let board = null, pending = false;
  const workerBox = $("#worker-body").closest("article");
  const tagsBox = $("#cap-tags").closest("article");
  tagsBox.parentElement.replaceWith(tagsBox);
  tagsBox.style.marginTop = "16px";
  workerBox.id = "workers";
  workerBox.style.cssText = "margin-bottom:16px;scroll-margin-top:100px";
  $("#panel-capability").prepend(workerBox);
  workerBox.querySelector("h2").textContent = "全量生产 · Worker 状态";
  workerBox.querySelector("small").id = "worker-time";
  workerBox.querySelector("thead tr").innerHTML = "<th>Worker</th><th>状态</th><th>当前阶段 / 队列</th><th>研究方向 / 题号</th><th>已运行</th><th>心跳间隔</th><th>完成作业</th>";
  workerBox.querySelector(".table-scroll").insertAdjacentHTML("beforebegin",
    '<div id="worker-summary" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px"></div><p id="worker-detail" style="color:var(--dim);font-size:13px"></p>');
  const tab = document.querySelector('[data-panel="capability"]');
  tab.textContent = "2. Worker 状态与算力队列";
  const link=document.createElement("a");
  link.href="#workers"; link.textContent="查看 Worker ↘";link.className="pill ok";
  $("#worker-badge").after(link);
  function showWorkers(){
    tab.click();
    requestAnimationFrame(()=>workerBox.scrollIntoView({block:"start"}));
  }
  link.onclick=()=>{if(state.data)showWorkers()};
  function duration(value){
    const n=Math.max(0,Math.floor(value));
    return n>=3600?Math.floor(n/3600)+"时 "+Math.floor(n%3600/60)+"分":n>=60?Math.floor(n/60)+"分 "+(n%60)+"秒":n+"秒";
  }
  function paintWorkers(b){
    if(b && (!board || board.asof<=b.asof))board=b;
    if(!board)return;
    const {rows,capacity:c,asof,queues:q}=board;
    const age=Date.now()/1000-asof;
    const stale=age>(localBoard?50:1500);
    const labels={busy:"运行",idle:"待命",paused:"暂停领取",offline:"离线"};
    const colors={busy:"ok",idle:"muted",paused:"warn",offline:"danger"};
    const quota={ok:"近期请求成功",unconfirmed:"等待新回执",limited:"限速",exhausted:"额度耗尽",cooldown:"429 冷却",unavailable:"用量源不可用"};
    const reasons={critical:"服务器压力高，暂停领取",high:"高负载降并发",busy:"负载降并发",guarded:"保守调度",steady:"稳定运行",headroom:"有余量",exhausted:"暂停模型作业",cooldown:"暂停模型作业",unavailable:"等待用量记录",limited:"限制模型并发"};
    const now=fmtTime(new Date(asof*1000).toISOString());
    $("#worker-time").textContent=(stale?"历史数据 · ":localBoard?"本机直连 · 约 15 秒刷新 · ":"公开快照 · 每 15 分钟自动同步 · ")+now;
    const pr=board.probes;
    if(pr){
      for(const [id,value,desc] of [["probe-wait",pr.queued,"全量累计就绪 "+pr.ready+" 题"],["probe-run",pr.running,"目标 "+pr.target+" 个 · 配额 "+pr.share+"%"]]){
        const item=document.querySelector('[data-probe="'+id+'"]');
        if(item){item.querySelector(".k-val").textContent=value;item.querySelector(".k-sub").textContent=(stale?"历史 · ":"")+desc;}
      }
    }
    const busy=rows.filter(w=>w.state==="busy").length,online=rows.filter(w=>w.state!=="offline").length;
    const delayed=asof-c.at>75;
    const maxCap=Math.max(6,Number(c.limit||6));
    const badges=["在线 "+online+" / "+rows.length,"运行 "+busy,"并发上限 "+(delayed?0:c.limit)+" / "+maxCap,"排队 "+(q.queued||0),"模型通道 · "+(quota[c.quota]||"正常")];
    if(c.gemini_max)badges.push("槽位 · Gemini "+c.gemini_max+" / Claude "+(c.claude_max||4)+" / Codex造题 "+(c.codex_design_max||4)+" / S7验收 "+(c.verifier_max||2));
    if(pr)badges.push("探针队列 · 排队 "+pr.queued+" / 运行 "+pr.running+" / 封顶 "+pr.target);
    $("#worker-summary").innerHTML=badges.map((v,i)=>'<span class="pill '+(stale||delayed||i===4&&c.quota!=="ok"?"warn":(i===1||i===5)?"ok":"muted")+'">'+esc(v)+'</span>').join("");
    $("#worker-detail").textContent=(stale?"快照过期，请勿据此判断当前任务。 ":"")+(delayed?"调度信号过期，暂停领取":reasons[c.reason]||"调度中")+" · 1 分钟负载 / 核数 "+c.load+" · 可用内存 "+c.free_gib+" GiB · 模型作业上限 "+(delayed?0:c.model_cap)+" · 完成作业按阶段计数";
    const names=new Map((state.data?.directions||[]).map(d=>[d.direction_id,d.direction_name]));
    $("#worker-body").innerHTML=rows.map(w=>{
      const stage=STAGE_LABELS[w.stage]||w.stage||"—";
      const job=w.direction?esc(names.get(w.direction)||w.direction)+"<br><small>"+esc(w.direction+" / "+w.candidate)+"</small>":"—";
      const status=stale?"历史 · "+labels[w.state]:labels[w.state];
      return '<tr><td><b>'+esc(w.id)+'</b></td><td><span class="pill '+(stale?"muted":colors[w.state])+'">'+esc(status)+'</span></td><td>'+esc(stage)+'<br><small>'+esc(w.queue||"")+'</small></td><td style="white-space:normal;min-width:180px;max-width:380px">'+job+'</td><td>'+(w.since?duration(asof-w.since):"—")+'</td><td>'+(w.age==null?"—":duration(w.age))+'</td><td>'+Number(w.done)+'</td></tr>';
    }).join("");
    if(!stale){
      $("#queue-badge").textContent="全量 · "+busy+" 运行 / "+(q.queued||0)+" 排队";
      $("#queue-badge").className="pill "+(busy?"ok":"muted");
      $("#worker-badge").textContent="全量 Worker 在线 "+online+" · 运行 "+busy;
      $("#live-label").textContent=delayed?"调度信号延迟":busy?"全量生产中":c.limit===0?"高负载暂停领取":q.queued?"等待调度":"本批次队列已清空";
      $("#live-dot").className="dot "+(busy?"live":"idle");
    }
  }
  async function refreshWorkers(){
    if(!localBoard||pending||!state.polling||document.hidden)return;
    pending=true;
    try {
      const r=await fetch("./workers.json",{cache:"no-store"});
      if(!r.ok)throw Error();
      paintWorkers(await r.json());
    }catch{paintWorkers();$("#worker-time").textContent="连接延迟 · "+(board?fmtTime(new Date(board.asof*1000).toISOString()):"暂未获取数据")}
    finally{pending=false}
  }
  if(localBoard){
    setInterval(refreshWorkers,15000);
    document.addEventListener("visibilitychange",refreshWorkers);
    $("#refresh-now").addEventListener("click",refreshWorkers);
    refreshWorkers();
  }
  let firstPanel=true;

  function renderCapabilityPanel() {
    const d = state.data;
    const slots = d.capabilities.q_slots || [];
    const maxSlot = Math.max(1, ...slots.map((x) => x.count));
    $("#qslot-chart").innerHTML = slots.map((x) =>
      `<div class="bar-item">
        <span class="b-name"><b>${esc(x.slot)}</b> · ${esc(x.label)}</span>
        <span class="b-track"><span class="b-fill" style="width:${((x.count / maxSlot) * 100).toFixed(1)}%"></span></span>
        <span class="b-num">${x.count}</span>
      </div>`
    ).join("");

    $("#queue-body").innerHTML = (d.queues || []).map((q) =>
      `<tr>
        <td><code>${esc(q.queue)}</code></td>
        ${numCell(q.queued, "warn")}
        ${numCell(q.running, "hi")}
        ${numCell(q.stale_leased || 0, "warn")}
        ${numCell(q.done)}
        ${numCell(q.failed, "err")}
      </tr>`
    ).join("");

    const caps = d.capabilities.top_capabilities || [];
    $("#cap-tags").innerHTML = caps.length
      ? caps.map((c) => `<span class="pill muted">${esc(c.name)} <b>${c.count}</b></span>`).join("")
      : `<div class="empty">任务进入 S2/S3 后将在此展示科研能力标签分布。</div>`;

    paintWorkers(d.meta.production);
    if(firstPanel){
      firstPanel=false;
      if(location.hash==="#workers")showWorkers();
    }
    const checks = d.validation_checks || [];
    $("#validation-checks").innerHTML = checks.length
      ? checks.map((c) => {
          const tot = c.passed + c.failed;
          const title = c.name ? `${c.code} · ${c.name}` : c.code;
          return `<div class="check-box ${c.failed === 0 && c.passed > 0 ? "ok" : ""}"><b>${esc(title)}</b><div>通过 ${c.passed} / ${tot} (${fmtPct(c.passed, tot)})</div></div>`;
        }).join("")
      : `<div class="empty">任务完成 S7 内部技术验收（T01–T16）后将在此展示单项通过率。</div>`;
  }

  function renderQualityPanel() {
    const d = state.data;
    const s = d.summary;
    const rg = d.review_governance || {};

    const blocked = d.directions
      .filter((r) => r.metrics.blocked > 0)
      .sort((a, b) => b.metrics.blocked - a.metrics.blocked);
    $("#blocked-list").innerHTML = blocked.length
      ? blocked.map((r) => `<div class="event-row">
          <div><b>${esc(r.direction_name)}</b> <small>(${esc(r.direction_id)})</small><br><small>${esc((r.blocked_reasons || []).join(" | "))}</small></div>
          <span class="pill danger">阻塞 ${r.metrics.blocked}</span>
        </div>`).join("")
      : `<div class="empty">当前没有阻塞方向。</div>`;

    const events = d.recent_events || [];
    $("#events-list").innerHTML = events.length
      ? events.map((ev) => `<div class="event-row">
          <div><code>${esc(ev.task_id)}</code> · ${esc(STAGE_LABELS[ev.from_stage] || ev.from_stage)} → <b>${esc(STAGE_LABELS[ev.to_stage] || ev.to_stage)}</b></div>
          <small>${esc(fmtTime(ev.created_at))}</small>
        </div>`).join("")
      : `<div class="empty">暂无阶段流转事件；远端 Worker 启动后将自动显示实时状态跃迁。</div>`;

    const titleEl = $("#safety-audit-title");
    if (titleEl) {
      titleEl.textContent =
        `生物安全门禁与可回滚复核台账（${s.directions_skipped_safety} 跳过 / ${s.directions_needs_review} 待复核 / ${rg.approved_scoped || 0} 条件准入）`;
    }
    const subEl = $("#safety-audit-sub");
    if (subEl) {
      subEl.textContent =
        `策略版本 ${d.meta.policy_version || "ale.biosecurity.v4.1"} · 不可逾越红线 ${rg.immutable_redlines ?? s.directions_skipped_safety} 项 · 复核否决 ${rg.rejected_by_review || 0} 项 · 回滚事件 ${rg.rollback_events || 0} 次`;
    }

    const auditDirs = d.directions.filter(
      (r) => r.safety_status !== "safe" || r.review_decision
    );
    $("#safety-audit-body").innerHTML = auditDirs.map((r) => {
      const bKey = safetyBadgeKey(r);
      const rowCls = r.safety_status === "skipped_safety" ? "row-skipped" : (r.safety_status === "needs_review" ? "row-review" : "");
      return `<tr class="${rowCls}">
        <td><code>${esc(r.direction_id)}</code></td>
        <td><span class="tag ${esc(r.track)}">${esc(r.track)}</span> ${esc(r.field_name)}</td>
        <td>${esc(r.direction_name)}</td>
        <td><span class="tag ${esc(r.route)}">${esc(r.route)}</span></td>
        <td><span class="tag ${esc(bKey)}">${esc(SAFETY_LABELS[bKey] || r.safety_status)}</span></td>
        <td><small>${esc(r.safety_rationale)}</small></td>
      </tr>`;
    }).join("");
  }

  function exportCSV() {
    const dirs = filteredDirections();
    const header = [
      "direction_id", "track", "field", "area", "direction", "route", "safety_status", "review_decision",
      "planned", "enqueued", "designed", "built", "probe_ready", "probe_passed", "too_easy",
      "technical_passed", "scientific_passed", "qualified", "ale_selected", "ale_reserve",
      "partner_reserved", "training_eligible", "cost_usd", "blocked", "updated_at",
    ];
    const rows = dirs.map((r) => {
      const m = r.metrics;
      return [
        r.direction_id, r.track, r.field_name, r.area_name, r.direction_name, r.route, r.safety_status, r.review_decision || "",
        m.planned, m.enqueued || 0, m.designed, m.built, m.probe_ready, m.probe_passed, m.too_easy,
        m.technical_passed, m.scientific_passed, m.qualified, m.ale_selected, m.ale_reserve,
        m.partner_reserved, m.training_eligible, m.cost_usd, m.blocked, r.updated_at,
      ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",");
    });
    const csv = "\uFEFF" + [header.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ale-progress-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify(`已导出 ${dirs.length} 个方向的 CSV`);
  }

  function fmtTierProbeCell(t) {
    if (!t || !t.ran) return `<span class="pill muted">未触发 (前序分层已截断)</span>`;
    const rw = t.reward != null ? Number(t.reward).toFixed(3) : "—";
    const w = (t.w0 != null && t.w1 != null) ? `<br><small>w0=${Number(t.w0).toFixed(3)} · w1=${Number(t.w1).toFixed(3)}</small>` : "";
    const dur = t.duration_s ? ` · ${t.duration_s}s` : "";
    if (t.timeout) {
      return `<span class="pill warn">超时 ${esc(rw)}${esc(dur)}</span>${w}`;
    }
    const cls = t.solved ? "danger" : "ok";
    const tag = t.solved ? "解出" : "未满分";
    return `<span class="pill ${cls}">${tag} ${esc(rw)}${esc(dur)}</span>${w}`;
  }

  function renderRealtwinSection() {
    const rt = state.data?.realtwin;
    if (!rt) return;

    const bt = rt.batch_tiers || {};
    const actList = bt.active_realtwin || [];
    const cloneList = bt.archived_sle_clone_audit || [];
    const legList = bt.archived_legacy_synthetic || [];
    const tiersEl = $("#batch-tiers-grid");
    if (tiersEl) {
      const fmtBatchRows = (arr, emptyText) => arr.length
        ? arr.map((b) => `<div class="t-row"><code>${esc(b.batch_id)}</code><span>入队 <b>${b.enqueued}</b> · 达标 <b>${b.qualified}</b>${b.running_jobs ? ` · 运行 <b>${b.running_jobs}</b>` : ""}</span></div>`).join("")
        : `<div class="t-row"><span>${esc(emptyText)}</span></div>`;

      tiersEl.innerHTML = `
        <div class="tier-box active-tier">
          <div class="t-head"><b>1. 正式活跃批次 · Active RealTwin</b><span class="pill ok">计入 KPI (${actList.length} 批)</span></div>
          <div class="t-list">${fmtBatchRows(actList, "暂无活跃批次")}</div>
          <small>双世界参数化 RealTwin (w0 公开 + w1 密封) + 防 SLE 硬门禁 + 跨家族 S8a 学者卷宗。</small>
        </div>
        <div class="tier-box archived-tier">
          <div class="t-head"><b>2. 审计封存批次 · SLE Clone Audit</b><span class="pill warn">已隔离剔除 (${cloneList.length} 批)</span></div>
          <div class="t-list">${fmtBatchRows(cloneList, "无封存批次")}</div>
          <small>2026-12-19 历史重合样本已全量撤销 Gold 并纳入回归门禁（5/5 历史克隆被生产索引拦截）。</small>
        </div>
        <div class="tier-box archived-tier">
          <div class="t-head"><b>3. 早期归档批次 · Legacy v4 Synthetic</b><span class="pill muted">只读归档 (${legList.length} 批)</span></div>
          <div class="t-list">${fmtBatchRows(legList, "无旧纯合成批次")}</div>
          <small>早期纯合成批次不计入真实覆盖率，<a href="https://jianyuanzhong.github.io/ale-synthesis/progress/" target="_blank" rel="noopener">独立只读归档页 ↗</a>。</small>
        </div>
      `;
    }

    const sp = rt.source_pool || {};
    const gd = rt.gdrive_sync || {};
    const stripEl = $("#source-drive-strip");
    if (stripEl) {
      stripEl.innerHTML = [
        `<span class="pill ok">题源镜像就绪：${sp.mirrored_ready ?? 282} / ${sp.eligible_total ?? 286}（Clean A/B ${sp.clean_ab_total ?? 247} + Wave-3B 带数据裸源 ${sp.bare_with_data_wave3_total ?? 39}）</span>`,
        `<span class="pill muted">C=${sp.frozen_c_directions ?? 102} 空白方向：0 冷启动严格冻结</span>`,
        `<span class="pill danger">R=${sp.blocked_r_directions ?? 13} 生物安全红线/待审：Fail-Closed 持续隔离</span>`,
        `<span class="pill ok">云盘自动直推：已同步 ${gd.synced_tasks ?? 0} 题 / ${gd.synced_harbor_files ?? 0} 个 Harbor 文件（${esc(gd.target_display || "已隐藏云盘链接防爬虫")}）</span>`,
      ].join("");
    }

    const rf = rt.stage_funnel || [];
    const maxRf = Math.max(1, ...rf.map((x) => x.count));
    const rfEl = $("#realtwin-funnel-chart");
    if (rfEl) {
      rfEl.innerHTML = rf.map((x) => {
        const cls = x.id === "s9_training" ? "control" : "";
        return `<div class="bar-item ${cls}">
          <span class="b-name" title="${esc(x.label)}">${esc(x.label)}</span>
          <span class="b-track"><span class="b-fill" style="width:${((x.count / maxRf) * 100).toFixed(1)}%"></span></span>
          <span class="b-num">${x.count}</span>
        </div>`;
      }).join("");
    }

    const nov = rt.anti_sle_novelty || {};
    const novEl = $("#anti-sle-summary");
    if (novEl) {
      novEl.innerHTML = [
        ["已检新题数", `${nov.checked_tasks || 0} 题`],
        ["生产比对库", `${nov.sle_index_packages || 1398} 包`],
        ["精确 SHA 命中", `${nov.exact_sha_hits || 0} (零容忍)`],
        ["反菜谱拦截", `${nov.recipe_clone_flags || 0} 项`],
        ["最大余弦 (<0.25)", nov.max_cos != null ? nov.max_cos.toFixed(4) : "—"],
        ["中位余弦", nov.median_cos != null ? nov.median_cos.toFixed(4) : "—"],
        ["最大 5-gram (<0.08)", nov.max_5gram != null ? nov.max_5gram.toFixed(4) : "—"],
        ["代码重合命中", nov.max_code != null ? String(nov.max_code) : "0"],
      ].map(([k, v]) => `<div class="nov-kpi"><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join("");
    }

    const hist = nov.cos_histogram || [];
    const maxH = Math.max(1, ...hist.map((x) => x.count));
    const histEl = $("#anti-sle-hist");
    if (histEl) {
      histEl.innerHTML = hist.map((x) => {
        const isGate = x.bin.includes("0.25");
        return `<div class="bar-item ${isGate ? "danger" : ""}">
          <span class="b-name">Cosine ${esc(x.bin)}</span>
          <span class="b-track"><span class="b-fill" style="width:${((x.count / maxH) * 100).toFixed(1)}%"></span></span>
          <span class="b-num">${x.count}</span>
        </div>`;
      }).join("");
    }

    const hc = rt.honest_costs || {};
    const hcEl = $("#honest-cost-strip");
    if (hcEl) {
      const claudeVal = typeof hc.claude_probe_usd === "number" ? `$${hc.claude_probe_usd.toFixed(4)}` : (hc.claude_probe_usd || "未上报");
      hcEl.innerHTML = `
        <div class="cost-badges">
          <span class="pill ok">Claude Opus 5.5 实测账单：<b>${esc(claudeVal)}</b></span>
          <span class="pill muted">Codex GPT-6.3-astra (S4 造题)：<b>${esc(hc.codex_design_usd || "未上报")}</b></span>
          <span class="pill muted">Codex GPT-6.2-sol (T3 探针)：<b>${esc(hc.codex_probe_usd || "未上报")}</b></span>
          <span class="pill muted">Gemini 4 Carbon (T1 / S7b / S8a)：<b>${esc(hc.gemini_probe_scholar_usd || "未上报")}</b></span>
        </div>
        <small>${esc(hc.note || "")}</small>
      `;
    }

    const tasksAll = rt.completed_tasks || [];
    const psPrev = rt.pre_signoff_preview || {};
    const filterLabels = {
      all: `全部完结题 (${tasksAll.length})`,
      PENDING_EXPERT_SIGNOFF: `待专家签核 (${psPrev.total_pending_signoff ?? tasksAll.filter((t) => t.allocation === "PENDING_EXPERT_SIGNOFF").length})`,
      PROP_ALE_GOLD: `拟 → Gold (${psPrev.proposed_ale_gold ?? 0})`,
      PROP_ALE_RESERVE: `拟 → Reserve (${psPrev.proposed_ale_reserve ?? 0})`,
      PROP_PARTNER_BENCHMARK: `拟 → Partner (${psPrev.proposed_partner_benchmark ?? 0})`,
      TRAINING: `训练分流 (${tasksAll.filter((t) => t.allocation === "TRAINING").length})`,
    };
    document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((btn) => {
      const k = btn.dataset.allocFilter;
      if (filterLabels[k]) btn.textContent = filterLabels[k];
    });
    const tasks = state.allocFilter === "all"
      ? tasksAll
      : (state.allocFilter.startsWith("PROP_")
        ? tasksAll.filter((t) => t.allocation === "PENDING_EXPERT_SIGNOFF" && t.proposed_split === state.allocFilter.slice(5))
        : tasksAll.filter((t) => t.allocation === state.allocFilter));
    const PROP_LABELS = {
      ALE_GOLD: "拟 → ALE Gold",
      ALE_RESERVE: "拟 → ALE Reserve",
      PARTNER_BENCHMARK: "拟 → Partner 兄弟榜",
      EXPERT_TRIAGE: "拟 → 专家定级 (超时 0/3)",
    };
    const tbody = $("#completed-ledger-body");
    if (tbody) {
      tbody.innerHTML = tasks.length
        ? tasks.map((t) => {
            const propTag = t.allocation === "PENDING_EXPERT_SIGNOFF" && t.proposed_split
              ? `<div style="margin-top:4px"><span class="pill ${t.proposed_split === "EXPERT_TRIAGE" ? "warn" : "ok"}">${esc(PROP_LABELS[t.proposed_split] || ("拟 → " + t.proposed_split))}</span></div>`
              : "";
            const allocPill = t.allocation === "PENDING_EXPERT_SIGNOFF"
              ? `<span class="pill ok">PENDING_EXPERT_SIGNOFF</span>${propTag}`
              : `<span class="pill warn">${esc(ALLOC_LABELS[t.allocation] || t.allocation)}</span>`;
            const gdBadge = t.gdrive_synced
              ? `<span class="pill ok">云盘已同步 (${t.gdrive_files} 文件)</span>`
              : `<span class="pill muted">本地已封包 · 待同步</span>`;
            const diffCls = t.difficulty === "D4" || t.difficulty === "D3" || t.difficulty === "D2" ? "ok" : (t.difficulty === "Unknown" ? "warn" : "muted");
            const tf = (t.transform_families || []).join(", ") || "realtwin";
            return `<tr>
              <td class="name-col"><b><code>${esc(t.task_slug)}</code></b><small>${esc(t.batch_id)} · ${esc(t.wave)}</small></td>
              <td class="name-col"><b>${esc(t.direction_name)}</b><small>${esc(t.direction_id)} · <span class="tag ${esc(t.reuse_class)}">${esc(t.reuse_class)}</span> · ${t.gpu_required ? "GPU" : "CPU"}</small></td>
              <td><code>h=${t.hardening_round}</code><br><small>${esc(tf)}</small></td>
              <td><span class="pill ok">S7 ${esc(t.s7_checks)}</span><br><small>S7b 盲测: ${t.s7b_reward != null ? Number(t.s7b_reward).toFixed(4) : "0.0000"}</small></td>
              <td>${fmtTierProbeCell(t.t1_gemini)}</td>
              <td>${fmtTierProbeCell(t.t2_claude)}</td>
              <td>${fmtTierProbeCell(t.t3_codex)}</td>
              <td><span class="pill ${diffCls}">${esc(t.difficulty)}</span></td>
              <td><span class="pill ${t.s8a_disposition === "approve" ? "ok" : "warn"}">S8a: ${esc(t.s8a_disposition)}</span></td>
              <td><code>cos=${t.sle_max_cos != null ? Number(t.sle_max_cos).toFixed(4) : "—"}</code><br><small>5g=${t.sle_max_5gram != null ? Number(t.sle_max_5gram).toFixed(4) : "0.0000"}</small></td>
              <td>${allocPill}<br><div style="margin-top:4px">${gdBadge}</div></td>
            </tr>`;
          }).join("")
        : `<tr><td colspan="11" class="empty">当前筛选条件下暂无已完结任务记录。</td></tr>`;
    }
  }

  function renderAll() {
    if (!state.data) return;
    renderHeaderStatus();
    renderHero();
    renderKPIs();
    renderRealtwinSection();
    renderAnalytics();
    renderDiscipline();
    renderCapabilityPanel();
    renderQualityPanel();
  }

  function resetFilters() {
    state.filters = { q: "", track: "", field: "", area: "", route: "", safety: "", cov: "", batch: "" };
    $("#q").value = "";
    $("#f-track").value = "";
    $("#f-route").value = "";
    $("#f-safety").value = "";
    $("#f-cov").value = "";
    populateDropdowns();
    renderAll();
  }

  function bindEvents() {
    document.querySelectorAll(".main-tabs button").forEach((btn) => {
      btn.onclick = () => {
        state.panel = btn.dataset.panel;
        document.querySelectorAll(".main-tabs button").forEach((b) =>
          b.setAttribute("aria-selected", String(b === btn))
        );
        ["discipline", "capability", "quality"].forEach((p) => {
          $(`#panel-${p}`).hidden = p !== state.panel;
        });
      };
    });

    document.querySelectorAll("#level-views button").forEach((btn) => {
      btn.onclick = () => {
        state.level = btn.dataset.level;
        renderDiscipline();
      };
    });

    $("#q").oninput = (e) => { state.filters.q = e.target.value; renderDiscipline(); };
    $("#f-track").onchange = (e) => { state.filters.track = e.target.value; state.filters.field = ""; state.filters.area = ""; populateDropdowns(); renderDiscipline(); };
    $("#f-field").onchange = (e) => { state.filters.field = e.target.value; state.filters.area = ""; populateDropdowns(); renderDiscipline(); };
    $("#f-area").onchange = (e) => { state.filters.area = e.target.value; renderDiscipline(); };
    $("#f-route").onchange = (e) => { state.filters.route = e.target.value; renderDiscipline(); };
    $("#f-safety").onchange = (e) => { state.filters.safety = e.target.value; renderDiscipline(); };
    $("#f-cov").onchange = (e) => { state.filters.cov = e.target.value; renderDiscipline(); };
    $("#reset-filters").onclick = resetFilters;
    $("#empty-reset").onclick = resetFilters;
    $("#export-csv").onclick = exportCSV;
    $("#refresh-now").onclick = () => fetchSnapshot(true);

    document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((btn) => {
      btn.onclick = () => {
        state.allocFilter = btn.dataset.allocFilter;
        document.querySelectorAll("#signoff-filters [data-alloc-filter]").forEach((b) => {
          b.classList.toggle("solid", b === btn);
        });
        renderRealtwinSection();
      };
    });

    $("#toggle-poll").onclick = () => {
      state.polling = !state.polling;
      $("#toggle-poll").textContent = state.polling
        ? `暂停自动刷新 (${state.countdown}s)`
        : "已暂停自动刷新（点击恢复）";
    };

    state.timerId = setInterval(() => {
      if (!state.polling) return;
      state.countdown -= 1;
      if (state.countdown <= 0) {
        fetchSnapshot(false);
      } else {
        $("#toggle-poll").textContent = `暂停自动刷新 (${state.countdown}s)`;
      }
    }, 1000);
  }

  bindEvents();
  fetchSnapshot(false);
})();
