package com.sunday.agent.statusbar

import com.intellij.openapi.project.Project
import com.intellij.openapi.wm.StatusBar
import com.intellij.openapi.wm.StatusBarWidget
import com.intellij.openapi.wm.StatusBarWidgetFactory
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.util.Consumer
import com.sunday.agent.services.SundayProjectService
import java.awt.Component
import java.awt.event.MouseEvent
import javax.swing.SwingUtilities

/**
 * "Sunday" in the status bar: whether this project is connected to the
 * sundayd daemon. Click to open the Sunday tool window.
 */
class SundayStatusBarWidget(private val project: Project) :
    StatusBarWidget, StatusBarWidget.TextPresentation, SundayProjectService.ConnectionListener {

    private var statusBar: StatusBar? = null
    private val service = SundayProjectService.getInstance(project)

    override fun ID(): String = ID

    override fun getPresentation(): StatusBarWidget.WidgetPresentation = this

    override fun install(statusBar: StatusBar) {
        this.statusBar = statusBar
        service.addConnectionListener(this)
    }

    override fun getText(): String = text(service.isConnected())

    override fun getAlignment(): Float = Component.CENTER_ALIGNMENT

    override fun getTooltipText(): String =
        if (service.isConnected()) "Sunday's agent is connected. Click to open the chat."
        else "Sunday connects when you send a message. Click to open the chat."

    override fun getClickConsumer(): Consumer<MouseEvent> = Consumer {
        ToolWindowManager.getInstance(project).getToolWindow("Sunday")?.show()
    }

    override fun onConnectionChanged(connected: Boolean) {
        SwingUtilities.invokeLater { statusBar?.updateWidget(ID) }
    }

    override fun dispose() {
        service.removeConnectionListener(this)
        statusBar = null
    }

    companion object {
        const val ID = "SundayStatus"

        /** The widget's text: the state in one word. */
        fun text(connected: Boolean): String = if (connected) "Sunday: connected" else "Sunday: idle"
    }
}

class SundayStatusBarWidgetFactory : StatusBarWidgetFactory {
    override fun getId(): String = SundayStatusBarWidget.ID

    override fun getDisplayName(): String = "Sunday"

    override fun isAvailable(project: Project): Boolean = true

    override fun createWidget(project: Project): StatusBarWidget = SundayStatusBarWidget(project)

    override fun disposeWidget(widget: StatusBarWidget) {
        widget.dispose()
    }

    override fun canBeEnabledOn(statusBar: StatusBar): Boolean = true
}
