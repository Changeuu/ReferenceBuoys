import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

export async function open(page: Page, full: boolean, large = false, examples: [string, string][] = [], motion = false) {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  if (!motion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    async ({ full, large, examples }) => {
      const lab = window.lab,
        { plugin, addFile, openFile } = lab;
      const file = 'Graph/A.md';
      addFile(
        file,
        '# Origin\n\nSee @{B}{2.13} and @{B}{2.13}. See [[B#Polarization]] [[#Missing]] @{2.13}\n\n## Other\n\nMore @{B}{2.13}'
      );
      addFile('Graph/B.md', '# Polarization\n$$ x = y \\tag{2.13} $$\n## Next\n\n@{2.13}');
      addFile('Graph/C.md', '# Third\n\n@{B}{2.13} [[A#Origin]]');
      addFile('Graph/sub/Other.md', '@{B}{2.13}');
      lab.reads = [];
      const vault = plugin.app.vault,
        old = vault.cachedRead;
      // Use the harness's live TFolder tree, including ancestors that do not
      // directly contain notes. Enumerating folder metadata must not read files.
      vault.getRoot = () => lab.file.parent;
      vault.getAllFolders = (includeRoot = false) => {
        const folders = [vault.getRoot()];
        for (const folder of folders) {
          for (const child of folder.children) if ('children' in child) folders.push(child);
        }
        return includeRoot ? folders : folders.slice(1);
      };
      vault.getFolderByPath = (path: string) =>
        vault.getAllFolders(true).find((f: any) => f.path === path) ?? null;
      vault.getMarkdownFiles = () => [...lab.files.values()].map(({ file }) => file).filter(f => f.extension === 'md');
      vault.getAllLoadedFiles = () => [...vault.getAllFolders(true), ...vault.getMarkdownFiles()];
      vault.cachedRead = async (f: any) => {
        lab.reads.push(f.path);
        return old(f);
      };
      if (large) {
        const names = [
          '静电场',
          '电介质',
          '边值问题',
          '静磁场',
          '矢量分析',
          '电磁波',
          '场与势',
          '磁介质',
          '介质实验',
          '习题集'
        ];
        const sections = ['基本关系', '边界条件', '推导', '例题', '讨论', '适用范围', '小结', '拓展'];
        for (let i = 0; i < names.length; i++) {
          const md = sections
            .slice(0, 3 + (i % 6))
            .map(
              (h, j) =>
                '## ' +
                h +
                '\n' +
                Array.from(
                  { length: 3 + (i % 5) },
                  (_, k) =>
                    '$$ F=x \\tag{' + j + '.' + k + '} $$\n@{' + j + '.' + k + '} @{' + (j ? j - 1 : 0) + '.' + k + '}'
                ).join('\n') +
                '\n[[' +
                names[(i + j + 1) % names.length] +
                '#推导]]\n@{' +
                names[0] +
                '}{' +
                (j % 3) +
                '.2}'
            )
            .join('\n');
          addFile('Graph/' + names[i] + '.md', md);
        }
      }
      for (const [path, source] of examples) addFile(path, source);
      vault.getAllFolders();
      await openFile(examples[0]?.[0] ?? file);
      const ws = plugin.app.workspace;
      const original = ws.getLeavesOfType;
      lab.graphDetachments = 0;
      const target: any = {
        app: plugin.app,
        detach: () => {
          const view = target.view;
          lab.graphDetachments++;
          target.view = undefined;
          void view.onClose();
          view.contentEl.remove();
        },
        setViewState: async ({ type, state }: any) => {
          const v = plugin.views.get(type)(target);
          target.view = v;
          lab.graph = v;
          Object.assign(v.contentEl.style, {
            position: 'fixed',
            left: '0',
            top: '0',
            zIndex: '30',
            height: '100vh',
            width: full ? '100vw' : '360px'
          });
          document.body.classList.add('theme-dark');
          document.body.appendChild(v.contentEl);
          await v.setState(state, {});
          await v.onOpen();
        }
      };
      ws.getLeavesOfType = (type: string) => type.startsWith('reference-buoys-')
        ? (target.view?.getViewType() === type ? [target] : []) : original(type);
      ws.getRightLeaf = () => target;
      ws.getLeaf = () => target;
      ws.revealLeaf = async () => {};
      plugin.commands
        .find((c: any) => c.id === (full ? 'open-reference-graph-tab' : 'open-reference-graph'))
        .callback();
    },
    { full, large, examples }
  );
  await expect(page.locator('.reflo-graph-status')).toContainText('引用');
}
test('direct graph handles missing labels, searches, zooms, extends folder scope on demand, and releases its view', async ({
  page
}, info) => {
  await open(page, false);
  const el = page.locator('.reflo-graph');
  await expect(el).toHaveCount(1);
  expect(await page.evaluate(() => window.lab.reads)).not.toContain('Graph/C.md');
  await expect(el.getByText('2 篇 · 5 处引用')).toBeVisible();
  await el.getByRole('button', { name: '待核对 2' }).click();
  await expect(el.locator('.reflo-graph-row')).toHaveCount(2);
  await el.getByRole('button', { name: '图谱范围', exact: true }).click();
  await page.getByRole('button', { name: '同文件夹', exact: true }).click();
  await expect(el.getByText('3 篇 · 7 处引用')).toBeVisible();
  expect(await page.evaluate(() => window.lab.reads)).not.toContain('Graph/sub/Other.md');
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('sidebar.png') });
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await expect(el.getByRole('button', { name: '被引用 5' })).toBeVisible();
  await el.getByRole('button', { name: '查看全图' }).click();
  await el.getByRole('button', { name: '放大' }).click();
  await expect(el.getByText('128%')).toBeVisible();
  await el.getByRole('button', { name: '关闭图谱', exact: true }).click();
  await expect(el).toHaveCount(0);
  expect(await page.evaluate(() => window.lab.graphDetachments)).toBe(1);
  await expect(page.locator('#editor')).toBeVisible();
});
test('folder graph highlights a target and previews the correct note, refreshes when the note changes', async ({
  page
}) => {
  await open(page, true);
  const el = page.locator('.reflo-graph');
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await el.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
  await page.evaluate(() => window.lab.modifyFile('Graph/B.md', '# Polarization\nNo equation'));
  await expect(el.getByText('3 篇 · 2 处引用')).toBeVisible();
  await expect(el.getByRole('button', { name: '待核对 6' })).toBeVisible();
});
test('a canvas node is reachable by pointer and the dense graph paints in both themes', async ({ page }, info) => {
  await open(page, true, true);
  const canvas = page.locator('.reflo-graph canvas');
  if (process.env.RB_SCREENSHOTS) await canvas.screenshot({ path: info.outputPath('graph.png') });
  const pt = await page.evaluate(() => {
    const plot = window.lab.graph.plot,
      loc = plot.areas.find((a: any) => a.hit.cloud?.note.path === 'Graph/静电场.md');
    return loc.pos;
  });
  await canvas.click({ position: { x: pt.x, y: pt.y } });
  await expect.poll(() => page.evaluate(() => window.lab.graph.plot.path)).toBe('Graph/静电场.md');
  await page.evaluate(() => {
    document.body.classList.remove('theme-dark');
    window.lab.graph.redraw();
  });
  if (process.env.RB_SCREENSHOTS) await canvas.screenshot({ path: info.outputPath('light.png') });
  await expect
    .poll(() => page.evaluate(() => window.lab.graph.plot.areas.filter((a: any) => a.hit.dot).length))
    .toBeGreaterThan(1);
});

