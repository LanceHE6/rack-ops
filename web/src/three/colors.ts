import {
  INDUSTRIAL_STEEL_DARK,
  INDUSTRIAL_STEEL_LIGHT,
  getPaletteTokens,
  hexToNumber,
} from '../styles/tokens';

/**
 * 3D 配色：类型色与状态灯色（统一派生自 Industrial Steel 令牌）。
 *
 * 约定：
 * - 类型色只用于设备底部的类型条与图例，不整块着色；
 * - storage（紫灰）与 warning（琥珀黄）彻底拆分；
 * - 状态灯颜色表示健康状态（严重/告警/离线/正常/未知）。
 */
export const TYPE_COLOR: Record<string, number> = {
  server: hexToNumber(INDUSTRIAL_STEEL_DARK.typeAccents.server),
  switch: hexToNumber(INDUSTRIAL_STEEL_DARK.typeAccents.switch),
  storage: hexToNumber(INDUSTRIAL_STEEL_DARK.typeAccents.storage),
  other: hexToNumber(INDUSTRIAL_STEEL_DARK.typeAccents.other),
};

export const TYPE_COLOR_LIGHT: Record<string, number> = {
  server: hexToNumber(INDUSTRIAL_STEEL_LIGHT.typeAccents.server),
  switch: hexToNumber(INDUSTRIAL_STEEL_LIGHT.typeAccents.switch),
  storage: hexToNumber(INDUSTRIAL_STEEL_LIGHT.typeAccents.storage),
  other: hexToNumber(INDUSTRIAL_STEEL_LIGHT.typeAccents.other),
};

export type StatusKind = 'critical' | 'warning' | 'offline' | 'unknown' | 'ok';

/** 类型色：只用于设备底部的类型条与图例 */
export function typeColor(type: string, light: boolean): number {
  const pal = light ? TYPE_COLOR_LIGHT : TYPE_COLOR;
  return pal[type] ?? pal.server;
}

/** 状态灯配色：红=严重告警/离线 黄=告警 灰=未知 绿=正常 */
export function statusKindColor(kind: StatusKind, light: boolean): number {
  const s = getPaletteTokens(light ? 'light' : 'dark').statusColors;
  switch (kind) {
    case 'critical':
      return hexToNumber(s.critical);
    case 'warning':
      return hexToNumber(s.warning);
    case 'offline':
      return hexToNumber(s.offline);
    case 'unknown':
      return hexToNumber(s.unknown);
    default:
      return hexToNumber(s.ok);
  }
}

interface TelemetryLike {
  health_status?: string;
  online_status?: string;
}

/** 由设备遥测推导状态灯颜色 */
export function statusLedColor(dev: { telemetry?: TelemetryLike | null }, light: boolean): number {
  const health = dev.telemetry?.health_status;
  const offline = dev.telemetry?.online_status === 'offline';
  if (health === 'critical') return statusKindColor('critical', light);
  if (health === 'warning') return statusKindColor('warning', light);
  if (offline) return statusKindColor('offline', light);
  if (!dev.telemetry || health === 'unknown') return statusKindColor('unknown', light);
  return statusKindColor('ok', light);
}

/** 十六进制色转 CSS 颜色 */
export function hexColor(c: number): string {
  return `#${c.toString(16).padStart(6, '0')}`;
}
