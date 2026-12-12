# Parallel Reader · 对读

Read original and translated PDFs side by side. Link matching passages and return to both with one click.

![Windows x64](https://img.shields.io/badge/Windows_10_%2F_11-x64-4263eb) ![Offline](https://img.shields.io/badge/Reading-offline-26865a) ![Mozilla PDF.js](https://img.shields.io/badge/PDF_engine-PDF.js-c76318)

[简体中文](README.md) · **English** · [Installation](#install)

[Watch the one-minute demo by Gemini](media/parallel-reader-demo.mp4) · [Download for Windows](https://github.com/taijun123/parallel-reader/releases/latest)

**Parallel Reader (对读)** is a local-first Windows desktop application for reading, comparing, and annotating two PDFs side by side.

Open an original paper in the left pane and its translation (or a revised draft) in the right pane. Scroll and zoom them in sync, realign them on the fly when layouts diverge, and **link an annotation in the original text directly to its corresponding passage in the translation**. Reading, annotating, and linking passages work offline in the desktop app.

![An English paper and its Chinese translation side by side, with a pair of linked annotations in the sidebar](assets/reading-workspace.png)

## What's New

- **New App Icon & Calm Reading UI**: Replaced the app icon with the new symmetrical wing mark across the Windows binary, installer, and web UI; redesigned a compact single-row top bar and dual pane headers; added **Light / Warm Paper / Dark** themes (with an optional PDF dark invert filter) and auto-collapsing narrow-screen sidebar drawer (`<=860px`).
- **1:1 Source–Translation File Pairing & Session Restore**: Added three pairing flows—smart suggestions (`_zh` / `_cn` / `中文版` suffixes, matching arXiv IDs, and same-folder EN+ZH pairs awaiting user confirmation), one-click **"Pair Current Two" (`关联当前两份`)** in the top bar, and manual / drag-and-drop pairing. Paired cards open both panes together, support renaming, swapping, and unbinding, and automatically remember per-pair pages, scroll offsets, zoom scales, and alignment across restarts.
- **HCI & Reader Enhancements**: Direct PDF import into the selected folder; file/folder rename, move, and non-PDF-safe delete confirmation; strict 1:1 equal-width panes; explicit **Hand Pan (`H`) vs. Text Select (`V`)** toggle; **Zoom-to-Cursor (`Ctrl+Wheel` & trackpad pinch)** with matching relative-coordinate anchoring across synced panes, relative-ratio zoom sync, and keyboard shortcuts (`Ctrl+±`, `Ctrl+0`); in-app **PDF Search (`Ctrl+F`)** with pane scope and match highlights; built-in **Chapter Outline / TOC drawer** per pane; password dialog for encrypted PDFs; global `Ctrl+Z` mark undo; and filtered Markdown export.
- **Windows Port-Conflict Fix**: Switched the embedded local server ports out of Windows' dynamic/Hyper-V excluded range (`49152–65535`) to `41373–41377` with automatic `PORT=0` fallback and clearer startup diagnostics.

## Page 6 in the original, page 9 in the translation

When reading a paper alongside its translation, page numbers and paragraph layouts rarely match 1:1. Days later, when you review your highlights, it is tedious to hunt down where the matching sentence was in the other file.

To link those two passages:

1. Suppose you underline *working memory* on **page 6** of the original PDF and want to remember how the translator rendered it on **page 9** of the translated PDF.
2. Click the underline, choose **关联另一栏标注 (Link mark in the other pane)**, and highlight or select the translated phrase in the other pane.
3. Next time you click that linked entry in the **批注 (Annotations)** sidebar, **the left pane jumps to page 6 and the right pane simultaneously jumps to page 9**. (Clicking a normal, unlinked annotation moves only its own pane so you never lose your place in the other document.)

![The highlight editor with a note and the option to link a mark in the other pane](assets/link-annotation.png)

## Key Features

- **1:1 Source–Translation Pairing & Session Memory**
  - Auto-suggest matching original/translated pairs in the same folder (`_zh`, `_cn`, arXiv IDs, or bilingual pairs) for explicit one-click confirmation, pair the two currently open files from the top bar, or pair manually / via drag-and-drop.
  - Click any paired card to load both panes and restore page numbers, scroll offsets, zoom scales, and sync alignment.
- **Strict 1:1 Dual-Pane Sync, Search, Outline & Themes**
  - Toggle **scroll sync** and **relative-ratio zoom sync** (`25%`–`400%` or Fit Width) independently; switch between **By Page Position** and **By Document Progress**; click **Align Current Position (`对齐当前位置`)** to lock in a custom offset; hold `Alt` to scroll or zoom one pane temporarily.
  - Separate **Hand Pan (`H`)** and **Text Select (`V`)** modes, **In-Document Search (`Ctrl+F`)**, per-pane **Chapter Outline / TOC drawer**, **Light / Warm Paper / Dark** themes (plus optional dark-mode PDF inversion), and **Focus Reading Mode (`F11` / `Ctrl+Shift+F`, `Esc` to exit)**.
- **Rich Annotations & Cross-Pane Linking**
  - Highlight text, underline passages, attach text notes, draw **rectangle region marks** over figures or scanned pages, bookmark pages, switch colors in the mark editor, and use global `Ctrl+Z` undo.
  - Link a mark in one pane with its counterpart in the other; linked pairs are grouped into paired cards in the sidebar so one click jumps both panes together.
  - Filter annotations by document, color, or mark type and export filtered Markdown or an annotated PDF copy.
- **Local-First Library & Encrypted PDFs**
  - Import PDFs directly into the selected folder (up to 500 MiB per file), create nested folders, rename or move items, and safely delete library copies with protection against folders containing non-PDF files.
  - Annotations (`marks`), source–translation pairs (`pairs`), and session state (`app_state`) are stored locally in `.parallel-reader.sqlite` with SHA-256 document identity and backward compatibility.
  - Open and annotate password-protected PDFs through the built-in password prompt.

![The local library with folder controls and buttons to open a document in either pane](assets/document-library.png)

- **Structured Exports**
  - **Markdown Export**: Keeps linked original excerpts, translated excerpts, and personal notes grouped together, strictly respecting active sidebar filters.
  - **Annotated PDF Copy**: Save an annotated copy of either PDF without altering the original file. For encrypted PDFs, Markdown is the available annotation export format.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl` + wheel / trackpad pinch | Zoom centered at cursor position (mirrors the same relative viewport point across synced panes) |
| `Ctrl` + `+` `-` / `Ctrl+0` | Step zoom active/synced panes / Fit page to current pane width |
| `Ctrl+F` | Open in-document PDF search |
| `H` / `V` | Switch between Hand Pan mode and Text Select mode |
| Hold `Alt` + scroll / zoom | Temporarily adjust only the active pane while sync is enabled |
| `←` `→` / `PgUp` `PgDn` | Previous / next page in the active pane |
| `Ctrl+B` | Collapse or expand the document library sidebar |
| `Ctrl+Z` | Undo the last annotation action |
| `F11` / `Ctrl+Shift+F` | Toggle Focus Reading Mode (`Esc` also exits) |

<a id="install"></a>

## Install on Windows

The x64 installers target **Windows 10 22H2** and **Windows 11** on Intel or AMD processors. Both installers bundle the required Node.js runtime. Installation has been verified on Windows 11 x64. Installation on a clean Windows 10 system without WebView2 has not yet been tested. The application interface is in Simplified Chinese.

Both 1.0.2 installers passed download, installation, launch and uninstall checks on a separate Windows Server 2022 x64 runner. The offline installer also upgraded WebView2 from 131 to 157. [View the installer test run](https://github.com/taijun123/parallel-reader/actions/runs/44234910145).

| Installer | When to use it | Size |
| :--- | :--- | ---: |
| **`ParallelReader-Offline-Setup-x64.exe`** | **For a new PC or offline environments.** Includes Microsoft's official WebView2 Evergreen x64 offline installer and installs it automatically if needed | ~253 MB |
| **`ParallelReader-Setup-x64.exe`** | **Lightweight installer** for PCs that already have a recent Microsoft Edge WebView2 Runtime installed | ~37 MB |

After installation, launch **对读 PDF 阅读器** from the Start menu, create or select a folder in the library, import your PDFs, and click **左栏** (Left Pane) and **右栏** (Right Pane) to start reading side by side.

## Back Up Your Library

Close the application and copy the entire library folder. It contains both your PDF files and the `.parallel-reader.sqlite` database that stores all annotations, bookmarks, and cross-document links.

## Run from source

From the project root with Node.js 24 installed:

```powershell
npm ci
npm run dev
```

Stop the development server with `Ctrl+C` before building and running the browser tests. The default test configuration uses a local Chrome installation.

```powershell
npm run build
npm test
```

After building, double-click `start.cmd` to run the local reader at `http://127.0.0.1:4173`.

## Built With & Acknowledgments

- [Mozilla PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) for PDF rendering
- [pdf-lib](https://pdf-lib.js.org/) (MIT) for standalone annotated PDF export
- Microsoft Edge WebView2 & Node.js for the local desktop runtime
- See `THIRD_PARTY_NOTICES.txt` for full third-party license details.