test('bundled dielectric examples let the reader follow 2.13 into both source notes', async ({ page }, info) => {
  const notes: [string, string][] = ['束缚电荷', '均匀极化球'].map((title) => [
    '引用图谱/' + title + '.md',
    readFileSync('examples/引用图谱/' + title + '.md', 'utf8')
  ]);
  await open(page, true, false, notes);
  const el = page.locator('.reflo-graph');
  await expect(el.getByRole('button', { name: '待核对 0' })).toBeVisible();
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('pair.png') });
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await expect(el.getByRole('button', { name: '被引用 3' })).toBeVisible();
  await expect(el.locator('.reflo-graph-row')).toHaveCount(3);
  await expect(el.locator('.reflo-graph-detail')).toContainText('电位移');
  await expect(el.locator('.reflo-graph-detail')).toContainText('球内电荷');
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('target.png') });
  await el.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
});

// The active note is deliberately outside the two selected folders. A link
// crosses the scope boundary, and one sibling folder shares the same prefix.
const scopedNotes: [string, string][] = [
  ['工作/当前.md', '# 工作\n[[#工作]]'],
  ['工作/另一篇.md', '# 清单\n[[#清单]]'],
  ['课程/电磁学/场.md', '# 场\n[[实验/光学/波#波]] [[课程/电磁学/拓展/光]] [[课程/电磁学笔记/外部#不存在]]'],
  ['实验/光学/波.md', '# 波\n[[课程/电磁学/场#场]]'],
  ['课程/电磁学/拓展/光.md', '# 光\n[[课程/电磁学/场]]'],
  ['课程/电磁学笔记/外部.md', '# 范围外\n@{broken}']
];
const folders = ['课程/电磁学', '实验/光学'];
const paths = ['课程/电磁学/场.md', '实验/光学/波.md'];
const scope = (page: Page) => page.getByRole('button', { name: '图谱范围', exact: true });
const option = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const apply = (page: Page) => page.getByRole('button', { name: '应用', exact: true });
const search = (page: Page) => page.getByPlaceholder('搜索文件夹');
const notes = (page: Page) =>
  page.evaluate(() => window.lab.graph.graph?.notes.map((n: { path: string }) => n.path).sort());

