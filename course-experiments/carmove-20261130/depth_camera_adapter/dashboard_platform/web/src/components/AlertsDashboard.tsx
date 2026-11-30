import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownTrayIcon, ArrowPathIcon, ArrowRightIcon, CheckCircleIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, InboxIcon, QuestionMarkCircleIcon, ShieldExclamationIcon } from "@heroicons/react/24/outline";
import { API_BASE, apiFetch } from "../lib";
import type { AlertDashboardData, AlertItem } from "../types";
import { EvidencePreview, formatAlertTime } from "./AlertsEvidence";
import "../alerts-dashboard.css";

type Period = "today" | "week" | "custom";
type Props = {
  token: string;
  inbox: AlertItem[];
  pendingId: string;
  onReview: (id: string, action: "confirm" | "ignore") => Promise<boolean>;
  onRefreshInbox: () => Promise<void>;
};

function Trend({ data }: { data: AlertDashboardData }) {
  const max = Math.max(1, ...data.trend.map(bucket => bucket.count));
  const width = 268 / data.trend.length;
  return <div className="alert-trend">
    <div className="alert-chart-title"><h3>登记时间分布</h3><span>{data.trend_unit === "hour" ? "按小时" : "按日期"}</span></div>
    <svg viewBox="0 0 300 130" role="img" aria-label="所选范围告警登记数量分布">
      {[16, 56, 96].map(y => <line key={y} x1="24" x2="292" y1={y} y2={y} className="alert-trend-grid" />)}
      <text x="17" y="20" textAnchor="end">{max}</text><text x="17" y="100" textAnchor="end">0</text>
      {data.trend.map((bucket, index) => <g key={bucket.label}>
        <rect x={24 + index * width + width * .18} y={96 - bucket.count / max * 80} width={width * .64} height={bucket.count / max * 80} rx="1.5" className="alert-trend-bar"><title>{bucket.label}：{bucket.count} 条</title></rect>
        {index === 0 || index === data.trend.length - 1 || index % (data.trend.length > 12 ? 4 : 1) === 0
          ? <text x={24 + index * width + width / 2} y="114" textAnchor="middle">{data.trend_unit === "hour" ? bucket.label.slice(0, 2) : bucket.label}</text> : null}
      </g>)}
    </svg>
  </div>;
}

