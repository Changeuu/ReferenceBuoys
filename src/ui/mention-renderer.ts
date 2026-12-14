import { finishRenderMath, loadMathJax, renderMath } from 'obsidian';
import type { FormulaMention } from '../core/formula-mentions';
import { t } from '../i18n';

interface Expression { el: HTMLElement; math: string; display: boolean }

// Each card is itself a button. Format inline prose without creating nested
// controls, fetching embeds or running Markdown post-processors for each match.
function prose(parent: HTMLElement, text: string): void {
  const source = text.replace(/!?\[\[([^[\]|\n]+)(?:\|([^\]\n]*))?\]\]/g,
    (_, name: string, alias?: string) => alias || name.replace(/^#/, ''))
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1');
  let cursor = 0;
  for (const m of source.matchAll(/(\*\*|__|~~|==|\*|\x60)(.+?)\1/g)) {
    parent.append(source.slice(cursor, m.index));
    const tag = m[1] === '*' ? 'em' : m[1] === '~~' ? 'del' : m[1] === '==' ? 'mark' : m[1] === '\x60' ? 'code' : 'strong';
    parent.createEl(tag, { text: m[2] });
    cursor = m.index + m[0].length;
  }
  parent.append(source.slice(cursor));
}

/** Schedule only equations in and just beyond the visible part of the list.
 * Group the math stylesheet update and yield between expensive typesetting batches. */
export class MentionRenderer {
  private win: Window;
  private observer: IntersectionObserver;
  private pending = new Map<Element, Expression[]>();
  private queue = new Set<Element>();
  private frame?: number;
  private typesetting = false;
  private disposed = false;

  constructor(root: HTMLElement) {
    const win = root.ownerDocument.defaultView!;
    this.win = win;
    this.observer = new win.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) this.queue.add(entry.target);
        else this.queue.delete(entry.target);
      }
      this.schedule();
    }, { root, rootMargin: '100px 0px' });
  }

  render(button: HTMLElement, name: string, mention: FormulaMention): void {
    const expressions: Expression[] = [];
    const math = (parent: HTMLElement, value: string, display: boolean) => {
      const el = parent.createSpan({ cls: 'reflo-mention-math' + (display ? ' is-display' : ''), text: '…' });
      expressions.push({ el, math: value, display });
    };
    const meta = button.createSpan({ cls: 'reflo-mention-meta' });
    const location = meta.createSpan({ cls: 'reflo-formula-mention-location' });
    location.createSpan({ cls: 'reflo-mention-file', text: name });
    location.createSpan({ cls: 'reflo-mention-separator', text: ' · ' });
    const lineNumber = mention.line + 1;
    location.createSpan({ text: t(`第 ${lineNumber} 行`, `Line ${lineNumber}`) });
    const heading = meta.createSpan({ cls: 'reflo-mention-heading', text: '# ' });
    const title = mention.heading || t('正文', 'Body');
    let at = 0;
    for (const m of title.matchAll(/\$([^$\n]+)\$/g)) {
      prose(heading, title.slice(at, m.index));
      math(heading, m[1], false);
      at = m.index + m[0].length;
    }
    prose(heading, title.slice(at));
    const line = button.createSpan({ cls: 'reflo-formula-mention-excerpt' });
    for (const part of mention.parts ?? []) {
      switch (part.kind) {
        case 'text': prose(line, part.text); break;
        case 'code': line.createEl('code', { text: part.text }); break;
        case 'math': {
          // Long inline fractions become very small in narrow cards. Keep them
          // in the sentence but use full-sized numerators and denominators.
          const large = part.text.length > 48 && /\\(?:frac|int|sum|prod|lim)\b/.test(part.text);
          math(line, large ? '\\displaystyle ' + part.text : part.text, false);
          break;
        }
        case 'display': math(line, part.text, true); break;
        case 'hit': line.createEl('mark', { cls: 'reflo-mention-hit', text: part.text }); break;
        case 'reference': line.createSpan({ cls: 'reflo-mention-ref', text: part.text }); break;
      }
    }
    if (expressions.length) {
      this.pending.set(button, expressions);
      this.observer.observe(button);
    }
  }

  private schedule(): void {
    if (this.disposed || this.frame !== undefined || this.typesetting || !this.queue.size) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      void this.typeset();
    });
  }

  private async typeset(): Promise<void> {
    this.typesetting = true;
    try {
      const ready = await loadMathJax().then(() => true, () => false);
      if (this.disposed) return;
      const start = this.win.performance.now();
      for (const row of this.queue) {
        const items = this.pending.get(row);
        if (!row.isConnected || !items) { this.queue.delete(row); continue; }
        while (items.length) {
          const { el, math, display } = items.shift()!;
          try {
            const output = ready ? renderMath(math, display) : undefined;
            if (!output || output.querySelector('mjx-merror')) throw new Error('Math unavailable');
            for (const link of output.querySelectorAll('a')) link.replaceWith(...link.childNodes);
            el.replaceChildren(output);
          } catch { el.textContent = t('〔公式〕', '[Math]'); }
          if (this.win.performance.now() - start >= 9) break;
        }
        if (items.length) break;
        this.queue.delete(row);
        this.pending.delete(row);
        this.observer.unobserve(row);
        if (this.win.performance.now() - start >= 9) break;
      }
      await finishRenderMath();
    } catch {
      // A failed stylesheet update must not affect the rest of the list.
    } finally {
      this.typesetting = false;
      this.schedule();
    }
  }

  destroy(): void {
    this.disposed = true;
    this.observer.disconnect();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.pending.clear(); this.queue.clear();
  }
}
