import { useState, useEffect, useRef } from "react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Link2, Loader2, Upload, ListMusic, Braces, Copy } from "lucide-react";
import { MusicCover } from "@/components/MusicCover";
import { useMusicStore } from "@/store/music-store";
import { toastUtils } from "@/lib/utils/toast";
import { logger } from "@/lib/logger";
import { detectPlatform, type Platform } from "@/lib/platform-detector";
import { readClipboardText, writeClipboardText } from "@/lib/clipboard";

// 聚合各平台 API 导入
import * as netease from "@/lib/netease/netease-api";
import * as qqmusic from "@/lib/qqmusic/qqmusic-api";
import * as kugou from "@/lib/kugou/kugou-api";
import * as kuwo from "@/lib/kuwo/kuwo-api";
import * as migu from "@/lib/migu/migu-api";
import * as appleMusic from "@/lib/apple-music/apple-playlist-importer";

import { importPlaylist } from "@/lib/utils/playlist-backup";
import {
  validateAndParse,
  convertToMusicTracks,
  TEXT_IMPORT_PROMPT,
  type TextPlaylistInput,
} from "@/lib/utils/text-playlist-import";
import type { MusicTrack } from "@/types/music";

function parseInput(text: string) {
  return text.trim().match(/https?:\/\/[^\s]+/i)?.[0] || "";
}

const PLATFORM_LABELS: Record<Platform, string> = {
  netease: "网易云音乐",
  qq: "QQ音乐",
  kugou: "酷狗音乐",
  kuwo: "酷我音乐",
  migu: "咪咕音乐",
  apple: "Apple Music",
};

// 平台解析策略配置
const platformStrategies: Record<
  Platform,
  {
    resolveId: (url: string) => any;
    getDetail: (id: any) => Promise<any>;
    convert: (song: any) => MusicTrack;
  }
> = {
  netease: {
    resolveId: (url) => {
      const res = netease.resolveUrl(url);
      if (!res || res.type !== "playlist")
        throw new Error(
          res ? "此链接为单曲或专辑，暂仅支持歌单导入" : "无法解析此链接"
        );
      return res.id;
    },
    getDetail: netease.getPlaylistDetail,
    convert: netease.convertSongToMusicTrack,
  },
  qq: {
    resolveId: (url) =>
      qqmusic.parseQqMusicUrl(url) ||
      (() => {
        throw new Error("无法从此链接提取歌单ID");
      })(),
    getDetail: qqmusic.getQqPlaylistDetail,
    convert: qqmusic.convertQqSongToMusicTrack,
  },
  kugou: {
    resolveId: async (url) =>
      (await kugou.resolveKugouPlaylistId(url)) ||
      (() => {
        throw new Error("无法从此链接提取歌单ID");
      })(),
    getDetail: kugou.getKugouPlaylistDetail,
    convert: kugou.convertKugouSongToMusicTrack,
  },
  kuwo: {
    resolveId: (url) =>
      kuwo.parseKuwoPlaylistUrl(url) ||
      (() => {
        throw new Error("无法从此链接提取歌单ID");
      })(),
    getDetail: kuwo.getKuwoPlaylistDetail,
    convert: kuwo.convertKuwoSongToMusicTrack,
  },
  migu: {
    resolveId: async (url) =>
      (await migu.resolveMiguPlaylistId(url)) ||
      (() => {
        throw new Error("无法从此链接提取歌单ID");
      })(),
    getDetail: migu.getMiguPlaylistDetail,
    convert: migu.convertMiguSongToMusicTrack,
  },
  apple: {
    resolveId: (url) => {
      const id = appleMusic.parsePlaylistId(url);
      if (!id) throw new Error("无法解析此 Apple Music 链接");
      return url;
    },
    getDetail: (url: string) => appleMusic.fetchPlaylist(url),
    convert: appleMusic.convertToMusicTrack,
  },
};

type Phase = "input" | "loading" | "preview" | "error" | "importing";

interface PlaylistPreview {
  name: string;
  coverUrl: string;
  trackCount: number;
  tracks: MusicTrack[];
  platform: Platform;
}

