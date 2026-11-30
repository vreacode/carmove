import { lazy, Suspense, useRef, useState } from "react";
import type { ComponentType, ReactNode, SVGProps } from "react";
import {
  ArrowPathIcon,
  ArrowRightIcon,
  Battery50Icon,
  BoltIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CpuChipIcon,
  ExclamationTriangleIcon,
  HandRaisedIcon,
  LockClosedIcon,
  LockOpenIcon,
  PauseIcon,
  PlayIcon,
  RadioIcon,
  ShieldCheckIcon,
  StopIcon,
} from "./FlClashIcons";
import { classNames } from "../lib";
import type { ConnectionState, SystemStatus } from "../types";
import { VideoStream } from "./VideoStream";
import { ModelSettingsDialog } from "./ModelSettingsDialog";
import { SegmentedControl } from "./SegmentedControl";
import { ResourceSummary } from "./ResourceTrends";
import type { ResourceSample } from "../hooks/useResourceHistory";

const PointCloudInset = lazy(() => import("./PointCloudInset"));

type Speed = "low" | "medium" | "high";
type Steering = "center" | "left" | "right";
type Icon = ComponentType<SVGProps<SVGSVGElement>>;

type LiveWorkspaceProps = {
  token: string;
  status: SystemStatus | null;
  error: string;
  resourceHistory: ResourceSample[];
  video: {
    mode: "visible_raw" | "ir_raw" | "annotated";
    setMode: (mode: "visible_raw" | "annotated") => void;
    useFallback: boolean;
    toggleFallback: () => void;
    onStateChange: (state: ConnectionState) => void;
  };
  model: {
    selected: string;
    choose: (id: string) => void;
    source: string;
    setSource: (source: string) => void;
    pending: string;
    run: (action: "start" | "restart") => void;
    stop: () => void;
    parkingEnabled: boolean;
    setParkingEnabled: (enabled: boolean) => void;
    parkingZone: string;
    setParkingZone: (zone: string) => void;
    parkingDwell: string;
    setParkingDwell: (dwell: string) => void;
  };
  control: {
    speed: Speed;
    setSpeed: (speed: Speed) => void;
    pending: boolean;
    armPending: boolean;
    overridePending: boolean;
    cruisePending: string;
    cruiseActive: boolean;
    cruiseSteering: Steering;
    blocked: boolean;
    hint: string;
    commandState: string;
    send: (command: string) => void;
    setArmed: (armed: boolean) => void;
    setOverride: (enabled: boolean) => void;
    startCruise: () => void;
    stopCruise: () => void;
    steerCruise: (direction: Steering) => void;
    emergencyStop: () => void;
  };
};

const speedOptions: { id: Speed; label: string }[] = [
  { id: "low", label: "低速" },
  { id: "medium", label: "中速" },
  { id: "high", label: "高速" },
];

function Signal({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "good" | "warn" | "neutral" | "danger";
}) {
  return (
    <span className={`live-signal live-signal--${tone}`}>
      <i aria-hidden="true" />
      {children}
    </span>
  );
}

function Summary({
  icon: Glyph,
  label,
  value,
  detail,
  tone = "neutral",
}: {
  icon: Icon;
  label: string;
  value: string;
  detail: string;
  tone?: "neutral" | "good" | "warn";
}) {
  return (
    <div className={`live-summary-card live-summary-card--${tone}`}>
      <div className="live-summary-label">
        <Glyph aria-hidden="true" />
        <span>{label}</span>
      </div>
      <strong title={value}>{value}</strong>
      <span className="live-summary-detail">{detail}</span>
    </div>
  );
}

