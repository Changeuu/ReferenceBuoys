import { setLanguage, t } from './i18n';
import { PluginSettingTab, requireApiVersion, Setting, type App, type SettingDefinitionRender } from 'obsidian';
import type ReferenceBuoysPlugin from './main';
import { renderConversionSettings } from './ui/conversion-settings';

export { DEFAULT_SETTINGS, type Settings } from './core/settings';

// Both settings APIs render these rows. Each handler uses the plugin's normal
// save path so settings stay inside the existing data.json settings object.
type SettingsRow = Pick<SettingDefinitionRender, 'name' | 'desc' | 'aliases'> & {
  render: (setting: Setting) => void;
};

export class ReferenceSettingsTab extends PluginSettingTab {
  constructor(app: App, private plugin: ReferenceBuoysPlugin) { super(app, plugin); }

  getSettingDefinitions(): SettingsRow[] {
    const host = this.plugin;
    const { settings, isMobile } = host;
    const rows: SettingsRow[] = [{
      name: t('引用浮标', 'Reference Buoys'),
      desc: t('浮标书签保存在本机。返回浮标和预览窗在退出后清空。', 'Buoy bookmarks stay on this device. Return buoys and previews last until the end of this session.'),
      render: row => { row.setHeading(); }
    }, {
      name: t('界面语言', 'Language'),
      aliases: ['Language', '界面语言'],
      render: row => {
        row.addDropdown(dropdown => {
          dropdown.selectEl?.setAttribute('aria-label', t('界面语言', 'Language'));
          dropdown.addOptions({ auto: t('跟随 Obsidian', 'Follow Obsidian'), zh: '简体中文', en: 'English' })
            .setValue(settings.language).onChange(async value => {
              if ((value !== 'zh' && value !== 'en' && value !== 'auto') || value === settings.language) return;
              settings.language = value;
              setLanguage(value);
              await host.saveSettings();
              if (requireApiVersion('1.13.0')) this.update();
              else this.renderLegacy();
            });
        });
      }
    }];
    if (!isMobile) rows.push({
      name: t('悬浮等待时间', 'Hover delay'), desc: t('鼠标稍作停留再显示预览，避免经过引用时闪窗。', 'Wait briefly before opening a preview as the pointer moves across a reference.'),
      render: row => { row.addSlider(slider => slider.setLimits(100, 900, 50).setValue(settings.hoverDelay)
        .onChange(async value => { settings.hoverDelay = value; await host.saveSettings(); })); }
    }, {
      name: t('预览窗宽度', 'Preview width'), desc: t('固定预览窗也可以拖动右下角调整大小。', 'You can also drag the bottom-right corner of a pinned preview to resize it.'),
      render: row => { row.addSlider(slider => slider.setLimits(320, 760, 20).setValue(settings.previewWidth)
        .onChange(async value => { settings.previewWidth = value; await host.saveSettings(); })); }
    });
    rows.push({
      name: t('默认展开上下文', 'Expand context by default'), desc: t('从被引用的位置打开原文，在预览窗内上下滚动阅读。', 'Start at the reference target and scroll up or down through the note inside the preview.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.showContext)
        .onChange(async value => { settings.showContext = value; await host.saveSettings(); })); }
    }, {
      name: t('章节链接预览与返回', 'Section previews and return buoys'), desc: isMobile
        ? t('为 [[#章节]] 和 [[笔记#章节]] 提供预览、跳转和返回浮标。', 'Preview and follow [[#Heading]] and [[Note#Heading]] links, then use a buoy to return.')
        : t('为章节双链提供预览、跳转和返回浮标，同时在内置大纲的标题右侧显示预览圆点。', 'Preview and follow section links, then use a buoy to return. The built-in outline also shows a preview dot next to each heading.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.headingLinks)
        .onChange(async value => { settings.headingLinks = value; host.previews.closeTransient(); await host.saveSettings(); })); }
    }, {
      name: t('正文长公式横向滚动', 'Scroll wide equations horizontally'), desc: t('独立公式超出当前笔记面板宽度时允许横向滚动，适用于分屏阅读。', 'Scroll sideways if an equation is wider than the current pane. Useful in split view.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.bodyMathScroll)
        .onChange(async value => { settings.bodyMathScroll = value; await host.saveSettings(); })); }
    }, {
      name: t('输入时建议引用', 'Suggest references as you type'), desc: t('输入 @{、@fig{、@tab{、@add{、@def{ 或 @thm{ 后只列出本篇候选。明确跨篇写法如 @{第二章}{2.1} 不显示外部输入候选。支持在鼠标宏插入的括号内补全。', 'Type @{, @fig{, @tab{, @add{, @def{ or @thm{ to see suggestions from this note only. Cross-note references such as @{Chapter 2}{2.1} do not show suggestions.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.suggestions)
        .onChange(async value => { settings.suggestions = value; await host.saveSettings(); })); }
    });
    if (isMobile) rows.push({
      name: t('手写笔阅读模式', 'Pen reading mode'), desc: t('用笔点引用预览，用手指点引用跳转。拖动预览顶栏可保留窗口，对照多条公式。', 'Tap with a pen to preview or a finger to jump. Drag the title bar to keep a preview open for comparison.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.penReadingMode)
        .onChange(async value => { settings.penReadingMode = value; host.previews.resetMobilePreviews(); await host.saveSettings(); })); }
    }, {
      name: t('选中文字时显示引用工具', 'Show tools for selected text'), desc: t('选中后可点“转换引用”或“设为目标”。没有选区时隐藏。', 'Show Convert reference and Mark target while text is selected.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.mobileSelectionActions)
        .onChange(async value => { settings.mobileSelectionActions = value; await host.saveSettings(); })); }
    });
    else rows.push({
      name: t('返回浮标位置', 'Buoy position'),
      render: row => { row.addDropdown(dropdown => dropdown.addOptions({ right: t('笔记右侧', 'Right side'), left: t('笔记左侧', 'Left side') }).setValue(settings.buoySide)
        .onChange(async value => { if (value === 'left' || value === 'right') { settings.buoySide = value; await host.saveSettings(); } })); }
    });
    rows.push({
      name: t('显示浮标书签', 'Show buoy bookmarks'),
      desc: t('点功能区的书签加号或执行「浮标书签」来添加。点一下放大，再点跳转，拖动改位置，长按删除。隐藏后仍可使用书签命令。',
        'Use the bookmark icon or Buoy bookmark to add one. Tap to enlarge, then tap to jump, drag to move or hold to delete. Commands also work when hidden.'),
      render: row => { row.addToggle(toggle => toggle.setValue(settings.showReadingBookmark)
        .onChange(async value => { settings.showReadingBookmark = value; await host.saveSettings(); })); }
    }, {
      name: t('清除本次阅读的浮标', 'Clear return buoys'), desc: t('清除当前打开的所有返回浮标，不修改笔记。', 'Remove all open buoys. Your notes stay unchanged.'),
      render: row => { row.addButton(button => button.setButtonText(t('清除浮标', 'Clear buoys')).onClick(() => host.clearBuoys())); }
    }, {
      name: t('选中转换', 'Selection conversion'), aliases: [t('模板组', 'Template profile'), t('生成模板', 'Generate template'), t('试配引用', 'Test reference'), t('拖选转换修饰键', 'Drag modifier')],
      render: row => { renderConversionSettings(row.infoEl, host); }
    }, {
      name: t('定义与定理', 'Definitions and theorems'), desc: isMobile
        ? t('选中完整内容，点选区工具中的“设为目标”，检查类型、编号和预览后确认。也可执行“将选中内容设为引用目标”命令。', 'Select the full passage and tap Mark target. Review the type, label and preview before confirming. You can also run the Mark selection as a reference target command.')
        : t('先选中完整内容，再执行“将选中内容设为引用目标”。检查类型、编号和预览后确认。桌面端可在 Obsidian 快捷键设置中为此命令绑定 Alt+D。', 'Select the full passage and run Mark selection as a reference target. Review the type, label and preview before confirming. You can assign a hotkey such as Alt+D.'),
      render: row => { row.setHeading(); }
    }, {
      name: t('输入约定', 'Reference syntax'),
      desc: t('一组花括号只引用本篇，如 @{1.1}。跨篇请明确写 @{第二章}{1.1} 或 @fig{第二章}{1.1}，只查同文件夹中的指定笔记。跨笔记跳转新开标签页，浮标返回原标签页。', 'One pair of braces refers to this note. To cite a note in the same folder, write @{Chapter 2}{1.1} or @fig{Chapter 2}{1.1}. Cross-note jumps open a new tab and buoys return to the original tab.'),
      render: row => {
        row.infoEl.createDiv({ cls: 'reflo-settings-syntax' }).createEl('pre', {
          text: t('公式引用  @{1.13a}  →  \\tag{1.13a}\n图片引用  @fig{1.3}  →  图片下方 @#fig{1.3}\n表格引用  @tab{1.3}  →  表格下方 @#tab{1.3}\n通用引用  @add{1.3}  →  内容块下方 @#add{1.3}\n定义引用  @def{1.1.1}  →  内容块下方 @#def{1.1.1}\n定理引用  @thm{1.1.1}  →  内容块下方 @#thm{1.1.1}', 'Equation  @{1.13a}  →  \\tag{1.13a}\nFigure  @fig{1.3}  →  @#fig{1.3} below the image\nTable  @tab{1.3}  →  @#tab{1.3} below the table\nOther  @add{1.3}  →  @#add{1.3} below the block\nDefinition  @def{1.1.1}  →  @#def{1.1.1} below the block\nTheorem  @thm{1.1.1}  →  @#thm{1.1.1} below the block')
        });
      }
    });
    return rows;
  }

  // Obsidian 1.8–1.12 calls display() instead of reading setting definitions.
  display(): void { this.renderLegacy(); }

  private renderLegacy(): void {
    this.containerEl.empty();
    for (const definition of this.getSettingDefinitions()) {
      const row = new Setting(this.containerEl).setName(definition.name);
      if (definition.desc) row.setDesc(definition.desc);
      definition.render(row);
    }
  }
}
