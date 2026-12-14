import { expect, test, type Page } from '@playwright/test';
import { makeReadingAnchor } from '../../src/core/reading-anchor';

const passage = [
  '静电平衡时，导体内部的电场为零。',
  '如果内部仍有电场，自由电荷就会移动。',
  '电荷重新分布产生的场抵消了原来的场。',
  '',
  '取导体内部的任意两个点，沿内部路径积分。',
  '由于沿途电场处处为零，两点间电势差为零。',
  '所以，整个导体是一个等势体。',
  '',
  '再把目光移到导体表面。',
  '假设表面存在沿切线方向的电场分量，',
  '自由电荷就会沿着表面继续移动。',
  '这与静电平衡的条件矛盾。',
  '',
  '因此，表面附近的电场沿法线方向。',
  '',
  '如何求出紧贴表面处的电场强度？',
  '取一个很薄的圆柱形高斯面，',
  '使它的两个底面分别位于导体内外。',
  '',
  '圆柱的轴线与导体表面垂直。',
  '内侧底面处的电场为零，没有电通量。',
  '当圆柱的高度趋于零时，',
  '穿过侧面的电通量也趋于零。',
  '',
  '于是只需要考虑外侧底面的电通量。',
  '高斯面内的电荷量由面电荷密度决定。',
  '将两者代入高斯定理，就能得到所求的场强。'
];
const intro = ['# 静电场中的导体', '参见 @{1.3}。', ...Array.from({ length: 48 }, (_, i) => '例题 ' + i)];
const note = [...intro, ...passage, ...Array.from({ length: 70 }, (_, i) => '习题 ' + i), '$$E=0\\tag{1.3}$$'].join('\n');
const middle = intro.length + 13;
const markers = (page: Page) => page.locator('#editor .reflo-bookmark');
const marker = (page: Page, id = 0) => page.locator(`#editor .reflo-bookmark[data-id="${id}"]`);
const face = (page: Page, id = 0) => marker(page, id).locator('.reflo-bookmark-face');

async function open(page: Page, mobile = false) {
  // The harness fetches its note on every launch. This models a separate edit
  // arriving between sessions without transferring any device-local state.
  const file = { source: note };
  await page.route('**/examples/*.md', route => route.fulfill({ body: file.source, contentType: 'text/plain; charset=utf-8' }));
  await page.goto(mobile ? '/?mobile' : '/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await expect(markers(page)).toHaveCount(0);
  return file;
}

async function expectCentred(page: Page, line: number) {
  await expect.poll(() => page.evaluate(row => {
    const { cm } = window.lab;
    const box = cm.scrollDOM.getBoundingClientRect();
    const pos = cm.coordsAtPos(cm.state.doc.line(row + 1).from);
    return pos ? Math.abs((pos.top + pos.bottom - box.top - box.bottom) / 2) : Infinity;
  }, line)).toBeLessThan(16);
}

async function centre(page: Page, line: number) {
  await page.evaluate(row => {
    const { cm, EditorView } = window.lab;
    cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.doc.line(row + 1).from, { y: 'center' }) });
  }, line);
  await expectCentred(page, line);
}

async function markedAt(page: Page, line: number, id = 0) {
  await expect(marker(page, id)).toHaveAttribute('data-line', String(line));
  await expect(marker(page, id)).toHaveAttribute('aria-pressed', 'false');
  await expect(marker(page, id)).toHaveText('');
}

async function command(page: Page, id: string) {
  await page.evaluate(id => {
    const action = window.lab.plugin.commands.find((cmd: {id: string}) => cmd.id === id);
    if (!action?.checkCallback(true)) throw new Error('Command unavailable ' + id);
    return action.checkCallback(false);
  }, id);
}

async function add(page: Page, line: number, id = 0) {
  await centre(page, line);
  await command(page, 'save-reading-bookmark');
  await markedAt(page, line, id);
}

async function lineY(page: Page, line: number) {
  return page.evaluate(row => {
    const { cm } = window.lab;
    const pos = cm.coordsAtPos(cm.state.doc.line(row + 1).from);
    if (!pos) throw new Error('Line is not visible');
    return (pos.top + pos.bottom) / 2;
  }, line);
}

