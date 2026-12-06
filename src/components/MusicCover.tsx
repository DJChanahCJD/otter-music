"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Music2, Download } from "lucide-react";
import { CapacitorHttp } from "@capacitor/core";
import { cn } from "@/lib/utils";
import { forceHttps } from "@otter-music/shared";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { ensurePermission, triggerBlobDownload } from "@/lib/utils/download";
import { blobToBase64 } from "@/lib/utils/base64";
import { useExitLayer } from "@/hooks/useExitLayer";
import { logger } from "@/lib/logger";
import { LocalMusicPlugin } from "@/plugins/local-music";
import toast from "react-hot-toast";
import { IS_NATIVE } from "@/lib/api/config";

interface MusicCoverProps {
  src?: string | null;
  alt?: string;
  className?: string;
  iconClassName?: string;
  fallbackIcon?: React.ReactNode;
  previewable?: boolean;
  /** 受控：外部控制预览浮层开关（配合 onPreviewOpenChange），不传则走内部状态 */
  previewOpen?: boolean;
  onPreviewOpenChange?: (open: boolean) => void;
}

/**
 * 原生端取封面二进制，返回 Filesystem.writeFile 可直接使用的纯 base64。
 * 远程图走 CapacitorHttp 绕开 WebView 的 CORS 与防盗链限制；
 * data: 直接取载荷（本地音乐内嵌封面），blob: 走 WebView fetch（B 站封面）。
 */
