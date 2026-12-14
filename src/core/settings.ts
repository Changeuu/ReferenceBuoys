import { defaultProfiles, loadProfiles, type ConversionProfile, type DragModifier } from './conversion';
import { isRecord } from './saved-data';
import { cleanGraphFolders } from './graph-scope';
import type { Language } from '../i18n';

export interface Settings {
  language: Language;
  hoverDelay: number;
  previewWidth: number;
  showContext: boolean;
  bodyMathScroll: boolean;
  headingLinks: boolean;
  suggestions: boolean;
  mobileSelectionActions: boolean;
  showReadingBookmark: boolean;
  graphFolders: string[];
  graphSubfolders: boolean;
  penReadingMode: boolean;
  buoySide: 'left' | 'right';
  dragConversion: DragModifier;
  activeConversionProfile: string;
  conversionProfiles: ConversionProfile[];
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'auto',
  hoverDelay: 320, previewWidth: 460, showContext: false, headingLinks: true, bodyMathScroll: true,
  suggestions: true, mobileSelectionActions: true, showReadingBookmark: true, buoySide: 'right', penReadingMode: false,
  graphFolders: [], graphSubfolders: true,
  dragConversion: 'Alt', activeConversionProfile: 'default', conversionProfiles: defaultProfiles()
};

function boundedNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  // Earlier versions accepted numeric strings. Keep those saved values without
  // coercing arrays, booleans or objects into sizes and delays.
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number !== 0 ? Math.max(minimum, Math.min(maximum, number)) : fallback;
}

const booleanValue = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;

/** Preserve the existing { settings: ... } data.json format. Missing fields in
 * older versions receive defaults; unknown or malformed fields never enter the
 * runtime settings object. All mutable profiles/templates are fresh copies. */
export function loadSettings(saved: unknown): Settings {
  const raw = isRecord(saved) && isRecord(saved.settings) ? saved.settings : {};
  const profiles = loadProfiles(raw.conversionProfiles);
  const active = typeof raw.activeConversionProfile === 'string' ? raw.activeConversionProfile : '';
  return {
    language: raw.language === 'zh' || raw.language === 'en' ? raw.language : 'auto',
    hoverDelay: boundedNumber(raw.hoverDelay, DEFAULT_SETTINGS.hoverDelay, 100, 900),
    previewWidth: boundedNumber(raw.previewWidth, DEFAULT_SETTINGS.previewWidth, 320, 760),
    showContext: booleanValue(raw.showContext, DEFAULT_SETTINGS.showContext),
    headingLinks: booleanValue(raw.headingLinks, DEFAULT_SETTINGS.headingLinks),
    bodyMathScroll: booleanValue(raw.bodyMathScroll, DEFAULT_SETTINGS.bodyMathScroll),
    suggestions: booleanValue(raw.suggestions, DEFAULT_SETTINGS.suggestions),
    showReadingBookmark: booleanValue(raw.showReadingBookmark, DEFAULT_SETTINGS.showReadingBookmark),
    graphFolders: cleanGraphFolders(raw.graphFolders),
    graphSubfolders: booleanValue(raw.graphSubfolders, DEFAULT_SETTINGS.graphSubfolders),
    mobileSelectionActions: booleanValue(raw.mobileSelectionActions, DEFAULT_SETTINGS.mobileSelectionActions),
    penReadingMode: booleanValue(raw.penReadingMode, DEFAULT_SETTINGS.penReadingMode),
    buoySide: raw.buoySide === 'left' || raw.buoySide === 'right' ? raw.buoySide : DEFAULT_SETTINGS.buoySide,
    dragConversion: raw.dragConversion === 'off' || raw.dragConversion === 'Alt' || raw.dragConversion === 'Control'
      ? raw.dragConversion : DEFAULT_SETTINGS.dragConversion,
    activeConversionProfile: profiles.some(profile => profile.id === active) ? active : profiles[0].id,
    conversionProfiles: profiles
  };
}
