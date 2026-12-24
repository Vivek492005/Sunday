package com.sunday.agent.services

import com.google.gson.JsonElement
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.project.Project
import com.sunday.agent.daemon.DaemonCommand
import com.sunday.agent.daemon.DaemonDaemonClientException
import com.sunday.agent.daemon.DaemonModels
import com.sunday.agent.daemon.DaemonRequests
import com.sunday.agent.daemon.JsonRpc
import com.sunday.agent.daemon.SundayDaemonClient
import com.sunday.agent.daemon.call
import com.sunday.agent.settings.SundaySettings

/**
 * Project-level service owning the sundayd connection and the active chat
 * session (mirrors what the VS Code extension keeps per window).
 *
 * Each request is preceded by a daemon checkpoint of the project, so after
 * the reply the files Sunday changed can be listed, reviewed and put back
 * (checkpoint/create, checkpoint/changes, checkpoint/restore).
 *
 * Lifecycle: created per open project, disposed with it. The daemon itself
 * is per-user and shared — closing here only detaches.
 */
@Service(Service.Level.PROJECT)
class SundayProjectService(private val project: Project) : Disposable {

    private val lock = Any()
    private var client: SundayDaemonClient? = null
    private var sessionId: String? = null
    private var configuredRoot: String? = null

    /** Files that differ from the checkpoint taken before a request. */
    data class TurnChanges(val checkpointId: String, val files: List<DaemonModels.ChangedFile>)

    /** Listener for chat stream events; invoked off the UI thread. */
    interface ChatListener {
        fun onTextDelta(delta: String)
        fun onToolCall(name: String)
        fun onTurnEnd(finishReason: String)
        fun onTurnError(message: String)
        fun onUsage(inputTokens: Long, outputTokens: Long, costUsd: Double?)
        fun onLoopGuard(message: String, suggestions: List<String>) {}
        fun onChanges(changes: TurnChanges) {}
    }

    /** Told when the daemon connection opens or closes (the status bar widget). */
    fun interface ConnectionListener {
        fun onConnectionChanged(connected: Boolean)
    }

    private val chatListeners = mutableSetOf<ChatListener>()
    private val connectionListeners = mutableSetOf<ConnectionListener>()

    fun addChatListener(l: ChatListener) = synchronized(lock) { chatListeners.add(l) }
    fun removeChatListener(l: ChatListener) = synchronized(lock) { chatListeners.remove(l) }
    fun addConnectionListener(l: ConnectionListener) = synchronized(lock) { connectionListeners.add(l) }
    fun removeConnectionListener(l: ConnectionListener) = synchronized(lock) { connectionListeners.remove(l) }

    private fun listeners(): List<ChatListener> = synchronized(lock) { chatListeners.toList() }

    private fun fireConnection(connected: Boolean) {
        val ls = synchronized(lock) { connectionListeners.toList() }
        ls.forEach { runCatching { it.onConnectionChanged(connected) } }
    }

    @Volatile
    private var activeTurnId: String? = null

    /** Checkpoint taken before the request in flight. */
    @Volatile
    private var turnCheckpoint: String? = null

    /** Where the daemon checkpoints and runs tools: the project folder. */
    fun workspaceRoot(): String = project.basePath ?: System.getProperty("user.home")

    /** Connect to sundayd (attaching or spawning), then configure the workspace. */
    fun ensureConnected(): SundayDaemonClient {
        var fresh = false
        val c = synchronized(lock) {
            client?.takeIf { !it.isClosed }?.let { return it }
            val command = DaemonCommand.resolve(SundaySettings.getInstance().state.daemonPath)
            val c = SundayDaemonClient(
                daemonCommand = command,
                log = { /* not routed to the IDE log yet */ },
                onClosed = { fireConnection(false) },
            )
            c.connect()
            val root = workspaceRoot()
            // No trust claim: raising trust needs the daemon's boot token, which
            // only the client that started the daemon holds.
            c.call(DaemonRequests.configure(root))
            configuredRoot = root
            // Subscribe once per client for chat events.
            c.onNotification("chat/event") { params -> onChatEvent(params) }
            client = c
            fresh = true
            c
        }
        if (fresh) fireConnection(true)
        return c
    }

    fun isConnected(): Boolean = synchronized(lock) { client?.isClosed == false }

    fun isBusy(): Boolean = activeTurnId != null