interface PlaylistImportDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function PlaylistImportDrawer({
  open,
  onOpenChange,
}: PlaylistImportDrawerProps) {
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<Phase>("input");
  const [preview, setPreview] = useState<PlaylistPreview | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [activeTab, setActiveTab] = useState<"link" | "file" | "text">("link");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // 文本导入状态
  const [textInput, setTextInput] = useState("");
  const [textPhase, setTextPhase] = useState<
    "input" | "error" | "preview" | "importing"
  >("input");
  const [textError, setTextError] = useState("");
  const [textPreview, setTextPreview] = useState<TextPlaylistInput | null>(
    null
  );

  const reset = () => {
    setUrl("");
    setPhase("input");
    setPreview(null);
    setErrorMsg("");
    setTextInput("");
    setTextPhase("input");
    setTextPreview(null);
    setTextError("");
  };

  const handleClose = () => {
    onOpenChange(false);
    reset();
  };

  // 自动读取剪贴板
  useEffect(() => {
    if (!open || url) return;
    readClipboardText()
      .then((text) => {
        const extractedUrl = parseInput(text);
        const platform = detectPlatform(extractedUrl);
        if (extractedUrl && platform) {
          setUrl(extractedUrl);
          toastUtils.success(`已识别${PLATFORM_LABELS[platform]}歌单链接`, {
            id: "clipboard-import",
          });
        }
      })
      .catch(() => {});
  }, [open, url]);

  // 统一的核心获取逻辑
  const handleFetch = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;

    const platform = detectPlatform(trimmed);
    if (!platform) {
      setErrorMsg(
        "不支持的链接格式，目前支持网易云、QQ、酷狗、酷我、咪咕音乐和 Apple Music 的歌单链接"
      );
      setPhase("error");
      return;
    }

    setPhase("loading");

    try {
      const strategy = platformStrategies[platform];
      const playlistId = await strategy.resolveId(trimmed);
      const detail = await strategy.getDetail(playlistId);

      // 处理不同平台的数据结构
      let songs: unknown[] = [];
      if (platform === "apple") {
        // Apple Music 使用 tracks 数组
        songs =
          (
            detail as import("@/lib/apple-music/apple-playlist-importer").AppleMusicPlaylist
          ).tracks || [];
      } else {
        songs = detail?.tracks || detail?.songs || [];
      }

      if (!detail || !songs?.length) {
        throw new Error(!detail ? "获取歌单信息失败" : "歌单为空，无法导入");
      }

      const tracks = songs.map(strategy.convert);
      setPreview({
        name: detail.name,
        coverUrl:
          detail.coverImgUrl || detail.coverUrl || detail.artworkUrl || "",
        trackCount: detail.trackCount || tracks.length,
        tracks,
        platform,
      });
      setPhase("preview");
    } catch (e: any) {
      logger.error("PlaylistImportDrawer", "Fetch failed", e);
      const msg = e?.message || "获取歌单失败";
      setErrorMsg(msg.includes("timeout") ? "请求超时，请检查网络后重试" : msg);
      setPhase("error");
    }
  };

  const savePlaylistToStore = (
    name: string,
    coverUrl: string | undefined,
    tracks: MusicTrack[]
  ) => {
    const playlistId = useMusicStore.getState().createPlaylist(name, coverUrl);
    useMusicStore.getState().setPlaylistTracks(playlistId, tracks);
    toastUtils.success(`成功导入歌单「${name}」\n共 ${tracks.length} 首歌曲`);
    handleClose();
  };

  const handleUrlImport = async () => {
    if (!preview) return;
    setPhase("importing");
    try {
      savePlaylistToStore(preview.name, preview.coverUrl, preview.tracks);
    } catch (e) {
      logger.error("PlaylistImportDrawer", "Import failed", e);
      toastUtils.error("导入失败，请重试");
      setPhase("preview");
    }
  };

  /** 处理文件导入核心逻辑 */
  const processFile = async (file: File) => {
    if (!file.name.endsWith(".json")) {
      toastUtils.error("仅支持 .json 格式文件");
      return;
    }
    try {
      const { name, tracks } = await importPlaylist(file);
      savePlaylistToStore(name, undefined, tracks);
    } catch (error: any) {
      logger.error("PlaylistImportDrawer", "File import failed", error);
      toastUtils.error(error?.message || "导入失败");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await processFile(file);
  };

  const handleTextValidate = () => {
    const result = validateAndParse(textInput);
    if (result.valid) {
      setTextPreview(result.data);
      setTextError("");
      setTextPhase("preview");
    } else {
      setTextError(result.error);
      setTextPreview(null);
      setTextPhase("error");
    }
  };

  const handleTextImport = async () => {
    if (!textPreview) return;
    setTextPhase("importing");
    try {
      const tracks = convertToMusicTracks(textPreview);
      savePlaylistToStore(textPreview.name, undefined, tracks);
    } catch (e) {
      logger.error("PlaylistImportDrawer", "Text import failed", e);
      toastUtils.error("导入失败，请重试");
      setTextPhase("preview");
    }
  };

  const handleCopyPrompt = async () => {
    const ok = await writeClipboardText(TEXT_IMPORT_PROMPT);
    if (ok) {
      toastUtils.success("提示词已复制到剪贴板");
    } else {
      toastUtils.error("复制失败，请手动复制");
    }
  };

  return (
    <Drawer open={open} onOpenChange={(isOpen) => !isOpen && handleClose()}>
      {/* 固定高度：vaul 的 Content 默认 h-auto，内部 flex-1 + overflow-hidden 会把内容区压到 0 */}
      <DrawerContent className="h-[70vh] outline-none overflow-hidden flex flex-col">
        <DrawerHeader className="pb-2 shrink-0">
          <DrawerTitle className="text-center text-lg font-bold">
            导入歌单
          </DrawerTitle>
        </DrawerHeader>

        <Tabs
          defaultValue="link"
          className="px-5 flex-1 min-h-0 flex flex-col overflow-hidden"
          onValueChange={(v) => setActiveTab(v as "link" | "file" | "text")}
        >
          <TabsList className="w-full">
            <TabsTrigger value="link" className="flex-1">
              <Link2 className="h-4 w-4 mr-1.5" />
              链接
            </TabsTrigger>
            <TabsTrigger value="file" className="flex-1">
              <Upload className="h-4 w-4 mr-1.5" />
              文件
            </TabsTrigger>
            <TabsTrigger value="text" className="flex-1">
              <Braces className="h-4 w-4 mr-1.5" />
              文本
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="link"
            className="mt-4 space-y-4 min-h-0 overflow-y-auto"
          >
            {phase === "input" && (
              <>
                <div className="relative">
                  {/* 不设 autoFocus：打开即弹键盘会触发 vaul 覆写 inline height，收起后压掉预览区 */}
                  <Link2 className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    className="pl-9 h-11 bg-muted/40 border-none rounded-xl focus-visible:ring-1 font-mono text-sm"
                    placeholder="输入歌单链接..."
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleFetch()}
                  />
                </div>
                <p className="text-xs text-muted-foreground px-1">
                  「在官方 APP 打开歌单」 → 「分享」 → 「复制链接」
                </p>
              </>
            )}

            {phase === "loading" && (
              <div className="flex flex-col items-center py-12 gap-3">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">
                  正在获取歌单信息...
                </p>
              </div>
            )}

            {phase === "preview" && preview && (
              <div className="space-y-4">
                <div className="bg-muted/30 rounded-2xl p-4 flex items-center gap-4">
                  <MusicCover
                    src={preview.coverUrl}
                    alt={preview.name}
                    className="w-20 h-20 rounded-xl shadow-lg"
                    fallbackIcon={
                      <ListMusic className="h-8 w-8 text-muted-foreground" />
                    }
                  />
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-base truncate">
                      {preview.name}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-1">
                      {PLATFORM_LABELS[preview.platform]} · {preview.trackCount}{" "}
                      首歌曲
                    </p>
                  </div>
                </div>
              </div>
            )}

            {phase === "error" && (
              <div className="text-center py-8 space-y-4">
                <p className="text-sm text-destructive">{errorMsg}</p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="file" className="mt-4 min-h-0 overflow-y-auto">
            <div
              className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-muted/20 transition-colors ${
                isDragOver
                  ? "border-primary bg-primary/10"
                  : "border-muted-foreground/25"
              }`}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragEnter={handleDragEnter}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <Upload className="h-10 w-10 text-muted-foreground/60 mx-auto mb-3" />
              <p className="text-sm font-medium text-foreground">
                点击或拖拽 JSON 文件到此处
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                仅支持本应用导出的 .json 格式歌单文件
              </p>
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                accept=".json"
                onChange={handleFileImport}
              />
            </div>
          </TabsContent>

          <TabsContent
            value="text"
            className="mt-4 flex-1 min-h-0 overflow-hidden flex flex-col"
          >
            <div className="flex-1 overflow-y-auto space-y-3 min-h-0">
              {/* JSON 输入区 */}
              <Textarea
                className="min-h-32 max-h-48 bg-muted/40 border-none rounded-xl focus-visible:ring-1 font-mono text-sm resize-none overflow-y-auto"
                placeholder={`{\n  "name": "歌单名称",\n  "tracks": [\n    { "name": "歌名", "artist": ["歌手"] }\n  ]\n}`}
                value={textInput}
                onChange={(e) => {
                  setTextInput(e.target.value);
                  if (textPhase !== "input") setTextPhase("input");
                }}
              />
              <div className="flex items-center justify-between px-1">
                <p className="text-xs text-muted-foreground">
                  将歌曲列表发送给 AI，粘贴返回的 JSON 即可导入
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={handleCopyPrompt}
                >
                  <Copy className="h-3 w-3 mr-1" />
                  复制提示词
                </Button>
              </div>

              {/* 校验结果展示 */}
              {textPhase === "error" && (
                <div className="text-center py-3">
                  <p className="text-sm text-destructive">{textError}</p>
                </div>
              )}

              {textPhase === "preview" && textPreview && (
                <div className="bg-muted/30 rounded-2xl p-4 flex items-center gap-4">
                  <div className="w-14 h-14 rounded-xl bg-muted/40 flex items-center justify-center shrink-0 flex-[0_0_56px] min-w-14 min-h-14">
                    <div className="h-6 w-6 shrink-0 flex-[0_0_24px] min-w-6 min-h-6">
                      <ListMusic
                        size={24}
                        className="h-full w-full text-muted-foreground"
                      />
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-base truncate">
                      {textPreview.name}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-1">
                      {textPreview.tracks.length} 首歌曲
                    </p>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>

        <DrawerFooter className="px-5 pt-2 pb-4 shrink-0">
          {activeTab === "link" && (
            <div className="mt-2 w-full space-y-2">
              {phase === "error" && (
                <Button
                  variant="outline"
                  className="h-12 rounded-2xl w-full"
                  onClick={() => setPhase("input")}
                >
                  返回修改链接
                </Button>
              )}
              {(phase === "input" || phase === "error") && (
                <Button
                  className="h-12 rounded-2xl shadow-lg w-full"
                  disabled={!url.trim()}
                  onClick={handleFetch}
                >
                  {phase === "error" ? "重试" : "获取歌单"}
                </Button>
              )}
              {phase === "loading" && (
                <Button className="h-12 rounded-2xl w-full" disabled>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  获取中...
                </Button>
              )}
              {phase === "preview" && (
                <div className="flex gap-2 w-full">
                  <Button
                    variant="ghost"
                    className="h-12 rounded-2xl flex-1"
                    onClick={() => setPhase("input")}
                  >
                    返回
                  </Button>
                  <Button
                    className="h-12 rounded-2xl shadow-lg flex-[2]"
                    onClick={handleUrlImport}
                  >
                    确认导入
                  </Button>
                </div>
              )}
              {phase === "importing" && (
                <Button className="h-12 rounded-2xl w-full" disabled>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  导入中...
                </Button>
              )}
            </div>
          )}

          {activeTab === "text" && (
            <div className="mt-2 w-full space-y-2">
              {textPhase === "error" && (
                <Button
                  variant="outline"
                  className="h-12 rounded-2xl w-full"
                  onClick={() => setTextPhase("input")}
                >
                  返回修改
                </Button>
              )}
              {(textPhase === "input" || textPhase === "error") && (
                <Button
                  className="h-12 rounded-2xl shadow-lg w-full"
                  disabled={!textInput.trim()}
                  onClick={handleTextValidate}
                >
                  {textPhase === "error" ? "重新校验" : "校验 JSON"}
                </Button>
              )}
              {textPhase === "preview" && (
                <div className="flex gap-2 w-full">
                  <Button
                    variant="ghost"
                    className="h-12 rounded-2xl flex-1"
                    onClick={() => setTextPhase("input")}
                  >
                    返回
                  </Button>
                  <Button
                    className="h-12 rounded-2xl shadow-lg flex-[2]"
                    onClick={handleTextImport}
                  >
                    确认导入
                  </Button>
                </div>
              )}
              {textPhase === "importing" && (
                <Button className="h-12 rounded-2xl w-full" disabled>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  导入中...
                </Button>
              )}
            </div>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
