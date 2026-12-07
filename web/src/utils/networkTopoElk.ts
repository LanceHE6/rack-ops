import ELK, { type ElkExtendedEdge } from 'elkjs/lib/elk.bundled.js';
import type {
  ComputedLinkGeometry,
  LayoutMode,
  LayoutNodeBox,
  LayoutZoneBox,
  LinkAnchorPoint,
  NetworkTopologyLink,
  NetworkTopologyNode,
  TopologyLayoutResult,
} from '../types/networkTopology';
import {
  computeLayoutBounds,
  computeLinkGeometries,
  measureNodeCard,
} from './networkTopoGraph';

const elk = new ELK();

export const ICON_NODE_WIDTH = 160;
export const ICON_NODE_HEIGHT = 104;

const ISOLATED_MAX_PER_ROW = 7;
const ISOLATED_GAP_X = 28;
const ISOLATED_GAP_Y = 24;

const RACK_COLS_PER_ROW = 4;
const RACK_INNER_COLS = 2;
const RACK_INNER_GAP_X = 18;
const RACK_INNER_GAP_Y = 18;
const RACK_PAD_X = 20;
const RACK_PAD_TOP = 44;
const RACK_PAD_BOTTOM = 20;
const RACK_GROUP_GAP_X = 96;
const RACK_GROUP_GAP_Y = 76;

export type TopologyEdgeStyle = 'straight' | 'ortho';

export interface ElkTopologyResult {
  layout: TopologyLayoutResult;
  linkGeometries: ComputedLinkGeometry[];
}

