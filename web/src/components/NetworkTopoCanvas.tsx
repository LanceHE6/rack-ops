import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button, Tooltip } from '@heroui/react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { useTheme } from '../useTheme';
import type { Theme } from '../theme';
import type {
  ComputedLinkGeometry,
  LayoutNodeBox,
  LayoutZoneBox,
  NetworkTopologyLink,
  TopologyLayoutResult,
  TopologyThemeTokens,
} from '../types/networkTopology';
import { getLinkColor, getTopologyThemeTokens } from '../utils/networkTopoExport';
import { getPaletteTokens } from '../styles/tokens';
import {
  buildCanvasLinkBondIndex,
  formatCanvasEdgeLabel,
  getRelatedCanvasLinkIds,
} from '../utils/networkTopoGraph';
import { NetworkDeviceIcon } from './NetworkDeviceIcon';

export interface FocusNodeRequest {
  key: string;
  nonce: number;
}

interface Props {
  layout: TopologyLayoutResult;
  linkGeometries: ComputedLinkGeometry[];
  bundledLinksByRepId?: Map<number, NetworkTopologyLink[]>;
  showLinkLabels: boolean;
  selectedNodeKey: string | null;
  selectedLinkId: number | null;
  highlightedNodeKeys?: Set<string>;
  highlightedLinkIds?: Set<number>;
  dimUnrelated?: boolean;
  fitNonce?: number;
  focusRequest?: FocusNodeRequest | null;
  onSelectNode: (nodeKey: string | null) => void;
  onSelectLink: (linkId: number | null) => void;
}

interface DeviceNodeData extends Record<string, unknown> {
  box: LayoutNodeBox;
  theme: Theme;
  tokens: TopologyThemeTokens;
  isSelected: boolean;
  isHighlighted: boolean;
  isHovered: boolean;
  dimmed: boolean;
}

interface RackZoneNodeData extends Record<string, unknown> {
  zone: LayoutZoneBox;
  tokens: TopologyThemeTokens;
}

interface TopoEdgeData extends Record<string, unknown> {
  geom: ComputedLinkGeometry;
  displayLabel: string;
  isBundle: boolean;
  isBondLinked: boolean;
  tokens: TopologyThemeTokens;
  isSelected: boolean;
  isHighlighted: boolean;
  isHovered: boolean;
  isPathAnimated: boolean;
  dimmed: boolean;
  showLabel: boolean;
  onSelectLink: (linkId: number) => void;
  onHoverEnter: (linkId: number) => void;
  onHoverLeave: (linkId: number) => void;
}

function getStatusDotColor(box: LayoutNodeBox, tokens: TopologyThemeTokens): string {
  const { node } = box;
  if (node.kind === 'external') return tokens.typeAccents.external;
  if (node.online_status === 'offline' || node.health_status === 'critical') {
    return tokens.statusColors.critical;
  }
  if (node.health_status === 'warning') return tokens.statusColors.warning;
  if (node.online_status === 'online') return tokens.statusColors.online;
  return tokens.statusColors.unknown;
}