async function follows(page: Page, line: number, id = 0) {
  await expect(marker(page, id)).toHaveAttribute('data-edge', 'inline');
  await expect.poll(async () => {
    const box = (await face(page, id).boundingBox())!;
    return Math.abs(box.y + box.height / 2 - await lineY(page, line));
  }).toBeLessThan(12);
}

async function centreOfButton(page: Page, id = 0) {
  const b = (await marker(page, id).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function select(page: Page, id = 0) {
  await marker(page, id).tap();
  await expect(marker(page, id)).toHaveAttribute('aria-pressed', 'true');
}

async function touchGesture(page: Page, id: number, gesture: 'drop' | 'cancel' | 'hold', line = 0) {
  const start = await centreOfButton(page, id);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    if (gesture === 'hold') {
      await page.waitForTimeout(900);
    } else {
      const end = { x: 115, y: await lineY(page, line) };
      for (let i = 1; i <= 8; i++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
          touchPoints: [{ x: start.x + (end.x - start.x) * i / 8, y: start.y + (end.y - start.y) * i / 8 }] });
      }
    }
    await session.send('Input.dispatchTouchEvent', { type: gesture === 'cancel' ? 'touchCancel' : 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function rightEdge(page: Page, id = 0) {
  const box = (await face(page, id).boundingBox())!;
  return box.x + box.width;
}

async function colors(page: Page) {
  return markers(page).evaluateAll(markers => markers.sort((a, b) =>
    Number(a.getAttribute('data-id')) - Number(b.getAttribute('data-id'))).map(marker => {
    const face = marker.querySelector('.reflo-bookmark-face')!;
    const css = getComputedStyle(face);
    return [css.backgroundColor, css.color, css.fill].join('/');
  }));
}

test.describe('mobile reading bookmark', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('scrolling moves the flag with its live preview row before another frame, even after rotation', async ({page}) => {
    await open(page, true);
    await add(page, middle);
    for (const landscape of [false, true]) {
      if (landscape) {
        await page.setViewportSize({ width: 844, height: 390 });
        await centre(page, middle);
      }
      await follows(page, middle);
      // One synchronous task. Polling after each scroll would mask a delayed JS reposition.
      const samples = await page.evaluate(row => {
        const { cm } = window.lab;
        const scroller = cm.scrollDOM, start = scroller.scrollTop;
        const flag = document.querySelector('#editor .reflo-bookmark-face')!;
        const offset = cm.state.doc.line(row + 1).from;
        return [0, 8, 25, 58, 88, 43, -21, -69, 0].map(delta => {
          scroller.scrollTop = start + delta;
          const mark = flag.getBoundingClientRect(), line = cm.coordsAtPos(offset);
          return { moved: scroller.scrollTop - start, error: (mark.top + mark.bottom - line.top - line.bottom) / 2 };
        });
      }, middle);
      expect(Math.max(...samples.map(s => s.moved))).toBeGreaterThan(80);
      expect(Math.max(...samples.map(s => Math.abs(s.error)))).toBeLessThan(2);
    }
  });

  test('a virtualized wrapped paragraph recovers its exact visual row after a long jump and a resize', async ({page}) => {
    const file = await open(page, true);
    const paragraphs = Array.from({ length: 2500 }, (_, n) => n + ' 习题');
    const row = 1600;
    paragraphs[row] = '此处需同时考虑两个边界条件，才能确定电势分布。'.repeat(13);
    file.source = paragraphs.join('\n');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await page.evaluate(row => {
      const { cm, EditorView } = window.lab;
      const target = cm.state.doc.line(row + 1).from + 142;
      cm.dispatch({ effects: EditorView.scrollIntoView(target, { y: 'center' }) });
    }, row);
    await expect.poll(() => page.evaluate(row => {
      const { cm } = window.lab;
      const box = cm.scrollDOM.getBoundingClientRect();
      const target = cm.coordsAtPos(cm.state.doc.line(row + 1).from + 142);
      return target ? Math.abs(target.top + target.bottom - box.top - box.bottom) / 2 : Infinity;
    }, row)).toBeLessThan(25);
    await command(page, 'save-reading-bookmark');
    await markedAt(page, row);
    const ch = await page.evaluate(() => window.lab.plugin.bookmarks.list(window.lab.view)[0].ch);
    expect(ch).toBeGreaterThan(60);
    await centre(page, middle);
    await expect(marker(page)).toHaveAttribute('data-edge', 'bottom');
    await page.setViewportSize({ width: 660, height: 760 });
    await command(page, 'resume-reading-bookmark');
    await expect.poll(() => page.evaluate(({row, ch}) => {
      const { cm } = window.lab;
      const line = cm.coordsAtPos(cm.state.doc.line(row + 1).from + ch);
      const mark = document.querySelector('.reflo-bookmark')!.getBoundingClientRect();
      return line ? Math.abs(mark.top + mark.bottom - line.top - line.bottom) / 2 : Infinity;
    }, {row, ch})).toBeLessThan(2);
    // The rail must contract along with the text, even while the note is scrolled.
    const shrink = await page.evaluate(() => {
      const lab = window.lab, {cm} = lab;
      const before = cm.scrollDOM.scrollHeight;
      lab.replace(cm.state.doc.line(1700).from, cm.state.doc.length, '');
      return before;
    });
    await expect.poll(() => page.evaluate(() => window.lab.cm.scrollDOM.scrollHeight)).toBeLessThan(shrink * 0.8);
  });

  test('three flags stack in document order at either edge during a single scroll task without resizing the note', async ({page}) => {
    await open(page, true);
    await centre(page, middle);
    const viewport = page.locator('#editor .cm-scroller');
    const before = await viewport.evaluate(el => [el.scrollWidth, el.scrollHeight]);
    await add(page, middle + 4);
    await add(page, middle - 4, 1);
    await add(page, middle, 2);
    await follows(page, middle, 2);
    expect(await viewport.evaluate(el => [el.scrollWidth, el.scrollHeight])).toEqual(before);
    const stacks = await viewport.evaluate(el => {
      const flags = [1, 2, 0].map(id => document.querySelector(`#editor .reflo-bookmark[data-id="${id}"]`)!);
      const start = el.scrollTop, box = el.getBoundingClientRect();
      const result = [true, false].map(top => {
        el.scrollTop = top ? el.scrollHeight : 0;
        const [a, b, c] = flags.map(flag => flag.getBoundingClientRect());
        return { inset: top ? a.top - box.top : box.bottom - c.bottom,
          gap: Math.min(b.top - a.bottom, c.top - b.bottom), span: c.bottom - a.top };
      });
      el.scrollTop = start;
      return result;
    });
    for (const stack of stacks) {
      expect(Math.abs(stack.inset)).toBeLessThan(5);
      expect(stack.gap).toBeGreaterThanOrEqual(-1);
      expect(stack.span).toBeLessThan(120);
    }
  });

  test('an unselected flag allows a vertical finger swipe to scroll the text without moving the bookmark', async ({page}) => {
    await open(page, true);
    await add(page, middle);
    await follows(page, middle);
    const state = () => page.evaluate(() => [window.lab.cm.scrollDOM.scrollTop, JSON.stringify(localStorage)] as const);
    const [before, saved] = await state();
    const start = await centreOfButton(page);
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      for (let step = 1; step <= 7; step++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y - step * 16 }] });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
    await expect.poll(async () => (await state())[0]).toBeGreaterThan(before + 25);
    await markedAt(page, middle);
    expect((await state())[1]).toBe(saved);
  });

  test('no idle control, a small unlabelled flag follows the passage and pins at either edge', async ({page}, info) => {
    await open(page, true);
    await add(page, middle);
    await follows(page, middle);
    await expect.poll(() => rightEdge(page)).toBeLessThan(25);
    if (process.env.RB_SCREENSHOTS) await page.screenshot({ path: info.outputPath('bookmark.png') });
    for (const away of [middle + 40, middle - 34]) {
      await centre(page, away);
      await markedAt(page, middle);
      const top = away > middle;
      await expect(marker(page)).toHaveAttribute('data-edge', top ? 'top' : 'bottom');
      await expect.poll(async () => {
        const viewport = (await page.locator('#editor .cm-scroller').boundingBox())!;
        const flag = (await face(page).boundingBox())!;
        return top ? Math.abs(flag.y - viewport.y) : Math.abs(viewport.y + viewport.height - flag.y - flag.height);
      }).toBeLessThan(44);
      await centre(page, middle + (top ? 6 : -6));
      await follows(page, middle);
    }
  });

  test('first tap enlarges in place, second tap resumes without editing or creating a return buoy', async ({page}, info) => {
    await open(page, true);
    await add(page, middle);
    for (const away of [middle + 40, middle - 34]) {
      await centre(page, away);
      await expect(marker(page)).toHaveAttribute('data-edge', away > middle ? 'top' : 'bottom');
      const resting = await rightEdge(page);
      await select(page);
      await expect.poll(() => rightEdge(page)).toBeGreaterThan(resting + 4);
      await expectCentred(page, away);
      if (process.env.RB_SCREENSHOTS && away > middle) {
        await page.waitForTimeout(350);
        await page.screenshot({ path: info.outputPath('selected.png') });
      }
      await marker(page).tap();
      await expectCentred(page, middle);
      await markedAt(page, middle);
    }
    const state = await page.evaluate(() => {
      const { cm, plugin } = window.lab;
      return [cm.hasFocus, cm.state.selection.main.head, cm.state.doc.toString(), plugin.returnPoints().length];
    });
    expect(state).toEqual([false, 0, note, 0]);
  });

  test('three colors stay distinct and two flags on the same edge are both reachable', async ({page}, info) => {
    await open(page, true);
    await add(page, middle - 38);
    await add(page, middle - 28, 1);
    await add(page, middle + 32, 2);
    await centre(page, middle);
    for (const id of [0, 1]) await expect(marker(page, id)).toHaveAttribute('data-edge', 'top');
    await expect(marker(page, 2)).toHaveAttribute('data-edge', 'bottom');
    await expect.poll(async () => new Set(await colors(page)).size).toBe(3);
    const palette = await colors(page);
    await expect.poll(async () => {
      const a = (await face(page, 0).boundingBox())!, b = (await face(page, 1).boundingBox())!;
      return a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x;
    }).toBe(true);
    if (process.env.RB_SCREENSHOTS) await page.screenshot({ path: info.outputPath('bookmarks.png') });
    await select(page, 1);
    await marker(page, 1).tap();
    await expectCentred(page, middle - 28);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await expect(markers(page)).toHaveCount(3);
    await expect.poll(() => colors(page)).toEqual(palette);
    await select(page, 0);
    await marker(page).tap();
    await expectCentred(page, middle - 38);
  });

  test('selected flag drags from a pinned edge to a visible line and saves on release only', async ({page}) => {
    await open(page, true);
    await add(page, middle - 33);
    await add(page, middle, 1);
    await expect(marker(page)).toHaveAttribute('data-edge', 'top');
    const palette = await colors(page);
    const before = await page.evaluate(() => JSON.stringify(localStorage));
    await select(page);
    await touchGesture(page, 0, 'cancel', middle - 5);
    await expect(marker(page)).toHaveAttribute('data-line', String(middle - 33));
    expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
    if (await marker(page).getAttribute('aria-pressed') !== 'true') await select(page);
    await touchGesture(page, 0, 'drop', middle + 5);
    await markedAt(page, middle + 5);
    await markedAt(page, middle, 1);
    await expectCentred(page, middle);
    await follows(page, middle + 5);
    await expect.poll(() => rightEdge(page)).toBeLessThan(25);
    await expect.poll(() => colors(page)).toEqual(palette);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await markedAt(page, middle + 5);
    await markedAt(page, middle, 1);
    await select(page);
    await marker(page).tap();
    await expectCentred(page, middle + 5);
  });

  test('holding alone never deletes, selecting then holding removes only that flag without jumping', async ({page}) => {
    await open(page, true);
    await add(page, middle);
    await add(page, middle + 35, 1);
    await expect(marker(page)).toHaveAttribute('data-edge', 'top');
    await touchGesture(page, 0, 'hold');
    await expect(markers(page)).toHaveCount(2);
    await expectCentred(page, middle + 35);
    if (await marker(page).getAttribute('aria-pressed') !== 'true') await select(page);
    await touchGesture(page, 0, 'hold');
    await expect(marker(page)).toHaveCount(0);
    await markedAt(page, middle + 35, 1);
    await expectCentred(page, middle + 35);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await expect(markers(page)).toHaveCount(1);
    await markedAt(page, middle + 35, 1);
  });

  test('the same device recovers the passage after a synced insertion while closed and a later live edit', async ({page}) => {
    const file = await open(page, true);
    await add(page, middle);
    file.source = '同步新增的内容。\n'.repeat(33) + note;
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await select(page);
    await marker(page).tap();
    await expectCentred(page, middle + 33);
    await page.evaluate(() => window.lab.replace(0, 0, '再加一行。\n'.repeat(8)));
    await centre(page, middle - 10);
    await select(page);
    await marker(page).tap();
    await expectCentred(page, middle + 41);
    expect(await page.evaluate(() => window.lab.cm.state.doc.lineAt(window.lab.cm.state.selection.main.head).number)).toBeLessThan(15);
    expect(await page.evaluate(() => window.lab.plugin.returnPoints().length)).toBe(0);
  });
});