    /** Send a chat message; streams back through the registered listeners. */
    fun sendMessage(message: String) {
        val c = ensureConnected()
        val model = SundaySettings.getInstance().state.model.ifBlank { null }
        var sid = synchronized(lock) { sessionId }
        if (sid == null) {
            val result = c.call(DaemonRequests.createSession(message, workspaceRoot(), model))?.asJsonObject
            sid = result?.get("session")?.asJsonObject?.get("id")?.asString
                ?: throw DaemonDaemonClientException("session/create returned no id")
            synchronized(lock) { sessionId = sid }
        }
        // A checkpoint first, so the reply's file changes can be reviewed and
        // undone. Without one (no git on PATH, say) the chat still works.
        turnCheckpoint = try {
            DaemonModels.parseCheckpointId(c.call(DaemonRequests.checkpointBefore(workspaceRoot(), sid, message)))
        } catch (_: Exception) {
            null
        }
        val res = c.call(DaemonRequests.send(sid, message, model))?.asJsonObject
        val turnId = res?.get("turnId")?.asString
            ?: throw DaemonDaemonClientException("chat/send returned no turnId")
        activeTurnId = turnId
    }

    fun cancelActiveTurn() {
        val turnId = activeTurnId ?: return
        try {
            ensureConnected().call(DaemonRequests.cancel(turnId))
        } catch (_: Exception) {
        } finally {
            activeTurnId = null
        }
    }

    /** Start over: the next message opens a new session. */
    fun newChat() {
        cancelActiveTurn()
        synchronized(lock) { sessionId = null }
        turnCheckpoint = null
    }

    /** Agent sessions, newest first. */
    fun listSessions(): List<DaemonModels.SessionSummary> =
        DaemonModels.parseSessions(ensureConnected().call(DaemonRequests.listSessions()))

    /** Continue an earlier session; returns its transcript as Markdown. */
    fun openSession(id: String): String {
        cancelActiveTurn()
        val c = ensureConnected()
        c.call(DaemonRequests.restoreSession(id))
        synchronized(lock) { sessionId = id }
        turnCheckpoint = null
        return try {
            DaemonModels.parseExport(c.call(DaemonRequests.exportSession(id)))
        } catch (_: Exception) {
            ""
        }
    }

    /** Models that can use tools. */
    fun listModels(): List<DaemonModels.ModelOption> =
        DaemonModels.parseModels(ensureConnected().call(DaemonRequests.listModels()))

    /** Put the files of [changes] back as they were before the request. Returns how many were restored. */
    fun undoChanges(changes: TurnChanges): Int {
        val res = ensureConnected().call(DaemonRequests.undo(workspaceRoot(), changes.checkpointId, changes.files.map { it.path }))
        return DaemonModels.parseRestored(res)
    }

    /** After a request: which files differ from its checkpoint (off the reader thread). */
    private fun reportChanges() {
        val cp = turnCheckpoint ?: return
        turnCheckpoint = null
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val files = DaemonModels.parseChanges(
                    ensureConnected().call(DaemonRequests.changesSince(workspaceRoot(), cp)),
                )
                if (files.isNotEmpty()) {
                    val changes = TurnChanges(cp, files)
                    listeners().forEach { it.onChanges(changes) }
                }
            } catch (_: Exception) {
                // No list then; the files themselves are as Sunday left them.
            }
        }
    }

    private fun onChatEvent(params: JsonElement?) {
        val n = JsonRpc.parseChatEvent(params) ?: return
        val mySession = synchronized(lock) { sessionId } ?: return
        if (n.sessionId != mySession) return
        val myTurn = activeTurnId
        if (myTurn != null && n.turnId != myTurn) return
        when (val e = n.event) {
            is JsonRpc.ChatEvent.TextDelta -> listeners().forEach { it.onTextDelta(e.delta) }
            is JsonRpc.ChatEvent.ToolCall -> listeners().forEach { it.onToolCall(e.name) }
            is JsonRpc.ChatEvent.ToolResult -> { /* quiet; deltas carry the narrative */ }
            is JsonRpc.ChatEvent.Usage -> listeners().forEach { it.onUsage(e.inputTokens, e.outputTokens, e.costUsd) }
            is JsonRpc.ChatEvent.LoopGuardPaused -> listeners().forEach { it.onLoopGuard(e.message, e.suggestedActions) }
            is JsonRpc.ChatEvent.TurnEnd -> {
                activeTurnId = null
                listeners().forEach { it.onTurnEnd(e.finishReason) }
                reportChanges()
            }
            is JsonRpc.ChatEvent.TurnError -> {
                activeTurnId = null
                listeners().forEach { it.onTurnError(e.message) }
                reportChanges()
            }
            is JsonRpc.ChatEvent.Unknown -> { /* ignore */ }
        }
    }

    override fun dispose() {
        try { client?.close() } catch (_: Exception) {}
        client = null
        fireConnection(false)
    }

    companion object {
        fun getInstance(project: Project): SundayProjectService =
            project.getService(SundayProjectService::class.java)
    }
}
