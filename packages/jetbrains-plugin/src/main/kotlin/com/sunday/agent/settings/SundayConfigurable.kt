package com.sunday.agent.settings

import com.intellij.openapi.options.Configurable
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.UIUtil
import com.sunday.agent.daemon.DaemonCommand
import javax.swing.JComponent
import javax.swing.JPanel

/** Settings > Tools > Sunday. */
class SundayConfigurable : Configurable {

    private val daemonPath = JBTextField()
    private val showUsage = JBCheckBox("Show the token count after each reply")
    private val found = JBLabel().apply { foreground = UIUtil.getContextHelpForeground() }
    private var panel: JPanel? = null

    override fun getDisplayName(): String = "Sunday"

    override fun createComponent(): JComponent {
        daemonPath.emptyText.text = "Found automatically"
        val p = FormBuilder.createFormBuilder()
            .addLabeledComponent("Daemon (sundayd):", daemonPath)
            .addComponentToRightColumn(found)
            .addComponent(showUsage)
            .addComponentFillVertically(JPanel(), 0)
            .panel
        panel = p
        reset()
        return p
    }

    override fun isModified(): Boolean {
        val s = SundaySettings.getInstance().state
        return daemonPath.text.trim() != s.daemonPath || showUsage.isSelected != s.showUsage
    }

    override fun apply() {
        val s = SundaySettings.getInstance().state
        s.daemonPath = daemonPath.text.trim()
        s.showUsage = showUsage.isSelected
        updateFound()
    }

    override fun reset() {
        val s = SundaySettings.getInstance().state
        daemonPath.text = s.daemonPath
        showUsage.isSelected = s.showUsage
        updateFound()
    }

    private fun updateFound() {
        val c = DaemonCommand.resolve(daemonPath.text)
        found.text = "Starts from ${c.source} when no daemon is running. A running daemon is shared with the Sunday app, VS Code and the CLI."
    }

    override fun disposeUIResources() {
        panel = null
    }
}
