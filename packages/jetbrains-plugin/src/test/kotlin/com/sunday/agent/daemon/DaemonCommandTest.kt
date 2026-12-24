package com.sunday.agent.daemon

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

/**
 * Unit tests for [DaemonCommand]: where the plugin starts sundayd from, and
 * what the child process inherits. A wrong order or a leaked variable here
 * means a dead agent panel or a daemon that trusts a cloned repository.
 */
class DaemonCommandTest {

    private val winEnv = mapOf(
        "LOCALAPPDATA" to """C:\Users\t\AppData\Local""",
        "ProgramFiles" to """C:\Program Files""",
    )
    private val localDir = """C:\Users\t\AppData\Local\Programs\Sunday"""
    private val programDir = """C:\Program Files\Sunday"""

    private fun existing(vararg paths: String): (String) -> Boolean = { it in paths.toSet() }

    @Test
    fun `a script path runs with node, anything else runs directly`() {
        assertEquals(listOf("node", "/x/sundayd.cjs", "--socket"), DaemonCommand.forPath("/x/sundayd.cjs", "t").argv)
        assertEquals(listOf("node", "/x/d.MJS", "--socket"), DaemonCommand.forPath("/x/d.MJS", "t").argv)
        assertEquals(listOf("node", "/x/d.js", "--socket"), DaemonCommand.forPath("/x/d.js", "t").argv)
        assertEquals(listOf("/usr/local/bin/sundayd", "--socket"), DaemonCommand.forPath("/usr/local/bin/sundayd", "t").argv)
        assertEquals(listOf("""C:\tools\sundayd.exe""", "--socket"), DaemonCommand.forPath("""C:\tools\sundayd.exe""", "t").argv)
    }

    @Test
    fun `the settings path wins over the environment and the installed app`() {
        val env = winEnv + ("SUNDAY_DAEMON_PATH" to "/env/sundayd.js")
        val c = DaemonCommand.resolve("/settings/sundayd.cjs", "win32", env, existing("$localDir\\Sunday.exe", "$localDir\\resources\\app.asar"))
        assertEquals(listOf("node", "/settings/sundayd.cjs", "--socket"), c.argv)
        assertEquals("Settings > Tools > Sunday", c.source)
    }

    @Test
    fun `a blank settings path falls through to SUNDAY_DAEMON_PATH`() {
        val env = winEnv + ("SUNDAY_DAEMON_PATH" to "  /env/sundayd.js ")
        val c = DaemonCommand.resolve("   ", "win32", env, existing("$localDir\\Sunday.exe", "$localDir\\resources\\app.asar"))
        assertEquals(listOf("node", "/env/sundayd.js", "--socket"), c.argv)
        assertEquals("SUNDAY_DAEMON_PATH", c.source)
    }

    @Test
    fun `with nothing configured, the installed Sunday app runs its own daemon as plain Node`() {
        val c = DaemonCommand.resolve(null, "win32", winEnv, existing("$localDir\\Sunday.exe", "$localDir\\resources\\app.asar"))
        assertEquals(
            listOf("$localDir\\Sunday.exe", "$localDir\\resources\\app.asar\\dist-electron\\sundayd.cjs", "--socket"),
            c.argv,
        )
        assertEquals(mapOf("ELECTRON_RUN_AS_NODE" to "1"), c.env)
        assertEquals("the installed Sunday app", c.source)
    }

    @Test
    fun `an install missing its app archive is skipped for the next one`() {
        val c = DaemonCommand.installedApp("win32", winEnv, existing("$localDir\\Sunday.exe", "$programDir\\Sunday.exe", "$programDir\\resources\\app.asar"))
        assertNotNull(c)
        assertEquals("$programDir\\Sunday.exe", c!!.argv[0])
        assertNull(DaemonCommand.installedApp("win32", winEnv, existing("$localDir\\Sunday.exe")))
    }

    @Test
    fun `macOS finds the app in Applications, then in the home Applications folder`() {
        val sys = DaemonCommand.installedApp(
            "darwin", mapOf("HOME" to "/Users/t"),
            existing("/Applications/Sunday.app/Contents/MacOS/Sunday", "/Applications/Sunday.app/Contents/Resources/app.asar"),
        )
        assertEquals(
            listOf("/Applications/Sunday.app/Contents/MacOS/Sunday", "/Applications/Sunday.app/Contents/Resources/app.asar/dist-electron/sundayd.cjs", "--socket"),
            sys!!.argv,
        )
        val home = DaemonCommand.installedApp(
            "darwin", mapOf("HOME" to "/Users/t"),
            existing("/Users/t/Applications/Sunday.app/Contents/MacOS/Sunday", "/Users/t/Applications/Sunday.app/Contents/Resources/app.asar"),
        )
        assertEquals("/Users/t/Applications/Sunday.app/Contents/MacOS/Sunday", home!!.argv[0])
    }

    @Test
    fun `Linux has no installed-app lookup, and nothing found means sundayd on PATH`() {
        assertNull(DaemonCommand.installedApp("linux", mapOf("HOME" to "/home/t"), { true }))
        val c = DaemonCommand.resolve(null, "linux", emptyMap(), { false })
        assertEquals(listOf("sundayd", "--socket"), c.argv)
        assertTrue(c.env.isEmpty())
    }

    @Test
    fun `the child never inherits workspace trust or the agent browser switch`() {
        val parent = mapOf(
            "PATH" to "/bin",
            "SUNDAY_WORKSPACE_TRUSTED" to "1",
            "SUNDAY_BROWSER_ENABLED" to "1",
            "ELECTRON_RUN_AS_NODE" to "0",
        )
        val app = DaemonCommand(listOf("Sunday.exe", "d.cjs", "--socket"), mapOf("ELECTRON_RUN_AS_NODE" to "1"), "t")
        val env = DaemonCommand.childEnv(parent, app)
        assertEquals("/bin", env["PATH"])
        assertFalse(env.containsKey("SUNDAY_WORKSPACE_TRUSTED"))
        assertFalse(env.containsKey("SUNDAY_BROWSER_ENABLED"))
        assertEquals("1", env["ELECTRON_RUN_AS_NODE"])
    }
}
