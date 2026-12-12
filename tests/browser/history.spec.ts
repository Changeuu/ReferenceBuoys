import { test, expect, type Page } from '@playwright/test';

async function seed(page: Page, mobile = false) {
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    const { cm, replace, addFile, plugin } = window.lab;
    plugin.settings.hoverDelay = 30;
    addFile('Book/Second.md', '# Polarization\n\nApply @{2.13} using @def{2.1} or [[Vectors#Divergence|the theorem]].\n\n'
      + '## Equations\n\nFrom @def{2.1} by differentiation.\n\n$$R=2\\tag{2.13}$$\n\n'
      + 'Polarization is the dipole moment density.\n@#def{2.1}\n\n'
      + 'Literal @' + '{2.1} is unrelated to the definition.\n\n$$K=2\\tag{2.1}$$\n');
    addFile('Book/Vectors.md', '# Divergence\n\nDivergence in the right folder. [[Second#Polarization|Back to source]]');
    addFile('Vectors.md', '# Divergence\n\nWRONG FOLDER');
    replace(0, cm.state.doc.length, '# Origin\n\nRead [[Book/Second#Polarization|this section]].\n\n$$X=0\\tag{2.13}$$');
    cm.dispatch({ selection: { anchor: 0 } });
  });
}

test('one window follows local and cross-note citations relative to the displayed note and branches on explicit clicks', async ({ page }) => {
  await seed(page);
  await page.locator('#editor .cm-hmd-internal-link').first().hover();
  const card = page.locator('.reflo-preview'), title = card.locator('.reflo-preview-identity strong');
  const eq = card.locator('.reflo-preview-link').filter({ hasText: '2.13' });
  await eq.hover();
  await expect(title).toHaveText('Polarization');
  await eq.click();
  await expect(title).toHaveText('式 2.13');
  await expect(card.locator('mjx-assistive-mml')).toContainText('R');
  await expect(card.locator('mjx-assistive-mml')).not.toContainText('X');
  await card.locator('.reflo-history-back').click();
  await expect(title).toHaveText('Polarization');
  await card.locator('.reflo-history-forward').click();
  await expect(title).toHaveText('式 2.13');
  await card.locator('.reflo-context-toggle').click();
  const context = card.locator('.reflo-preview-context');
  await expect(context).toBeVisible();
  await context.locator('.reflo-preview-link').filter({ hasText: '定义' }).first().click();
  await expect(title).toHaveText('定义 2.1');
  await expect(card).toContainText('dipole moment');
  await card.locator('.reflo-history-back').click();
  await expect(context).toBeVisible();
  await card.locator('.reflo-history-back').click();
  await card.getByText('the theorem', { exact: true }).click();
  await expect(card).toContainText('right folder');
  await expect(card.locator('.reflo-history-forward')).toBeDisabled();
  await card.getByText('Back to source', { exact: true }).click();
  await expect(title).toHaveText('Polarization');
  await expect(card).toHaveCount(1);
  expect(await page.evaluate(() => [window.lab.leaves.length, window.lab.plugin.returnPoints().length, window.lab.cm.state.selection.main.head])).toEqual([1, 0, 0]);
});

