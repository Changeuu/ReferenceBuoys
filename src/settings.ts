import { PluginSettingTab, Setting, type App, type SettingDefinitionRender } from 'obsidian';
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
      name: '引用浮标',
      desc: '编号由你安排，阅读位置由浮标留住。所有浮标和预览窗在退出后清空。',
      render: row => { row.setHeading(); }
    }];
    if (!isMobile) rows.push({
      name: '悬浮等待时间', desc: '鼠标稍作停留再显示预览，避免经过引用时闪窗。',
      render: row => { row.addSlider(slider => slider.setLimits(100, 900, 50).setValue(settings.hoverDelay)
        .onChange(async value => { settings.hoverDelay = value; await host.saveSettings(); })); }
    }, {
      name: '预览窗宽度', desc: '固定预览窗也可以拖动右下角调整大小。',
      render: row => { row.addSlider(slider => slider.setLimits(320, 760, 20).setValue(settings.previewWidth)
        .onChange(async value => { settings.previewWidth = value; await host.saveSettings(); })); }
    });
    rows.push({
      name: '默认展开上下文', desc: '从被引用的位置打开原文，在预览窗内上下滚动阅读。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.showContext)
        .onChange(async value => { settings.showContext = value; await host.saveSettings(); })); }
    }, {
      name: '章节链接预览与返回', desc: isMobile
        ? '为 [[#章节]] 和 [[笔记#章节]] 提供预览、跳转和返回浮标。'
        : '为章节双链提供预览、跳转和返回浮标，同时在内置大纲的标题右侧显示预览圆点。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.headingLinks)
        .onChange(async value => { settings.headingLinks = value; host.previews.closeTransient(); await host.saveSettings(); })); }
    }, {
      name: '正文长公式横向滚动', desc: '独立公式超出当前笔记面板宽度时允许横向滚动，适用于分屏阅读。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.bodyMathScroll)
        .onChange(async value => { settings.bodyMathScroll = value; await host.saveSettings(); })); }
    }, {
      name: '输入时建议引用', desc: '输入 @{、@fig{、@tab{、@add{、@def{ 或 @thm{ 后只列出本篇候选。明确跨篇写法如 @{第二章}{2.1} 不显示外部输入候选。支持在鼠标宏插入的括号内补全。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.suggestions)
        .onChange(async value => { settings.suggestions = value; await host.saveSettings(); })); }
    });
    if (isMobile) rows.push({
      name: '手写笔阅读模式', desc: '用笔点引用预览，用手指点引用跳转。拖动预览顶栏可保留窗口，对照多条公式。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.penReadingMode)
        .onChange(async value => { settings.penReadingMode = value; host.previews.resetMobilePreviews(); await host.saveSettings(); })); }
    }, {
      name: '选中文字时显示引用工具', desc: '选中后可点“转换引用”或“设为目标”。没有选区时隐藏。',
      render: row => { row.addToggle(toggle => toggle.setValue(settings.mobileSelectionActions)
        .onChange(async value => { settings.mobileSelectionActions = value; await host.saveSettings(); })); }
    });
    else rows.push({
      name: '返回浮标位置',
      render: row => { row.addDropdown(dropdown => dropdown.addOptions({ right: '笔记右侧', left: '笔记左侧' }).setValue(settings.buoySide)
        .onChange(async value => { if (value === 'left' || value === 'right') { settings.buoySide = value; await host.saveSettings(); } })); }
    });
    rows.push({
      name: '清除本次阅读的浮标', desc: '清除当前打开的所有返回浮标，不修改笔记。',
      render: row => { row.addButton(button => button.setButtonText('清除浮标').onClick(() => host.clearBuoys())); }
    }, {
      name: '选中转换', aliases: ['模板组', '生成模板', '试配引用', '拖选转换修饰键'],
      render: row => { renderConversionSettings(row.infoEl, host); }
    }, {
      name: '定义与定理', desc: isMobile
        ? '选中完整内容，点选区工具中的“设为目标”，检查类型、编号和预览后确认。也可执行“将选中内容设为引用目标”命令。'
        : '先选中完整内容，再执行“将选中内容设为引用目标”。检查类型、编号和预览后确认。桌面端可在 Obsidian 快捷键设置中为此命令绑定 Alt+D。',
      render: row => { row.setHeading(); }
    }, {
      name: '输入约定',
      desc: '一组花括号只引用本篇，如 @{1.1}。跨篇请明确写 @{第二章}{1.1} 或 @fig{第二章}{1.1}，只查同文件夹中的指定笔记。跨笔记跳转新开标签页，浮标返回原标签页。',
      render: row => {
        row.infoEl.createDiv({ cls: 'reflo-settings-syntax' }).createEl('pre', {
          text: '公式引用  @{1.13a}  →  \\tag{1.13a}\n图片引用  @fig{1.3}  →  图片下方 @#fig{1.3}\n表格引用  @tab{1.3}  →  表格下方 @#tab{1.3}\n通用引用  @add{1.3}  →  内容块下方 @#add{1.3}\n定义引用  @def{1.1.1}  →  内容块下方 @#def{1.1.1}\n定理引用  @thm{1.1.1}  →  内容块下方 @#thm{1.1.1}'
        });
      }
    });
    return rows;
  }

  // Obsidian 1.8–1.12 calls display() instead of reading setting definitions.
  display(): void {
    this.containerEl.empty();
    for (const definition of this.getSettingDefinitions()) {
      const row = new Setting(this.containerEl).setName(definition.name);
      if (definition.desc) row.setDesc(definition.desc);
      definition.render(row);
    }
  }
}
