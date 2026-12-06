import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useKeepScreenOn } from "./useKeepScreenOn";

/** 用 getter 暴露，方便模拟"旧 APK 没有该原生方法"（setEnabled 为 undefined） */
const pluginMocks = vi.hoisted(() => ({
  setEnabled: undefined as undefined | ReturnType<typeof vi.fn>,
}));

vi.mock("@/plugins/screen-awake", () => ({
  get ScreenAwake() {
    return {
      get setEnabled() {
        return pluginMocks.setEnabled;
      },
    };
  },
}));

const configMocks = vi.hoisted(() => ({ isNative: true }));

vi.mock("@/lib/api/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/config")>()),
  get IS_NATIVE() {
    return configMocks.isNative;
  },
}));

describe("useKeepScreenOn", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    configMocks.isNative = true;
    pluginMocks.setEnabled = vi.fn().mockResolvedValue(undefined);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  /** 以指定 active 渲染一次；重复调用即模拟状态切换 */
  const render = (active: boolean) => {
    function Harness() {
      useKeepScreenOn(active);
      return null;
    }

    act(() => {
      root!.render(<Harness />);
    });
  };

  const cleanup = () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = undefined;
    container = undefined;
  };

  it("激活时开启常亮，失活时清除", () => {
    render(true);

    expect(pluginMocks.setEnabled).toHaveBeenCalledWith({ enabled: true });

    render(false);

    expect(pluginMocks.setEnabled).toHaveBeenLastCalledWith({ enabled: false });

    cleanup();
  });

  it("挂载即失活时不下任何指令", () => {
    render(false);

    expect(pluginMocks.setEnabled).not.toHaveBeenCalled();

    cleanup();
  });

  it("卸载时清除常亮", () => {
    render(true);
    pluginMocks.setEnabled?.mockClear();

    cleanup();

    expect(pluginMocks.setEnabled).toHaveBeenCalledWith({ enabled: false });
  });

  it("Web 端（非原生）不触碰原生方法", () => {
    configMocks.isNative = false;

    render(true);

    expect(pluginMocks.setEnabled).not.toHaveBeenCalled();

    cleanup();
  });

  it("旧 APK 缺少该原生方法时不抛错", () => {
    pluginMocks.setEnabled = undefined;

    expect(() => render(true)).not.toThrow();

    cleanup();
  });
});
