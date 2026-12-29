export type PaletteTheme = 'dark' | 'light';

export interface PaletteTokens {
  theme: PaletteTheme;
  // 规范 17 个核心语义令牌（与 src/index.css 一一对应）
  bgCanvas: string;
  gridLine: string;
  bgPanel: string;
  bgCard: string;
  bgSlot: string;
  borderDefault: string;
  borderSubtle: string;
  cardShadow: string;
  accentPrimary: string;
  accentSoft: string;
  // 兼容结构化字段（供既有 3D / 拓扑 / 图表消费）
  bg: string;
  bgSubtle: string;
  surface: string;
  surfaceRaised: string;
  surfaceSunken: string;
  border: string;
  borderStrong: string;
  // 文字层级
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  // 主强调色
  primary: string;
  primarySolid: string;
  primaryHover: string;
  // 设备类型色（storage 与 warning 彻底分离）
  typeAccents: {
    server: string;
    switch: string;
    storage: string;
    other: string;
    external: string;
  };
  // 状态色（offline / critical / unknown 三态可辨）
  statusColors: {
    ok: string;
    online: string;
    warning: string;
    critical: string;
    offline: string;
    unknown: string;
  };
  // 拓扑链路色（与 3D 跳线及图例同源，DAC 与 reserved 分离）
  linkColors: {
    fiber: string;
    dac: string;
    copper: string;
    uplink: string;
    default: string;
    reserved: string;
    fault: string;
  };
  // 选中态底色
  selBg: string;
  selBgHover: string;
  // 滚动条
  scrollbarTrack: string;
  scrollbarThumb: string;
  scrollbarThumbHover: string;
  // 2D 地板与点阵
  floorBg: string;
  floorGridDot: string;
  floorBorder: string;
  // 拓扑视图专用派生令牌
  topology: {
    gridLine: string;
    zoneBg: string;
    zoneBorder: string;
    zoneHeaderBg: string;
    cardGradTop: string;
    cardGradBottom: string;
    cardBorderHover: string;
    legendBg: string;
    legendBorder: string;
    minimapMask: string;
    dotGrid: string;
    tileBg: string;
    pathHighlight: string;
    searchHighlight: string;
    selectionHighlight: string;
  };
  // 3D 视图背景与辅助线
  three: {
    sceneBg: string;
    rackGridMajor: string;
    rackGridMinor: string;
    rimLight: string;
    highlight: string;
    highlightHover: string;
    rulerBg: string;
    rulerText: string;
    ledOff: string;
  };
  // 机柜条块固定深色背景（白字对比度 >= 5.17:1）
  deviceBar: {
    server: { bg: string; border: string };
    switch: { bg: string; border: string };
    storage: { bg: string; border: string };
    other: { bg: string; border: string };
  };
}

/**
 * Graphite NOC 深色主题（单一真源，纯 TS 无 DOM 依赖）
 */
export const GRAPHITE_NOC_DARK: PaletteTokens = {
  theme: 'dark',
  bgCanvas: '#0B0E14',
  gridLine: '#171C26',
  bgPanel: '#12161F',
  bgCard: '#161B26',
  bgSlot: '#0F131B',
  borderDefault: '#262E3D',
  borderSubtle: '#1D2432',
  cardShadow: '0 4px 12px rgba(0, 0, 0, 0.25)',
  accentPrimary: '#3B82F6',
  accentSoft: 'rgba(59, 130, 246, 0.14)',

  bg: '#0B0E14',
  bgSubtle: '#12161F',
  surface: '#161B26',
  surfaceRaised: '#1C2230',
  surfaceSunken: '#0F131B',
  border: '#1D2432',
  borderStrong: '#262E3D',
  textPrimary: '#E6EDF3',
  textSecondary: '#8B949E',
  textMuted: '#586170',
  primary: '#3B82F6',
  // 深底实心按钮使用 #2563EB 以保证白字对比度 5.17:1（#3B82F6 配白字仅 3.68:1）
  primarySolid: '#2563EB',
  primaryHover: '#1D4ED8',
  typeAccents: {
    server: '#3B82F6',
    switch: '#10B981',
    storage: '#9A8FD1',
    other: '#8B949E',
    external: '#64748B',
  },
  statusColors: {
    ok: '#10B981',
    online: '#10B981',
    warning: '#F59E0B',
    critical: '#EF4444',
    offline: '#64748B',
    unknown: '#94A3B8',
  },
  linkColors: {
    fiber: '#38BDF8',
    dac: '#9A8FD1',
    copper: '#10B981',
    uplink: '#3B82F6',
    default: '#60A5FA',
    reserved: '#F59E0B',
    fault: '#EF4444',
  },
  selBg: 'rgba(59, 130, 246, 0.14)',
  selBgHover: 'rgba(59, 130, 246, 0.09)',
  scrollbarTrack: '#0F131B',
  scrollbarThumb: '#475569',
  scrollbarThumbHover: '#64748B',
  floorBg: '#0B0E14',
  floorGridDot: '#171C26',
  floorBorder: '#1D2432',
  topology: {
    gridLine: '#171C26',
    zoneBg: 'rgba(18, 22, 31, 0.72)',
    zoneBorder: '#262E3D',
    zoneHeaderBg: 'rgba(22, 27, 38, 0.92)',
    cardGradTop: '#161B26',
    cardGradBottom: '#12161F',
    cardBorderHover: '#3B82F6',
    legendBg: 'rgba(18, 22, 31, 0.94)',
    legendBorder: '#262E3D',
    minimapMask: 'rgba(11, 14, 20, 0.72)',
    dotGrid: '#1F2735',
    tileBg: '#161B26',
    pathHighlight: '#3B82F6',
    searchHighlight: '#F59E0B',
    selectionHighlight: '#3B82F6',
  },
  three: {
    sceneBg: '#0B0E14',
    rackGridMajor: '#262E3D',
    rackGridMinor: '#171C26',
    rimLight: '#60A5FA',
    highlight: '#3B82F6',
    highlightHover: '#60A5FA',
    rulerBg: '#12161F',
    rulerText: '#8B949E',
    ledOff: '#262E3D',
  },
  deviceBar: {
    server: { bg: '#2563EB', border: 'rgba(147, 197, 253, 0.45)' },
    switch: { bg: '#047857', border: 'rgba(110, 231, 183, 0.42)' },
    storage: { bg: '#6D28D9', border: 'rgba(196, 181, 253, 0.42)' },
    other: { bg: '#475569', border: 'rgba(148, 163, 184, 0.42)' },
  },
};

