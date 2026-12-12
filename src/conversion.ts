import { t } from './i18n';
import { Modal, Notice, editorInfoField, type Editor } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import type ReferenceBuoysPlugin from './main';
import { indexField } from './editor';
import { analyzeDocumentSelection, analyzeTargetSelection, type ConversionAction, type ConversionMatch } from './core/conversion';

export class SelectionConverter {
  private modal?: Modal;
  private disposed = false;
  constructor(private host: ReferenceBuoysPlugin) {}

  convertEditor(editor: Editor): void {
    const cm = this.host.cmForEditor(editor);
    if (cm) this.convert(cm);
    else new Notice(t('请在笔记编辑区选中一处引用后再转换。', 'Select a reference in the editor before converting it.'));
  }

  convert(cm: EditorView, action: ConversionAction = 'reference'): void {
    if (this.disposed) return;
    this.modal?.close(); this.modal = undefined;
    if (cm.state.readOnly || !cm.state.facet(EditorView.editable)) return;
    const { selection, doc } = cm.state;
    const range = selection.main;
    if (range.empty || selection.ranges.length !== 1) { new Notice(t('请选中一个完整引用，例如 式（1.13a）。', 'Select a complete reference such as Eq. (1.13a).')); return; }
    const index = cm.state.field(indexField);
    const profile = this.host.settings.conversionProfiles.find(p => p.id === this.host.settings.activeConversionProfile)
      ?? this.host.settings.conversionProfiles[0];
    const { matches, error } = (action === 'target' ? analyzeTargetSelection : analyzeDocumentSelection)(index, range, profile);
    if (!matches.length) { new Notice(error ?? t('所选内容不匹配当前模板。可在“引用浮标 → 选中转换”中添加模板。', 'No matching template. Add one in Reference Buoys → Selection conversion.')); return; }
    const path = cm.state.field(editorInfoField, false)?.file?.path;
    const apply = (match: ConversionMatch) => {
      if (!cm.dom.isConnected || cm.state.readOnly || !cm.state.facet(EditorView.editable)
        || cm.state.doc !== doc || !cm.state.selection.eq(selection)
        || cm.state.field(editorInfoField, false)?.file?.path !== path) {
        new Notice(t('选区或笔记已变化，请重新选中后转换。', 'The selection or note has changed. Select the text again.')); return;
      }
      this.host.previews.closeTransient();
      cm.dispatch({ changes: { from: range.from, to: range.to, insert: match.replacement },
        selection: { anchor: range.from },
        annotations: isolateHistory.of('full'), userEvent: 'input.reflo-convert' });
      if (!this.host.isMobile) cm.focus();
    };
    if (matches.length === 1) apply(matches[0]);
    else {
      this.modal = new ConversionChoice(this.host, matches, apply);
      this.modal.open();
    }
  }
  destroy(): void { this.disposed = true; this.modal?.close(); this.modal = undefined; }
}

class ConversionChoice extends Modal {
  constructor(host: ReferenceBuoysPlugin, private matches: ConversionMatch[], private choose: (match: ConversionMatch) => void) { super(host.app); }
  onOpen(): void {
    this.titleEl.setText(t('选择转换结果', 'Choose a conversion'));
    this.contentEl.createEl('p', { text: t('当前模板有多个匹配结果。', 'The active templates match more than one reference type.') });
    for (const match of this.matches) {
      const button = this.contentEl.createEl('button', { cls: 'reflo-conversion-choice', text: `${match.template} → ${match.replacement}` });
      button.addEventListener('click', () => { this.choose(match); this.close(); });
    }
  }
  onClose(): void { this.contentEl.empty(); }
}
