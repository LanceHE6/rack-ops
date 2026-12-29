import type { PortBondBrief } from '../types';
import type {
  ComputedLinkGeometry,
  FindNetworkPathsOptions,
  FilteredTopologyResult,
  LayoutMode,
  LayoutNodeBox,
  LayoutZoneBox,
  LinkAnchorPoint,
  MeasuredNodeCard,
  NetworkLinkStatus,
  NetworkPathHop,
  NetworkPathResult,
  NetworkPathSearchResult,
  NetworkTier,
  NetworkTopologyFilterState,
  NetworkTopologyLink,
  NetworkTopologyNode,
  NetworkTopologyStats,
  TopologyLayoutBounds,
  TopologyLayoutResult,
} from '../types/networkTopology';
import {
  formatBondSummary,
  formatPortIP,
  getLinkBondGroupKeys,
  getLinkCollapseBundleKey,
} from './bond';

export const DEFAULT_NETWORK_TOPOLOGY_FILTER: NetworkTopologyFilterState = {
  rowId: null,
  rackId: null,
  deviceType: 'all',
  deviceStatus: 'all',
  hideIsolated: false,
  subnet: '',
  networkPlane: 'all',
  linkStatus: 'all',
  searchQuery: '',
};

const MIN_CARD_WIDTH = 200;
const MAX_CARD_WIDTH = 280;
const HORIZONTAL_BODY_PADDING = 26;
const TITLE_HORIZONTAL_PADDING = 44;
const MIN_CARD_HEIGHT = 78;

const RANK_COL_GAP = 64;
const RANK_BASE_CHANNEL_GAP = 116;
const CLUSTER_GAP_X = 72;
const LEAF_BUS_CHANNEL_W = 68;
const LEAF_BUS_ROW_GAP = 22;
const ISOLATED_MAX_PER_ROW = 5;
const ISOLATED_COL_GAP = 32;
const ISOLATED_ROW_GAP = 24;
const COMPONENT_GAP_Y = 110;

const ZONE_PAD_X = 28;
const ZONE_PAD_TOP = 48;
const ZONE_PAD_BOTTOM = 24;

const RACK_MAX_PER_ROW = 4;
const RACK_GROUP_GAP_X = 112;
const RACK_GROUP_GAP_Y = 84;
const RACK_INNER_GAP_Y = 24;

/* ---- 搜索与筛选 ---- */

export function normalizeQuery(q: string): string {
  return q.trim().toLowerCase();
}

export function matchesNodeSearch(node: NetworkTopologyNode, rawQuery: string): boolean {
  const q = normalizeQuery(rawQuery);
  if (!q) return false;
  const fields: string[] = [
    node.name,
    node.hostname,
    node.mgmt_ip,
    node.sp_b_ip,
    node.bmc_ip,
    node.rack_code,
    node.rack_name,
    node.row_name,
    node.vendor,
    node.model,
    ...(node.subnets || []),
    ...(node.tags || []).map((t) => t.name),
  ];
  return fields.some((f) => f && f.toLowerCase().includes(q));
}

export function matchesLinkSearch(link: NetworkTopologyLink, rawQuery: string): boolean {
  const q = normalizeQuery(rawQuery);
  if (!q) return false;
  const fields: string[] = [
    link.a_port_name,
    link.b_port_name,
    link.cable_label,
    link.cable_kind,
    link.b_external,
    link.vlan,
    link.network_plane,
    link.note,
    link.a_bond_group?.name || '',
    link.a_bond_group?.mlag_id || '',
    link.a_bond_group?.mode || '',
    formatBondSummary(link.a_bond_group),
    link.b_bond_group?.name || '',
    link.b_bond_group?.mlag_id || '',
    link.b_bond_group?.mode || '',
    formatBondSummary(link.b_bond_group),
    ...(link.a_port_ips || []).flatMap((addr) => [addr.ip, formatPortIP(addr), addr.via || '']),
    ...(link.b_port_ips || []).flatMap((addr) => [addr.ip, formatPortIP(addr), addr.via || '']),
  ];
  return fields.some((f) => f && f.toLowerCase().includes(q));
}

export function computeTopologyStats(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
): NetworkTopologyStats {
  const connected = new Set<string>();
  let upLinks = 0;
  let reservedLinks = 0;
  let faultLinks = 0;
  for (const l of links) {
    connected.add(l.source_key);
    connected.add(l.target_key);
    if (l.status === 'up') upLinks += 1;
    else if (l.status === 'reserved') reservedLinks += 1;
    else if (l.status === 'fault') faultLinks += 1;
  }
  let deviceNodes = 0;
  let externalNodes = 0;
  let isolatedDevices = 0;
  for (const n of nodes) {
    if (n.kind === 'external') {
      externalNodes += 1;
    } else {
      deviceNodes += 1;
      if (!connected.has(n.key)) isolatedDevices += 1;
    }
  }
  return {
    total_nodes: nodes.length,
    device_nodes: deviceNodes,
    external_nodes: externalNodes,
    total_links: links.length,
    up_links: upLinks,
    reserved_links: reservedLinks,
    fault_links: faultLinks,
    isolated_devices: isolatedDevices,
  };
}

function matchesDeviceStatus(node: NetworkTopologyNode, status: NetworkTopologyFilterState['deviceStatus']): boolean {
  if (status === 'all') return true;
  if (status === 'online') return node.online_status === 'online';
  if (status === 'offline') return node.online_status === 'offline';
  if (status === 'alert') {
    return node.health_status === 'warning' || node.health_status === 'critical';
  }
  return true;
}

export function filterNetworkTopology(
  allNodes: NetworkTopologyNode[],
  allLinks: NetworkTopologyLink[],
  filter: NetworkTopologyFilterState,
  options?: { filterBySearch?: boolean },
): FilteredTopologyResult {
  const q = normalizeQuery(filter.searchQuery);
  const filterBySearch = Boolean(options?.filterBySearch);

  const hasNodeFilter =
    filter.rowId !== null ||
    filter.rackId !== null ||
    filter.deviceType !== 'all' ||
    filter.deviceStatus !== 'all' ||
    filter.subnet.trim() !== '';

  const hasLinkFilter =
    filter.networkPlane !== 'all' || filter.linkStatus !== 'all';

  const hasStructuralFilter =
    hasNodeFilter || hasLinkFilter || filter.hideIsolated || (filterBySearch && q !== '');

  // 第一步：筛选链路维度条件
  const candidateLinks = allLinks.filter((l) => {
    if (filter.networkPlane !== 'all' && l.network_plane !== filter.networkPlane) return false;
    if (filter.linkStatus !== 'all' && l.status !== filter.linkStatus) return false;
    return true;
  });

  // 预先计算在搜索词下与节点关联的命中链路（当 filterBySearch 启用时使用）
  const searchMatchedNodeRaw = new Set<string>();
  const searchMatchedLinkRaw = new Set<number>();
  if (q) {
    for (const n of allNodes) {
      if (matchesNodeSearch(n, q)) searchMatchedNodeRaw.add(n.key);
    }
    for (const l of candidateLinks) {
      if (matchesLinkSearch(l, q)) {
        searchMatchedLinkRaw.add(l.id);
        searchMatchedNodeRaw.add(l.source_key);
        searchMatchedNodeRaw.add(l.target_key);
      }
    }
  }

  // 第二步：筛选设备节点；外部节点根据 SPEC 4.2 在后续结合有效链路裁剪
  const candidateNodeMap = new Map<string, NetworkTopologyNode>();
  for (const node of allNodes) {
    if (filter.deviceType !== 'all' && node.device_type !== filter.deviceType) {
      continue;
    }
    if (filterBySearch && q && !searchMatchedNodeRaw.has(node.key)) {
      continue;
    }
    if (node.kind === 'external') {
      // 若明确按机排/机柜/网段/设备在线状态筛选，仅当关联链路另一端保留时才保留（除非显式只看 external 且无排/柜/网段/状态冲突）
      if (
        filter.deviceType === 'external' &&
        filter.rowId === null &&
        filter.rackId === null &&
        filter.subnet.trim() === '' &&
        filter.deviceStatus === 'all'
      ) {
        candidateNodeMap.set(node.key, node);
      } else if (filter.deviceType === 'all' || filter.deviceType === 'external') {
        candidateNodeMap.set(node.key, node);
      }
      continue;
    }
    if (filter.rowId !== null && node.row_id !== filter.rowId) continue;
    if (filter.rackId !== null && node.rack_id !== filter.rackId) continue;
    if (!matchesDeviceStatus(node, filter.deviceStatus)) continue;
    if (filter.subnet.trim() !== '' && !(node.subnets || []).includes(filter.subnet.trim())) {
      continue;
    }
    candidateNodeMap.set(node.key, node);
  }

  // 第三步：仅保留两端均在候选节点集内的链路
  let visibleLinks = candidateLinks.filter(
    (l) => candidateNodeMap.has(l.source_key) && candidateNodeMap.has(l.target_key),
  );

  // 第四步：外部节点裁剪与孤立节点隐藏
  const degreeMap = new Map<string, number>();
  for (const l of visibleLinks) {
    degreeMap.set(l.source_key, (degreeMap.get(l.source_key) || 0) + 1);
    degreeMap.set(l.target_key, (degreeMap.get(l.target_key) || 0) + 1);
  }

  const explicitExternalOnly =
    filter.deviceType === 'external' &&
    filter.rowId === null &&
    filter.rackId === null &&
    filter.subnet.trim() === '' &&
    filter.deviceStatus === 'all';

  const visibleNodes: NetworkTopologyNode[] = [];
  const finalNodeKeys = new Set<string>();
  for (const node of allNodes) {
    if (!candidateNodeMap.has(node.key)) continue;
    const deg = degreeMap.get(node.key) || 0;
    if (node.kind === 'external') {
      if (hasStructuralFilter && !explicitExternalOnly && deg === 0) {
        continue;
      }
      if (filter.hideIsolated && deg === 0) {
        continue;
      }
    } else if (filter.hideIsolated && deg === 0) {
      continue;
    }
    visibleNodes.push(node);
    finalNodeKeys.add(node.key);
  }

  // 第五步：最终引用完整性保障（所有链路端点必须在 visibleNodes 中）
  visibleLinks = visibleLinks.filter(
    (l) => finalNodeKeys.has(l.source_key) && finalNodeKeys.has(l.target_key),
  );

  // 第六步：基于最终可见子图计算搜索高亮集合
  const matchedNodeKeys = new Set<string>();
  const matchedLinkIds = new Set<number>();
  if (q) {
    for (const n of visibleNodes) {
      if (matchesNodeSearch(n, q)) matchedNodeKeys.add(n.key);
    }
    for (const l of visibleLinks) {
      if (matchesLinkSearch(l, q)) {
        matchedLinkIds.add(l.id);
        matchedNodeKeys.add(l.source_key);
        matchedNodeKeys.add(l.target_key);
      }
    }
  }

  const stats = computeTopologyStats(visibleNodes, visibleLinks);

  return {
    nodes: visibleNodes,
    links: visibleLinks,
    stats,
    matchedNodeKeys,
    matchedLinkIds,
    hasActiveFilters: hasStructuralFilter || q !== '',
  };
}

