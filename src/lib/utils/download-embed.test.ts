import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MusicTrack } from "@/types/music";
import { bytesToBase64 } from "./base64";

const env = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  remote: new Uint8Array(0),
  applied: [] as { parts: object[]; sourceSize: number; size: number }[],
  records: [] as string[],
  lyric: { lyric: "[00:01]你好", tlyric: "[00:01]Hello" } as object | null,
}));

// jsdom 没有 indexedDB
vi.mock("idb-keyval", () => ({
  get: async () => undefined,
  set: async () => {},
  del: async () => {},
}));
vi.mock("@/lib/api/config", async (original) => ({
  ...(await original<object>()),
  IS_NATIVE: true,
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { ExternalStorage: "EXTERNAL_STORAGE" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    checkPermissions: async () => ({ publicStorage: "granted" }),
    mkdir: async () => {},
    writeFile: async () => ({ uri: "" }),
    getUri: async ({ path }: { path: string }) => ({ uri: `file:///${path}` }),
    stat: async ({ path }: { path: string }) => {
      const file = env.files.get(path);
      if (!file) throw new Error("not found");
      return { size: file.length };
    },
    readFile: async (o: { path: string; offset: number; length: number }) => ({
      data: bytesToBase64(
        env.files.get(o.path)!.subarray(o.offset, o.offset + o.length)
      ),
    }),
  },
}));
vi.mock("@capacitor/file-transfer", () => ({
  FileTransfer: {
    addListener: async () => ({ remove: async () => {} }),
    downloadFile: async ({ path }: { path: string }) => {
      env.files.set(path.replace("file:///", ""), env.remote);
    },
  },
}));
vi.mock("@/plugins/local-music", () => ({
  LocalMusicPlugin: {
    applyParts: async (options: (typeof env.applied)[number]) => {
      env.applied.push(options);
      return { success: true };
    },
  },
}));
vi.mock("@/lib/music-provider", () => ({
  MusicProviderFactory: {
    getProvider: () => ({ getUrl: async () => "https://example.test/a" }),
  },
}));
vi.mock("@/lib/music-api", () => ({
  musicApi: {
    getPic: async () => "https://example.test/cover.png",
    getLyric: async () => env.lyric,
  },
}));
vi.mock("@/store/download-store", () => ({
  useDownloadStore: {
    getState: () => ({
      hasRecord: () => false,
      addRecord: async (key: string) => env.records.push(key),
    }),
  },
}));

import { useMusicStore } from "@/store/music-store";
import { downloadMusicTrack } from "./download";

const track: MusicTrack = {
  id: "1",
  name: "歌",
  artist: ["甲"],
  album: "专辑",
  pic_id: "p",
  url_id: "u",
  lyric_id: "l",
  source: "netease",
};

function mp3(length: number) {
  const data = new Uint8Array(length);
  for (let at = 0; at + 417 <= length; at += 417) {
    data.set([0xff, 0xfb, 0x90, 0x00], at);
  }
  return data;
}

function flac() {
  const data = new Uint8Array(4 + 4 + 34 + 1000);
  data.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]);
  return data;
}

describe("native download embeds metadata", () => {
  beforeEach(() => {
    env.files.clear();
    env.applied.length = 0;
    env.records.length = 0;
    env.lyric = { lyric: "[00:01]你好", tlyric: "[00:01]Hello" };
    useMusicStore.setState({ embedCover: true, embedLyric: true });
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 7);
    vi.stubGlobal("fetch", async () => new Response(png));
  });

  it("tags an MP3 above the former 10 MB limit", async () => {
    env.remote = mp3(12 * 1024 * 1024);
    await downloadMusicTrack(track);
    expect(env.applied).toHaveLength(1);
    const [{ parts, sourceSize }] = env.applied;
    expect(sourceSize).toBe(env.remote.length);
    expect(parts).toEqual([
      { data: expect.any(String) },
      { offset: 0, length: env.remote.length },
    ]);
    expect(env.records).toEqual(["netease:1"]);
  });

  it("adds cover and lyrics to a FLAC which is saved as .mp3", async () => {
    env.remote = flac();
    await downloadMusicTrack(track);
    const [{ parts }] = env.applied;
    const head = atob((parts[0] as { data: string }).data);
    expect(head.startsWith("fLaC")).toBe(true);
    expect(head).toContain("LYRICS=");
    expect(head).toContain("image/png");
    expect(parts[1]).toEqual({ offset: 42, length: 1000 });
  });

  it("leaves a FLAC alone without cover and lyrics", async () => {
    env.remote = flac();
    env.lyric = null;
    useMusicStore.setState({ embedCover: false });
    await downloadMusicTrack(track);
    expect(env.applied).toHaveLength(0);
    expect(env.records).toEqual(["netease:1"]);
  });

  it("keeps the download when the format is not supported", async () => {
    env.remote = new Uint8Array(1000);
    await downloadMusicTrack(track);
    expect(env.applied).toHaveLength(0);
    expect(env.records).toEqual(["netease:1"]);
  });
});
