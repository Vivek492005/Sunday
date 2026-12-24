package com.sunday.agent.settings

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage

/**
 * Sunday's plugin settings, kept per user (sunday.xml in the IDE's options).
 * Settings > Tools > Sunday edits the daemon path and the usage line; the
 * chat panel's model button sets the model.
 */
@Service(Service.Level.APP)
@State(name = "SundaySettings", storages = [Storage("sunday.xml")])
class SundaySettings : PersistentStateComponent<SundaySettings.State> {

    class State {
        /** sundayd to start when none is running; empty = find it (see DaemonCommand). */
        var daemonPath: String = ""
        /** Model id for new chats; empty = Sunday picks. */
        var model: String = ""
        /** Write the token count after each reply. */
        var showUsage: Boolean = true
    }

    private var state = State()

    override fun getState(): State = state

    override fun loadState(loaded: State) {
        state = loaded
    }

    companion object {
        fun getInstance(): SundaySettings =
            ApplicationManager.getApplication().getService(SundaySettings::class.java)
    }
}