/* ---- 路径追踪算法 ---- */

const LINK_STATUS_PRIORITY: Record<NetworkLinkStatus, number> = {
  up: 0,
  reserved: 1,
  fault: 2,
};

function compareRepresentativeLink(a: NetworkTopologyLink, b: NetworkTopologyLink): number {
  const statusDiff =
    (LINK_STATUS_PRIORITY[a.status] ?? 9) - (LINK_STATUS_PRIORITY[b.status] ?? 9);
  if (statusDiff !== 0) return statusDiff;
  const speedA = Math.max(a.a_port_speed_mbps || 0, a.b_port_speed_mbps || 0);
  const speedB = Math.max(b.a_port_speed_mbps || 0, b.b_port_speed_mbps || 0);
  if (speedA !== speedB) return speedB - speedA;
  return a.id - b.id;
}

interface AdjacencyEdge {
  neighbor: string;
  representativeLink: NetworkTopologyLink;
  parallelLinkIds: number[];
}

export function findNetworkPaths(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
  sourceKey: string,
  targetKey: string,
  options?: FindNetworkPathsOptions,
): NetworkPathSearchResult {
  const skipFault = options?.skipFault ?? true;
  const maxPaths = Math.max(1, options?.maxPaths ?? 5);
  const maxDepth = Math.max(1, options?.maxDepth ?? 10);

  const nodeByKey = new Map<string, NetworkTopologyNode>();
  for (const n of nodes) nodeByKey.set(n.key, n);

  if (!sourceKey || !targetKey || !nodeByKey.has(sourceKey) || !nodeByKey.has(targetKey)) {
    return {
      sourceKey,
      targetKey,
      paths: [],
      reachable: false,
      reason: '起点或终点不在当前可见拓扑中',
    };
  }

  // 只有交换机和外部网关/路由器可作为中间转发节点；服务器/存储等终端设备不可充当转发跳点
  const canTransit = (key: string): boolean => {
    const n = nodeByKey.get(key);
    if (!n) return false;
    return n.device_type === 'switch' || n.kind === 'external';
  };

  if (sourceKey === targetKey) {
    return {
      sourceKey,
      targetKey,
      paths: [
        {
          nodeKeys: [sourceKey],
          hops: [],
          linkIds: [],
          hopCount: 0,
          isSelf: true,
        },
      ],
      reachable: true,
    };
  }

  // 按无向节点对聚合并行链路，剔除自环与被禁用的故障链路
  const pairLinks = new Map<string, NetworkTopologyLink[]>();
  for (const l of links) {
    if (!nodeByKey.has(l.source_key) || !nodeByKey.has(l.target_key)) continue;
    if (l.source_key === l.target_key) continue;
    if (skipFault && l.status === 'fault') continue;
    const u = l.source_key < l.target_key ? l.source_key : l.target_key;
    const v = l.source_key < l.target_key ? l.target_key : l.source_key;
    const pairKey = `${u}\0${v}`;
    const list = pairLinks.get(pairKey);
    if (list) list.push(l);
    else pairLinks.set(pairKey, [l]);
  }

  const adj = new Map<string, AdjacencyEdge[]>();
  for (const [pairKey, group] of pairLinks.entries()) {
    const sepIdx = pairKey.indexOf('\0');
    const u = pairKey.slice(0, sepIdx);
    const v = pairKey.slice(sepIdx + 1);
    const sorted = [...group].sort(compareRepresentativeLink);
    const representativeLink = sorted[0];
    const parallelLinkIds = sorted.map((l) => l.id);

    const listU = adj.get(u) || [];
    listU.push({ neighbor: v, representativeLink, parallelLinkIds });
    adj.set(u, listU);

    const listV = adj.get(v) || [];
    listV.push({ neighbor: u, representativeLink, parallelLinkIds });
    adj.set(v, listV);
  }

  // 反向 BFS 计算各可转发节点到 targetKey 的最短跳数，用于剪枝（禁止经由服务器/存储等终端设备中转）
  const distToTarget = new Map<string, number>();
  const rQueue: string[] = [targetKey];
  distToTarget.set(targetKey, 0);
  for (let head = 0; head < rQueue.length; head++) {
    const curr = rQueue[head];
    const d = distToTarget.get(curr)!;
    if (d >= maxDepth) continue;
    const edges = adj.get(curr) || [];
    for (const e of edges) {
      if (distToTarget.has(e.neighbor)) continue;
      if (e.neighbor === sourceKey) {
        distToTarget.set(e.neighbor, d + 1);
      } else if (canTransit(e.neighbor)) {
        distToTarget.set(e.neighbor, d + 1);
        rQueue.push(e.neighbor);
      }
    }
  }

  const shortestDist = distToTarget.get(sourceKey);
  if (shortestDist === undefined || shortestDist > maxDepth) {
    return {
      sourceKey,
      targetKey,
      paths: [],
      reachable: false,
      reason: skipFault
        ? '当前可见拓扑（已跳过故障链路）中两节点间不可达'
        : '当前可见拓扑中两节点间不可达',
    };
  }

  // 对邻接表按到目标距离升序 + 节点 key 字典序排序，确保搜索稳定且优先最短分支
  for (const [k, edges] of adj.entries()) {
    edges.sort((a, b) => {
      const da = distToTarget.get(a.neighbor) ?? Number.MAX_SAFE_INTEGER;
      const db = distToTarget.get(b.neighbor) ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return a.neighbor.localeCompare(b.neighbor);
    });
    adj.set(k, edges);
  }

  // BFS 枚举按跳数升序排列的最多 maxPaths 条简单路径
  interface PartialPath {
    nodeKeys: string[];
    hops: NetworkPathHop[];
  }

  const results: NetworkPathResult[] = [];
  const queue: PartialPath[] = [{ nodeKeys: [sourceKey], hops: [] }];
  const MAX_STATES = 25000;
  let statesExplored = 0;

  for (let head = 0; head < queue.length && results.length < maxPaths; head++) {
    const curr = queue[head];
    const lastNode = curr.nodeKeys[curr.nodeKeys.length - 1];
    const depth = curr.hops.length;
    if (depth >= maxDepth) continue;

    const edges = adj.get(lastNode) || [];
    for (const edge of edges) {
      if (curr.nodeKeys.includes(edge.neighbor)) continue;
      const remDist = distToTarget.get(edge.neighbor);
      if (remDist === undefined || depth + 1 + remDist > maxDepth) continue;

      const nextHop: NetworkPathHop = {
        fromKey: lastNode,
        toKey: edge.neighbor,
        representativeLink: edge.representativeLink,
        parallelLinkIds: edge.parallelLinkIds,
        parallelCount: edge.parallelLinkIds.length,
      };
      const nextNodes = [...curr.nodeKeys, edge.neighbor];
      const nextHops = [...curr.hops, nextHop];

      if (edge.neighbor === targetKey) {
        const linkIds = nextHops.flatMap((h) => h.parallelLinkIds);
        results.push({
          nodeKeys: nextNodes,
          hops: nextHops,
          linkIds,
          hopCount: nextHops.length,
          isSelf: false,
        });
        if (results.length >= maxPaths) break;
      } else if (canTransit(edge.neighbor) && statesExplored < MAX_STATES) {
        statesExplored += 1;
        queue.push({ nodeKeys: nextNodes, hops: nextHops });
      }
    }
  }

  return {
    sourceKey,
    targetKey,
    paths: results,
    reachable: results.length > 0,
    reason: results.length > 0 ? undefined : '未找到满足最大跳数限制的可达路径',
  };
}

/* ---- 保守文本宽度估算 & 零截断多行换行 ---- */

export type TextMeasureVariant = 'title' | 'regular' | 'mono';

function isFullWidthCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3040 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x1f300 && code <= 0x1faff)
  );
}

const NARROW_ASCII = new Set([
  'i', 'l', 'I', 'j', 't', 'f', 'r', '1', '.', ',', ':', ';', '-', '_', ' ', '/', '|', '(', ')', '[', ']', "'", '`',
]);

const WIDE_ASCII = new Set(['W', 'M', 'w', 'm', '@', '%', '&', 'Q', 'O', 'G', 'D', 'H', 'B', 'R']);

export function estimateCharWidth(ch: string, variant: TextMeasureVariant = 'regular'): number {
  const code = ch.codePointAt(0) ?? 0;
  if (isFullWidthCodePoint(code)) {
    if (variant === 'title') return 14.2;
    if (variant === 'mono') return 13.0;
    return 12.8;
  }
  if (variant === 'mono') {
    return 7.8;
  }
  if (variant === 'title') {
    if (WIDE_ASCII.has(ch)) return 11.4;
    if (NARROW_ASCII.has(ch)) return 5.8;
    if (code >= 65 && code <= 90) return 9.6;
    return 8.4;
  }
  if (WIDE_ASCII.has(ch)) return 10.0;
  if (NARROW_ASCII.has(ch)) return 5.2;
  if (code >= 65 && code <= 90) return 8.6;
  return 7.6;
}

export function estimateTextWidth(text: string, variant: TextMeasureVariant = 'regular'): number {
  if (!text) return 0;
  let total = 0;
  for (const ch of text) {
    total += estimateCharWidth(ch, variant);
  }
  // 预留 4% 安全余量，兼容不同 Linux 发行版 CJK/Sans 字体微小差异
  return Math.ceil(total * 1.04);
}

/**
 * 按可用像素宽度自动折行；不设行数上限、不使用省略号，
 * 对超长连续无空格 token 按字符边界强制拆分，确保每行估算宽度 <= maxWidth。
 */
export function wrapTextToWidth(
  text: string,
  maxWidth: number,
  variant: TextMeasureVariant = 'regular',
): string[] {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return [''];

  const safeMaxWidth = Math.max(40, maxWidth);
  if (estimateTextWidth(normalized, variant) <= safeMaxWidth) {
    return [normalized];
  }

  // 在空白与常见分隔符（- _ / . : ,）后切分 token，保持语义可读
  const rawTokens = normalized.split(/(?<=[\s\-_/.:,])|(?=\s)/).filter((t) => t.length > 0);
  const lines: string[] = [];
  let current = '';

  const pushCurrent = () => {
    const trimmed = current.trimEnd();
    if (trimmed.length > 0) lines.push(trimmed);
    current = '';
  };

  for (const token of rawTokens) {
    // 跳过行首纯空白
    if (current === '' && token.trim() === '') continue;

    const candidate = current + token;
    if (estimateTextWidth(candidate.trimEnd(), variant) <= safeMaxWidth) {
      current = candidate;
      continue;
    }

    if (current.trim().length > 0) {
      pushCurrent();
    }

    const cleanToken = token.trimStart();
    if (!cleanToken) continue;

    if (estimateTextWidth(cleanToken, variant) <= safeMaxWidth) {
      current = cleanToken;
      continue;
    }

    // 超长连续无空格 token：逐字符安全拆分
    let chunk = '';
    for (const ch of cleanToken) {
      const nextChunk = chunk + ch;
      if (chunk.length > 0 && estimateTextWidth(nextChunk, variant) > safeMaxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = nextChunk;
      }
    }
    current = chunk;
  }

  if (current.trim().length > 0) {
    pushCurrent();
  }

  return lines.length > 0 ? lines : [normalized];
}

