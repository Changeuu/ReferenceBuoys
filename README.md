# Reference Buoys

**English** · [简体中文](README.zh-CN.md)

**Follow the derivation without losing your place.**

> Use (1.13a) and (1.13b) to eliminate *v*.

Both equations are three pages back.

With Reference Buoys for Obsidian, hover over either number to see the equation. Pin both next to the line you’re reading. Need to check an assumption? Expand the preview and scroll back through the derivation while your note stays put.

If you jump to the source, a *buoy* marks the line you left. Follow another reference and you’ll have two buoys. Click either one to return to that line and clear just that marker.

[Install](#install) · [Full guide](GUIDE.md) · [GitHub release 2.0.0](https://github.com/Changeuu/ReferenceBuoys/releases/tag/2.0.0)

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
- **Trace a derivation.** Click a reference inside the preview to follow it in the same window. Use Back to return to the line you were reading.
- **Find where it’s used.** Click a rendered equation number or a target label to see its citations. Pick a sentence to read it in context.
- **See the connections.** Open the reference graph from the ribbon or in a new tab. Zoom into one note to explore its sections and numbered material. The graph starts from the current note and its links, with optional same-folder coverage.
- **Review a rename.** After editing a heading or label, move the cursor away. Check the proposed changes and approve the references you want to update.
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

1. Download [reference-buoys-2.0.0.zip](https://github.com/Changeuu/ReferenceBuoys/releases/download/2.0.0/reference-buoys-2.0.0.zip) from the release assets.
2. Extract it. Copy the **reference-buoys** folder into `.obsidian/plugins/` inside your vault. The folder should contain `main.js`, `manifest.json` and `styles.css` directly.
3. Enable **Reference Buoys** under **Settings → Community plugins**. Restart Obsidian if the plugin isn’t listed yet.
4. In 2.0.0, choose **Follow Obsidian**, **English** or **简体中文** under **Reference Buoys → Language**. Your Markdown stays the same.

On Android, tap a reference to preview it. On tablets, the optional pen mode lets you preview with the pen and jump with a finger.

For an English walkthrough, copy the entire `示例笔记/Reference graph` folder from the ZIP into your vault. Start with `Bound charge.md`. For the graph commands and their scope, see the [graph guide](GUIDE.md#reference-graph).

[Full guide](GUIDE.md) · [Report a problem](https://github.com/Changeuu/ReferenceBuoys/issues) · [MIT license](https://github.com/Changeuu/ReferenceBuoys/blob/main/LICENSE) · Changeuu
