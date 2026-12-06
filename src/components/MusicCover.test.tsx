import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MusicCover } from "./MusicCover";
import { useExitLayerStore } from "@/hooks/useExitLayer";
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { Filesystem } from "@capacitor/filesystem";
import { blobToBase64 } from "@/lib/utils/base64";
import { LocalMusicPlugin } from "@/plugins/local-music";
import toast from "react-hot-toast";
import { ensurePermission } from "@/lib/utils/download";

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
  },
  CapacitorHttp: { request: vi.fn() },
}));

vi.mock("@/lib/api/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/config")>()),
  get IS_NATIVE() {
    return Capacitor.isNativePlatform();
  },
}));

vi.mock("@capacitor/filesystem", () => ({
  Filesystem: { writeFile: vi.fn() },
  Directory: { ExternalStorage: "EXTERNAL_STORAGE" },
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/utils/download", () => ({
  ensurePermission: vi.fn(),
  triggerBlobDownload: vi.fn(),
}));

vi.mock("@/lib/utils/base64", () => ({
  blobToBase64: vi.fn(),
}));

vi.mock("@/plugins/local-music", () => ({
  LocalMusicPlugin: {
    hasAllStoragePermission: vi.fn(),
    openManageStorageSettings: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const SAMPLE_SRC = "https://example.com/cover.jpg";

/** 构造带真实文件头的假封面 base64（尾部补零保证长度足够）。 */
const base64WithHeader = (bytes: number[]) =>
  btoa(String.fromCharCode(...bytes, ...Array(20).fill(0)));

describe("MusicCover preview exit stack integration", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    useExitLayerStore.setState({ stack: [] });
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = undefined;
    container = undefined;
    document.body
      .querySelectorAll('[data-testid="cover-preview-portal"]')
      .forEach((el) => el.remove());
  });

  type CoverRenderProps = {
    previewable?: boolean;
    src?: string | null;
    previewOpen?: boolean;
    onPreviewOpenChange?: (open: boolean) => void;
  };

  const render = (props: CoverRenderProps) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderProps = (p: CoverRenderProps) => ({
      src: p.src ?? SAMPLE_SRC,
      alt: "cover",
      previewable: p.previewable ?? true,
      previewOpen: p.previewOpen,
      onPreviewOpenChange: p.onPreviewOpenChange,
    });
    act(() => {
      root!.render(<MusicCover {...renderProps(props)} />);
    });
    return {
      rerender: (nextProps: CoverRenderProps) => {
        act(() => {
          root!.render(<MusicCover {...renderProps(nextProps)} />);
        });
      },
    };
  };

  const clickCover = () => {
    const img = container?.querySelector("img");
    if (!img) throw new Error("cover img not found");
    act(() => {
      img.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  };

  it("does not push to the stack when preview is closed", () => {
    render({});
    expect(useExitLayerStore.getState().stack).toHaveLength(0);
  });

  it("pushes to the stack when preview opens and pops when preview closes", () => {
    render({});

    clickCover();

    expect(useExitLayerStore.getState().stack).toHaveLength(1);
    expect(
      document.body.querySelector('[data-testid="cover-preview-portal"]')
    ).toBeTruthy();

    act(() => {
      useExitLayerStore.getState().handleExit();
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(0);
    expect(
      document.body.querySelector('[data-testid="cover-preview-portal"]')
    ).toBeFalsy();
  });

  it("handleExit closes the preview and is idempotent on re-trigger", () => {
    render({});
    clickCover();

    act(() => {
      useExitLayerStore.getState().handleExit();
    });
    act(() => {
      useExitLayerStore.getState().handleExit();
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(0);
  });

  it("clicking the overlay also closes the preview and pops the stack", () => {
    render({});
    clickCover();

    const overlay = document.body.querySelector(
      '[data-testid="cover-preview-portal"]'
    ) as HTMLElement | null;
    expect(overlay).toBeTruthy();

    act(() => {
      overlay!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(0);
  });

  it("reopening the preview re-pushes a fresh frame", () => {
    render({});

    clickCover();
    act(() => {
      useExitLayerStore.getState().handleExit();
    });
    expect(useExitLayerStore.getState().stack).toHaveLength(0);

    clickCover();
    expect(useExitLayerStore.getState().stack).toHaveLength(1);
  });

  it("unmounting the component pops its frame and does not leak", () => {
    render({});
    clickCover();
    expect(useExitLayerStore.getState().stack).toHaveLength(1);

    act(() => {
      root?.unmount();
      root = undefined;
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(0);
  });

  it("resets error state when src changes so a new cover can load", () => {
    const { rerender } = render({ src: "invalid-url" });

    const firstImg = container?.querySelector("img");
    expect(firstImg).toBeTruthy();

    act(() => {
      firstImg!.dispatchEvent(new Event("error", { bubbles: true }));
    });

    // 加载失败后显示默认 Icon
    expect(container?.querySelector("img")).toBeFalsy();
    expect(container?.querySelector("svg")).toBeTruthy();

    rerender({ src: SAMPLE_SRC });

    // src 变化后应重新尝试加载图片
    const secondImg = container?.querySelector("img");
    expect(secondImg).toBeTruthy();
    expect(secondImg?.getAttribute("src")).toBe(SAMPLE_SRC);
  });

  it("does not open preview on click when not previewable", () => {
    render({ previewable: false });

    clickCover();

    expect(useExitLayerStore.getState().stack).toHaveLength(0);
    expect(
      document.body.querySelector('[data-testid="cover-preview-portal"]')
    ).toBeFalsy();
  });

  it("opens preview via controlled previewOpen without previewable", () => {
    const onChange = vi.fn();
    const { rerender } = render({
      previewable: false,
      previewOpen: false,
      onPreviewOpenChange: onChange,
    });

    rerender({
      previewable: false,
      previewOpen: true,
      onPreviewOpenChange: onChange,
    });

    expect(useExitLayerStore.getState().stack).toHaveLength(1);
    expect(
      document.body.querySelector('[data-testid="cover-preview-portal"]')
    ).toBeTruthy();

    // 关闭时通知父组件，父组件同步状态后预览消失
    act(() => {
      useExitLayerStore.getState().handleExit();
    });
    expect(onChange).toHaveBeenCalledWith(false);

    rerender({
      previewable: false,
      previewOpen: false,
      onPreviewOpenChange: onChange,
    });
    expect(useExitLayerStore.getState().stack).toHaveLength(0);
    expect(
      document.body.querySelector('[data-testid="cover-preview-portal"]')
    ).toBeFalsy();
  });
});

describe("MusicCover 默认封面长按", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
  });

  it("无封面占位层拦截 contextmenu，避免 WebView 原生长按菜单接管手势", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<MusicCover src={null} alt="cover" />);
    });

    const placeholder = container.firstElementChild as HTMLElement;
    expect(placeholder).toBeTruthy();

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      placeholder.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
  });
});

describe("MusicCover native save", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    useExitLayerStore.setState({ stack: [] });
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(ensurePermission).mockResolvedValue();
    vi.mocked(Filesystem.writeFile).mockResolvedValue({
      uri: "pictures://",
    } as any);
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: "native-base64",
      status: 200,
      headers: {},
      url: SAMPLE_SRC,
    });
    vi.mocked(blobToBase64).mockResolvedValue("base64mock");
    vi.mocked(LocalMusicPlugin.hasAllStoragePermission).mockResolvedValue({
      hasPermission: true,
    });
    vi.mocked(LocalMusicPlugin.openManageStorageSettings).mockResolvedValue();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      blob: vi.fn().mockResolvedValue(new Blob(["fake-image"])),
    }) as any;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    root = undefined;
    container = undefined;
    document.body
      .querySelectorAll('[data-testid="cover-preview-portal"]')
      .forEach((el) => el.remove());
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
  });

  const renderAndSave = async (src: string = SAMPLE_SRC) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<MusicCover src={src} alt="cover" previewable={true} />);
    });

    const img = container?.querySelector("img");
    if (!img) throw new Error("cover img not found");
    act(() => {
      img.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const saveBtn = document.body.querySelector(
      '[data-testid="cover-preview-portal"] button'
    ) as HTMLButtonElement | null;
    if (!saveBtn) throw new Error("save button not found");
    await act(async () => {
      saveBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  };

  it("saves remote cover via CapacitorHttp to bypass WebView CORS", async () => {
    await renderAndSave();

    expect(ensurePermission).toHaveBeenCalled();
    expect(CapacitorHttp.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: SAMPLE_SRC,
        responseType: "blob",
      })
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/Pictures\/OtterMusic\/cover\.jpg$/),
        data: "native-base64",
        directory: "EXTERNAL_STORAGE",
        recursive: true,
      })
    );
  });

  it("saves webp cover with .webp extension", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: base64WithHeader([
        0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
      ]),
      status: 200,
      headers: {},
      url: SAMPLE_SRC,
    });

    await renderAndSave();

    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/Pictures\/OtterMusic\/cover\.webp$/),
      })
    );
  });

  it("saves png cover with .png extension", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: base64WithHeader([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      status: 200,
      headers: {},
      url: SAMPLE_SRC,
    });

    await renderAndSave();

    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/Pictures\/OtterMusic\/cover\.png$/),
      })
    );
  });

  it("falls back to .jpg for unknown image header", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: base64WithHeader([0x00, 0x01, 0x02, 0x03]),
      status: 200,
      headers: {},
      url: SAMPLE_SRC,
    });

    await renderAndSave();

    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/Pictures\/OtterMusic\/cover\.jpg$/),
      })
    );
  });

  it("strips data: prefix and Android Base64 line breaks", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: "data:image/jpeg;base64,native-\r\nbase64",
      status: 200,
      headers: {},
      url: SAMPLE_SRC,
    });

    await renderAndSave();

    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ data: "native-base64" })
    );
  });

  it("uses fetch for blob: cover URLs (Bilibili native covers)", async () => {
    await renderAndSave("blob:http://localhost/cover-blob");

    expect(CapacitorHttp.request).not.toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "blob:http://localhost/cover-blob"
    );
    expect(blobToBase64).toHaveBeenCalled();
    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ data: "base64mock" })
    );
  });

  it("takes base64 payload directly from data: cover URLs", async () => {
    await renderAndSave("data:image/jpeg;base64,embedded-base64");

    expect(CapacitorHttp.request).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ data: "embedded-base64" })
    );
  });

  it("shows download error and skips write when HTTP fails", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      data: "",
      status: 403,
      headers: {},
      url: SAMPLE_SRC,
    });

    await renderAndSave();

    expect(toast.error).toHaveBeenCalledWith("封面下载失败，请检查网络");
    expect(Filesystem.writeFile).not.toHaveBeenCalled();
  });

  it("guides to all-files-access settings when write fails without permission", async () => {
    vi.mocked(Filesystem.writeFile).mockRejectedValue(new Error("EACCES"));
    vi.mocked(LocalMusicPlugin.hasAllStoragePermission).mockResolvedValue({
      hasPermission: false,
    });

    await renderAndSave();

    expect(toast.error).toHaveBeenCalledWith(
      "请开启「所有文件访问权限」后重试",
      { duration: 4000 }
    );
    expect(LocalMusicPlugin.openManageStorageSettings).toHaveBeenCalled();
  });

  it("shows generic error when write fails with permission granted", async () => {
    vi.mocked(Filesystem.writeFile).mockRejectedValue(new Error("EIO"));

    await renderAndSave();

    expect(toast.error).toHaveBeenCalledWith("保存失败，请重试");
    expect(LocalMusicPlugin.openManageStorageSettings).not.toHaveBeenCalled();
  });
});
