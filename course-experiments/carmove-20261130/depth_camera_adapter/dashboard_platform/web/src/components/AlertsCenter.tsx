import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BellIcon } from "@heroicons/react/24/outline";
import { apiFetch } from "../lib";
import type { AlertItem, AlertMessage, AlertMessageList } from "../types";
import { EvidencePreview, formatAlertTime as formatTime } from "./AlertsEvidence";
import { AlertsDashboard } from "./AlertsDashboard";

type AlertTab = "alerts-inbox" | "alerts-dashboard";
type ToastItem = { id: string; item: AlertMessage };
const emptyMessages: AlertMessageList = { items: [], total: 0, unread: 0 };
const messageStatus = { pending: "待复核", auto: "已自动登记", manual: "已人工确认" };

function InboxPage({ token, messages }: { token: string; messages: AlertMessageList }) {
  return <section className="alert-page alert-message-page" aria-label="告警收件箱">
    <header className="alert-message-heading"><h2>安全帽检测消息</h2><span>{messages.total} 条消息</span></header>
    {messages.items.length ? <div className="alert-message-list">{messages.items.map(item => (
      <article className="alert-message-row" key={item.id}>
        <EvidencePreview token={token} item={item} />
        <div className="alert-message-copy">
          <strong>检测到疑似未佩戴安全帽</strong>
          <p><time>{formatTime(item.detected_at)}</time><span>置信度 {(item.confidence * 100).toFixed(0)}%</span></p>
        </div>
        <span className={`alert-message-state is-${item.message_state}`}>{messageStatus[item.message_state]}</span>
      </article>
    ))}</div> : <div className="alert-empty"><BellIcon aria-hidden="true" /><strong>暂无安全帽检测消息</strong><p>检测到疑似未佩戴安全帽时，消息会显示在这里。</p></div>}
  </section>;
}

export function AlertsCenter({ token, tab, onNavigateToInbox }: {
  token: string;
  tab: AlertTab | null;
  onNavigateToInbox: () => void;
}) {
  const [inbox, setInbox] = useState<AlertItem[]>([]);
  const [messages, setMessages] = useState<AlertMessageList>(emptyMessages);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pendingId, setPendingId] = useState("");
  const [error, setError] = useState("");
  const [inboxSlot, setInboxSlot] = useState<HTMLElement | null>(null);
  const seenIds = useRef(new Set<string>());
  const primed = useRef(false);
  const polling = useRef<Promise<void> | null>(null);
  const reading = useRef(false);
  const version = useRef(0);
  const requestToken = useRef(token);
  useEffect(() => { setInboxSlot(document.getElementById("sidebar-alert-inbox-slot")); }, []);

  const refresh = useCallback((showNew: boolean): Promise<void> => {
    if (requestToken.current !== token) {
      requestToken.current = token;
      polling.current = null;
      ++version.current;
    }
    if (polling.current) return polling.current;
    if (reading.current) return Promise.resolve();
    const requestVersion = ++version.current;
    const request = (async () => {
      try {
        const [nextInbox, nextMessages] = await Promise.all([
          apiFetch<AlertItem[]>("/api/alerts/inbox?limit=500", token),
          apiFetch<AlertMessageList>("/api/alerts/messages?limit=500", token),
        ]);
        if (requestVersion !== version.current) return;
        setInbox(nextInbox);
        setMessages(nextMessages);
        setError("");
        const newToasts = nextMessages.items.filter(item => !seenIds.current.has(item.id) && !item.read);
        if (primed.current && showNew && newToasts.length) {
          setToasts(current => [...current, ...newToasts.reverse().map(item => ({ id: item.id, item }))].slice(-3));
        }
        nextMessages.items.forEach(item => seenIds.current.add(item.id));
        primed.current = true;
      } catch (cause) {
        if (requestVersion === version.current) setError(cause instanceof Error ? cause.message : "告警数据读取失败。");
      }
    })();
    polling.current = request;
    void request.finally(() => { if (polling.current === request) polling.current = null; });
    return request;
  }, [token]);

  useEffect(() => {
    seenIds.current.clear();
    primed.current = false;
    if (!token) return;
    void refresh(false);
    const timer = window.setInterval(() => void refresh(true), 2000);
    return () => window.clearInterval(timer);
  }, [token, refresh]);

  useEffect(() => {
    if (tab !== "alerts-inbox" || reading.current) return;
    const ids = messages.items.filter(item => !item.read).map(item => item.id);
    if (!ids.length) return;
    reading.current = true;
    // A pending poll must finish before saving read state, so an old snapshot cannot restore the badge.
    void (async () => {
      await polling.current;
      const requestVersion = ++version.current;
      try {
        const result = await apiFetch<AlertMessageList>("/api/alerts/messages/read", token, {
          method: "POST", body: JSON.stringify({ ids }),
        });
        if (requestVersion === version.current) { setMessages(result); setError(""); }
      } catch (cause) {
        if (requestVersion === version.current) setError(cause instanceof Error ? cause.message : "消息已读状态保存失败。");
      } finally { reading.current = false; }
    })();
  }, [tab, messages, token]);

  useEffect(() => {
    if (!toasts.length) return;
    const timer = window.setTimeout(() => setToasts(current => current.slice(1)), 9000);
    return () => window.clearTimeout(timer);
  }, [toasts]);

  async function review(id: string, action: "confirm" | "ignore") {
    setPendingId(id);
    try {
      await apiFetch(`/api/alerts/${id}/${action}`, token, { method: "POST" });
      await refresh(false);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
      return false;
    } finally { setPendingId(""); }
  }

  return <>
    {tab === "alerts-inbox" ? <InboxPage token={token} messages={messages} /> : null}
    {tab === "alerts-dashboard" ? <AlertsDashboard token={token} inbox={inbox} pendingId={pendingId} onReview={review} onRefreshInbox={() => refresh(false)} /> : null}
    {tab && error ? <div className="alert-inline-error" role="alert">{error}</div> : null}
    {inboxSlot && createPortal(
      <button type="button" className={`alert-inbox-fab${tab === "alerts-inbox" ? " is-active" : ""}`}
        aria-label={messages.unread > 0 ? `打开告警收件箱，${messages.unread} 条未读消息` : "打开告警收件箱，暂无未读消息"}
        aria-current={tab === "alerts-inbox" ? "page" : undefined} title="告警收件箱" onClick={onNavigateToInbox}>
        <BellIcon aria-hidden="true" />
        {messages.unread > 0 ? <span className="alert-inbox-fab-badge" aria-hidden="true">{messages.unread > 99 ? "99+" : messages.unread}</span> : null}
      </button>, inboxSlot,
    )}
    <div className="alert-toast-stack" aria-live="polite" aria-relevant="additions">
      {toasts.map(({ id, item }) => <article className="alert-toast" key={id}>
        <span className="alert-toast-mark" aria-hidden="true">!</span>
        <div className="alert-toast-copy"><strong>{item.notification_kind === "auto_registered" ? "安全帽告警已自动登记" : "检测到疑似未佩戴安全帽"}</strong><p>疑似未佩戴安全帽 · 置信度 {(item.confidence * 100).toFixed(0)}%</p><button type="button" onClick={onNavigateToInbox}>查看告警收件箱</button></div>
        <button type="button" className="alert-toast-close" aria-label="关闭提醒" onClick={() => setToasts(current => current.filter(toast => toast.id !== id))}>×</button>
      </article>)}
    </div>
  </>;
}
