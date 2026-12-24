package com.sunday.agent.daemon

import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStreamReader
import java.io.InterruptedIOException
import java.io.OutputStreamWriter
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.AsynchronousFileChannel
import java.nio.channels.Channels
import java.nio.channels.SocketChannel
import java.nio.charset.StandardCharsets
import java.nio.file.OpenOption
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * Line-oriented transport over the per-user sundayd socket.
 *
 * - POSIX: unix domain socket at `~/.sunday/sundayd.sock`
 *   (Java 16+: `UnixDomainSocketAddress`).
 * - Windows: named pipe `\\.\pipe\sundayd-<user>`, opened for
 *   overlapped I/O so a read that is waiting never holds up a write.
 *
 * NDJSON framing: one JSON object per `\n`-terminated line.
 */
interface DaemonTransport : Closeable {
    fun writeLine(line: String)
    /** Blocks until a line is available; null on clean EOF. */
    fun readLine(): String?
}

class UnixSocketTransport(socketPath: String) : DaemonTransport {
    private val channel: SocketChannel =
        SocketChannel.open(UnixDomainSocketAddress.of(Path.of(socketPath)))
    private val reader = BufferedReader(
        InputStreamReader(Channels.newInputStream(channel), StandardCharsets.UTF_8)
    )
    private val writer = BufferedWriter(
        OutputStreamWriter(Channels.newOutputStream(channel), StandardCharsets.UTF_8)
    )

    override fun writeLine(line: String) {
        writer.write(line)
        writer.write("\n")
        writer.flush()
    }

    override fun readLine(): String? = reader.readLine()

    override fun close() {
        try { reader.close() } catch (_: Exception) {}
        try { writer.close() } catch (_: Exception) {}
        try { channel.close() } catch (_: Exception) {}
    }
}

class NamedPipeTransport(pipePath: String) : DaemonTransport {
    // Overlapped I/O (AsynchronousFileChannel opens the pipe with
    // FILE_FLAG_OVERLAPPED). A pipe opened for plain synchronous I/O, as
    // RandomAccessFile does, lets Windows run only one call on it at a time:
    // the reader thread's ReadFile, which waits for the daemon to speak,
    // would hold up every WriteFile, so the first request (hello) never
    // left and connect() hung. The position argument is ignored for pipes.
    // The channel's own completion threads, so none outlive close(). Without
    // an executor the JDK would use its shared pool, whose threads live as
    // long as the IDE.
    private val ioThreads: ExecutorService = Executors.newCachedThreadPool { r ->
        Thread(r, "sunday-daemon-pipe").apply { isDaemon = true }
    }
    private val channel: AsynchronousFileChannel = try {
        AsynchronousFileChannel.open(
            Path.of(pipePath),
            setOf<OpenOption>(StandardOpenOption.READ, StandardOpenOption.WRITE),
            ioThreads,
        )
    } catch (e: Exception) {
        ioThreads.shutdownNow()
        throw e
    }
    private val writeLock = Any()
    // Only the one reader thread touches this; it starts empty.
    private val readBuf: ByteBuffer = ByteBuffer.allocate(64 * 1024).also { it.flip() }

    override fun writeLine(line: String) {
        val bytes = ByteBuffer.wrap((line + "\n").toByteArray(StandardCharsets.UTF_8))
        synchronized(writeLock) {
            while (bytes.hasRemaining()) await(channel.write(bytes, 0))
        }
    }

    override fun readLine(): String? {
        val line = ByteArrayOutputStream()
        while (true) {
            if (!readBuf.hasRemaining()) {
                readBuf.clear()
                val n = try {
                    await(channel.read(readBuf, 0))
                } catch (_: IOException) {
                    -1 // daemon gone or transport closed: treat as end of stream
                }
                readBuf.flip()
                if (n <= 0) {
                    if (n == 0) continue
                    return if (line.size() == 0) null else line.toString(StandardCharsets.UTF_8)
                }
            }
            val b = readBuf.get().toInt()
            if (b == '\n'.code) return line.toString(StandardCharsets.UTF_8)
            if (b != '\r'.code) line.write(b)
        }
    }

    private fun await(op: Future<Int>): Int = try {
        op.get()
    } catch (e: ExecutionException) {
        throw (e.cause as? IOException) ?: IOException(e.cause)
    } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
        throw InterruptedIOException("interrupted while using the daemon pipe")
    }

    override fun close() {
        try { channel.close() } catch (_: Exception) {}
        ioThreads.shutdown()
    }
}