const DeviceTopoNode = memo(function DeviceTopoNode({ data }: NodeProps<Node<DeviceNodeData>>) {
  const { box, theme, tokens, isSelected, isHighlighted, isHovered, dimmed } = data;
  const n = box.node;
  const accent = tokens.typeAccents[n.device_type] || tokens.typeAccents.other;
  const statusColor = getStatusDotColor(box, tokens);
  const ipText = n.mgmt_ip || n.sp_b_ip || n.bmc_ip || (n.kind === 'external' ? 'External' : '');

  const ringColor = isSelected
    ? tokens.selectionHighlight
    : isHighlighted
      ? tokens.searchHighlight
      : isHovered
        ? accent
        : tokens.cardBorder;

  const isLight = theme === 'light';
  const palette = getPaletteTokens(theme);
  const tileBg = palette.topology.tileBg;

  const glowShadow = isSelected
    ? `0 0 0 2px ${tokens.selectionHighlight}`
    : isHighlighted
      ? `0 0 0 2px ${tokens.searchHighlight}`
      : isHovered
        ? `0 0 0 1px ${accent}`
        : isLight
          ? '0 1px 3px rgba(24,27,32,0.08)'
          : '0 2px 6px rgba(0,0,0,0.38)';

  return (
    <div
      data-node-key={n.key}
      data-testid={`topo-node-${n.key}`}
      style={{
        width: box.width,
        height: box.height,
        opacity: dimmed ? 0.24 : 1,
        transition: 'opacity 160ms ease, transform 160ms ease',
      }}
      className="relative flex flex-col items-center justify-start select-none cursor-pointer group"
    >
      {/* 隐藏式四向连接锚点，供 React Flow 内部管理 */}
      <Handle type="target" position={Position.Top} className="!opacity-0 !pointer-events-none !w-1 !h-1" />
      <Handle type="source" position={Position.Bottom} className="!opacity-0 !pointer-events-none !w-1 !h-1" />

      {/* 精致硬件矢量图标卡片 */}
      <div
        style={{
          background: tileBg,
          borderColor: ringColor,
          boxShadow: glowShadow,
        }}
        className="relative w-[84px] h-[56px] rounded-xl border-[1.5px] flex items-center justify-center transition-all duration-150 group-hover:-translate-y-0.5"
      >
        {/* 右上角在线/健康状态指示灯 */}
        <span
          style={{
            backgroundColor: statusColor,
          }}
          className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
        />
        <NetworkDeviceIcon type={n.device_type} accent={accent} theme={theme} className="w-[62px] h-[44px]" />
      </div>

      {/* 简洁设备名称与管理 IP */}
      <div className="mt-1.5 w-full px-1 text-center leading-tight">
        <div
          title={n.name}
          style={{ color: tokens.textPrimary }}
          className="text-[11.5px] font-semibold line-clamp-2 break-words"
        >
          {n.name}
        </div>
        {ipText && (
          <div
            style={{ color: tokens.textMuted }}
            className="text-[10px] font-mono truncate mt-0.5"
          >
            {ipText}
          </div>
        )}
      </div>
    </div>
  );
});

const RackZoneNode = memo(function RackZoneNode({ data }: NodeProps<Node<RackZoneNodeData>>) {
  const { zone, tokens } = data;
  return (
    <div
      data-zone-id={zone.id}
      style={{
        width: zone.width,
        height: zone.height,
        backgroundColor: tokens.zoneBg,
        borderColor: tokens.zoneBorder,
      }}
      className="rounded-2xl border border-dashed pointer-events-none select-none overflow-hidden"
    >
      <div
        style={{
          backgroundColor: tokens.zoneHeaderBg,
          borderColor: tokens.zoneBorder,
        }}
        className="h-8 px-3 border-b flex items-center justify-between gap-2"
      >
        <span style={{ color: tokens.zoneTitle }} className="text-xs font-bold truncate">
          {zone.title}
        </span>
        {zone.subtitle && (
          <span style={{ color: tokens.zoneSubtitle }} className="text-[10px] truncate">
            {zone.subtitle}
          </span>
        )}
      </div>
    </div>
  );
});

