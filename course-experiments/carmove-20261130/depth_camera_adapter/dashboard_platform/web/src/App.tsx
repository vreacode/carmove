import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  ComputerDesktopIcon,
  SunIcon,
  MoonIcon,
} from "@heroicons/react/24/outline";
import {
  ArrowPathIcon,
  BoltIcon,
  ExclamationTriangleIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  StopCircleIcon,
  TrashIcon,
  XMarkIcon,
  ChevronDownIcon,
} from "./components/FlClashIcons";
import { Panel } from "./components/Panel";
import { ConsoleRestart } from "./components/ConsoleRestart";
import { DeleteConfirmationDialog } from "./components/DeleteConfirmationDialog";
import { pgmArrayBufferToDataUrl } from "./mapImage";
import { AlgorithmLibrary } from "./components/AlgorithmLibrary";
import type { Algorithm } from "./algorithms";
import { SidebarMenu, type SidebarTab } from "./components/SidebarMenu";
import { LiveWorkspace } from "./components/LiveWorkspace";
import { AlertsCenter } from "./components/AlertsCenter";
import { useReconnectingWebSocket } from "./hooks/useReconnectingWebSocket";
import { useDeviceStatus } from "./hooks/useDeviceStatus";
import { useMediaGallery } from "./hooks/useMediaGallery";
import { usePolledResource } from "./hooks/usePolledResource";
import { AnimatedNumber, DataMotionProvider } from "./components/DataMotion";
import { ResourceTrends } from "./components/ResourceTrends";
import { useResourceHistory } from "./hooks/useResourceHistory";
import {
  API_BASE,
  apiFetch,
  classNames,
  clearToken,
  formatNumber,
  loadToken,
  saveToken,
  wsUrl,
} from "./lib";
import type {
  ConnectionState,
  LogItem,
  MapEntry,
  MapMetadata,
  MapPoint,
  MediaStatus,
  ModelStatus,
  NavigationState,
  SiyiCameraStatus,
  SystemStatus,
} from "./types";

type LoginResponse = { token: string; username: string };

const workspaceMeta: Record<SidebarTab, { title: string }> = {
  live: { title: "实时监控" },
  navigation: { title: "建图导航" },
  perception: { title: "录像与记录" },
  algorithms: { title: "算法库" },
  diagnostics: { title: "系统诊断" },
  "alerts-inbox": { title: "告警收件箱" },
  "alerts-dashboard": { title: "告警看板" },
};

const workspaceTabs: SidebarTab[] = [
  "live",
  "navigation",
  "perception",
  "algorithms",
  "diagnostics",
  "alerts-inbox",
  "alerts-dashboard",
];