test('folder scope supports searching and multiple selections without reading excluded targets or flagging them', async ({ page }, info) => {
  await open(page, false, false, scopedNotes);
  await page.evaluate(() => { window.lab.reads = []; });
  await scope(page).click();
  for (const folder of folders) {
    await search(page).fill(folder.split('/')[1]);
    await option(page, folder).check();
  }
  await search(page).clear();
  for (const folder of folders) await expect(option(page, folder)).toBeChecked();
  await option(page, '包含子文件夹').uncheck();
  if (process.env.RB_SCREENSHOTS) await page.locator('.reflo-graph').screenshot({ path: info.outputPath('scope.png') });
  await apply(page).click();
  await expect.poll(() => notes(page)).toEqual([...paths].sort());
  await expect(page.locator('.reflo-graph-status')).toContainText('2 篇 · 2 处引用');
  await expect(page.getByRole('button', { name: '待核对 0' })).toBeVisible();
  expect(await page.evaluate(() => window.lab.graph.graph.unchecked.size)).toBe(0);
  expect(await page.evaluate(() => [...new Set(window.lab.reads)].sort())).toEqual([...paths].sort());
  const stored = await page.evaluate(() => window.lab.reloadSettings());
  expect(stored.graphFolders.sort()).toEqual([...folders].sort());
  expect(stored.graphSubfolders).toBe(false);
  await page.evaluate(async () => {
    const lab = window.lab;
    await lab.openFile('工作/另一篇.md');
    lab.emit('file-open', lab.view.file);
    lab.beforeRefresh = lab.graph.graph;
  });
  await page.getByRole('button', { name: '重新检查' }).click();
  await expect.poll(() => page.evaluate(() => !!window.lab.graph.graph && window.lab.graph.graph !== window.lab.beforeRefresh)).toBe(true);
  expect(await notes(page)).toEqual([...paths].sort());
  expect(await page.evaluate(() => [...new Set(window.lab.reads)].sort())).toEqual([...paths].sort());
  await page.getByRole('button', { name: '关闭图谱', exact: true }).click();
  await expect(page.locator('.reflo-graph')).toHaveCount(0);
  await page.evaluate(() => window.lab.plugin.commands.find((c: { id: string }) => c.id === 'open-reference-graph').callback());
  await expect(page.locator('.reflo-graph-status')).toContainText('2 篇 · 2 处引用');
  expect(await notes(page)).toEqual([...paths].sort());
});

test('recursive folders respect path boundaries and Escape discards an unapplied change', async ({ page }) => {
  await open(page, true, false, scopedNotes);
  await scope(page).click();
  for (const folder of folders) await option(page, folder).check();
  await option(page, '包含子文件夹').check();
  await apply(page).click();
  const recursivePaths = [...paths, '课程/电磁学/拓展/光.md'].sort();
  await expect.poll(() => notes(page)).toEqual(recursivePaths);
  await expect(page.locator('.reflo-graph-status')).toContainText('3 篇 · 4 处引用');
  expect(await page.evaluate(() => window.lab.reads)).not.toContain('课程/电磁学笔记/外部.md');
  await scope(page).click();
  await option(page, folders[1]).uncheck();
  await option(page, '包含子文件夹').uncheck();
  await search(page).focus();
  await page.keyboard.press('Escape');
  await expect(search(page)).toBeHidden();
  expect(await notes(page)).toEqual(recursivePaths);
  await scope(page).click();
  await expect(option(page, folders[1])).toBeChecked();
  await expect(option(page, '包含子文件夹')).toBeChecked();
  await page.getByRole('button', { name: '本篇', exact: true }).click();
  await expect.poll(() => notes(page)).toEqual(['工作/当前.md']);
  expect((await page.evaluate(() => window.lab.reloadSettings())).graphFolders).toEqual([]);
});

