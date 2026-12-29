package com.otterhub.music;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.List;

/**
 * 用「新字节 + 原文件区间」拼出更新后的文件并替换原文件。
 * 不依赖 Android API，可在普通 JVM 上测试。
 */
final class FileParts {

    /** 一段输出：data 非空时为新字节，否则为原文件的 [offset, offset + length)。 */
    static final class Part {
        final byte[] data;
        final long offset;
        final long length;

        private Part(byte[] data, long offset, long length) {
            this.data = data;
            this.offset = offset;
            this.length = length;
        }

        static Part bytes(byte[] data) {
            return new Part(data, 0, data.length);
        }

        static Part range(long offset, long length) {
            return new Part(null, offset, length);
        }
    }

    private FileParts() {}

    /**
     * 写入同目录临时文件，校验大小后以 rename 替换；任何失败都删除临时文件，原文件保持不变。
     *
     * @param parts        原文件区间必须升序且不重叠
     * @param sourceSize   生成 parts 时原文件的大小
     * @param expectedSize 输出文件的预期大小
     */
    static void replace(File target, List<Part> parts, long sourceSize, long expectedSize) throws IOException {
        if (!target.isFile()) throw new IOException("File not found");
        // 短名称：原文件名加后缀可能超过 255 字节上限。
        // 沿用原扩展名：Android 11+ 的 Music 等公共目录只允许创建对应类型的文件，.tmp 会被拒绝
        int dot = target.getName().lastIndexOf('.');
        String extension = dot > 0 ? target.getName().substring(dot) : ".tmp";
        File temp = File.createTempFile(".otter-", extension, target.getParentFile());
        boolean replaced = false;
        try {
            try (FileInputStream in = new FileInputStream(target);
                 FileOutputStream out = new FileOutputStream(temp)) {
                FileChannel source = in.getChannel();
                if (source.size() != sourceSize) throw new IOException("Source file has changed");
                FileChannel sink = out.getChannel();
                long copiedEnd = 0;
                for (Part part : parts) {
                    if (part.data != null) {
                        writeFully(sink, ByteBuffer.wrap(part.data));
                        continue;
                    }
                    if (part.offset < copiedEnd) throw new IOException("Ranges must ascend without overlap");
                    copyRange(source, sink, part.offset, part.length);
                    copiedEnd = part.offset + part.length;
                }
                if (sink.position() != expectedSize) {
                    throw new IOException("Unexpected output size: " + sink.position() + ", expected " + expectedSize);
                }
                out.getFD().sync();
            }
            if (!temp.renameTo(target)) throw new IOException("Failed to replace file");
            replaced = true;
        } finally {
            if (!replaced) temp.delete();
        }
    }

    private static void writeFully(FileChannel sink, ByteBuffer data) throws IOException {
        while (data.hasRemaining()) sink.write(data);
    }

    private static void copyRange(FileChannel source, FileChannel sink, long offset, long length) throws IOException {
        if (offset < 0 || length < 0 || offset > source.size() - length) {
            throw new IOException("Range outside the source file");
        }
        long done = 0;
        while (done < length) {
            long count = source.transferTo(offset + done, length - done, sink);
            if (count <= 0) throw new IOException("Unexpected end of source file");
            done += count;
        }
    }
}