export function AlertsDashboard({ token, inbox, pendingId, onReview, onRefreshInbox }: Props) {
  const [period, setPeriod] = useState<Period>("today");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const [range, setRange] = useState({ start: today, end: today });
  const [draft, setDraft] = useState(range);
  const [showCustom, setShowCustom] = useState(false);
  const [active, setActive] = useState<"pending" | "registered">("pending");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ key: string; data: AlertDashboardData } | null>(null);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const workbenchRef = useRef<HTMLElement>(null);
  const search = new URLSearchParams({ period });
  if (period === "custom") { search.set("start", range.start); search.set("end", range.end); }
  const rangeQuery = search.toString();
  search.set("page", String(active === "registered" ? page : 1));
  search.set("page_size", "10");
  const query = search.toString();
  const data = result?.key === query ? result.data : null;

  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setRefreshing(true);
    try {
      const response = await apiFetch<AlertDashboardData>(`/api/alerts/dashboard?${query}`, token, { signal: controller.signal });
      if (!controller.signal.aborted) { setResult({ key: query, data: response }); setError(""); }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "看板读取失败，请重试。");
    } finally { if (!controller.signal.aborted) setRefreshing(false); }
  }, [query, token]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    return () => { window.clearInterval(timer); requestRef.current?.abort(); };
  }, [load]);

  const rowCount = active === "pending" ? data?.summary.pending ?? inbox.length : data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil((active === "pending" ? inbox.length : rowCount) / 10));
  useEffect(() => { if (data && page > pageCount) setPage(pageCount); }, [data, page, pageCount]);

  function choosePeriod(next: Period) {
    if (next === "custom") { setShowCustom(true); return; }
    setShowCustom(false); setPeriod(next); setPage(1); setActionError("");
  }

  function applyRange() {
    const days = (Date.parse(draft.end) - Date.parse(draft.start)) / 86400000;
    if (!draft.start || !draft.end || !Number.isFinite(days) || days < 0 || days > 30) {
      setActionError("请选择顺序正确且不超过31天的日期范围。"); return;
    }
    setRange(draft); setPeriod("custom"); setPage(1); setActionError("");
  }

  function selectTab(next: "pending" | "registered") { setActive(next); setPage(1); }
  function goReview() {
    selectTab("pending");
    workbenchRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    workbenchRef.current?.focus({ preventScroll: true });
  }

  async function review(id: string, action: "confirm" | "ignore") {
    if (await onReview(id, action)) await load();
  }

  async function exportCsv() {
    setExporting(true); setActionError("");
    try {
      const response = await fetch(`${API_BASE}/api/alerts/export?${rangeQuery}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("导出失败，请稍后重试。");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `告警登记_${data?.start}_${data?.end}.csv`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : "导出失败。"); }
    finally { setExporting(false); }
  }

  const total = data?.summary.registered ?? 0;
  const autoPercent = total ? (data?.summary.auto_registered ?? 0) / total * 100 : 0;
  const rows = active === "pending" ? inbox.slice((page - 1) * 10, page * 10) : data?.items ?? [];
  const rangeLabel = period === "today" ? "今日已登记" : period === "week" ? "近7天已登记" : "范围内已登记";

  return <section className="alert-dashboard" aria-label="告警看板">
    <div className="alert-toolbar">
      <div className="alert-toolbar-context">
        <span>安全帽告警</span>
        <details className="alert-rules-help"><summary aria-label="查看统计与复核规则"><QuestionMarkCircleIcon /></summary><div>低于当前阈值的候选经人工确认后入库，达到阈值的候选自动登记。待复核为全部未处理项；登记统计和导出按所选日期、北京时间计算，自动登记不代表人工核实。</div></details>
        {data ? <time dateTime={data.updated_at}>更新于 {new Date(data.updated_at).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</time> : null}
      </div>
      <div className="alert-toolbar-actions">
        <div className="alert-range-control" role="group" aria-label="登记时间范围">{(["today", "week", "custom"] as const).map(value => <button type="button" key={value} aria-pressed={value === "custom" ? showCustom : period === value && !showCustom} onClick={() => choosePeriod(value)}>{value === "today" ? "今日" : value === "week" ? "近7天" : "自定义"}</button>)}</div>
        <span className="alert-threshold">阈值 <b>{data ? data.threshold.toFixed(2) : "—"}</b></span>
        <button type="button" className="alert-tool-button" aria-label="手动刷新" onClick={() => { void load(); void onRefreshInbox(); }}><ArrowPathIcon className={refreshing ? "is-refreshing" : ""} /><span>刷新</span></button>
        <button type="button" className="alert-tool-button" disabled={!data || exporting} onClick={() => void exportCsv()}><ArrowDownTrayIcon /><span>{exporting ? "导出中…" : "导出已登记"}</span></button>
      </div>
    </div>
    {showCustom ? <div className="alert-custom-range"><label>开始日期<input type="date" value={draft.start} onChange={e => setDraft(current => ({ ...current, start: e.target.value }))} /></label><span>至</span><label>结束日期<input type="date" value={draft.end} onChange={e => setDraft(current => ({ ...current, end: e.target.value }))} /></label><button type="button" className="alert-tool-button" onClick={applyRange}>应用范围</button><small>最多31天</small></div> : null}
    {error || actionError ? <div className="alert-inline-error" role="alert">{actionError || error}<button type="button" onClick={() => void load()}>重新读取</button></div> : null}
    {!data ? <div className="alert-data-loading" role="status">{error ? "看板数据暂不可用" : "正在读取告警数据…"}</div> : <>
      <div className="alert-stat-strip">
        <button type="button" className="alert-stat-cell is-action" onClick={goReview}><div><span>待人工复核</span><strong className={data.summary.pending ? "has-pending" : ""}>{data.summary.pending}</strong></div><span className="alert-stat-shortcut">去处理<ArrowRightIcon /></span></button>
        <div className="alert-stat-cell"><div><span>{rangeLabel}</span><strong>{data.summary.registered}</strong></div><InboxIcon /></div>
        <div className="alert-stat-cell"><div><span>自动登记</span><strong>{data.summary.auto_registered}</strong></div><ShieldExclamationIcon /></div>
        <div className="alert-stat-cell"><div><span>人工确认</span><strong>{data.summary.manual_confirmed}</strong></div><CheckCircleIcon /></div>
      </div>
      <div className="alert-business-grid">
        <section className="alert-analysis-panel"><h2>登记统计</h2>
          <div className="alert-distribution">
            <div className="alert-donut" style={{ background: total ? `conic-gradient(#2563eb 0 ${autoPercent}%, #10b981 ${autoPercent}% 100%)` : "rgb(var(--color-divider))" }} role="img" aria-label={total ? `自动登记 ${data.summary.auto_registered} 条，人工确认 ${data.summary.manual_confirmed} 条` : "暂无登记数据"}><div><strong>{total}</strong><span>已登记</span></div></div>
            <div className="alert-distribution-legend"><span><i className="alert-legend-auto" />自动登记<b>{data.summary.auto_registered}</b></span><span><i className="alert-legend-manual" />人工确认<b>{data.summary.manual_confirmed}</b></span>{!total ? <small>当前范围暂无登记</small> : null}</div>
          </div>
          <Trend data={data} />
          <p className="alert-range-caption">{data.start} — {data.end}</p>
        </section>
        <section className="alert-workbench" ref={workbenchRef} tabIndex={-1} aria-label="告警处理台">
          <header><h2>告警处理台</h2><span>{data.device_name || "来源设备未提供"}</span></header>
          <div className="alert-workbench-tabs" role="tablist" aria-label="告警记录类型">
            <button type="button" id="alerts-pending-tab" role="tab" aria-controls="alerts-table-panel" aria-selected={active === "pending"} onClick={() => selectTab("pending")}>待复核 <b>{data.summary.pending}</b></button>
            <button type="button" id="alerts-registered-tab" role="tab" aria-controls="alerts-table-panel" aria-selected={active === "registered"} onClick={() => selectTab("registered")}>已登记 <b>{data.summary.registered}</b></button>
          </div>
          <div className="alert-table-wrap" role="tabpanel" id="alerts-table-panel" aria-labelledby={active === "pending" ? "alerts-pending-tab" : "alerts-registered-tab"}>
            <table className="alert-records-table"><thead><tr><th scope="col">抓拍</th><th scope="col">{active === "pending" ? "触发时间 / 事件" : "登记时间 / 事件"}</th><th scope="col">设备</th><th scope="col">置信度</th><th scope="col">{active === "pending" ? "处理操作" : "登记方式"}</th></tr></thead>
              <tbody>{rows.map(item => <tr key={item.id}>
                <td><EvidencePreview token={token} item={item} /></td>
                <td><time>{formatAlertTime(active === "registered" ? item.registered_at || item.detected_at : item.detected_at)}</time><small>疑似未佩戴安全帽</small></td>
                <td>{data.device_name || "—"}</td>
                <td className="alert-confidence">{item.confidence.toFixed(2)}</td>
                <td>{active === "pending" ? <div className="alert-table-actions"><button type="button" className="alert-table-confirm" disabled={!!pendingId} onClick={() => void review(item.id, "confirm")}>{pendingId === item.id ? "处理中…" : "确认告警"}</button><button type="button" disabled={!!pendingId} onClick={() => void review(item.id, "ignore")}>误报忽略</button></div> : <span className={item.review_mode === "auto" ? "alert-mode-auto" : "alert-mode-manual"}>{item.review_mode === "auto" ? "自动登记" : "人工确认"}</span>}</td>
              </tr>)}</tbody>
            </table>
            {!rows.length ? <div className="alert-table-empty"><ClockIcon /><strong>{active === "pending" ? "暂无待复核告警" : "当前范围暂无已登记记录"}</strong><span>{active === "pending" ? "新的低置信度候选会在这里等待处理" : "可切换日期范围查看历史登记"}</span></div> : null}
          </div>
          <footer className="alert-table-footer"><span>{active === "pending" ? `待复核 ${data.summary.pending} 条，不限时间` : `已登记 ${data.total} 条`}{active === "pending" && rowCount > inbox.length ? ` · 已载入最近 ${inbox.length} 条` : ""}</span><div><button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => setPage(current => current - 1)}><ChevronLeftIcon /></button><span>{page} / {pageCount}</span><button type="button" aria-label="下一页" disabled={page >= pageCount} onClick={() => setPage(current => current + 1)}><ChevronRightIcon /></button></div></footer>
        </section>
      </div>
    </>}
  </section>;
}
