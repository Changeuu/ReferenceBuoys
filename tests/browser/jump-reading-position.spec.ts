import { expect, test, type Locator, type Page } from '@playwright/test';

const equation = '$$E=mc^2\\tag{focus}$$';
const paragraph = (side: string, number: number) =>
  side + '第' + number + '段。' + '利用边界条件消去待定系数，再将结果代回原方程。'.repeat(6);
const section = (side: string) => Array.from({ length: 45 }, (_, i) => paragraph(side, i + 1)).join('\n\n');
const note = ['# 推导', '参见 @{focus}。', section('上文'), equation, section('下文')].join('\n\n');
const remote = ['# 远端笔记', '引入', '## 讨论', section('讨论'), '## 结论', '结果'].join('\n\n');

async function seed(page: Page, mobile = false, source = note) {
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(({ source, remote }) => {
    const { cm, replace, addFile, plugin } = window.lab;
    plugin.settings.hoverDelay = 30;
    addFile('物理/第二章.md', remote);
    replace(0, cm.state.doc.length, source);
    cm.dispatch({ selection: { anchor: 0 } });
    cm.scrollDOM.scrollTop = 0;
  }, { source, remote });
}

async function openContext(page: Page, mobile = false) {
  await seed(page, mobile);
  const ref = page.locator('#editor .reflo-reference').first();
  if (mobile) await ref.tap(); else await ref.hover();
  const card = page.locator('.reflo-preview');
  await expect(card.locator('.reflo-preview-body mjx-container')).toBeVisible();
  const expand = card.getByRole('button', { name: '展开上下文', exact: true });
  if (mobile) await expand.tap(); else await expand.click();
  const reader = card.locator('.reflo-preview-context');
  await expect(reader.locator('.reflo-context-target mjx-container')).toBeVisible();
  await expect(reader).toHaveAttribute('aria-busy', 'false');
  return reader;
}

function jump(page: Page) {
  return page.locator('.reflo-preview-controls').getByRole('button', { name: /跳到/ }).click();
}

// Exercise the actual scroll container, including both ends of the sliding page
// window. Position a known paragraph at its centre without moving the document.
async function centre(viewport: Locator, text: string, direction?: 'before' | 'after') {
  const paragraph = viewport.getByText(text, { exact: true });
  if (direction) {
    const edge = direction === 'before' ? 'data-context-from' : 'data-context-to';
    for (let step = 0; step < 20 && !await paragraph.count(); step++) {
      await expect(viewport).toHaveAttribute('aria-busy', 'false');
      const boundary = await viewport.getAttribute(edge);
      await viewport.evaluate((el, before) => { el.scrollTop = before ? 0 : el.scrollHeight; }, direction === 'before');
      await expect(viewport).not.toHaveAttribute(edge, boundary!);
    }
    await expect(viewport).toHaveAttribute('aria-busy', 'false');
  }
  await paragraph.evaluate(el => {
    const view = el.closest('.reflo-preview-context, .reflo-preview-body')!;
    const p = el.getBoundingClientRect(), box = view.getBoundingClientRect();
    view.scrollTop += (p.top + p.bottom - box.top - box.bottom) / 2;
  });
  await expect.poll(() => paragraph.evaluate(el => {
    const view = el.closest('.reflo-preview-context, .reflo-preview-body')!;
    const p = el.getBoundingClientRect(), box = view.getBoundingClientRect();
    const mid = (box.top + box.bottom) / 2;
    return view.getAttribute('aria-busy') !== 'true' && p.top < mid && mid < p.bottom;
  })).toBe(true);
}

async function expectPassage(page: Page, text: string) {
  const line = page.locator('#editor .cm-line').filter({ hasText: text });
  await expect(line).toBeInViewport();
  expect(await line.evaluate((el, text) => {
    const { doc, selection } = window.lab.cm.state;
    return doc.lineAt(selection.main.head).text === text || !!el.querySelector('.reflo-jump-highlight');
  }, text)).toBe(true);
  expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(1);
}