test('an inaccessible nested note leaves navigation available and can be retried', async ({ page }) => {
  await seed(page);
  await page.locator('#editor .cm-hmd-internal-link').first().hover();
  const card = page.locator('.reflo-preview');
  await expect(card.getByText('the theorem', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const { plugin } = window.lab;
    const read = plugin.getIndex.bind(plugin);
    plugin.getIndex = async (path: string) => {
      if (path === 'Book/Vectors.md' && !window.lab.retry) throw new Error('Not yet available');
      return read(path);
    };
  });
  await card.getByText('the theorem', { exact: true }).click();
  await expect(card).toContainText('暂时无法读取目标笔记');
  await card.locator('.reflo-history-back').click();
  await expect(card).toContainText('Apply');
  await page.evaluate(() => { window.lab.retry = true; });
  await card.locator('.reflo-history-forward').click();
  await expect(card).toContainText('right folder');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('a context bookmark restores a distant paragraph after the original target has been paged out', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    const { cm, replace } = window.lab;
    replace(0, cm.state.doc.length, '# Chapter\n\n@{A}\n\n$$A=1\\tag{A}$$\n\n'
      + Array.from({ length: 66 }, (_, i) => 'Paragraph ' + i + '. ' + 'Long explanation. '.repeat(13)).join('\n\n')
      + '\n\nFinal reference @{B}\n\n$$B=2\\tag{B}$$\n\n' + 'End matter.\n\n'.repeat(20));
    cm.dispatch({ selection: { anchor: 0 } });
  });
  await page.locator('#editor .reflo-reference').first().hover();
  const card = page.locator('.reflo-preview'), context = card.locator('.reflo-preview-context');
  await card.getByRole('button', { name: '固定此预览，留在旁边对照' }).click();
  await card.locator('.reflo-context-toggle').click();
  const link = context.locator('.reflo-preview-link').filter({ hasText: '式 B' });
  for (let i = 0; i < 24 && !await link.count(); i++) {
    await expect(context).toHaveAttribute('aria-busy', 'false');
    const to = await context.getAttribute('data-context-to');
    await context.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(context).not.toHaveAttribute('data-context-to', to!);
  }
  await link.scrollIntoViewIfNeeded();
  await expect(context).toHaveAttribute('aria-busy', 'false');
  const y = () => link.evaluate(el => el.getBoundingClientRect().top - el.closest('.reflo-preview-context')!.getBoundingClientRect().top);
  const before = await y();
  await link.click();
  await expect(card.locator('.reflo-preview-identity strong')).toHaveText('式 B');
  await card.locator('.reflo-history-back').click();
  await expect(link).toBeVisible();
  await expect(context).toHaveAttribute('aria-busy', 'false');
  expect(Math.abs(await y() - before)).toBeLessThan(3);
  expect(await context.locator('.reflo-context-page').count()).toBeLessThanOrEqual(7);
});

test('reverse lookup from the source caption opens a passage and restores the list, ignoring other kinds', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.lab.openFile('Book/Second.md'));
  await page.locator('#editor .reflo-caption-label').click();
  const card = page.locator('.reflo-preview'), rows = card.locator('.reflo-formula-mention');
  await expect(rows).toHaveCount(2);
  await rows.last().click();
  await expect(card.locator('.reflo-preview-identity strong')).toHaveText('引用原句');
  await expect(card.locator('.reflo-context-target')).toContainText('by differentiation');
  await card.locator('.reflo-history-back').click();
  await expect(rows).toHaveCount(2);
  await card.getByRole('button', { name: '返回预览' }).click();
  await expect(card).toContainText('dipole moment');
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
});

test('a rendered MathJax tag, not the equation body, offers its own reverse lookup', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const { view, renderMath, finishRenderMath, openFile } = window.lab;
    await openFile('Book/Second.md');
    const el = view.contentEl.createDiv({ cls: 'test-reading markdown-preview-view' });
    el.style.position = 'fixed'; el.style.inset = '0 0 auto 0';
    el.appendChild(renderMath('R=2\\tag{2.13}', true));
    await finishRenderMath();
  });
  await page.locator('.test-reading mjx-labels mjx-mtd, .test-reading .mjx-label mjx-mtd').first().click();
  await expect(page.locator('.reflo-formula-mention')).toHaveCount(1);
  await expect(page.locator('.reflo-formula-mention')).toContainText('Apply');
});

test.describe('mobile preview history', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('tapping a preview label and returning stays inside one mobile panel', async ({ page }) => {
    await seed(page, true);
    await page.locator('#editor .cm-hmd-internal-link').first().tap();
    const card = page.locator('.reflo-mobile-preview');
    await card.locator('.reflo-preview-link').filter({ hasText: '定义' }).first().tap();
    await expect(card.locator('.reflo-preview-identity strong')).toHaveText('定义 2.1');
    await card.locator('.reflo-history-back').tap();
    await expect(card.locator('.reflo-preview-identity strong')).toHaveText('Polarization');
    await expect(card).toHaveCount(1);
    expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  });
});
