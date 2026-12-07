import type { Theme } from '../theme';
import type {
  BuildTopologySvgOptions,
  ComputedLinkGeometry,
  ExportTopologyOptions,
  LayoutNodeBox,
  NetworkLinkStatus,
  NetworkNodeDeviceType,
  NetworkPlane,
  NetworkTopologyLink,
  TopologyThemeTokens,
} from '../types/networkTopology';
import { computeLinkGeometries, computeTopologyStats, wrapTextToWidth } from './networkTopoGraph';
import { buildDeviceIconInnerSvg } from '../components/NetworkDeviceIcon';

const SANS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
const MONO_FONT_STACK =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

export function getTopologyThemeTokens(theme: Theme): TopologyThemeTokens {
  if (theme === 'light') {
    return {
      theme: 'light',
      canvasBg: '#eef3fa',
      gridLine: 'rgba(2,132,199,0.12)',
      zoneBg: 'rgba(255,255,255,0.78)',
      zoneBorder: 'rgba(2,132,199,0.28)',
      zoneHeaderBg: 'rgba(241,245,249,0.92)',
      zoneTitle: '#0f172a',
      zoneSubtitle: '#475569',
      cardFill: '#ffffff',
      cardGradTop: '#ffffff',
      cardGradBottom: '#f4f7fb',
      cardBorder: '#cbd5e1',
      cardBorderHover: '#0284c7',
      textPrimary: '#0f172a',
      textSecondary: '#475569',
      textMuted: '#64748b',
      badgeBg: '#f1f5f9',
      badgeBorder: '#cbd5e1',
      labelBg: '#ffffff',
      labelBorder: '#cbd5e1',
      labelText: '#0f172a',
      legendBg: 'rgba(255,255,255,0.94)',
      legendBorder: 'rgba(2,132,199,0.28)',
      pathHighlight: '#0284c7',
      searchHighlight: '#d97706',
      selectionHighlight: '#0369a1',
      typeAccents: {
        switch: '#047857',
        server: '#0369a1',
        storage: '#b45309',
        other: '#6d28d9',
        external: '#475569',
      },
      statusColors: {
        online: '#16a34a',
        offline: '#dc2626',
        unknown: '#64748b',
        ok: '#16a34a',
        warning: '#d97706',
        critical: '#dc2626',
      },
      linkColors: {
        fault: '#dc2626',
        reserved: '#d97706',
        fiber: '#0891b2',
        dac: '#7c3aed',
        copper: '#059669',
        uplink: '#0284c7',
        default: '#2563eb',
      },
    };
  }

  return {
    theme: 'dark',
    canvasBg: '#060911',
    gridLine: 'rgba(56,189,248,0.08)',
    zoneBg: 'rgba(15,23,42,0.55)',
    zoneBorder: 'rgba(56,189,248,0.28)',
    zoneHeaderBg: 'rgba(30,41,59,0.72)',
    zoneTitle: '#e2e8f0',
    zoneSubtitle: '#94a3b8',
    cardFill: '#0f172a',
    cardGradTop: '#162033',
    cardGradBottom: '#0d1424',
    cardBorder: '#334155',
    cardBorderHover: '#38bdf8',
    textPrimary: '#f1f5f9',
    textSecondary: '#94a3b8',
    textMuted: '#64748b',
    badgeBg: '#1e293b',
    badgeBorder: '#334155',
    labelBg: '#0f172a',
    labelBorder: '#334155',
    labelText: '#e2e8f0',
    legendBg: 'rgba(15,23,42,0.92)',
    legendBorder: 'rgba(56,189,248,0.28)',
    pathHighlight: '#38bdf8',
    searchHighlight: '#fbbf24',
    selectionHighlight: '#38bdf8',
    typeAccents: {
      switch: '#34d399',
      server: '#38bdf8',
      storage: '#fbbf24',
      other: '#c084fc',
      external: '#94a3b8',
    },
    statusColors: {
      online: '#22c55e',
      offline: '#ef4444',
      unknown: '#64748b',
      ok: '#22c55e',
      warning: '#f59e0b',
      critical: '#ef4444',
    },
    linkColors: {
      fault: '#f87171',
      reserved: '#fbbf24',
      fiber: '#22d3ee',
      dac: '#c084fc',
      copper: '#34d399',
      uplink: '#38bdf8',
      default: '#60a5fa',
    },
  };
}

