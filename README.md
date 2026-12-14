# Reference Buoys

**English** · [简体中文](README.zh-CN.md)

**Follow the derivation without losing your place.**

> Use (1.13a) and (1.13b) to eliminate *v*.

Both equations are three pages back.

With Reference Buoys for Obsidian, hover over either number to see the equation. Pin both next to the line you’re reading. Need to check an assumption? Expand the preview and scroll back through the derivation while your note stays put.

If you jump to the source, a *buoy* marks the line you left. Follow another reference and you’ll have two buoys. Click either one to return to that line and clear just that marker.

Want to come back to two different steps tomorrow? Run **Buoy bookmark** at each one. A small colored bookmark follows each passage along the left edge. Tap a bookmark to expand it, then tap again to jump back. Each device keeps its own bookmarks.

[Install](#install) · [Full guide](GUIDE.md) · [GitHub releases](https://github.com/Changeuu/ReferenceBuoys/releases)

## Try it in Live Preview

Already use `[[#Heading]]` or `[[Note#Heading]]`? Hover over one with the cursor outside the link. You can read the section without changing your notes.

For equations, keep your LaTeX tags. Paste this into a new note and move the cursor to a blank line.

```markdown
$$
p = mv \tag{1.13a}
$$

$$
K = \frac{1}{2}mv^2 \tag{1.13b}
$$

Eliminating $v$ from @{1.13a} and @{1.13b} gives $K = p^2/(2m)$.
```

Hover over the first reference in the last sentence and pin the preview. Now hover over the second. You can see both equations and the step that connects them.

## Write once, read both ways

- **Check a step.** When a derivation has several numbered lines, the preview highlights the one you cited. Expand the context to read what comes before and after.
- **Trace a derivation.** Hover over a reference inside a desktop preview to open another preview alongside it. Keep following links this way, or click to stay in the same window and use Back to retrace your steps.
- **Continue in the note.** Scroll through a section or its surrounding context, then click Jump to open the passage in the middle of the preview.
- **Find where it’s used.** Click a rendered equation number or a target label to see its citations. Each card shows the section heading and highlights the citation alongside the typeset math. Pick a sentence to read it in context.
- **See the connections.** Open the reference graph and use **Graph scope** to pick the folders for a course. Zoom into a note and drag a section or an equation to see which other steps it connects to.
- **Review a rename.** Edit a heading or label and move the cursor away. If any references need updating, compare the proposed changes and choose which ones to apply.
- **Reuse a passage.** Select text in a desktop preview and copy it. The original LaTeX and reference markup come with it.

## Reference syntax

You choose the labels. Numbers, suffixes and names such as `1.13b` and `1.1.Gauss` are all valid.

| Content | At the source | In your text |
| --- | --- | --- |
| Equation | `\tag{1.13a}` inside display math | `@{1.13a}` |
| Figure | `@#fig{2}` below the image | `@fig{2}` |
| Table | `@#tab{2}` below the table | `@tab{2}` |
| Definition | `@#def{2}` below the block | `@def{2}` |
| Theorem | `@#thm{2}` below the block | `@thm{2}` |
| Other material | `@#add{2}` below the block | `@add{2}` |
| Section | An existing Markdown heading | `[[#Energy]]` |

Put each `@#` marker on its own line. A figure and an equation can share a number.

**Which note does it point to?** `@{2.13}` always means this note. To cite an equation in `Chapter 2.md` in the same folder, write `@{Chapter 2}{2.13}`. The same rule works for figures, tables and other numbered material. Section links such as `[[Mechanics#Energy]]` use Obsidian’s normal note lookup.

## Install

Requires Obsidian 1.8.0 or later. Designed for Live Preview on Windows. Android support is experimental.

1. Open [Reference Buoys 2.0.7](https://github.com/Changeuu/ReferenceBuoys/releases/tag/2.0.7) and download the three plugin files under **Assets**. To build from source, run `npm ci` and `npm run build`.
2. Copy `main.js`, `manifest.json` and `styles.css` directly into `.obsidian/plugins/reference-buoys/` in your vault. When upgrading, disable the plugin first and keep your existing `data.json`.
3. Enable **Reference Buoys** under **Settings → Community plugins**. Restart Obsidian if the plugin isn’t listed yet.
4. Choose **Follow Obsidian**, **English** or **简体中文** under **Reference Buoys → Language**. Your Markdown stays the same.

On Android, tap a reference to preview it. On tablets, the optional pen mode lets you preview with the pen and jump with a finger.

For an English walkthrough, copy both notes from [examples/Reference graph](examples/Reference%20graph) into the same folder in your vault. Start with `Bound charge.md` and follow the [graph guide](GUIDE.md#reference-graph).

[Full guide](GUIDE.md) · [Report a problem](https://github.com/Changeuu/ReferenceBuoys/issues) · [MIT license](https://github.com/Changeuu/ReferenceBuoys/blob/main/LICENSE) · Changeuu
