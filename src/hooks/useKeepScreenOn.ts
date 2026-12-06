import { useEffect } from "react";
import { IS_NATIVE } from "@/lib/api/config";
import { logger } from "@/lib/logger";
import { ScreenAwake } from "@/plugins/screen-awake";

/**
 * 屏幕常亮（Android FLAG_KEEP_SCREEN_ON）。
 *
 * 只在 `active` 为真时保持常亮，`active` 转假或卸载时立即清除，
 * 避免用户离开歌词视图后仍然息不了屏。`active` 初值即为假时不下任何指令
 * （窗口本来没有标记，无需清）。
 *
 * 原生方法不存在（Web 端 / 旧 APK 未同步原生改动）时静默跳过：
 * 插件代理对未注册方法给的是 undefined，直接调用会同步抛 TypeError。
 */
export function useKeepScreenOn(active: boolean) {
  useEffect(() => {
    if (!IS_NATIVE || !active) return;

    const probe = ScreenAwake as Partial<typeof ScreenAwake>;
    if (typeof probe.setEnabled !== "function") return;

    ScreenAwake.setEnabled({ enabled: true }).catch((e: unknown) =>
      logger.error("ScreenAwake", "setEnabled(true) failed", e)
    );

    return () => {
      ScreenAwake.setEnabled({ enabled: false }).catch((e: unknown) =>
        logger.error("ScreenAwake", "setEnabled(false) failed", e)
      );
    };
  }, [active]);
}