export function getLinkColor(link: NetworkTopologyLink, tokens: TopologyThemeTokens): string {
  if (link.status === 'fault') return tokens.linkColors.fault;
  if (link.status === 'reserved') return tokens.linkColors.reserved;
  const cable = (link.cable_kind || '').toLowerCase();
  if (cable === 'om3' || cable === 'om4' || cable === 'mpo' || cable === 'fiber' || cable === 'lc') {
    return tokens.linkColors.fiber;
  }
  if (cable === 'dac') return tokens.linkColors.dac;
  if (cable === 'cat6' || cable === 'cat6a' || cable === 'cat5e' || cable === 'copper') {
    return tokens.linkColors.copper;
  }
  if (link.network_plane === 'uplink') return tokens.linkColors.uplink;
  return tokens.linkColors.default;
}

export function getDeviceTypeLabel(type: NetworkNodeDeviceType): string {
  switch (type) {
    case 'switch':
      return '交换机';
    case 'server':
      return '服务器';
    case 'storage':
      return '存储';
    case 'external':
      return '外部端点';
    default:
      return '其他设备';
  }
}

export function getNetworkPlaneLabel(plane: NetworkPlane): string {
  switch (plane) {
    case 'business':
      return '业务网';
    case 'mgmt':
      return '管理网';
    case 'bmc':
      return 'BMC 带外';
    case 'storage':
      return '存储网';
    case 'uplink':
      return '上联';
    default:
      return plane;
  }
}

export function getLinkStatusLabel(status: NetworkLinkStatus): string {
  switch (status) {
    case 'up':
      return '正常';
    case 'reserved':
      return '预留';
    case 'fault':
      return '故障';
    default:
      return status;
  }
}