function tabFromHash(hash: string): SidebarTab {
  const candidate = hash.replace(/^#/, "") as SidebarTab;
  return workspaceTabs.includes(candidate) ? candidate : "live";
}

const speedLevels = ["low", "medium", "high"] as const;
const logFilters = ["all", "system", "model", "control"] as const;

function videoModeLabel(mode: "visible_raw" | "ir_raw" | "annotated") {
  if (mode === "visible_raw") return "可见光";
  if (mode === "ir_raw") return "红外";
  return "检测结果";
}

function describeError(error: unknown) {
  const raw = String(error ?? "")
    .replace(/^Error:\s*/i, "")
    .trim();
  if (!raw) return "操作失败，请查看日志。";
  if (raw.includes("invalid credentials"))
    return "登录失败：用户名或密码不正确。";
  if (raw.includes("invalid token") || raw.includes("missing bearer token"))
    return "鉴权失败：请重新登录。";
  if (raw.includes("manual control is locked"))
    return "手动控制已锁定：请先解锁控制。";
  if (raw.includes("navigation is running"))
    return "导航正在运行：如需人工接管，请先启用人工接管。";
  if (raw.includes("base is not ready"))
    return "底盘未就绪：请先启动底盘，并确认 wheeltec_robot、/cmd_vel_safe、/odom 都在线。";
  if (raw.includes("annotated stream is not ready"))
    return "检测结果视频未就绪：请先启动模型。";
  if (raw.includes("recording is already running"))
    return "录像已经在进行中：请先停止当前录像。";
  if (raw.includes("recording is disabled")) return "录像功能当前未启用。";
  if (raw.includes("legacy web recorder is not integrated"))
    return "旧的 localhost:8000 录像页面未接入当前 Dashboard，请使用当前媒体面板。";
  if (raw.includes("snapshot capture failed"))
    return "拍照失败：未能抓取当前视频源。";
  if (raw.includes("snapshot capture timed out"))
    return "拍照超时：请检查 RTSP 源状态。";
  if (raw.includes("map image") && raw.includes("not found"))
    return "地图图像不存在：请确认该地图已正确保存。";
  if (raw.includes("cannot delete the active map"))
    return "当前地图正在建图或导航，停止对应任务后才能删除。";
  if (raw.includes("Map not found:"))
    return "启动导航失败：所选地图不存在，请先确认地图名称或重新保存地图。";
  if (raw.includes("Navigation params file not found:"))
    return "启动导航失败：导航参数文件缺失，请检查部署路径。";
  if (raw.includes("wheeltec_robot not ready"))
    return "启动导航失败：底盘节点未就绪，请先启动底盘。";
  if (raw.includes("/odom not ready"))
    return "启动导航失败：里程计未就绪，请先确认底盘状态。";
  if (
    raw.includes("not ready") &&
    (raw.includes("/lidar_points") || raw.includes("/c16/lslidar_point_cloud"))
  )
    return "启动导航失败：雷达点云未就绪，请检查雷达驱动。";
  if (raw.includes("/map is not ready"))
    return "保存地图失败：当前没有可用的 /map，请先启动建图。";
  if (raw.includes("navigation is not running"))
    return "导航尚未运行：请先启动导航，再发布初始位姿或目标点。";
  if (raw.includes("a navigation goal is already active"))
    return "已有导航目标执行中：请先取消当前目标。";
  if (raw.includes("timed out"))
    return "操作超时：请稍后重试，并检查后端日志。";
  if (raw.includes("stream offer failed"))
    return "视频协商失败：请检查 Agent、RTSP 和网络状态。";
  return raw;
}

function timestampMapName(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `map_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function timestampOutdoorMapName(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `outdoor_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function timestampOutdoorDataName(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `outdoor_data_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function formatDataSize(bytes?: number) {
  if (!bytes) return "0 MB";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

function App() {
  const [token, setToken] = useState(loadToken());
  const [activeTab, setActiveTab] = useState<SidebarTab>(() =>
    tabFromHash(window.location.hash),
  );
  const [navigationRevision, setNavigationRevision] = useState(0);
  const [status, setStatus] = useDeviceStatus(token, {
    onStatus: (payload) => {
      if (payload.current_video_source && !sourceEditedRef.current)
        setSource(payload.current_video_source);
      if (payload.current_model && !modelSelectionEditedRef.current)
        setSelectedModel(payload.current_model);
      if (!mapDefaultLoadedRef.current) {
        mapDefaultLoadedRef.current = true;
        preferredMapRef.current = payload.current_map_name || "";
        if (payload.current_map_name && !mapSelectionEditedRef.current) {
          setSelectedMapName(payload.current_map_name);
          if (!mapNameEditedRef.current)
            setMapNameInput(payload.current_map_name);
        }
      }
      setVideoSourceMode((current) =>
        payload.current_video_mode === "visible_raw" &&
        current === "annotated" &&
        !payload.model_status?.running
          ? "visible_raw"
          : current,
      );
    },
    onError: (err) => setError(describeError(err)),
    onDisconnect: () =>
      setVideoState((current) =>
        current === "connected" ? "reconnecting" : current,
      ),
  });
  const resourceHistory = useResourceHistory(status);
  const [cameraStatus, setCameraStatus] = useState<SiyiCameraStatus | null>(
    null,
  );
  const [gimbalPending, setGimbalPending] = useState(false);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [selectedModel, setSelectedModel] = useState("helmet");
  const [source, setSource] = useState("");
  const [parkingEnabled, setParkingEnabled] = useState(false);
  const [parkingZoneInput, setParkingZoneInput] = useState(
    "0.25, 0.25, 0.75, 0.90",
  );
  const [parkingDwellInput, setParkingDwellInput] = useState("5");
  const [videoSourceMode, setVideoSourceMode] = useState<
    "visible_raw" | "ir_raw" | "annotated"
  >("visible_raw");
  const [speed, setSpeed] = useState<(typeof speedLevels)[number]>("medium");
  const [commandState, setCommandState] = useState("idle");
  const [logFilter, setLogFilter] =
    useState<(typeof logFilters)[number]>("all");
  const [videoState, setVideoState] = useState<ConnectionState>("idle");
  const [maps, setMaps] = useState<MapEntry[]>([]);
  const [selectedMapName, setSelectedMapName] = useState("");
  const [mapMetadata, setMapMetadata] = useState<MapMetadata | null>(null);
  const [mapImageUrl, setMapImageUrl] = useState("");
  const [mapNameInput, setMapNameInput] = useState("");
  const [mappingWorkspace, setMappingWorkspace] = useState<
    "indoor" | "outdoor"
  >("indoor");
  const [outdoorBackend, setOutdoorBackend] = useState<"glim" | "fastlio2">(
    "glim",
  );
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState("");
  const [mapLoadRevision, setMapLoadRevision] = useState(0);
  const [navigationState, setNavigationState] =
    useState<NavigationState | null>(null);
  const [mapPointMode, setMapPointMode] = useState<"none" | "initial" | "goal">(
    "none",
  );
  const [initialPoint, setInitialPoint] = useState<MapPoint | null>(null);
  const [goalPoint, setGoalPoint] = useState<MapPoint | null>(null);
  const [initialYawInput, setInitialYawInput] = useState("0");
  const [goalYawInput, setGoalYawInput] = useState("0");
  const [navigationPending, setNavigationPending] = useState<
    "" | "initial" | "goal" | "cancel"
  >("");
  const [mediaStatus, setMediaStatus] = useState<MediaStatus | null>(null);
  const [mediaStatusError, setMediaStatusError] = useState("");
  const [mediaRefreshPending, setMediaRefreshPending] = useState(false);
  const mediaGallery = useMediaGallery(token);
  const mediaItems = mediaGallery.items;
  const [mediaPending, setMediaPending] = useState<
    "" | "record-start" | "record-stop" | "snapshot"
  >("");
  const galleryLoading = mediaGallery.loading !== "" || mediaRefreshPending;
  const [mediaTab, setMediaTab] = useState<"gallery" | "events">("gallery");
  const [loginForm, setLoginForm] = useState({
    username: "admin",
    password: "",
  });
  const [error, setError] = useState("");
  const [loginPending, setLoginPending] = useState(false);
  const [modelPending, setModelPending] = useState<
    "" | "start" | "restart" | "stop"
  >("");
  const [presetPending, setPresetPending] = useState("");
  const [controlPending, setControlPending] = useState(false);
  const [cruisePending, setCruisePending] = useState<
    "" | "start" | "stop" | "steer"
  >("");
  const [armPending, setArmPending] = useState(false);
  const [overridePending, setOverridePending] = useState(false);
  const [basePending, setBasePending] = useState<"" | "start" | "stop">("");
  const [modePending, setModePending] = useState<"" | "dry_run" | "real">("");
  const [refreshingMaps, setRefreshingMaps] = useState(false);
  const [deletingMapName, setDeletingMapName] = useState("");
  const [mapToDelete, setMapToDelete] = useState<string | null>(null);
  const mapListRefreshRef = useRef<HTMLButtonElement>(null);
  const [useFallback, setUseFallback] = useState(false);
  const cruiseSteeringRequestRef = useRef<Promise<void> | null>(null);
  const cruiseSteeringDesiredRef = useRef<"center" | "left" | "right">(
    "center",
  );
  const modelSelectionEditedRef = useRef(false);
  const sourceEditedRef = useRef(false);
  const mapDefaultLoadedRef = useRef(false);
  const preferredMapRef = useRef("");
  const mapSelectionEditedRef = useRef(false);
  const mapNameEditedRef = useRef(false);
  const mapListRequestRef = useRef<AbortController | null>(null);

  function chooseMap(name: string) {
    mapSelectionEditedRef.current = true;
    mapNameEditedRef.current = true;
    setSelectedMapName(name);
    setMapNameInput(name);
  }

  function chooseSource(value: string) {
    sourceEditedRef.current = true;
    setSource(value);
  }

  function chooseModel(modelId: string) {
    modelSelectionEditedRef.current = true;
    setSelectedModel(modelId);
  }

  function loadAlgorithmModel(modelId: string) {
    chooseModel(modelId);
    setParkingEnabled(false);
    setVideoSourceMode(
      status?.model_status?.running && status.model_status.model_id === modelId
        ? "annotated"
        : "visible_raw",
    );
    selectTab("live");
  }

  function openAlgorithmPipeline(algorithm: Algorithm) {
    if (algorithm.category === "mapping" && !status?.mapping_running) {
      setMappingWorkspace(
        algorithm.mappingBackend === "slam_toolbox" ? "indoor" : "outdoor",
      );
      if (
        algorithm.mappingBackend === "glim" ||
        algorithm.mappingBackend === "fastlio2"
      )
        setOutdoorBackend(algorithm.mappingBackend);
    }
    selectTab("navigation");
  }

  function selectTab(tab: SidebarTab) {
    setNavigationRevision((revision) => revision + 1);
    setActiveTab(tab);
    if (window.location.hash !== `#${tab}`) {
      window.history.pushState({ workspace: tab }, "", `#${tab}`);
    }
  }

  const activeWorkspace = workspaceMeta[activeTab];
  useEffect(() => {
    document.title = `${activeWorkspace.title} - CarMove 无人设备控制台`;
  }, [activeWorkspace.title]);

  useEffect(() => {
    if (status?.mapping_mode === "outdoor_3d") setMappingWorkspace("outdoor");
  }, [status?.mapping_mode]);

  useEffect(() => {
    if (
      status?.mapping_backend === "glim" ||
      status?.mapping_backend === "fastlio2"
    ) {
      setOutdoorBackend(status.mapping_backend);
    }
  }, [status?.mapping_backend]);

  useEffect(() => {
    const syncWorkspaceFromUrl = () =>
      setActiveTab(tabFromHash(window.location.hash));
    window.addEventListener("hashchange", syncWorkspaceFromUrl);
    window.addEventListener("popstate", syncWorkspaceFromUrl);
    if (window.location.hash !== `#${activeTab}`) {
      window.history.replaceState(
        { workspace: activeTab },
        "",
        `#${activeTab}`,
      );
    }
    return () => {
      window.removeEventListener("hashchange", syncWorkspaceFromUrl);
      window.removeEventListener("popstate", syncWorkspaceFromUrl);
    };
  }, [activeTab]);

  const filteredLogs = useMemo(() => {
    if (logFilter === "all") return logs;
    return logs.filter((item) => item.channel === logFilter);
  }, [logs, logFilter]);

  const manualControlBlocked =
    !!status?.motion_state &&
    ((status.motion_state.require_manual_arm && !status.motion_state.armed) ||
      status.motion_state.nav_lockout);
  const cruiseActive = status?.motion_state?.cruise_active ?? false;
  const cruiseSteering = status?.motion_state?.cruise_steering ?? "center";
  const baseReady =
    !!status?.base_status?.wheeltec_robot_online &&
    !!status?.base_status?.cmd_vel_subscriber_online &&
    !!status?.base_status?.odom_online;
  const controlHint = !status?.motion_state
    ? "控制状态加载中。"
    : status.motion_state.last_error
      ? describeError(status.motion_state.last_error)
      : status.motion_state.require_manual_arm && !status.motion_state.armed
        ? "手动控制当前处于锁定状态。"
        : status.motion_state.nav_lockout &&
            !status.motion_state.manual_override
          ? "导航运行中，手动控制已被锁定。需要人工接管时，请点击“启用人工接管”。"
          : status.motion_state.mode !== "real"
            ? "当前为 dry-run 模式，控制命令不会真正下发到底盘。"
            : "当前可以进行手动控制。";

  useReconnectingWebSocket({
    enabled: !!token,
    url: wsUrl("/ws/logs", token),
    onMessage: (event) => {
      const item = JSON.parse(event.data) as LogItem;
      setLogs((prev) => [...prev.slice(-299), item]);
    },
  });

  usePolledResource<SiyiCameraStatus>({
    token,
    path: "/api/camera/status",
    interval: 5000,
    onValue: setCameraStatus,
    onError: (err) =>
      setCameraStatus({
        enabled: true,
        connected: false,
        error: describeError(err),
      }),
  });

  useEffect(() => {
    if (!token || !cruiseActive) return;
    let cancelled = false;
    const heartbeat = () => {
      void apiFetch<SystemStatus["motion_state"]>(
        "/api/control/cruise/heartbeat",
        token,
        { method: "POST" },
      )
        .then((payload) => {
          if (!cancelled && payload) {
            setStatus((prev) =>
              prev ? { ...prev, motion_state: payload } : prev,
            );
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(describeError(err));
            setStatus((prev) =>
              prev && prev.motion_state
                ? {
                    ...prev,
                    motion_state: {
                      ...prev.motion_state,
                      cruise_active: false,
                      cruise_speed: null,
                      cruise_steering: "center",
                    },
                  }
                : prev,
            );
          }
        });
    };
    heartbeat();
    const timer = window.setInterval(heartbeat, 200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [token, cruiseActive]);

  useEffect(() => {
    if (!token) return;
    void refreshMaps();
    return () => {
      mapListRequestRef.current?.abort();
      mapListRequestRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    setMediaStatus(null);
    setMediaStatusError("");
  }, [token]);

  const mediaStatusPoll = usePolledResource<MediaStatus>({
    token,
    path: "/api/media/status",
    interval: 5000,
    enabled: activeTab === "perception",
    onValue: (payload) => {
      setMediaStatus(payload);
      setMediaStatusError("");
    },
    onError: (err) => setMediaStatusError(describeError(err)),
  });

  useEffect(() => {
    const request = new AbortController();
    setMapMetadata(null);
    setMapImageUrl("");
    setInitialPoint(null);
    setGoalPoint(null);
    setMapPointMode("none");
    setMapError("");
    if (!token || !selectedMapName) {
      setMapLoading(false);
      return;
    }
    setMapLoading(true);
    void loadMap(selectedMapName, request.signal)
      .then(({ metadata, imageUrl }) => {
        if (request.signal.aborted) return;
        setMapMetadata(metadata);
        setMapImageUrl(imageUrl);
      })
      .catch((err) => {
        if (!request.signal.aborted) setMapError(describeError(err));
      })
      .finally(() => {
        if (!request.signal.aborted) setMapLoading(false);
      });
    return () => request.abort();
  }, [token, selectedMapName, mapLoadRevision]);

  const navigationPoll = usePolledResource<NavigationState>({
    token,
    path: "/api/navigation/status",
    interval: 1500,
    enabled: activeTab === "navigation",
    onValue: setNavigationState,
    onError: () => setNavigationState(null),
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !token ||
        activeTab !== "live" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        document.querySelector("dialog[open]")
      )
        return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, button, a, summary, [contenteditable=true]",
        )
      )
        return;
      if (event.repeat) return;
      const keyMap: Record<string, string> = {
        w: "forward",
        s: "backward",
        a: "left",
        d: "right",
        " ": "stop",
      };
      const command = keyMap[event.key.toLowerCase()];
      if (!command) return;
      event.preventDefault();
      void sendControl(command);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [token, speed, activeTab]);

  async function login() {
    try {
      setLoginPending(true);
      setError("");
      const result = await apiFetch<LoginResponse>("/api/auth/login", "", {
        method: "POST",
        body: JSON.stringify(loginForm),
      });
      saveToken(result.token);
      setToken(result.token);
      setError("");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoginPending(false);
    }
  }

  async function runModel(action: "start" | "restart") {
    try {
      setModelPending(action);
      setError("");
      let parkingPayload: Record<string, unknown> = {};
      if (parkingEnabled) {
        const parkingZone = parkingZoneInput
          .split(",")
          .map((value) => Number(value.trim()));
        const dwellSeconds = Number(parkingDwellInput);
        const validZone =
          parkingZone.length === 4 &&
          parkingZone.every(
            (value) => Number.isFinite(value) && value >= 0 && value <= 1,
          ) &&
          parkingZone[0] < parkingZone[2] &&
          parkingZone[1] < parkingZone[3];
        if (!validZone) {
          setError(
            "违停区域格式无效：请输入 0 到 1 之间的 x1,y1,x2,y2，且右下角必须大于左上角。",
          );
          return;
        }
        if (
          !Number.isFinite(dwellSeconds) ||
          dwellSeconds < 0 ||
          dwellSeconds > 3600
        ) {
          setError("违停停留时间必须在 0 到 3600 秒之间。");
          return;
        }
        parkingPayload = {
          parking_zone: parkingZone,
          parking_dwell_seconds: dwellSeconds,
        };
      }
      const response = await apiFetch<{ model_status: ModelStatus }>(
        `/api/model/${action}`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            model_id: selectedModel,
            source,
            view: false,
            annotate: true,
            ...parkingPayload,
          }),
        },
      );
      receiveModelStatus(response);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setModelPending("");
    }
  }

  function receiveModelStatus(response: { model_status?: ModelStatus }) {
    const modelStatus = response?.model_status;
    if (typeof modelStatus?.running !== "boolean") return;
    setStatus((current) =>
      current
        ? {
            ...current,
            model_status: modelStatus,
            current_model:
              modelStatus.running && modelStatus.model_id
                ? modelStatus.model_id
                : current.current_model,
          }
        : current,
    );
  }

  async function stopModel() {
    try {
      setModelPending("stop");
      setError("");
      const response = await apiFetch<{ model_status: ModelStatus }>(
        "/api/model/stop",
        token,
        { method: "POST" },
      );
      receiveModelStatus(response);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setModelPending("");
    }
  }

  async function sendControl(command: string) {
    try {
      setControlPending(true);
      setCommandState("sent");
      setError("");
      await apiFetch("/api/control/send", token, {
        method: "POST",
        body: JSON.stringify({ command, speed }),
      });
      setCommandState("acked");
    } catch (err) {
      setCommandState("failed");
      setError(describeError(err));
    } finally {
      setControlPending(false);
    }
  }

  async function startCruise() {
    try {
      cruiseSteeringDesiredRef.current = "center";
      setCruisePending("start");
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/cruise/start",
        token,
        {
          method: "POST",
          body: JSON.stringify({ speed }),
        },
      );
      setStatus((prev) =>
        prev && payload ? { ...prev, motion_state: payload } : prev,
      );
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCruisePending("");
    }
  }

  async function stopCruise() {
    try {
      cruiseSteeringDesiredRef.current = "center";
      setCruisePending("stop");
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/cruise/stop",
        token,
        { method: "POST" },
      );
      setStatus((prev) =>
        prev && payload ? { ...prev, motion_state: payload } : prev,
      );
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCruisePending("");
    }
  }

  async function steerCruise(direction: "center" | "left" | "right") {
    if (!cruiseActive) return;
    cruiseSteeringDesiredRef.current = direction;
    if (cruiseSteeringRequestRef.current) return;
    const request = (async () => {
      while (cruiseActive) {
        const nextDirection = cruiseSteeringDesiredRef.current;
        try {
          setError("");
          const payload = await apiFetch<SystemStatus["motion_state"]>(
            "/api/control/cruise/steer",
            token,
            {
              method: "POST",
              body: JSON.stringify({ direction: nextDirection }),
            },
          );
          setStatus((prev) =>
            prev && payload ? { ...prev, motion_state: payload } : prev,
          );
        } catch (err) {
          setError(describeError(err));
          break;
        }
        if (cruiseSteeringDesiredRef.current === nextDirection) break;
      }
    })();
    cruiseSteeringRequestRef.current = request;
    try {
      await request;
    } finally {
      if (cruiseSteeringRequestRef.current === request)
        cruiseSteeringRequestRef.current = null;
    }
  }

  async function setControlArm(armed: boolean) {
    try {
      setArmPending(true);
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/arm",
        token,
        {
          method: "POST",
          body: JSON.stringify({ armed }),
        },
      );
      setStatus((prev) => (prev ? { ...prev, motion_state: payload } : prev));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setArmPending(false);
    }
  }

  async function setManualOverride(enabled: boolean) {
    try {
      setOverridePending(true);
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/manual-override",
        token,
        {
          method: "POST",
          body: JSON.stringify({ enabled }),
        },
      );
      setStatus((prev) => (prev ? { ...prev, motion_state: payload } : prev));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setOverridePending(false);
    }
  }

  async function setMotionMode(mode: "dry_run" | "real") {
    try {
      if (
        mode === "real" &&
        !window.confirm(
          "确认切换到 real 模式？仅在底盘已启动、架空或场地安全时使用。",
        )
      ) {
        return;
      }
      setModePending(mode);
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/mode",
        token,
        {
          method: "POST",
          body: JSON.stringify({ mode }),
        },
      );
      setStatus((prev) => (prev ? { ...prev, motion_state: payload } : prev));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setModePending("");
    }
  }

  async function setBasePower(action: "start" | "stop") {
    try {
      setBasePending(action);
      setError("");
      const payload = await apiFetch<SystemStatus["base_status"]>(
        `/api/base/${action}`,
        token,
        {
          method: "POST",
        },
      );
      setStatus((prev) =>
        prev ? { ...prev, base_status: payload ?? prev.base_status } : prev,
      );
      const fresh = await apiFetch<SystemStatus>("/api/system/status", token);
      setStatus(fresh);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBasePending("");
    }
  }

  async function emergencyStop() {
    try {
      setControlPending(true);
      setCommandState("sent");
      setError("");
      const payload = await apiFetch<SystemStatus["motion_state"]>(
        "/api/control/emergency-stop",
        token,
        {
          method: "POST",
        },
      );
      setStatus((prev) => (prev ? { ...prev, motion_state: payload } : prev));
      setCommandState("acked");
    } catch (err) {
      setCommandState("failed");
      setError(describeError(err));
    } finally {
      setControlPending(false);
    }
  }

  async function pulseGimbal(yawSpeed: number, pitchSpeed: number) {
    try {
      setGimbalPending(true);
      setError("");
      await apiFetch("/api/camera/gimbal/pulse", token, {
        method: "POST",
        body: JSON.stringify({
          yaw_speed: yawSpeed,
          pitch_speed: pitchSpeed,
          duration_ms: 250,
        }),
      });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setGimbalPending(false);
    }
  }

  async function stopGimbal() {
    try {
      setGimbalPending(true);
      setError("");
      await apiFetch("/api/camera/gimbal/stop", token, { method: "POST" });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setGimbalPending(false);
    }
  }

  async function centerGimbal() {
    try {
      setGimbalPending(true);
      setError("");
      await apiFetch("/api/camera/gimbal/center", token, { method: "POST" });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setGimbalPending(false);
    }
  }

  async function runPreset(name: string, mapNameOverride = "") {
    try {
      setPresetPending(name);
      setError("");
      const requestedMapName =
        mapNameOverride ||
        mapNameInput ||
        selectedMapName ||
        status?.current_map_name ||
        "gmap_map";
      let baseStart: Promise<SystemStatus["base_status"]> | null = null;
      if (
        name === "start_mapping" ||
        name === "start_navigation" ||
        name === "start_exploration"
      ) {
        const current = await apiFetch<SystemStatus>(
          "/api/system/status",
          token,
        );
        const isBaseReady = (candidate: SystemStatus) =>
          !!candidate.base_status?.wheeltec_robot_online &&
          !!candidate.base_status?.cmd_vel_subscriber_online &&
          !!candidate.base_status?.odom_online;
        if (!isBaseReady(current)) {
          baseStart = apiFetch<SystemStatus["base_status"]>(
            "/api/base/start",
            token,
            { method: "POST" },
          );
        }
      }
      await apiFetch("/api/preset/run", token, {
        method: "POST",
        body: JSON.stringify({
          name,
          variables: { map_name: requestedMapName },
        }),
      });
      if (baseStart) {
        const startedBase = await baseStart;
        if (
          !startedBase?.wheeltec_robot_online ||
          !startedBase?.cmd_vel_subscriber_online ||
          !startedBase?.odom_online
        ) {
          throw new Error(
            startedBase?.last_error ||
              "底盘启动后仍未就绪，请在系统诊断中查看底盘日志。",
          );
        }
      }
      await new Promise((resolve) =>
        window.setTimeout(resolve, name === "start_navigation" ? 1200 : 400),
      );
      const fresh = await apiFetch<SystemStatus>("/api/system/status", token);
      setStatus(fresh);
      if (name === "save_map") {
        await refreshMaps();
        setSelectedMapName(requestedMapName);
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPresetPending("");
    }
  }

  async function startMappingWithTimestamp() {
    const generatedName = timestampMapName();
    setMapNameInput(generatedName);
    await runPreset("start_mapping", generatedName);
  }

  async function startExplorationWithTimestamp() {
    const generatedName = timestampMapName();
    setMapNameInput(generatedName);
    await runPreset("start_exploration", generatedName);
  }

  async function startOutdoorMappingWithTimestamp() {
    const generatedName = timestampOutdoorMapName();
    setMapNameInput(generatedName);
    await runPreset(
      outdoorBackend === "glim"
        ? "start_glim_mapping"
        : "start_outdoor_mapping",
      generatedName,
    );
  }

  async function saveOutdoorMap() {
    const activeBackend =
      status?.mapping_backend === "glim" ? "glim" : "fastlio2";
    await runPreset(
      activeBackend === "glim" ? "save_glim_map" : "save_outdoor_map",
    );
  }

  async function stopOutdoorMapping() {
    const activeBackend =
      status?.mapping_backend === "glim" ? "glim" : "fastlio2";
    await runPreset(
      activeBackend === "glim" ? "stop_glim_mapping" : "stop_outdoor_mapping",
    );
  }

  async function startOutdoorRecordingWithTimestamp() {
    const generatedName = timestampOutdoorDataName();
    await runPreset("start_outdoor_recording", generatedName);
  }

  async function deleteMap(mapName: string) {
    try {
      setDeletingMapName(mapName);
      setError("");
      if (
        status?.current_map_name === mapName &&
        (status.mapping_running || status.navigation_running)
      ) {
        throw new Error("这张地图正在使用，请停止相关任务后再删除。");
      }
      await apiFetch(`/api/maps/${encodeURIComponent(mapName)}`, token, {
        method: "DELETE",
      });
      mapListRequestRef.current?.abort();
      mapListRequestRef.current = null;
      setRefreshingMaps(false);
      const remaining = maps.filter((item) => item.name !== mapName);
      setMaps((current) => current.filter((item) => item.name !== mapName));
      if (selectedMapName === mapName) {
        const replacement = remaining[0]?.name || "";
        setSelectedMapName(replacement);
        setMapNameInput(replacement);
        setMapMetadata(null);
        setMapImageUrl("");
        setInitialPoint(null);
        setGoalPoint(null);
      }
    } catch (err) {
      throw new Error(describeError(err));
    } finally {
      setDeletingMapName("");
    }
  }

  async function refreshMaps() {
    mapListRequestRef.current?.abort();
    const controller = new AbortController();
    mapListRequestRef.current = controller;
    setRefreshingMaps(true);
    try {
      const payload = await apiFetch<{ items: MapEntry[] }>(
        "/api/maps",
        token,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setMaps(payload.items);
      const preferred = preferredMapRef.current || payload.items[0]?.name || "";
      if (!mapSelectionEditedRef.current && preferred) {
        setSelectedMapName((current) => current || preferred);
        if (!mapNameEditedRef.current)
          setMapNameInput((current) => current || preferred);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(describeError(err));
    } finally {
      if (mapListRequestRef.current === controller) {
        mapListRequestRef.current = null;
        setRefreshingMaps(false);
      }
    }
  }

  async function refreshMedia(statusOnly = false) {
    if (mediaRefreshPending) return;
    setMediaRefreshPending(true);
    try {
      await Promise.all([
        statusOnly ? Promise.resolve() : mediaGallery.refresh(),
        mediaStatusPoll.refresh(),
      ]);
    } finally {
      setMediaRefreshPending(false);
    }
  }

  async function startRecording() {
    try {
      setMediaPending("record-start");
      setError("");
      const streamMode =
        videoSourceMode === "ir_raw" ? "ir_raw" : "visible_raw";
      const payload = await apiFetch<MediaStatus>(
        "/api/media/recording/start",
        token,
        {
          method: "POST",
          body: JSON.stringify({ stream_mode: streamMode }),
        },
      );
      mediaStatusPoll.receive(payload);
      void mediaGallery.refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setMediaPending("");
    }
  }

  async function stopRecording() {
    try {
      setMediaPending("record-stop");
      setError("");
      const payload = await apiFetch<MediaStatus>(
        "/api/media/recording/stop",
        token,
        {
          method: "POST",
        },
      );
      mediaStatusPoll.receive(payload);
      void mediaGallery.refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setMediaPending("");
    }
  }

  async function takeSnapshot() {
    try {
      setMediaPending("snapshot");
      setError("");
      await apiFetch("/api/media/snapshot", token, {
        method: "POST",
        body: JSON.stringify({ stream_mode: videoSourceMode }),
      });
      void mediaGallery.refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setMediaPending("");
    }
  }

  async function loadMap(mapName: string, signal: AbortSignal) {
    const [metadata, response] = await Promise.all([
      apiFetch<MapMetadata>(`/api/maps/${encodeURIComponent(mapName)}`, token, {
        signal,
      }),
      fetch(`${API_BASE}/api/maps/${encodeURIComponent(mapName)}/pgm`, {
        signal,
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]);
    if (!response.ok) throw new Error("地图图像加载失败，请重试。");
    if (
      metadata.name !== mapName ||
      !Number.isFinite(metadata.resolution) ||
      metadata.resolution <= 0 ||
      !Array.isArray(metadata.origin) ||
      metadata.origin.length < 3 ||
      metadata.origin.some((n) => !Number.isFinite(n))
    ) {
      throw new Error("地图元数据无效，请检查地图文件。");
    }
    const buffer = await response.arrayBuffer();
    return { metadata, imageUrl: pgmArrayBufferToDataUrl(buffer, metadata) };
  }

  const mapReady =
    !mapLoading && !!mapImageUrl && mapMetadata?.name === selectedMapName;

  function mapPointFromEvent(
    event: MouseEvent<HTMLDivElement>,
  ): MapPoint | null {
    if (
      !mapReady ||
      !mapMetadata?.width ||
      !mapMetadata.height ||
      !mapMetadata.resolution ||
      mapMetadata.origin.length < 2
    )
      return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const pixelX = Math.max(
      0,
      Math.min(
        mapMetadata.width,
        ((event.clientX - rect.left) / rect.width) * mapMetadata.width,
      ),
    );
    const pixelY = Math.max(
      0,
      Math.min(
        mapMetadata.height,
        ((event.clientY - rect.top) / rect.height) * mapMetadata.height,
      ),
    );
    const originX = mapMetadata.origin[0];
    const originY = mapMetadata.origin[1];
    const yaw = Number(
      mapPointMode === "initial" ? initialYawInput : goalYawInput,
    );
    return {
      x: originX + pixelX * mapMetadata.resolution,
      y: originY + (mapMetadata.height - pixelY) * mapMetadata.resolution,
      yaw: Number.isFinite(yaw) ? (yaw * Math.PI) / 180 : 0,
      frame_id: "map",
    };
  }

  function mapPointPosition(point: MapPoint | null) {
    if (
      !point ||
      !mapMetadata?.width ||
      !mapMetadata.height ||
      !mapMetadata.resolution ||
      mapMetadata.origin.length < 2
    )
      return null;
    const pixelX = (point.x - mapMetadata.origin[0]) / mapMetadata.resolution;
    const pixelY =
      mapMetadata.height -
      (point.y - mapMetadata.origin[1]) / mapMetadata.resolution;
    return {
      left: `${Math.max(0, Math.min(100, (pixelX / mapMetadata.width) * 100))}%`,
      top: `${Math.max(0, Math.min(100, (pixelY / mapMetadata.height) * 100))}%`,
    };
  }

  function handleMapClick(event: MouseEvent<HTMLDivElement>) {
    if (!mapReady || mapPointMode === "none") return;
    const point = mapPointFromEvent(event);
    if (!point) return;
    if (mapPointMode === "initial") setInitialPoint(point);
    if (mapPointMode === "goal") setGoalPoint(point);
  }

  async function publishInitialPose() {
    if (!mapReady || !initialPoint) return;
    try {
      setNavigationPending("initial");
      setError("");
      await apiFetch("/api/navigation/initial-pose", token, {
        method: "POST",
        body: JSON.stringify(initialPoint),
      });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setNavigationPending("");
    }
  }

  async function sendNavigationGoal() {
    if (!mapReady || !goalPoint) return;
    try {
      setNavigationPending("goal");
      setError("");
      const payload = await apiFetch<NavigationState>(
        "/api/navigation/goal",
        token,
        { method: "POST", body: JSON.stringify(goalPoint) },
      );
      navigationPoll.receive(payload);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setNavigationPending("");
    }
  }

  async function cancelNavigationGoal() {
    try {
      setNavigationPending("cancel");
      setError("");
      const payload = await apiFetch<NavigationState>(
        "/api/navigation/goal/cancel",
        token,
        { method: "POST" },
      );
      navigationPoll.receive(payload);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setNavigationPending("");
    }
  }

  function logout() {
    modelSelectionEditedRef.current = false;
    sourceEditedRef.current = false;
    mapDefaultLoadedRef.current = false;
    preferredMapRef.current = "";
    mapSelectionEditedRef.current = false;
    mapNameEditedRef.current = false;
    setMaps([]);
    setSelectedMapName("");
    setMapNameInput("");
    setSource("");
    clearToken();
    setToken("");
    setStatus(null);
    setLogs([]);
  }

  if (!token) {
    return (
      <div className="dashboard-workspace workspace-login">
        <form
          className="workspace-login-card"
          onSubmit={(event) => {
            event.preventDefault();
            if (!loginPending) void login();
          }}
        >
          <div className="mb-8">
            <p className="text-sm uppercase tracking-[0.15em] text-accent-600">
              CarMove / Console
            </p>
            <h1 className="mt-3 text-3xl font-semibold text-primary">
              登录控制台
            </h1>
            <p className="mt-2 text-sm text-muted">输入账号后进入系统。</p>
          </div>
          <div className="space-y-4">
            <input
              className="w-full rounded-xl border border-base bg-card px-4 py-3 text-secondary outline-none ring-accent-300 transition focus:ring-2"
              placeholder="用户名"
              aria-label="用户名"
              autoComplete="username"
              required
              disabled={loginPending}
              value={loginForm.username}
              onChange={(event) =>
                setLoginForm((prev) => ({
                  ...prev,
                  username: event.target.value,
                }))
              }
            />
            <input
              type="password"
              className="w-full rounded-xl border border-base bg-card px-4 py-3 text-secondary outline-none ring-accent-300 transition focus:ring-2"
              placeholder="密码"
              aria-label="密码"
              autoComplete="current-password"
              required
              disabled={loginPending}
              value={loginForm.password}
              onChange={(event) =>
                setLoginForm((prev) => ({
                  ...prev,
                  password: event.target.value,
                }))
              }
            />
            <button
              type="submit"
              disabled={loginPending}
              className="w-full rounded-lg bg-accent-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-accent-700 disabled:opacity-60"
            >
              {loginPending ? "登录中..." : "登录"}
            </button>
            {error ? (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            ) : null}
          </div>
        </form>
      </div>
    );
  }

  return (
    <div
      className={classNames(
        "dashboard-workspace",
        activeTab === "live" && "is-live",
      )}
    >
      <SidebarMenu activeTab={activeTab} onChange={selectTab} status={status}
        utilities={
          <div className="sidebar-footer-actions">
            <ThemeToggle />
            <button onClick={logout} className="workspace-logout">退出登录</button>
          </div>
        }
      />
      <main className="workspace-main">
        <DataMotionProvider revision={`${activeTab}:${navigationRevision}`}>
          <div className="workspace-content">
            <header className="workspace-heading">
              <div>
                <div className="mt-2 flex items-end gap-3">
                  <h1 className="workspace-title">{activeWorkspace.title}</h1>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">

                {status?.mapping_running && (
                  <StatusPill tone="good">建图中</StatusPill>
                )}
                {status?.navigation_running && (
                  <StatusPill tone="good">导航中</StatusPill>
                )}
              </div>
            </header>

            <div className="space-y-5">
              {activeTab !== "live" && error && (
                <div className="workspace-error" role="alert">
                  <span>{error}</span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="关闭错误提示"
                    onClick={() => setError("")}
                  >
                    <XMarkIcon aria-hidden="true" />
                  </button>
                </div>
              )}
              {activeTab === "algorithms" ? (
                <AlgorithmLibrary
                  status={status}
                  pending={!!modelPending}
                  onLoadModel={loadAlgorithmModel}
                  onOpenPipeline={openAlgorithmPipeline}
                />
              ) : null}
              {activeTab === "live" ? (
                <LiveWorkspace
                  token={token}
                  status={status}
                  error={error}
                  resourceHistory={resourceHistory}
                  video={{
                    mode: videoSourceMode,
                    setMode: setVideoSourceMode,
                    useFallback,
                    toggleFallback: () => setUseFallback((prev) => !prev),
                    onStateChange: setVideoState,
                  }}
                  model={{
                    selected: selectedModel,
                    choose: chooseModel,
                    source,
                    setSource: chooseSource,
                    pending: modelPending,
                    run: (action) => void runModel(action),
                    stop: () => void stopModel(),
                    parkingEnabled,
                    setParkingEnabled,
                    parkingZone: parkingZoneInput,
                    setParkingZone: setParkingZoneInput,
                    parkingDwell: parkingDwellInput,
                    setParkingDwell: setParkingDwellInput,
                  }}
                  control={{
                    speed,
                    setSpeed,
                    pending: controlPending,
                    armPending,
                    overridePending,
                    cruisePending,
                    cruiseActive,
                    cruiseSteering,
                    blocked: manualControlBlocked,
                    hint: controlHint,
                    commandState,
                    send: (command) => void sendControl(command),
                    setArmed: (armed) => void setControlArm(armed),
                    setOverride: (enabled) => void setManualOverride(enabled),
                    startCruise: () => void startCruise(),
                    stopCruise: () => void stopCruise(),
                    steerCruise: (direction) => void steerCruise(direction),
                    emergencyStop: () => void emergencyStop(),
                  }}
                />
              ) : null}

              {activeTab === "navigation" ? (
                <div
                  id="section-navigation"
                  className="grid gap-5 xl:grid-cols-12"
                >
                  <div className="h-full xl:col-span-4">
                    <Panel title="建图与导航" className="h-full min-h-[560px]">
                      <div className="flex h-full flex-col">
                        <div className="mb-5 grid grid-cols-2 gap-4">
                          <StatCard
                            label="当前地图"
                            value={
                              status?.current_map_name ||
                              selectedMapName ||
                              "--"
                            }
                          />
                          <StatCard
                            label="建图状态"
                            value={
                              status?.mapping_running ? "运行中" : "未运行"
                            }
                          />
                          <StatCard
                            label="导航状态"
                            value={
                              status?.navigation_running ? "运行中" : "未运行"
                            }
                          />
                          <StatCard
                            label="自主探索"
                            value={
                              status?.exploration_running
                                ? status.exploration_state || "running"
                                : status?.exploration_state || "idle"
                            }
                          />
                        </div>
                        <div className="mb-5 grid grid-cols-2 rounded-xl border border-base bg-panel p-1">
                          <button
                            type="button"
                            onClick={() => setMappingWorkspace("indoor")}
                            className={classNames(
                              "rounded-lg px-3 py-2.5 text-sm font-medium transition",
                              mappingWorkspace === "indoor"
                                ? "bg-card text-primary shadow-sm"
                                : "text-muted hover:text-secondary",
                            )}
                          >
                            室内 2D
                          </button>
                          <button
                            type="button"
                            onClick={() => setMappingWorkspace("outdoor")}
                            className={classNames(
                              "rounded-lg px-3 py-2.5 text-sm font-medium transition",
                              mappingWorkspace === "outdoor"
                                ? "bg-slate-900 text-white shadow-sm"
                                : "text-muted hover:text-secondary",
                            )}
                          >
                            室外 3D
                          </button>
                        </div>
                        <div className="space-y-4">
                          {mappingWorkspace === "indoor" ? (
                            <select
                              aria-label="导航地图"
                              value={selectedMapName}
                              onChange={(event) =>
                                chooseMap(event.target.value)
                              }
                              className="w-full rounded-xl border border-base bg-panel px-4 py-3.5 text-secondary"
                            >
                              {maps.map((item) => (
                                <option key={item.name} value={item.name}>
                                  {item.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3">
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-800">
                                  室外 LIO 后端
                                </span>
                                <span className="rounded-full bg-white px-2 py-1 text-[11px] text-sky-700">
                                  {status?.mapping_backend
                                    ? `运行：${status.mapping_backend.toUpperCase()}`
                                    : "XT-16 · 3D"}
                                </span>
                              </div>
                              <div className="mt-3 grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  disabled={
                                    !!status?.mapping_running ||
                                    !!status?.outdoor_recording
                                  }
                                  onClick={() => setOutdoorBackend("glim")}
                                  className={classNames(
                                    "rounded-lg border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60",
                                    outdoorBackend === "glim"
                                      ? "border-sky-500 bg-sky-600 text-white shadow-sm"
                                      : "border-sky-200 bg-white text-sky-950 hover:border-sky-400",
                                  )}
                                >
                                  <span className="block text-sm font-semibold">
                                    GLIM
                                  </span>
                                  <span
                                    className={classNames(
                                      "mt-0.5 block text-[11px]",
                                      outdoorBackend === "glim"
                                        ? "text-sky-100"
                                        : "text-sky-700",
                                    )}
                                  >
                                    推荐 · 回环与全局优化
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    !!status?.mapping_running ||
                                    !!status?.outdoor_recording
                                  }
                                  onClick={() => setOutdoorBackend("fastlio2")}
                                  className={classNames(
                                    "rounded-lg border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60",
                                    outdoorBackend === "fastlio2"
                                      ? "border-slate-700 bg-slate-900 text-white shadow-sm"
                                      : "border-sky-200 bg-white text-sky-950 hover:border-sky-400",
                                  )}
                                >
                                  <span className="block text-sm font-semibold">
                                    FAST-LIO2
                                  </span>
                                  <span
                                    className={classNames(
                                      "mt-0.5 block text-[11px]",
                                      outdoorBackend === "fastlio2"
                                        ? "text-slate-300"
                                        : "text-sky-700",
                                    )}
                                  >
                                    基线 · 轻量实时
                                  </span>
                                </button>
                              </div>
                              <p className="mt-2 text-xs leading-5 text-sky-900">
                                两套后端共用 XT-16 逐点时间与 Yesense
                                IMU；启动建图不会自动驱动车辆。
                              </p>
                            </div>
                          )}
                          <div>
                            <div className="mb-2 flex items-center justify-between gap-3">
                              <label className="text-xs font-medium uppercase tracking-[0.14em] text-disabled">
                                {mappingWorkspace === "outdoor"
                                  ? "本次室外地图名称"
                                  : "本次建图名称"}
                              </label>
                              <span className="rounded-full border border-accent-200 bg-accent-100 px-2 py-1 text-[11px] text-accent-700">
                                启动时自动生成
                              </span>
                            </div>
                            <input
                              value={mapNameInput}
                              onChange={(event) => {
                                mapNameEditedRef.current = true;
                                setMapNameInput(event.target.value);
                              }}
                              placeholder="点击启动建图后自动生成"
                              className="w-full rounded-xl border border-base bg-panel px-4 py-3.5 text-secondary"
                            />
                          </div>
                        </div>
                        {mappingWorkspace === "indoor" ? (
                          <>
                            <div className="mt-5 grid grid-cols-2 gap-4">
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "start_mapping"
                                    ? "正在启动建图与 RViz..."
                                    : "启动建图"
                                }
                                disabled={!!presetPending}
                                onClick={() => void startMappingWithTimestamp()}
                                primary
                                wide
                              />
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "start_exploration"
                                    ? "正在启动自主探索..."
                                    : "自主探索"
                                }
                                disabled={!!presetPending}
                                onClick={() =>
                                  void startExplorationWithTimestamp()
                                }
                              />
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "save_map"
                                    ? "保存中..."
                                    : "保存地图"
                                }
                                disabled={!!presetPending}
                                onClick={() => void runPreset("save_map")}
                              />
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "start_navigation"
                                    ? "启动中..."
                                    : "启动导航"
                                }
                                disabled={!!presetPending}
                                onClick={() =>
                                  void runPreset("start_navigation")
                                }
                              />
                              <ActionButton
                                icon={<StopCircleIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "stop_mapping"
                                    ? "停止中..."
                                    : "停止建图"
                                }
                                disabled={!!presetPending}
                                onClick={() => void runPreset("stop_mapping")}
                              />
                              <ActionButton
                                icon={<StopCircleIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "stop_exploration"
                                    ? "停止中..."
                                    : "停止自主建图"
                                }
                                disabled={!!presetPending}
                                onClick={() =>
                                  void runPreset("stop_exploration")
                                }
                              />
                              <ActionButton
                                icon={<StopCircleIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "stop_navigation"
                                    ? "停止中..."
                                    : "停止导航"
                                }
                                disabled={!!presetPending}
                                onClick={() =>
                                  void runPreset("stop_navigation")
                                }
                              />
                            </div>
                            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                              <p className="font-medium">
                                自主建图首次运行请保持现场有人看护
                              </p>
                              <p className="mt-1 text-xs text-amber-800">
                                {status?.exploration_detail ||
                                  "系统会自动选择未知区域边界；不可达目标会加入避让列表，探索完成后自动保存地图。"}
                              </p>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="mt-5 grid grid-cols-2 gap-4">
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "start_glim_mapping" ||
                                  presetPending === "start_outdoor_mapping"
                                    ? `正在启动 ${outdoorBackend === "glim" ? "GLIM" : "FAST-LIO2"}...`
                                    : `启动 ${outdoorBackend === "glim" ? "GLIM" : "FAST-LIO2"} 建图`
                                }
                                disabled={
                                  !!presetPending ||
                                  !!status?.mapping_running ||
                                  !!status?.outdoor_recording
                                }
                                onClick={() =>
                                  void startOutdoorMappingWithTimestamp()
                                }
                                primary
                                wide
                              />
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "save_glim_map" ||
                                  presetPending === "save_outdoor_map"
                                    ? "保存中..."
                                    : status?.mapping_backend === "glim"
                                      ? "结束并保存 GLIM"
                                      : "保存当前 PCD"
                                }
                                disabled={
                                  !!presetPending ||
                                  status?.mapping_mode !== "outdoor_3d"
                                }
                                onClick={() => void saveOutdoorMap()}
                              />
                              {(status?.mapping_backend || outdoorBackend) !==
                              "glim" ? (
                                <ActionButton
                                  icon={<StopCircleIcon className="h-5 w-5" />}
                                  label={
                                    presetPending === "stop_outdoor_mapping"
                                      ? "保存并停止中..."
                                      : "保存并停止"
                                  }
                                  disabled={
                                    !!presetPending ||
                                    status?.mapping_mode !== "outdoor_3d"
                                  }
                                  onClick={() => void stopOutdoorMapping()}
                                />
                              ) : null}
                              <ActionButton
                                icon={<PlayCircleIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "start_outdoor_recording" ||
                                  status?.outdoor_recording_state === "starting"
                                    ? "正在验证雷达与 IMU · 请保持静止"
                                    : status?.outdoor_recording
                                      ? `录制中 · ${status.outdoor_recording_name || "原始数据"}`
                                      : status?.outdoor_recording_state ===
                                          "failed"
                                        ? "上次启动失败 · 点击重试"
                                        : "记录 A/B 原始数据"
                                }
                                disabled={
                                  !!presetPending ||
                                  !!status?.mapping_running ||
                                  !!status?.outdoor_recording
                                }
                                onClick={() =>
                                  void startOutdoorRecordingWithTimestamp()
                                }
                              />
                              <ActionButton
                                icon={<StopCircleIcon className="h-5 w-5" />}
                                label={
                                  presetPending === "stop_outdoor_recording"
                                    ? "停止并校验中..."
                                    : "停止原始数据记录"
                                }
                                disabled={
                                  !!presetPending || !status?.outdoor_recording
                                }
                                onClick={() =>
                                  void runPreset("stop_outdoor_recording")
                                }
                              />
                              <ActionButton
                                icon={<BoltIcon className="h-5 w-5" />}
                                label="室外自主导航 · 场测后开放"
                                disabled
                                onClick={() => undefined}
                              />
                            </div>
                            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900">
                              <p className="font-medium">
                                当前阶段：先把室外 3D 地图和轨迹做稳
                              </p>
                              <p className="mt-1 text-xs leading-5 text-slate-700">
                                建议先“记录 A/B
                                原始数据”，开一条闭环路线后再离线比较两种算法；GNSS
                                当前定位状态为
                                0，暂不开放无人看护的室外自主行驶。
                              </p>
                            </div>
                            {status?.outdoor_recording_state === "recording" ? (
                              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                                <p className="font-semibold">
                                  数据正在持续落盘，可以开始低速行驶
                                </p>
                                <p className="mt-1">
                                  XT-16{" "}
                                  {status.outdoor_recording_lidar_hz?.toFixed(
                                    1,
                                  ) || "--"}{" "}
                                  Hz · IMU{" "}
                                  {status.outdoor_recording_imu_hz?.toFixed(
                                    0,
                                  ) || "--"}{" "}
                                  Hz ·{" "}
                                  {formatDataSize(
                                    status.outdoor_recording_size_bytes,
                                  )}
                                </p>
                              </div>
                            ) : null}
                            {status?.outdoor_recording_state === "failed" ? (
                              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                                <p className="font-semibold">
                                  原始数据录制未通过启动校验
                                </p>
                                <p className="mt-1">
                                  {status.outdoor_recording_error ||
                                    "请查看系统日志后重试。"}
                                </p>
                              </div>
                            ) : null}
                            {!status?.outdoor_recording &&
                            status?.outdoor_recording_quality ? (
                              <div
                                className={classNames(
                                  "mt-3 rounded-xl border px-4 py-3 text-xs",
                                  status.outdoor_recording_quality === "PASS"
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                                    : status.outdoor_recording_quality ===
                                        "SENSOR_ONLY"
                                      ? "border-amber-200 bg-amber-50 text-amber-900"
                                      : "border-red-200 bg-red-50 text-red-800",
                                )}
                              >
                                <p className="font-semibold">
                                  {status.outdoor_recording_quality === "PASS"
                                    ? "数据质量通过，可以进入离线建图"
                                    : status.outdoor_recording_quality ===
                                        "SENSOR_ONLY"
                                      ? "传感器质量通过，但路线覆盖不足"
                                      : "数据质量未通过，请重新采集"}
                                </p>
                                <p className="mt-1">
                                  路程{" "}
                                  {status.outdoor_recording_path_m?.toFixed(
                                    1,
                                  ) || "--"}{" "}
                                  m · 累计转角{" "}
                                  {status.outdoor_recording_turn_deg?.toFixed(
                                    0,
                                  ) || "--"}
                                  ° · 雷达丢包{" "}
                                  {status.outdoor_recording_packet_loss_delta ??
                                    "--"}
                                </p>
                              </div>
                            ) : null}
                          </>
                        )}
                        {mappingWorkspace === "indoor" ? (
                          <div className="mt-5 rounded-xl border border-base bg-card/50 p-4">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-xs uppercase tracking-[0.18em] text-disabled">
                                  目标点工作区
                                </p>
                                <p className="mt-1 text-sm text-muted">
                                  点击地图记录起点或目标点；只有点击“发布/发送”才会下发
                                  ROS 命令。
                                </p>
                              </div>
                              <span className="rounded-full border border-base bg-panel px-2 py-1 text-[11px] text-disabled">
                                {navigationState?.goal_status || "idle"}
                              </span>
                            </div>
                            <div className="mt-3 grid grid-cols-3 gap-2">
                              <button
                                disabled={!mapReady}
                                onClick={() =>
                                  setMapPointMode(
                                    mapPointMode === "initial"
                                      ? "none"
                                      : "initial",
                                  )
                                }
                                className={classNames(
                                  "rounded-lg border px-2 py-2 text-xs",
                                  mapPointMode === "initial"
                                    ? "border-accent-300 bg-accent-100 text-accent-700"
                                    : "border-base bg-panel text-tertiary",
                                )}
                              >
                                设置起点
                              </button>
                              <button
                                disabled={!mapReady}
                                onClick={() =>
                                  setMapPointMode(
                                    mapPointMode === "goal" ? "none" : "goal",
                                  )
                                }
                                className={classNames(
                                  "rounded-lg border px-2 py-2 text-xs",
                                  mapPointMode === "goal"
                                    ? "border-accent-300 bg-accent-100 text-accent-700"
                                    : "border-base bg-panel text-tertiary",
                                )}
                              >
                                设置目标
                              </button>
                              <button
                                onClick={() => {
                                  setMapPointMode("none");
                                  setInitialPoint(null);
                                  setGoalPoint(null);
                                }}
                                className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary"
                              >
                                清除点位
                              </button>
                            </div>
                            <div className="mt-3 grid grid-cols-2 gap-3">
                              <label className="text-xs text-muted">
                                起点朝向°
                                <input
                                  value={initialYawInput}
                                  onChange={(event) =>
                                    setInitialYawInput(event.target.value)
                                  }
                                  inputMode="decimal"
                                  className="mt-1 w-full rounded-lg border border-base bg-panel px-2 py-2 text-sm text-secondary"
                                />
                              </label>
                              <label className="text-xs text-muted">
                                目标朝向°
                                <input
                                  value={goalYawInput}
                                  onChange={(event) =>
                                    setGoalYawInput(event.target.value)
                                  }
                                  inputMode="decimal"
                                  className="mt-1 w-full rounded-lg border border-base bg-panel px-2 py-2 text-sm text-secondary"
                                />
                              </label>
                            </div>
                            <div className="mt-3 grid grid-cols-2 gap-2">
                              <button
                                disabled={
                                  !mapReady ||
                                  !initialPoint ||
                                  navigationPending !== ""
                                }
                                onClick={() => void publishInitialPose()}
                                className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {navigationPending === "initial"
                                  ? "发布中..."
                                  : "发布起点"}
                              </button>
                              <button
                                disabled={
                                  !mapReady ||
                                  !goalPoint ||
                                  navigationPending !== "" ||
                                  !navigationState?.navigation_running
                                }
                                onClick={() => void sendNavigationGoal()}
                                className="rounded-lg bg-accent-500 px-2 py-2 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {navigationPending === "goal"
                                  ? "发送中..."
                                  : "发送目标"}
                              </button>
                            </div>
                            <button
                              disabled={
                                navigationPending !== "" ||
                                !navigationState?.goal
                              }
                              onClick={() => void cancelNavigationGoal()}
                              className="mt-2 w-full rounded-lg border border-red-200 bg-red-50 px-2 py-2 text-xs text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {navigationPending === "cancel"
                                ? "取消中..."
                                : "取消当前目标"}
                            </button>
                          </div>
                        ) : (
                          <div className="mt-5 grid grid-cols-4 gap-2 rounded-xl border border-base bg-card/50 p-4">
                            <MetaCard
                              label="XT-16"
                              value={
                                status?.outdoor_recording_lidar_hz
                                  ? `${status.outdoor_recording_lidar_hz.toFixed(1)} Hz`
                                  : status?.lidar_online
                                    ? "在线"
                                    : "等待"
                              }
                            />
                            <MetaCard
                              label="外部 IMU"
                              value={
                                status?.outdoor_recording_imu_hz
                                  ? `${status.outdoor_recording_imu_hz.toFixed(0)} Hz`
                                  : status?.imu_online
                                    ? "在线"
                                    : "随任务启动"
                              }
                            />
                            <MetaCard
                              label="后端"
                              value={
                                status?.mapping_backend?.toUpperCase() ||
                                outdoorBackend.toUpperCase()
                              }
                            />
                            <MetaCard
                              label="原始包"
                              value={
                                status?.outdoor_recording_state === "starting"
                                  ? "校验中"
                                  : status?.outdoor_recording_state === "failed"
                                    ? "失败"
                                    : status?.outdoor_recording
                                      ? formatDataSize(
                                          status.outdoor_recording_size_bytes,
                                        )
                                      : status?.outdoor_recording_quality ===
                                          "PASS"
                                        ? "质量通过"
                                        : status?.outdoor_recording_quality ===
                                            "SENSOR_ONLY"
                                          ? "路线不足"
                                          : status?.outdoor_recording_quality ===
                                              "FAIL"
                                            ? "质量失败"
                                            : "空闲"
                              }
                            />
                          </div>
                        )}
                        <div className="mt-auto pt-4">
                          {presetPending ? (
                            <p className="text-sm text-accent-600">
                              正在执行：{presetPending}
                            </p>
                          ) : (
                            <div className="h-5" />
                          )}
                        </div>
                      </div>
                    </Panel>
                  </div>
                  <Panel
                    title="地图查看"
                    className="min-h-[560px] xl:col-span-8"
                    right={
                      <div className="flex items-center gap-2">
                        <button
                          ref={mapListRefreshRef}
                          disabled={refreshingMaps || deletingMapName !== ""}
                          onClick={() => void refreshMaps()}
                          className="rounded-md border border-base bg-panel px-3 py-1.5 text-[13px] font-medium text-tertiary hover:bg-card transition-colors"
                        >
                          {refreshingMaps ? "刷新中..." : "刷新地图列表"}
                        </button>
                      </div>
                    }
                  >
                    <div className="grid gap-4 lg:grid-cols-[0.72fr_1.28fr]">
                      <div className="rounded-xl border border-base bg-card/50 p-4">
                        <p className="text-xs uppercase tracking-[0.18em] text-disabled">
                          已保存地图
                        </p>
                        <div className="-my-1 mt-3 max-h-[400px] space-y-2 overflow-auto px-1 py-1">
                          {maps.map((item) => (
                            <div
                              key={item.name}
                              className={classNames(
                                "flex w-full items-center gap-2 rounded-xl border border-l-4 p-2 text-sm transition",
                                selectedMapName === item.name
                                  ? "border-accent-300 border-l-accent-600 bg-accent-100 text-primary"
                                  : "border-base border-l-transparent bg-panel text-tertiary hover:bg-card",
                              )}
                            >
                              <button
                                aria-label={`选择地图 ${item.name}`}
                                aria-pressed={selectedMapName === item.name}
                                onClick={() => chooseMap(item.name)}
                                className="min-w-0 flex-1 rounded-lg px-1 py-1 text-left"
                              >
                                <p className="truncate font-medium">
                                  {item.name}
                                </p>
                                <p className="mt-1 text-xs text-disabled">
                                  {new Date(item.updated_at).toLocaleString()}
                                </p>
                              </button>
                              <button
                                type="button"
                                aria-label={`删除地图 ${item.name}`}
                                title={
                                  status?.current_map_name === item.name &&
                                  (status.mapping_running ||
                                    status.navigation_running)
                                    ? "运行中的当前地图不能删除"
                                    : "删除地图"
                                }
                                disabled={
                                  deletingMapName !== "" ||
                                  (status?.current_map_name === item.name &&
                                    (status.mapping_running ||
                                      status.navigation_running))
                                }
                                onClick={() => setMapToDelete(item.name)}
                                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-red-200 bg-red-50 text-red-600 transition hover:border-red-300 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-35"
                              >
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            </div>
                          ))}
                          {maps.length === 0 ? (
                            <p
                              role={refreshingMaps ? "status" : undefined}
                              className="text-sm text-muted"
                            >
                              {refreshingMaps
                                ? "正在读取地图列表…"
                                : "未找到已保存地图。"}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <div className="rounded-xl border border-base bg-card/50 p-4">
                        <div className="mb-4 grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
                          <MetaCard
                            label="地图名称"
                            value={mapMetadata?.name || "--"}
                          />
                          <MetaCard
                            label="分辨率"
                            value={
                              mapMetadata
                                ? `${mapMetadata.resolution} m/px`
                                : "--"
                            }
                          />
                          <MetaCard
                            label="地图原点"
                            value={
                              mapMetadata
                                ? `${mapMetadata.origin[0].toFixed(2)}, ${mapMetadata.origin[1].toFixed(2)}, ${mapMetadata.origin[2].toFixed(2)}`
                                : "--"
                            }
                          />
                          <MetaCard
                            label="地图尺寸"
                            value={
                              mapMetadata?.width && mapMetadata?.height
                                ? `${mapMetadata.width} × ${mapMetadata.height}`
                                : "--"
                            }
                          />
                        </div>
                        <div
                          onClick={handleMapClick}
                          className={classNames(
                            "relative overflow-hidden rounded-xl border border-base bg-page/90",
                            mapPointMode !== "none" && "cursor-crosshair",
                          )}
                          style={{
                            aspectRatio:
                              mapMetadata?.width && mapMetadata?.height
                                ? `${mapMetadata.width} / ${mapMetadata.height}`
                                : "16 / 10",
                          }}
                        >
                          {mapLoading ? (
                            <div
                              role="status"
                              className="flex aspect-[16/10] items-center justify-center text-sm text-disabled"
                            >
                              地图加载中...
                            </div>
                          ) : null}
                          {!mapLoading && mapError && (
                            <div className="map-load-error" role="alert">
                              <p>地图加载失败：{mapError}</p>
                              <button
                                type="button"
                                className="live-button"
                                onClick={() => setMapLoadRevision((n) => n + 1)}
                              >
                                重新加载地图
                              </button>
                            </div>
                          )}
                          {!mapLoading && mapImageUrl ? (
                            <img
                              alt={`map ${mapMetadata?.name ?? ""}`}
                              src={mapImageUrl}
                              className="absolute inset-0 h-full w-full object-fill"
                            />
                          ) : null}
                          {!mapLoading && mapImageUrl && initialPoint ? (
                            <div
                              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-sky-500 px-2 py-1 text-[10px] font-semibold text-white shadow"
                              style={
                                mapPointPosition(initialPoint) || undefined
                              }
                            >
                              起点
                            </div>
                          ) : null}
                          {!mapLoading && mapImageUrl && goalPoint ? (
                            <div
                              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-accent-500 px-2 py-1 text-[10px] font-semibold text-white shadow"
                              style={mapPointPosition(goalPoint) || undefined}
                            >
                              目标
                            </div>
                          ) : null}
                          {!mapLoading && !mapImageUrl && !mapError ? (
                            <div className="flex aspect-[16/10] items-center justify-center text-sm text-muted">
                              请选择地图。
                            </div>
                          ) : null}
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
                          <span>
                            地图点击模式：
                            {mapPointMode === "initial"
                              ? "设置起点"
                              : mapPointMode === "goal"
                                ? "设置目标"
                                : "未选择"}
                          </span>
                          {initialPoint ? (
                            <span className="text-sky-700">
                              起点 {initialPoint.x.toFixed(2)},{" "}
                              {initialPoint.y.toFixed(2)}
                            </span>
                          ) : null}
                          {goalPoint ? (
                            <span className="text-accent-700">
                              目标 {goalPoint.x.toFixed(2)},{" "}
                              {goalPoint.y.toFixed(2)}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-2 text-sm text-muted">
                          目标发送前请先启动导航并发布起始位姿；地图点击只做坐标换算，不会自动驱动车辆。
                        </p>
                      </div>
                    </div>
                  </Panel>
                </div>
              ) : null}

              {activeTab === "diagnostics" ? (
                <div id="section-diagnostics" className="space-y-5">
                  <ConsoleRestart token={token} />
                  <ResourceTrends status={status} samples={resourceHistory} />
                  <Panel title="系统与底盘状态">
                    <div className="diagnostic-status-grid">
                      <div className="rounded-xl border border-base bg-card/50 p-4">
                        <p className="mb-3 text-xs uppercase tracking-[0.18em] text-disabled">
                          底盘在线状态
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                          <StatCard
                            label="底盘"
                            value={
                              status?.base_status?.running ? "已启动" : "未启动"
                            }
                          />
                          <StatCard
                            label="底盘节点"
                            value={
                              status?.base_status?.wheeltec_robot_online
                                ? "在线"
                                : "离线"
                            }
                          />
                          <StatCard
                            label="控制订阅"
                            value={
                              status?.base_status?.cmd_vel_subscriber_online
                                ? "在线"
                                : "离线"
                            }
                          />
                          <StatCard
                            label="里程计"
                            value={
                              status?.base_status?.odom_online ? "在线" : "离线"
                            }
                          />
                        </div>
                      </div>

                      <div className="rounded-xl border border-base bg-card/50 p-4">
                        <p className="mb-3 text-xs uppercase tracking-[0.18em] text-disabled">
                          运行摘要
                        </p>
                        <div className="grid gap-3 md:grid-cols-2">
                          <InfoRow
                            label="计算平台"
                            value={status?.board_name || "--"}
                          />
                          <InfoRow
                            label="当前地图"
                            value={
                              status?.current_map_name ||
                              selectedMapName ||
                              "--"
                            }
                          />
                          <InfoRow
                            label="建图状态"
                            value={
                              status?.mapping_running ? "运行中" : "未运行"
                            }
                          />
                          <InfoRow
                            label="导航状态"
                            value={
                              status?.navigation_running ? "运行中" : "未运行"
                            }
                          />
                          <InfoRow
                            label="视频模式"
                            value={videoModeLabel(videoSourceMode)}
                          />
                          <InfoRow
                            label="控制模式"
                            value={
                              status?.motion_state?.mode === "real"
                                ? "real"
                                : "dry-run"
                            }
                          />
                        </div>
                        <div className="mt-4 grid grid-cols-2 gap-3">
                          <ActionButton
                            icon={<PlayCircleIcon className="h-5 w-5" />}
                            label={
                              basePending === "start" ? "启动中..." : "启动底盘"
                            }
                            disabled={
                              !!basePending || !!status?.base_status?.running
                            }
                            onClick={() => void setBasePower("start")}
                          />
                          <ActionButton
                            icon={<StopCircleIcon className="h-5 w-5" />}
                            label={
                              basePending === "stop" ? "停止中..." : "停止底盘"
                            }
                            disabled={
                              !!basePending || !status?.base_status?.running
                            }
                            onClick={() => void setBasePower("stop")}
                          />
                          <ActionButton
                            icon={<BoltIcon className="h-5 w-5" />}
                            label={
                              modePending === "dry_run"
                                ? "切换中..."
                                : "切回 dry-run"
                            }
                            disabled={
                              !!modePending ||
                              status?.motion_state?.mode === "dry_run"
                            }
                            onClick={() => void setMotionMode("dry_run")}
                          />
                          <ActionButton
                            icon={<BoltIcon className="h-5 w-5" />}
                            label={
                              modePending === "real"
                                ? "切换中..."
                                : "切换到 real"
                            }
                            disabled={
                              !!modePending ||
                              status?.motion_state?.mode === "real" ||
                              !baseReady
                            }
                            onClick={() => void setMotionMode("real")}
                          />
                        </div>
                      </div>

                      <div className="rounded-xl border border-base bg-card/50 p-4">
                        <div className="mb-3 flex items-center justify-between gap-3">
                          <p className="text-xs uppercase tracking-[0.18em] text-disabled">
                            ZT6 云台
                          </p>
                          <StatusPill
                            tone={cameraStatus?.connected ? "good" : "warn"}
                          >
                            {!cameraStatus
                              ? "读取中"
                              : !cameraStatus.enabled
                                ? "未启用"
                                : cameraStatus.connected
                                  ? "在线"
                                  : "未连接"}
                          </StatusPill>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <StatCard
                            label="模式"
                            value={
                              cameraStatus?.status?.motion_mode_name || "--"
                            }
                          />
                          <StatCard
                            label="录像"
                            value={
                              cameraStatus?.status?.record_state_name || "--"
                            }
                          />
                          <StatCard
                            label="Yaw"
                            value={formatNumber(
                              cameraStatus?.attitude?.yaw_deg,
                              "°",
                            )}
                          />
                          <StatCard
                            label="Pitch"
                            value={formatNumber(
                              cameraStatus?.attitude?.pitch_deg,
                              "°",
                            )}
                          />
                        </div>
                        <p
                          className="mt-3 truncate text-xs text-muted"
                          title={cameraStatus?.hardware_id || undefined}
                        >
                          ID:{" "}
                          {cameraStatus?.hardware_id ||
                            cameraStatus?.error ||
                            "--"}
                        </p>
                        <div className="mt-3 border-t border-divider pt-3">
                          <p className="mb-2 text-xs text-muted">
                            协议方向控制（默认关闭）
                          </p>
                          <div className="grid grid-cols-3 gap-2">
                            <div />
                            <button
                              className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={
                                !cameraStatus?.motion_enabled || gimbalPending
                              }
                              onClick={() => void pulseGimbal(0, 10)}
                            >
                              上仰
                            </button>
                            <div />
                            <button
                              className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={
                                !cameraStatus?.motion_enabled || gimbalPending
                              }
                              onClick={() => void pulseGimbal(-10, 0)}
                            >
                              左转
                            </button>
                            <button
                              className="rounded-lg border border-red-200 bg-red-50 px-2 py-2 text-xs text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={gimbalPending}
                              onClick={() => void stopGimbal()}
                            >
                              Stop
                            </button>
                            <button
                              className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={
                                !cameraStatus?.motion_enabled || gimbalPending
                              }
                              onClick={() => void pulseGimbal(10, 0)}
                            >
                              右转
                            </button>
                            <div />
                            <button
                              className="rounded-lg border border-base bg-panel px-2 py-2 text-xs text-tertiary disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={
                                !cameraStatus?.motion_enabled || gimbalPending
                              }
                              onClick={() => void pulseGimbal(0, -10)}
                            >
                              下俯
                            </button>
                            <div />
                          </div>
                          <button
                            className="mt-2 w-full rounded-lg border border-accent-200 bg-accent-50 px-2 py-2 text-xs text-accent-700 disabled:cursor-not-allowed disabled:opacity-40"
                            disabled={gimbalPending || !cameraStatus?.connected}
                            onClick={() => void centerGimbal()}
                          >
                            回中
                          </button>
                        </div>
                      </div>
                    </div>
                    {status?.base_status?.last_error ? (
                      <p className="mt-3 text-sm text-amber-600">
                        底盘提示：{status.base_status.last_error}
                      </p>
                    ) : null}
                  </Panel>
                </div>
              ) : null}

              {activeTab === "perception" ? (
                <div
                  id="section-perception"
                  className="grid gap-5 xl:grid-cols-12"
                >
                  <Panel
                    title="媒体与记录"
                    className="h-full xl:col-span-5 flex flex-col"
                  >
                    <div className="mb-4 grid grid-cols-2 gap-3">
                      <StatCard
                        label="录像状态"
                        value={
                          mediaStatusError
                            ? "状态待确认"
                            : typeof mediaStatus?.recording_running ===
                                "boolean"
                              ? mediaStatus.recording_running
                                ? "录制中"
                                : "未录制"
                              : "暂无状态"
                        }
                      />
                      <StatCard
                        label="已加载记录"
                        value={String(mediaItems.length)}
                        animate
                      />
                    </div>

                    {mediaStatusError ? (
                      <div
                        className="mb-4 rounded-lg border border-base p-3 text-sm text-secondary"
                        role="alert"
                      >
                        <p>录像状态读取失败：{mediaStatusError}</p>
                        <button
                          type="button"
                          className="mt-2 text-accent-600 hover:underline"
                          disabled={mediaRefreshPending || mediaPending !== ""}
                          onClick={() => void refreshMedia(true)}
                        >
                          重新读取录像状态
                        </button>
                      </div>
                    ) : null}

                    {/* Tab Header */}
                    <div className="mb-4 flex border-b border-divider">
                      <button
                        onClick={() => setMediaTab("gallery")}
                        className={classNames(
                          "px-4 py-2 text-sm font-medium transition-colors border-b-2",
                          mediaTab === "gallery"
                            ? "border-accent-500 text-accent-600"
                            : "border-transparent text-tertiary hover:text-secondary",
                        )}
                      >
                        媒体图库
                      </button>
                      <button
                        onClick={() => setMediaTab("events")}
                        className={classNames(
                          "px-4 py-2 text-sm font-medium transition-colors border-b-2",
                          mediaTab === "events"
                            ? "border-accent-500 text-accent-600"
                            : "border-transparent text-tertiary hover:text-secondary",
                        )}
                      >
                        检测记录
                      </button>
                    </div>

                    {mediaTab === "gallery" ? (
                      <>
                        <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
                          <ActionButton
                            icon={<PlayCircleIcon className="h-5 w-5" />}
                            label={
                              mediaPending === "record-start"
                                ? "正在开始…"
                                : "开始录制"
                            }
                            disabled={
                              mediaPending !== "" ||
                              !!mediaStatusError ||
                              !mediaStatus?.enabled ||
                              !!mediaStatus?.recording_running
                            }
                            onClick={() => void startRecording()}
                          />
                          <ActionButton
                            icon={<PauseCircleIcon className="h-5 w-5" />}
                            label={
                              mediaPending === "record-stop"
                                ? "正在停止…"
                                : "停止录制"
                            }
                            disabled={
                              mediaPending !== "" ||
                              !mediaStatus?.recording_running
                            }
                            onClick={() => void stopRecording()}
                          />
                          <ActionButton
                            icon={<BoltIcon className="h-5 w-5" />}
                            label={
                              mediaPending === "snapshot" ? "正在拍照…" : "拍照"
                            }
                            disabled={
                              mediaPending !== "" ||
                              !!mediaStatusError ||
                              !mediaStatus?.enabled
                            }
                            onClick={() => void takeSnapshot()}
                          />
                          <ActionButton
                            icon={<ArrowPathIcon className="h-5 w-5" />}
                            label={
                              mediaGallery.loading === "refresh"
                                ? "正在刷新…"
                                : "刷新"
                            }
                            disabled={galleryLoading || mediaPending !== ""}
                            onClick={() => void refreshMedia()}
                          />
                        </div>
                        <div className="max-h-[300px] space-y-2 overflow-auto pr-1 flex-1">
                          {mediaItems
                            .filter((it) => it.storage_kind !== "event")
                            .map((item) => {
                              const fileUrl = `${API_BASE}/api/media/files/${encodeURIComponent(item.storage_kind)}/${encodeURIComponent(item.filename)}?token=${encodeURIComponent(token)}`;
                              return (
                                <div
                                  key={`${item.storage_kind}-${item.filename}`}
                                  className="rounded-xl border border-base bg-panel/90 p-3 text-sm text-tertiary shadow-sm"
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                      <p className="truncate font-medium text-secondary">
                                        {item.filename}
                                      </p>
                                      <p className="mt-1 text-xs text-disabled">
                                        {item.media_type === "video"
                                          ? "视频"
                                          : "图片"}{" "}
                                        /{" "}
                                        {(
                                          item.size_bytes /
                                          1024 /
                                          1024
                                        ).toFixed(2)}{" "}
                                        MB
                                      </p>
                                    </div>
                                    <a
                                      href={fileUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="shrink-0 rounded-md border border-base bg-card px-3 py-1 text-xs text-tertiary hover:bg-panel transition-colors"
                                    >
                                      打开
                                    </a>
                                  </div>
                                </div>
                              );
                            })}
                          {!galleryLoading &&
                          !mediaGallery.error &&
                          mediaItems.filter((it) => it.storage_kind !== "event")
                            .length === 0 ? (
                            <p className="text-sm text-muted">
                              当前已加载记录中没有录像或照片。
                            </p>
                          ) : null}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="mb-4 flex items-center justify-between">
                          <p className="text-xs text-muted">
                            自动保存的检测触发快照。
                          </p>
                          <button
                            onClick={() => void refreshMedia()}
                            disabled={galleryLoading}
                            className="text-xs text-accent-600 hover:underline"
                          >
                            刷新记录
                          </button>
                        </div>
                        <div className="max-h-[360px] space-y-2 overflow-auto pr-1 flex-1">
                          {mediaItems
                            .filter((it) => it.storage_kind === "event")
                            .map((item) => {
                              const fileUrl = `${API_BASE}/api/media/files/${encodeURIComponent(item.storage_kind)}/${encodeURIComponent(item.filename)}?token=${encodeURIComponent(token)}`;
                              // Extract label from filename if possible: 20260419_120000_label.jpg
                              const parts = item.filename
                                .replace(".jpg", "")
                                .split("_");
                              const label =
                                parts.length >= 3
                                  ? parts.slice(2).join(" ")
                                  : "检测事件";
                              const timeStr =
                                parts.length >= 2
                                  ? `${parts[0].slice(0, 4)}-${parts[0].slice(4, 6)}-${parts[0].slice(6, 8)} ${parts[1].slice(0, 2)}:${parts[1].slice(2, 4)}:${parts[1].slice(4, 6)}`
                                  : new Date(item.created_at).toLocaleString();

                              return (
                                <div
                                  key={`${item.storage_kind}-${item.filename}`}
                                  className="rounded-xl border border-base bg-panel/90 p-3 text-sm text-tertiary shadow-sm hover:border-accent-300 transition-colors"
                                >
                                  <div className="flex items-center gap-3">
                                    <div className="h-12 w-16 shrink-0 overflow-hidden rounded-md border border-base bg-black">
                                      <img
                                        src={fileUrl}
                                        className="h-full w-full object-cover opacity-80 hover:opacity-100 transition-opacity"
                                        alt={`${label} 检测记录`}
                                        loading="lazy"
                                      />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-2">
                                        <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600 uppercase tracking-tight border border-rose-100">
                                          触发
                                        </span>
                                        <p className="truncate font-semibold text-secondary">
                                          {label}
                                        </p>
                                      </div>
                                      <p className="mt-1 text-[11px] text-disabled font-mono">
                                        {timeStr}
                                      </p>
                                    </div>
                                    <a
                                      href={fileUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="shrink-0 rounded-md border border-base bg-card px-2 py-1 text-[11px] text-tertiary hover:bg-panel"
                                    >
                                      查看
                                    </a>
                                  </div>
                                </div>
                              );
                            })}
                          {!galleryLoading &&
                          !mediaGallery.error &&
                          mediaItems.filter((it) => it.storage_kind === "event")
                            .length === 0 ? (
                            <p className="text-sm text-muted">
                              当前已加载记录中没有检测记录。
                            </p>
                          ) : null}
                        </div>
                      </>
                    )}
                    {mediaGallery.error ? (
                      <div
                        role="alert"
                        className="mt-3 rounded-lg border border-base p-3 text-sm text-secondary"
                      >
                        <p>记录加载失败：{mediaGallery.error}</p>
                        <button
                          type="button"
                          className="mt-2 text-accent-600 hover:underline"
                          disabled={galleryLoading}
                          onClick={() => void mediaGallery.retry()}
                        >
                          重试加载记录
                        </button>
                      </div>
                    ) : null}
                    {galleryLoading ? (
                      <p role="status" className="mt-3 text-sm text-muted">
                        {mediaGallery.loading === "more"
                          ? "正在加载更多记录…"
                          : "正在刷新记录…"}
                      </p>
                    ) : null}
                    {mediaGallery.hasMore ? (
                      <button
                        type="button"
                        className="mt-3 rounded-lg border border-base bg-card px-3 py-2 text-sm text-secondary hover:bg-panel disabled:opacity-40"
                        disabled={galleryLoading || mediaPending !== ""}
                        onClick={() => void mediaGallery.loadMore()}
                      >
                        加载更多记录
                      </button>
                    ) : null}
                  </Panel>

                  <div className="xl:col-span-7 h-full">
                    <Panel
                      className="h-full"
                      title="日志输出"
                      right={
                        <div className="flex items-center gap-2">
                          <select
                            aria-label="日志类型"
                            value={logFilter}
                            onChange={(event) =>
                              setLogFilter(
                                event.target
                                  .value as (typeof logFilters)[number],
                              )
                            }
                            className="rounded-full border border-base bg-panel/80 px-3 py-2 text-sm text-tertiary"
                          >
                            {logFilters.map((item) => (
                              <option key={item} value={item}>
                                {
                                  {
                                    all: "全部",
                                    system: "系统",
                                    model: "模型",
                                    control: "控制",
                                  }[item]
                                }
                              </option>
                            ))}
                          </select>
                          <button
                            onClick={() => setLogs([])}
                            className="rounded-full border border-base bg-panel/80 px-3 py-2 text-sm text-tertiary hover:bg-card"
                          >
                            清空
                          </button>
                        </div>
                      }
                    >
                      <div className="max-h-[320px] overflow-auto rounded-xl border border-base bg-card p-4 font-mono text-xs leading-6 text-tertiary">
                        {filteredLogs.length === 0 ? (
                          <p className="text-muted">暂无日志。</p>
                        ) : null}
                        {filteredLogs.map((item, index) => (
                          <div
                            key={`${item.timestamp}-${index}`}
                            className="border-b border-base/60 py-1 last:border-b-0"
                          >
                            <span className="text-accent-600">
                              {new Date(item.timestamp).toLocaleTimeString()}
                            </span>{" "}
                            <span className="text-disabled">
                              [{item.channel}]
                            </span>{" "}
                            {item.message}
                          </div>
                        ))}
                      </div>
                    </Panel>
                  </div>
                </div>
              ) : null}
              <AlertsCenter
                token={token}
                tab={activeTab === "alerts-inbox" || activeTab === "alerts-dashboard" ? activeTab : null}
                onNavigateToInbox={() => selectTab("alerts-inbox")}
              />
            </div>
          </div>
        </DataMotionProvider>
      </main>
      {mapToDelete !== null ? (
        <DeleteConfirmationDialog
          title="删除地图"
          name={mapToDelete}
          description="将删除这张地图及对应文件，删除后无法恢复。"
          fallbackFocus={mapListRefreshRef}
          onConfirm={() => deleteMap(mapToDelete)}
          onClose={() => setMapToDelete(null)}
        />
      ) : null}
    </div>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  primary = false,
  wide = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  wide?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={classNames(
        "workspace-action flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors",
        wide && "col-span-2 min-h-[46px]",
        disabled
          ? "cursor-not-allowed border-base bg-card text-disabled opacity-50"
          : primary
            ? "border-accent-600 bg-accent-600 text-white hover:bg-accent-700 focus:outline-none focus:ring-2 focus:ring-accent-500/40"
            : "border-base bg-panel text-secondary hover:bg-card hover:text-accent-600 focus:outline-none focus:ring-2 focus:ring-accent-500/40",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function StatusPill({
  tone,
  children,
}: {
  tone: "good" | "warn" | "danger" | "neutral";
  children: ReactNode;
}) {
  return (
    <span
      className={classNames(
        "workspace-status",
        tone === "good" && "border-emerald-200 bg-emerald-50 text-emerald-700",
        tone === "warn" && "border-amber-200 bg-amber-50 text-amber-700",
        tone === "danger" && "border-rose-200 bg-rose-50 text-rose-700",
        tone === "neutral" && "border-base bg-card text-tertiary",
      )}
    >
      {children}
    </span>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between border-b border-divider py-2 last:border-0 last:pb-0">
      <span className="text-[13px] text-muted">{label}</span>
      <span className="text-[13px] font-medium text-primary break-words text-right">
        {value}
      </span>
    </div>
  );
}

function MetaCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="workspace-meta">
      <p className="metric-label">{label}</p>
      <p
        className="mt-1 truncate text-[13px] font-semibold text-primary"
        title={value}
      >
        {value}
      </p>
    </div>
  );
}

function StatCard({
  label,
  value,
  animate = false,
}: {
  label: string;
  value: string;
  animate?: boolean;
}) {
  return (
    <div className="workspace-stat">
      <p className="metric-label">{label}</p>
      <p className="mt-1 truncate text-base font-semibold text-primary">
        {animate ? <AnimatedNumber value={Number(value)} /> : value}
      </p>
    </div>
  );
}

const THEMES = [
  { id: "system", label: "跟随系统", icon: ComputerDesktopIcon },
  { id: "light", label: "浅色", icon: SunIcon },
  { id: "dark", label: "深色", icon: MoonIcon },
] as const;

function ThemeToggle() {
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem("app-theme");
    return saved === "dark" || saved === "light" || saved === "system"
      ? saved
      : "system";
  });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.setAttribute(
        "data-theme",
        theme === "system" ? (query.matches ? "dark" : "light") : theme,
      );
    apply();
    localStorage.setItem("app-theme", theme);
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    const closeOnOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  const current = THEMES.find((item) => item.id === theme) ?? THEMES[0];
  const CurrentIcon = current.icon;
  return (
    <div className="theme-selector theme-selector--compact" role="group" aria-label="外观">
      <div className="theme-menu" ref={menuRef} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}>
        <button
          ref={triggerRef}
          type="button"
          className={`theme-trigger theme-option--${current.id}`}
          aria-label="外观"
          aria-haspopup="listbox"
          aria-expanded={open}
          title="切换外观"
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => {
            if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return;
            event.preventDefault();
            setOpen(true);
          }}
        >
          <CurrentIcon aria-hidden="true" />
          <span>{current.label}</span>
          <ChevronDownIcon
            aria-hidden="true"
            className="theme-trigger-chevron"
          />
        </button>
        {open && (
          <div className="theme-options" role="listbox" aria-label="外观选项">
            {THEMES.map(({ id, label, icon: Icon }, index) => (
              <button
                key={id}
                type="button"
                role="option"
                className={`theme-option theme-option--${id}`}
                ref={(element) => {
                  optionRefs.current[index] = element;
                }}
                aria-selected={theme === id}
                title={label}
                onClick={() => {
                  setTheme(id);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                onKeyDown={(event) => {
                  if (
                    ![
                      "ArrowDown",
                      "ArrowUp",
                      "Home",
                      "End",
                      "Enter",
                      " ",
                    ].includes(event.key)
                  )
                    return;
                  event.preventDefault();
                  if (event.key === "Enter" || event.key === " ") {
                    setTheme(id);
                    setOpen(false);
                    triggerRef.current?.focus();
                    return;
                  }
                  const next =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? THEMES.length - 1
                        : (index +
                            (event.key === "ArrowDown" ? 1 : -1) +
                            THEMES.length) %
                          THEMES.length;
                  optionRefs.current[next]?.focus();
                }}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