test('closing the side graph during an outstanding read disposes that leaf and leaves the note open', async ({ page }) => {
  await open(page, false);
  await page.evaluate(() => {
    const lab = window.lab, vault = lab.app.vault, read = vault.cachedRead;
    vault.cachedRead = async (file: { path: string }) => {
      if (file.path === 'Graph/C.md') await new Promise<void>(resolve => { lab.finishRead = resolve; });
      return read(file);
    };
  });
  await scope(page).click();
  await page.getByRole('button', { name: '同文件夹', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.lab.finishRead)).toBe('function');
  await page.getByRole('button', { name: '关闭图谱', exact: true }).click();
  await page.evaluate(async () => {
    window.lab.finishRead();
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  await expect(page.locator('.reflo-graph')).toHaveCount(0);
  await expect(page.locator('#editor')).toBeVisible();
  expect(await page.evaluate(() => [window.lab.graphDetachments, !!window.lab.graph.plot, !!window.lab.graph.graph]))
    .toEqual([1, false, false]);
});

const atRest = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => {
    const plot = window.lab.graph.plot;
    return !plot.motion.active && !plot.animation && !plot.momentum && !plot.frame;
  })).toBe(true);
};

test('dragging notes and inner nodes moves the hit areas and settles without an accidental click', async ({page}) => {
  await open(page, true, true, [], true);
  await atRest(page);
  const areas = () => page.evaluate(() => {
    const plot = window.lab.graph.plot;
    const entries = plot.areas.filter((a:any) => a.hit.cloud && !a.width);
    const center = entries.find((a:any) => a.hit.cloud.note.path === 'Graph/静电场.md');
    return { x: center.pos.x, y: center.pos.y, k: plot.view.k };
  });
  const start = await areas();
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(start.x+78,start.y+39,{steps:8});
  await expect.poll(async () => (await areas()).x - start.x).toBeCloseTo(78, 0);
  await page.mouse.up();
  await atRest(page);
  expect(await areas()).toEqual(start);
  expect(await page.evaluate(() => window.lab.graph.plot.path)).toBeUndefined();
  await page.mouse.click(start.x,start.y);
  await atRest(page);
  expect((await areas()).k).toBeGreaterThan(start.k);
  const dot = await page.evaluate(() => {
    const plot = window.lab.graph.plot;
    const spot = plot.areas.find((a:any) => a.hit.dot?.cloud.note.path === 'Graph/静电场.md'
      && !a.width && plot.hit(a.pos.x, a.pos.y)?.dot === a.hit.dot);
    const center = plot.areas.find((a:any) => a.hit.cloud === spot.hit.dot.cloud && !a.width).pos;
    return { x:spot.pos.x, y:spot.pos.y, id:spot.hit.dot.node.id, cx:center.x, cy:center.y };
  });
  await page.mouse.move(dot.x,dot.y);
  await page.mouse.down();
  await page.mouse.move((dot.cx+dot.x)/2,(dot.cy+dot.y)/2,{steps:5});
  await expect.poll(() => page.evaluate(id => {
    const plot = window.lab.graph.plot;
    const p = [...plot.layout.dots.values()].find((d:any) => d.node.id === id);
    return Math.hypot(plot.motion.at(p).dx,plot.motion.at(p).dy);
  },dot.id)).toBeGreaterThan(1);
  await page.mouse.up();
  await atRest(page);
  await expect(page.locator('.reflo-graph-detail')).toBeHidden();
});

test('wheel zoom stays anchored, hover lighting fades, and closing stops the next frame', async ({page}) => {
  await open(page, false, false, [], true);
  await atRest(page);
  const p = await page.evaluate(() => window.lab.graph.plot.areas.find((a:any) => a.hit.cloud && !a.width).pos);
  await page.mouse.move(p.x,p.y);
  await expect.poll(() => page.evaluate(() => window.lab.graph.plot.glow)).toBe(1);
  await page.mouse.move(500,400);
  await atRest(page);
  expect(await page.evaluate(() => window.lab.graph.plot.glow)).toBe(0);
  const sample = () => page.evaluate(() => {
    const {view, width, height}=window.lab.graph.plot;
    return { x:view.x+(115-width/2)/view.k, y:view.y+(240-height/2)/view.k, k:view.k };
  });
  const start = await sample();
  await page.mouse.move(115,240);
  await page.mouse.wheel(0,-110);
  await expect.poll(async () => (await sample()).k).toBeGreaterThan(start.k);
  await atRest(page);
  const end = await sample();
  expect(end.x).toBeCloseTo(start.x, 3);
  expect(end.y).toBeCloseTo(start.y, 3);
  await page.evaluate(() => {
    window.lab.savedPlot = window.lab.graph.plot;
    window.lab.savedPlot.focus();
  });
  await page.getByRole('button',{name:'关闭图谱',exact:true}).click();
  expect(await page.evaluate(() => {
    const p=window.lab.savedPlot;
    return [p.closed,!!p.frame,!!p.animation,!!p.motion,p.areas.length];
  })).toEqual([true,false,false,false,0]);
});