function compareRackNatural(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function formatLinkShortLabel(link: NetworkTopologyLink): string {
  const speed = Math.max(link.a_port_speed_mbps || 0, link.b_port_speed_mbps || 0);
  const speedTag =
    speed >= 1000 ? `${Math.round(speed / 1000)}G` : speed > 0 ? `${speed}M` : '';
  const ports = link.b_port_name
    ? `${link.a_port_name || '?'}↔${link.b_port_name}`
    : link.a_port_name || '';
  return [ports, speedTag, link.cable_label].filter(Boolean).join(' · ');
}

function computeLinkStrokeWidth(link: NetworkTopologyLink): number {
  const speed = Math.max(link.a_port_speed_mbps || 0, link.b_port_speed_mbps || 0);
  if (speed >= 40000) return 2.8;
  if (speed >= 25000) return 2.4;
  if (speed >= 10000) return 2.0;
  return 1.5;
}

function buildRoundedPathFromPoints(points: LinkAnchorPoint[], radius = 8): string {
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
    const cross = Math.abs(v1x * v2y - v1y * v2x);
    if (len1 < 1 || len2 < 1 || cross < 1e-2) {
      segs.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
      continue;
    }
    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    const inX = curr.x - (v1x / len1) * r;
    const inY = curr.y - (v1y / len1) * r;
    const outX = curr.x + (v2x / len2) * r;
    const outY = curr.y + (v2y / len2) * r;
    segs.push(`L ${inX.toFixed(1)} ${inY.toFixed(1)}`);
    segs.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${outX.toFixed(1)} ${outY.toFixed(1)}`);
  }
  const last = clean[clean.length - 1];
  segs.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return segs.join(' ');
}

function pointOnPolyline(points: LinkAnchorPoint[], t: number): LinkAnchorPoint {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let total = 0;
  const lens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lens.push(d);
    total += d;
  }
  if (total < 1e-6) return points[0];
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      const r = lens[i] > 1e-6 ? target / lens[i] : 0;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * r,
        y: points[i].y + (points[i + 1].y - points[i].y) * r,
      };
    }
    target -= lens[i];
  }
  return points[points.length - 1];
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

/**
 * 为无向链路确定 ELK 有向边方向：
 * 让外部网关 -> 交换机（高度优先）-> 服务器/存储自然向下流动，形成清爽的网络拓扑树/分层图。
 */
function orientEdgeForElk(
  link: NetworkTopologyLink,
  nodeMap: Map<string, NetworkTopologyNode>,
  degreeMap: Map<string, number>,
): { source: string; target: string } {
  const a = nodeMap.get(link.source_key);
  const b = nodeMap.get(link.target_key);
  if (!a || !b) return { source: link.source_key, target: link.target_key };

  const rankWeight = (n: NetworkTopologyNode): number => {
    if (n.kind === 'external') return 0;
    if (n.device_type === 'switch') return 1;
    if (n.device_type === 'other') return 2;
    return 3;
  };
  const wa = rankWeight(a);
  const wb = rankWeight(b);
  if (wa !== wb) {
    return wa < wb
      ? { source: a.key, target: b.key }
      : { source: b.key, target: a.key };
  }
  const da = degreeMap.get(a.key) || 0;
  const db = degreeMap.get(b.key) || 0;
  if (da !== db) {
    return da > db
      ? { source: a.key, target: b.key }
      : { source: b.key, target: a.key };
  }
  return a.key < b.key
    ? { source: a.key, target: b.key }
    : { source: b.key, target: a.key };
}

/**
 * 使用 Eclipse ELKjs 工业级正交分层算法计算无层级框网络拓扑布局与无穿卡正交路由。
 */
export async function computeElkTopology(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
  mode: LayoutMode = 'tier',
  edgeStyle: TopologyEdgeStyle = 'straight',
): Promise<ElkTopologyResult> {
  if (nodes.length === 0) {
    return {
      layout: {
        mode,
        nodes: [],
        nodeMap: {},
        zones: [],
        bounds: { minX: 0, minY: 0, maxX: 640, maxY: 360, width: 640, height: 360 },
      },
      linkGeometries: [],
    };
  }

  // 机柜分组模式：按物理机柜紧凑 2 列排布图标节点 + 直线/正交连线
  if (mode === 'rack') {
    return computeCompactRackLayout(nodes, links, edgeStyle);
  }

  const nodeByKey = new Map<string, NetworkTopologyNode>();
  const degreeMap = new Map<string, number>();
  for (const n of nodes) {
    nodeByKey.set(n.key, n);
    degreeMap.set(n.key, 0);
  }

  const validLinks = links.filter(
    (l) => nodeByKey.has(l.source_key) && nodeByKey.has(l.target_key),
  );
  for (const l of validLinks) {
    if (l.source_key === l.target_key) continue;
    degreeMap.set(l.source_key, (degreeMap.get(l.source_key) || 0) + 1);
    degreeMap.set(l.target_key, (degreeMap.get(l.target_key) || 0) + 1);
  }

  const connectedNodes = nodes.filter((n) => (degreeMap.get(n.key) || 0) > 0);
  const isolatedNodes = nodes
    .filter((n) => (degreeMap.get(n.key) || 0) === 0)
    .sort((a, b) => {
      const r = compareRackNatural(a.rack_code || '', b.rack_code || '');
      if (r !== 0) return r;
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
    });

  const nonSelfLinks = validLinks.filter((l) => l.source_key !== l.target_key);

  const elkChildren = connectedNodes.map((n) => ({
    id: n.key,
    width: ICON_NODE_WIDTH,
    height: ICON_NODE_HEIGHT,
  }));

  const elkEdges = nonSelfLinks.map((l) => {
    const dir = orientEdgeForElk(l, nodeByKey, degreeMap);
    return {
      id: `e:${l.id}`,
      sources: [dir.source],
      targets: [dir.target],
    };
  });

  const layoutBoxes: LayoutNodeBox[] = [];
  const boxMap: Record<string, LayoutNodeBox> = {};
  let maxConnectedY = 40;

  const elkEdgeSections = new Map<number, LinkAnchorPoint[]>();

  if (elkChildren.length > 0) {
    const graph = await elk.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        'elk.spacing.nodeNode': '52',
        'elk.layered.spacing.nodeNodeBetweenLayers': '116',
        'elk.layered.spacing.edgeNodeBetweenLayers': '28',
        'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
        'elk.spacing.edgeEdge': '14',
        'elk.spacing.edgeNode': '24',
        'elk.spacing.componentComponent': '72',
        'elk.padding': '[top=36,left=36,bottom=36,right=36]',
        'elk.separateConnectedComponents': 'true',
      },
      children: elkChildren,
      edges: elkEdges,
    });

    for (const child of graph.children || []) {
      const n = nodeByKey.get(child.id);
      if (!n) continue;
      const x = Math.round(child.x ?? 40);
      const y = Math.round(child.y ?? 40);
      const w = child.width ?? ICON_NODE_WIDTH;
      const h = child.height ?? ICON_NODE_HEIGHT;
      const box: LayoutNodeBox = {
        key: n.key,
        node: n,
        x,
        y,
        width: w,
        height: h,
        zoneId: 'default',
        hasSavedPosition: false,
        measured: measureNodeCard(n),
      };
      layoutBoxes.push(box);
      boxMap[n.key] = box;
      maxConnectedY = Math.max(maxConnectedY, y + h);
    }

    for (const rawEdge of graph.edges || []) {
      const edge = rawEdge as ElkExtendedEdge;
      const linkId = Number(edge.id.replace('e:', ''));
      const sec = edge.sections?.[0];
      if (!sec) continue;
      const pts: LinkAnchorPoint[] = [
        { x: sec.startPoint.x, y: sec.startPoint.y },
        ...(sec.bendPoints || []).map((bp) => ({ x: bp.x, y: bp.y })),
        { x: sec.endPoint.x, y: sec.endPoint.y },
      ];
      elkEdgeSections.set(linkId, pts);
    }
  }

  // 孤立节点整齐排在底部网格
  if (isolatedNodes.length > 0) {
    let isoY = elkChildren.length > 0 ? maxConnectedY + 84 : 40;
    for (let i = 0; i < isolatedNodes.length; i += ISOLATED_MAX_PER_ROW) {
      const row = isolatedNodes.slice(i, i + ISOLATED_MAX_PER_ROW);
      let isoX = 36;
      for (const n of row) {
        const box: LayoutNodeBox = {
          key: n.key,
          node: n,
          x: isoX,
          y: isoY,
          width: ICON_NODE_WIDTH,
          height: ICON_NODE_HEIGHT,
          zoneId: 'default',
          hasSavedPosition: false,
          measured: measureNodeCard(n),
        };
        layoutBoxes.push(box);
        boxMap[n.key] = box;
        isoX += ICON_NODE_WIDTH + ISOLATED_GAP_X;
      }
      isoY += ICON_NODE_HEIGHT + ISOLATED_GAP_Y;
    }
  }

  // 生成使用 ELK 精确正交路径 + 2D 标签防重叠的 linkGeometries
  const placedLabels: Array<{ x: number; y: number; width: number; height: number }> = [];
  const nodeRects = layoutBoxes.map((b) => ({
    x: b.x - 4,
    y: b.y - 4,
    width: b.width + 8,
    height: b.height + 8,
  }));

  const pairCounts = new Map<string, NetworkTopologyLink[]>();
  for (const l of nonSelfLinks) {
    const u = l.source_key < l.target_key ? l.source_key : l.target_key;
    const v = l.source_key < l.target_key ? l.target_key : l.source_key;
    const key = `${u}\0${v}`;
    const arr = pairCounts.get(key) || [];
    arr.push(l);
    pairCounts.set(key, arr);
  }
  for (const arr of pairCounts.values()) arr.sort((a, b) => a.id - b.id);

  const linkGeometries: ComputedLinkGeometry[] = [];
  const selfLoops = validLinks.filter((l) => l.source_key === l.target_key);
  if (selfLoops.length > 0) {
    linkGeometries.push(...computeLinkGeometries(selfLoops, boxMap, mode));
  }

  for (const link of nonSelfLinks) {
    const srcBox = boxMap[link.source_key];
    const tgtBox = boxMap[link.target_key];
    if (!srcBox || !tgtBox) continue;

    const u = link.source_key < link.target_key ? link.source_key : link.target_key;
    const v = link.source_key < link.target_key ? link.target_key : link.source_key;
    const group = pairCounts.get(`${u}\0${v}`) || [link];
    const parallelTotal = group.length;
    const parallelIndex = Math.max(0, group.findIndex((item) => item.id === link.id));

    let pts: LinkAnchorPoint[];
    let pathD: string;

    if (edgeStyle === 'straight') {
      const straight = computeStraightLinkPoints(srcBox, tgtBox, parallelIndex, parallelTotal);
      pts = [straight.p0, straight.p3];
      pathD = `M ${straight.p0.x.toFixed(1)} ${straight.p0.y.toFixed(1)} L ${straight.p3.x.toFixed(1)} ${straight.p3.y.toFixed(1)}`;
    } else {
      const elkPts = elkEdgeSections.get(link.id);
      if (!elkPts || elkPts.length < 2) {
        linkGeometries.push(...computeLinkGeometries([link], boxMap, mode));
        continue;
      }
      pts = elkPts;
      pathD = buildRoundedPathFromPoints(pts, 10);
    }

    const labelText = formatLinkShortLabel(link);
    const strokeWidth = computeLinkStrokeWidth(link);
    const dashed = link.status === 'fault' || link.status === 'reserved';

    // 2D 标签防碰撞：支持沿线多点 + 上下错位试探；中小规模拓扑（<=25 条线）绝不隐藏标签，退而选最小重叠位
    let labelPoint = pointOnPolyline(pts, 0.5);
    let labelOccluded = false;
    if (labelText) {
      const pillW = Math.max(48, labelText.length * 6.8 + 14);
      const pillH = 18;
      const tCandidates = [0.5, 0.36, 0.64, 0.28, 0.72, 0.2, 0.8];
      const nudges = [
        { dx: 0, dy: 0 },
        { dx: 0, dy: -22 },
        { dx: 0, dy: 22 },
        { dx: 0, dy: -40 },
        { dx: 0, dy: 40 },
      ];
      let placed = false;
      let bestPoint = labelPoint;
      let bestOverlapScore = Infinity;

      const overlapArea = (
        a: { x: number; y: number; width: number; height: number },
        b: { x: number; y: number; width: number; height: number },
      ) => {
        const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        return ox * oy;
      };

      outer: for (const nudge of nudges) {
        for (const t of tCandidates) {
          const base = pointOnPolyline(pts, t);
          const pt = { x: base.x + nudge.dx, y: base.y + nudge.dy };
          const rect = {
            x: pt.x - pillW / 2 - 3,
            y: pt.y - pillH / 2 - 3,
            width: pillW + 6,
            height: pillH + 6,
          };
          const hitNode = nodeRects.some((nr) => rectsOverlap(rect, nr));
          const hitLabel = placedLabels.some((lr) => rectsOverlap(rect, lr));
          if (!hitNode && !hitLabel) {
            placedLabels.push(rect);
            labelPoint = pt;
            placed = true;
            break outer;
          }
          // 记录最小重叠候选，供中小规模图保底显示
          let score = 0;
          for (const nr of nodeRects) score += overlapArea(rect, nr) * 10;
          for (const lr of placedLabels) score += overlapArea(rect, lr);
          if (score < bestOverlapScore) {
            bestOverlapScore = score;
            bestPoint = pt;
          }
        }
      }
      if (!placed) {
        if (nonSelfLinks.length <= 25) {
          labelPoint = bestPoint;
          placedLabels.push({
            x: bestPoint.x - pillW / 2 - 3,
            y: bestPoint.y - pillH / 2 - 3,
            width: pillW + 6,
            height: pillH + 6,
          });
          labelOccluded = false;
        } else {
          labelOccluded = true;
        }
      }
    }

    linkGeometries.push({
      link,
      pathD,
      isSelfLoop: false,
      parallelIndex,
      parallelTotal,
      sourcePoint: pts[0],
      targetPoint: pts[pts.length - 1],
      controlPoint1: pts[1] || pts[0],
      controlPoint2: pts[pts.length - 2] || pts[pts.length - 1],
      labelPoint,
      labelText,
      labelOccluded,
      strokeWidth,
      dashed,
    });
  }

  const bounds = computeLayoutBounds(layoutBoxes, [], 44);
  return {
    layout: {
      mode,
      nodes: layoutBoxes,
      nodeMap: boxMap,
      zones: [],
      bounds,
    },
    linkGeometries,
  };
}

/** 计算直线树状连线的起止锚点（支持同对设备平行链路错开，避免重叠） */
function computeStraightLinkPoints(
  srcBox: LayoutNodeBox,
  tgtBox: LayoutNodeBox,
  parallelIndex: number,
  parallelTotal: number,
): { p0: LinkAnchorPoint; p3: LinkAnchorPoint } {
  const srcCx = srcBox.x + srcBox.width / 2;
  const tgtCx = tgtBox.x + tgtBox.width / 2;
  const srcCy = srcBox.y + 28; // 硬件图标卡片中心 Y
  const tgtCy = tgtBox.y + 28;
  const dx = tgtCx - srcCx;
  const dy = tgtBox.y - srcBox.y;
  const spread = (parallelIndex - (parallelTotal - 1) / 2) * 14;

  if (Math.abs(dy) >= 32) {
    const down = dy > 0;
    const clampX = (cx: number, box: LayoutNodeBox) =>
      Math.max(box.x + 24, Math.min(box.x + box.width - 24, cx + spread));
    return {
      p0: { x: clampX(srcCx, srcBox), y: down ? srcBox.y + srcBox.height : srcBox.y },
      p3: { x: clampX(tgtCx, tgtBox), y: down ? tgtBox.y : tgtBox.y + tgtBox.height },
    };
  }

  // 同排左右直线连接（对接硬件图标卡片左右边缘）
  const right = dx >= 0;
  const tileHalfW = 42;
  const clampY = (cy: number, box: LayoutNodeBox) =>
    Math.max(box.y + 10, Math.min(box.y + 46, cy + spread * 0.7));
  return {
    p0: { x: right ? srcCx + tileHalfW : srcCx - tileHalfW, y: clampY(srcCy, srcBox) },
    p3: { x: right ? tgtCx - tileHalfW : tgtCx + tileHalfW, y: clampY(tgtCy, tgtBox) },
  };
}

function computeCompactRackLayout(
  nodes: NetworkTopologyNode[],
  links: NetworkTopologyLink[],
  edgeStyle: TopologyEdgeStyle = 'straight',
): ElkTopologyResult {
  interface RackBucket {
    id: string;
    title: string;
    subtitle: string;
    kind: 'rack' | 'external';
    rowName: string;
    rackCode: string;
    nodes: NetworkTopologyNode[];
  }

  const map = new Map<string, RackBucket>();
  const externals: NetworkTopologyNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'external') {
      externals.push(n);
      continue;
    }
    const rowName = n.row_name || '未分组机排';
    const rackCode = n.rack_code || '未上架';
    const id = n.rack_id ? `rack:${n.rack_id}` : `rack:${rowName}:${rackCode}`;
    let b = map.get(id);
    if (!b) {
      b = {
        id,
        title: rackCode,
        subtitle: n.rack_name && n.rack_name !== rackCode ? `${rowName} · ${n.rack_name}` : rowName,
        kind: 'rack',
        rowName,
        rackCode,
        nodes: [],
      };
      map.set(id, b);
    }
    b.nodes.push(n);
  }

  const groups = Array.from(map.values()).sort((a, b) => {
    const r = compareRackNatural(a.rowName, b.rowName);
    if (r !== 0) return r;
    return compareRackNatural(a.rackCode, b.rackCode);
  });

  if (externals.length > 0) {
    groups.unshift({
      id: 'rack:external',
      title: '外部端点',
      subtitle: 'External Gateways',
      kind: 'external',
      rowName: '',
      rackCode: 'EXT',
      nodes: externals,
    });
  }

  const layoutBoxes: LayoutNodeBox[] = [];
  const boxMap: Record<string, LayoutNodeBox> = {};
  const zones: LayoutZoneBox[] = [];

  const rows: RackBucket[][] = [];
  let curRow: RackBucket[] = [];
  let curRowName: string | null = null;
  for (const g of groups) {
    if (
      curRow.length > 0 &&
      (curRow.length >= RACK_COLS_PER_ROW ||
        (g.kind !== 'external' && curRowName !== null && curRowName !== g.rowName))
    ) {
      rows.push(curRow);
      curRow = [];
    }
    curRow.push(g);
    curRowName = g.kind === 'external' ? '__ext__' : g.rowName;
  }
  if (curRow.length > 0) rows.push(curRow);

  let cursorY = 40;
  for (const rGroups of rows) {
    let cursorX = 40;
    let rowMaxH = 0;

    for (const g of rGroups) {
      g.nodes.sort((a, b) => {
        if (a.start_u !== b.start_u) return b.start_u - a.start_u;
        return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
      });

      const cols = g.nodes.length >= 4 ? RACK_INNER_COLS : 1;
      const numRows = Math.ceil(g.nodes.length / cols);
      const innerW = cols * ICON_NODE_WIDTH + (cols - 1) * RACK_INNER_GAP_X;
      const innerH = numRows * ICON_NODE_HEIGHT + Math.max(0, numRows - 1) * RACK_INNER_GAP_Y;
      const zoneW = Math.max(220, innerW + RACK_PAD_X * 2);
      const zoneH = innerH + RACK_PAD_TOP + RACK_PAD_BOTTOM;

      zones.push({
        id: g.id,
        title: g.title,
        subtitle: g.subtitle,
        kind: g.kind,
        rowName: g.rowName || undefined,
        rackCode: g.rackCode || undefined,
        x: cursorX,
        y: cursorY,
        width: zoneW,
        height: zoneH,
        nodeKeys: g.nodes.map((n) => n.key),
      });

      g.nodes.forEach((n, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const nx = cursorX + RACK_PAD_X + col * (ICON_NODE_WIDTH + RACK_INNER_GAP_X);
        const ny = cursorY + RACK_PAD_TOP + row * (ICON_NODE_HEIGHT + RACK_INNER_GAP_Y);
        const box: LayoutNodeBox = {
          key: n.key,
          node: n,
          x: nx,
          y: ny,
          width: ICON_NODE_WIDTH,
          height: ICON_NODE_HEIGHT,
          zoneId: g.id,
          hasSavedPosition: false,
          measured: measureNodeCard(n),
        };
        layoutBoxes.push(box);
        boxMap[n.key] = box;
      });

      rowMaxH = Math.max(rowMaxH, zoneH);
      cursorX += zoneW + RACK_GROUP_GAP_X;
    }
    cursorY += rowMaxH + RACK_GROUP_GAP_Y;
  }

  let linkGeometries: ComputedLinkGeometry[];
  if (edgeStyle === 'straight') {
    const pairMap = new Map<string, NetworkTopologyLink[]>();
    const valid = links.filter((l) => Boolean(boxMap[l.source_key]) && Boolean(boxMap[l.target_key]));
    for (const l of valid) {
      if (l.source_key === l.target_key) continue;
      const u = l.source_key < l.target_key ? l.source_key : l.target_key;
      const v = l.source_key < l.target_key ? l.target_key : l.source_key;
      const k = `${u}\0${v}`;
      const arr = pairMap.get(k) || [];
      arr.push(l);
      pairMap.set(k, arr);
    }
    linkGeometries = valid.map((l) => {
      if (l.source_key === l.target_key) {
        return computeLinkGeometries([l], boxMap, 'rack')[0];
      }
      const u = l.source_key < l.target_key ? l.source_key : l.target_key;
      const v = l.source_key < l.target_key ? l.target_key : l.source_key;
      const group = pairMap.get(`${u}\0${v}`) || [l];
      const pIdx = Math.max(0, group.findIndex((i) => i.id === l.id));
      const { p0, p3 } = computeStraightLinkPoints(boxMap[l.source_key], boxMap[l.target_key], pIdx, group.length);
      return {
        link: l,
        pathD: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`,
        isSelfLoop: false,
        parallelIndex: pIdx,
        parallelTotal: group.length,
        sourcePoint: p0,
        targetPoint: p3,
        controlPoint1: p0,
        controlPoint2: p3,
        labelPoint: { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2 },
        labelText: formatLinkShortLabel(l),
        labelOccluded: false,
        strokeWidth: computeLinkStrokeWidth(l),
        dashed: l.status === 'fault' || l.status === 'reserved',
      };
    });
  } else {
    linkGeometries = computeLinkGeometries(links, boxMap, 'rack');
  }
  const bounds = computeLayoutBounds(layoutBoxes, zones, 44);
  return {
    layout: {
      mode: 'rack',
      nodes: layoutBoxes,
      nodeMap: boxMap,
      zones,
      bounds,
    },
    linkGeometries,
  };
}