test('two different files keep independent positions and mouse dragging only updates the current note', async ({page}) => {
  await open(page);
  await add(page, middle);
  await page.evaluate(async source => {
    window.lab.addFile('力学/第二章.md', source);
    await window.lab.openFile('力学/第二章.md');
  }, note);
  await expect(markers(page)).toHaveCount(0);
  await add(page, middle + 31);
  await centre(page, middle - 16);
  await expect(marker(page)).toHaveAttribute('data-edge', 'bottom');
  await marker(page).click();
  await expect(marker(page)).toHaveAttribute('aria-pressed', 'true');
  const start = await centreOfButton(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 100, await lineY(page, middle - 20), { steps: 6 });
  await page.mouse.up();
  await markedAt(page, middle - 20);
  await page.evaluate(() => window.lab.openFile(window.lab.file.path));
  await markedAt(page, middle);
  await command(page, 'resume-reading-bookmark');
  await expectCentred(page, middle);
  await command(page, 'clear-reading-bookmark');
  await expect(markers(page)).toHaveCount(0);
  await page.evaluate(() => window.lab.openFile('力学/第二章.md'));
  await markedAt(page, middle - 20);
});

test('resume and remove commands let the reader choose a specific bookmark', async ({page}) => {
  await open(page);
  await add(page, middle);
  await add(page, middle + 31, 1);
  await command(page, 'resume-reading-bookmark');
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await page.getByRole('menuitem').filter({ hasText: String(middle + 1) }).click();
  await expectCentred(page, middle);
  await command(page, 'clear-reading-bookmark');
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await page.getByRole('menuitem').filter({ hasText: String(middle + 32) }).click();
  await expect(markers(page)).toHaveCount(1);
  await markedAt(page, middle);
  await expectCentred(page, middle);
});

