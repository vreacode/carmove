import type { ReactNode } from "react";
import { ChevronRightIcon, CpuChipIcon, MapIcon, PhotoIcon, VideoCameraIcon, ShieldCheckIcon, WrenchScrewdriverIcon } from "./FlClashIcons";
import { classNames } from "../lib";
import type { SystemStatus } from "../types";

export type SidebarTab = "live" | "navigation" | "perception" | "algorithms" | "diagnostics" | "alerts-inbox" | "alerts-dashboard";

const items = [
  { id: "live" as const, label: "实时监控", icon: VideoCameraIcon },
  { id: "navigation" as const, label: "建图导航", icon: MapIcon },
  { id: "alerts-dashboard" as const, label: "告警看板", icon: ShieldCheckIcon },
  { id: "perception" as const, label: "录像与记录", icon: PhotoIcon },
  { id: "algorithms" as const, label: "算法库", icon: CpuChipIcon },
  { id: "diagnostics" as const, label: "系统诊断", icon: WrenchScrewdriverIcon },
];

export function SidebarMenu({ activeTab, onChange, status, utilities }: { activeTab: SidebarTab; onChange: (tab: SidebarTab) => void; status?: SystemStatus | null; utilities?: ReactNode }) {
  return (
    <aside className="workspace-sidebar" aria-label="工作区导航">
      <div className="sidebar-brand">
        <span className="brand-mark" aria-hidden="true"><CpuChipIcon /></span>
        <div><p className="brand-name">CarMove</p><p className="brand-caption">无人设备控制台</p></div>
      </div>
      <nav className="sidebar-navigation" aria-label="功能页面">
        {items.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              onClick={() => onChange(id)}
              aria-current={active ? "page" : undefined}
              className={classNames("sidebar-link", active && "is-active")}
            >
              <Icon className="sidebar-link-icon" aria-hidden="true" />
              <span className="sidebar-link-copy"><span>{label}</span></span>
              <ChevronRightIcon className="sidebar-link-chevron" aria-hidden="true" />
            </button>
          );
        })}
      </nav>
      <div className="sidebar-footer">
        <span className={classNames("sidebar-device-dot", status?.agent_online && "is-online")} />
        <div><p>Jetson · NANO</p><span>{status?.agent_online ? "设备已连接" : "等待设备连接"}</span></div>
        <div id="sidebar-alert-inbox-slot" className="sidebar-alert-inbox-slot" />
      </div>
      {utilities}
    </aside>
  );
}
