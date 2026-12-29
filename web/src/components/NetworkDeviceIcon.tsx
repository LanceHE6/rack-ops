import React from 'react';
import type { Theme } from '../theme';
import { getPaletteTokens } from '../styles/tokens';
import type { NetworkNodeDeviceType } from '../types/networkTopology';

interface IconPalette {
  bodyTop: string;
  bodyFront: string;
  bodySide: string;
  stroke: string;
  detail: string;
  accent: string;
  accentSoft: string;
}

function getIconPalette(accent: string, theme: Theme): IconPalette {
  const p = getPaletteTokens(theme);
  return {
    bodyTop: theme === 'light' ? p.bgCard : p.surfaceRaised,
    bodyFront: theme === 'light' ? p.bgSlot : p.bgCard,
    bodySide: theme === 'light' ? p.borderSubtle : p.bgSlot,
    stroke: accent,
    detail: theme === 'light' ? p.textSecondary : p.textSecondary,
    accent,
    accentSoft: theme === 'light' ? `${accent}1A` : `${accent}24`,
  };
}

/**
 * 返回纯 SVG 内部图形字符串（viewBox 0 0 64 48），供 React 组件与 SVG/PNG 导出 1:1 复用，
 * 视觉风格对标 net-topo-svg 现代网络设备矢量图标。
 */
