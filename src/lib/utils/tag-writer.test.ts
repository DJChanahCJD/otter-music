import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseBuffer } from "music-metadata";

import type { FilePart } from "@/plugins/local-music";
import { base64ToBytes, bytesToBase64 } from "./base64";

const disk = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  bytesRead: 0,
  failApply: false,
  writes: 0,
}));

vi.mock("@capacitor/filesystem", () => ({
  Directory: { ExternalStorage: "EXTERNAL_STORAGE" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    stat: async ({ path }: { path: string }) => ({
      size: disk.files.get(path)!.length,
    }),
    readFile: async (o: { path: string; offset: number; length: number }) => {
      // 与原生一致：length <= 0 读到末尾
      const end = o.length > 0 ? o.offset + o.length : undefined;
      const bytes = disk.files.get(o.path)!.subarray(o.offset, end);
      disk.bytesRead += bytes.length;
      return { data: bytesToBase64(bytes) };
    },
  },
}));

vi.mock("@/plugins/local-music", () => ({
  LocalMusicPlugin: {
    applyParts: async (o: {
      localPath: string;
      parts: FilePart[];
      sourceSize: number;
      size: number;
    }) => {
      if (disk.failApply) return { success: false, error: "disk full" };
      const source = disk.files.get(o.localPath)!;
      if (source.length !== o.sourceSize) return { success: false };
      const chunks = o.parts.map((part) =>
        "data" in part
          ? base64ToBytes(part.data)
          : source.subarray(part.offset, part.offset + part.length)
      );
      const output = new Uint8Array(o.size);
      let position = 0;
      for (const chunk of chunks) {
        output.set(chunk, position);
        position += chunk.length;
      }
      expect(position).toBe(o.size);
      disk.files.set(o.localPath, output);
      disk.writes++;
      return { success: true };
    },
  },
}));

import { Directory } from "@capacitor/filesystem";
import { writeTagsToBlob, writeTagsToFile } from "./tag-writer";

const PATH = "song";
const FILE = { path: PATH, directory: Directory.ExternalStorage, uri: PATH };
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3);
const LYRICS = "[00:01.25]你好 😀\n[00:02.5]世界\n[TLYRIC]\n[00:01.25]Hello";
const TAGS = {
  title: "歌名",
  artists: ["AC/DC", "周杰伦"],
  album: "专辑",
  cover: PNG,
  lyrics: LYRICS,
};

/** MPEG-1 Layer III，128 kbps / 44.1 kHz，每帧 417 字节。 */
function mp3(frames: number): Uint8Array {
  const data = new Uint8Array(frames * 417);
  for (let i = 0; i < frames; i++) {
    data.set([0xff, 0xfb, 0x90, 0x00], i * 417);
    data.fill((i % 200) + 1, i * 417 + 36, (i + 1) * 417);
  }
  return data;
}

/** 只含 STREAMINFO 的 FLAC，后接不可解码但可比对的音频字节。 */
function flac(audio: Uint8Array): Uint8Array {
  const head = new Uint8Array(4 + 4 + 34);
  head.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34, 16, 0, 16, 0]);
  head.set([0x0a, 0xc4, 0x42, 0xf0], 18);
  const out = new Uint8Array(head.length + audio.length);
  out.set(head);
  out.set(audio, head.length);
  return out;
}

const tail = (data: Uint8Array, length: number) =>
  data.subarray(data.length - length);

/** 原始 ID3v2.3 帧：读取器会按 "/" 拆分 TPE1，因此直接检查字节。 */
function id3v23Frames(data: Uint8Array): { id: string; body: Uint8Array }[] {
  const view = new DataView(data.buffer, data.byteOffset);
  const frames = [];
  for (let at = 10; data[at] !== 0; ) {
    const size = view.getUint32(at + 4);
    frames.push({
      id: String.fromCharCode(...data.subarray(at, at + 4)),
      body: data.subarray(at + 10, at + 10 + size),
    });
    at += 10 + size;
  }
  return frames;
}

beforeEach(() => {
  disk.files.clear();
  disk.bytesRead = 0;
  disk.failApply = false;
  disk.writes = 0;
});

