package com.otterhub.music;

import android.view.Window;
import android.view.WindowManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 屏幕常亮插件（FLAG_KEEP_SCREEN_ON）。
 *
 * 只做一件事：按 JS 侧状态给当前 Activity 窗口加/清 KEEP_SCREEN_ON 标记，
 * 让用户在阅读全屏歌词时屏幕不按系统超时息屏。
 *
 * 标记挂在窗口上而非进程上：窗口重建（Activity 重建）后标记丢失，
 * 因此记录最近一次状态并在 onResume 重放，JS 侧不需要感知生命周期。
 * 应用退到后台时窗口不可见，标记自然不生效，无需额外清除。
 */
@CapacitorPlugin(name = "ScreenAwake")
public class ScreenAwakePlugin extends Plugin {

    /** JS 侧期望的常亮状态，onResume 时据此重放 */
    private boolean enabled;

    /** 按当前状态给窗口加/清标记；窗口不可用（Activity 已销毁）时忽略 */
    private void apply() {
        Window window = getActivity() == null ? null : getActivity().getWindow();
        if (window == null) return;

        if (enabled) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    /** 设置常亮开关（幂等）；窗口操作必须切主线程 */
    @PluginMethod
    public void setEnabled(PluginCall call) {
        enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));

        if (getActivity() == null) {
            call.reject("activity not available");
            return;
        }

        getActivity().runOnUiThread(this::apply);
        call.resolve();
    }

    /** 回到前台时重放标记，覆盖「窗口重建后标记丢失」的情况 */
    @Override
    protected void handleOnResume() {
        if (enabled) {
            apply();
        }
    }
}