test('temporary return buoys and the reading bookmark have independent lifetimes', async ({page}) => {
  await open(page);
  await add(page, middle);
  await page.evaluate(() => { window.lab.cm.scrollDOM.scrollTop = 0; });
  await page.locator('#editor .reflo-reference').first().click();
  await expect(page.locator('.reflo-buoy')).toHaveCount(1);
  await command(page, 'resume-reading-bookmark');
  await expectCentred(page, middle);
  await expect(page.locator('.reflo-buoy')).toHaveCount(1);
  await page.evaluate(() => window.lab.plugin.clearBuoys());
  await markedAt(page, middle);
  await page.evaluate(() => { window.lab.plugin.onunload(); window.lab.plugin.unload(); });
  await expect(marker(page)).toHaveCount(0);
});

test('a reading view uses the visible section and restores its source line without focusing the editor', async ({page}) => {
  await open(page, true);
  await page.evaluate(async ({line, text}) => {
    const {view,plugin} = window.lab;
    view.getMode = () => 'preview';
    view.currentMode = {getScroll: () => 0};
    view.setEphemeralState = (state: any) => {window.lab.readingLine = state.line;};
    const area = view.contentEl.createDiv({cls:'markdown-preview-view'});
    Object.assign(area.style, {position:'absolute',inset:'0',background:'white',display:'grid',alignItems:'center'});
    const p = area.createEl('p', {text});
    for (const process of plugin.processors) await process(p,
      {sourcePath:view.file.path, getSectionInfo:()=>({lineStart:line,lineEnd:line})});
  }, {line:middle, text:note.split('\n')[middle]});
  await command(page, 'save-reading-bookmark');
  await markedAt(page, middle);
  await marker(page).click();
  await marker(page).click();
  expect(await page.evaluate(() => [window.lab.readingLine,window.lab.cm.hasFocus])).toEqual([middle,false]);
});