export function LiveWorkspace({
  token,
  status,
  error,
  video,
  model,
  control,
  resourceHistory,
}: LiveWorkspaceProps) {
  const settingsEntry = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  function closeSettings() {
    setSettingsOpen(false);
    requestAnimationFrame(() => settingsEntry.current?.focus());
  }
  const [settingsSaved, setSettingsSaved] = useState(false);
  const running = !!status?.model_status?.running;
  const changingModel = running && status?.model_status?.model_id !== model.selected;
  const modelAvailable = !!status?.agent_online && !!status.available_models?.some((entry) => entry.id === model.selected);
  const motion = status?.motion_state;
  const battery = status?.battery_status;
  const batteryPercent =
    battery?.available && battery.percentage != null
      ? `${Math.round(battery.percentage)}%`
      : "暂无数据";
  const modelLabel =
    status?.available_models?.find(
      (entry) => entry.id === status?.model_status?.model_id,
    )?.label ||
    status?.model_status?.model_id ||
    "未加载";
  const commandLabel: Record<string, string> = {
    idle: "暂无命令",
    sent: "发送中",
    acked: "已确认",
    failed: "发送失败",
  };
  const lastCommand = motion?.last_command;

  return (
    <div id="section-live" className="live-workspace">
      {error && (
        <div role="alert" className="live-error">
          <ExclamationTriangleIcon aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="live-layout">
        <div className="live-main-column">
          <section
            className="live-card live-monitor"
            aria-label="现场视频"
          >
            <div className="live-feed-toolbar">
              <SegmentedControl label="主画面模式" value={video.mode === "annotated" ? "annotated" : "visible_raw"}
                options={[{ value: "visible_raw", label: "可见光" }, { value: "annotated", label: "检测结果", disabled: !running }]}
                onChange={video.setMode} />
              <Signal tone={status?.model_status?.running ? "good" : "neutral"}>
                {status?.model_status?.running
                  ? `${modelLabel} · 推理中`
                  : "模型未启动"}
              </Signal>
            </div>
            <div className="live-feeds" role="group" aria-label="设备概览">
              <VideoStream
                mode={video.mode}
                token={token}
                useFallback={video.useFallback}
                onStateChange={video.onStateChange}
                presentation="console"
                hideChannelLabel
                overlay={
                  <div className="live-summary">
                    <Summary icon={RadioIcon} label="设备" value={status?.agent_online ? "在线" : "离线"}
                      detail={status?.board_name || "Jetson Nano"} tone={status?.agent_online ? "good" : "neutral"} />
                    <ResourceSummary metric="cpu" status={status} samples={resourceHistory} />
                    <ResourceSummary metric="memory" status={status} samples={resourceHistory} />
                    <Summary icon={Battery50Icon} label="电池" value={batteryPercent}
                      detail={battery?.available && battery.voltage != null
                        ? `${battery.voltage.toFixed(1)} V${battery.charging ? " · 充电中" : ""}`
                        : "等待电池遥测"} tone={battery?.low ? "warn" : "neutral"} />
                  </div>
                }
              />
              <Suspense fallback={<div className="live-pointcloud-inset pointcloud-load-message">正在加载点云预览</div>}>
                <PointCloudInset token={token} />
              </Suspense>
            </div>
          </section>

          <section className="live-card live-inference live-inference--compact" aria-labelledby="live-inference-title">
            <div className="live-inference-toolbar">
              <h2 id="live-inference-title"><CpuChipIcon aria-hidden="true" />目标检测</h2>
              <button type="button" ref={settingsEntry} aria-haspopup="dialog" className="live-compact-settings"
                onClick={() => setSettingsOpen(true)} disabled={!!model.pending}>设置</button>
            </div>
            <div className="live-model-controls">
              <select className="live-compact-model-select" aria-label="检测模型" value={model.selected}
                onChange={(event) => model.choose(event.target.value)}>
                {(status?.available_models ?? []).map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
              <div className="live-model-actions">
                <button type="button" className="live-button live-button--primary"
                  onClick={() => model.run(running ? "restart" : "start")} disabled={!!model.pending || !modelAvailable}>
                  {model.pending === "start" ? "启动中…" : model.pending === "restart" ? "切换中…" : changingModel ? "切换" : running ? "重启" : "启动"}
                </button>
                <button type="button" className="live-button live-button--quiet" onClick={model.stop}
                  disabled={!!model.pending || !running || !status?.agent_online}>
                  {model.pending === "stop" ? "停止中…" : "停止"}
                </button>
              </div>
            </div>
            {changingModel && <p role="status" className="live-compact-notice">选择后点击“切换”应用。</p>}
            {!modelAvailable && <p role="status" className="live-compact-notice">{status?.agent_online ? "所选模型不可用" : "设备离线"}</p>}
            {settingsSaved && <p role="status" className="live-compact-notice">设置已保存，下次启动生效。</p>}
            {settingsOpen && <ModelSettingsDialog initialValue={{ source: model.source, parkingEnabled: model.parkingEnabled, zone: model.parkingZone, dwell: model.parkingDwell }}
              onClose={closeSettings} onSave={(settings) => {
                model.setSource(settings.source); model.setParkingEnabled(settings.parkingEnabled);
                model.setParkingZone(settings.zone); model.setParkingDwell(settings.dwell);
                closeSettings(); setSettingsSaved(true);
              }} />}
          </section>
        </div>

        <section
          className="live-card live-control"
          aria-labelledby="live-control-title"
        >
          <header className="live-card-heading">
            <div className="live-card-title">
              <span className="live-heading-icon">
                <BoltIcon aria-hidden="true" />
              </span>
              <div>
                <h2 id="live-control-title">车辆操控</h2>
                <p>
                  {!motion
                    ? "等待控制状态"
                    : motion.mode === "real"
                      ? "实车模式 · 手动驾驶"
                      : "模拟模式 · 手动驾驶"}
                </p>
              </div>
            </div>
            <Signal tone={motion?.armed ? "good" : "neutral"}>
              {!motion ? "等待状态" : motion.armed ? "已解锁" : "已锁定"}
            </Signal>
          </header>
          <div className="live-control-permissions">
            <button
              type="button"
              className="live-button"
              disabled={control.armPending || !motion}
              onClick={() => control.setArmed(!motion?.armed)}
            >
              {motion?.armed ? (
                <LockOpenIcon aria-hidden="true" />
              ) : (
                <LockClosedIcon aria-hidden="true" />
              )}
              {control.armPending
                ? "处理中"
                : motion?.armed
                  ? "锁定控制"
                  : "解锁控制"}
            </button>
            <button
              type="button"
              className="live-button live-button--quiet"
              disabled={
                control.overridePending ||
                !motion ||
                (!status?.navigation_running && !motion?.manual_override) ||
                (!!motion &&
                  motion.require_manual_arm &&
                  !motion.armed &&
                  !motion.manual_override)
              }
              onClick={() => control.setOverride(!motion?.manual_override)}
            >
              <HandRaisedIcon aria-hidden="true" />
              {control.overridePending
                ? "处理中"
                : motion?.manual_override
                  ? "取消人工接管"
                  : "启用人工接管"}
            </button>
          </div>
          <div className="live-speed-row">
            <SegmentedControl label="速度档位" value={control.speed} disabled={control.cruiseActive}
              options={speedOptions.map((option) => ({ value: option.id, label: option.label }))} onChange={control.setSpeed} />
          </div>
          <div className="live-driving-surface">
            <div className="live-direction-pad" aria-label="方向操控">
              <span />
              <button
                type="button"
                title="前进"
                aria-label="前进"
                disabled={
                  control.pending || control.cruiseActive || control.blocked
                }
                onClick={() => control.send("forward")}
              >
                <ChevronUpIcon />
                <kbd>W</kbd>
              </button>
              <span />
              <button
                type="button"
                title="左转"
                aria-label="左转"
                disabled={
                  control.pending || control.cruiseActive || control.blocked
                }
                onClick={() => control.send("left")}
              >
                <ChevronLeftIcon />
                <kbd>A</kbd>
              </button>
              <button
                type="button"
                className="live-direction-stop"
                title="停止"
                aria-label="停止"
                disabled={control.pending || control.cruisePending !== ""}
                onClick={() =>
                  control.cruiseActive
                    ? control.stopCruise()
                    : control.send("stop")
                }
              >
                <StopIcon />
              </button>
              <button
                type="button"
                title="右转"
                aria-label="右转"
                disabled={
                  control.pending || control.cruiseActive || control.blocked
                }
                onClick={() => control.send("right")}
              >
                <ChevronRightIcon />
                <kbd>D</kbd>
              </button>
              <span />
              <button
                type="button"
                title="后退"
                aria-label="后退"
                disabled={
                  control.pending || control.cruiseActive || control.blocked
                }
                onClick={() => control.send("backward")}
              >
                <ChevronDownIcon />
                <kbd>S</kbd>
              </button>
              <span />
            </div>
          </div>
          <p className="live-control-hint">
            <ShieldCheckIcon aria-hidden="true" />
            <span>{control.hint}</span>
          </p>
          <button
            type="button"
            className="live-emergency"
            disabled={control.pending}
            onClick={control.emergencyStop}
          >
            <span>
              <ExclamationTriangleIcon aria-hidden="true" />
              紧急停车
            </span>
            <span>
              <StopIcon aria-hidden="true" />
            </span>
          </button>

          <div className="live-cruise">
            <div className="live-cruise-heading">
              <div>
                <h3>匀速前进</h3>
                {control.cruiseActive && (
                  <p>{`正在持续行驶 · ${control.cruiseSteering === "left" ? "左修正" : control.cruiseSteering === "right" ? "右修正" : "直行中"}`}</p>
                )}
              </div>
              <button
                type="button"
                className={classNames(
                  "live-cruise-button",
                  control.cruiseActive && "is-running",
                )}
                aria-label={
                  control.cruiseActive ? "停止匀速前进" : "开始匀速前进"
                }
                onClick={() =>
                  control.cruiseActive
                    ? control.stopCruise()
                    : control.startCruise()
                }
                disabled={
                  control.cruisePending !== "" ||
                  !motion ||
                  (!control.cruiseActive && control.blocked)
                }
              >
                {control.cruisePending ? (
                  <ArrowPathIcon aria-hidden="true" />
                ) : control.cruiseActive ? (
                  <PauseIcon aria-hidden="true" />
                ) : (
                  <ArrowRightIcon aria-hidden="true" />
                )}
              </button>
            </div>
            {control.cruiseActive && (
              <div
                className="live-cruise-steering"
                aria-label="匀速前进方向修正"
              >
                {(
                  [
                    {
                      direction: "left",
                      label: "按住左修正",
                      icon: ChevronLeftIcon,
                    },
                    { direction: "center", label: "直行", icon: ChevronUpIcon },
                    {
                      direction: "right",
                      label: "按住右修正",
                      icon: ChevronRightIcon,
                    },
                  ] as const
                ).map(({ direction, label, icon: Glyph }) => (
                  <button
                    type="button"
                    key={direction}
                    aria-label={label}
                    title={label}
                    aria-pressed={control.cruiseSteering === direction}
                    disabled={
                      control.cruisePending === "start" ||
                      control.cruisePending === "stop"
                    }
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.currentTarget.setPointerCapture(event.pointerId);
                      control.steerCruise(direction);
                    }}
                    onPointerUp={(event) => {
                      event.preventDefault();
                      control.steerCruise("center");
                    }}
                    onPointerCancel={() => control.steerCruise("center")}
                  >
                    <Glyph aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
          </div>
          <details className="live-details live-command-details">
            <summary>
              <span>最近控制回执</span>
              <Signal
                tone={control.commandState === "failed" ? "danger" : "neutral"}
              >
                {commandLabel[control.commandState] || control.commandState}
              </Signal>
              <ChevronDownIcon aria-hidden="true" />
            </summary>
            <dl>
              <div>
                <dt>最近命令</dt>
                <dd>
                  {lastCommand
                    ? `${lastCommand.command} / ${lastCommand.speed}`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>线速度 / 角速度</dt>
                <dd>
                  {lastCommand
                    ? `${lastCommand.linear_x.toFixed(3)} / ${lastCommand.angular_z.toFixed(3)}`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>发布模式</dt>
                <dd>
                  {lastCommand
                    ? lastCommand.dry_run
                      ? "模拟发送"
                      : "实车发布"
                    : "—"}
                </dd>
              </div>
            </dl>
          </details>
        </section>
      </div>
      <footer className="live-page-footer">
        <span>
          <ShieldCheckIcon aria-hidden="true" />
          {status?.agent_online
            ? "设备已连接 · 操作前请确认现场安全"
            : "设备未连接 · 等待状态同步"}
        </span>
        <span>
          建图{status?.mapping_running ? "运行中" : "空闲"}
          <i />
          导航{status?.navigation_running ? "运行中" : "空闲"}
        </span>
      </footer>
    </div>
  );
}
