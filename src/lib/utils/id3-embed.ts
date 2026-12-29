import { musicApi } from "@/lib/music-api";
import { logger } from "@/lib/logger";
import type { MusicTrack } from "@/types/music";
import type { EmbedTags } from "./tag-writer";

/** 收集要内嵌的标签；封面或歌词获取失败时只省略该项。 */
export async function fetchEmbedTags(
  track: MusicTrack,
  options: { embedCover: boolean; embedLyric: boolean }
): Promise<EmbedTags> {
  const [cover, lyrics] = await Promise.all([
    options.embedCover ? fetchCoverData(track) : null,
    options.embedLyric ? fetchLyricText(track) : null,
  ]);
  return {
    title: track.name,
    artists: track.artist ?? [],
    album: track.album || undefined,
    cover: cover ?? undefined,
    lyrics: lyrics ?? undefined,
  };
}

async function fetchCoverData(track: MusicTrack): Promise<Uint8Array | null> {
  try {
    const picUrl = await musicApi.getPic(
      track.pic_id || track.id,
      track.source
    );
    if (!picUrl) return null;
    const res = await fetch(picUrl);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    logger.warn("id3-embed", "获取封面失败", e);
    return null;
  }
}

/** 原文与译文的分隔标记，提取时据此拆分还原。 */
const TLYRIC_DELIMITER = "\n[TLYRIC]\n";

/** 获取用于内嵌的歌词（原文 + 可选译文），无歌词返回 null。 */
async function fetchEmbedLyric(
  track: MusicTrack
): Promise<{ lyric: string; tlyric?: string } | null> {
  try {
    const result = await musicApi.getLyric(
      track.lyric_id || track.id,
      track.source
    );
    if (!result?.lyric) return null;
    return result.tlyric
      ? { lyric: result.lyric, tlyric: result.tlyric }
      : { lyric: result.lyric };
  } catch (e) {
    logger.warn("id3-embed", "获取歌词失败", e);
    return null;
  }
}

/** 获取嵌入用的歌词文本，原文和译文用分隔符标记边界。 */
async function fetchLyricText(track: MusicTrack): Promise<string | null> {
  const result = await fetchEmbedLyric(track);
  if (!result) return null;
  return result.tlyric
    ? result.lyric + TLYRIC_DELIMITER + result.tlyric
    : result.lyric;
}