export function measureNodeCard(node: NetworkTopologyNode): MeasuredNodeCard {
  const titleText = node.name || node.hostname || node.key;
  const subtitleParts: string[] = [];
  if (node.kind === 'external') {
    subtitleParts.push('外部端点');
  } else {
    if (node.hostname && node.hostname !== titleText) subtitleParts.push(node.hostname);
    if (node.model) subtitleParts.push(node.model);
    else if (node.vendor) subtitleParts.push(node.vendor);
  }
  const subtitleText = subtitleParts.join(' / ');

  const ipCandidates = [node.mgmt_ip, node.sp_b_ip, node.bmc_ip].filter((v) => Boolean(v));
  const ipLine = ipCandidates.length > 0 ? ipCandidates[0] : '';

  const metaParts: string[] = [];
  if (node.kind === 'device') {
    if (node.rack_code) {
      metaParts.push(node.start_u > 0 ? `${node.rack_code} U${node.start_u}` : node.rack_code);
    }
    if (node.port_total > 0) {
      metaParts.push(`${node.port_used}/${node.port_total} 口`);
    }
  }
  const metaLine = metaParts.join(' / ');

  const naturalTitleNeed = estimateTextWidth(titleText, 'title') + TITLE_HORIZONTAL_PADDING;
  const naturalSubNeed = subtitleText
    ? estimateTextWidth(subtitleText, 'regular') + HORIZONTAL_BODY_PADDING
    : 0;
  const naturalIpNeed = ipLine
    ? estimateTextWidth(ipLine, 'mono') + HORIZONTAL_BODY_PADDING
    : 0;
  const naturalMetaNeed = metaLine
    ? estimateTextWidth(metaLine, 'mono') + HORIZONTAL_BODY_PADDING
    : 0;

  const width = Math.min(
    MAX_CARD_WIDTH,
    Math.max(MIN_CARD_WIDTH, naturalTitleNeed, naturalSubNeed, naturalIpNeed, naturalMetaNeed),
  );

  const maxTitleTextWidth = width - TITLE_HORIZONTAL_PADDING;
  const maxBodyTextWidth = width - HORIZONTAL_BODY_PADDING;

  const titleLines = wrapTextToWidth(titleText, maxTitleTextWidth, 'title');
  const subLines = subtitleText ? wrapTextToWidth(subtitleText, maxBodyTextWidth, 'regular') : [];
  const ipLines = ipLine ? wrapTextToWidth(ipLine, maxBodyTextWidth, 'mono') : [];
  const metaLines = metaLine ? wrapTextToWidth(metaLine, maxBodyTextWidth, 'mono') : [];

  const tagCount = Math.min(3, (node.tags || []).length);
  const topPad = 12;
  const bottomPad = 10;
  const titleBlockH = titleLines.length * 18;
  const subBlockH = subLines.length > 0 ? 4 + subLines.length * 15 : 0;
  const ipBlockH = ipLines.length > 0 ? 5 + ipLines.length * 15 : 0;
  const metaBlockH = metaLines.length > 0 ? 4 + metaLines.length * 15 : 0;
  const tagBlockH = tagCount > 0 ? 20 : 0;

  const height = Math.max(
    MIN_CARD_HEIGHT,
    topPad + titleBlockH + subBlockH + ipBlockH + metaBlockH + tagBlockH + bottomPad,
  );

  const maxTextWidth = Math.max(
    ...titleLines.map((l) => estimateTextWidth(l, 'title')),
    ...subLines.map((l) => estimateTextWidth(l, 'regular')),
    ...ipLines.map((l) => estimateTextWidth(l, 'mono')),
    ...metaLines.map((l) => estimateTextWidth(l, 'mono')),
    0,
  );

  return {
    width,
    height,
    titleLines,
    subtitleText: subLines.join('\n'),
    ipLine: ipLines.join('\n'),
    metaLine: metaLines.join('\n'),
    horizontalPadding: HORIZONTAL_BODY_PADDING,
    maxTextWidth,
  };
}

/* ---- 零重叠排版引擎（tier / rack + 碰撞消解） ---- */

interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectsOverlap(a: RectBox, b: RectBox, margin = 0): boolean {
  return !(
    a.x + a.width + margin <= b.x ||
    b.x + b.width + margin <= a.x ||
    a.y + a.height + margin <= b.y ||
    b.y + b.height + margin <= a.y
  );
}

function resolveNonOverlappingPosition(
  candidate: RectBox,
  placed: RectBox[],
  minXBound: number,
  maxRowX: number,
  marginX = 24,
  marginY = 24,
): { x: number; y: number } {
  let x = candidate.x;
  let y = candidate.y;
  const maxIter = 500;

  for (let iter = 0; iter < maxIter; iter++) {
    const probe: RectBox = { x, y, width: candidate.width, height: candidate.height };
    let blocker: RectBox | null = null;
    for (const box of placed) {
      if (rectsOverlap(probe, box, marginX > 0 ? Math.min(marginX, marginY) : 0)) {
        blocker = box;
        break;
      }
    }
    if (!blocker) {
      return { x, y };
    }
    const nextX = blocker.x + blocker.width + marginX;
    if (nextX + candidate.width <= maxRowX) {
      x = nextX;
    } else {
      x = minXBound;
      y = blocker.y + blocker.height + marginY;
    }
  }
  return { x, y };
}

