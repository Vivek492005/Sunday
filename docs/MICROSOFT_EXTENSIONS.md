# Microsoft-only extensions and what Sunday uses instead

Some popular VS Code extensions are made by Microsoft under licence terms that
allow them only in Microsoft's own products. Sunday is not a Microsoft product,
so it does not offer them. This page lists the common ones and what Sunday does
in their place.

## How extensions work in Sunday

- Sunday's Extensions view searches [Open VSX](https://open-vsx.org), the open
  registry run by the Eclipse Foundation. It never downloads from the Visual
  Studio Marketplace.
- An installed extension adds what it *declares*: colour themes, snippets, new
  languages and their TextMate grammars. Code inside an extension does not run,
  so commands, language servers, debuggers and views that an extension brings are
  not available. The details and known gaps are in
  [FEATURES.md](FEATURES.md#themes-snippets-languages-and-syntax-colours-from-extensions).
- Language features come built in instead: bundled language servers and
  formatters, and the servers or debuggers already installed on your computer.
  Sunday finds those on `PATH` and shows the install command when one is missing.

## The four you are most likely to miss

Licence terms were read on the Marketplace licence pages on 26 December 2026.
None of the four is published on Open VSX (the Open VSX API answered "not found"
for each on the same day). Check the linked page for the current terms.

| Microsoft extension | Its licence allows use with | What Sunday uses instead |
| --- | --- | --- |
| [Pylance](https://marketplace.visualstudio.com/items/ms-python.vscode-pylance/license) (Python) | Microsoft Visual Studio products and services, including VS Code | **Pyright** (MIT), the open-source type checker Pylance is built on, bundled with Sunday. **Ruff** (MIT), bundled, formats Python. Debugging uses **debugpy** from your Python (`pip install debugpy`). |
| [C/C++](https://marketplace.visualstudio.com/items/ms-vscode.cpptools/license) (`cpptools`) | Microsoft Visual Studio products and services, including VS Code | **clangd** from LLVM when it is installed (Windows: `winget install LLVM.LLVM`). Debugging uses **gdb 14+** or **lldb-dap** when one is installed. |
| [C# Dev Kit](https://marketplace.visualstudio.com/items/ms-dotnettools.csdevkit/license) | VS Code, vscode.dev and GitHub Codespaces | **csharp-ls** when it is installed (`dotnet tool install --global csharp-ls`): errors, completion, hover and go to definition. C# debugging is not available in Sunday yet. |
| [Remote - SSH](https://marketplace.visualstudio.com/items/ms-vscode-remote.remote-ssh/license) and the rest of Remote Development | A licensed copy of Microsoft Visual Studio Code | Nothing yet: Sunday edits folders on your own computer. Open alternatives such as Open Remote - SSH are extensions with code, which Sunday does not run. |

## Other languages

Rust (rust-analyzer), Go (gopls), Java (Eclipse JDT LS), Kotlin, Ruby, PHP,
Swift, Lua, Dart, Scala, Terraform, Elixir and Clojure use their own open
language servers when installed; the full list with install commands is in
`packages/sunday-ide/electron/detectedLanguageServers.ts`. JavaScript,
TypeScript, HTML, CSS, JSON, YAML, Markdown, Vue, Svelte, Astro, Prisma, Bash,
Dockerfile and Tailwind work with no install, because their servers ship inside
Sunday. Each bundled part and its licence is listed in
[THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).

VS Code and Visual Studio are trademarks of Microsoft. Sunday is an independent
project and is not affiliated with or endorsed by Microsoft.
