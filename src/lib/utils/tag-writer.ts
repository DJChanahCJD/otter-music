import type { Directory } from "@capacitor/filesystem";
import {
  planUpdate,
  updateBuffer,
  type TagPatch,
  type UpdatePlan,
  type WriteOptions,
} from "music-metadata";

import { LocalMusicPlugin, type FilePart } from "@/plugins/local-music";
import { bytesToBase64 } from "./base64";
import { openFilesystemTokenizer } from "./filesystem-tokenizer";

/** 本模块依赖较大，只通过动态 import 加载，不进入首屏包。 */

export type TagContainer = "mp3" | "flac";

export interface EmbedTags {
  title: string;
  artists: string[];
  album?: string;
  cover?: Uint8Array;
  lyrics?: string;
}

/** 与原 browser-id3-writer 的输出一致：ID3v2.3、4096 字节 padding、整体替换旧标签。 */
const MP3_OPTIONS: WriteOptions = {
  id3Version: 3,
  replaceId3: true,
  padding: 4096,
};

/** 保留 8 KB padding，符合 FLAC 惯例。 */
const FLAC_OPTIONS: WriteOptions = { padding: 8 * 1024 };

function detectImageMimeType(data: Uint8Array): string | undefined {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...data.subarray(start, end));
  if (ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 3) === "GIF") return "image/gif";
  if (ascii(8, 12) === "WEBP") return "image/webp";
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  return undefined;
}

function toPatch(tags: EmbedTags, container: TagContainer): TagPatch {
  const patch: TagPatch = {};
  if (container === "mp3") {
    patch.title = tags.title;
    // 自行用 "/" 拼成一个值：id3v23Separator 会拒绝含 "/" 的歌手名（如 AC/DC）
    patch.artist = tags.artists.join("/");
    if (tags.album) patch.album = tags.album;
  }
  // 无法识别的数据（如错误页）不写入封面，其余标签照常写入
  const format = tags.cover && detectImageMimeType(tags.cover);
  if (tags.cover && format) {
    patch.picture = [
      {
        type: "Cover (front)",
        format,
        description: "Cover",
        data: tags.cover,
      },
    ];
  }
  if (tags.lyrics) {
    patch.lyrics = {
      text: tags.lyrics,
      language: "zho",
      descriptor: "Lyrics",
    };
  }
  return patch;
}

const optionsFor = (container: TagContainer) =>
  container === "mp3" ? MP3_OPTIONS : FLAC_OPTIONS;

/**
 * 原生端：只有文件头与新标签过桥，音频由原生按区间复制。
 * 标签没有变化时（action 为 none）不写文件；其余情况一律重写到新文件，不做原地修改。
 */
export async function writeTagsToFile(
  file: { path: string; directory: Directory; uri: string },
  container: TagContainer,
  tags: EmbedTags
): Promise<UpdatePlan["action"]> {
  const input = await openFilesystemTokenizer(file.path, file.directory);
  try {
    const { action, parts, size } = await planUpdate(
      input,
      toPatch(tags, container),
      optionsFor(container)
    );
    if (action === "none") return action;

    const result = await LocalMusicPlugin.applyParts({
      localPath: file.uri,
      parts: parts.map(
        (part): FilePart =>
          "data" in part
            ? { data: bytesToBase64(part.data) }
            : { offset: part.offset, length: part.length }
      ),
      sourceSize: input.fileInfo.size,
      size,
    });
    if (!result.success) throw new Error(result.error ?? "applyParts failed");
    return action;
  } finally {
    await input.close();
  }
}

/** Web 端（历史遗留）：整个文件本来就在内存里。 */
export async function writeTagsToBlob(
  blob: Blob,
  container: TagContainer,
  tags: EmbedTags
): Promise<Blob> {
  const updated = await updateBuffer(
    blob,
    toPatch(tags, container),
    optionsFor(container)
  );
  return new Blob([updated as BlobPart], { type: blob.type });
}