function compareRackCodeNatural(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function compareNodeNatural(a: NetworkTopologyNode, b: NetworkTopologyNode): number {
  const rc = compareRackCodeNatural(a.rack_code || '', b.rack_code || '');
  if (rc !== 0) return rc;
  if (a.start_u !== b.start_u) return b.start_u - a.start_u;
  return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
}

interface LeafCluster {
  id: string;
  parentKeys: string[];
  nodes: NetworkTopologyNode[];
  isBus: boolean; // >= 3 leaves -> 2-column vertical bus with central trunk
  width: number;
  height: number;
  leftCol: NetworkTopologyNode[];
  rightCol: NetworkTopologyNode[];
  leftColW: number;
  rightColW: number;
}

/**
 * 纯连通性驱动的无分层拓扑自动布局（不生成任何汇聚/SAN/计算分组框）：
 * 1. 按连通分量拆图，孤立节点统一排列在底部网格；
 * 2. 分量内以网关/核心高连通交换机为起点做 BFS 拓扑定阶；
 * 3. 叶节点按父交换机聚簇，>= 3 台叶设备自动排成左右双列 + 中央竖向布线总线，避免连线穿越卡片；
 * 4. 自底向上按子节点重心对齐父节点，并在行间预留随连线密度自适应的水平走线通道。
 */
function computeNetworkAutoLayout(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
  measuredMap: Map<string, MeasuredNodeCard>,
): {
  autoPositions: Map<string, { x: number; y: number }>;
  busMeta: Map<string, { busSide: 'left' | 'right'; busChannelX: number }>;
} {
  const autoPositions = new Map<string, { x: number; y: number }>();
  const busMeta = new Map<string, { busSide: 'left' | 'right'; busChannelX: number }>();

  const nodeByKey = new Map<string, NetworkTopologyNode>();
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) {
    nodeByKey.set(n.key, n);
    adj.set(n.key, new Set());
  }
  for (const l of links) {
    if (l.source_key === l.target_key) continue;
    if (!nodeByKey.has(l.source_key) || !nodeByKey.has(l.target_key)) continue;
    adj.get(l.source_key)!.add(l.target_key);
    adj.get(l.target_key)!.add(l.source_key);
  }

  // 1. 拆分连通分量与孤立节点
  const visited = new Set<string>();
  const components: NetworkTopologyNode[][] = [];
  const isolated: NetworkTopologyNode[] = [];

  for (const n of nodes) {
    if (visited.has(n.key)) continue;
    const deg = adj.get(n.key)?.size || 0;
    if (deg === 0) {
      visited.add(n.key);
      isolated.push(n);
      continue;
    }
    const comp: NetworkTopologyNode[] = [];
    const q: string[] = [n.key];
    visited.add(n.key);
    for (let head = 0; head < q.length; head++) {
      const cur = q[head];
      comp.push(nodeByKey.get(cur)!);
      for (const nb of adj.get(cur) || []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          q.push(nb);
        }
      }
    }
    components.push(comp);
  }

  components.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return a[0].name.localeCompare(b[0].name, 'zh-CN', { numeric: true });
  });
  isolated.sort(compareNodeNatural);

  let globalCursorY = 48;

  // 2. 逐个连通分量排版
  for (const comp of components) {
    const compSet = new Set(comp.map((n) => n.key));

    // 选择 BFS 根节点：优先外部网关，其次最高度交换机，否则最高度节点
    const externals = comp.filter((n) => n.kind === 'external');
    const switches = comp.filter((n) => n.device_type === 'switch');
    let roots: NetworkTopologyNode[] = [];
    if (externals.length > 0) {
      roots = [...externals].sort(compareNodeNatural);
    } else if (switches.length > 0) {
      let maxDeg = 0;
      for (const sw of switches) {
        maxDeg = Math.max(maxDeg, adj.get(sw.key)?.size || 0);
      }
      roots = switches
        .filter((sw) => (adj.get(sw.key)?.size || 0) >= Math.max(1, maxDeg - 1))
        .sort(compareNodeNatural);
      if (roots.length === 0) roots = [switches[0]];
    } else {
      const sortedByDeg = [...comp].sort((a, b) => {
        const da = adj.get(a.key)?.size || 0;
        const db = adj.get(b.key)?.size || 0;
        if (db !== da) return db - da;
        return compareNodeNatural(a, b);
      });
      roots = [sortedByDeg[0]];
    }

    const rankOf = new Map<string, number>();
    const bfsQ: string[] = [];
    for (const r of roots) {
      rankOf.set(r.key, 0);
      bfsQ.push(r.key);
    }
    for (let head = 0; head < bfsQ.length; head++) {
      const cur = bfsQ[head];
      const curRank = rankOf.get(cur)!;
      const nbs = Array.from(adj.get(cur) || []).sort((a, b) =>
        compareNodeNatural(nodeByKey.get(a)!, nodeByKey.get(b)!),
      );
      for (const nb of nbs) {
        if (!compSet.has(nb) || rankOf.has(nb)) continue;
        rankOf.set(nb, curRank + 1);
        bfsQ.push(nb);
      }
    }

    // 按 rank 分组
    let maxRank = 0;
    for (const r of rankOf.values()) maxRank = Math.max(maxRank, r);
    const rankBuckets: NetworkTopologyNode[][] = Array.from({ length: maxRank + 1 }, () => []);
    for (const n of comp) {
      const r = rankOf.get(n.key) ?? maxRank;
      rankBuckets[r].push(n);
    }

    // 识别末层叶节点（无更深子节点，且存在多个叶设备）：按父节点聚簇以消除长横排或跨行遮挡
    const bottomRank = maxRank;
    const useLeafClusters =
      bottomRank >= 1 &&
      rankBuckets[bottomRank].length >= 4 &&
      rankBuckets[bottomRank].every((n) => n.device_type !== 'switch');

    const upperRankEnd = useLeafClusters ? bottomRank - 1 : bottomRank;

    // 对上层各 rank 做自顶向下重心排序以减少连线交叉
    const tempCenterX = new Map<string, number>();
    for (let r = 0; r <= upperRankEnd; r++) {
      const row = rankBuckets[r];
      row.sort((a, b) => {
        if (r > 0) {
          const bary = (n: NetworkTopologyNode): number | null => {
            const parents = Array.from(adj.get(n.key) || []).filter(
              (k) => (rankOf.get(k) ?? 999) < r && tempCenterX.has(k),
            );
            if (parents.length === 0) return null;
            return parents.reduce((s, k) => s + tempCenterX.get(k)!, 0) / parents.length;
          };
          const ba = bary(a);
          const bb = bary(b);
          if (ba !== null && bb !== null && Math.abs(ba - bb) > 1) return ba - bb;
          if (ba !== null && bb === null) return -1;
          if (ba === null && bb !== null) return 1;
        }
        return compareNodeNatural(a, b);
      });
      let cx = 0;
      for (const n of row) {
        const m = measuredMap.get(n.key)!;
        tempCenterX.set(n.key, cx + m.width / 2);
        cx += m.width + RANK_COL_GAP;
      }
    }

    // 计算每个 rank 的水平排布（若启用叶聚簇，则先排叶聚簇，再自底向上按子树重心对齐父节点）
    const nodeX = new Map<string, number>();
    const nodeY = new Map<string, number>();

    const rankTopY = new Map<number, number>();
    const rankHeight = new Map<number, number>();

    // 计算各行高度
    for (let r = 0; r <= upperRankEnd; r++) {
      let h = MIN_CARD_HEIGHT;
      for (const n of rankBuckets[r]) {
        h = Math.max(h, measuredMap.get(n.key)!.height);
      }
      rankHeight.set(r, h);
    }

    // 计算相邻行之间的跨行连线数量，动态放大通道高度，保证错层走线清爽不拥挤
    const interRankLinkCounts = new Map<number, number>();
    for (const l of links) {
      if (!compSet.has(l.source_key) || !compSet.has(l.target_key)) continue;
      const ra = rankOf.get(l.source_key);
      const rb = rankOf.get(l.target_key);
      if (ra === undefined || rb === undefined || ra === rb) continue;
      const low = Math.min(ra, rb);
      interRankLinkCounts.set(low, (interRankLinkCounts.get(low) || 0) + 1);
    }

    let yCursor = globalCursorY;
    for (let r = 0; r <= upperRankEnd; r++) {
      rankTopY.set(r, yCursor);
      const linkCount = interRankLinkCounts.get(r) || 0;
      const channelGap = Math.min(220, Math.max(RANK_BASE_CHANNEL_GAP, 76 + linkCount * 7));
      yCursor += (rankHeight.get(r) || MIN_CARD_HEIGHT) + channelGap;
    }

    let compBottomY = yCursor;

    if (useLeafClusters) {
      const leafNodes = rankBuckets[bottomRank];
      const parentRow = rankBuckets[bottomRank - 1];
      const parentIndex = new Map<string, number>();
      parentRow.forEach((p, idx) => parentIndex.set(p.key, idx));

      // 按主父节点集合聚簇
      const clusterMap = new Map<string, LeafCluster>();
      for (const leaf of leafNodes) {
        const parents = Array.from(adj.get(leaf.key) || [])
          .filter((k) => (rankOf.get(k) ?? -1) === bottomRank - 1)
          .sort((a, b) => (parentIndex.get(a) ?? 999) - (parentIndex.get(b) ?? 999));

        // 单挂归到该父节点；双挂按最小父节点集合归组，使双活节点紧邻两个父交换机之间
        const sig = parents.length > 0 ? parents.slice(0, 2).join('|') : '__other__';
        let c = clusterMap.get(sig);
        if (!c) {
          c = {
            id: sig,
            parentKeys: parents.slice(0, 2),
            nodes: [],
            isBus: false,
            width: 0,
            height: 0,
            leftCol: [],
            rightCol: [],
            leftColW: 0,
            rightColW: 0,
          };
          clusterMap.set(sig, c);
        }
        c.nodes.push(leaf);
      }

      const clusters = Array.from(clusterMap.values());
      clusters.sort((a, b) => {
        const avgIdx = (c: LeafCluster) => {
          if (c.parentKeys.length === 0) return 9999;
          return (
            c.parentKeys.reduce((s, k) => s + (parentIndex.get(k) ?? 0), 0) /
            c.parentKeys.length
          );
        };
        const diff = avgIdx(a) - avgIdx(b);
        if (Math.abs(diff) > 1e-3) return diff;
        return a.id.localeCompare(b.id);
      });

      // 测量每个叶聚簇的几何尺寸
      for (const c of clusters) {
        c.nodes.sort(compareNodeNatural);
        c.isBus = c.nodes.length >= 3;
        if (c.isBus) {
          const half = Math.ceil(c.nodes.length / 2);
          c.leftCol = c.nodes.slice(0, half);
          c.rightCol = c.nodes.slice(half);
          let leftW = 0;
          let leftH = 0;
          c.leftCol.forEach((n, idx) => {
            const m = measuredMap.get(n.key)!;
            leftW = Math.max(leftW, m.width);
            leftH += m.height + (idx > 0 ? LEAF_BUS_ROW_GAP : 0);
          });
          let rightW = 0;
          let rightH = 0;
          c.rightCol.forEach((n, idx) => {
            const m = measuredMap.get(n.key)!;
            rightW = Math.max(rightW, m.width);
            rightH += m.height + (idx > 0 ? LEAF_BUS_ROW_GAP : 0);
          });
          c.leftColW = leftW;
          c.rightColW = rightW;
          c.width = leftW + LEAF_BUS_CHANNEL_W + rightW;
          c.height = Math.max(leftH, rightH);
        } else {
          let w = 0;
          let h = 0;
          c.nodes.forEach((n, idx) => {
            const m = measuredMap.get(n.key)!;
            w += m.width + (idx > 0 ? 28 : 0);
            h = Math.max(h, m.height);
          });
          c.width = w;
          c.height = h;
        }
      }

      // 横向排布叶聚簇并记录每个叶节点坐标
      const leafStartY = yCursor;
      let cx = 60;
      let maxLeafH = 0;
      for (const c of clusters) {
        if (c.isBus) {
          const busX = cx + c.leftColW + LEAF_BUS_CHANNEL_W / 2;
          let ly = leafStartY;
          for (const n of c.leftCol) {
            const m = measuredMap.get(n.key)!;
            // 左列靠右对齐总线，使所有接入总线水平段等长整齐
            nodeX.set(n.key, Math.round(cx + c.leftColW - m.width));
            nodeY.set(n.key, Math.round(ly));
            busMeta.set(n.key, { busSide: 'left', busChannelX: Math.round(busX) });
            ly += m.height + LEAF_BUS_ROW_GAP;
          }
          let ry = leafStartY;
          const rightBaseX = cx + c.leftColW + LEAF_BUS_CHANNEL_W;
          for (const n of c.rightCol) {
            const m = measuredMap.get(n.key)!;
            nodeX.set(n.key, Math.round(rightBaseX));
            nodeY.set(n.key, Math.round(ry));
            busMeta.set(n.key, { busSide: 'right', busChannelX: Math.round(busX) });
            ry += m.height + LEAF_BUS_ROW_GAP;
          }
        } else {
          let nx = cx;
          for (const n of c.nodes) {
            const m = measuredMap.get(n.key)!;
            nodeX.set(n.key, Math.round(nx));
            nodeY.set(n.key, Math.round(leafStartY));
            nx += m.width + 28;
          }
        }
        maxLeafH = Math.max(maxLeafH, c.height);
        cx += c.width + CLUSTER_GAP_X;
      }
      compBottomY = leafStartY + maxLeafH;

      // 自底向上按已摆放子节点重心定位上层各行（并做行内防重叠推开）
      for (let r = upperRankEnd; r >= 0; r--) {
        const row = rankBuckets[r];
        const ry = rankTopY.get(r)!;
        const desired = row.map((n) => {
          const m = measuredMap.get(n.key)!;
          const children = Array.from(adj.get(n.key) || []).filter(
            (k) => (rankOf.get(k) ?? -1) > r && nodeX.has(k),
          );
          let targetCx: number | null = null;
          if (children.length > 0) {
            const sum = children.reduce(
              (acc, k) => acc + nodeX.get(k)! + measuredMap.get(k)!.width / 2,
              0,
            );
            targetCx = sum / children.length;
          }
          return { node: n, width: m.width, targetCx };
        });

        // 无子节点者放右侧顺延
        const knownXs = desired.filter((d) => d.targetCx !== null).map((d) => d.targetCx!);
        let fallbackX = knownXs.length > 0 ? Math.max(...knownXs) + 260 : 200;
        for (const d of desired) {
          if (d.targetCx === null) {
            d.targetCx = fallbackX;
            fallbackX += d.width + RANK_COL_GAP;
          }
        }
        desired.sort((a, b) => a.targetCx! - b.targetCx!);

        // 从左向右消解同层重叠，再整体向期望重心均值微调居中
        const placedX: number[] = [];
        let cursor = -Infinity;
        for (const d of desired) {
          const left = Math.max(cursor, d.targetCx! - d.width / 2);
          placedX.push(left);
          cursor = left + d.width + RANK_COL_GAP;
        }
        const desiredAvg =
          desired.reduce((s, d) => s + d.targetCx!, 0) / Math.max(1, desired.length);
        const actualAvg =
          placedX.reduce((s, lx, i) => s + lx + desired[i].width / 2, 0) /
          Math.max(1, desired.length);
        const shift = desiredAvg - actualAvg;
        let minPlaced = Infinity;
        for (let i = 0; i < desired.length; i++) {
          const fx = Math.round(placedX[i] + shift);
          minPlaced = Math.min(minPlaced, fx);
          nodeX.set(desired[i].node.key, fx);
          nodeY.set(desired[i].node.key, Math.round(ry));
        }
        if (minPlaced < 60) {
          const delta = 60 - minPlaced;
          for (const d of desired) {
            nodeX.set(d.node.key, nodeX.get(d.node.key)! + delta);
          }
        }
      }
    } else {
      // 无叶聚簇的普通分量：每层居中排布
      let maxRowW = 420;
      const rowWidths: number[] = [];
      for (let r = 0; r <= upperRankEnd; r++) {
        const row = rankBuckets[r];
        let w = 0;
        row.forEach((n, idx) => {
          w += measuredMap.get(n.key)!.width + (idx > 0 ? RANK_COL_GAP : 0);
        });
        rowWidths.push(w);
        maxRowW = Math.max(maxRowW, w);
      }
      const centerX = 60 + maxRowW / 2;
      for (let r = 0; r <= upperRankEnd; r++) {
        const row = rankBuckets[r];
        const ry = rankTopY.get(r)!;
        let rx = centerX - rowWidths[r] / 2;
        for (const n of row) {
          const m = measuredMap.get(n.key)!;
          nodeX.set(n.key, Math.round(rx));
          nodeY.set(n.key, Math.round(ry));
          rx += m.width + RANK_COL_GAP;
        }
      }
      compBottomY =
        (rankTopY.get(upperRankEnd) || globalCursorY) +
        (rankHeight.get(upperRankEnd) || MIN_CARD_HEIGHT);
    }

    // 将本分量坐标写入全局结果，并将左边界统一对齐至 >= 60
    let compMinX = Infinity;
    for (const n of comp) {
      compMinX = Math.min(compMinX, nodeX.get(n.key) ?? 60);
    }
    const shiftX = compMinX < 60 ? 60 - compMinX : 0;
    for (const n of comp) {
      const fx = (nodeX.get(n.key) ?? 60) + shiftX;
      const fy = nodeY.get(n.key) ?? globalCursorY;
      autoPositions.set(n.key, { x: fx, y: fy });
      const bm = busMeta.get(n.key);
      if (bm && shiftX !== 0) {
        busMeta.set(n.key, { ...bm, busChannelX: bm.busChannelX + shiftX });
      }
    }

    globalCursorY = compBottomY + COMPONENT_GAP_Y;
  }

  // 3. 孤立节点整齐排在底部网格（无多余层级框）
  if (isolated.length > 0) {
    let isoY = globalCursorY;
    for (let i = 0; i < isolated.length; i += ISOLATED_MAX_PER_ROW) {
      const slice = isolated.slice(i, i + ISOLATED_MAX_PER_ROW);
      let isoX = 60;
      let rowH = 0;
      for (const n of slice) {
        const m = measuredMap.get(n.key)!;
        autoPositions.set(n.key, { x: Math.round(isoX), y: Math.round(isoY) });
        isoX += m.width + ISOLATED_COL_GAP;
        rowH = Math.max(rowH, m.height);
      }
      isoY += rowH + ISOLATED_ROW_GAP;
    }
  }

  return { autoPositions, busMeta };
}

