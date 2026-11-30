import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib';
import { Panel } from './Panel';
import { ArrowPathIcon } from './FlClashIcons';

type RestartJob = { id?: string; state: string; message: string };
const active = (state: string) => ['queued', 'stopping', 'starting', 'checking'].includes(state);
const resumeKey = 'console_restart_job';

export function ConsoleRestart({ token }: { token: string }) {
  const [job, setJob] = useState<RestartJob>({ state: 'idle', message: '' });
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [polling, setPolling] = useState(false);
  const inFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const lastProgress = useRef(Date.now());
  const busy = submitting || active(job.state) || polling;

  useEffect(() => {
    if (!confirm) return;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); opener.current?.focus(); };
  }, [confirm]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let sawActive = !!sessionStorage.getItem(resumeKey);
    async function poll() {
      try {
        const result = await apiFetch<RestartJob>('/api/system/restart-status', token, { signal: AbortSignal.timeout(5000) });
        if (cancelled) return;
        setReconnecting(false);
        setJob(result);
        if (active(result.state)) {
          sawActive = true;
          if (result.id) sessionStorage.setItem(resumeKey, result.id);
          setPolling(true);
          lastProgress.current = Date.now();
        } else {
          setPolling(false);
          if (result.state === 'succeeded' || result.state === 'failed') {
            sessionStorage.removeItem(resumeKey);
            if (result.state === 'succeeded' && sawActive) {
              // Recreate video/WebRTC and all sockets against the new processes.
              window.location.reload();
              return;
            }
            sawActive = false;
          }
        }
      } catch {
        if (cancelled) return;
        if (sawActive || sessionStorage.getItem(resumeKey)) {
          setReconnecting(true);
          setPolling(true);
          if (Date.now() - lastProgress.current > 180000) {
            setError('重连超时，请检查小车网络；状态恢复后会继续核验。');
          }
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), 1500);
    }
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [token]);

  async function requestRestart() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const result = await apiFetch<RestartJob>('/api/system/restart', token, {
        method: 'POST', signal: AbortSignal.timeout(15000),
      });
      setJob(result);
      setPolling(true);
      lastProgress.current = Date.now();
      if (result.id) sessionStorage.setItem(resumeKey, result.id);
      setConfirm(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '重启请求失败，请稍后重试。');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return <Panel title="控制台服务维护" className="console-restart" right={
    <button ref={opener} type="button" className="live-button" disabled={busy}
      onClick={() => { setError(''); setConfirm(true); }}>
      <ArrowPathIcon className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
      {busy ? '正在重启…' : '重启控制台服务'}
    </button>
  }>
    <p className="text-sm text-muted">重启视频采集、点云桥接、小车端及网页服务。告警记录保留，恢复后自动重连。</p>
    <p className="mt-2 text-sm text-muted">执行前请停车并锁定控制，停止底盘、导航、建图和录制；检测模型停止后需手动启动。</p>
    {job.message || reconnecting ? <p className="mt-3 text-sm" role="status" aria-live="polite">
      {reconnecting ? '服务重启中，正在等待重新连接…' : job.message}
    </p> : null}
    {error && !confirm ? <p className="mt-2 text-sm text-red-500" role="alert">{error}</p> : null}
    {confirm ? <dialog ref={dialog} className="settings-dialog" aria-labelledby="restart-title"
      onCancel={event => { event.preventDefault(); if (!submitting) setConfirm(false); }}>
      <form onSubmit={event => { event.preventDefault(); void requestRestart(); }}>
        <header className="settings-dialog-heading"><h2 id="restart-title">重启控制台服务</h2></header>
        <div className="settings-dialog-body">
          <p className="text-sm">视频和点云会短暂断开，恢复后页面自动重连。检测模型停止后需手动启动。</p>
          <p className="mt-2 text-sm text-muted">此操作保留告警记录，不启动底盘或导航，不重启小车电脑。</p>
          {error ? <p role="alert" className="field-error">{error}</p> : null}
        </div>
        <footer className="settings-dialog-footer">
          <button type="button" autoFocus className="live-button" disabled={submitting} onClick={() => setConfirm(false)}>取消</button>
          <button type="submit" className="live-button live-button--primary" disabled={submitting}>{submitting ? '正在提交…' : '确认重启'}</button>
        </footer>
      </form>
    </dialog> : null}
  </Panel>;
}