async function fetchCoverBase64(url: string): Promise<string> {
  if (url.startsWith("data:")) {
    const commaIdx = url.indexOf(",");
    if (commaIdx < 0) throw new Error("invalid data url");
    return url.slice(commaIdx + 1).replace(/[\s\r\n]+/g, "");
  }

  if (url.startsWith("blob:")) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return blobToBase64(await response.blob());
  }

  const res = await CapacitorHttp.request({
    method: "GET",
    url,
    responseType: "blob",
    connectTimeout: 10000,
    readTimeout: 15000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status}`);
  }

  // 原生端返回 base64 字符串（可能带 data: 前缀），Web 端实现可能返回 Blob
  if (typeof res.data === "string") {
    const commaIdx = res.data.indexOf(",");
    const raw =
      res.data.startsWith("data:") && commaIdx >= 0
        ? res.data.slice(commaIdx + 1)
        : res.data;
    // Android Base64.DEFAULT 每 76 字符插入换行，Filesystem 的解码器不一定容忍
    return raw.replace(/[\s\r\n]+/g, "");
  }
  if (res.data instanceof Blob) return blobToBase64(res.data);
  throw new Error("unexpected cover response data");
}

/**
 * 按文件头判断图片真实格式，避免 webp/png 被写成 .jpg（MediaScanner 按扩展名推断 MIME）。
 * 只解码前 12 字节，不整张图 base64 往返；未知格式回退 jpg，行为不劣于原实现。
 */
function detectImageExt(base64: string): string {
  let head: string;
  try {
    head = atob(base64.slice(0, 16));
  } catch {
    return "jpg";
  }
  const b = (i: number) => head.charCodeAt(i);

  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "jpg";
  if (
    b(0) === 0x89 &&
    b(1) === 0x50 &&
    b(2) === 0x4e &&
    b(3) === 0x47 &&
    b(4) === 0x0d &&
    b(5) === 0x0a &&
    b(6) === 0x1a &&
    b(7) === 0x0a
  )
    return "png";
  // "RIFF" + 4 字节长度 + "WEBP"
  if (
    b(0) === 0x52 &&
    b(1) === 0x49 &&
    b(2) === 0x46 &&
    b(3) === 0x46 &&
    b(8) === 0x57 &&
    b(9) === 0x45 &&
    b(10) === 0x42 &&
    b(11) === 0x50
  )
    return "webp";
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38)
    return "gif";
  if (b(0) === 0x42 && b(1) === 0x4d) return "bmp";
  return "jpg";
}

/**
 * 写入失败时区分权限原因：Android 11+ 写公共 Pictures 需要「所有文件访问权限」，
 * 而 Filesystem.checkPermissions 在 Android 13+ 恒返回 granted，只能靠原生插件自查。
 */
async function reportWriteFailure() {
  let hasPermission = true;
  try {
    ({ hasPermission } = await LocalMusicPlugin.hasAllStoragePermission());
  } catch {
    // 旧版 APK 未同步原生方法时按「权限正常」兜底，避免二次报错
  }

  if (hasPermission) {
    toast.error("保存失败，请重试");
    return;
  }

  toast.error("请开启「所有文件访问权限」后重试", { duration: 4000 });
  await LocalMusicPlugin.openManageStorageSettings().catch(() => {});
}

/** logger 的第三参数只接受 Error，非 Error 会被当成 context 覆盖后续参数。 */
function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export function MusicCover({
  src,
  alt = "Cover",
  className,
  iconClassName,
  fallbackIcon,
  previewable = false,
  previewOpen,
  onPreviewOpenChange,
}: MusicCoverProps) {
  const [error, setError] = useState(false);
  const [internalPreviewOpen, setInternalPreviewOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { push, pop } = useExitLayer();
  const coverUrl = forceHttps(src);

  // 受控时以外界状态为准，否则使用内部开关
  const isPreviewOpen = previewOpen ?? internalPreviewOpen;

  // 打开预览：外部控制时通知父组件；自管时更新内部状态
  const openPreview = useCallback(() => {
    if (previewOpen === undefined) setInternalPreviewOpen(true);
    onPreviewOpenChange?.(true);
  }, [previewOpen, onPreviewOpenChange]);

  const closePreview = useCallback(() => {
    if (previewOpen === undefined) setInternalPreviewOpen(false);
    onPreviewOpenChange?.(false);
  }, [previewOpen, onPreviewOpenChange]);

  // src 变化时重置错误状态，让新的封面 URL 有机会重新加载
  useEffect(() => {
    setError(false);
  }, [src]);

  useEffect(() => {
    if (!isPreviewOpen) return;
    const id = push({ close: closePreview });
    return () => {
      pop(id);
    };
  }, [isPreviewOpen, push, pop, closePreview]);

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!coverUrl || isSaving) return;
    setIsSaving(true);

    const stem = alt.replace(/[\\/:*?"<>|]/g, "_");

    try {
      if (!IS_NATIVE) {
        const response = await fetch(coverUrl);
        const blob = await response.blob();
        // Web 分支为历史遗留，新增功能只考虑 Android 端
        triggerBlobDownload(blob, `${stem}.jpg`);
        return;
      }

      await ensurePermission();

      let base64: string;
      try {
        base64 = await fetchCoverBase64(coverUrl);
      } catch (e) {
        logger.error("MusicCover", "获取封面失败", toError(e), { coverUrl });
        toast.error("封面下载失败，请检查网络");
        return;
      }

      const filename = `${stem}.${detectImageExt(base64)}`;
      const path = `Pictures/OtterMusic/${filename}`;
      try {
        await Filesystem.writeFile({
          path,
          data: base64,
          directory: Directory.ExternalStorage,
          recursive: true,
        });
        toast.success("已保存到 Pictures/OtterMusic");
      } catch (e) {
        logger.error("MusicCover", "写入封面失败", toError(e), {
          path,
          coverUrl,
        });
        await reportWriteFailure();
      }
    } catch (e) {
      logger.error("MusicCover", "保存封面失败", toError(e), { coverUrl });
      toast.error("保存失败，请重试");
    } finally {
      setIsSaving(false);
    }
  };

  if (!src || error) {
    return (
      <div
        className={cn(
          "w-full h-full bg-muted flex items-center justify-center shrink-0",
          className
        )}
        // 与 <img> 分支保持一致：拦掉 WebView 原生长按菜单/title 提示，避免手势被系统接管后 click 丢失
        onContextMenu={(e) => e.preventDefault()}
      >
        {fallbackIcon || (
          <Music2 className={cn("text-muted-foreground/50", iconClassName)} />
        )}
      </div>
    );
  }

  return (
    <>
      <img
        src={coverUrl}
        alt={alt}
        className={cn(
          "w-full h-full object-cover shrink-0",
          previewable && "cursor-pointer",
          className
        )}
        draggable={false}
        onError={() => setError(true)}
        onClick={() => previewable && openPreview()}
        onContextMenu={(e) => e.preventDefault()}
      />

      {isPreviewOpen &&
        createPortal(
          <div
            data-testid="cover-preview-portal"
            className="fixed inset-0 z-500 flex flex-col items-center justify-center bg-black select-none animate-in fade-in duration-200"
            onClick={closePreview}
          >
            <img
              src={coverUrl}
              alt={alt}
              className="max-w-full max-h-[80vh] object-contain pointer-events-none"
            />

            <button
              onClick={handleSave}
              disabled={isSaving}
              className="absolute bottom-5 flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-full text-sm transition-colors border border-white/10 disabled:opacity-50"
            >
              <Download size={16} />
              {isSaving ? "保存中..." : "保存图片"}
            </button>
          </div>,
          document.body
        )}
    </>
  );
}
