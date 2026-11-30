import { Component, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, useGLTF } from "@react-three/drei";
import { ArrowsPointingOutIcon } from "./FlClashIcons";
import { useReconnectingWebSocket } from "../hooks/useReconnectingWebSocket";
import { wsUrl } from "../lib";
import { isCloudFresh, toPreviewPositions } from "../pointcloudPreviewData";
import type { SensorFrame } from "../types";

const EMPTY = new Float32Array();
const PREVIEW_CAMERA = { position: [0, 6.55, 1.74] as [number, number, number], fov: 52, near: .05, far: 40 };

class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <div className="pointcloud-load-message">三维预览加载失败</div> : this.props.children;
  }
}

function VehicleVisual() {
  const gltf = useGLTF("/models/top_akm_dl_visual.glb");
  const model = useMemo(() => gltf.scene.clone(true), [gltf.scene]);
  return <primitive object={model} dispose={null} />;
}

export default function PointCloudInset({ token }: { token: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [packet, setPacket] = useState<{ frame: SensorFrame; receivedAt: number } | null>(null);
  const [now, setNow] = useState(Date.now);
  const socketUrl = useMemo(() => wsUrl("/ws/sensors", token), [token]);
  useReconnectingWebSocket({
    enabled: !!token,
    url: socketUrl,
    onMessage: (event) => {
      try {
        const frame = JSON.parse(event.data) as SensorFrame;
        if (frame.type !== "sensor_frame" || !Array.isArray(frame.points)) return;
        const receivedAt = Date.now();
        setPacket({ frame, receivedAt });
        setNow(receivedAt);
      } catch { /* 无效帧不作为实时点云显示。 */ }
    },
    onDisconnect: () => setPacket(null),
  });
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const live = isCloudFresh(packet?.frame ?? null, packet?.receivedAt ?? 0, now);
  const positions = useMemo(() => live && packet ? toPreviewPositions(packet.frame.points) : EMPTY, [live, packet]);

  return (
    <div ref={container} className="live-pointcloud-inset" role="region" aria-label="实时环境点云预览">
      <PreviewBoundary>
        <Canvas className="pointcloud-canvas" frameloop="demand" dpr={1}
          gl={{ antialias: false, powerPreference: "low-power" }}
          camera={PREVIEW_CAMERA}
          fallback={<div className="pointcloud-load-message">设备不支持三维预览</div>}>
          <color attach="background" args={["#080f19"]} />
          <ambientLight intensity={1.1} />
          <directionalLight position={[4, 6, 3]} intensity={1.5} />
          <gridHelper args={[20, 20, "#263c50", "#142433"]} position={[0, -.15, 0]} />
          <Suspense fallback={null}><VehicleVisual /></Suspense>
          {positions.length > 0 && <points frustumCulled={false}>
            <bufferGeometry>
              <bufferAttribute attach="attributes-position" args={[positions, 3]} />
            </bufferGeometry>
            <pointsMaterial color="#4dd9e8" size={.045} sizeAttenuation />
          </points>}
          <OrbitControls makeDefault target={[0, .2, 0]} enableDamping={false} minDistance={.6} maxDistance={20} />
        </Canvas>
      </PreviewBoundary>
      <div className="pointcloud-inset-heading">
        <strong>环境点云</strong>
        <span data-live={live}>{live ? `${positions.length / 3} 点` : "等待点云"}</span>
      </div>
      <button type="button" className="pointcloud-expand" aria-label="放大点云预览" title="放大点云预览"
        onClick={() => {
          const action = document.fullscreenElement ? document.exitFullscreen() : container.current?.requestFullscreen();
          void action?.catch(() => undefined);
        }}><ArrowsPointingOutIcon aria-hidden="true" /></button>
    </div>
  );
}