for (const version of ['1.8.0', '1.8.7', '1.13.0']) {
  test('bookmark storage follows the API available in Obsidian ' + version, async ({page}) => {
    await page.route('**/examples/*.md', r => r.fulfill({body:note, contentType:'text/plain; charset=utf-8'}));
    await page.goto('/?api=' + version);
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await add(page, middle);
    const key = version === '1.8.0' ? 'reference-buoys:reading-bookmarks:v1:test-vault'
      : 'lab-vault:reference-buoys:reading-bookmarks:v1';
    expect(await page.evaluate(key => !!localStorage.getItem(key), key)).toBe(true);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await markedAt(page, middle);
    await command(page, 'resume-reading-bookmark');
    await expectCentred(page, middle);
    await command(page, 'clear-reading-bookmark');
    await expect(markers(page)).toHaveCount(0);
  });
}

test('device storage survives a rename, stays independent of settings and is absent on another device', async ({ page, browser }) => {
  await open(page);
  await add(page, middle);
  await page.evaluate(async () => {
    const {plugin, file, renameFile} = window.lab;
    renameFile(file.path,'书架/电磁学.md');
    await plugin.saveSettings();
  });
  await markedAt(page, middle);
  const data = await page.evaluate(() => [JSON.stringify(window.localStorage), JSON.stringify((window as any).savedData)]);
  expect(data[0]).toContain('书架/电磁学.md');
  expect(data[0]).not.toContain(passage[13]);
  expect(data[1]).not.toContain('书架/电磁学.md');
  const other = await browser.newPage();
  try {
    await other.addInitScript(settings => { (window as any).savedData = JSON.parse(settings); }, data[1]);
    await open(other, true);
    await other.evaluate(() => window.lab.renameFile(window.lab.file.path,'书架/电磁学.md'));
    await expect(markers(other)).toHaveCount(0);
  } finally { await other.close(); }
});

