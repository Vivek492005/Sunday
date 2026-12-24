package com.sunday.agent.daemon

import java.io.File

/**
 * How the plugin starts sundayd when no daemon is listening yet.
 *
 * Order:
 * 1. the path set in Settings > Tools > Sunday,
 * 2. the `SUNDAY_DAEMON_PATH` environment variable,
 * 3. the daemon inside an installed Sunday app (the same bundle the app runs,
 *    started by the app's own executable as plain Node), so a Sunday user
 *    needs nothing else,
 * 4. `sundayd` on `PATH`.
 *
 * A `.js`/`.cjs`/`.mjs` path runs with `node`. The child never inherits
 * `SUNDAY_WORKSPACE_TRUSTED` or `SUNDAY_BROWSER_ENABLED`: like the Sunday app,
 * the plugin has no trust prompt, so the daemon fails closed (a cloned
 * repository cannot start its own MCP servers) and the agent browser stays off.
 */
data class DaemonCommand(
    /** Program and arguments, ending with `--socket` (the socket path is appended). */
    val argv: List<String>,
    /** Variables to set for the child. */
    val env: Map<String, String> = emptyMap(),
    /** Where the command came from, for the log and the settings page. */
    val source: String,
) {
    companion object {
        /** Variables removed from the child's environment. */
        val STRIPPED_ENV = listOf("SUNDAY_WORKSPACE_TRUSTED", "SUNDAY_BROWSER_ENABLED")

        private val SCRIPT = Regex("""\.(c|m)?js$""", RegexOption.IGNORE_CASE)

        /** A daemon given by path: a script runs with `node`, anything else directly. */
        fun forPath(path: String, source: String): DaemonCommand =
            if (SCRIPT.containsMatchIn(path)) DaemonCommand(listOf("node", path, "--socket"), source = source)
            else DaemonCommand(listOf(path, "--socket"), source = source)

        /**
         * The installed Sunday app's executable and the daemon bundle inside it,
         * when both exist. `exists` is injectable for tests.
         */
        fun installedApp(
            platform: String = DaemonPaths.currentPlatform(),
            env: Map<String, String> = System.getenv(),
            exists: (String) -> Boolean = { File(it).exists() },
        ): DaemonCommand? {
            val candidates: List<Pair<String, String>> = when {
                platform == "win32" -> {
                    val local = env["LOCALAPPDATA"]?.takeIf { it.isNotBlank() }
                    val programFiles = env["ProgramFiles"]?.takeIf { it.isNotBlank() }
                    listOfNotNull(
                        local?.let { "$it\\Programs\\Sunday" },
                        programFiles?.let { "$it\\Sunday" },
                    ).map { dir -> "$dir\\Sunday.exe" to "$dir\\resources\\app.asar\\dist-electron\\sundayd.cjs" }
                }
                platform.contains("mac") || platform == "darwin" -> {
                    val home = env["HOME"]?.takeIf { it.isNotBlank() }
                    listOfNotNull("/Applications", home?.let { "$it/Applications" }).map { dir ->
                        "$dir/Sunday.app/Contents/MacOS/Sunday" to
                            "$dir/Sunday.app/Contents/Resources/app.asar/dist-electron/sundayd.cjs"
                    }
                }
                else -> emptyList()
            }
            for ((exe, script) in candidates) {
                // The bundle lives inside app.asar, which Electron reads as a folder;
                // on disk only the archive itself exists.
                val asar = script.substringBefore("app.asar") + "app.asar"
                if (exists(exe) && exists(asar)) {
                    return DaemonCommand(
                        listOf(exe, script, "--socket"),
                        env = mapOf("ELECTRON_RUN_AS_NODE" to "1"),
                        source = "the installed Sunday app",
                    )
                }
            }
            return null
        }

        /** The command to use, in the order described above. */
        fun resolve(
            settingsPath: String?,
            platform: String = DaemonPaths.currentPlatform(),
            env: Map<String, String> = System.getenv(),
            exists: (String) -> Boolean = { File(it).exists() },
        ): DaemonCommand {
            settingsPath?.trim()?.takeIf { it.isNotEmpty() }?.let { return forPath(it, "Settings > Tools > Sunday") }
            env["SUNDAY_DAEMON_PATH"]?.trim()?.takeIf { it.isNotEmpty() }?.let { return forPath(it, "SUNDAY_DAEMON_PATH") }
            installedApp(platform, env, exists)?.let { return it }
            return DaemonCommand(listOf("sundayd", "--socket"), source = "sundayd on PATH")
        }

        /** The child's environment: the parent's, minus [STRIPPED_ENV], plus the command's own. */
        fun childEnv(parent: Map<String, String>, command: DaemonCommand): Map<String, String> {
            val out = parent.toMutableMap()
            STRIPPED_ENV.forEach { out.remove(it) }
            out.putAll(command.env)
            return out
        }
    }
}
