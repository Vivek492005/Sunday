package com.sunday.agent.daemon

import com.google.gson.JsonElement

/**
 * Every request the plugin sends to sundayd, with its parameters, in one
 * place: the project service sends these, and the live test sends the very
 * same ones to a real daemon, so a parameter the daemon's schema rejects
 * fails a test instead of a user's chat. Shapes follow @sunday/protocol.
 */
object DaemonRequests {

    data class Call(
        val method: String,
        val params: Map<String, Any>,
        val timeoutMs: Long = SundayDaemonClient.DEFAULT_REQUEST_TIMEOUT_MS,
    )

    /** No trust claim: raising trust needs the daemon's boot token, which only the client that started it holds. */
    fun configure(workspaceRoot: String) = Call("daemon/configure", mapOf("workspaceRoot" to workspaceRoot))

    /** A new agent session, titled by the first message. */
    fun createSession(firstMessage: String, workspaceRoot: String, model: String?) = Call(
        "session/create",
        buildMap {
            put("title", firstMessage.take(60))
            put("cwd", workspaceRoot)
            if (model != null) put("model", model)
        },
    )

    /** The checkpoint taken before each request, so its changes can be reviewed and undone. */
    fun checkpointBefore(workspaceRoot: String, sessionId: String, message: String) = Call(
        "checkpoint/create",
        mapOf("workspaceRoot" to workspaceRoot, "sessionId" to sessionId, "label" to "Before: ${message.take(80)}"),
        30_000,
    )

    fun send(sessionId: String, message: String, model: String?) = Call(
        "chat/send",
        buildMap {
            put("sessionId", sessionId)
            put("message", message)
            if (model != null) put("model", model)
        },
    )

    fun cancel(turnId: String) = Call("chat/cancel", mapOf("turnId" to turnId), 10_000)

    fun listSessions() = Call("session/list", emptyMap())

    fun restoreSession(sessionId: String) = Call("session/restore", mapOf("sessionId" to sessionId))

    fun exportSession(sessionId: String) = Call("session/export", mapOf("sessionId" to sessionId, "format" to "markdown"))

    fun listModels() = Call("models/list", emptyMap())

    /** The files that differ from [checkpointId]. */
    fun changesSince(workspaceRoot: String, checkpointId: String) =
        Call("checkpoint/changes", mapOf("workspaceRoot" to workspaceRoot, "id" to checkpointId), 30_000)

    /** Put [paths] back as they were at [checkpointId]. */
    fun undo(workspaceRoot: String, checkpointId: String, paths: List<String>) =
        Call("checkpoint/restore", mapOf("workspaceRoot" to workspaceRoot, "id" to checkpointId, "paths" to paths), 60_000)
}

/** Send one of [DaemonRequests]. */
fun SundayDaemonClient.call(c: DaemonRequests.Call): JsonElement? = request(c.method, c.params, c.timeoutMs)
