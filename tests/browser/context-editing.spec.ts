import { test, expect, type Locator, type Page } from '@playwright/test';

const paragraph = (side: string, n: number) => `${side}_${n}: ` + 'Keep the current reading position while editing the original note. '.repeat(12);
const note = [
  '# Earlier chapter', '',
  ...Array.from({ length: 24 }, (_, n) => paragraph('BEFORE', n) + '\n'),
  '# Focus heading', '', '$$E=mc^2\\tag{focus}$$', '',
  ...Array.from({ length: 40 }, (_, n) => paragraph('AFTER', n) + '\n'),
  '# Distant chapter', '', 'DISTANT_TEXT', '', 'END_OF_NOTE'
].join('\n');

async function prepare(page: Page, mode: 'formula' | 'heading' | 'remote' = 'formula') {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(({ note, mode }) => {
    const { cm, replace, addFile } = window.lab;
    if (mode === 'remote') {
      addFile('Destination.md', note);
      addFile('Unrelated.md', '# Unrelated\n\nSeparate note');
      replace(0, cm.state.doc.length, 'Read @{Destination}{focus}.\n\nOrigin text.');
    } else replace(0, cm.state.doc.length, `${mode === 'heading' ? 'Read [[#Focus heading]].' : 'Read @{focus}.'}\n\n${note}`);
    cm.dispatch({ selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0;
  }, { note, mode });
  if (mode === 'heading') await page.locator('.cm-hmd-internal-link').filter({ hasText: 'Focus heading' }).first().hover();
  else await page.getByRole('button', { name: '（式 focus）', exact: true }).hover();
  const card = page.locator('.reflo-preview'), reader = card.locator('.reflo-preview-context');
  await expect(card.locator('.reflo-preview-body')).not.toBeEmpty();
  await card.getByRole('button', { name: '固定此预览，留在旁边对照', exact: true }).click();
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect(reader).toBeVisible();
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  return { card, reader };
}

async function settle(reader: Locator) {
  // The plugin coalesces source edits for 90 ms before updating visible cards.
  await reader.page().waitForTimeout(140);
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
  await reader.evaluate(el => new Promise<void>(resolve => {
    let scroll = el.scrollTop, height = el.scrollHeight, stable = 0;
    const sample = () => {
      if (scroll === el.scrollTop && height === el.scrollHeight && el.getAttribute('aria-busy') !== 'true') stable++;
      else stable = 0;
      scroll = el.scrollTop; height = el.scrollHeight;
      if (stable === 6) resolve(); else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
}

async function reach(reader: Locator, text: string) {
  for (let i = 0; i < 40 && !(await reader.textContent())?.includes(text); i++) {
    await expect(reader).not.toHaveAttribute('aria-busy', 'true');
    const before = Number(await reader.getAttribute('data-context-to'));
    await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => Number(await reader.getAttribute('data-context-to'))).toBeGreaterThan(before);
  }
  await expect(reader).toContainText(text);
  await reader.evaluate((el, text) => {
    const paragraph = [...el.querySelectorAll('p')].find(p => p.textContent?.startsWith(text))!;
    el.scrollTop += paragraph.getBoundingClientRect().top - el.getBoundingClientRect().top - 45;
  }, text);
  await settle(reader);
}

async function remember(reader: Locator, prefix = 'AFTER_12:') {
  await reader.evaluate((el, prefix) => {
    const block = [...el.querySelectorAll('p')].find(p => p.textContent?.startsWith(prefix))!;
    const card = el.closest('.reflo-preview')!;
    window.lab.editSnapshot = {
      target: card.querySelector('.reflo-preview-body'), block,
      pages: [...el.querySelectorAll('.reflo-context-page')],
      y: block.getBoundingClientRect().top, cardRect: card.getBoundingClientRect().toJSON(),
      from: Number((el as HTMLElement).dataset.contextFrom),
    };
  }, prefix);
}

async function expectStable(reader: Locator, keepTarget = true, keepPages = true) {
  const state = await reader.evaluate(el => {
    const saved = window.lab.editSnapshot, card = el.closest('.reflo-preview')!;
    return {
      sameTarget: card.querySelector('.reflo-preview-body') === saved.target,
      pagesConnected: saved.pages.every((page: HTMLElement) => page.isConnected),
      blockConnected: saved.block.isConnected,
      dy: saved.block.getBoundingClientRect().top - saved.y,
      box: card.getBoundingClientRect().toJSON(), before: saved.cardRect,
    };
  });
  if (keepTarget) expect(state.sameTarget).toBe(true);
  if (keepPages) expect(state.pagesConnected).toBe(true);
  expect(state.blockConnected).toBe(true);
  expect(Math.abs(state.dy)).toBeLessThan(2);
  for (const key of ['x', 'y', 'width', 'height']) expect(Math.abs(state.box[key] - state.before[key])).toBeLessThan(2);
}

test('formula context keeps a distant reading line and DOM through inserts and deletes before its window', async ({ page }) => {
  const { reader } = await prepare(page);
  await reach(reader, 'AFTER_12:'); await remember(reader);
  const inserted = 'New earlier paragraph.\n\n';
  await page.evaluate(inserted => window.lab.replace(0, 0, inserted), inserted);
  await expect.poll(() => reader.evaluate(el => Number((el as HTMLElement).dataset.contextFrom) - window.lab.editSnapshot.from)).toBe(inserted.length);
  await settle(reader); await expectStable(reader);
  await page.evaluate(length => window.lab.replace(0, length, ''), inserted.length);
  await expect.poll(() => reader.evaluate(el => Number((el as HTMLElement).dataset.contextFrom) - window.lab.editSnapshot.from)).toBe(0);
  await settle(reader); await expectStable(reader);
  await reach(reader, 'AFTER_24:');
  await expect(reader).toContainText('AFTER_24:');
});

test('heading context ignores distant chapter edits and shows changed nearby text on the next reading step', async ({ page }) => {
  const { reader } = await prepare(page, 'heading');
  await reach(reader, 'AFTER_12:'); await remember(reader);
  await page.evaluate(() => {
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('DISTANT_TEXT');
    window.lab.replace(at, at + 'DISTANT_TEXT'.length, 'Updated distant chapter');
  });
  await settle(reader); await expectStable(reader);
  // This newly written paragraph is farther ahead than the bounded DOM cache.
  await page.evaluate(() => {
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('AFTER_25:');
    window.lab.replace(at, at + 'AFTER_25:'.length, 'JUST_WRITTEN:');
  });
  await settle(reader); await expectStable(reader);
  await reach(reader, 'JUST_WRITTEN:');
  await expect(reader).toContainText('JUST_WRITTEN:');
});

test('editing a selected context page preserves native selection until it is released', async ({ page }) => {
  const { reader } = await prepare(page);
  await reach(reader, 'AFTER_12:'); await remember(reader);
  await reader.evaluate(() => {
    const block = window.lab.editSnapshot.block as HTMLElement;
    const range = document.createRange(); range.selectNodeContents(block);
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    window.lab.editSelection = { anchor: selection.anchorNode, focus: selection.focusNode, text: selection.toString() };
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('AFTER_12:');
    window.lab.replace(at, at + 'AFTER_12:'.length, 'UPDATED_SELECTED:');
  });
  await settle(reader);
  expect(await page.evaluate(() => {
    const selection = document.getSelection()!, saved = window.lab.editSelection;
    return selection.anchorNode === saved.anchor && selection.focusNode === saved.focus && selection.toString() === saved.text;
  })).toBe(true);
  await expect(reader).not.toContainText('UPDATED_SELECTED:');
  await expectStable(reader);
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect(reader).toContainText('UPDATED_SELECTED:');
  await expect(reader).not.toHaveAttribute('aria-busy', 'true');
});

test('remote reader ignores origin and unrelated notes, then updates destination pages in place', async ({ page }) => {
  const { reader } = await prepare(page, 'remote');
  await reach(reader, 'AFTER_12:'); await remember(reader);
  await page.evaluate(() => {
    window.lab.replace(window.lab.cm.state.doc.length, window.lab.cm.state.doc.length, '\nOrigin edit');
    window.lab.modifyFile('Unrelated.md', '# Unrelated\n\nUpdated elsewhere');
  });
  await settle(reader); await expectStable(reader);
  await page.evaluate(() => {
    const entry = window.lab.files.get('Destination.md');
    window.lab.modifyFile('Destination.md', 'Added above destination.\n\n' + entry.source);
  });
  await expect.poll(() => reader.evaluate(el => Number((el as HTMLElement).dataset.contextFrom) - window.lab.editSnapshot.from)).toBe('Added above destination.\n\n'.length);
  await settle(reader); await expectStable(reader);
  await page.evaluate(() => {
    const entry = window.lab.files.get('Destination.md');
    window.lab.modifyFile('Destination.md', entry.source.replace('AFTER_25:', 'REMOTE_UPDATE:'));
  });
  await settle(reader); await reach(reader, 'REMOTE_UPDATE:');
  await expect(reader).toContainText('REMOTE_UPDATE:');
});

test('editing the formula updates CHTML without reopening a reader scrolled away from its target', async ({ page }) => {
  const { card, reader } = await prepare(page);
  await reach(reader, 'AFTER_12:'); await remember(reader);
  await page.evaluate(() => {
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('E=mc^2');
    window.lab.replace(at, at + 'E=mc^2'.length, 'F=ma');
  });
  await settle(reader); await expectStable(reader, false);
  // The cached target can be outside the DOM; returning must reveal its new body.
  for (let step = 0; step < 30 && !(await reader.locator('.reflo-context-target').count()); step++) {
    await reader.evaluate(el => { el.scrollTop = 0; });
    await settle(reader);
  }
  await expect(reader.locator('.reflo-context-target mjx-container')).toHaveCount(1);
  expect(await card.locator('.reflo-context-target mjx-container').evaluate(el => window.lab.mathText(el).normalize('NFKC'))).toContain('F=ma');
  await expect(card.getByRole('button', { name: '收起上下文', exact: true })).toBeVisible();
  await card.getByRole('button', { name: '收起上下文', exact: true }).click();
  await card.getByRole('button', { name: '展开上下文', exact: true }).click();
  await expect(reader.locator('.reflo-context-target mjx-container')).toHaveCount(1);
  expect(await card.locator('.reflo-context-target mjx-container').evaluate(el => window.lab.mathText(el).normalize('NFKC'))).toContain('F=ma');
});

test('selected target math is kept copyable until selection clears and deleting it leaves a useful missing-target preview', async ({ page }) => {
  const { card, reader } = await prepare(page);
  await reader.evaluate(el => {
    const math = el.querySelector('.reflo-context-target mjx-container')!;
    const selection = document.getSelection()!, range = document.createRange();
    range.selectNode(math); selection.removeAllRanges(); selection.addRange(range);
    window.lab.selectedMath = { math, anchor: selection.anchorNode, offset: selection.anchorOffset };
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('E=mc^2');
    window.lab.replace(at, at + 'E=mc^2'.length, 'F=ma');
  });
  await settle(reader);
  expect(await page.evaluate(() => {
    const s = window.lab.selectedMath, selection = document.getSelection()!;
    return s.math.isConnected && selection.anchorNode === s.anchor && selection.anchorOffset === s.offset
      && window.lab.mathText(s.math).normalize('NFKC').includes('E=mc');
  })).toBe(true);
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect.poll(() => reader.locator('.reflo-context-target mjx-container').evaluate(el => window.lab.mathText(el).normalize('NFKC'))).toContain('F=ma');
  await expect(card.getByRole('button', { name: '收起上下文', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('$$F=ma');
    const end = source.indexOf('$$', at + 2) + 2;
    window.lab.replace(at, end, 'Deleted target');
  });
  await expect(card).toContainText('未找到这个编号');
  await expect(reader).toBeHidden();
  await expect(reader.locator('.reflo-context-page')).toHaveCount(0);
});

test('stale asynchronous context refresh cannot overwrite a newer edit or outlive close', async ({ page }) => {
  const { card, reader } = await prepare(page);
  await reach(reader, 'AFTER_12:');
  await page.evaluate(() => {
    const original = window.lab.MarkdownRenderer.render;
    window.lab.contextEditHold = { held: false, clean: 0, late: 0 };
    window.lab.MarkdownRenderer.render = async function (...args: any[]) {
      const control = window.lab.contextEditHold;
      if (args[2].classList.contains('reflo-context-page') && String(args[1]).includes('FIRST_EDIT:') && !control.held) {
        control.held = true; control.el = args[2];
        args[4].register(() => control.clean++);
        await new Promise<void>(resolve => { control.resume = resolve; });
        args[4].register(() => control.late++);
      }
      return original.apply(this, args);
    };
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('AFTER_12:');
    window.lab.replace(at, at + 'AFTER_12:'.length, 'FIRST_EDIT:');
  });
  await expect.poll(() => page.evaluate(() => window.lab.contextEditHold.held)).toBe(true);
  await page.evaluate(() => {
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('FIRST_EDIT:');
    window.lab.replace(at, at + 'FIRST_EDIT:'.length, 'LATEST_EDIT:');
  });
  await page.waitForTimeout(140);
  await page.evaluate(() => window.lab.contextEditHold.resume());
  await expect(reader).toContainText('LATEST_EDIT:');
  await expect(reader).not.toContainText('FIRST_EDIT:');
  expect(await page.evaluate(() => {
    const h = window.lab.contextEditHold; return { clean: h.clean, late: h.late, connected: h.el.isConnected };
  })).toEqual({ clean: 1, late: 1, connected: false });
  await page.evaluate(() => {
    window.lab.contextEditHold = { held: false, clean: 0, late: 0 };
    const source = window.lab.cm.state.doc.toString(), at = source.indexOf('LATEST_EDIT:');
    window.lab.replace(at, at + 'LATEST_EDIT:'.length, 'FIRST_EDIT:');
  });
  await expect.poll(() => page.evaluate(() => window.lab.contextEditHold.held)).toBe(true);
  await card.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(page.locator('.reflo-preview, .reflo-context-page')).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.contextEditHold.clean)).toBe(1);
  await page.evaluate(() => window.lab.contextEditHold.resume());
  await expect.poll(() => page.evaluate(() => window.lab.contextEditHold.late)).toBe(1);
  await expect(page.locator('.reflo-preview, .reflo-context-page')).toHaveCount(0);
});
