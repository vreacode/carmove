import { useEffect, useRef, useState } from "react";
import { PhotoIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { API_BASE } from "../lib";
import type { AlertItem } from "../types";

export function formatAlertTime(value: string) {
  const match = value.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_(\d{6})$/);
  const date = match
    ? new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7].slice(0, 3)}+08:00`)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

export function AlertImage({ token, item, className = "" }: { token: string; item: AlertItem; className?: string }) {
  const [image, setImage] = useState<{ url: string; state: "loading" | "ready" | "error" }>({ url: "", state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    setImage({ url: "", state: "loading" });
    void fetch(`${API_BASE}${item.image_url}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("图片不可用");
        return response.blob();
      })
      .then(blob => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setImage({ url: objectUrl, state: "ready" });
      })
      .catch(() => { if (!controller.signal.aborted) setImage({ url: "", state: "error" }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [item.image_url, token]);
  return image.state === "ready"
    ? <img src={image.url} alt="安全帽检测候选画面" className={className} onError={() => setImage(current => ({ ...current, state: "error" }))} />
    : <div className={`alert-image-placeholder ${className}`} role="img" aria-label={image.state === "error" ? "图片不可用" : "图片加载中"}>
        <PhotoIcon aria-hidden="true" /><span>{image.state === "error" ? "图片不可用" : "图片加载中"}</span>
      </div>;
}

export function EvidencePreview({ token, item }: { token: string; item: AlertItem }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="alert-thumbnail-button" aria-label="查看抓拍详情" onClick={() => dialog.current?.showModal()}>
      <AlertImage token={token} item={item} className="alert-table-image" />
    </button>
    <dialog ref={dialog} className="alert-evidence-dialog" aria-label="抓拍详情">
      <header><h2>抓拍详情</h2><button type="button" aria-label="关闭抓拍详情" onClick={() => dialog.current?.close()}><XMarkIcon /></button></header>
      <AlertImage token={token} item={item} className="alert-evidence-image" />
      <footer><span>{formatAlertTime(item.detected_at)}</span><span>疑似未佩戴安全帽 · 置信度 {item.confidence.toFixed(2)}</span></footer>
    </dialog>
  </>;
}