test('opening context positions the equation automatically without changing the jump destination', async ({ page }) => {
  const reader = await openContext(page);
  expect(await reader.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await jump(page);
  await expect.poll(() => page.evaluate(() => window.lab.cm.state.selection.main.head))
    .toBe(note.indexOf(equation) + equation.length + 1);
});

for (const direction of ['before', 'after'] as const) {
  test('jump follows the centred passage ' + direction + ' the formula and the buoy restores the editor', async ({ page }) => {
    const reader = await openContext(page);
    const text = direction === 'before' ? paragraph('上文', 8) : paragraph('下文', 38);
    await centre(reader, text, direction);
    await expect(reader.locator('.reflo-context-target')).toHaveCount(0);
    expect(await page.evaluate(() => window.lab.cm.scrollDOM.scrollTop)).toBe(0);
    await jump(page);
    await expectPassage(page, text);
    await page.locator('.reflo-buoy-go:visible').click();
    await expect.poll(() => page.evaluate(() => [
      window.lab.cm.scrollDOM.scrollTop, window.lab.cm.state.selection.main.head, window.lab.plugin.returnPoints().length
    ])).toEqual([0, 0, 0]);
  });
}

test('a scrolled compact section opens the visible passage in a new tab, preserving the origin', async ({ page }) => {
  const source = '# 来源\n\n参见 [[第二章#讨论]]。';
  await seed(page, false, source);
  await page.locator('#editor .cm-hmd-internal-link').hover();
  const body = page.locator('.reflo-preview > .reflo-preview-body');
  const text = paragraph('讨论', 27);
  await centre(body, text);
  await expect(body.locator('h2')).not.toBeInViewport();
  await jump(page);
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe('物理/第二章.md');
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(2);
  expect(await page.evaluate(() => window.lab.leaves.at(-1).openState.eState.line)).toBe(remote.split('\n').indexOf(text));
  await page.locator('.reflo-buoy-go:visible').click();
  await expect.poll(() => page.evaluate(() => window.lab.app.workspace.getActiveViewOfType() === window.lab.view)).toBe(true);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(source);
});

test.describe('mobile jump', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the bottom jump button follows the visible context paragraph', async ({ page }) => {
    const reader = await openContext(page, true);
    const text = paragraph('下文', 8);
    await centre(reader, text, 'after');
    await page.locator('.reflo-mobile-jump').tap();
    await expectPassage(page, text);
  });
});

test('Shift-click keeps a direct way back to the originally referenced equation', async ({ page }) => {
  const reader = await openContext(page);
  await centre(reader, paragraph('下文', 8), 'after');
  await page.locator('.reflo-preview-controls').getByRole('button', { name: /跳到/ }).click({modifiers:['Shift']});
  await expect.poll(() => page.evaluate(() => window.lab.cm.state.selection.main.head))
    .toBe(note.indexOf(equation) + equation.length + 1);
});

test('scrolling inside a very long paragraph jumps near its visible text, even with identical paragraphs', async ({ page }) => {
  const line = '对电位移矢量做曲面积分，再根据边界条件确定待定系数。'.repeat(84);
  const source = '# 起点\n\n[[#推导]]\n\n# 推导\n\n' + line + '\n\n' + line;
  await seed(page, false, source);
  await page.locator('#editor .cm-hmd-internal-link').hover();
  const body = page.locator('.reflo-preview > .reflo-preview-body');
  await expect(body.locator('p')).toHaveCount(2);
  await body.locator('p').last().evaluate(el => el.scrollIntoView({block:'center'}));
  await jump(page);
  const middle = source.lastIndexOf(line) + line.length / 2;
  await expect.poll(() => page.evaluate(() => window.lab.cm.state.selection.main.head))
    .toBeGreaterThan(middle - 130);
  expect(await page.evaluate(() => window.lab.cm.state.selection.main.head)).toBeLessThan(middle + 130);
});

test('a different display equation in the middle of the preview stays rendered on jump', async ({page}) => {
  const math = '$$\nF=ma\\tag{visible}\n$$';
  const source = ['# 力学', '[[#证明]]', '# 证明', section('推导'), math, section('展开')].join('\n\n');
  await seed(page, false, source);
  await page.locator('#editor .cm-hmd-internal-link').hover();
  const body = page.locator('.reflo-preview > .reflo-preview-body');
  await body.locator('mjx-container').evaluate(el => el.scrollIntoView({block:'center'}));
  await jump(page);
  await expect.poll(() => page.evaluate(() => window.lab.cm.state.selection.main.head)).toBe(source.indexOf(math) + math.length + 1);
});
