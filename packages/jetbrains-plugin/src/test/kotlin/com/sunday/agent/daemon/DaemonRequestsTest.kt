package com.sunday.agent.daemon

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

/**
 * The parameters of every request the plugin sends. Names must match the
 * daemon's zod schemas in @sunday/protocol (session.ts, chat.ts, manager.ts);
 * DaemonLiveTest sends the same calls to a real daemon.
 */
class DaemonRequestsTest {

    @Test
    fun `a session is titled by the first 60 characters, and a model only when one is chosen`() {
        val long = "x".repeat(100)
        val c = DaemonRequests.createSession(long, "/ws", null)
        assertEquals("session/create", c.method)
        assertEquals(mapOf("title" to "x".repeat(60), "cwd" to "/ws"), c.params)
        assertEquals("m-1", DaemonRequests.createSession("hi", "/ws", "m-1").params["model"])
    }

    @Test
    fun `the checkpoint before a request is labelled with it`() {
        val c = DaemonRequests.checkpointBefore("/ws", "s-1", "y".repeat(100))
        assertEquals("checkpoint/create", c.method)
        assertEquals(mapOf("workspaceRoot" to "/ws", "sessionId" to "s-1", "label" to "Before: " + "y".repeat(80)), c.params)
    }

    @Test
    fun `send carries the session, the message and the chosen model`() {
        assertEquals(mapOf("sessionId" to "s-1", "message" to "hello"), DaemonRequests.send("s-1", "hello", null).params)
        assertEquals("m-2", DaemonRequests.send("s-1", "hello", "m-2").params["model"])
        assertEquals(mapOf("turnId" to "t-1"), DaemonRequests.cancel("t-1").params)
    }

    @Test
    fun `review and undo name the workspace, the checkpoint and the files`() {
        val changes = DaemonRequests.changesSince("/ws", "cp-1")
        assertEquals("checkpoint/changes", changes.method)
        assertEquals(mapOf("workspaceRoot" to "/ws", "id" to "cp-1"), changes.params)
        val undo = DaemonRequests.undo("/ws", "cp-1", listOf("a.txt", "src/b.kt"))
        assertEquals("checkpoint/restore", undo.method)
        assertEquals(mapOf("workspaceRoot" to "/ws", "id" to "cp-1", "paths" to listOf("a.txt", "src/b.kt")), undo.params)
    }

    @Test
    fun `earlier chats are restored and exported as Markdown`() {
        assertEquals(mapOf("sessionId" to "s-9"), DaemonRequests.restoreSession("s-9").params)
        assertEquals(mapOf("sessionId" to "s-9", "format" to "markdown"), DaemonRequests.exportSession("s-9").params)
        assertEquals("session/list", DaemonRequests.listSessions().method)
        assertEquals("models/list", DaemonRequests.listModels().method)
        assertEquals(mapOf("workspaceRoot" to "/ws"), DaemonRequests.configure("/ws").params)
    }
}
