package com.sunday.agent.toolwindow

import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffDialogHints
import com.intellij.diff.DiffManager
import com.intellij.diff.chains.SimpleDiffRequestChain
import com.intellij.diff.requests.DiffRequest
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.history.Label
import com.intellij.history.LocalHistory
import com.intellij.icons.AllIcons
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.PopupStep
import com.intellij.openapi.ui.popup.util.BaseListPopupStep
import com.intellij.openapi.util.io.FileUtil
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.JBUI
import com.sunday.agent.daemon.DaemonModels
import com.sunday.agent.services.SundayProjectService
import com.sunday.agent.settings.SundaySettings
import java.awt.BorderLayout
import java.awt.Dimension
import java.awt.FlowLayout
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.io.File
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.JPanel
import javax.swing.JTextPane
import javax.swing.SwingUtilities
import javax.swing.text.BadLocationException

/**
 * Sunday chat panel — the JetBrains counterpart of the VS Code extension's
 * chat webview and the `sunday chat` CLI.
 *
 * Streams `chat/event` notifications from the shared sundayd daemon: text
 * deltas append live, tool calls show as status lines. The send button
 * becomes Stop while Sunday answers. Above the input, a bar names the files
 * the last request changed, with Review (a diff per file, against the IDE's
 * Local History from just before the request) and Undo (the daemon puts the
 * files back from its checkpoint).
 */
class ChatPanel(private val project: Project) : JPanel(BorderLayout()), SundayProjectService.ChatListener, Disposable {

    private val transcript = JTextPane().apply {
        isEditable = false
        contentType = "text/plain"
    }
    private val input = JBTextArea(3, 40).apply {
        lineWrap = true
        wrapStyleWord = true
    }
    private val sendButton = JButton("Send")
    private val statusLabel = JLabel("Not connected")

    private val newChatButton = iconButton(AllIcons.General.Add, "New chat")
    private val historyButton = iconButton(AllIcons.Vcs.History, "Earlier chats")
    private val modelButton = JButton(modelText()).apply { toolTipText = "Model for this chat" }

    private val changesLabel = JLabel()
    private val reviewButton = JButton("Review")
    private val undoButton = JButton("Undo")
    private val changesBar = JPanel(BorderLayout()).apply {
        border = JBUI.Borders.empty(4, 6)
        isVisible = false
    }

    private val service: SundayProjectService = SundayProjectService.getInstance(project)

    @Volatile
    private var busy = false

    /** Local History label taken just before the request in flight. */
    private var requestLabel: Label? = null
    private var lastChanges: SundayProjectService.TurnChanges? = null
    private var lastChangesLabel: Label? = null

    init {
        val toolbar = JPanel(FlowLayout(FlowLayout.LEFT, 4, 2))
        toolbar.add(newChatButton)
        toolbar.add(historyButton)
        toolbar.add(modelButton)
        add(toolbar, BorderLayout.NORTH)

        val scroll = JBScrollPane(transcript).apply {
            preferredSize = Dimension(360, 400)
        }
        add(scroll, BorderLayout.CENTER)

        val changeButtons = JPanel(FlowLayout(FlowLayout.RIGHT, 4, 0))
        changeButtons.add(reviewButton)
        changeButtons.add(undoButton)
        changesBar.add(changesLabel, BorderLayout.CENTER)
        changesBar.add(changeButtons, BorderLayout.EAST)

        val bottom = JPanel(BorderLayout())
        bottom.add(changesBar, BorderLayout.NORTH)
        val inputScroll = JBScrollPane(input).apply {
            preferredSize = Dimension(360, 80)
        }
        bottom.add(inputScroll, BorderLayout.CENTER)

        val bar = JPanel(BorderLayout())
        bar.add(statusLabel, BorderLayout.WEST)
        bar.add(sendButton, BorderLayout.EAST)
        bottom.add(bar, BorderLayout.SOUTH)
        add(bottom, BorderLayout.SOUTH)

        sendButton.addActionListener { if (busy) stop() else sendCurrentInput() }
        newChatButton.addActionListener { newChat() }
        historyButton.addActionListener { showHistory() }
        modelButton.addActionListener { showModels() }
        reviewButton.addActionListener { review() }
        undoButton.addActionListener { undo() }
        input.addKeyListener(object : KeyAdapter() {
            override fun keyPressed(e: KeyEvent) {
                // Enter sends, Shift+Enter inserts a newline.
                if (e.keyCode == KeyEvent.VK_ENTER && !e.isShiftDown) {
                    e.consume()
                    if (!busy) sendCurrentInput()
                }
            }
        })

        service.addChatListener(this)
    }

    private fun iconButton(icon: javax.swing.Icon, tip: String) = JButton(icon).apply {
        toolTipText = tip
        isBorderPainted = false
        isContentAreaFilled = false
        isFocusPainted = false
    }

