import { Filesystem, type Directory } from "@capacitor/filesystem";
import {
  AbstractRandomAccessTokenizer,
  EndOfStreamError,
  ReadAheadTokenizer,
  type INormalizedReadChunkOptions,
  type IRandomAccessFileInfo,
} from "strtok3";

import { base64ToBytes } from "./base64";

/** 每次过桥读取的窗口大小：小读取由窗口服务，避免每个字段一次桥调用。 */
const READ_WINDOW_SIZE = 16 * 1024;

/**
 * 通过 `Filesystem.readFile` 的 offset/length 随机读取文件。
 * 每次读取都是一次 base64 桥调用，请配合 {@link openFilesystemTokenizer} 的缓冲使用。
 */
class FilesystemTokenizer extends AbstractRandomAccessTokenizer {
  readonly fileInfo: IRandomAccessFileInfo;
  private readonly path: string;
  private readonly directory: Directory;

  constructor(path: string, directory: Directory, size: number) {
    super();
    this.path = path;
    this.directory = directory;
    this.fileInfo = { size };
  }

  protected async readAt(
    target: Uint8Array,
    { position, length, mayBeLess }: INormalizedReadChunkOptions
  ): Promise<number> {
    const count = Math.max(0, Math.min(length, this.fileInfo.size - position));
    if (count < length && !mayBeLess) throw new EndOfStreamError();
    // 原生端把 length <= 0 当作「读到文件末尾」
    if (count === 0) return 0;

    const { data } = await Filesystem.readFile({
      path: this.path,
      directory: this.directory,
      offset: position,
      length: count,
    });
    const bytes = base64ToBytes(data as string);
    if (bytes.length > count) {
      throw new Error("Filesystem.readFile ignored offset/length");
    }
    if (bytes.length < count && !mayBeLess) throw new EndOfStreamError();
    target.set(bytes);
    return bytes.length;
  }
}

/** 打开带缓冲的随机读取器。 */
export async function openFilesystemTokenizer(
  path: string,
  directory: Directory
): Promise<ReadAheadTokenizer> {
  const { size } = await Filesystem.stat({ path, directory });
  return new ReadAheadTokenizer(
    new FilesystemTokenizer(path, directory, size),
    { windowSize: READ_WINDOW_SIZE }
  );
}
