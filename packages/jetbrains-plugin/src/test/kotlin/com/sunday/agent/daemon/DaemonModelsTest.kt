package com.sunday.agent.daemon

import com.google.gson.JsonParser
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

/**
 * Unit tests for [DaemonModels]: the daemon results the tool window shows.
 * Shapes follow @sunday/protocol (session.ts, models.ts, manager.ts).
 */
class DaemonModelsTest {

    private fun json(s: String) = JsonParser.parseString(s)

    @Test
    fun `earlier chats are agent sessions only, newest first`() {
        val list = DaemonModels.parseSessions(json("""{"sessions":[
            {"id":"a","title":"Fix login","updatedAt":"2026-12-01T10:00:00Z"},
            {"id":"c","title":"Chat window talk","updatedAt":"2026-12-09T10:00:00Z","kind":"chat"},
            {"id":"b","title":"  ","updatedAt":"2026-12-05T10:00:00Z"},
            {"title":"no id","updatedAt":"2026-12-07T10:00:00Z"},
            42
        ]}"""))
        assertEquals(listOf("b", "a"), list.map { it.id })
        assertEquals("Untitled", list[0].title)
        assertEquals("Fix login", list[1].title)
    }

    @Test
    fun `malformed session results give an empty list`() {
        assertTrue(DaemonModels.parseSessions(null).isEmpty())
        assertTrue(DaemonModels.parseSessions(json("[]")).isEmpty())
        assertTrue(DaemonModels.parseSessions(json("""{"sessions":{}}""")).isEmpty())
    }

    @Test
    fun `the model picker lists only models that can use tools`() {
        val models = DaemonModels.parseModels(json("""{"models":[
            {"id":"m-tools","label":"Tools model","supportsTools":true,"free":true},
            {"id":"m-chat","label":"Chat only","supportsTools":false},
            {"id":"m-nolabel","label":"","supportsTools":true}
        ]}"""))
        assertEquals(listOf("m-tools", "m-nolabel"), models.map { it.id })
        assertTrue(models[0].free)
        assertEquals("m-nolabel", models[1].label)
        assertFalse(models[1].free)
    }

    @Test
    fun `checkpoint results`() {
        assertEquals("cp-1", DaemonModels.parseCheckpointId(json("""{"id":"cp-1","sha":"abc","createdAt":"x"}""")))
        assertNull(DaemonModels.parseCheckpointId(json("""{"id":""}""")))
        assertNull(DaemonModels.parseCheckpointId(null))
        val files = DaemonModels.parseChanges(json("""{"files":[
            {"path":"src/a.kt","status":"M"},{"path":"","status":"A"},{"path":"b.txt"},{"path":"old.kt","status":"D"}
        ]}"""))
        assertEquals(listOf("src/a.kt" to "M", "b.txt" to "M", "old.kt" to "D"), files.map { it.path to it.status })
        assertEquals(3, DaemonModels.parseRestored(json("""{"id":"cp","sha":"s","filesRestored":3}""")))
        assertEquals(0, DaemonModels.parseRestored(json("{}")))
    }

    @Test
    fun `an opened chat shows the exported transcript`() {
        assertEquals("# Chat\nhello", DaemonModels.parseExport(json("""{"sessionId":"s","format":"markdown","content":"# Chat\nhello"}""")))
        assertEquals("", DaemonModels.parseExport(json("{}")))
    }

    @Test
    fun `the changes bar names the count, with the right plural`() {
        val one = listOf(DaemonModels.ChangedFile("a", "M"))
        assertEquals("Sunday changed 1 file", DaemonModels.describeChanges(one))
        assertEquals("Sunday changed 2 files", DaemonModels.describeChanges(one + DaemonModels.ChangedFile("b", "A")))
    }

    @Test
    fun `git status letters become words`() {
        assertEquals("added", DaemonModels.statusWord("A"))
        assertEquals("deleted", DaemonModels.statusWord("D"))
        assertEquals("type changed", DaemonModels.statusWord("T"))
        assertEquals("modified", DaemonModels.statusWord("M"))
        assertEquals("modified", DaemonModels.statusWord("R100"))
        assertEquals("modified", DaemonModels.statusWord(""))
    }
}
