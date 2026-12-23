/**
 * Every setting the Settings screen shows: label, help text, section and
 * control. `vscode` is the matching VS Code setting id, so searching for
 * "editor.fontSize" finds it too.
 */
import type { SundaySettings } from '../../services/settingsService';

export const SECTIONS = [
  'Appearance',
  'Editor',
  'Formatting',
  'Suggestions',
  'Files',
  'Source Control',
  'Language',
  'Terminal',
  'Window',
  'Agent',
  'Voice',
  'Personal',
  'Privacy',
] as const;
export type SettingSection = (typeof SECTIONS)[number];

export interface SettingDef {
  key: keyof SundaySettings;
  label: string;
  hint: string;
  section: SettingSection;
  control: 'theme' | 'number' | 'text' | 'toggle' | 'select';
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  vscode?: string;
}

const opts = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));

export const SETTINGS_DEFS: SettingDef[] = [
  { key: 'theme', label: 'Color theme', hint: 'Seven Sunday themes, plus Dracula and One Dark Pro. Ctrl+K Ctrl+T opens the picker with live preview.', section: 'Appearance', control: 'theme', vscode: 'workbench.colorTheme' },
  { key: 'fileIconTheme', label: 'File icons', hint: "Icons next to files and folders in the Explorer and on editor tabs. Material is the Material Icon Theme (MIT), built in.", section: 'Appearance', control: 'select', options: opts(['sunday', 'Sunday (text badges)'], ['material', 'Material Icon Theme']), vscode: 'workbench.iconTheme' },

  { key: 'editorFontSize', label: 'Font size', hint: 'In pixels. Ctrl+mouse wheel changes it too when Mouse wheel zoom is on.', section: 'Editor', control: 'number', min: 8, max: 32, step: 0.5, vscode: 'editor.fontSize' },
  { key: 'editorFontFamily', label: 'Font family', hint: 'A CSS font list, first installed font wins.', section: 'Editor', control: 'text', vscode: 'editor.fontFamily' },
  { key: 'editorFontLigatures', label: 'Font ligatures', hint: 'Join characters like => and != into one symbol (fonts that have them, such as JetBrains Mono).', section: 'Editor', control: 'toggle', vscode: 'editor.fontLigatures' },
  { key: 'editorLineHeight', label: 'Line height', hint: 'In pixels. 0 picks it from the font size.', section: 'Editor', control: 'number', min: 0, max: 60, step: 1, vscode: 'editor.lineHeight' },
  { key: 'editorLineNumbers', label: 'Line numbers', hint: 'Relative numbers count from the cursor line, handy for jumping.', section: 'Editor', control: 'select', options: opts(['on', 'On'], ['relative', 'Relative'], ['off', 'Off']), vscode: 'editor.lineNumbers' },
  { key: 'editorRenderWhitespace', label: 'Render whitespace', hint: 'Show spaces and tabs as faint dots and arrows.', section: 'Editor', control: 'select', options: opts(['selection', 'In selection'], ['boundary', 'Between words only'], ['trailing', 'Trailing only'], ['all', 'All'], ['none', 'None']), vscode: 'editor.renderWhitespace' },
  { key: 'editorCursorStyle', label: 'Cursor style', hint: 'Shape of the text cursor.', section: 'Editor', control: 'select', options: opts(['line', 'Line'], ['block', 'Block'], ['underline', 'Underline']), vscode: 'editor.cursorStyle' },
  { key: 'editorCursorBlinking', label: 'Cursor blinking', hint: 'How the text cursor blinks.', section: 'Editor', control: 'select', options: opts(['smooth', 'Smooth'], ['blink', 'Blink'], ['phase', 'Phase'], ['expand', 'Expand'], ['solid', 'Solid']), vscode: 'editor.cursorBlinking' },
  { key: 'editorWordWrap', label: 'Word wrap', hint: 'Wrap long lines at the edge of the editor. Alt+Z switches it.', section: 'Editor', control: 'toggle', vscode: 'editor.wordWrap' },
  { key: 'editorMinimap', label: 'Minimap', hint: 'Code overview strip on the right of the editor.', section: 'Editor', control: 'toggle', vscode: 'editor.minimap.enabled' },
  { key: 'editorRulers', label: 'Rulers', hint: 'Vertical lines at these columns, for example: 80, 120.', section: 'Editor', control: 'text', vscode: 'editor.rulers' },
  { key: 'editorBracketPairColorization', label: 'Bracket pair colors', hint: 'Matching brackets get the same color.', section: 'Editor', control: 'toggle', vscode: 'editor.bracketPairColorization.enabled' },
  { key: 'editorStickyScroll', label: 'Sticky scroll', hint: 'Keep the current function or class header at the top while scrolling.', section: 'Editor', control: 'toggle', vscode: 'editor.stickyScroll.enabled' },
  { key: 'editorSmoothScrolling', label: 'Smooth scrolling', hint: 'Animate scrolling.', section: 'Editor', control: 'toggle', vscode: 'editor.smoothScrolling' },
  { key: 'editorScrollBeyondLastLine', label: 'Scroll beyond last line', hint: 'Let the last line scroll up to the top of the editor.', section: 'Editor', control: 'toggle', vscode: 'editor.scrollBeyondLastLine' },
  { key: 'editorMouseWheelZoom', label: 'Mouse wheel zoom', hint: 'Ctrl+mouse wheel changes the font size.', section: 'Editor', control: 'toggle', vscode: 'editor.mouseWheelZoom' },
  { key: 'editorMultiCursorModifier', label: 'Multi-cursor modifier', hint: 'The key to hold while clicking to add a cursor. Ctrl+click then opens links instead.', section: 'Editor', control: 'select', options: opts(['alt', 'Alt'], ['ctrlCmd', 'Ctrl (Cmd on macOS)']), vscode: 'editor.multiCursorModifier' },
  { key: 'errorLens', label: 'Error Lens', hint: 'Show each line\'s most serious problem after the line\'s end, in its colour.', section: 'Editor', control: 'toggle' },
  { key: 'nextEditSuggestions', label: 'Next-edit suggestions', hint: 'After you rename a name by typing over it, mark the next place the old name stands: Tab renames it there, Esc dismisses. Strings and comments are skipped; no AI model is used.', section: 'Editor', control: 'toggle' },
  { key: 'spellCheck', label: 'Spell check', hint: 'Underline unknown words in comments, strings, Markdown and text (English and programming-term dictionaries); Ctrl+. offers fixes. Error Lens leaves them to their squiggle.', section: 'Editor', control: 'toggle' },
  { key: 'spellWords', label: 'Spell check: your words', hint: 'Words to accept, separated by commas. "Add to your words" (Ctrl+.) adds here; a project\'s cspell.json adds its own.', section: 'Editor', control: 'text' },
  { key: 'pathCompletion', label: 'Path completion', hint: 'Complete file and folder names in HTML src and href, CSS url() and Markdown links.', section: 'Editor', control: 'toggle' },
  { key: 'betterComments', label: 'Better comments', hint: 'Colour comments that start with ! (alert), ? (question), TODO, * (highlight) or a second comment marker (struck out).', section: 'Editor', control: 'toggle' },
  { key: 'indentRainbow', label: 'Indent rainbow', hint: 'Tint each indentation step of a line, so nesting is easy to follow.', section: 'Editor', control: 'toggle' },
  { key: 'emmet', label: 'Emmet', hint: 'Expand abbreviations like ul>li*3 or .card>h2+p in HTML, CSS, SCSS, Less, JSX and TSX: pick the suggestion, or press Tab.', section: 'Editor', control: 'toggle' },
  { key: 'markdownlint', label: 'Markdown lint', hint: 'markdownlint\'s checks in Markdown files (headings, lists, spacing, links), with fixes on Ctrl+. A project\'s .markdownlint.json(c) chooses the rules; line length is off by default.', section: 'Editor', control: 'toggle' },
  { key: 'rainbowCsv', label: 'Rainbow CSV', hint: 'Show each column of CSV and TSV files in its own colour.', section: 'Editor', control: 'toggle' },

  { key: 'editorTabSize', label: 'Tab size', hint: 'Spaces per indent level, for files without their own indentation.', section: 'Formatting', control: 'number', min: 1, max: 8, step: 1, vscode: 'editor.tabSize' },
  { key: 'editorInsertSpaces', label: 'Insert spaces', hint: 'Tab inserts spaces instead of a tab character.', section: 'Formatting', control: 'toggle', vscode: 'editor.insertSpaces' },
  { key: 'editorDetectIndentation', label: 'Detect indentation', hint: 'Use the indentation each file already has, instead of the two settings above.', section: 'Formatting', control: 'toggle', vscode: 'editor.detectIndentation' },
  { key: 'editorAutoClosingBrackets', label: 'Auto close brackets', hint: 'Type ( [ or { and the closing one is added.', section: 'Formatting', control: 'select', options: opts(['languageDefined', 'As the language says'], ['always', 'Always'], ['beforeWhitespace', 'Before a space only'], ['never', 'Never']), vscode: 'editor.autoClosingBrackets' },
  { key: 'editorFormatOnSave', label: 'Format on save', hint: 'Format the file with its formatter when you save (not on Auto Save).', section: 'Formatting', control: 'toggle', vscode: 'editor.formatOnSave' },
  { key: 'formatWithPrettier', label: 'Format with Prettier', hint: 'Format Document and format on save use Prettier (built in) for JavaScript, TypeScript, CSS, HTML, JSON, Markdown, YAML and more, with the project\'s Prettier config. Off: each language\'s own formatter.', section: 'Formatting', control: 'toggle' },
  { key: 'pythonFormatWithRuff', label: 'Format Python with Ruff', hint: 'Format Document and format on save use Ruff (built in) for .py files, with the project\'s pyproject.toml or ruff.toml.', section: 'Formatting', control: 'toggle' },
  { key: 'editorconfig', label: 'Follow .editorconfig', hint: 'Indentation, line endings, trailing whitespace and the final newline come from the project\'s .editorconfig files where they say so. They are read as data; nothing runs.', section: 'Formatting', control: 'toggle' },
  { key: 'sqlDialect', label: 'SQL dialect', hint: 'How Format Document lays out .sql files.', section: 'Formatting', control: 'select', options: opts(['sql', 'Standard SQL'], ['postgresql', 'PostgreSQL'], ['mysql', 'MySQL'], ['mariadb', 'MariaDB'], ['sqlite', 'SQLite'], ['transactsql', 'SQL Server (T-SQL)'], ['plsql', 'Oracle PL/SQL'], ['bigquery', 'BigQuery'], ['snowflake', 'Snowflake']) },
  { key: 'editorFormatOnPaste', label: 'Format on paste', hint: 'Format pasted code to fit where it lands.', section: 'Formatting', control: 'toggle', vscode: 'editor.formatOnPaste' },
  { key: 'filesTrimTrailingWhitespace', label: 'Trim trailing whitespace', hint: 'Remove spaces at the ends of lines when saving. Markdown is left alone (two spaces are a line break there).', section: 'Formatting', control: 'toggle', vscode: 'files.trimTrailingWhitespace' },
  { key: 'filesInsertFinalNewline', label: 'Insert final newline', hint: 'End the file with a newline when saving.', section: 'Formatting', control: 'toggle', vscode: 'files.insertFinalNewline' },

  { key: 'editorQuickSuggestions', label: 'Suggestions while typing', hint: 'Show completions as you type. Ctrl+Space always shows them.', section: 'Suggestions', control: 'toggle', vscode: 'editor.quickSuggestions' },
  { key: 'editorAcceptSuggestionOnEnter', label: 'Accept suggestion on Enter', hint: 'Smart accepts on Enter only when it changes the text. Tab always accepts.', section: 'Suggestions', control: 'select', options: opts(['on', 'On'], ['smart', 'Smart'], ['off', 'Off (Tab only)']), vscode: 'editor.acceptSuggestionOnEnter' },

  { key: 'gitBlameStatusBar', label: 'Show who changed the line in the status bar', hint: 'Git blame for the cursor\'s line: author and when, with the commit on hover. Click to see what that commit changed in the file.', section: 'Source Control', control: 'toggle', vscode: 'git.blame.statusBarItem.enabled' },
  { key: 'gitBlameEditorDecoration', label: 'Show who changed the line in the editor', hint: 'The same, faded after the end of the cursor\'s line.', section: 'Source Control', control: 'toggle', vscode: 'git.blame.editorDecoration.enabled' },
  { key: 'autoSave', label: 'Auto save', hint: 'Save files after you stop typing.', section: 'Files', control: 'toggle', vscode: 'files.autoSave' },
  { key: 'autoSaveDelay', label: 'Auto save delay', hint: 'Milliseconds after typing stops.', section: 'Files', control: 'number', min: 100, max: 60000, step: 100, vscode: 'files.autoSaveDelay' },
  { key: 'filesExclude', label: 'Hidden files', hint: 'Globs hidden in the Explorer, separated by commas. Example: **/node_modules, **/*.log', section: 'Files', control: 'text', vscode: 'files.exclude' },
  { key: 'explorerConfirmDelete', label: 'Confirm delete', hint: 'Ask before Delete moves a file to the Recycle Bin / Trash.', section: 'Files', control: 'toggle', vscode: 'explorer.confirmDelete' },

  { key: 'builtinLanguageServers', label: 'Built-in language servers', hint: 'The TypeScript/JavaScript, Python, HTML, CSS, JSON, Vue, Svelte, YAML and Dockerfile servers that ship with Sunday. Takes effect after a restart.', section: 'Language', control: 'toggle' },
  { key: 'tailwindEnabled', label: 'Tailwind CSS', hint: 'Class completion, the CSS behind a class on hover, and Tailwind\'s checks, in a project that uses Tailwind CSS, once you allow the project to run it.', section: 'Language', control: 'toggle' },
  { key: 'schemaDownloads', label: 'Download schemas', hint: 'YAML files (GitHub Actions, Docker Compose, Kubernetes and more) get errors, hover and completion from schemas downloaded over https from SchemaStore.org, or from the URL a file names. Off: nothing is downloaded.', section: 'Language', control: 'toggle' },
  { key: 'detectLanguageServers', label: 'Language servers on PATH', hint: 'Start rust-analyzer, gopls, clangd, jdtls and other known servers when they are installed. Takes effect for the next file you open.', section: 'Language', control: 'toggle' },
  { key: 'eslintEnabled', label: 'ESLint', hint: 'Check JavaScript, TypeScript, Vue and Svelte files with the project\'s own ESLint and config, once you allow the project to run it.', section: 'Language', control: 'toggle' },
  { key: 'eslintFixOnSave', label: 'ESLint: fix on save', hint: 'On save, apply every ESLint auto-fix before formatting.', section: 'Language', control: 'toggle' },
  { key: 'stylelintEnabled', label: 'Stylelint', hint: 'Check CSS, SCSS and Less files with the project\'s own Stylelint and config, once you allow the project to run it.', section: 'Language', control: 'toggle' },
  { key: 'stylelintFixOnSave', label: 'Stylelint: fix on save', hint: 'On save, apply every Stylelint auto-fix before formatting.', section: 'Language', control: 'toggle' },

  { key: 'terminalFontSize', label: 'Terminal font size', hint: 'In pixels.', section: 'Terminal', control: 'number', min: 8, max: 28, step: 0.5, vscode: 'terminal.integrated.fontSize' },
  { key: 'terminalLineHeight', label: 'Terminal line height', hint: 'A multiple of the font size.', section: 'Terminal', control: 'number', min: 1, max: 2, step: 0.1, vscode: 'terminal.integrated.lineHeight' },
  { key: 'terminalCursorStyle', label: 'Terminal cursor style', hint: 'Shape of the terminal cursor.', section: 'Terminal', control: 'select', options: opts(['bar', 'Bar'], ['block', 'Block'], ['underline', 'Underline']), vscode: 'terminal.integrated.cursorStyle' },
  { key: 'terminalCursorBlink', label: 'Terminal cursor blinking', hint: 'Blink the terminal cursor.', section: 'Terminal', control: 'toggle', vscode: 'terminal.integrated.cursorBlinking' },
  { key: 'terminalScrollback', label: 'Scrollback', hint: 'Lines kept above the screen.', section: 'Terminal', control: 'number', min: 100, max: 100000, step: 100, vscode: 'terminal.integrated.scrollback' },
  { key: 'terminalCopyOnSelection', label: 'Copy on selection', hint: 'Selecting text in the terminal copies it.', section: 'Terminal', control: 'toggle', vscode: 'terminal.integrated.copyOnSelection' },

  { key: 'windowRestoreFolder', label: 'Reopen last folder', hint: 'Open the folder you last used when Sunday starts.', section: 'Window', control: 'toggle', vscode: 'window.restoreWindows' },

  { key: 'showStreak', label: 'Show streak', hint: 'The streak flame in the status bar. Your activity is still counted when hidden.', section: 'Personal', control: 'toggle' },
  { key: 'streakReminders', label: 'Streak reminders', hint: 'At most one reminder a day, only when today would break your streak.', section: 'Personal', control: 'toggle' },
  { key: 'progressNotices', label: 'Quest and badge notices', hint: 'A short notice when you finish a daily quest or earn a badge. Only after you have used the agent this session, so plain editing is never interrupted.', section: 'Personal', control: 'toggle' },

  { key: 'agentBrowser', label: 'Agent browser', hint: 'Lets the agent open web pages, take screenshots and check accessibility in Google Chrome or Microsoft Edge on this computer, with a profile of its own. Sunday downloads no browser. Addresses on your local network are blocked; this computer\'s own pages (localhost) open.', section: 'Agent', control: 'toggle' },
  { key: 'voiceInput', label: 'Voice input', hint: 'A microphone button beside the agent\'s and Sunday Chat\'s message box. Your words become text on this computer; the recording is not kept or sent anywhere.', section: 'Voice', control: 'toggle' },
  { key: 'voiceLanguage', label: 'Voice language', hint: 'The language you speak. Auto-detect guesses it each time; choosing yours avoids mix-ups on short phrases.', section: 'Voice', control: 'select', options: opts(['auto', 'Auto-detect'], ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'], ['ja', 'Japanese'], ['zh', 'Chinese'], ['ko', 'Korean'], ['ru', 'Russian'], ['ar', 'Arabic']) },
  { key: 'syncIncludeSessions', label: 'Include chat sessions in sync', hint: 'Sync with your account (in the account menu) always sends memories and learned rules, end-to-end encrypted. On: your chat sessions go too, newest first, up to 5 MiB.', section: 'Privacy', control: 'toggle' },
  { key: 'checkForUpdatesOnStartup', label: 'Check for updates on startup', hint: 'Once, 30 seconds after launch. Sends only your platform and version. Off means no automatic network request.', section: 'Privacy', control: 'toggle', vscode: 'update.mode' },
];

/** Settings matching a search: label, help text, section, Sunday key or VS Code id. */
export function searchSettings(defs: SettingDef[], query: string): SettingDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return defs;
  return defs.filter((d) =>
    [d.label, d.hint, d.section, String(d.key), d.vscode ?? ''].some((t) => t.toLowerCase().includes(q)),
  );
}

/** True when a setting differs from its default (the row offers Reset). */
export function isModified(value: unknown, fallback: unknown): boolean {
  return JSON.stringify(value) !== JSON.stringify(fallback);
}
