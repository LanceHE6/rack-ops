/**
 * 3D 配色：类型色与状态灯色。
 *
 * 约定：
 * - 类型色只用于设备底部的类型条与图例，不整块着色；
 * - 状态灯的四种颜色表示健康状态（严重/告警/离线/正常）。
 */
export const TYPE_COLOR: Record<string, number> = {
  server: 0x38bdf8,
  switch: 0x34d399,
  storage: 0xfbbf24,
  other: 0xc084fc,
};

export const TYPE_COLOR_LIGHT: Record<string, number> = {
  server: 0x0284c7,
  switch: 0x059669,
  storage: 0xd97706,
  other: 0x7c3aed,
};

export type StatusKind = 'critical' | 'warning' | 'offline' | 'unknown' | 'ok';

/** 类型色：只用于设备底部的类型条与图例 */
export function typeColor(type: string, light: boolean): number {
  const pal = light ? TYPE_COLOR_LIGHT : TYPE_COLOR;
  return pal[type] ?? pal.server;
}

/** 状态灯配色：红=严重告警 黄=告警 灰=离线 绿=正常 */
export function statusKindColor(kind: StatusKind, light: boolean): number {
  switch (kind) {
    case 'critical':
      return light ? 0xdc2626 : 0xef4444;
    case 'warning':
      return light ? 0xd97706 : 0xfbbf24;
    case 'offline':
      return light ? 0x94a3b8 : 0x5a6779;
    case 'unknown':
      return light ? 0x94a3b8 : 0x64748b;
    default:
      return light ? 0x16a34a : 0x22c55e;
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