const TopoCustomEdge = memo(function TopoCustomEdge({ data }: EdgeProps<Edge<TopoEdgeData>>) {
  if (!data) return null;
  const {
    geom,
    displayLabel,
    isBundle,
    isBondLinked,
    tokens,
    isSelected,
    isHighlighted,
    isHovered,
    isPathAnimated,
    dimmed,
    showLabel,
    onSelectLink,
    onHoverEnter,
    onHoverLeave,
  } = data;

  const l = geom.link;
  const active = isSelected || isHighlighted || isHovered || isBondLinked;
  const strokeColor = isSelected
    ? tokens.selectionHighlight
    : isBondLinked && l.status !== 'fault'
      ? tokens.selectionHighlight
      : getLinkColor(l, tokens);
  const baseStrokeWidth = isBundle ? geom.strokeWidth + 1.4 : geom.strokeWidth;
  const strokeWidth = active ? baseStrokeWidth + 1.2 : baseStrokeWidth;
  const opacity = dimmed ? 0.14 : active ? 1 : 0.86;

  return (
    <>
      <g
        data-link-id={l.id}
        data-bundle={isBundle ? 'true' : undefined}
        data-bond-linked={isBondLinked ? 'true' : undefined}
        data-testid={`topo-link-${l.id}`}
        style={{ opacity, transition: 'opacity 160ms ease' }}
        className="cursor-pointer"
        onMouseEnter={() => onHoverEnter(l.id)}
        onMouseLeave={() => onHoverLeave(l.id)}
        onClick={(e) => {
          e.stopPropagation();
          onSelectLink(l.id);
        }}
      >
        {active && (
          <path
            d={geom.pathD}
            fill="none"
            stroke={tokens.pathHighlight}
            strokeWidth={baseStrokeWidth + 5}
            strokeOpacity={0.26}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        <BaseEdge
          path={geom.pathD}
          style={{
            stroke: strokeColor,
            strokeWidth,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            vectorEffect: 'non-scaling-stroke',
            strokeDasharray: geom.dashed ? '6 4' : isPathAnimated ? '8 5' : undefined,
            animation: isPathAnimated ? 'rf-topo-flow 0.9s linear infinite' : undefined,
          }}
        />
        {/* 加宽透明点击热区 */}
        <path
          d={geom.pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={14}
          strokeLinecap="round"
        />
      </g>

      {showLabel && displayLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${geom.labelPoint.x.toFixed(1)}px, ${geom.labelPoint.y.toFixed(1)}px)`,
              backgroundColor: tokens.labelBg,
              borderColor:
                isSelected || isHovered || isBondLinked
                  ? tokens.selectionHighlight
                  : tokens.labelBorder,
              color: tokens.labelText,
              zIndex: active ? 40 : 10,
            }}
            className="pointer-events-none px-2 py-0.5 rounded-full border text-[10px] font-mono font-semibold whitespace-nowrap"
          >
            {displayLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const EMPTY_STRING_SET = new Set<string>();
const EMPTY_NUMBER_SET = new Set<number>();

const NODE_TYPES = {
  device: DeviceTopoNode,
  rackZone: RackZoneNode,
};

const EDGE_TYPES = {
  topoEdge: TopoCustomEdge,
};

function NetworkTopoCanvasInner({
  layout,
  linkGeometries,
  bundledLinksByRepId,
  showLinkLabels,
  selectedNodeKey,
  selectedLinkId,
  highlightedNodeKeys,
  highlightedLinkIds,
  dimUnrelated = false,
  fitNonce = 0,
  focusRequest = null,
  onSelectNode,
  onSelectLink,
}: Props) {
  const theme = useTheme();
  const palette = useMemo(() => getPaletteTokens(theme), [theme]);
  const tokens = useMemo(() => getTopologyThemeTokens(theme), [theme]);
  const { fitView, zoomIn, zoomOut, setCenter, getZoom } = useReactFlow();

  const [zoomPercent, setZoomPercent] = useState(100);
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);
  const [hoveredLinkId, setHoveredLinkId] = useState<number | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const lastFitNonceRef = useRef(-1);
  const needsFitRef = useRef(true);

  const hlNodes = highlightedNodeKeys ?? EMPTY_STRING_SET;
  const hlLinks = highlightedLinkIds ?? EMPTY_NUMBER_SET;

  const canvasBondIndex = useMemo(
    () =>
      buildCanvasLinkBondIndex(
        linkGeometries.map((g) => g.link),
        bundledLinksByRepId,
      ),
    [linkGeometries, bundledLinksByRepId],
  );

  const hoveredBondLinkIds = useMemo(() => {
    if (hoveredLinkId === null) return EMPTY_NUMBER_SET;
    return getRelatedCanvasLinkIds(hoveredLinkId, canvasBondIndex);
  }, [hoveredLinkId, canvasBondIndex]);

  const selectedBondLinkIds = useMemo(() => {
    if (selectedLinkId === null) return EMPTY_NUMBER_SET;
    return getRelatedCanvasLinkIds(selectedLinkId, canvasBondIndex);
  }, [selectedLinkId, canvasBondIndex]);

  const hoveredBondNodeKeys = useMemo(() => {
    if (hoveredBondLinkIds.size <= 1) return EMPTY_STRING_SET;
    const keys = new Set<string>();
    for (const geom of linkGeometries) {
      if (hoveredBondLinkIds.has(geom.link.id)) {
        keys.add(geom.link.source_key);
        keys.add(geom.link.target_key);
      }
    }
    return keys;
  }, [hoveredBondLinkIds, linkGeometries]);

  // 限制平移边界在拓扑包围盒四周合理余量内，防止画布无限滑动与漂移
  const translateExtent = useMemo<[[number, number], [number, number]]>(() => {
    const b = layout.bounds;
    const pad = 260;
    return [
      [b.minX - pad, b.minY - pad],
      [b.maxX + pad, b.maxY + pad],
    ];
  }, [layout.bounds]);

  const rfNodes = useMemo<Node[]>(() => {
    const zoneNodes: Node<RackZoneNodeData>[] = layout.zones.map((z) => ({
      id: `zone::${z.id}`,
      type: 'rackZone',
      position: { x: z.x, y: z.y },
      data: { zone: z, tokens },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -10,
      style: { width: z.width, height: z.height, pointerEvents: 'none' },
    }));

    const deviceNodes: Node<DeviceNodeData>[] = layout.nodes.map((box) => {
      const k = box.key;
      const isSelected = selectedNodeKey === k;
      const isHovered = hoveredNodeKey === k || hoveredBondNodeKeys.has(k);
      const isHighlighted = hlNodes.has(k) || isSelected;
      // 仅在主动点击链路 / 路径追踪 / 搜索高亮时虚化其他节点，悬浮常态不虚化
      const dimmed = dimUnrelated && !isHighlighted;
      return {
        id: k,
        type: 'device',
        position: { x: box.x, y: box.y },
        data: {
          box,
          theme,
          tokens,
          isSelected,
          isHighlighted,
          isHovered,
          dimmed,
        },
        draggable: false,
        selectable: true,
        zIndex: isSelected || isHovered ? 20 : 10,
      };
    });

    return [...zoneNodes, ...deviceNodes];
  }, [
    layout.zones,
    layout.nodes,
    tokens,
    theme,
    selectedNodeKey,
    hoveredNodeKey,
    hoveredBondNodeKeys,
    hlNodes,
    dimUnrelated,
  ]);

  const handleEdgeSelect = useCallback(
    (linkId: number) => {
      onSelectLink(linkId);
    },
    [onSelectLink],
  );

  const handleEdgeHoverEnter = useCallback((linkId: number) => {
    setHoveredLinkId(linkId);
  }, []);

  const handleEdgeHoverLeave = useCallback((linkId: number) => {
    setHoveredLinkId((prev) => (prev === linkId ? null : prev));
  }, []);

  const rfEdges = useMemo<Edge<TopoEdgeData>[]>(() => {
    return linkGeometries.map((geom) => {
      const l = geom.link;
      const bundleMembers = bundledLinksByRepId?.get(l.id);
      const isBundle = Boolean(bundleMembers && bundleMembers.length >= 2);
      const isSelected = selectedLinkId === l.id;
      const isHovered = hoveredLinkId === l.id || hoveredBondLinkIds.has(l.id);
      const isBondLinked =
        (hoveredBondLinkIds.size > 1 && hoveredBondLinkIds.has(l.id)) ||
        (selectedBondLinkIds.size > 1 && selectedBondLinkIds.has(l.id));
      const isHighlighted = hlLinks.has(l.id) || isSelected || selectedBondLinkIds.has(l.id);
      // 仅在点击选中链路 / 路径追踪 / 搜索高亮时虚化其他连线，光标悬浮不虚化
      const dimmed = dimUnrelated && !isHighlighted && !isHovered;
      const isPathAnimated =
        (dimUnrelated && isHighlighted) ||
        isSelected ||
        (selectedBondLinkIds.size > 1 && selectedBondLinkIds.has(l.id));
      const displayLabel = formatCanvasEdgeLabel(l, bundleMembers, geom.labelText);
      const showLabel = isHighlighted || isHovered || (showLinkLabels && !geom.labelOccluded);

      return {
        id: `link::${l.id}`,
        source: l.source_key,
        target: l.target_key,
        type: 'topoEdge',
        zIndex: isHighlighted ? 15 : 1,
        data: {
          geom,
          displayLabel,
          isBundle,
          isBondLinked,
          tokens,
          isSelected,
          isHighlighted,
          isHovered,
          isPathAnimated,
          dimmed,
          showLabel,
          onSelectLink: handleEdgeSelect,
          onHoverEnter: handleEdgeHoverEnter,
          onHoverLeave: handleEdgeHoverLeave,
        },
      };
    });
  }, [
    linkGeometries,
    bundledLinksByRepId,
    tokens,
    selectedLinkId,
    hoveredLinkId,
    hoveredBondLinkIds,
    selectedBondLinkIds,
    hlLinks,
    dimUnrelated,
    showLinkLabels,
    handleEdgeSelect,
    handleEdgeHoverEnter,
    handleEdgeHoverLeave,
  ]);

  const runFitView = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      needsFitRef.current = true;
      return;
    }
    needsFitRef.current = false;
    requestAnimationFrame(() => {
      fitView({ padding: 0.14, maxZoom: 1.15, minZoom: 0.3, duration: 240 });
      setTimeout(() => {
        setZoomPercent(Math.round(getZoom() * 100));
      }, 260);
    });
  }, [fitView, getZoom]);

  useEffect(() => {
    if (lastFitNonceRef.current !== fitNonce && layout.nodes.length > 0) {
      lastFitNonceRef.current = fitNonce;
      runFitView();
    }
  }, [fitNonce, layout.nodes.length, runFitView]);

  // 当保活隐藏容器恢复可见时补做一次 fitView
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0 && needsFitRef.current) {
          runFitView();
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [runFitView]);

  // 居中聚焦指定节点
  useEffect(() => {
    if (!focusRequest) return;
    const box = layout.nodeMap[focusRequest.key];
    if (!box) return;
    const targetZoom = Math.max(getZoom(), 0.95);
    setCenter(box.x + box.width / 2, box.y + box.height / 2, {
      zoom: targetZoom,
      duration: 280,
    });
    setZoomPercent(Math.round(targetZoom * 100));
  }, [focusRequest, layout.nodeMap, setCenter, getZoom]);

  const legendItems = useMemo(
    () => [
      { label: '交换机', color: tokens.typeAccents.switch, dashed: false },
      { label: '服务器', color: tokens.typeAccents.server, dashed: false },
      { label: '存储', color: tokens.typeAccents.storage, dashed: false },
      { label: '外部端点', color: tokens.typeAccents.external, dashed: false },
      { label: '光纤', color: tokens.linkColors.fiber, dashed: false },
      { label: 'DAC', color: tokens.linkColors.dac, dashed: false },
      { label: '网线', color: tokens.linkColors.copper, dashed: false },
      { label: '预留', color: tokens.linkColors.reserved, dashed: true },
      { label: '故障', color: tokens.linkColors.fault, dashed: true },
    ],
    [tokens],
  );

  return (
    <div
      ref={containerRef}
      data-testid="topo-canvas-container"
      className="relative w-full h-full overflow-hidden select-none"
      style={{ backgroundColor: tokens.canvasBg }}
    >
      <style>{`
        @keyframes rf-topo-flow {
          to { stroke-dashoffset: -26; }
        }
        .react-flow__attribution { display: none !important; }
      `}</style>

      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        panOnDrag={true}
        zoomOnScroll={true}
        minZoom={0.3}
        maxZoom={2.5}
        translateExtent={translateExtent}
        onlyRenderVisibleElements={true}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_e, node) => {
          if (node.type === 'device') {
            onSelectNode(node.id);
          }
        }}
        onNodeMouseEnter={(_e, node) => {
          if (node.type === 'device') setHoveredNodeKey(node.id);
        }}
        onNodeMouseLeave={() => setHoveredNodeKey(null)}
        onPaneClick={() => {
          onSelectNode(null);
          onSelectLink(null);
        }}
        onMoveEnd={(_e, vp) => {
          if (vp && Number.isFinite(vp.zoom)) {
            setZoomPercent(Math.round(vp.zoom * 100));
          }
        }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.2}
          color={palette.topology.dotGrid}
        />

        {layout.nodes.length > 0 && (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            style={{
              backgroundColor: tokens.legendBg,
              border: `1px solid ${tokens.legendBorder}`,
              borderRadius: 12,
              marginBottom: 46,
              marginRight: 12,
              width: 170,
              height: 108,
            }}
            maskColor={palette.topology.minimapMask}
            nodeColor={(node) => {
              if (node.type !== 'device') return 'transparent';
              const d = node.data as DeviceNodeData | undefined;
              const dt = d?.box?.node?.device_type || 'other';
              return tokens.typeAccents[dt] || tokens.typeAccents.other;
            }}
          />
        )}
      </ReactFlow>

      {/* 空状态提示 */}
      {layout.nodes.length === 0 && (
        <div
          data-testid="topo-empty"
          className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 z-20"
        >
          <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 px-6 py-5 text-center shadow-lg">
            <div className="text-sm font-semibold text-slate-200">暂无符合当前筛选条件的拓扑节点</div>
            <div className="mt-1 text-xs text-slate-400">
              请尝试重置筛选条件，或在「网口接线」中配置设备连接关系
            </div>
          </div>
        </div>
      )}

      {/* 左下角紧凑图例 */}
      <div
        data-testid="topo-legend"
        className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-1.5 text-[11px] shadow-md backdrop-blur max-w-[70%]"
        style={{
          backgroundColor: tokens.legendBg,
          borderColor: tokens.legendBorder,
          color: tokens.textSecondary,
        }}
      >
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            {item.dashed ? (
              <span
                className="inline-block w-3.5 h-0 border-t-2 border-dashed"
                style={{ borderColor: item.color }}
              />
            ) : (
              <span
                className="inline-block w-2.5 h-2.5 rounded-full"
                style={{ backgroundColor: item.color }}
              />
            )}
            <span>{item.label}</span>
          </span>
        ))}
      </div>

      {/* 右下角缩放与自适应控制条 */}
      <div
        className="absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-xl border p-1 shadow-md backdrop-blur"
        style={{
          backgroundColor: tokens.legendBg,
          borderColor: tokens.legendBorder,
        }}
      >
        <Tooltip content="缩小" placement="top" className="text-[11px]">
          <Button
            size="sm"
            isIconOnly
            variant="light"
            data-testid="topo-zoom-out"
            aria-label="缩小"
            className="h-7 w-7 min-w-7 text-slate-300"
            onPress={() => {
              zoomOut({ duration: 160 });
              setTimeout(() => setZoomPercent(Math.round(getZoom() * 100)), 180);
            }}
          >
            <Minus className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
        <span
          data-testid="topo-zoom-value"
          className="px-1.5 text-[11px] font-mono tabular-nums min-w-[44px] text-center"
          style={{ color: tokens.textPrimary }}
        >
          {zoomPercent}%
        </span>
        <Tooltip content="放大" placement="top" className="text-[11px]">
          <Button
            size="sm"
            isIconOnly
            variant="light"
            data-testid="topo-zoom-in"
            aria-label="放大"
            className="h-7 w-7 min-w-7 text-slate-300"
            onPress={() => {
              zoomIn({ duration: 160 });
              setTimeout(() => setZoomPercent(Math.round(getZoom() * 100)), 180);
            }}
          >
            <Plus className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
        <Tooltip content="自适应视图" placement="top" className="text-[11px]">
          <Button
            size="sm"
            isIconOnly
            variant="light"
            data-testid="topo-fit-view"
            aria-label="自适应视图"
            className="h-7 w-7 min-w-7 text-slate-300"
            onPress={runFitView}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

export function NetworkTopoCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <NetworkTopoCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