function computeRackAutoLayout(
  nodes: NetworkTopologyNode[],
  measuredMap: Map<string, MeasuredNodeCard>,
): {
  autoPositions: Map<string, { x: number; y: number }>;
  nodeZoneIds: Map<string, string>;
  zoneMeta: Map<
    string,
    { title: string; subtitle: string; kind: 'rack' | 'external'; rowName?: string; rackCode?: string }
  >;
  zoneOrder: string[];
} {
  const autoPositions = new Map<string, { x: number; y: number }>();
  const nodeZoneIds = new Map<string, string>();
  const zoneMeta = new Map<
    string,
    { title: string; subtitle: string; kind: 'rack' | 'external'; rowName?: string; rackCode?: string }
  >();
  const zoneOrder: string[] = [];

  interface RackGroup {
    id: string;
    title: string;
    subtitle: string;
    kind: 'rack' | 'external';
    rowName: string;
    rackCode: string;
    nodes: NetworkTopologyNode[];
    contentWidth: number;
    contentHeight: number;
  }

  const groupsMap = new Map<string, RackGroup>();
  const externalNodes: NetworkTopologyNode[] = [];

  for (const n of nodes) {
    if (n.kind === 'external') {
      externalNodes.push(n);
      continue;
    }
    const rowName = n.row_name || '未分组机排';
    const rackCode = n.rack_code || '未上架';
    const groupId = n.rack_id ? `rack:${n.rack_id}` : `rack:${rowName}:${rackCode}`;
    let g = groupsMap.get(groupId);
    if (!g) {
      g = {
        id: groupId,
        title: rackCode,
        subtitle: n.rack_name && n.rack_name !== rackCode ? `${rowName} / ${n.rack_name}` : rowName,
        kind: 'rack',
        rowName,
        rackCode,
        nodes: [],
        contentWidth: 0,
        contentHeight: 0,
      };
      groupsMap.set(groupId, g);
    }
    g.nodes.push(n);
  }

  const rackGroups = Array.from(groupsMap.values()).sort((a, b) => {
    const r = compareRackCodeNatural(a.rowName, b.rowName);
    if (r !== 0) return r;
    return compareRackCodeNatural(a.rackCode, b.rackCode);
  });

  if (externalNodes.length > 0) {
    rackGroups.unshift({
      id: 'rack:external',
      title: '外部端点',
      subtitle: 'External Gateways',
      kind: 'external',
      rowName: '',
      rackCode: 'EXT',
      nodes: externalNodes,
      contentWidth: 0,
      contentHeight: 0,
    });
  }

  for (const g of rackGroups) {
    g.nodes.sort((a, b) => {
      if (a.start_u !== b.start_u) return b.start_u - a.start_u;
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
    });
    let maxW = 0;
    let totalH = 0;
    g.nodes.forEach((n, idx) => {
      const m = measuredMap.get(n.key)!;
      maxW = Math.max(maxW, m.width);
      totalH += m.height + (idx > 0 ? RACK_INNER_GAP_Y : 0);
    });
    g.contentWidth = maxW;
    g.contentHeight = totalH;

    zoneOrder.push(g.id);
    zoneMeta.set(g.id, {
      title: g.title,
      subtitle: g.subtitle,
      kind: g.kind,
      rowName: g.rowName || undefined,
      rackCode: g.rackCode || undefined,
    });
    for (const n of g.nodes) nodeZoneIds.set(n.key, g.id);
  }

  // 按机排或每行最多 RACK_MAX_PER_ROW 个机柜分组排列
  const groupRows: RackGroup[][] = [];
  let currentBucket: RackGroup[] = [];
  let currentRowName: string | null = null;

  for (const g of rackGroups) {
    if (
      currentBucket.length > 0 &&
      (currentBucket.length >= RACK_MAX_PER_ROW ||
        (g.kind !== 'external' && currentRowName !== null && currentRowName !== g.rowName))
    ) {
      groupRows.push(currentBucket);
      currentBucket = [];
    }
    currentBucket.push(g);
    currentRowName = g.kind === 'external' ? '__external__' : g.rowName;
  }
  if (currentBucket.length > 0) groupRows.push(currentBucket);

  let cursorY = 40;
  for (const rGroups of groupRows) {
    let cursorX = 40;
    let rowMaxZoneH = 0;
    for (const g of rGroups) {
      const zoneW = g.contentWidth + ZONE_PAD_X * 2;
      const zoneH = g.contentHeight + ZONE_PAD_TOP + ZONE_PAD_BOTTOM;
      rowMaxZoneH = Math.max(rowMaxZoneH, zoneH);

      let nodeY = cursorY + ZONE_PAD_TOP;
      for (const n of g.nodes) {
        const m = measuredMap.get(n.key)!;
        const nodeX = cursorX + ZONE_PAD_X + (g.contentWidth - m.width) / 2;
        autoPositions.set(n.key, { x: nodeX, y: Math.round(nodeY) });
        nodeY += m.height + RACK_INNER_GAP_Y;
      }

      cursorX += zoneW + RACK_GROUP_GAP_X;
    }
    cursorY += rowMaxZoneH + RACK_GROUP_GAP_Y;
  }

  return { autoPositions, nodeZoneIds, zoneMeta, zoneOrder };
}

export function computeTopologyLayout(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
  mode: LayoutMode = 'tier',
): TopologyLayoutResult {
  if (nodes.length === 0) {
    return {
      mode,
      nodes: [],
      nodeMap: {},
      zones: [],
      bounds: { minX: 0, minY: 0, maxX: 640, maxY: 360, width: 640, height: 360 },
    };
  }

  const measuredMap = new Map<string, MeasuredNodeCard>();
  for (const n of nodes) {
    measuredMap.set(n.key, measureNodeCard(n));
  }

  let autoPositions: Map<string, { x: number; y: number }>;
  let nodeZoneIds = new Map<string, string>();
  let zoneOrder: string[] = [];
  let busMeta = new Map<string, { busSide: 'left' | 'right'; busChannelX: number }>();
  let getZoneProps: ((zoneId: string) => {
    title: string;
    subtitle?: string;
    kind: 'tier' | 'rack' | 'external';
    tier?: NetworkTier;
    rowName?: string;
    rackCode?: string;
  }) | null = null;

  if (mode === 'rack') {
    const rackRes = computeRackAutoLayout(nodes, measuredMap);
    autoPositions = rackRes.autoPositions;
    nodeZoneIds = rackRes.nodeZoneIds;
    zoneOrder = rackRes.zoneOrder;
    getZoneProps = (zoneId) => {
      const meta = rackRes.zoneMeta.get(zoneId)!;
      return {
        title: meta.title,
        subtitle: meta.subtitle,
        kind: meta.kind,
        rowName: meta.rowName,
        rackCode: meta.rackCode,
      };
    };
  } else {
    const netRes = computeNetworkAutoLayout(nodes, links, measuredMap);
    autoPositions = netRes.autoPositions;
    busMeta = netRes.busMeta;
  }

  const placedBoxes: RectBox[] = [];
  const finalBoxes = new Map<string, LayoutNodeBox>();

  const maxContentX = Math.max(
    1800,
    ...Array.from(autoPositions.values()).map((p) => p.x + MAX_CARD_WIDTH),
  );

  // 全部使用自动布局并做零重叠保底校验（不再使用手动保存坐标）
  for (const n of nodes) {
    const auto = autoPositions.get(n.key) || { x: 40, y: 40 };
    const m = measuredMap.get(n.key)!;
    const resolved = resolveNonOverlappingPosition(
      { x: auto.x, y: auto.y, width: m.width, height: m.height },
      placedBoxes,
      40,
      maxContentX + 400,
      16,
      16,
    );
    const boxRect: RectBox = { x: resolved.x, y: resolved.y, width: m.width, height: m.height };
    placedBoxes.push(boxRect);
    const bm = busMeta.get(n.key);
    finalBoxes.set(n.key, {
      key: n.key,
      node: n,
      x: resolved.x,
      y: resolved.y,
      width: m.width,
      height: m.height,
      zoneId: nodeZoneIds.get(n.key) || 'default',
      hasSavedPosition: false,
      measured: m,
      busSide: bm?.busSide,
      busChannelX: bm?.busChannelX,
    });
  }

  // 仅机柜分组模式生成分组容器包围盒；默认网络拓扑模式不绘制层级框
  const zones: LayoutZoneBox[] = [];
  if (getZoneProps && zoneOrder.length > 0) {
    const zoneMembers = new Map<string, LayoutNodeBox[]>();
    for (const box of finalBoxes.values()) {
      const list = zoneMembers.get(box.zoneId) || [];
      list.push(box);
      zoneMembers.set(box.zoneId, list);
    }

    for (const zoneId of zoneOrder) {
      const members = zoneMembers.get(zoneId);
      if (!members || members.length === 0) continue;
      members.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const b of members) {
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      const props = getZoneProps(zoneId);
      const zx = minX - ZONE_PAD_X;
      const zy = minY - ZONE_PAD_TOP;
      const zw = Math.max(220, maxX - minX + ZONE_PAD_X * 2);
      const zh = maxY - minY + ZONE_PAD_TOP + ZONE_PAD_BOTTOM;
      zones.push({
        id: zoneId,
        title: props.title,
        subtitle: props.subtitle,
        kind: props.kind,
        tier: props.tier,
        rowName: props.rowName,
        rackCode: props.rackCode,
        x: zx,
        y: zy,
        width: zw,
        height: zh,
        nodeKeys: members.map((m) => m.key),
      });
    }
  }

  const layoutNodes = nodes.map((n) => finalBoxes.get(n.key)!);
  const nodeMap: Record<string, LayoutNodeBox> = {};
  for (const b of layoutNodes) nodeMap[b.key] = b;

  const bounds = computeLayoutBounds(layoutNodes, zones);

  return {
    mode,
    nodes: layoutNodes,
    nodeMap,
    zones,
    bounds,
  };
}

