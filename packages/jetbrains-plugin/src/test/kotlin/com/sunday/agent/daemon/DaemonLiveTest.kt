package com.sunday.agent.daemon

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The plugin's own requests ([DaemonRequests]) against a real daemon: the one
 * inside a Sunday app, started the way [DaemonCommand.installedApp] starts it
 * (the app's executable as plain Node). The model is the scripted stand-in
 * the desktop app's checks use (fake-model-gateway.mjs): a message with
 * FC_AGENT makes the agent overwrite agent-made.txt with a write_file call.
 *
 * Needs SUNDAY_JB_LIVE_APP (Sunday.exe, or the macOS app's executable) and
 * SUNDAY_JB_FAKE_GATEWAY (fake-model-gateway.mjs), and Node on PATH for the
 * stand-in. The daemon gets its own pipe, lock and home folder: it never meets
 * the daemon of a Sunday app or IDE that is running, nor touches ~/.sunday.
 */
@EnabledIfEnvironmentVariable(named = "SUNDAY_JB_LIVE_APP", matches = ".+")
class DaemonLiveTest {

    /** Each step, to SUNDAY_JB_LIVE_LOG when set: a stuck run shows where it stopped. */
    private val progressFile = System.getenv("SUNDAY_JB_LIVE_LOG")?.takeIf { it.isNotBlank() }?.let { File(it) }
    private fun step(s: String) {
        progressFile?.appendText("${java.time.LocalTime.now()} $s\n")
    }

    @Test
    @Timeout(value = 300, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
    fun `an agent request is checkpointed, its change listed, and undone`() {
        val app = File(System.getenv("SUNDAY_JB_LIVE_APP"))
        assertTrue(app.isFile, "no Sunday executable at $app")
        val resources = if (app.path.contains(".app${File.separator}Contents")) File(app.parentFile.parentFile, "Resources") else File(app.parentFile, "resources")
        val gatewayScript = File(System.getenv("SUNDAY_JB_FAKE_GATEWAY") ?: "")
        assertTrue(gatewayScript.isFile, "SUNDAY_JB_FAKE_GATEWAY must name fake-model-gateway.mjs")

        val home = Files.createTempDirectory("sunday-jb-home").toFile()
        val ws = Files.createTempDirectory("sunday-jb-ws").toFile().canonicalFile
        val target = File(ws, "agent-made.txt").apply { writeText("before\n") }
        val portFile = File(home, "gateway.port")
        val gateway = ProcessBuilder("node", gatewayScript.path, portFile.path, File(home, "gateway.log").path)
            .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start()
        var client: SundayDaemonClient? = null
        try {
            repeat(100) { if (!portFile.exists()) Thread.sleep(50) }
            val port = portFile.readText().trim()
            val env = mutableMapOf(
                "ELECTRON_RUN_AS_NODE" to "1",
                "USERPROFILE" to home.path,
                "HOME" to home.path,
                "APPDATA" to File(home, "AppData/Roaming").path,
                "LOCALAPPDATA" to File(home, "AppData/Local").path,
                "SUNDAY_API_URL" to "http://127.0.0.1:$port",
                "SUNDAY_API_TOKEN" to "jb-live-test-token",
            )
            // Nothing leaves this machine: real provider keys from the shell are blanked.
            listOf("OPENROUTER_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OLLAMA_BASE_URL").forEach { env[it] = "" }
            val command = DaemonCommand(
                listOf(app.path, File(resources, "app.asar${File.separator}dist-electron${File.separator}sundayd.cjs").path, "--socket"),
                env,
                "test",
            )
            val pipe = if (DaemonPaths.currentPlatform() == "win32") """\\.\pipe\sunday-jb-live-${UUID.randomUUID()}""" else File(home, "sundayd.sock").path
            val c = SundayDaemonClient(pipe, File(home, "sundayd.lock").path, command, log = { step("client: $it") })
            client = c
            step("connecting")
            c.connect()
            step("connected; configure")
            c.call(DaemonRequests.configure(ws.path))
            step("configured")

            val events = CopyOnWriteArrayList<JsonRpc.ChatEvent>()
            val ended = CountDownLatch(1)
            c.onNotification("chat/event") { params ->
                val n = JsonRpc.parseChatEvent(params) ?: return@onNotification
                events.add(n.event)
                if (n.event is JsonRpc.ChatEvent.TurnEnd || n.event is JsonRpc.ChatEvent.TurnError) ended.countDown()
            }

            val message = "FC_AGENT please create the file"
            val sid = c.call(DaemonRequests.createSession(message, ws.path, null))
                ?.asJsonObject?.get("session")?.asJsonObject?.get("id")?.asString
            assertNotNull(sid, "session/create gave no id")
            step("session $sid")
            val checkpoint = DaemonModels.parseCheckpointId(c.call(DaemonRequests.checkpointBefore(ws.path, sid!!, message)))
            assertNotNull(checkpoint, "checkpoint/create gave no id")
            step("checkpoint $checkpoint; sending")
            val turn = c.call(DaemonRequests.send(sid, message, null))?.asJsonObject?.get("turnId")?.asString
            assertNotNull(turn, "chat/send gave no turnId")
            step("turn $turn")
            assertTrue(ended.await(120, TimeUnit.SECONDS), "the turn did not end; events: ${events.map { it::class.simpleName }}")
            val error = events.filterIsInstance<JsonRpc.ChatEvent.TurnError>().firstOrNull()
            assertNull(error, "the turn failed: ${error?.message}")
            assertTrue(events.any { it is JsonRpc.ChatEvent.ToolCall && it.name == "write_file" }, "no write_file call; events: ${events.map { it::class.simpleName }}")
            assertEquals("made by the agent\n", target.readText().replace("\r\n", "\n"))

            step("turn ended; events ${events.map { it::class.simpleName }}")
            val changes = DaemonModels.parseChanges(c.call(DaemonRequests.changesSince(ws.path, checkpoint!!)))
            assertEquals(listOf("agent-made.txt"), changes.map { it.path })
            assertEquals("modified", DaemonModels.statusWord(changes[0].status))
            assertEquals("Sunday changed 1 file", DaemonModels.describeChanges(changes))

            val restored = DaemonModels.parseRestored(c.call(DaemonRequests.undo(ws.path, checkpoint, changes.map { it.path })))
            assertEquals(1, restored)
            assertEquals("before\n", target.readText().replace("\r\n", "\n"))

            assertTrue(DaemonModels.parseSessions(c.call(DaemonRequests.listSessions())).any { it.id == sid }, "session/list does not show the session")
            c.call(DaemonRequests.restoreSession(sid))
            assertTrue(DaemonModels.parseExport(c.call(DaemonRequests.exportSession(sid))).contains("FC_AGENT"), "the export lacks the request")
            DaemonModels.parseModels(c.call(DaemonRequests.listModels()))
            step("all checks passed")
        } finally {
            step("cleanup")
            client?.close()
            // Only what this test started: the stand-in and the daemon it spawned.
            ProcessHandle.current().descendants().forEach { it.destroyForcibly() }
            gateway.destroyForcibly()
            Thread.sleep(500)
            home.deleteRecursively()
            ws.deleteRecursively()
        }
    }
}
