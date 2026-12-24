package com.sunday.agent.daemon

import com.google.gson.JsonElement

/**
 * Typed views of the daemon results the plugin shows. The shapes mirror
 * @sunday/protocol (session.ts, models.ts, manager.ts); fields the plugin
 * does not use are ignored, and malformed entries are skipped.
 */
object DaemonModels {

    data class SessionSummary(val id: String, val title: String, val updatedAt: String)

    data class ModelOption(val id: String, val label: String, val free: Boolean)

    data class ChangedFile(val path: String, val status: String)

    private fun JsonElement?.obj() = if (this != null && this.isJsonObject) this.asJsonObject else null

    private fun com.google.gson.JsonObject.str(key: String): String? {
        val v = get(key) ?: return null
        return if (v.isJsonPrimitive && v.asJsonPrimitive.isString) v.asString else null
    }

    /**
     * `session/list`: agent sessions, newest first. Sunday Chat window
     * conversations (`kind: "chat"`) are left out: they have no tools and
     * belong to that window.
     */
    fun parseSessions(result: JsonElement?): List<SessionSummary> {
        val arr = result.obj()?.get("sessions")?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el.obj() ?: return@mapNotNull null
            if (o.str("kind") == "chat") return@mapNotNull null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            SessionSummary(id, o.str("title")?.ifBlank { null } ?: "Untitled", o.str("updatedAt") ?: "")
        }.sortedByDescending { it.updatedAt }
    }

    /** `models/list`: the models that can use tools (the agent needs them). */
    fun parseModels(result: JsonElement?): List<ModelOption> {
        val arr = result.obj()?.get("models")?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el.obj() ?: return@mapNotNull null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val tools = o.get("supportsTools")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
            if (!tools) return@mapNotNull null
            val free = o.get("free")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
            ModelOption(id, o.str("label")?.ifBlank { null } ?: id, free)
        }
    }

    /** `checkpoint/create`: the checkpoint id, or null. */
    fun parseCheckpointId(result: JsonElement?): String? = result.obj()?.str("id")?.takeIf { it.isNotEmpty() }

    /** `checkpoint/changes`: the files that differ from the checkpoint. */
    fun parseChanges(result: JsonElement?): List<ChangedFile> {
        val arr = result.obj()?.get("files")?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el.obj() ?: return@mapNotNull null
            val path = o.str("path")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            ChangedFile(path, o.str("status") ?: "M")
        }
    }

    /** `checkpoint/restore`: how many files were put back. */
    fun parseRestored(result: JsonElement?): Int =
        result.obj()?.get("filesRestored")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0

    /** `session/export` (markdown): the transcript text. */
    fun parseExport(result: JsonElement?): String = result.obj()?.str("content") ?: ""

    /** One line for the changes bar: "Sunday changed 1 file" / "Sunday changed 3 files". */
    fun describeChanges(files: List<ChangedFile>): String =
        if (files.size == 1) "Sunday changed 1 file" else "Sunday changed ${files.size} files"

    /** git name-status letter as a word. */
    fun statusWord(status: String): String = when (status.firstOrNull()) {
        'A' -> "added"
        'D' -> "deleted"
        'T' -> "type changed"
        else -> "modified"
    }
}