test('manual progress survives an empty sync interval, an ambiguous match and a failed write', async ({page}) => {
  await open(page);
  await add(page, middle);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  await page.evaluate(() => { const lab = window.lab; lab.replace(0,lab.cm.state.doc.length,''); });
  await command(page, 'resume-reading-bookmark');
  expect(await page.evaluate(() => (window as any).notices.at(-1))).toContain('保留');
  await page.evaluate(() => window.lab.replace(0,0,'一段完全不同的正文。'));
  await command(page, 'resume-reading-bookmark');
  expect(await page.evaluate(() => (window as any).notices.at(-1))).toContain('附近');
  await page.evaluate(() => { window.lab.app.saveLocalStorage = () => { throw new Error('full'); }; });
  await command(page, 'save-reading-bookmark');
  expect(await page.evaluate(() => (window as any).notices.at(-1))).toContain('未更新');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(saved);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ready','true');
  await marker(page).click();
  await marker(page).click();
  await expectCentred(page, middle);
});

test('scrolling neither writes progress nor rechecks references when no new labels are mounted', async ({page}) => {
  await open(page, true);
  await add(page, middle);
  await page.waitForTimeout(240);
  await page.evaluate(() => {
    const lab = window.lab;
    lab.writes = 0; lab.checks = 0; lab.measurements = 0;
    const tab = lab.plugin.panels.get(lab.view).bookmark, layout = tab.layout.bind(tab);
    tab.layout = () => { lab.measurements++; return layout(); };
    const oldSave = lab.app.saveLocalStorage, oldCheck = lab.plugin.refreshReferenceStatuses.bind(lab.plugin);
    lab.app.saveLocalStorage = (...args: any[]) => { lab.writes++; return oldSave(...args); };
    lab.plugin.refreshReferenceStatuses = () => { lab.checks++; return oldCheck(); };
    for (let i=0; i<75; i++) lab.cm.scrollDOM.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => [window.lab.writes, window.lab.checks, window.lab.measurements])).toEqual([0,0,0]);
  await markedAt(page, middle);
});

test('the edge tab can be hidden without clearing progress or disabling the commands', async ({page}) => {
  await open(page);
  await add(page, middle);
  await page.evaluate(() => window.lab.showSettings());
  await page.getByRole('checkbox',{name:'显示浮标书签'}).uncheck();
  await expect(marker(page)).toBeHidden();
  await page.evaluate(() => document.querySelector('.test-modal')?.remove());
  await centre(page, middle-30);
  await command(page, 'resume-reading-bookmark');
  await expectCentred(page, middle);
});