/**
 * Blueprint Slate 浅色主题（单一真源，纯 TS 无 DOM 依赖）
 */
export const BLUEPRINT_SLATE_LIGHT: PaletteTokens = {
  theme: 'light',
  bgCanvas: '#F1F5F9',
  gridLine: '#E2E8F0',
  bgPanel: '#FFFFFF',
  bgCard: '#FFFFFF',
  bgSlot: '#F8FAFC',
  borderDefault: '#CBD5E1',
  borderSubtle: '#E2E8F0',
  cardShadow: '0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04)',
  accentPrimary: '#2563EB',
  accentSoft: 'rgba(37, 99, 235, 0.08)',

  bg: '#F1F5F9',
  bgSubtle: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceRaised: '#F8FAFC',
  surfaceSunken: '#F8FAFC',
  border: '#E2E8F0',
  borderStrong: '#CBD5E1',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#94A3B8',
  primary: '#2563EB',
  primarySolid: '#2563EB',
  primaryHover: '#1D4ED8',
  typeAccents: {
    server: '#2563EB',
    switch: '#059669',
    storage: '#6D28D9',
    other: '#475569',
    external: '#64748B',
  },
  statusColors: {
    ok: '#059669',
    online: '#059669',
    warning: '#D97706',
    critical: '#DC2626',
    offline: '#94A3B8',
    unknown: '#64748B',
  },
  linkColors: {
    fiber: '#0284C7',
    dac: '#6D28D9',
    copper: '#059669',
    uplink: '#2563EB',
    default: '#3B82F6',
    reserved: '#D97706',
    fault: '#DC2626',
  },
  selBg: 'rgba(37, 99, 235, 0.08)',
  selBgHover: 'rgba(37, 99, 235, 0.05)',
  scrollbarTrack: '#F1F5F9',
  scrollbarThumb: '#7E8B9E',
  scrollbarThumbHover: '#64748B',
  floorBg: '#F1F5F9',
  floorGridDot: '#E2E8F0',
  floorBorder: '#E2E8F0',
  topology: {
    gridLine: '#E2E8F0',
    zoneBg: 'rgba(255, 255, 255, 0.85)',
    zoneBorder: '#CBD5E1',
    zoneHeaderBg: '#F8FAFC',
    cardGradTop: '#FFFFFF',
    cardGradBottom: '#F8FAFC',
    cardBorderHover: '#2563EB',
    legendBg: 'rgba(255, 255, 255, 0.94)',
    legendBorder: '#CBD5E1',
    minimapMask: 'rgba(241, 245, 249, 0.72)',
    dotGrid: '#CBD5E1',
    tileBg: '#FFFFFF',
    pathHighlight: '#2563EB',
    searchHighlight: '#D97706',
    selectionHighlight: '#2563EB',
  },
  three: {
    sceneBg: '#F1F5F9',
    rackGridMajor: '#94A3B8',
    rackGridMinor: '#E2E8F0',
    rimLight: '#93C5FD',
    highlight: '#2563EB',
    highlightHover: '#3B82F6',
    rulerBg: '#F8FAFC',
    rulerText: '#475569',
    ledOff: '#94A3B8',
  },
  deviceBar: {
    server: { bg: '#2563EB', border: 'rgba(147, 197, 253, 0.45)' },
    switch: { bg: '#047857', border: 'rgba(110, 231, 183, 0.42)' },
    storage: { bg: '#6D28D9', border: 'rgba(196, 181, 253, 0.42)' },
    other: { bg: '#475569', border: 'rgba(148, 163, 184, 0.42)' },
  },
};

// 兼容别名（避免影响既有 import）
export const INDUSTRIAL_STEEL_DARK = GRAPHITE_NOC_DARK;
export const INDUSTRIAL_STEEL_LIGHT = BLUEPRINT_SLATE_LIGHT;

export function getPaletteTokens(theme: PaletteTheme): PaletteTokens {
  return theme === 'light' ? BLUEPRINT_SLATE_LIGHT : GRAPHITE_NOC_DARK;
}

export function hexToNumber(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}
