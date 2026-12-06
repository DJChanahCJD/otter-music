import { registerPlugin } from "@capacitor/core";

/**
 * 屏幕常亮插件（仅 Android 原生实现）。
 *
 * 给当前窗口加/清 FLAG_KEEP_SCREEN_ON，用于阅读全屏歌词时不息屏。
 * 标记挂在窗口上，Activity 重建后由原生在 onResume 重放，JS 侧只需在
 * 进入/退出歌词视图时各调用一次。
 */
export interface ScreenAwakePlugin {
  /** 设置常亮开关；enabled=false 恢复系统息屏超时 */
  setEnabled(options: { enabled: boolean }): Promise<void>;
}

const ScreenAwake = registerPlugin<ScreenAwakePlugin>("ScreenAwake");

export { ScreenAwake };