test('a 2.0.3 saved position remains reachable after adding a second bookmark and reloading', async ({ page }) => {
  await open(page);
  await page.evaluate(anchor => {
    window.lab.app.saveLocalStorage('reference-buoys:reading-bookmarks:v1', [[window.lab.file.path, anchor]]);
  }, makeReadingAnchor(note, middle));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await markedAt(page, middle);
  await add(page, middle + 24, 1);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await markedAt(page, middle);
  await markedAt(page, middle + 24, 1);
  await marker(page).click();
  await marker(page).click();
  await expectCentred(page, middle);
});

test('the ribbon adds a bookmark and escape, outside clicks and an unselected drag leave it untouched', async ({page}) => {
  await open(page);
  await centre(page, middle);
  expect(await page.evaluate(() => [window.lab.plugin.ribbon.get('bookmark-plus').title,
    window.lab.plugin.commands.find((c: {id: string}) => c.id === 'save-reading-bookmark').name])).toEqual(['浮标书签','浮标书签']);
  await page.evaluate(() => window.lab.plugin.ribbon.get('bookmark-plus').click());
  await markedAt(page, middle);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  await marker(page).click();
  await expect(marker(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await markedAt(page, middle);
  await marker(page).click();
  await page.mouse.click(600,350);
  await markedAt(page, middle);
  const start = await centreOfButton(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 150, start.y + 90, {steps: 6});
  await page.mouse.up();
  await markedAt(page, middle);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(stored);
});

test('Reading view tracks rendered lines within a section, with no source editor scroll', async ({page}) => {
  await open(page, true);
  await page.evaluate(async ({line, texts}) => {
    const {view, plugin} = window.lab;
    view.getMode = () => 'preview';
    view.currentMode = {getScroll: () => 0};
    const area = view.contentEl.createDiv({cls:'markdown-preview-view'});
    Object.assign(area.style, {position:'absolute',inset:'0',background:'white',overflow:'auto'});
    const sizer = area.createDiv({cls:'markdown-preview-sizer'});
    sizer.style.padding = '900px 42px';
    const paragraph = sizer.createDiv({cls:'note-section'});
    for (const text of texts) {
      const part = paragraph.createDiv({cls:'note-line',text});
      part.style.height = '48px';
    }
    for (const process of plugin.processors) await process(paragraph, {
      sourcePath:view.file.path, getSectionInfo:()=>({lineStart:line,lineEnd:line+texts.length-1})
    });
    area.scrollTop = 900 + 48 + 10 - area.clientHeight / 2;
  }, { line: middle + 2, texts: note.split('\n').slice(middle + 2, middle + 5) });
  await command(page,'save-reading-bookmark');
  await markedAt(page,middle + 3);
  const area = page.locator('#editor .markdown-preview-view');
  // Verify the *motion* synchronously as well as the resting position.
  await expect(marker(page)).toBeVisible();
  expect(await area.evaluate(el => {
    const flag = el.querySelector('.reflo-bookmark')!, text = el.querySelectorAll('.note-line')[1];
    const offset = () => flag.getBoundingClientRect().y - text.getBoundingClientRect().y;
    const initial = offset();
    el.scrollTop += 140;
    return Math.abs(offset() - initial);
  })).toBeLessThan(1);
  // A display formula finishing render above the mark changes the document Y.
  await page.evaluate(async () => {
    const lab = window.lab;
    const section = document.querySelector('.note-section')!;
    const formula = lab.renderMath('\\begin{aligned}E&=0\\\\V&=C\\\\\\nabla V&=0\\end{aligned}', true);
    section.before(formula);
    await lab.finishRenderMath();
  });
  await expect(area.locator('mjx-container')).toBeVisible();
  await expect.poll(async () => {
    const flag = (await face(page).boundingBox())!, line = (await page.locator('.note-line').nth(1).boundingBox())!;
    return Math.abs(flag.y + flag.height / 2 - line.y - 10);
  }).toBeLessThan(6);
  await area.evaluate(el => { el.scrollTop += 500; });
  await expect(marker(page)).toHaveAttribute('data-edge', 'top');
  await area.evaluate(el => { el.scrollTop = 0; });
  await expect(marker(page)).toHaveAttribute('data-edge', 'bottom');
});
