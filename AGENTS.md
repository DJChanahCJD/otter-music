# Repository Guidelines

Otter Music 是一款 Capacitor 混合架构音乐播放器。当前仅面向 Android 原生端；代码中的 Web 分支（`IS_NATIVE` 判断）属历史遗留，新增功能只考虑 Android 端。

## 架构概览

| 层               | 说明                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/components` | UI 与页面组件，Web/Android 共享                                                                                                                                       |
| `src/hooks`      | 播放控制与应用行为钩子                                                                                                                                                |
| `src/lib`        | 共享逻辑：API 客户端、音乐提供方、存储、工具函数                                                                                                                      |
| `src/store`      | Zustand store 层，通过 `partialize` 选择性持久化至 IndexedDB                                                                                                          |
| `src/plugins`    | 自定义 Capacitor 插件（`LocalMusicPlugin`、`BilibiliProxyPlugin`、`AudioRoutePlugin`、`WebViewLoginPlugin`、`DesktopLyricPlugin`、`ScreenAwakePlugin`）的 TS 接口定义 |
| `src/routes`     | react-router-dom 路由层定义                                                                                                                                           |
| `src/types`      | 共享 TypeScript 类型定义                                                                                                                                              |
| `android/`       | Capacitor Android 项目，自定义插件原生实现在此                                                                                                                        |
| `shared/`        | 前后端共享代码，包含类型定义、工具函数                                                                                                                                |
| `functions/`     | Cloudflare functions, 基于 Hono 框架                                                                                                                                  |

`shared/` 和 `functions/` 是 npm workspaces，`shared/` 以 `@otter-music/shared` 导入。

## 常用命令

- 安装：`npm install`
- 开发：`npm run dev`
- 类型检查：`npm run typecheck`
- 代码检查：`npm run lint`
- 测试：`npm run test`
- Android 同步：`npm run cap:sync:android`
- 构建：`npm run build`

## 多端适配规则

平台检测入口为 `src/lib/api/config.ts` 中的 `IS_NATIVE = Capacitor.isNativePlatform()`。

- **UI 层**：组件优先写共享代码。仅在 Web 端完全不需要某个 UI（如 `DownloadDirectorySelect`）时，用 `if (!IS_NATIVE) return null` 守卫，而非拆成两个组件。
- **逻辑层**：用 `IS_NATIVE` 做条件分支，而非创建两套实现。例如：下载用 `@capacitor/filesystem`（原生）vs 浏览器 download API（Web）；网络请求原生优先直连 API，Web 走代理。
- **API 层**：`src/lib/api/config.ts` 已封装平台感知的 URL 选择和超时逻辑，新增 API 调用应复用该层而非自行判断平台。
- **原生插件**：修改 `android/` 下的插件 Java 实现或新增 Capacitor 插件方法后，必须同步更新 `src/plugins/` 下对应的 TS 接口定义。运行 `npm run cap:sync:android` 同步 Web 资源到 Android 项目后才能真机验证。
- **本地音乐扫描配置**：全盘扫描的排除目录与过滤配置（最小文件大小、排除扩展名）只存原生 `SharedPreferences`（`LocalMusicExcluded` / `LocalMusicScanFilter`），不进 Zustand、不参与同步；改动过滤字段需同时改 `LocalMusicPlugin.java`、`src/plugins/local-music/index.ts` 与 `LocalMusicPage.tsx`。过滤只作用全盘扫描，MediaStore 快速扫描不受影响。UI 支持任意阈值（0–100 MB，与原生 `MAX_MIN_FILE_SIZE_KB` 同步）与任意受支持扩展名；`LocalMusicPage.tsx` 的 `SUPPORTED_AUDIO_EXTENSIONS` 是原生 `AUDIO_EXTENSIONS` 的副本，新增/移除音频格式需同时改两处，否则前端校验与扫描范围不一致。
- **第三方插件改造（patch-package）**：需要改动 `node_modules` 下第三方 Capacitor 插件的原生实现时，**不要直接改完就算**，必须用 `patch-package` 固化：
  1. 直接修改 `node_modules/<pkg>/` 下的文件（Java、`res/`、`.d.ts` 等）；
  2. 先移走插件目录里的 gradle 构建产物（如 `android/build`，否则会被打进补丁；Windows 上这些产物路径过长，会让 `git add` 直接失败，`--exclude` 无法规避，必须移走）；
  3. 执行 `npx patch-package <pkg>`，补丁落在 `patches/`（已由 `postinstall: patch-package` 在每次 `npm install` 后自动应用）。
     生成后务必检查补丁里没有混入 `.gradle/`、`.settings/`、`.classpath` 等本地垃圾文件（可用 `--exclude` 或手工清理补丁文本），并用 `npx patch-package` 验证能干净应用。
- **新增依赖**：优先用 JS/TS 方案解决。只有涉及文件系统、蓝牙、通知等必须原生 API 的场景才引入 Capacitor 插件。
- **音乐API**：默认直连 GD 音乐台 API，失败自动回退后端 functions 代理（`/music-api`、`/proxy`，见 `src/lib/api/config.ts` 的 `getOrderedMusicApiUrls`）。严禁自己实现加密算法，优先使用已有的加密库`node-forge`。
- **下载元数据内嵌**：容器格式按文件头判断（`src/lib/utils/download.ts` 的 `detectAudioContainer`），不看扩展名——无损音质可能拿回 FLAC 而 `track.audioFormat` 未标记。标签收集在 `id3-embed.ts`，写入在 `tag-writer.ts`（依赖 `music-metadata`，体积较大，**只能动态 import**，不要进首屏包）。MP3 写标题/歌手/专辑/封面/歌词（ID3v2.3，整体替换旧标签），FLAC 只写封面与歌词。原生端由 `planUpdate` 通过 `FilesystemTokenizer` 只读取文件头与旧标签，再由 `LocalMusicPlugin.applyParts` 按区间复制音频、写临时文件后替换原文件：音频帧不过桥，因此没有体积上限；标签无变化（`action` 为 `none`）时不写文件。调用前必须先过 `isApplyPartsSupported()` 探测（旧 APK 没有该方法）。新增需内嵌的格式时沿用此路径，只扩展 `TagContainer`、`detectAudioContainer` 与对应写入选项。
- **安全区**：顶部内边距统一消费 `--safe-area-top`（`.pt-safe` 或 tab 页的 `--tab-bar-top-offset`）。Android 14 及以下没有原生注入（`SystemBars` 只在 API 35+ 注入），由 `src/lib/safe-area.ts` 的 `applyTopSafeAreaFallback()` 在启动时按系统栏占用补兜底值。**不要在同一个元素上并列 `pt-safe` 与任意值 `pt-[...]`**：两者同处 utilities layer、特异性相同，后定义的 `.pt-safe` 会静默覆盖前者。
- **Lucide 图标 Android 兼容**：在低版本 Android WebView 下，被 `bg-*` + Flex 容器包裹的 `<Icon />` 可能被压缩至 0 像素。直接在 SVG 上加 `shrink-0` 无效（低版本 WebView 对 SVG 的 `flex-shrink: 0` 支持有 bug），因此 `shrink-0` 必须加在外层 `div` 上。修复方案：用外层 `div` 包裹 SVG，`div` 固定尺寸 + `shrink-0`，并建议显式声明 `flex-[0_0_Npx]` 与 `min-w-* min-h-*` 作为兜底，内层 SVG 用 `h-full w-full` 继承尺寸。示例：`<div className="h-6 w-6 shrink-0 flex-[0_0_24px] min-w-6 min-h-6"><Icon size={24} className="h-full w-full" /></div>`

## 编码约定

- 使用 TypeScript，`@/` 路径别名指向 `src/`
- Zustand store 放在 `src/store/`，新增持久化字段需在 `partialize` 中声明
- 保持改动最小，不引入无必要的抽象或依赖
- 修改播放、同步、Store 逻辑时，补充或更新对应测试
- 重要业务逻辑应使用 `src/lib/logger.ts` 记录日志 info、error、warn 等
- 使用 Tailwind CSS 4 + shadcn/ui (New York)，UI 原语位于 `src/components/ui/`
- 移动端优先，极简主义。当前 apk 大小仅 2 MB，包体积和性能需要优先考虑。

## 统一退出栈（useExitLayer）

Android 原生返回键与 Web 端 Esc 由 `RootLayout` 统一拦截，转发到 `useExitLayerStore`。所有"占用屏幕的浮层"（Drawer、全屏播放器、封面预览等）都应通过 `src/hooks/useExitLayer` 接入同一个 LIFO 栈，**最后打开的层最先响应 back/Esc**。

- API：`useExitLayer()` 返回 `{ push, pop, handleExit, isEmpty }`。`push({ close })` 在层打开时入栈，`pop(id)` 在层关闭时出栈；`handleExit` 关闭栈顶。
- 接入模式（与现有 `ui/drawer.tsx`、`RootLayout.tsx`、`MusicCover.tsx` 一致）：
  ```ts
  useEffect(() => {
    if (!isOpen) return;
    const id = push({ close: () => setOpen(false) });
    return () => pop(id);
  }, [isOpen, push, pop]);
  ```
- **不要**用 `priority` 数字或硬编码串联关闭顺序——栈序就是用户的"打开时间"直觉，新接入的层应直接走 `push/pop`。
- **不要**把"导航跳转"（如点击按钮跳路由）当成退出行为。back/Esc 走栈；主动跳路由是业务动作，不归栈管。
- 修改退出栈或新增接入点时，补充或更新 `src/hooks/useExitLayer.test.ts` 及对应组件单测。

## 音源 Provider 能力规范

`IMusicProvider` 定义了核心能力（`search`/`getUrl`/`getPic`/`getLyric`）和可选扩展能力。新增音源时：

- **必须**实现 `searchArtist` 和 `searchAlbum`（最低限度委托给 `this.search`）。这两个方法当前只作为"支持站内搜索"的能力标志，由 `src/lib/music-provider/search-source.ts` 的 `resolveFallbackSearchSource` 读取：歌手/专辑跳转回退到搜索页时锁定单音源（优先取条目自身音源，不可搜则回退网易云），不再默认走聚合搜索——聚合需等待全部音源返回，会明显拖慢跳转。
- `getArtistDetail`/`getAlbumDetail`/`getSongDetail` 为可选能力，仅在音源有独立详情页路由时才需实现。当前详情页（`NeteaseDetail`）耦合网易云 API；QQ 音源只实现了 `getAlbumDetail`，对应自有页面 `QqAlbumDetail`（`/qq-album/:mid`）；其余能力不实现，走搜索回退。
- **QQ 专辑跳转依赖数据层**：`shared/src/utils/music/qqmusic.ts` 的 4 个转换函数都会回填 `album_id`（albummid）。`MusicTrackMobileMenu` 按 `track.source === "qq"` 分流到 `/qq-album`；历史数据（无该字段）先用 `resolveQqAlbumMid` 按专辑名解析 albummid，仍失败才回退单音源搜索。QQ 歌手跳转仍走搜索页（`artist_ids` 未回填）。
- **跨源回退页**同为 `QqAlbumDetail`（路由 `/qq-album/:mid`），网易云专辑取不到内容时启用：
  1. 跳 `/netease-album/:id` 时通过 route state 带上 `albumFallback: { name, artist }`，入口有四个：`MusicTrackMobileMenu`、`ArtistAlbumSheet`、`AwardsChart`、`BillboardEntryGrid`；
  2. `NeteaseDetail` 加载失败（`error`）时用该关键词经 QQ `smartbox_new.fcg` 解析 albummid（`resolveQqAlbumMid`，取舍顺序：精确名+歌手一致 → 名包含+歌手一致 → 仅名精确 → 仅名包含；后两级是给「网易云无版权、QQ 歌手署名不同」留的放宽，不要再收紧成必须歌手一致），再取专辑详情：优先旧版 `fcg_v8_album_info_cp.fcg`（单请求含元信息+全部曲目），失败或无曲目时退回 `musicu.fcg` 的 `req_0`+`req_1`；
  3. 解析不到则保留原错误页；`MusicTrackMobileMenu` 里连网易云专辑 ID 都拿不到时直接试 QQ（仍失败则走默认单音源搜索，不做聚合）。
- **单一音质音源**（只有一档音频流，如 higequ、jamendo、B站、本地、播客）：`getUrl` 忽略 `br`，并把音源名加入 `src/hooks/useAudioTrackLoader.ts` 的 `skipQualityReload` 列表，让切音质静默跳过重载，避免多余请求与播放中断。
- **免鉴权优先**：新音源优先复用站点自身的网页接口（如 jamendo、higequ 的页面/站点接口），不引入需要注册 `client_id` 或额外签名的开发者 API；接口细节（签名头、分页参数、直链模板）写在 `src/lib/<source>/` 的模块注释里，不在根文档重复。

## 媒体会话、车机歌词与桌面歌词（Android）

系统媒体控件（通知栏/锁屏/蓝牙）的原生实现**不在 `android/` 下**，而在第三方插件补丁 `patches/@jofr+capacitor-media-session+4.0.0.patch`（`MediaSessionPlugin` / `MediaSessionService` / `MediaSessionCallback` / `definitions.d.ts` + 通知按钮图标）。改这里的代码必须走上面的 patch-package 流程，只改 `node_modules` 不算完成。

- **车机歌词**（iOS/Android 通用做法，不是本项目自创）：AVRCP 协议没有歌词字段，故把当前歌词行写进 `TITLE`（`MediaSessionService#setCarLyric`）。`src/hooks/useCarLyric.ts` 只覆写蓝牙端读取的 MediaMetadata，通知栏与锁屏仍显示歌名；总开关为 store 的 `carLyricEnabled`（设置项：`LyricStyleSetting` 展开区内的「车载歌词」）。
- 插件代理按原生上报的方法表（`cap.PluginHeaders`）转发：未同步原生改动时 `MediaSession.setCarLyric` 是 `undefined`，**直接调用会同步抛 TypeError，`.catch` 接不住**。调用前必须先过 `isCarLyricSupported()` 探测。
- **桌面歌词**是自有插件，不在补丁里：原生在 `android/app/src/main/java/com/otterhub/music/DesktopLyricPlugin.java`（`MainActivity` 注册、清单声明 `SYSTEM_ALERT_WINDOW`），JS 侧 `src/hooks/useDesktopLyric.ts` 只按与车机歌词相同的时间轴口径（`currentAudioTime`，约 1s 节流）逐行 `setLyric`；原生不解析 LRC、不起定时器，也不管切歌。
- 悬浮窗权限不能运行时申请：`checkOverlayPermission` 未授权则 `requestOverlayPermission` 跳系统页，用户返回后需再点一次开关再开启。应用前台由 `ActivityLifecycleCallbacks` 自动隐藏、切后台恢复；双击药丸经 `EXTRA_OPEN_SETTINGS` 拉起本应用，JS 侧 `consumeOpenSettings` 消费后跳设置项并展开。
- 方法探测同上：`isDesktopLyricSupported()` 之外，`setSize`/`setColor`/`consumeOpenSettings` 也要单独探测（旧 APK 的方法表里没有）。
- **桌面歌词译文行**：`setLyric({ text, translation })` 的 `translation` 可选，原生在原文下方渲染第二个 `TextView`（字号 `fontSp*0.72`、同色系 70% 透明、`GONE` 不占高度），药丸宽度取两行 `measureText` 较大者。译文来源是 `parseLrc(lrc, tlyric)` 的 `line.ttext`，**只有网易云 / QQ / 本地内嵌歌词有**，酷我、咪咕、B站、higequ、播客恒为空——开关对这些音源不产生可见效果，不是 bug。JS 侧去重键含译文（`text\0translation`），因此开关切换时重推当前行即可改屏；`translationEnabled` 用 ref 读取，**不要**放进 `pushText` 的依赖，否则开关切换会重建下游 effect 并闪一次兜底文案。
- **屏幕常亮**：`ScreenAwakePlugin`（自有插件，`MainActivity` 注册）只做 `FLAG_KEEP_SCREEN_ON` 的 add/clear，标记挂在窗口上，Activity 重建后由原生 `handleOnResume` 按记录状态重放。JS 侧 `src/hooks/useKeepScreenOn.ts` 只在 `active` 为真时下发开启、失活/卸载时清除；挂载点唯一（`FullScreenPlayer`：`isFullScreen && showLyrics && lyricKeepScreenOn`），横屏沉浸因只从歌词视图进入，被同一条件覆盖。开关为 store 的 `lyricKeepScreenOn`（设置项 `LyricStyleSetting`）。

## 其他

- dnd-kit拖拽排序需要确保`touch-none select-none`,避免移动端选中逻辑拦截了拖拽逻辑
- 避免把 store 都放到 music-store