/** 转义动态文本与属性值中的 XML 特殊字符，并清除非法 XML 控制字符 */
export function escapeXml(raw: unknown): string {
  const str = String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeHexOrFallback(color: string | undefined, fallback: string): string {
  const c = (color || '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(c)) return c;
  return fallback;
}

function getNodeStatusDotColor(box: LayoutNodeBox, tokens: TopologyThemeTokens): string {
  const { node } = box;
  if (node.kind === 'external') return tokens.typeAccents.external;
  if (node.online_status === 'offline' || node.health_status === 'critical') {
    return tokens.statusColors.critical;
  }
  if (node.health_status === 'warning') return tokens.statusColors.warning;
  if (node.online_status === 'online') return tokens.statusColors.online;
  return tokens.statusColors.unknown;
}

function shiftPathD(d: string, dx: number, dy: number): string {
  if (dx === 0 && dy === 0) return d;
  // Path 格式固定为 M x y C x1 y1, x2 y2, x3 y3
  return d.replace(
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g,
    (_m, xStr, yStr) => `${(parseFloat(xStr) + dx).toFixed(1)} ${(parseFloat(yStr) + dy).toFixed(1)}`,
  );
}

/**
 * 纯字符串生成自包含网络拓扑 SVG（不依赖 document/DOMParser，可直接运行于 Node 单元测试），
 * 严禁包含 `<foreignObject>` 或任何外部 URL。
 */
export function buildTopologySvgString(options: BuildTopologySvgOptions): string {
  const {
    layout,
    links,
    theme,
    title = 'RackOps 网络拓扑图',
    showLinkLabels = false,
    highlightedNodeKeys,
    highlightedLinkIds,
    selectedNodeKey = null,
    selectedLinkId = null,
    dimUnrelated = false,
    includeLegend = true,
  } = options;

  const tokens = getTopologyThemeTokens(theme);
  const hlNodes = highlightedNodeKeys ? new Set(highlightedNodeKeys) : new Set<string>();
  const hlLinks = highlightedLinkIds ? new Set(highlightedLinkIds) : new Set<number>();

  const headerH = 56;
  const legendH = includeLegend ? 46 : 0;
  const padX = 24;
  const padY = 16;

  const isEmpty = layout.nodes.length === 0;
  const contentW = isEmpty ? 640 : layout.bounds.width + padX * 2;
  const contentH = isEmpty ? 360 : layout.bounds.height + headerH + legendH + padY * 2;

  const W = Math.max(640, Math.ceil(contentW));
  const H = Math.max(360, Math.ceil(contentH));

  const offsetX = isEmpty ? 0 : padX - layout.bounds.minX;
  const offsetY = isEmpty ? 0 : headerH + padY - layout.bounds.minY;

  const computedStats =
    options.stats ??
    computeTopologyStats(
      layout.nodes.map((b) => b.node),
      links,
    );

  const geometries: ComputedLinkGeometry[] =
    options.linkGeometries ?? computeLinkGeometries(links, layout.nodeMap, layout.mode);

  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8"?>');
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
  );

  // 内嵌 <style>（不依赖页面 Tailwind CSS，无外部引用）
  parts.push(
    `<style>` +
      `text{font-family:${SANS_FONT_STACK};}` +
      `.topo-mono{font-family:${MONO_FONT_STACK};}` +
      `.topo-title{font-size:16px;font-weight:700;fill:${tokens.textPrimary};}` +
      `.topo-stats{font-size:12px;font-weight:500;fill:${tokens.textSecondary};}` +
      `.topo-zone-title{font-size:13px;font-weight:700;fill:${tokens.zoneTitle};}` +
      `.topo-zone-sub{font-size:11px;font-weight:500;fill:${tokens.zoneSubtitle};}` +
      `.topo-node-title{font-size:12.5px;font-weight:600;fill:${tokens.textPrimary};}` +
      `.topo-node-sub{font-size:11px;font-weight:400;fill:${tokens.textSecondary};}` +
      `.topo-node-mono{font-family:${MONO_FONT_STACK};font-size:11px;font-weight:500;fill:${tokens.textSecondary};}` +
      `.topo-link-label{font-family:${MONO_FONT_STACK};font-size:10px;font-weight:600;fill:${tokens.labelText};}` +
      `.topo-legend-text{font-size:11px;font-weight:500;fill:${tokens.textSecondary};}` +
      `</style>`,
  );

  // 内部渐变与网格背景定义
  parts.push(
    `<defs>` +
      `<linearGradient id="topo-card-grad" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0%" stop-color="${tokens.cardGradTop}" />` +
      `<stop offset="100%" stop-color="${tokens.cardGradBottom}" />` +
      `</linearGradient>` +
      `<pattern id="topo-grid" width="32" height="32" patternUnits="userSpaceOnUse">` +
      `<path d="M 32 0 L 0 0 0 32" fill="none" stroke="${tokens.gridLine}" stroke-width="1" />` +
      `</pattern>` +
      `</defs>`,
  );

  // 全画布背景与网格
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${tokens.canvasBg}" />`);
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#topo-grid)" />`);

  // 顶部标题与统计角标
  const statsSummary =
    `节点 ${computedStats.total_nodes} (设备 ${computedStats.device_nodes} / 外部 ${computedStats.external_nodes})` +
    ` · 链路 ${computedStats.total_links} (正常 ${computedStats.up_links} / 预留 ${computedStats.reserved_links} / 故障 ${computedStats.fault_links})`;

  parts.push(
    `<g id="topo-header">` +
      `<rect x="0" y="0" width="${W}" height="${headerH}" fill="${tokens.zoneHeaderBg}" />` +
      `<line x1="0" y1="${headerH}" x2="${W}" y2="${headerH}" stroke="${tokens.zoneBorder}" stroke-width="1" />` +
      `<text x="20" y="25" class="topo-title">${escapeXml(title)}</text>` +
      `<text x="20" y="44" class="topo-stats">${escapeXml(statsSummary)}</text>` +
      `</g>`,
  );

  if (isEmpty) {
    const boxW = 380;
    const boxH = 110;
    const bx = (W - boxW) / 2;
    const by = (H - legendH - headerH - boxH) / 2 + headerH;
    parts.push(
      `<g id="topo-empty">` +
        `<rect x="${bx}" y="${by}" width="${boxW}" height="${boxH}" rx="12" fill="${tokens.zoneBg}" stroke="${tokens.zoneBorder}" stroke-width="1.2" />` +
        `<text x="${W / 2}" y="${by + 44}" text-anchor="middle" class="topo-title">暂无符合当前筛选条件的拓扑节点</text>` +
        `<text x="${W / 2}" y="${by + 72}" text-anchor="middle" class="topo-stats">请调整筛选维度或在「网口接线」中新增连线</text>` +
        `</g>`,
    );
  } else {
    // 分组 / 层级容器
    parts.push('<g id="topo-zones">');
    for (const z of layout.zones) {
      const zx = (z.x + offsetX).toFixed(1);
      const zy = (z.y + offsetY).toFixed(1);
      const zw = z.width.toFixed(1);
      const zh = z.height.toFixed(1);
      parts.push(
        `<g data-zone-id="${escapeXml(z.id)}">` +
          `<rect x="${zx}" y="${zy}" width="${zw}" height="${zh}" rx="12" fill="${tokens.zoneBg}" stroke="${tokens.zoneBorder}" stroke-width="1.2" />` +
          `<rect x="${zx}" y="${zy}" width="${zw}" height="32" rx="12" fill="${tokens.zoneHeaderBg}" />` +
          `<text x="${(z.x + offsetX + 14).toFixed(1)}" y="${(z.y + offsetY + 21).toFixed(1)}" class="topo-zone-title">${escapeXml(z.title)}</text>` +
          (z.subtitle
            ? `<text x="${(z.x + offsetX + z.width - 14).toFixed(1)}" y="${(z.y + offsetY + 21).toFixed(1)}" text-anchor="end" class="topo-zone-sub">${escapeXml(z.subtitle)}</text>`
            : '') +
          `</g>`,
      );
    }
    parts.push('</g>');

    // 连线层
    parts.push('<g id="topo-links">');
    for (const geom of geometries) {
      const l = geom.link;
      const isHighlighted = hlLinks.has(l.id) || selectedLinkId === l.id;
      const opacity = dimUnrelated && !isHighlighted ? '0.18' : '0.92';
      const strokeColor = isHighlighted && selectedLinkId === l.id ? tokens.selectionHighlight : getLinkColor(l, tokens);
      const strokeWidth = isHighlighted ? (geom.strokeWidth + 1.2).toFixed(1) : geom.strokeWidth.toFixed(1);
      const dashAttr = geom.dashed ? ' stroke-dasharray="6 4"' : '';
      const d = shiftPathD(geom.pathD, offsetX, offsetY);

      parts.push(
        `<g data-link-id="${l.id}" opacity="${opacity}">` +
          (isHighlighted
            ? `<path d="${d}" fill="none" stroke="${tokens.pathHighlight}" stroke-width="${(geom.strokeWidth + 4).toFixed(1)}" stroke-opacity="0.28" stroke-linecap="round" stroke-linejoin="round" />`
            : '') +
          `<path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr} />` +
          `</g>`,
      );
    }
    parts.push('</g>');

    // 独立链路标签层（置于所有连线之上，避开拥挤重叠标签）
    parts.push('<g id="topo-link-labels">');
    for (const geom of geometries) {
      const l = geom.link;
      const isHighlighted = hlLinks.has(l.id) || selectedLinkId === l.id;
      if ((isHighlighted || (showLinkLabels && !geom.labelOccluded)) && geom.labelText) {
        const lx = geom.labelPoint.x + offsetX;
        const ly = geom.labelPoint.y + offsetY;
        const pillW = Math.max(48, geom.labelText.length * 6.8 + 14);
        const pillH = 18;
        parts.push(
          `<rect x="${(lx - pillW / 2).toFixed(1)}" y="${(ly - pillH / 2).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH}" rx="9" fill="${tokens.labelBg}" stroke="${tokens.labelBorder}" stroke-width="1" />` +
            `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle" class="topo-link-label">${escapeXml(geom.labelText)}</text>`,
        );
      }
    }
    parts.push('</g>');

    // 节点图标与文字层（与 React Flow 画布保持 1:1 硬件矢量图标风格）
    parts.push('<g id="topo-nodes">');
    for (const box of layout.nodes) {
      const n = box.node;
      const bx = box.x + offsetX;
      const by = box.y + offsetY;
      const accent = tokens.typeAccents[n.device_type] || tokens.typeAccents.other;
      const statusColor = getNodeStatusDotColor(box, tokens);
      const isSelected = selectedNodeKey === n.key;
      const isHighlighted = hlNodes.has(n.key) || isSelected;
      const opacity = dimUnrelated && !isHighlighted ? '0.26' : '1';
      const borderColor = isSelected
        ? tokens.selectionHighlight
        : isHighlighted
          ? tokens.searchHighlight
          : tokens.cardBorder;
      const borderWidth = isHighlighted ? '2' : '1.4';

      const tileW = 84;
      const tileH = 56;
      const tileX = bx + (box.width - tileW) / 2;
      const tileY = by;

      parts.push(`<g data-node-key="${escapeXml(n.key)}" opacity="${opacity}">`);
      if (isHighlighted) {
        parts.push(
          `<rect x="${(tileX - 3).toFixed(1)}" y="${(tileY - 3).toFixed(1)}" width="${tileW + 6}" height="${tileH + 6}" rx="14" fill="none" stroke="${borderColor}" stroke-width="2" stroke-opacity="0.45" />`,
        );
      }
      parts.push(
        `<rect x="${tileX.toFixed(1)}" y="${tileY.toFixed(1)}" width="${tileW}" height="${tileH}" rx="12" fill="url(#topo-card-grad)" stroke="${borderColor}" stroke-width="${borderWidth}" />`,
      );
      // 顶部类型强调条
      parts.push(
        `<rect x="${(tileX + 12).toFixed(1)}" y="${tileY.toFixed(1)}" width="${tileW - 24}" height="2.6" rx="1.3" fill="${accent}" />`,
      );
      // 右上角状态指示灯
      parts.push(
        `<circle cx="${(tileX + tileW - 10).toFixed(1)}" cy="${(tileY + 10).toFixed(1)}" r="3.6" fill="${statusColor}" />`,
      );
      // 硬件矢量图标（64x48 -> 居中缩放至 62x44）
      const iconX = tileX + (tileW - 62) / 2;
      const iconY = tileY + (tileH - 44) / 2 + 1;
      const iconInner = buildDeviceIconInnerSvg(n.device_type, accent, theme);
      parts.push(
        `<svg x="${iconX.toFixed(1)}" y="${iconY.toFixed(1)}" width="62" height="44" viewBox="0 0 64 48">${iconInner}</svg>`,
      );

      // 居中简洁标题（最多 2 行）与管理 IP
      const nameLines = wrapTextToWidth(n.name || n.key, box.width - 8, 'regular').slice(0, 2);
      const centerX = bx + box.width / 2;
      let textY = tileY + tileH + 15;
      for (const line of nameLines) {
        parts.push(
          `<text x="${centerX.toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" class="topo-node-title">${escapeXml(line)}</text>`,
        );
        textY += 14;
      }

      const ipText = n.mgmt_ip || n.sp_b_ip || n.bmc_ip || (n.kind === 'external' ? 'External' : '');
      if (ipText) {
        parts.push(
          `<text x="${centerX.toFixed(1)}" y="${(textY + 1).toFixed(1)}" text-anchor="middle" class="topo-node-mono">${escapeXml(ipText)}</text>`,
        );
      }

      parts.push('</g>');
    }
    parts.push('</g>');
  }

  // 底部紧凑图例条
  if (includeLegend) {
    const ly = H - legendH;
    const items: { label: string; color: string; dashed?: boolean }[] = [
      { label: '交换机', color: tokens.typeAccents.switch },
      { label: '服务器', color: tokens.typeAccents.server },
      { label: '存储', color: tokens.typeAccents.storage },
      { label: '外部端点', color: tokens.typeAccents.external },
      { label: '光纤', color: tokens.linkColors.fiber },
      { label: '网线', color: tokens.linkColors.copper },
      { label: '预留', color: tokens.linkColors.reserved, dashed: true },
      { label: '故障', color: tokens.linkColors.fault, dashed: true },
    ];
    parts.push(`<g id="topo-legend">`);
    parts.push(
      `<rect x="0" y="${ly}" width="${W}" height="${legendH}" fill="${tokens.legendBg}" />` +
        `<line x1="0" y1="${ly}" x2="${W}" y2="${ly}" stroke="${tokens.legendBorder}" stroke-width="1" />`,
    );
    let lx = 20;
    const cy = ly + legendH / 2;
    for (const item of items) {
      if (lx + 80 > W) break;
      if (item.dashed) {
        parts.push(
          `<line x1="${lx}" y1="${cy}" x2="${lx + 16}" y2="${cy}" stroke="${item.color}" stroke-width="2" stroke-dasharray="4 3" />`,
        );
      } else {
        parts.push(`<circle cx="${lx + 6}" cy="${cy}" r="4.5" fill="${item.color}" />`);
      }
      parts.push(
        `<text x="${lx + 20}" y="${cy + 4}" class="topo-legend-text">${escapeXml(item.label)}</text>`,
      );
      lx += item.label.length * 12 + 34;
    }
    parts.push('</g>');
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/* ---- 浏览器端 SVG / PNG 导出 ---- */

export function buildExportFilename(
  ext: 'svg' | 'png',
  prefix = 'rackops-network-topology',
  dateSuffix?: string,
): string {
  const dateStr = dateSuffix || new Date().toISOString().slice(0, 10);
  return `${prefix}-${dateStr}.${ext}`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export function exportTopologySvg(options: ExportTopologyOptions): string {
  const svgString = buildTopologySvgString(options);
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(svgString, 'image/svg+xml');
    const err = doc.querySelector('parsererror');
    if (err) {
      throw new Error(`导出 SVG XML 校验失败: ${err.textContent || 'parse error'}`);
    }
  }
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const filename = buildExportFilename('svg', options.filenamePrefix, options.dateSuffix);
  triggerBlobDownload(blob, filename);
  return svgString;
}

function parseSvgDimensions(svgString: string): { width: number; height: number } {
  const wMatch = svgString.match(/\bwidth="(\d+(?:\.\d+)?)"/);
  const hMatch = svgString.match(/\bheight="(\d+(?:\.\d+)?)"/);
  const width = Math.max(640, wMatch ? Math.ceil(parseFloat(wMatch[1])) : 640);
  const height = Math.max(360, hMatch ? Math.ceil(parseFloat(hMatch[1])) : 360);
  return { width, height };
}

export async function exportTopologyPng(
  options: ExportTopologyOptions,
): Promise<{ width: number; height: number }> {
  const svgString = buildTopologySvgString(options);
  const { width, height } = parseSvgDimensions(svgString);
  const scale = Math.min(2, 4096 / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`;

  await new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('无法创建 Canvas 2D 上下文'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('PNG 编码失败'));
            return;
          }
          const filename = buildExportFilename('png', options.filenamePrefix, options.dateSuffix);
          triggerBlobDownload(blob, filename);
          resolve();
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => {
      reject(new Error('SVG 渲染为图片失败'));
    };
    img.src = dataUrl;
  });

  return { width: targetW, height: targetH };
}
