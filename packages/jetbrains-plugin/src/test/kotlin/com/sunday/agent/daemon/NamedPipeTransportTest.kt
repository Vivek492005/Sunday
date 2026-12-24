package com.sunday.agent.daemon

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.nio.file.Path
import java.time.Duration
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * The Windows transport against a real named pipe. A small Node server plays
 * sundayd: it echoes each line back, answers "bye" with one last line and
 * then closes. Skipped where Node is not installed.
 *
 * Every write has a 5 s limit and every test runs on its own thread with a
 * 30 s limit, so a transport that blocks (as the old RandomAccessFile one
 * did) fails these tests instead of hanging the build.
 */
@EnabledOnOs(OS.WINDOWS)
@Timeout(value = 30, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
class NamedPipeTransportTest {
    @TempDir
    lateinit var dir: Path

    private val pipe = "\\\\.\\pipe\\sunday-jb-pipe-test-" + UUID.randomUUID()
    private var server: Process? = null
    private var transport: NamedPipeTransport? = null
    private val eof = Any()

    private val echoServer = """
        const net = require('net');
        net.createServer((sock) => {
          let buf = '';
          sock.setEncoding('utf8');
          sock.on('error', () => {});
          sock.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1);
              if (line === 'bye') { sock.end('last words\n'); return; }
              sock.write(line + '\n');
            }
          });
        }).listen(process.env.PIPE_PATH, () => console.log('ready'));
    """.trimIndent()

    private fun connect(): NamedPipeTransport {
        val nodeOk = try {
            ProcessBuilder("node", "--version").start().waitFor(20, TimeUnit.SECONDS)
        } catch (_: IOException) {
            false
        }
        assumeTrue(nodeOk, "node is not installed")
        val script = File(dir.toFile(), "echo-server.js").apply { writeText(echoServer) }
        val p = ProcessBuilder("node", script.absolutePath).redirectErrorStream(true)
        p.environment()["PIPE_PATH"] = pipe
        val proc = p.start()
        server = proc
        val ready = LinkedBlockingQueue<String>()
        Thread({ proc.inputStream.bufferedReader().forEachLine { ready.add(it) } }, "echo-server-out")
            .apply { isDaemon = true }.start()
        assertEquals("ready", ready.poll(20, TimeUnit.SECONDS), "echo server did not start")
        return NamedPipeTransport(pipe).also { transport = it }
    }

    /** Reads lines on their own thread, like SundayDaemonClient does. */
    private fun readInBackground(t: NamedPipeTransport): LinkedBlockingQueue<Any> {
        val lines = LinkedBlockingQueue<Any>()
        Thread({
            while (true) {
                val line = t.readLine()
                if (line == null) { lines.add(eof); break }
                lines.add(line)
            }
        }, "pipe-test-reader").apply { isDaemon = true }.start()
        return lines
    }

    private fun send(t: NamedPipeTransport, line: String) =
        assertTimeoutPreemptively(Duration.ofSeconds(5), { t.writeLine(line) },
            "writeLine was held up")

    @AfterEach
    fun stop() {
        // Server first: a broken pipe also frees a read that is stuck.
        server?.let { it.destroyForcibly(); it.waitFor(10, TimeUnit.SECONDS) }
        transport?.close()
    }

    @Test
    fun `a write goes out while the reader is waiting for the daemon`() {
        val t = connect()
        val lines = readInBackground(t)
        Thread.sleep(300) // the reader is now parked waiting for the first byte
        send(t, "ping")
        assertEquals("ping", lines.poll(5, TimeUnit.SECONDS))
    }

    @Test
    fun `non-ASCII lines and lines longer than the read buffer come back whole`() {
        val t = connect()
        val lines = readInBackground(t)
        val text = "h\u00e9llo \u2600 \u0938\u0942\u0930\u091c"
        val long = "x".repeat(200_000)
        send(t, text)
        send(t, long)
        assertEquals(text, lines.poll(5, TimeUnit.SECONDS))
        assertEquals(long, lines.poll(10, TimeUnit.SECONDS))
    }

    @Test
    fun `the daemon closing the pipe reads as end of stream`() {
        val t = connect()
        val lines = readInBackground(t)
        send(t, "bye")
        assertEquals("last words", lines.poll(5, TimeUnit.SECONDS))
        assertSame(eof, lines.poll(5, TimeUnit.SECONDS))
    }

    @Test
    fun `closing the transport ends a waiting read`() {
        val t = connect()
        val lines = readInBackground(t)
        Thread.sleep(300)
        t.close()
        assertSame(eof, lines.poll(5, TimeUnit.SECONDS))
    }
}
