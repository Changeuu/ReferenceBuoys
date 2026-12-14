# Reference Buoys guide

**English** · [简体中文](GUIDE.zh-CN.md) · [Quick start](README.md)

**Read math-heavy notes without losing your place.**

Reference Buoys makes it easier to write and read reference-heavy notes in Obsidian. Use simple labels like `@{1.13a}` to reference formulas, figures, tables, and other content in your current note. To reference another note in the same folder, name it explicitly: `@{Chapter 2}{2.1}`. On desktop, hover to preview and pin multiple previews for comparison. On Android, tap to preview and scroll the note to dismiss the panel. Jump to the source and return using stacked markers.

Existing heading links such as `[[#Energy]]` and `[[Mechanics#Energy]]` also support previews and return markers across notes.

Built for **Live Preview**, with manual numbering and support for sublabels such as `1.13a` and `1.13b`.

**Version 2.0.7 · Windows + Android (experimental) · Obsidian 1.8.0 or later**

## Installation

Download `main.js`, `manifest.json` and `styles.css` under **Assets** on the [GitHub release page](https://github.com/Changeuu/ReferenceBuoys/releases/latest).

1. Create a folder called `reference-buoys` under `.obsidian/plugins/` in your vault.
2. Copy `main.js`, `manifest.json` and `styles.css` directly into that folder.

   ```text
   Your vault/
   └─ .obsidian/
      └─ plugins/
         └─ reference-buoys/
            ├─ main.js
            ├─ manifest.json
            └─ styles.css
   ```

3. In Obsidian, open **Settings → Community plugins** and enable **Reference Buoys**. Restart Obsidian if the plugin does not appear yet.
4. To try the examples, copy the repository’s [examples](examples) folder into your vault and switch to **Live Preview**. Start with `Reference graph/Bound charge.md` for the English walkthrough or `引用浮标体验.md` for the Chinese introduction.

**When upgrading**, disable the plugin, replace just those three files, then enable it again. Keep your existing `data.json` to preserve settings.

## Language

In **Settings → Reference Buoys → Language**, choose **Follow Obsidian**, **English** or **简体中文**. The default follows Obsidian when the app exposes its language. Earlier versions without that API default to Chinese. The plugin uses English for other app languages. If command names or an open preview still use the old language, reopen the preview or reload the plugin.

Only the displayed text changes. For example, `@{2.13}` appears as (Eq. 2.13) in English and （式 2.13） in Chinese. File names, note content, author-assigned labels and conversion templates stay intact. The sections below include Chinese control names to help you recognize them in either interface.

## Reading inside a preview

1. Hover over an equation reference and choose **Expand context**. Click another numbered reference or section link in that passage to read it in the same window.
2. Use **Back** and **Forward** to revisit those steps. Each window has its own history and remembers where you were reading. Close the window to discard that history.
3. The preview resolves local labels in the note it is showing. From **Polarized sphere**, follow the reference to equation 2.13 in **Bound charge**, then follow 2.12. Both equations belong to **Bound charge**.

On desktop, pause over a numbered reference or section link inside a preview for about 650 ms to open a second window alongside it. You can repeat this at any depth. Move the pointer into the new window to keep the previous ones open. Pin a window to keep it independently. Esc closes one layer at a time. If you increased the usual hover delay, each inner preview waits at least 300 ms longer than the first. Mobile keeps the existing tap navigation.

**Jump** goes to the original equation, heading or other target until you scroll vertically. After you scroll through a section or its expanded context, Jump takes you to the passage nearest the middle of the preview. On desktop, hold Shift while clicking Jump to go to the original target instead. A cross-note jump still opens a new tab and leaves a return buoy in the original note.

For a reverse lookup, click the equation number beside the rendered formula or the rendered label below a figure, table, definition, theorem or other marked block. You can also choose **Citations** in its preview. Each card shows the nearest preceding heading at the top right, or **# Body** before the first heading. Equations are typeset, and the exact citation is highlighted even when the same label occurs twice in one sentence. Choose a result to read it in the window. Use the arrow beside it to jump to the original passage and leave a buoy. Window history never adds buoys to your note.

## Reference graph

Open a note and use the graph icon in the ribbon or **Open reference graph in sidebar**. For a larger view, choose **Open reference graph in new tab**. The **×** (**Close graph**) at the right end of the graph toolbar closes only that graph. Other tabs and sidebar panels stay open.

### Focus on one course

Suppose you keep your lectures in `Physics/Electrodynamics` and your problem sets in `Physics/Electrodynamics exercises`.

1. Click the folder icon at the top of the graph to open **Graph scope**.
2. Under **Selected folders only**, search for both folders and check each one. Clear **Include subfolders** to use only notes directly inside those folders.
3. Choose **Apply**. The sidebar and the graph tab remember the same selection. Opening a note for a different course leaves the graph focused on the selected folders.

The graph skips targets outside the selected folders. Links to those targets stay out of **Needs review**. Within the chosen folders, the graph hides notes that have no connections or issues to review. If a folder temporarily disappears during sync, the list marks it **Unavailable** and keeps it selected.

To clear the folder selection, choose **Current note** or **Same folder** in **Graph scope**. The sidebar defaults to the active note. A new graph tab starts with the notes in the same folder, excluding subfolders. Both modes also include direct targets.

### Follow a derivation

Each large circle represents one note. Select it to zoom in. Rings mark sections and solid dots mark numbered material. A line starts in the section containing a reference and points to the cited target. If a sentence cites two equations, they share a source section. This alone does not imply that one equation follows from the other.

Drag a note circle or zoom in and drag an individual node. The lines follow as you move, and the nodes spring back gently when you let go. Drag empty space to pan and use the mouse wheel to zoom. The graph respects your system’s reduced motion setting.

Open the example note `Reference graph/Bound charge.md`, choose **Graph scope → Same folder** and search for `2.13`. Pick the equation and select **Incoming** to see where the derivation in **Polarized sphere** uses it. **Open passage** takes you to a citing sentence. Pick a section and use **Outgoing** to see what it cites. Use **Preview** to read a section or equation on the map, or **Open source** to go to the note.

If the map looks crowded, reduce **Display options → Link density**. Open **Needs review** to check unresolved or ambiguous links. **Partial** means some notes still need checking. A target in one of those notes may still exist. Folder coverage does not change how bare labels resolve or add suggestions from other notes.

## Reviewing renames

Edit a plain heading, an equation tag or a target label in the editor, then move the cursor outside the name. The plugin waits for the edit and input method to settle. For headings, it only offers a review if it finds links to update. Choose **Review** to compare the proposed changes. Keep only the checkboxes you want, then choose **Update selected**. **Dismiss** leaves the references unchanged.

- A duplicate name can bring up **Compare**. Check the original passages and choose the new label yourself.
- Review preserves link aliases and file paths. Numbered references are checked in this note and explicit references from the same folder. For headings, the candidate list uses Obsidian’s link metadata and open notes.
- The review covers only references that can be matched safely. File renames, ambiguous moves and complex heading edits can require manual corrections. If a file changes during review, check for skipped updates and review that file again. Changes across several files are applied individually.

## Reference syntax

| Content | Label at the source | Reference in your text |
| --- | --- | --- |
| Formula | `\tag{1.13a}` inside display math | `@{1.13a}` |
| Figure | `@#fig{1.3}` below the image | `@fig{1.3}` |
| Table | `@#tab{1.3}` below the table | `@tab{1.3}` |
| Other content | `@#add{A.1}` below the content block | `@add{A.1}` |
| Definition | `@#def{1.1.1}` below the content block | `@def{1.1.1}` |
| Theorem | `@#thm{1.1.1}` below the content block | `@thm{1.1.1}` |

Formula, figure, table, and general-content labels are independent: each type can use the same number.

## Numbered references across chapter notes

**One pair of braces means the current note only.** `@{2.1}` and `@fig{2.1}` never fall back to another note, even if the label is missing locally. Their autocomplete suggestions also come only from the current note.

To reference another note directly in the same folder, use **two pairs of braces**: the first names the note, and the second contains the label. For example, if `Chapter 2.md` contains `\tag{2.1}`, write `@{Chapter 2}{2.1}` in `Chapter 3.md`.

| Content | Explicit cross-note reference |
| --- | --- |
| Formula | `@{Chapter 2}{2.1}` |
| Figure | `@fig{Chapter 2}{2.3}` |
| Table | `@tab{Chapter 2}{2.3}` |
| Other content | `@add{Chapter 2}{A.1}` |
| Definition | `@def{Chapter 2}{2.1}` |
| Theorem | `@thm{Chapter 2}{2.1}` |

- Enter the note's file name, either without the `.md` suffix or with its actual suffix: `@{Chapter 2}{2.1}` and `@{Chapter 2.md}{2.1}` both work for `Chapter 2.md`. Lookup is limited to that named Markdown note in the **immediate folder**; no child folders, parent folders or vault-wide numbered-label search.
- Explicit references do **not** show cross-note autocomplete candidates or formula thumbnails while you type. Finish the token, then hover on desktop or tap on mobile to preview it.
- A missing note or label stays unresolved; the plugin does not substitute a matching number from another note or create a new file.
- Two notes can use the same number: `@{Chapter 1}{A.1}` and `@{Chapter 2}{A.1}` identify their targets separately. Duplicate targets inside the selected note still require a choice.
- Previews retain full formula groups, context and images resolved relative to the target note. Source markers such as `\tag{2.1}` and `@#fig{2.3}` remain unchanged.
- A jump to another note opens a **new tab**. Returning activates the original tab and restores its reading position; only the used return marker is removed.

**Upgrading from 0.1.12 or 0.1.13:** Those versions could resolve a plain `@{2.1}` from a neighboring note automatically. Replace each intentional cross-note reference with `@{Chapter 2}{2.1}` (or the corresponding typed form). Local references need no change. The plugin does not rewrite your notes automatically. If you rename the target note, update its name in explicit reference tokens too.

Copy the example folder intact and open `同文件夹引用/第三章.md` to try local and explicit cross-note references, repeated numbers across notes, and stacked returns. Native heading links such as `[[Chapter 2#Energy]]` use their own syntax and keep their existing behavior.

## Heading links across notes

Keep your existing Obsidian wikilinks:

```markdown
[[#Energy]]
[[Mechanics#Energy]]
[[Mechanics#Energy|energy discussion]]
```

In **Live Preview** and **Reading view**, hover to preview a section, or click to jump and leave a return marker. On mobile, tap to preview, then use **跳转** (Jump) in the panel. The compact preview includes the full heading section and its subsections, ending before the next heading at the same or a higher level. Long sections scroll inside the preview; images and embedded content resolve relative to the target note.

For either `[[#Heading]]` or `[[Note#Heading]]`, click **展开上下文** (Expand context; **上下文** on mobile). **The heading is only the starting position:** scroll upward to the beginning of the note or downward to its end, reading across all section boundaries. Cross-note context comes from the note containing that heading, and its relative images and embeds use that note's path. **收起上下文** (Collapse context) restores the full-section compact preview. The **默认展开上下文** (Expand context by default) setting also applies to heading links.

Cross-note jumps open the destination heading in a **new tab**, keeping the original note, cursor and reading position. This also applies to the preview's jump button. Same-note links stay in the current tab. Returning through a marker activates the original tab; destination tabs remain open.

Use one `#` between the note name and heading, regardless of heading level. For example, `[[Atomic Physics#Zeeman effect]]` can refer to a `### Zeeman effect` heading. No conversion or extra marker is needed. Keep the caret outside the link when hovering or clicking; placing it inside the link edits its source.

- Existing link text, aliases, and Markdown remain unchanged. No conversion or additional labels are needed.
- The default-on **章节链接预览与返回** (Heading link previews and returns) switch controls this feature separately.
- Ordinary clicks use the plugin. Ctrl/Meta/Shift/Alt clicks and middle-clicks retain Obsidian's behavior, without adding a plugin return marker. Move the caret into a link to edit its source.
- Missing notes or headings show a message without creating a file or a return marker. Duplicate heading names follow Obsidian's heading resolution rules.
- Return markers stay available across notes, so A → B → C can be followed by returns to B and A. You can also select an older marker directly; only the marker used is removed.
- Returns prefer the original pane. If that pane was closed, an available pane is used. Cross-note markers show `↩` and the source note name on desktop; mobile keeps a small `↩` tag.
- This feature handles heading wikilinks in the note body. Plain `[[Note]]` links, `[[#^block]]` links, embeds, and Source mode keep their existing behavior. Unlike numbered references, heading links can explicitly name a note outside the current folder.

Try `章节引用体验.md` and its two companion notes from the example folder. If another plugin also handles heading hovers, this switch lets you choose which preview to use.

### Built-in Outline previews on desktop

Open Obsidian's built-in **Outline** pane. Hover a heading row to reveal a small dot at its right edge. Pause on the dot or click it to preview that section. With the keyboard, Tab to the dot and press Enter or Space. The existing heading-link previews setting also controls the dots.

Moving across heading text or scrolling the Outline does not open previews. The dot is a separate preview control, so clicking the heading text keeps Obsidian's normal navigation.

These previews share the existing section preview: pin a window, expand the context to read above or below the heading, or select text and press Ctrl+C (Cmd+C on macOS) to copy prose with its formulas and numbered references. Previews remain read-only.

## Formula references

Use the labels you assign yourself:

```markdown
$$
p = mv \tag{1.13a}
$$

$$
E_k = \frac12 mv^2 \tag{1.13b}
$$

Substitute @{1.13a} into @{1.13b}.
```

References render as `（式 1.13a）` and `（式 1.13b）`, where `式` means “equation.” Labels such as `1.13a`, `1.13b`, and `A.1` are matched in full and are case-sensitive.

- **You control the numbering.** Reference Buoys reads the label you write in `\tag{1.13a}`.
- If a formula block contains multiple `\tag` commands, the preview highlights the referenced row, including when unnumbered lines separate the tags.
- Long `align` / `align*` chains (five or more rows) open as a focused excerpt: the original first row preserves the left-hand expression, followed by the referenced row and its preceding unnumbered steps. Omitted lines are marked explicitly. Trailing continuation lines are retained for the last tag.
- Expand context to read the complete derivation and surrounding text. Collapse context to return to the excerpt. Short groups, independent equations and structures that cannot be shortened safely stay complete. Nested `cases` or `aligned` content is kept intact. Try `多编号递等式体验.md` in the example folder.
- Formulas use Obsidian's MathJax renderer and must use LaTeX syntax supported by MathJax.
- If you change a label, [review the affected references](#reviewing-renames). Unresolved references have a dashed underline.

Click the dot beside a numbered formula in a preview to copy a reference for the active note, such as `@{1.13b}` or `@{Chapter 2}{1.13b}`. Numbered references across notes work within the same folder. Selecting text and pressing Ctrl+C still copies the underlying LaTeX.

Choose **Citations** (引用处) in a numbered preview to see the passages that cite it. The list starts with the target note and, when applicable, the note that opened the preview. Choose **Same folder** (同文件夹) to include explicit citations in sibling notes. Open a result in the preview or use its arrow to jump to the passage and leave a return buoy.

## Figures and tables

**A `#` marks a label definition; without it, the token is a reference.**

`fig` is short for “figure,” and `tab` is short for “table.” Their rendered labels are `（图 1.3）` and `（表 1.3）`.

```markdown
![[diagram.png]]

@#fig{1.3} Optional figure caption.

See @fig{1.3}.
```

Standard Markdown images such as `![Pendulum at maximum displacement](assets/pendulum.png)` also work.

```markdown
| Quantity | Unit |
| --- | --- |
| Mass | kg |
| Speed | m/s |

@#tab{1.3} Optional table caption.

Substitute the values from @tab{1.3} into @{1.13a}.
```

**Place the label on its own line immediately after the complete image or table.** Blank lines are allowed, but unrelated text must not appear between the content and its label. Images should occupy their own paragraph, and tables should use standard Markdown table syntax. Sublabels such as `@fig{1.3b}` also work.

## Other content

Use `add` (short for “addons”) to reference other content. It renders as `（附 1.3）`, where `附` denotes supplementary content. These labels are independent of formula, figure, and table labels and support sublabels such as `1.13a`.

```markdown
This approximation applies when $v \ll c$.

@#add{1.3} Conditions of use

Before applying the result, see @add{1.3}.
```

Place the label on its own line below the content. It refers to the immediately preceding complete block: a paragraph, image, table, contiguous list, blockquote, fenced code block, or display math block. Blank lines inside code and math blocks are preserved.

To preview several paragraphs together, wrap them in a blockquote or Callout:

```markdown
> [!note] Conditions of use
> First paragraph.
>
> Second paragraph.

@#add{A.1}

See @add{A.1}.
```

Keep the `>` on blank lines within the blockquote. One label covers the entire block; individual paragraphs do not need separate labels.

## Definitions and theorems

Use `def` for definitions and `thm` for theorems. They render as “（定义 1.1.1）” and “（定理 1.1.1）”, with independent numbering and the same previews, jumps, and return markers as other references.

For one paragraph, place the marker on a separate line below it:

```markdown
**定义 1.1.1** The complete definition goes here.

@#def{1.1.1}

Apply @def{1.1.1} to this case.
```

An ordinary line break continues the paragraph; a blank line separates paragraphs. For multiple paragraphs, formulas, or lists, enclose the complete content in one callout:

```markdown
> [!theorem] 定理 1.1.1
> Under these assumptions,
>
> $$
> a^2+b^2=c^2
> $$
>
> the conclusion follows.

@#thm{1.1.1}
```

### Mark a selection as a target

1. Select the full definition or theorem, from the beginning of its first line to the end of its last line, including its Markdown formatting. In Live Preview, reveal the source or switch to Source mode if selecting rendered blocks is difficult.
2. Run **将选中内容设为引用目标** (Mark selected content as a reference target) from the command palette or context menu.
3. Check the type, suggested label, full preview, and expandable Markdown output. The label is suggested from an initial heading such as `**定义 1.1.1**` and stays editable.
4. Click **确认标记** (Confirm). A single content block gets a marker; multiple blocks are grouped in a callout. Existing complete callouts are preserved. Press Ctrl+Z to undo the whole operation.

**Suggested desktop shortcut: Alt+D.** In Obsidian → Settings → Hotkeys, find this command and assign it if it is free; choose another combination if Obsidian reports a conflict. The plugin does not reserve this shortcut. Plain Alt and Alt-drag do not invoke whole-content target creation. Ctrl+Alt-drag only converts a short label below an existing content block, as described below. Mobile users can run the whole-content command from their toolbar.

The command does not infer where a definition ends or scan the whole note: your selection sets its boundaries. Partial lines, incomplete formula/code blocks, already marked targets, and duplicate labels of the same type are rejected. Cancel leaves the note unchanged; a confirmation cannot overwrite a note or selection changed while the dialog was open.

Short citations such as `定义 1.1.4` and `定理 1.13a` still use **转换选中的引用**. Common Chinese and English presets are included, and custom templates and template generation support both types. Try `定义与定理体验.md` in the examples folder.

## Buoy bookmarks

Scroll the passage you want to remember to the middle of the screen. Tap the bookmark icon with a plus sign in the ribbon, or run **Buoy bookmark**. You can add this command to the mobile toolbar. Each use adds a new bookmark and assigns it a color.

The margin stays clear until you add a bookmark. A small notched ribbon follows the marked line along the left edge. When the line scrolls out of view, the bookmark stays at the top or bottom of the pane. It follows the text again as soon as the line comes back into view.

| Action | Result |
| --- | --- |
| Tap a bookmark once | Expand it while keeping the note in place |
| Tap it again | Jump to the marked passage and keep the bookmark |
| Drag an expanded bookmark to another line | Release to snap it back to the left edge and save just that bookmark's new position |
| Press and hold an expanded bookmark | Delete it |
| Tap the note or press Esc | Collapse the bookmark |

Turn off **Show buoy bookmarks** to hide the ribbons. All three bookmark commands remain available. If a note has several bookmarks, **Go to buoy bookmark** and **Remove buoy bookmark** let you choose one.

Live Preview uses a nonblank line near the middle of the screen. Reading view uses the visible passage when available and falls back to Obsidian's scroll position. Browsing other sections and following references leave your saved positions intact. Each device keeps its own bookmarks, including those saved in 2.0.3.

If you add a few pages on your computer, your phone tries to find the passage by matching fingerprints of the line, nearby lines and the section heading. If the passage changed, disappeared or has several possible matches, a notice tells you the location is approximate. A temporarily empty note during sync keeps its bookmarks.

Obsidian stores note paths, positions and fingerprints locally on this device for this vault. The plugin leaves your note text and `data.json` untouched when saving a bookmark. Clearing local app data removes bookmarks. Bookmarks follow file and folder renames reported by Obsidian. An external sync that replaces a file under a different name may break the connection.

## Android (experimental)

Android uses the same three files and reference syntax. Copy the files into `.obsidian/plugins/reference-buoys/` in your Android vault, then enable the plugin in **Settings → Community plugins**.

| Default touch controls | Result |
| --- | --- |
| Tap a reference | Open a single preview panel near the bottom of the screen |
| Swipe inside the preview | Pan across a wide equation or scroll through the context while keeping your place in the note |
| Tap **放大预览** (Enlarge preview) or swipe up on the title bar | Expand the panel for a longer derivation or section |
| Tap **还原大小** (Restore size) or swipe down on the enlarged title bar | Return to the usual panel size |
| Press and drag the size icon in the upper right | Drag right to widen this preview or up to make it taller. Other previews keep their own size |
| Swipe down on the title bar at the usual size | Close the preview |
| Scroll the note, tap outside the panel, or tap × in the upper right | Close the preview. Tap the reference again to reopen it |
| Tap **跳转** (Jump) in the preview | Jump to the target or, after scrolling, the passage in view. Leave a return marker |
| Tap a return marker | Return to that reading position and remove only that marker |
| Long-press a return marker | Open its removal menu |

Return markers show only a direction and a sequence number, such as `↑ 1` or `↓ 2`. Markers above your current reading position sit at the top right; those below it sit at the bottom right. Multiple markers remain available in scrollable stacks, without text excerpts.

In the default touch mode, opening another reference replaces the current preview. The panel widens to fit long equations when space allows and adjusts when you rotate the screen.

**Tablet pen input.** Enable **手写笔阅读模式** (Pen reading mode) in the plugin settings. Tap an equation number with the pen tip to open a preview at the bottom and keep your reading position. Tap the reference with a finger to jump and leave a return marker. The same gestures work with other numbered references and supported heading links.

To compare two formulas, drag the first preview by its **title bar** with the pen or your finger to pin it. Drag the size icon to adjust its width and height. Scroll the note to the next reference and tap its number with the pen. The pinned window stays in place while the second preview opens at the bottom. Tap × on each pinned window to close it. Pen reading mode requires the device to distinguish the pen tip from a finger. If both are reported as touch, turn the mode off to use tap-to-preview.

When you select text in the editor, a small toolbar offers **转换引用** (Convert reference) and **设为目标** (Mark target). Conversion only runs when tapped. Marking a definition or theorem still opens a preview for confirmation. Each edit can be undone in one step, and conversion does not explicitly focus the editor. The toolbar disappears when there is no selection. Its × hides it for the current selection; disable **选中文字时显示引用工具** in plugin settings to turn it off entirely. Existing commands remain available in Obsidian's mobile toolbar.

Mobile uses the same local mixed-label autocomplete, repeated `{n}` / `{*}` templates and template generator as desktop. Number and template fields disable automatic capitalization and correction. Long formula previews show the referenced steps. Expand context to read the full group. Explicit numbered references such as `@{Chapter 2}{2.1}` and cross-note heading links both preview on tap and open a new tab when you jump, with a return marker.

Android support has passed browser tests with touch input and phone-sized viewports. **Testing in Obsidian on a physical Android device is still needed.** See `手机端体验.md` in the examples folder for a short walkthrough.

## Reading and navigation on desktop

| Action | Result |
| --- | --- |
| Hover over a reference | Preview appears after about 320 ms; no Ctrl key needed |
| Move the pointer into the preview | Keep it open to scroll through content or read captions |
| Click the pin | Keep the preview open alongside other pinned previews |
| Drag the preview's title bar | Pin and move the window |
| Drag a pinned window's bottom-right corner | Resize it |
| Click **展开上下文** (Expand context) | Read from the target in a taller preview. Use the wheel, drag the scrollbar, or drag the blank page margins vertically to keep reading |
| Left-drag across preview text | Select across lines and paragraphs, then press Ctrl+C (Cmd+C on macOS) to copy text, formulas, and numbered references for pasting into a note. The preview remains read-only |
| Hover over a reference inside a preview | Open another preview alongside it after a longer pause |
| Click a reference inside a preview | Follow it in the same window |
| Click a reference in the note | Jump to the target and leave a return marker |
| Click Jump in the preview | Go to the passage in view after scrolling. Shift-click to go to the original target |
| Click a return marker | Restore your reading position and cursor, then remove that marker |
| Click × beside a marker | Dismiss that marker |
| Click **返回** (Return) | Collapse or expand the marker list |
| Press Esc | Close the innermost preview first, or a pinned preview when keyboard focus is inside it |

Select a passage and press Ctrl+C or Cmd+C to copy the visible prose with its LaTeX formulas, including the original `$` or `$$` delimiters and any `\tag{...}`. Numbered references preserve their source syntax, including the destination in cross-note references such as `@fig{Chapter 2}{2.3}`. You can paste the result back into Obsidian. The preview stays read-only.

To copy just one formula, click it in the preview and press Ctrl+C or Cmd+C. A focused step in a multi-tag derivation copies its entire original equation group so it can render on its own.

Each return marker shows a short excerpt from where you left. An arrow indicates whether that location is above or below your current position. Hover over a marker for its section and a longer excerpt. New markers appear at the top, and you can return to any of them.

### Editing with return markers

- Inserting or deleting text in the same Live Preview editor moves return positions along with the edits.
- If the original text is deleted, its marker is marked as unavailable and lets you return to a nearby position.
- All note panes share the current session's return markers, including departures in other notes. The “clear this note” command clears markers whose departure was in the active note.
- **Return markers and preview windows are temporary.** They are cleared when Obsidian exits or the plugin is disabled or reloaded. Your buoy bookmarks stay saved.
- Duplicate labels produce a list of possible targets so you can choose the intended one.

## Writing and converting references

### Convert an existing reference as you read

On desktop, in Live Preview or Source mode, hold **Alt**, drag to select one complete reference such as `Eq. (1.13a)`, and release the mouse while still holding Alt. The selection becomes `@{1.13a}`. Releasing Alt early, pressing Esc, or leaving the application cancels the conversion.

You can also select normally and run **转换选中的引用** (Convert selected reference) from the command palette or the right-click menu. Find this command under **Settings → Hotkeys** to assign your own shortcut or mouse macro. It has no default hotkey.

| Selected text | Result |
| --- | --- |
| `式1.13a`, `式(1.13a)`, `（式1.13a）` | `@{1.13a}` |
| `Eq. (1.13a)`, `(1.13a)` | `@{1.13a}` |
| `图1.3`, `Fig. 1.3` | `@fig{1.3}` |
| `表1.3`, `Table 1.3` | `@tab{1.3}` |
| `附A.1` | `@add{A.1}` |
| `定义 1.1.4`, `Definition 1.1.4` | `@def{1.1.4}` |
| `定理 1.13a`, `Thm. (1.13a)` | `@thm{1.13a}` |

- **Select one complete reference, including its own brackets.** Whole sentences, multiple references, multiple lines, and multiple selections are not batch-converted.
- Each conversion is a separate undo step. Press **Ctrl+Z** to restore the original text.
- Code, display formulas, partial selections inside math, and existing plugin reference tokens are left unchanged. A complete inline math span containing only the reference label can be converted with an explicit matching template.
- Conversion changes only the reference text. The target formula still needs its `\tag{label}`; other targets need the corresponding label markers.
- In **选中转换** (Selection conversion) settings, you can change the reference modifier from Alt to Ctrl. Disabling drag conversion turns off both reference dragging and Ctrl+Alt target dragging; the command and context menu remain available.

#### Convert a caption label directly into a target

Hold **Ctrl+Alt**, drag over just the label at the start of a caption below its content, then release the mouse while holding both keys. For example:

```text
Before: Fig. 1.3 Direction of the field
After:  @#fig{1.3} Direction of the field
```

The image must be immediately above this caption. The remaining caption text is preserved. This uses the active conversion templates: table, addon, definition and theorem labels become `@#tab{}`, `@#add{}`, `@#def{}` and `@#thm{}` below their corresponding content blocks. If the result would not attach to a valid block, the original text stays unchanged and a message explains the placement needed.

Formula targets still use `\tag{label}` inside the formula; Ctrl+Alt-drag does not create an `@#{}` marker. To mark a whole multi-paragraph definition or theorem, use the selection-and-confirmation command above.

Releasing either Ctrl or Alt early, pressing Esc, or leaving the application cancels target conversion. Ctrl+Z undoes it in one step. Normal **Alt-drag still creates a reference**, such as `@fig{1.3}`.

#### Configure templates for a book

1. Open the plugin's **选中转换** (Selection conversion) settings. Create a template group and name it after the book.
2. Click **添加模板** (Add template), choose the content type, and enter a template such as `Equation [{n}]`. The `{n}` placeholder represents the label.
3. Paste an example such as `Equation ［2.13b］` into **试配一段引用** (Test a reference) and check that it produces `@{2.13b}`.
4. Return to your note and convert references with Alt-drag or your shortcut. The active group is saved and can be used across notes for the same book; switch groups manually when changing books.

Templates are plain text, not regular expressions. Half-width and full-width round or square brackets are interchangeable, and spaces around the label are handled. Labels retain their case. Disable **包含常用预设** (Include common presets) if a group should use only its custom templates. If several templates give different valid results, a chooser appears; dismiss it to leave the text unchanged.

- `{n}` extracts a label. Use it more than once when the same label appears repeatedly; every occurrence must agree exactly.
- `{*}` matches and ignores variable text, including empty text. Every template still needs at least one `{n}`. Put fixed text or brackets around `{n}` to make extraction unambiguous.
- A mismatch or ambiguous extraction shows an explanation and leaves the selection unchanged. `1-1-4` and `1.1.4` are different labels.

For example, this custom template converts a wiki-link reference:

```text
Original: 公式 [[#^eq-1-1-4|(1.1.4)]]
Template: 公式 [[#^eq-{*}|({n})]]
Result:   @{1.1.4}
```

If both parts use `1.1.4`, use `公式 [[#^eq-{n}|({n})]]` to check that they agree.

To create a template from an example, expand **从示例生成模板** (Generate from example). Paste the original reference, enter its actual label, select the content type, then click **生成模板**. You can edit the suggestion and see the conversion result before clicking **添加到当前模板组** (Add to current group). A single example cannot reveal every variable part, so check the suggestion against a second reference. Generation runs locally and does not scan or change your note.

If a book typesets reference numbers with inline math, include the dollar signs in your template:

```text
Original: （$2.1.1$）
Template: （${n}$）
Result:   @{2.1.1}
```

Select the **whole citation**, including both brackets and the complete `$...$` span. Full-width and half-width brackets both work. Every selected inline math span must contain only the same label extracted by the template; formulas such as `$x+1$`, `$$...$$` blocks, and selections of only the digits inside math remain protected. The plugin does not automatically strip dollar signs or scan the note.

Try `选中转换练习.md` in the examples folder to practice conversion.

### Enter references directly

A useful mouse macro is: **type `@{}` → press Left Arrow**. Then enter the label. Autocomplete suggests references **only in the current note**, with formula previews and section names. Missing local labels do not trigger a search in other notes. Enter an explicit token such as `@{Chapter 2}{2.1}` to reference another note; explicit tokens have no cross-note autocomplete or thumbnails while typing.

Labels can mix numbers, dots and letters: typing `@{1.}` also finds `1.1.b`, `1.1.52c` and `1.1.Gauss`. Exact label and prefix matches appear before matches in formula content, with natural numeric ordering. All matches remain available by scrolling. Search ignores case, while choosing a candidate preserves its original label and case. Formula thumbnails load as candidates become visible.

For figures, tables, and other content, use `@fig{}`, `@tab{}`, or `@add{}` followed by Left Arrow. Suggestions are filtered by type. Label definitions use `@#fig{}`, `@#tab{}`, and `@#add{}`.

To edit a rendered reference:

- Move the cursor into it with the arrow keys to reveal its source.
- Hold Shift and click it.
- Right-click it and choose **编辑引用** (Edit reference).

Available commands:

| Chinese command | English command |
| --- | --- |
| 插入引用 @{} | Insert reference @{} |
| 插入图片编号标记 | Insert figure label |
| 插入表格编号标记 | Insert table label |
| 插入通用附注编号标记 | Insert note label |
| 插入定义编号标记 | Insert definition label |
| 插入定理编号标记 | Insert theorem label |
| 将选中内容设为引用目标 | Mark selection as a reference target |
| 转换选中的引用 | Convert selected reference |
| 返回上一个浮标 | Return to previous buoy |
| 清除此篇笔记的返回浮标 | Clear return buoys in this note |
| 浮标书签 | Buoy bookmark |
| 回到浮标书签 | Go to buoy bookmark |
| 移除浮标书签 | Remove buoy bookmark |
| 打开引用图谱侧栏 | Open reference graph in sidebar |
| 在新标签页打开引用图谱 | Open reference graph in new tab |

Assign shortcuts to these commands in Obsidian's hotkey settings. The plugin does not reserve default hotkeys.

## Settings

Adjust whether context is expanded by default, autocomplete, and conversion template groups. Desktop settings also include the hover delay, preview width, return-marker placement, and conversion modifiers. Colors follow your Obsidian theme.

**正文长公式横向滚动** (Horizontal scrolling for body formulas) is an independent switch, **enabled by default**. In Live Preview and Reading view, a display formula that exceeds its note pane's current width gets horizontal scrolling. Desktop formulas show a draggable scrollbar when they overflow, including after a split pane is narrowed. Formulas retain their font size. Inline formulas and plugin previews keep their existing behavior. Turning the switch off restores the original body-formula styling.

## Scope and testing

This build targets **Windows desktop and Android (experimental), especially Live Preview**. Plain numbered references and autocomplete are local to the current note. Explicit two-brace references can name a Markdown note directly in the same folder. Heading wikilinks can name notes elsewhere in the vault and remain independent of numbered-reference syntax. Automatic numbering is not supported. iOS has not been tested.

Automated tests cover parsing, context extraction, position tracking, heading section boundaries, cross-note return stacks, selected-reference conversion, template generation, definition/theorem target creation, formula overflow, multi-tag row highlighting, focused equation previews, CodeMirror widgets, and browser interactions. Browser tests use a simplified Obsidian API with real CodeMirror and MathJax. Earlier versions have been tried in Obsidian on Windows. Version 2.0.7 still needs hands-on testing in Obsidian on Windows and Android.

Suggested checks when trying the plugin:

1. Preview formulas, figures, and tables in the example note.
2. Pin two previews and move them around.
3. Make two consecutive jumps, then use each return marker.
4. Leave a marker, insert text near the top of the note, and return.
5. Try a formula block with multiple sublabels, change a label, and create a duplicate.
6. Run **Buoy bookmark** in two places. Expand one bookmark and drag it to another line. Scroll away and reload the plugin. Check that the return markers are gone and that both bookmarks take you to their saved positions.

To [report an issue](https://github.com/Changeuu/ReferenceBuoys/issues), include your Obsidian version, theme, a minimal example note, and the steps that trigger the problem. Use sample content that you are comfortable sharing.

## Changelog

### 2.0.7

- Renaming a heading now prompts you to review changes only when a link needs updating.
- Check the Obsidian version before using newer APIs for language detection, bookmark storage and settings.
- GitHub releases now include just the three plugin files. The [example notes](examples) are available in the repository.

### 2.0.6

- On mobile and desktop, bookmarks now use native scrolling to follow the text and stick to the top or bottom edge. They realign when the layout changes. Saved bookmarks and gestures stay the same.

### 2.0.5

- Close an individual graph with the × in the upper right.
- Search and select multiple folders in **Graph scope**. Choose whether to include subfolders. The sidebar and graph tab share that selection.
- Drag notes and individual nodes. They ease back into place when released. Animations respect the system’s reduced motion setting.

### 2.0.4

- Save multiple colored bookmarks per note. The left margin stays clear until you add one. Existing bookmarks carry over.
- Bookmarks follow the text and stay at the top or bottom when out of view. Tap to expand, then tap again to jump, drag to move or hold to delete.

### 2.0.3

- Save one reading bookmark per note on each device. Update it manually and resume at the same passage after edits.
- Skip redundant checks of existing references when scrolling the note.

### 2.0.2

- Follow references across nested desktop previews, with a longer hover delay for inner windows.
- Jump to the passage you scrolled to on desktop and mobile. Shift-click Jump on desktop to return to the original target.

### 2.0.1

- Back and Forward reuse up to four recently viewed pages per desktop preview and two on mobile. Older or edited pages reload from the note.
- Citation cards show section headings, typeset math and highlight the matching reference. Very large equations are omitted from excerpts. Open the passage for the complete text.

### 2.0.0

- Explore [the reference graph](#reference-graph) and inspect the sections behind each connection.
- Follow [references and citations in one window](#reading-inside-a-preview) and retrace your steps.
- [Review renames](#reviewing-renames) or compare duplicate labels. Choose the [interface language](#language) independently of note syntax.

### 1.0.2 (included in 2.0.0)

- Mobile previews widen for long equations and have larger close buttons. Tap the size icon to enlarge or restore the preview, or drag it to fine-tune the width and height.
- Scrolling the note closes the temporary preview. Windows pinned by dragging in pen reading mode stay open for comparison.

### 1.0.1

- Find plugin options in Obsidian's settings search on 1.13 and later. Earlier versions use the same controls in the plugin settings tab.
- Keep valid conversion templates and restore defaults for damaged settings when loading saved data.

### 1.0.0

- Copy local or qualified references from formula tags and follow citations back to the passages that use them.
- Expand context to see the full equation group. Keep your place in the preview while editing the note.

### 0.1.20

- Add a small, muted preview dot to the right of each heading in the built-in desktop Outline. Pause over the dot, click it, or activate it with the keyboard to preview the section without adding a heading link.
- Keep heading navigation and Outline scrolling unchanged. Outline previews share the existing read-only copying, pinning, and expanded context features.

### 0.1.19

- Preserve formulas and numbered-reference syntax when copying a mixed selection from a desktop preview with Ctrl+C or Cmd+C. Formulas are copied as complete LaTeX units with their delimiters and tags; explicit cross-note references retain their original target note names.
- Keep ordinary text copying and read-only previews. Copying does not reconstruct every Markdown formatting detail.

### 0.1.18

- Select displayed text in desktop previews with an ordinary left-drag, including across lines and paragraphs, then copy it with Ctrl+C or Cmd+C. Previews remain read-only.
- Keep context scrolling available through the wheel, scrollbar, and blank page margins; title-bar dragging still pins and moves the window.

### 0.1.17

- Fix context scrolling getting stuck at the loaded edge when the content is only slightly taller than the preview window.
- Clarify that a linked heading is the starting position for expanded context: the entire target note remains readable, from beginning to end.

### 0.1.16

- Add continuous context reading to `[[#Heading]]` and `[[Note#Heading]]` previews: start at the linked heading and scroll above or below it in the target note.
- Keep the compact preview's full section and subsections, and apply the existing default-context setting to heading previews.

### 0.1.15

- Expand a numbered reference to read continuously from the target, including across headings. The preview renders nearby blocks on demand and releases distant ones as you scroll. Collapse the context to return to the compact preview.

### 0.1.14

- Keep plain numbered references and autocomplete strictly within the current note; remove automatic same-folder fallback.
- Add explicit same-folder references such as `@{Chapter 2}{2.1}` and `@fig{Chapter 2}{2.3}`, with previews, new-tab jumps and return markers.
- Keep external candidates and formula thumbnails out of typing suggestions for explicit references.
- Update settings guidance and chapter examples, including migration from the automatic lookup used in 0.1.12–0.1.13. Native heading links retain their existing syntax.

### 0.1.13

- Added optional pen reading mode. Tap with the pen to preview, tap with a finger to jump, and drag previews aside to compare several formulas.

### 0.1.12

- Convert caption labels directly to target markers with Ctrl+Alt-drag, using the current templates and preserving caption text. Ordinary Alt-drag still converts references.
- Validate that a generated target marker attaches to compatible content; retain the original selection for unsupported formulas or misplaced captions.
- Preview and jump to numbered targets in neighboring Markdown notes when no local target exists. Limit lookup to the immediate folder.
- Show source note names for duplicate targets and autocomplete suggestions; open cross-note targets in new tabs and keep return markers on desktop and mobile.
- Add a three-chapter example for same-folder references.

### 0.1.11

- Add a compact, optional mobile selection toolbar for reference conversion and definition/theorem target creation.
- Enlarge long previews by swiping up on their title bar; swipe down to shrink, then minimize. Restore the previous size and scroll position.
- Improve touch controls after swipes, shorten mobile footer labels and enlarge template-setting touch targets.
- Avoid forcing editor focus after conversion and disable automatic capitalization/correction in label and template inputs.
- Extend touch tests for selection preservation, undo, settings persistence, keyboard-sized viewports and cross-note returns.

### 0.1.10

- Open cross-note heading jumps in new tabs while preserving the source tab and its reading position, including jumps from previews and mobile panels.
- Recognize heading fragments and aliases across different Live Preview link spans.
- Match Reading view links after Obsidian expands their paths, appends `.md`, or encodes their hrefs.
- Test Chinese cross-note links, heading levels 1–6, tab preservation, stacked returns and failed-open cleanup.

### 0.1.9

- Remove the 12-item autocomplete cutoff that hid later labels, including letter and named sublabels.
- Prioritize exact labels and prefixes, then sort labels naturally; preserve the chosen label's case.
- Render candidate formula thumbnails as they become visible so long result lists remain usable.
- Add regression coverage for mixed labels, more than 100 matches, completion insertion and renderer cleanup.

### 0.1.8

- Fix formula-body highlighting when MathJax combines several unnumbered lines into one label-column spacer.
- Focus long `align` chains on the referenced segment while retaining the original first row and marking omitted steps.
- Add full-group expansion and refocusing on desktop and mobile; keep unsupported structures complete.
- Add regression coverage for the reported six-row derivation, nested formulas, preview updates and mobile restoration.

### 0.1.7

- Fix selected citations such as `（$2.1.1$）` being rejected as formula content even when their custom template matches.
- Allow complete inline math labels to convert through the command or modifier-drag gesture, with one-step undo.
- Keep code, display math, partial math selections, and conflicting inline labels protected.


### 0.1.6

- Add previews and return markers to native same-note and cross-note heading wikilinks, including aliases.
- Preview complete sections and subsections using the target note's resource paths.
- Keep stacked returns visible across notes; restore the original pane, cursor, and viewport when available.
- Reuse the compact mobile preview and return tags; add an independent heading-link switch.
- Preserve native modified-click gestures and editable link source; handle missing targets without creating files.


### 0.1.5

- Added `@def{}` / `@#def{}` and `@thm{}` / `@#thm{}` with previews, navigation, autocomplete, and conversion templates.
- Added a command to preview and label selected definition or theorem content, with editable numbering and explicit confirmation.
- Group multiple selected blocks in a callout and preserve one-step undo; reject partial blocks, duplicate labels, and stale confirmations.
- Keep target creation separate from Alt-drag conversion; shortcuts remain user-assigned.
- Preserve formula references inside callouts by removing quote prefixes before MathJax rendering.

### 0.1.4

- Allow repeated `{n}` placeholders with exact agreement checks, and `{*}` for ignored text.
- Generate editable conversion templates from an example and its actual label, including wiki-link aliases.
- Explain conflicting labels and ambiguous matches without changing the selection.
- Add an independent, default-on switch for horizontal scrolling of note-body display formulas as panes resize.
- Add regression tests and practice notes for the new conversion and scrolling behavior.

### 0.1.3

- Added experimental Android support with tap-to-preview and a compact bottom panel.
- Collapse the panel into a label and restore its content and scroll position.
- Show mobile return markers as small directional labels at the top or bottom right; long-press to remove one.
- Keep each return marker until it is used or removed. Mobile navigation does not explicitly focus the editor.
- Added touch tests for scrolling, long presses, stacked returns, and viewport changes.

### 0.1.2

- Hold **Alt**, drag-select one complete reference, and release the mouse to convert it.
- Convert a normal selection using a command, custom hotkey, mouse macro, or the context menu.
- Use common presets and custom `{n}` templates, with named groups for different books and a tester in settings.
- Conversion affects only the selected reference and can be undone with one Ctrl+Z. Ordinary selection is unchanged.

### 0.1.1

- Removed decorative icons from preview titles and redundant usage hints from references and previews.
- Expanded context shows up to two complete blocks on each side, including display math and its internal blank lines.
- Added English `fig` / `tab` syntax; rendered labels remain Chinese, and the older Chinese syntax still works.
- Added `@add{label}` / `@#add{label}` for paragraphs, blockquotes, code blocks, and other content.
- Returning through a marker removes only that marker.
- Simplified the return panel to single-line excerpts, direction arrows, and individual close buttons; section details appear on hover.

## Development

Use Node.js 24. Windows is the recommended development and testing environment.

```text
npm ci
npm run build
```

After building, copy `main.js`, `manifest.json` and `styles.css` from the project root as described in [Installation](#installation).

`npm run check` runs unit tests and builds the plugin. `npm run test:ui` requires Microsoft Edge and runs the component tests in a separate headless browser. Your existing browser windows and Obsidian stay untouched.

Source layout: `src/core` handles parsing and position tracking, `src/editor.ts` handles Live Preview, and `src/ui` contains the preview windows and return markers.

See the [Git maintenance guide (Chinese)](https://github.com/Changeuu/ReferenceBuoys/blob/main/GIT_GUIDE.md) for repository and release steps. Keep both READMEs in sync when updating features or versions. Pushes to `main` run automated checks. Pushing a tag that matches the version builds and publishes the three plugin files.

## Acknowledgments

Design research included [Equation Citator](https://github.com/friedparrot/obsidian-equation-citator), [In-File Navigation History](https://github.com/beaurancourt/obsidian-in-file-nav-history), [Hover Editor](https://github.com/nothingislost/obsidian-hover-editor), and the official Obsidian API. Reference Buoys is an independent plugin and does not require those plugins to be installed.

## License

[MIT](LICENSE) · Copyright © 2026 Changeuu.