export function buildDeviceIconInnerSvg(
  type: NetworkNodeDeviceType,
  accent: string,
  theme: Theme,
): string {
  const p = getIconPalette(accent, theme);

  switch (type) {
    case 'switch':
      // 2.5D 机架交换机：顶面双向转发箭头 + 前面板端口阵列
      return [
        `<polygon points="10,16 32,6 54,16 32,26" fill="${p.bodyTop}" stroke="${p.stroke}" stroke-width="1.6" stroke-linejoin="round" />`,
        `<polygon points="10,16 32,26 32,38 10,28" fill="${p.bodyFront}" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round" />`,
        `<polygon points="54,16 32,26 32,38 54,28" fill="${p.bodySide}" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round" />`,
        // 顶面交叉双向交换箭头
        `<path d="M23,14 L34,14 M31,11.5 L34,14 L31,16.5" fill="none" stroke="${p.accent}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />`,
        `<path d="M41,18 L30,18 M33,15.5 L30,18 L33,20.5" fill="none" stroke="${p.accent}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />`,
        // 前面板端口小格子
        `<rect x="14" y="23" width="3.5" height="3.2" rx="0.6" fill="${p.accent}" opacity="0.85" />`,
        `<rect x="19" y="25.2" width="3.5" height="3.2" rx="0.6" fill="${p.accent}" opacity="0.85" />`,
        `<rect x="24" y="27.4" width="3.5" height="3.2" rx="0.6" fill="${p.detail}" opacity="0.7" />`,
        `<rect x="37" y="27.4" width="3.5" height="3.2" rx="0.6" fill="${p.accent}" opacity="0.85" />`,
        `<rect x="42" y="25.2" width="3.5" height="3.2" rx="0.6" fill="${p.accent}" opacity="0.85" />`,
        `<rect x="47" y="23" width="3.5" height="3.2" rx="0.6" fill="${p.detail}" opacity="0.7" />`,
      ].join('');

    case 'server':
      // 现代双层机架服务器：带硬盘槽与状态指示灯
      return [
        `<rect x="10" y="8" width="44" height="14" rx="3" fill="${p.bodyTop}" stroke="${p.stroke}" stroke-width="1.5" />`,
        `<rect x="10" y="26" width="44" height="14" rx="3" fill="${p.bodyFront}" stroke="${p.stroke}" stroke-width="1.5" />`,
        // 上层机箱面板细节
        `<circle cx="16" cy="15" r="2" fill="${p.accent}" />`,
        `<rect x="22" y="13" width="12" height="4" rx="1" fill="${p.accentSoft}" stroke="${p.detail}" stroke-width="0.8" />`,
        `<line x1="38" y1="13" x2="49" y2="13" stroke="${p.detail}" stroke-width="1.4" stroke-linecap="round" />`,
        `<line x1="38" y1="17" x2="46" y2="17" stroke="${p.detail}" stroke-width="1.4" stroke-linecap="round" />`,
        // 下层机箱面板细节
        `<circle cx="16" cy="33" r="2" fill="${p.accent}" />`,
        `<rect x="22" y="31" width="12" height="4" rx="1" fill="${p.accentSoft}" stroke="${p.detail}" stroke-width="0.8" />`,
        `<line x1="38" y1="31" x2="49" y2="31" stroke="${p.detail}" stroke-width="1.4" stroke-linecap="round" />`,
        `<line x1="38" y1="35" x2="46" y2="35" stroke="${p.detail}" stroke-width="1.4" stroke-linecap="round" />`,
      ].join('');

    case 'storage':
      // 磁盘阵列 / SAN 存储圆柱叠层图标
      return [
        `<path d="M14,13 L14,35 C14,39 22,42 32,42 C42,42 50,39 50,35 L50,13" fill="${p.bodyFront}" stroke="${p.stroke}" stroke-width="1.6" />`,
        `<ellipse cx="32" cy="13" rx="18" ry="6" fill="${p.bodyTop}" stroke="${p.stroke}" stroke-width="1.6" />`,
        `<path d="M14,21 C14,25 22,28 32,28 C42,28 50,25 50,21" fill="none" stroke="${p.stroke}" stroke-width="1.3" opacity="0.8" />`,
        `<path d="M14,29 C14,33 22,36 32,36 C42,36 50,33 50,29" fill="none" stroke="${p.stroke}" stroke-width="1.3" opacity="0.8" />`,
        `<circle cx="43" cy="23.5" r="1.6" fill="${p.accent}" />`,
        `<circle cx="43" cy="31.5" r="1.6" fill="${p.accent}" />`,
        `<circle cx="43" cy="38.2" r="1.6" fill="${p.accent}" />`,
      ].join('');

    case 'external':
      // 核心路由器 / 外部网关（经典圆柱路由器 + 十字四向路由箭头）
      return [
        `<path d="M12,16 L12,33 C12,38 21,42 32,42 C43,42 52,38 52,33 L52,16" fill="${p.bodyFront}" stroke="${p.stroke}" stroke-width="1.6" />`,
        `<ellipse cx="32" cy="16" rx="20" ry="8" fill="${p.bodyTop}" stroke="${p.stroke}" stroke-width="1.6" />`,
        // 顶面四向路由箭头
        `<path d="M22,16 L42,16 M32,10.5 L32,21.5" fill="none" stroke="${p.accent}" stroke-width="1.5" stroke-linecap="round" />`,
        `<path d="M24.5,13.5 L21.5,16 L24.5,18.5 M39.5,13.5 L42.5,16 L39.5,18.5" fill="none" stroke="${p.accent}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />`,
        `<circle cx="32" cy="32" r="2.2" fill="${p.accent}" />`,
        `<circle cx="24" cy="31" r="1.5" fill="${p.detail}" />`,
        `<circle cx="40" cy="31" r="1.5" fill="${p.detail}" />`,
      ].join('');

    default:
      // 其他网络设备 / 防火墙模块
      return [
        `<rect x="12" y="9" width="40" height="30" rx="5" fill="${p.bodyTop}" stroke="${p.stroke}" stroke-width="1.6" />`,
        `<rect x="17" y="14" width="30" height="20" rx="2.5" fill="${p.bodyFront}" stroke="${p.detail}" stroke-width="1" />`,
        `<circle cx="24" cy="24" r="3" fill="${p.accent}" />`,
        `<line x1="30" y1="21" x2="42" y2="21" stroke="${p.accent}" stroke-width="1.6" stroke-linecap="round" />`,
        `<line x1="30" y1="27" x2="39" y2="27" stroke="${p.detail}" stroke-width="1.6" stroke-linecap="round" />`,
      ].join('');
  }
}

interface Props {
  type: NetworkNodeDeviceType;
  accent: string;
  theme: Theme;
  className?: string;
}

export function NetworkDeviceIcon({ type, accent, theme, className = 'w-14 h-10' }: Props) {
  const inner = buildDeviceIconInnerSvg(type, accent, theme);
  return (
    <svg
      viewBox="0 0 64 48"
      className={className}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}