export function computeLayoutBounds(
  nodes: LayoutNodeBox[],
  zones: LayoutZoneBox[],
  outerPadding = 40,
): TopologyLayoutBounds {
  if (nodes.length === 0 && zones.length === 0) {
    return { minX: 0, minY: 0, maxX: 640, maxY: 360, width: 640, height: 360 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const z of zones) {
    minX = Math.min(minX, z.x);
    minY = Math.min(minY, z.y);
    maxX = Math.max(maxX, z.x + z.width);
    maxY = Math.max(maxY, z.y + z.height);
  }
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  minX -= outerPadding;
  minY -= outerPadding;
  maxX += outerPadding;
  maxY += outerPadding;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(640, maxX - minX),
    height: Math.max(360, maxY - minY),
  };
}

/* ---- 正交圆角布线引擎：分散端口锚点、错层走线轨道与标签防重叠 ---- */

function evalCubicBezier(
  p0: LinkAnchorPoint,
  p1: LinkAnchorPoint,
  p2: LinkAnchorPoint,
  p3: LinkAnchorPoint,
  t: number,
): LinkAnchorPoint {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

function formatLinkShortLabel(link: NetworkTopologyLink): string {
  const speed = Math.max(link.a_port_speed_mbps || 0, link.b_port_speed_mbps || 0);
  const speedTag =
    speed >= 1000
      ? `${Math.round(speed / 1000)}G`
      : speed > 0
        ? `${speed}M`
        : '';
  const ports = link.b_port_name
    ? `${link.a_port_name || '?'}↔${link.b_port_name}`
    : link.a_port_name || '';
  const parts = [ports, speedTag, link.cable_label].filter((p) => Boolean(p));
  return parts.join(' ');
}

function computeLinkStrokeWidth(link: NetworkTopologyLink): number {
  const speed = Math.max(link.a_port_speed_mbps || 0, link.b_port_speed_mbps || 0);
  if (speed >= 40000) return 2.8;
  if (speed >= 25000) return 2.4;
  if (speed >= 10000) return 2.0;
  return 1.5;
}

type BoxSide = 'top' | 'bottom' | 'left' | 'right';

/** 将折线点序列渲染为带圆角拐点的绝对坐标 SVG Path（仅含 M/L/Q，兼容导出平移） */
function buildRoundedOrthoPath(points: LinkAnchorPoint[], radius = 8): string {
  // 剔除连续重复点或共线冗余中间点
  const clean: LinkAnchorPoint[] = [];
  for (const pt of points) {
    if (
      clean.length === 0 ||
      Math.hypot(pt.x - clean[clean.length - 1].x, pt.y - clean[clean.length - 1].y) > 0.5
    ) {
      clean.push(pt);
    }
  }
  if (clean.length === 0) return '';
  if (clean.length === 1) return `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`;
  if (clean.length === 2) {
    return `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)} L ${clean[1].x.toFixed(1)} ${clean[1].y.toFixed(1)}`;
  }

  const segs: string[] = [`M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`];
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);

    // 若共线或极短，直接直线连接
    const cross = Math.abs(v1x * v2y - v1y * v2x);
    if (len1 < 1 || len2 < 1 || cross < 1e-2) {
      segs.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
      continue;
    }

    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    const pInX = curr.x - (v1x / len1) * r;
    const pInY = curr.y - (v1y / len1) * r;
    const pOutX = curr.x + (v2x / len2) * r;
    const pOutY = curr.y + (v2y / len2) * r;

    segs.push(`L ${pInX.toFixed(1)} ${pInY.toFixed(1)}`);
    segs.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${pOutX.toFixed(1)} ${pOutY.toFixed(1)}`);
  }
  const last = clean[clean.length - 1];
  segs.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return segs.join(' ');
}

function pointAlongPolyline(points: LinkAnchorPoint[], t: number): LinkAnchorPoint {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let total = 0;
  const lengths: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lengths.push(d);
    total += d;
  }
  if (total < 1e-6) return points[0];
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lengths.length; i++) {
    if (target <= lengths[i] || i === lengths.length - 1) {
      const ratio = lengths[i] > 1e-6 ? target / lengths[i] : 0;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * ratio,
        y: points[i].y + (points[i + 1].y - points[i].y) * ratio,
      };
    }
    target -= lengths[i];
  }
  return points[points.length - 1];
}

function hasHorizontalObstacle(
  x1: number,
  x2: number,
  yMin: number,
  yMax: number,
  excludeA: string,
  excludeB: string,
  allBoxes: LayoutNodeBox[],
): boolean {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  for (const b of allBoxes) {
    if (b.key === excludeA || b.key === excludeB) continue;
    if (b.x + b.width > left + 4 && b.x < right - 4 && b.y + b.height > yMin && b.y < yMax) {
      return true;
    }
  }
  return false;
}

export function computeLinkGeometries(
  links: NetworkTopologyLink[],
  nodeMap: Record<string, LayoutNodeBox>,
  mode: LayoutMode = 'tier',
): ComputedLinkGeometry[] {
  const activeLinks = links.filter(
    (l) => Boolean(nodeMap[l.source_key]) && Boolean(nodeMap[l.target_key]),
  );
  const allBoxes = Object.values(nodeMap);

  const pairGroups = new Map<string, NetworkTopologyLink[]>();
  const selfLoopCounters = new Map<string, number>();

  for (const l of activeLinks) {
    if (l.source_key === l.target_key) continue;
    const u = l.source_key < l.target_key ? l.source_key : l.target_key;
    const v = l.source_key < l.target_key ? l.target_key : l.source_key;
    const key = `${u}\0${v}`;
    const arr = pairGroups.get(key) || [];
    arr.push(l);
    pairGroups.set(key, arr);
  }
  for (const arr of pairGroups.values()) arr.sort((a, b) => a.id - b.id);

  // 第一遍：为每条非自环链路确定起止连接边与路由类型，并将端点按边归组以便均匀分散锚点
  interface LinkPlan {
    link: NetworkTopologyLink;
    srcBox: LayoutNodeBox;
    tgtBox: LayoutNodeBox;
    parallelIndex: number;
    parallelTotal: number;
    srcSide: BoxSide;
    tgtSide: BoxSide;
    routeKind: 'vertical' | 'leaf_bus' | 'horizontal_direct' | 'horizontal_arch' | 'rack_same_col' | 'zero_fallback';
    busChannelX?: number;
    corridorKey?: string;
    corridorTop?: number;
    corridorBottom?: number;
  }

  const edgeSlots = new Map<string, Array<{ linkId: number; end: 'src' | 'tgt'; sortKey: number }>>();
  const pushEdgeSlot = (nodeKey: string, side: BoxSide, linkId: number, end: 'src' | 'tgt', sortKey: number) => {
    const k = `${nodeKey}\0${side}`;
    const arr = edgeSlots.get(k) || [];
    arr.push({ linkId, end, sortKey });
    edgeSlots.set(k, arr);
  };

  const plans = new Map<number, LinkPlan>();
  const corridorLinks = new Map<string, LinkPlan[]>();
  const archCorridorLinks = new Map<string, LinkPlan[]>();
  const busLinks = new Map<number, LinkPlan[]>();

  for (const link of activeLinks) {
    if (link.source_key === link.target_key) continue;
    const srcBox = nodeMap[link.source_key];
    const tgtBox = nodeMap[link.target_key];
    const u = link.source_key < link.target_key ? link.source_key : link.target_key;
    const v = link.source_key < link.target_key ? link.target_key : link.source_key;
    const group = pairGroups.get(`${u}\0${v}`)!;
    const parallelTotal = group.length;
    const parallelIndex = group.findIndex((item) => item.id === link.id);

    const srcCenter = { x: srcBox.x + srcBox.width / 2, y: srcBox.y + srcBox.height / 2 };
    const tgtCenter = { x: tgtBox.x + tgtBox.width / 2, y: tgtBox.y + tgtBox.height / 2 };
    const dx = tgtCenter.x - srcCenter.x;
    const dy = tgtCenter.y - srcCenter.y;
    const len = Math.hypot(dx, dy);

    let srcSide: BoxSide;
    let tgtSide: BoxSide;
    let routeKind: LinkPlan['routeKind'];
    let busChannelX: number | undefined;
    let corridorKey: string | undefined;
    let corridorTop: number | undefined;
    let corridorBottom: number | undefined;

    if (len < 1e-6) {
      srcSide = 'right';
      tgtSide = 'right';
      routeKind = 'zero_fallback';
    } else if (mode === 'rack' && Math.abs(dx) < 36) {
      srcSide = 'right';
      tgtSide = 'right';
      routeKind = 'rack_same_col';
    } else if (
      mode !== 'rack' &&
      ((tgtBox.busSide && tgtBox.busChannelX !== undefined && dy > 20) ||
        (srcBox.busSide && srcBox.busChannelX !== undefined && dy < -20))
    ) {
      // 上层设备 <-> 2 列叶总线设备：叶侧从内侧水平接出，上层从底边接出
      routeKind = 'leaf_bus';
      if (tgtBox.busSide && tgtBox.busChannelX !== undefined && dy > 20) {
        srcSide = 'bottom';
        tgtSide = tgtBox.busSide === 'left' ? 'right' : 'left';
        busChannelX = tgtBox.busChannelX;
        corridorTop = srcBox.y + srcBox.height;
        corridorBottom = Math.min(tgtBox.y, srcBox.y + srcBox.height + 120);
        corridorKey = `bus:${Math.round(corridorTop / 40)}`;
      } else {
        srcSide = srcBox.busSide === 'left' ? 'right' : 'left';
        tgtSide = 'bottom';
        busChannelX = srcBox.busChannelX;
        corridorTop = tgtBox.y + tgtBox.height;
        corridorBottom = Math.min(srcBox.y, tgtBox.y + tgtBox.height + 120);
        corridorKey = `bus:${Math.round(corridorTop / 40)}`;
      }
    } else if (Math.abs(dy) >= 48) {
      // 跨行垂直正交走线
      const down = dy >= 0;
      srcSide = down ? 'bottom' : 'top';
      tgtSide = down ? 'top' : 'bottom';
      routeKind = 'vertical';
      const topBox = down ? srcBox : tgtBox;
      const botBox = down ? tgtBox : srcBox;
      corridorTop = topBox.y + topBox.height;
      corridorBottom = botBox.y;
      corridorKey = `v:${Math.round(corridorTop / 50)}-${Math.round(corridorBottom / 50)}`;
    } else {
      // 同行水平连线：检测中间是否有其他卡片阻挡
      const blocked = hasHorizontalObstacle(
        srcCenter.x,
        tgtCenter.x,
        Math.min(srcBox.y, tgtBox.y) - 6,
        Math.max(srcBox.y + srcBox.height, tgtBox.y + tgtBox.height) + 6,
        srcBox.key,
        tgtBox.key,
        allBoxes,
      );
      if (blocked) {
        srcSide = 'top';
        tgtSide = 'top';
        routeKind = 'horizontal_arch';
        corridorKey = `arch:${Math.round(Math.min(srcBox.y, tgtBox.y) / 40)}`;
      } else {
        const right = dx >= 0;
        srcSide = right ? 'right' : 'left';
        tgtSide = right ? 'left' : 'right';
        routeKind = 'horizontal_direct';
      }
    }

    const plan: LinkPlan = {
      link,
      srcBox,
      tgtBox,
      parallelIndex,
      parallelTotal,
      srcSide,
      tgtSide,
      routeKind,
      busChannelX,
      corridorKey,
      corridorTop,
      corridorBottom,
    };
    plans.set(link.id, plan);

    if (routeKind === 'vertical' && corridorKey) {
      const arr = corridorLinks.get(corridorKey) || [];
      arr.push(plan);
      corridorLinks.set(corridorKey, arr);
    } else if (routeKind === 'horizontal_arch' && corridorKey) {
      const arr = archCorridorLinks.get(corridorKey) || [];
      arr.push(plan);
      archCorridorLinks.set(corridorKey, arr);
    } else if (routeKind === 'leaf_bus' && busChannelX !== undefined) {
      const arr = busLinks.get(busChannelX) || [];
      arr.push(plan);
      busLinks.set(busChannelX, arr);
      if (corridorKey) {
        const carr = corridorLinks.get(corridorKey) || [];
        carr.push(plan);
        corridorLinks.set(corridorKey, carr);
      }
    }

    // 注册锚点槽位，按对端坐标排序以最小化交叉
    const srcSort =
      srcSide === 'top' || srcSide === 'bottom'
        ? (busChannelX ?? tgtCenter.x)
        : tgtCenter.y;
    const tgtSort =
      tgtSide === 'top' || tgtSide === 'bottom'
        ? (busChannelX ?? srcCenter.x)
        : srcCenter.y;
    pushEdgeSlot(srcBox.key, srcSide, link.id, 'src', srcSort);
    pushEdgeSlot(tgtBox.key, tgtSide, link.id, 'tgt', tgtSort);
  }

  // 计算每个节点每条边上均匀分布的精确锚点坐标
  const anchorPoints = new Map<string, LinkAnchorPoint>();
  for (const [edgeKey, slots] of edgeSlots.entries()) {
    const sep = edgeKey.indexOf('\0');
    const nodeKey = edgeKey.slice(0, sep);
    const side = edgeKey.slice(sep + 1) as BoxSide;
    const box = nodeMap[nodeKey];
    if (!box) continue;

    slots.sort((a, b) => (a.sortKey !== b.sortKey ? a.sortKey - b.sortKey : a.linkId - b.linkId));
    const count = slots.length;

    for (let i = 0; i < count; i++) {
      const ratio = (i + 1) / (count + 1);
      let pt: LinkAnchorPoint;
      if (side === 'top' || side === 'bottom') {
        const pad = Math.min(24, box.width * 0.16);
        const span = Math.max(0, box.width - pad * 2);
        pt = {
          x: box.x + pad + span * ratio,
          y: side === 'top' ? box.y : box.y + box.height,
        };
      } else {
        const pad = Math.min(18, box.height * 0.22);
        const span = Math.max(0, box.height - pad * 2);
        pt = {
          x: side === 'left' ? box.x : box.x + box.width,
          y: box.y + pad + span * ratio,
        };
      }
      anchorPoints.set(`${slots[i].linkId}:${slots[i].end}`, pt);
    }
  }

  // 为每个垂直走线通道分配互不重叠的水平轨道 midY
  const trackYMap = new Map<number, number>();
  for (const group of corridorLinks.values()) {
    group.sort((a, b) => {
      const ax = (anchorPoints.get(`${a.link.id}:src`)?.x ?? 0) + (anchorPoints.get(`${a.link.id}:tgt`)?.x ?? 0);
      const bx = (anchorPoints.get(`${b.link.id}:src`)?.x ?? 0) + (anchorPoints.get(`${b.link.id}:tgt`)?.x ?? 0);
      return ax !== bx ? ax - bx : a.link.id - b.link.id;
    });
    const minTop = Math.max(...group.map((g) => g.corridorTop ?? 0));
    const maxBot = Math.min(...group.map((g) => g.corridorBottom ?? minTop + 80));
    const usableTop = minTop + 18;
    const usableBot = Math.max(usableTop + 12, maxBot - 18);
    const total = group.length;
    group.forEach((plan, idx) => {
      const ratio = (idx + 1) / (total + 1);
      trackYMap.set(plan.link.id, usableTop + (usableBot - usableTop) * ratio);
    });
  }

  // 为同排跨卡片上方拱线分配错层高度
  const archYMap = new Map<number, number>();
  for (const group of archCorridorLinks.values()) {
    group.sort((a, b) => a.link.id - b.link.id);
    group.forEach((plan, idx) => {
      const topY = Math.min(plan.srcBox.y, plan.tgtBox.y);
      archYMap.set(plan.link.id, topY - 24 - idx * 14);
    });
  }

  // 为同一总线通道内的多条总线链路分配微错开 X，避免竖线完全重合并保持在 68px 通道内
  const busTrackXMap = new Map<number, number>();
  for (const [baseX, group] of busLinks.entries()) {
    group.sort((a, b) => {
      const ya = Math.max(a.srcBox.y, a.tgtBox.y);
      const yb = Math.max(b.srcBox.y, b.tgtBox.y);
      return ya !== yb ? ya - yb : a.link.id - b.link.id;
    });
    const total = group.length;
    const maxSpread = Math.min(36, Math.max(0, (total - 1) * 6));
    group.forEach((plan, idx) => {
      const offset = total <= 1 ? 0 : -maxSpread / 2 + (maxSpread * idx) / (total - 1);
      busTrackXMap.set(plan.link.id, baseX + offset);
    });
  }

  // 2D 标签防重叠放置器：避开所有节点卡片与已放置的链路标签
  const placedLabelRects: RectBox[] = [];
  const nodeObstacleRects: RectBox[] = allBoxes.map((b) => ({
    x: b.x - 4,
    y: b.y - 4,
    width: b.width + 8,
    height: b.height + 8,
  }));

  const placeNonOverlappingLabel = (
    polyPoints: LinkAnchorPoint[],
    labelText: string,
  ): { point: LinkAnchorPoint; occluded: boolean } => {
    const fallback = pointAlongPolyline(polyPoints, 0.5);
    if (!labelText) return { point: fallback, occluded: false };

    const pillW = Math.max(48, labelText.length * 6.8 + 14);
    const pillH = 18;
    const tCandidates = [0.5, 0.36, 0.64, 0.24, 0.76, 0.16, 0.84];
    const nudgeOffsets = [
      { dx: 0, dy: 0 },
      { dx: 0, dy: -20 },
      { dx: 0, dy: 20 },
    ];

    for (const nudge of nudgeOffsets) {
      for (const t of tCandidates) {
        const pt = pointAlongPolyline(polyPoints, t);
        const cx = pt.x + nudge.dx;
        const cy = pt.y + nudge.dy;
        const rect: RectBox = {
          x: cx - pillW / 2 - 3,
          y: cy - pillH / 2 - 3,
          width: pillW + 6,
          height: pillH + 6,
        };
        const hitsNode = nodeObstacleRects.some((nr) => rectsOverlap(rect, nr, 0));
        if (hitsNode) continue;
        const hitsLabel = placedLabelRects.some((lr) => rectsOverlap(rect, lr, 0));
        if (hitsLabel) continue;
        placedLabelRects.push(rect);
        return { point: { x: cx, y: cy }, occluded: false };
      }
    }

    return { point: fallback, occluded: true };
  };

  // 第二遍：生成每条链路的最终几何路径与标签坐标
  const geometries: ComputedLinkGeometry[] = [];
  const rackSameColCounter = new Map<string, number>();

  for (const link of activeLinks) {
    const srcBox = nodeMap[link.source_key];
    const tgtBox = nodeMap[link.target_key];
    const strokeWidth = computeLinkStrokeWidth(link);
    const dashed = link.status === 'fault' || link.status === 'reserved';
    const labelText = formatLinkShortLabel(link);

    // 1. 自环链路
    if (link.source_key === link.target_key) {
      const loopIdx = selfLoopCounters.get(link.source_key) || 0;
      selfLoopCounters.set(link.source_key, loopIdx + 1);

      const midY = srcBox.y + srcBox.height * 0.5;
      const spreadY = Math.min(srcBox.height * 0.34, 16 + loopIdx * 5);
      const reachX = 46 + loopIdx * 24;

      const p0: LinkAnchorPoint = { x: srcBox.x + srcBox.width, y: midY - spreadY };
      const p3: LinkAnchorPoint = { x: srcBox.x + srcBox.width, y: midY + spreadY };
      const p1: LinkAnchorPoint = { x: p0.x + reachX, y: p0.y - 18 - loopIdx * 6 };
      const p2: LinkAnchorPoint = { x: p3.x + reachX, y: p3.y + 18 + loopIdx * 6 };

      const pathD = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;
      const labelPoint = evalCubicBezier(p0, p1, p2, p3, 0.5);

      geometries.push({
        link,
        pathD,
        isSelfLoop: true,
        parallelIndex: loopIdx,
        parallelTotal: 1,
        sourcePoint: p0,
        targetPoint: p3,
        controlPoint1: p1,
        controlPoint2: p2,
        labelPoint,
        labelText,
        labelOccluded: false,
        strokeWidth,
        dashed,
      });
      continue;
    }

    const plan = plans.get(link.id)!;
    const p0 = anchorPoints.get(`${link.id}:src`) || {
      x: srcBox.x + srcBox.width / 2,
      y: srcBox.y + srcBox.height / 2,
    };
    const p3 = anchorPoints.get(`${link.id}:tgt`) || {
      x: tgtBox.x + tgtBox.width / 2,
      y: tgtBox.y + tgtBox.height / 2,
    };

    let polyPoints: LinkAnchorPoint[];
    let c1: LinkAnchorPoint;
    let c2: LinkAnchorPoint;

    if (plan.routeKind === 'zero_fallback') {
      const loopW = 54 + plan.parallelIndex * 16;
      c1 = { x: p0.x + loopW, y: p0.y - 20 };
      c2 = { x: p3.x + loopW, y: p3.y + 20 };
      const pathD = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;
      const labelPoint = evalCubicBezier(p0, c1, c2, p3, 0.5);
      geometries.push({
        link,
        pathD,
        isSelfLoop: false,
        parallelIndex: plan.parallelIndex,
        parallelTotal: plan.parallelTotal,
        sourcePoint: p0,
        targetPoint: p3,
        controlPoint1: c1,
        controlPoint2: c2,
        labelPoint,
        labelText,
        labelOccluded: false,
        strokeWidth,
        dashed,
      });
      continue;
    } else if (plan.routeKind === 'rack_same_col') {
      const colKey = String(Math.round(srcBox.x / 60));
      const idx = rackSameColCounter.get(colKey) || 0;
      rackSameColCounter.set(colKey, idx + 1);
      const busX = Math.max(p0.x, p3.x) + 28 + (idx % 6) * 12;
      c1 = { x: busX, y: p0.y };
      c2 = { x: busX, y: p3.y };
      polyPoints = [p0, c1, c2, p3];
    } else if (plan.routeKind === 'leaf_bus') {
      const busX = busTrackXMap.get(link.id) ?? plan.busChannelX ?? (p0.x + p3.x) / 2;
      const trackY = trackYMap.get(link.id) ?? (p0.y + p3.y) / 2;
      if (plan.srcSide === 'bottom') {
        // src(bottom) -> (p0.x, trackY) -> (busX, trackY) -> (busX, p3.y) -> tgt(left/right)
        c1 = { x: p0.x, y: trackY };
        c2 = { x: busX, y: p3.y };
        polyPoints = [p0, { x: p0.x, y: trackY }, { x: busX, y: trackY }, { x: busX, y: p3.y }, p3];
      } else {
        // src(left/right) -> (busX, p0.y) -> (busX, trackY) -> (p3.x, trackY) -> tgt(bottom)
        c1 = { x: busX, y: p0.y };
        c2 = { x: p3.x, y: trackY };
        polyPoints = [p0, { x: busX, y: p0.y }, { x: busX, y: trackY }, { x: p3.x, y: trackY }, p3];
      }
    } else if (plan.routeKind === 'vertical') {
      const midY = trackYMap.get(link.id) ?? (p0.y + p3.y) / 2;
      c1 = { x: p0.x, y: midY };
      c2 = { x: p3.x, y: midY };
      polyPoints = [p0, c1, c2, p3];
    } else if (plan.routeKind === 'horizontal_arch') {
      const archY = archYMap.get(link.id) ?? Math.min(p0.y, p3.y) - 28;
      c1 = { x: p0.x, y: archY };
      c2 = { x: p3.x, y: archY };
      polyPoints = [p0, c1, c2, p3];
    } else {
      // horizontal_direct
      const midX = (p0.x + p3.x) / 2 + (plan.parallelIndex - (plan.parallelTotal - 1) / 2) * 10;
      c1 = { x: midX, y: p0.y };
      c2 = { x: midX, y: p3.y };
      polyPoints = [p0, c1, c2, p3];
    }

    const pathD = buildRoundedOrthoPath(polyPoints, 8);
    const labelPlacement = placeNonOverlappingLabel(polyPoints, labelText);

    geometries.push({
      link,
      pathD,
      isSelfLoop: false,
      parallelIndex: plan.parallelIndex,
      parallelTotal: plan.parallelTotal,
      sourcePoint: p0,
      targetPoint: p3,
      controlPoint1: c1,
      controlPoint2: c2,
      labelPoint: labelPlacement.point,
      labelText,
      labelOccluded: labelPlacement.occluded,
      strokeWidth,
      dashed,
    });
  }

  return geometries;
}

/* ---- 聚合链路折叠与跨交换机 MLAG/Bond 联动高亮辅助 ---- */

export interface FoldedTopologyLinksResult {
  links: NetworkTopologyLink[];
  bundledLinksByRepId: Map<number, NetworkTopologyLink[]>;
  repIdByMemberId: Map<number, number>;
}

const BUNDLE_STATUS_SEVERITY: Record<NetworkLinkStatus, number> = {
  fault: 0,
  reserved: 1,
  up: 2,
};

function compareBundleRepresentativeLink(
  a: NetworkTopologyLink,
  b: NetworkTopologyLink,
): number {
  const sevA = BUNDLE_STATUS_SEVERITY[a.status] ?? 3;
  const sevB = BUNDLE_STATUS_SEVERITY[b.status] ?? 3;
  if (sevA !== sevB) return sevA - sevB;

  const speedA = Math.max(a.a_port_speed_mbps || 0, a.b_port_speed_mbps || 0);
  const speedB = Math.max(b.a_port_speed_mbps || 0, b.b_port_speed_mbps || 0);
  if (speedA !== speedB) return speedB - speedA;

  return a.id - b.id;
}

export function foldTopologyLinks(
  links: NetworkTopologyLink[],
  collapseBonds: boolean,
): FoldedTopologyLinksResult {
  const bundledLinksByRepId = new Map<number, NetworkTopologyLink[]>();
  const repIdByMemberId = new Map<number, number>();

  if (!collapseBonds) {
    for (const l of links) {
      repIdByMemberId.set(l.id, l.id);
    }
    return {
      links,
      bundledLinksByRepId,
      repIdByMemberId,
    };
  }

  const groups = new Map<string, NetworkTopologyLink[]>();
  const orderedSlots: Array<{ kind: 'single'; link: NetworkTopologyLink } | { kind: 'bundle'; key: string }> = [];

  for (const link of links) {
    const bundleKey = getLinkCollapseBundleKey(link);
    if (!bundleKey) {
      orderedSlots.push({ kind: 'single', link });
      continue;
    }
    const existing = groups.get(bundleKey);
    if (existing) {
      existing.push(link);
    } else {
      groups.set(bundleKey, [link]);
      orderedSlots.push({ kind: 'bundle', key: bundleKey });
    }
  }

  const foldedLinks: NetworkTopologyLink[] = [];
  for (const slot of orderedSlots) {
    if (slot.kind === 'single') {
      foldedLinks.push(slot.link);
      repIdByMemberId.set(slot.link.id, slot.link.id);
      continue;
    }
    const members = groups.get(slot.key);
    if (!members || members.length === 0) continue;
    const sortedMembers =
      members.length >= 2 ? [...members].sort(compareBundleRepresentativeLink) : members;
    const rep = sortedMembers[0];
    foldedLinks.push(rep);
    if (sortedMembers.length >= 2) {
      bundledLinksByRepId.set(rep.id, sortedMembers);
    }
    for (const m of sortedMembers) {
      repIdByMemberId.set(m.id, rep.id);
    }
  }

  return {
    links: foldedLinks,
    bundledLinksByRepId,
    repIdByMemberId,
  };
}

export interface CanvasLinkBondIndex {
  keysByLinkId: Map<number, string[]>;
  linkIdsByKey: Map<string, Set<number>>;
}

export function buildCanvasLinkBondIndex(
  canvasLinks: NetworkTopologyLink[],
  bundledLinksByRepId?: Map<number, NetworkTopologyLink[]>,
): CanvasLinkBondIndex {
  const keysByLinkId = new Map<number, string[]>();
  const linkIdsByKey = new Map<string, Set<number>>();

  for (const link of canvasLinks) {
    const members = bundledLinksByRepId?.get(link.id) || [link];
    const keySet = new Set<string>();
    for (const member of members) {
      for (const key of getLinkBondGroupKeys(member)) {
        keySet.add(key);
      }
    }
    const keys = Array.from(keySet);
    if (keys.length === 0) continue;
    keysByLinkId.set(link.id, keys);
    for (const key of keys) {
      let ids = linkIdsByKey.get(key);
      if (!ids) {
        ids = new Set<number>();
        linkIdsByKey.set(key, ids);
      }
      ids.add(link.id);
    }
  }

  return { keysByLinkId, linkIdsByKey };
}

export function getRelatedCanvasLinkIds(
  linkId: number,
  index: CanvasLinkBondIndex,
): Set<number> {
  const result = new Set<number>([linkId]);
  const keys = index.keysByLinkId.get(linkId);
  if (!keys || keys.length === 0) {
    return result;
  }
  for (const key of keys) {
    const linked = index.linkIdsByKey.get(key);
    if (!linked) continue;
    for (const id of linked) {
      result.add(id);
    }
  }
  return result;
}

function formatEdgeSpeedShort(mbps?: number): string {
  if (!mbps || mbps <= 0) return '';
  return mbps >= 1000 ? `${Math.round(mbps / 1000)}G` : `${mbps}M`;
}

export function pickPrimaryLinkBond(
  link: NetworkTopologyLink,
  members?: NetworkTopologyLink[],
): PortBondBrief | null {
  const candidates: PortBondBrief[] = [];
  const pushBond = (b?: PortBondBrief | null) => {
    if (b) candidates.push(b);
  };
  pushBond(link.a_bond_group);
  pushBond(link.b_bond_group);
  if (members) {
    for (const m of members) {
      pushBond(m.a_bond_group);
      pushBond(m.b_bond_group);
    }
  }
  if (candidates.length === 0) return null;
  const mlagBond = candidates.find((b) => Boolean((b.mlag_id || '').trim()));
  return mlagBond || candidates[0];
}

export function formatCanvasEdgeLabel(
  link: NetworkTopologyLink,
  bundleMembers?: NetworkTopologyLink[],
  fallbackLabel?: string,
): string {
  const isBundle = Boolean(bundleMembers && bundleMembers.length >= 2);
  if (isBundle && bundleMembers) {
    const primaryBond = pickPrimaryLinkBond(link, bundleMembers);
    const bondText = formatBondSummary(primaryBond);
    const speeds = bundleMembers
      .map((m) => Math.max(m.a_port_speed_mbps || 0, m.b_port_speed_mbps || 0))
      .filter((s) => s > 0);
    let speedPart = '';
    if (speeds.length === bundleMembers.length && speeds.every((s) => s === speeds[0])) {
      speedPart = `${bundleMembers.length}x${formatEdgeSpeedShort(speeds[0])}`;
    } else if (speeds.length > 0) {
      const totalSpeed = speeds.reduce((acc, s) => acc + s, 0);
      speedPart = `${bundleMembers.length}条 ${formatEdgeSpeedShort(totalSpeed)}`;
    } else {
      speedPart = `${bundleMembers.length}条`;
    }
    return [bondText || '聚合链路', speedPart].filter(Boolean).join(' ');
  }

  const primaryBond = pickPrimaryLinkBond(link);
  if (!primaryBond) {
    return fallbackLabel || '';
  }

  const bondTag = (primaryBond.mlag_id || '').trim()
    ? formatBondSummary(primaryBond)
    : (primaryBond.name || '').trim() || formatBondSummary(primaryBond);
  if (!bondTag) {
    return fallbackLabel || '';
  }
  if (!fallbackLabel) {
    return bondTag;
  }
  if (fallbackLabel.includes(bondTag)) {
    return fallbackLabel;
  }
  return `${bondTag} / ${fallbackLabel}`;
}