    private fun modelText(): String {
        val id = SundaySettings.getInstance().state.model
        return if (id.isBlank()) "Model: Auto" else "Model: ${id.substringAfter(':').substringAfterLast('/')}"
    }

    /** Programmatic entry-point used by actions (e.g. send selection). */
    fun sendPrompt(prompt: String) {
        if (busy) return
        appendSystem("You", prompt)
        hideChanges()
        // The daemon reads files from disk: save open editors first. The label
        // is what Review compares the changed files with afterwards.
        FileDocumentManager.getInstance().saveAllDocuments()
        requestLabel = try {
            LocalHistory.getInstance().putSystemLabel(project, "Before Sunday: ${prompt.take(60)}")
        } catch (_: Exception) {
            null
        }
        setBusy(true)
        statusLabel.text = "Sending…"
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                service.sendMessage(prompt)
                runOnEdt { if (busy) statusLabel.text = "Sunday is answering…" }
            } catch (e: Exception) {
                runOnEdt {
                    appendSystem("Error", e.message ?: "failed to send")
                    setBusy(false)
                }
            }
        }
    }

    private fun sendCurrentInput() {
        val text = input.text.trim()
        if (text.isEmpty()) return
        input.text = ""
        sendPrompt(text)
    }

    private fun stop() {
        statusLabel.text = "Stopping…"
        ApplicationManager.getApplication().executeOnPooledThread {
            service.cancelActiveTurn()
            runOnEdt { setBusy(false) }
        }
    }

    private fun newChat() {
        ApplicationManager.getApplication().executeOnPooledThread {
            service.newChat()
            runOnEdt {
                setBusy(false)
                transcript.text = ""
                hideChanges()
                input.requestFocusInWindow()
            }
        }
    }

    private fun showHistory() {
        statusLabel.text = "Loading earlier chats…"
        ApplicationManager.getApplication().executeOnPooledThread {
            val sessions = try {
                service.listSessions()
            } catch (e: Exception) {
                runOnEdt { statusLabel.text = e.message ?: "Sunday is not available" }
                return@executeOnPooledThread
            }
            runOnEdt {
                setBusy(busy)
                if (sessions.isEmpty()) {
                    statusLabel.text = "No earlier chats"
                    return@runOnEdt
                }
                val step = object : BaseListPopupStep<DaemonModels.SessionSummary>("Earlier Chats", sessions) {
                    override fun getTextFor(value: DaemonModels.SessionSummary): String =
                        "${value.title}  ·  ${value.updatedAt.take(16).replace('T', ' ')}"

                    override fun onChosen(selected: DaemonModels.SessionSummary, finalChoice: Boolean): PopupStep<*>? {
                        openSession(selected)
                        return FINAL_CHOICE
                    }
                }
                JBPopupFactory.getInstance().createListPopup(step).showUnderneathOf(historyButton)
            }
        }
    }

    private fun openSession(s: DaemonModels.SessionSummary) {
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val text = service.openSession(s.id)
                runOnEdt {
                    setBusy(false)
                    hideChanges()
                    transcript.text = text.ifBlank { "[${s.title}]\n" }
                    transcript.caretPosition = transcript.document.length
                }
            } catch (e: Exception) {
                runOnEdt { appendSystem("Error", e.message ?: "could not open the chat") }
            }
        }
    }

    private fun showModels() {
        statusLabel.text = "Loading models…"
        ApplicationManager.getApplication().executeOnPooledThread {
            val models = try {
                service.listModels()
            } catch (e: Exception) {
                runOnEdt { statusLabel.text = e.message ?: "Sunday is not available" }
                return@executeOnPooledThread
            }
            runOnEdt {
                setBusy(busy)
                val auto = DaemonModels.ModelOption("", "Auto (Sunday picks)", false)
                val step = object : BaseListPopupStep<DaemonModels.ModelOption>("Model", listOf(auto) + models) {
                    override fun getTextFor(value: DaemonModels.ModelOption): String =
                        if (value.free) "${value.label}  ·  free" else value.label

                    override fun onChosen(selected: DaemonModels.ModelOption, finalChoice: Boolean): PopupStep<*>? {
                        SundaySettings.getInstance().state.model = selected.id
                        modelButton.text = modelText()
                        return FINAL_CHOICE
                    }
                }
                JBPopupFactory.getInstance().createListPopup(step).showUnderneathOf(modelButton)
            }
        }
    }

    private fun showChanges(changes: SundayProjectService.TurnChanges) {
        lastChanges = changes
        lastChangesLabel = requestLabel
        changesLabel.text = DaemonModels.describeChanges(changes.files)
        changesLabel.toolTipText = changes.files.joinToString("\n") { "${it.path} (${DaemonModels.statusWord(it.status)})" }
        changesBar.isVisible = true
        revalidate()
    }

    private fun hideChanges() {
        lastChanges = null
        lastChangesLabel = null
        changesBar.isVisible = false
        revalidate()
    }

    private fun absolute(rel: String): String =
        FileUtil.toSystemIndependentName(File(service.workspaceRoot(), rel).path)

    private fun review() {
        val changes = lastChanges ?: return
        val label = lastChangesLabel
        val factory = DiffContentFactory.getInstance()
        val requests: List<DiffRequest> = changes.files.map { f ->
            val path = absolute(f.path)
            val type = FileTypeManager.getInstance().getFileTypeByFileName(f.path)
            val before = try { label?.getByteContent(path)?.bytes } catch (_: Exception) { null }
            val now = LocalFileSystem.getInstance().refreshAndFindFileByPath(path)
            SimpleDiffRequest(
                "${f.path} (${DaemonModels.statusWord(f.status)})",
                if (before != null) factory.create(project, String(before, Charsets.UTF_8), type) else factory.createEmpty(),
                if (now != null) factory.create(project, now) else factory.createEmpty(),
                if (before != null) "Before Sunday" else "Before Sunday (not in Local History)",
                "Now",
            )
        }
        DiffManager.getInstance().showDiff(project, SimpleDiffRequestChain(requests), DiffDialogHints.DEFAULT)
    }

    private fun undo() {
        val changes = lastChanges ?: return
        val n = changes.files.size
        val answer = Messages.showYesNoDialog(
            project,
            "Put back ${if (n == 1) "1 file" else "$n files"} as ${if (n == 1) "it was" else "they were"} before your last request? " +
                "Edits you made to ${if (n == 1) "it" else "them"} since then are undone too.",
            "Undo Sunday's Changes",
            Messages.getQuestionIcon(),
        )
        if (answer != Messages.YES) return
        FileDocumentManager.getInstance().saveAllDocuments()
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val restored = service.undoChanges(changes)
                VfsUtil.markDirtyAndRefresh(false, true, true, File(service.workspaceRoot()))
                runOnEdt {
                    hideChanges()
                    appendSystem("Undo", if (restored == 1) "Put back 1 file." else "Put back $restored files.")
                }
            } catch (e: Exception) {
                runOnEdt { appendSystem("Error", e.message ?: "could not undo") }
            }
        }
    }

    private fun setBusy(value: Boolean) {
        busy = value
        sendButton.text = if (value) "Stop" else "Send"
        sendButton.toolTipText = if (value) "Stop Sunday's answer" else null
        input.isEnabled = !value
        if (!value) statusLabel.text = if (service.isConnected()) "Connected" else "Not connected"
    }

    private fun appendText(text: String) {
        runOnEdt {
            try {
                val doc = transcript.styledDocument
                doc.insertString(doc.length, text, null)
                transcript.caretPosition = doc.length
            } catch (_: BadLocationException) {}
        }
    }

    private fun appendSystem(role: String, text: String) {
        appendText("\n[$role]\n$text\n")
    }

    private fun runOnEdt(action: () -> Unit) {
        if (SwingUtilities.isEventDispatchThread()) action()
        else SwingUtilities.invokeLater(action)
    }

    // --- SundayProjectService.ChatListener (called off the UI thread) ---

    override fun onTextDelta(delta: String) = appendText(delta)

    override fun onToolCall(name: String) {
        appendText("\n[tool] $name\n")
    }

    override fun onTurnEnd(finishReason: String) {
        runOnEdt {
            setBusy(false)
            appendText("\n")
        }
        // Show what Sunday wrote in open editors.
        VfsUtil.markDirtyAndRefresh(true, true, true, File(service.workspaceRoot()))
    }

    override fun onTurnError(message: String) {
        runOnEdt {
            appendSystem("Error", message)
            setBusy(false)
        }
        VfsUtil.markDirtyAndRefresh(true, true, true, File(service.workspaceRoot()))
    }

    override fun onUsage(inputTokens: Long, outputTokens: Long, costUsd: Double?) {
        if (!SundaySettings.getInstance().state.showUsage) return
        val cost = if (costUsd != null) " cost=\$${"%.4f".format(costUsd)}" else ""
        appendText("\n[usage] in=$inputTokens out=$outputTokens$cost\n")
    }

    override fun onLoopGuard(message: String, suggestions: List<String>) {
        val tips = if (suggestions.isEmpty()) "" else suggestions.joinToString("") { "\n  • $it" }
        appendSystem("Paused", message + tips)
    }

    override fun onChanges(changes: SundayProjectService.TurnChanges) {
        runOnEdt { showChanges(changes) }
    }

    fun getComponent(): JComponent = this

    override fun dispose() {
        service.removeChatListener(this)
    }
}