describe("writeTagsToFile", () => {
  it("writes ID3v2.3 to an MP3 above the former 10 MB limit without reading the audio", async () => {
    const source = mp3(30_000);
    expect(source.length).toBeGreaterThan(10 * 1024 * 1024);
    disk.files.set(PATH, source);

    await writeTagsToFile(FILE, "mp3", TAGS);

    const output = disk.files.get(PATH)!;
    expect([...output.subarray(0, 4)]).toEqual([0x49, 0x44, 0x33, 3]);
    expect(Buffer.compare(tail(output, source.length), source)).toBe(0);
    expect(disk.bytesRead).toBeLessThan(128 * 1024);

    const { native } = await parseBuffer(output);
    const frames = native["ID3v2.3"];
    const frame = (id: string) => frames.filter((t) => t.id === id);
    const raw = id3v23Frames(output);
    expect(raw.map((t) => t.id).sort()).toEqual(
      ["APIC", "TALB", "TIT2", "TPE1", "USLT"].sort()
    );
    const artist = raw.find((t) => t.id === "TPE1")!.body;
    // UTF-16 + BOM
    expect([...artist.subarray(0, 3)]).toEqual([1, 0xff, 0xfe]);
    expect(new TextDecoder("utf-16le").decode(artist.subarray(3))).toBe(
      "AC/DC/周杰伦"
    );
    expect(frame("TIT2")[0].value).toBe("歌名");
    expect(frame("USLT")[0].value).toMatchObject({
      language: "zho",
      descriptor: "Lyrics",
      text: LYRICS,
    });
    expect(
      Buffer.compare((frame("APIC")[0].value as { data: Uint8Array }).data, PNG)
    ).toBe(0);
  });

  it("writes lyrics and cover to a FLAC and keeps the audio", async () => {
    const audio = new Uint8Array(300_000).map((_, i) => (i * 31) & 0xff);
    disk.files.set(PATH, flac(audio));

    await writeTagsToFile(FILE, "flac", TAGS);

    const output = disk.files.get(PATH)!;
    expect(Buffer.compare(tail(output, audio.length), audio)).toBe(0);
    const { native, common } = await parseBuffer(output);
    expect(native.vorbis.find((t) => t.id === "LYRICS")?.value).toBe(LYRICS);
    expect(Buffer.compare(common.picture![0].data, PNG)).toBe(0);
  });

  it.each([
    ["mp3", mp3(1000)],
    ["flac", flac(new Uint8Array(100_000).fill(5))],
  ] as const)("does not write the same tags to %s twice", async (c, source) => {
    disk.files.set(PATH, source);
    expect(await writeTagsToFile(FILE, c, TAGS)).toBe("rewrite");
    const first = disk.files.get(PATH);
    expect(await writeTagsToFile(FILE, c, TAGS)).toBe("none");
    expect(disk.writes).toBe(1);
    expect(disk.files.get(PATH)).toBe(first);
    // 同样大小但内容不同，仍要写入
    expect(
      await writeTagsToFile(FILE, c, {
        ...TAGS,
        lyrics: LYRICS.replace("世界", "世間"),
      })
    ).toBe("patch");
    expect(disk.writes).toBe(2);
    const { common } = await parseBuffer(disk.files.get(PATH)!);
    expect(JSON.stringify(common.lyrics)).toContain("世間");
  });

  it("omits a cover which is not an image", async () => {
    disk.files.set(PATH, mp3(100));
    await writeTagsToFile(FILE, "mp3", {
      ...TAGS,
      cover: new TextEncoder().encode("<html>404</html>"),
    });
    const { common } = await parseBuffer(disk.files.get(PATH)!);
    expect(common.picture).toBeUndefined();
    expect(common.title).toBe("歌名");
  });

  it("rejects and leaves the file alone when the native side fails", async () => {
    const source = mp3(100);
    disk.files.set(PATH, source);
    disk.failApply = true;
    await expect(writeTagsToFile(FILE, "mp3", TAGS)).rejects.toThrow(
      "disk full"
    );
    expect(disk.files.get(PATH)).toBe(source);
  });
});

describe("writeTagsToBlob", () => {
  it("gives the same bytes as the native path", async () => {
    const source = mp3(100);
    disk.files.set(PATH, source);
    await writeTagsToFile(FILE, "mp3", TAGS);
    const blob = await writeTagsToBlob(
      new Blob([source as BlobPart]),
      "mp3",
      TAGS
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(Buffer.compare(bytes, disk.files.get(PATH)!)).toBe(0);
  });
});
