import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Input,
  Select,
  SelectItem,
  Switch,
} from '@heroui/react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Check,
  Download,
  Filter,
  Image as ImageIcon,
  Network,
  RefreshCw,
  RotateCcw,
  Route,
  Search,
  Server,
  Tag,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { useTheme } from '../useTheme';
import type { Role } from '../types';
import type {
  LayoutMode,
  NetworkNodeDeviceType,
  NetworkTopologyFilterState,
  NetworkTopologyLink,
  NetworkTopologyNode,
  NetworkTopologyResponse,
} from '../types/networkTopology';
import {
  buildCanvasLinkBondIndex,
  DEFAULT_NETWORK_TOPOLOGY_FILTER,
  filterNetworkTopology,
  findNetworkPaths,
  foldTopologyLinks,
  formatCanvasEdgeLabel,
  getRelatedCanvasLinkIds,
} from '../utils/networkTopoGraph';
import {
  computeElkTopology,
  type ElkTopologyResult,
  type TopologyEdgeStyle,
} from '../utils/networkTopoElk';
import {
  exportTopologyPng,
  exportTopologySvg,
  getDeviceTypeLabel,
  getNetworkPlaneLabel,
} from '../utils/networkTopoExport';
import { FocusNodeRequest, NetworkTopoCanvas } from '../components/NetworkTopoCanvas';
import { NetworkTopoInspector } from '../components/NetworkTopoInspector';
import {
  PAGE_SHELL_CLASS,
  TOOLBAR_INPUT_CLASSNAMES,
  TOOLBAR_REFRESH_BTN_CLASS,
  TOOLBAR_SELECT_CLASSNAMES,
} from '../components/tableStyles';

interface Props {
  role?: Role;
  isActive?: boolean;
  mutationVersion?: number;
  onDataMutated?: () => void;
  onLocateDevice?: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
  returnLabel?: string;
  onReturnBack?: () => void;
}

const EMPTY_NODES: NetworkTopologyNode[] = [];
const EMPTY_LINKS: NetworkTopologyLink[] = [];
const EMPTY_ELK_RESULT: ElkTopologyResult = {
  layout: {
    mode: 'tier',
    nodes: [],
    nodeMap: {},
    zones: [],
    bounds: { minX: 0, minY: 0, maxX: 640, maxY: 360, width: 640, height: 360 },
  },
  linkGeometries: [],
};

const INITIAL_TOPOLOGY_FILTER: NetworkTopologyFilterState = {
  ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
  hideIsolated: true,
};

interface SubgraphFocus {
  kind: 'node' | 'tag' | 'custom';
  title: string;
  tagName?: string;
  seedKeys: string[];
  expandHops: 0 | 1 | 2;
}

function formatSpeedShort(mbps?: number): string {
  if (!mbps || mbps <= 0) return '';
  return mbps >= 1000 ? `${Math.round(mbps / 1000)}G` : `${mbps}M`;
}

export function NetworkTopologyPage({
  isActive = true,
  mutationVersion = 0,
  onLocateDevice,
  returnLabel,
  onReturnBack,
}: Props) {
  const theme = useTheme();

  const [topology, setTopology] = useState<NetworkTopologyResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  const [layoutMode, setLayoutMode] = useState<LayoutMode>('tier');
  const [edgeStyle, setEdgeStyle] = useState<TopologyEdgeStyle>('straight');
  const [filter, setFilter] = useState<NetworkTopologyFilterState>(INITIAL_TOPOLOGY_FILTER);
  const [showLinkLabels, setShowLinkLabels] = useState(true);
  const [collapseBonds, setCollapseBonds] = useState(true);

  // 搜索跳转下拉
  const [searchOpen, setSearchOpen] = useState(false);

  // 选中与关联子图聚焦状态（subgraphFocus 仅通过「返回完整拓扑」按钮退出）
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [subgraphFocus, setSubgraphFocus] = useState<SubgraphFocus | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<number | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [focusRequest, setFocusRequest] = useState<FocusNodeRequest | null>(null);

  // 多选聚焦（自定义环境子图）面板状态
  const [multiFocusOpen, setMultiFocusOpen] = useState(false);
  const [multiFocusQuery, setMultiFocusQuery] = useState('');
  const [multiFocusKeys, setMultiFocusKeys] = useState<string[]>([]);
  const [multiFocusHops, setMultiFocusHops] = useState<0 | 1 | 2>(1);

  // 路径追踪状态
  const [pathPanelOpen, setPathPanelOpen] = useState(false);
  const [pathSourceKey, setPathSourceKey] = useState('');
  const [pathTargetKey, setPathTargetKey] = useState('');
  const [pathSkipFault, setPathSkipFault] = useState(true);
  const [selectedPathIndex, setSelectedPathIndex] = useState(0);

  // 导出状态
  const [exporting, setExporting] = useState<'svg' | 'png' | null>(null);

  const loadTopology = useCallback(async (triggerFit = false) => {
    setLoading(true);
    setError('');
    try {
      const resp = await api.getNetworkTopology();
      setTopology(resp);
      if (triggerFit) {
        setFitNonce((n) => n + 1);
      }
    } catch (err: any) {
      setError(err?.message || '网络拓扑加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTopology(true);
  }, [loadTopology]);

  // 与其它页面联动的数据版本同步
  const lastMutationRef = useRef(mutationVersion);
  useEffect(() => {
    if (isActive && mutationVersion !== lastMutationRef.current) {
      lastMutationRef.current = mutationVersion;
      loadTopology(false);
    }
  }, [isActive, mutationVersion, loadTopology]);

  // 切换模式或结构化筛选条件时自适应居中
  const structuralFilterKey = useMemo(
    () =>
      JSON.stringify({
        layoutMode,
        rowId: filter.rowId,
        rackId: filter.rackId,
        deviceType: filter.deviceType,
        deviceStatus: filter.deviceStatus,
        hideIsolated: filter.hideIsolated,
        subnet: filter.subnet,
        networkPlane: filter.networkPlane,
        linkStatus: filter.linkStatus,
      }),
    [layoutMode, filter],
  );
  const prevFilterKeyRef = useRef(structuralFilterKey);
  useEffect(() => {
    if (prevFilterKeyRef.current !== structuralFilterKey) {
      prevFilterKeyRef.current = structuralFilterKey;
      setFitNonce((n) => n + 1);
    }
  }, [structuralFilterKey]);

  const allNodes = topology?.nodes ?? EMPTY_NODES;
  const allLinks = topology?.links ?? EMPTY_LINKS;
  const facets = topology?.facets;

  const nodeMap = useMemo(() => {
    const map: Record<string, NetworkTopologyNode> = {};
    for (const n of allNodes) map[n.key] = n;
    return map;
  }, [allNodes]);

  const linkMap = useMemo(() => {
    const map: Record<number, NetworkTopologyLink> = {};
    for (const l of allLinks) map[l.id] = l;
    return map;
  }, [allLinks]);

  // 机柜选项随选定机排联动
  const availableRacks = useMemo(() => {
    const list = facets?.racks || [];
    if (filter.rowId === null) return list;
    return list.filter((r) => r.row_id === filter.rowId);
  }, [facets, filter.rowId]);

  // 从全部设备汇总可用标签 / 环境列表（复用平台已有标签体系）
  const availableTags = useMemo(() => {
    const tagMap = new Map<string, { name: string; color: string; nodeKeys: string[] }>();
    for (const n of allNodes) {
      for (const t of n.tags || []) {
        if (!t.name) continue;
        const entry = tagMap.get(t.name) || { name: t.name, color: t.color || '#3B82F6', nodeKeys: [] };
        entry.nodeKeys.push(n.key);
        tagMap.set(t.name, entry);
      }
    }
    return Array.from(tagMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    );
  }, [allNodes]);

  // 过滤子图
  const filtered = useMemo(
    () => filterNetworkTopology(allNodes, allLinks, filter),
    [allNodes, allLinks, filter],
  );

  // 多选聚焦面板的可选设备列表（支持按名称/IP/机柜/标签搜索）
  const multiFocusCandidates = useMemo(() => {
    const q = multiFocusQuery.trim().toLowerCase();
    const list = [...filtered.nodes].sort((a, b) =>
      a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    );
    if (!q) return list;
    return list.filter((n) =>
      [
        n.name,
        n.hostname,
        n.mgmt_ip,
        n.bmc_ip,
        n.rack_code,
        ...(n.tags || []).map((t) => t.name),
      ].some((f) => f && f.toLowerCase().includes(q)),
    );
  }, [filtered.nodes, multiFocusQuery]);

  // 统一子图提取（单节点聚焦 / 按标签环境聚焦 / 多选设备自定义聚焦）
  // 退出子图仅通过顶部「返回完整拓扑」按钮或重置标签下拉触发，点击空白处不退出
  const displayGraph = useMemo(() => {
    if (!subgraphFocus) {
      return {
        nodes: filtered.nodes,
        links: filtered.links,
        isSubgraph: false,
        activeFocus: null as SubgraphFocus | null,
      };
    }

    const visibleKeySet = new Set(filtered.nodes.map((n) => n.key));
    const validSeeds = subgraphFocus.seedKeys.filter((k) => visibleKeySet.has(k));
    if (validSeeds.length === 0) {
      return {
        nodes: filtered.nodes,
        links: filtered.links,
        isSubgraph: false,
        activeFocus: null as SubgraphFocus | null,
      };
    }

    const seedSet = new Set(validSeeds);
    const includedKeys = new Set<string>(validSeeds);
    let frontier = new Set<string>(validSeeds);

    for (let hop = 0; hop < subgraphFocus.expandHops; hop++) {
      const nextFrontier = new Set<string>();
      for (const l of filtered.links) {
        if (frontier.has(l.source_key) && !includedKeys.has(l.target_key)) {
          includedKeys.add(l.target_key);
          nextFrontier.add(l.target_key);
        } else if (frontier.has(l.target_key) && !includedKeys.has(l.source_key)) {
          includedKeys.add(l.source_key);
          nextFrontier.add(l.source_key);
        }
      }
      frontier = nextFrontier;
      if (frontier.size === 0) break;
    }

    const relatedLinks =
      subgraphFocus.kind === 'node'
        ? filtered.links.filter((l) => seedSet.has(l.source_key) || seedSet.has(l.target_key))
        : filtered.links.filter(
            (l) => includedKeys.has(l.source_key) && includedKeys.has(l.target_key),
          );

    const relatedNodes = filtered.nodes.filter((n) => includedKeys.has(n.key));
    return {
      nodes: relatedNodes,
      links: relatedLinks,
      isSubgraph: true,
      activeFocus: subgraphFocus,
    };
  }, [subgraphFocus, filtered.nodes, filtered.links]);

  // 聚合链路折叠与 Bond/MLAG 联动索引
  const foldedGraph = useMemo(
    () => foldTopologyLinks(displayGraph.links, collapseBonds),
    [displayGraph.links, collapseBonds],
  );

  const canvasBondIndex = useMemo(
    () => buildCanvasLinkBondIndex(foldedGraph.links, foldedGraph.bundledLinksByRepId),
    [foldedGraph.links, foldedGraph.bundledLinksByRepId],
  );

  // ELKjs 异步工业级正交分层布局
  const [elkResult, setElkResult] = useState<ElkTopologyResult>(EMPTY_ELK_RESULT);

  useEffect(() => {
    if (displayGraph.nodes.length === 0) {
      setElkResult((prev) =>
        prev.layout.nodes.length === 0 && prev.layout.mode === layoutMode
          ? prev
          : { ...EMPTY_ELK_RESULT, layout: { ...EMPTY_ELK_RESULT.layout, mode: layoutMode } },
      );
      return;
    }
    let cancelled = false;
    computeElkTopology(displayGraph.nodes, foldedGraph.links, layoutMode, edgeStyle)
      .then((res) => {
        if (cancelled) return;
        setElkResult(res);
        setFitNonce((n) => n + 1);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.message || '拓扑布局计算失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [displayGraph.nodes, foldedGraph.links, layoutMode, edgeStyle]);

  const effectiveLayout = elkResult.layout;
  const linkGeometries = elkResult.linkGeometries;

  const exportLinkGeometries = useMemo(
    () =>
      linkGeometries.map((geom) => {
        const members = foldedGraph.bundledLinksByRepId.get(geom.link.id);
        const isBundle = Boolean(members && members.length >= 2);
        return {
          ...geom,
          labelText: formatCanvasEdgeLabel(geom.link, members, geom.labelText),
          strokeWidth: isBundle ? geom.strokeWidth + 1.4 : geom.strokeWidth,
        };
      }),
    [linkGeometries, foldedGraph.bundledLinksByRepId],
  );

  const effectiveSelectedLinkId = useMemo(() => {
    if (selectedLinkId === null) return null;
    return foldedGraph.repIdByMemberId.get(selectedLinkId) ?? selectedLinkId;
  }, [selectedLinkId, foldedGraph.repIdByMemberId]);

  const isSelectedLinkVisible =
    selectedLinkId !== null && foldedGraph.repIdByMemberId.has(selectedLinkId);
  const visibleSelectedLinkId = isSelectedLinkVisible ? effectiveSelectedLinkId : null;

  // 路径计算（仅在起点、终点均选定时触发）
  const pathSearchResult = useMemo(() => {
    if (!pathPanelOpen || !pathSourceKey || !pathTargetKey) return null;
    return findNetworkPaths(filtered.nodes, filtered.links, pathSourceKey, pathTargetKey, {
      skipFault: pathSkipFault,
      maxPaths: 5,
      maxDepth: 10,
    });
  }, [pathPanelOpen, pathSourceKey, pathTargetKey, pathSkipFault, filtered.nodes, filtered.links]);

  useEffect(() => {
    setSelectedPathIndex(0);
  }, [pathSourceKey, pathTargetKey, pathSkipFault]);

  const activePath =
    pathSearchResult && pathSearchResult.reachable
      ? pathSearchResult.paths[
          Math.min(selectedPathIndex, Math.max(0, pathSearchResult.paths.length - 1))
        ] || null
      : null;

  // 高亮与降暗计算（路径追踪 > 点击选中链路含聚合联动 > 关键词检索高亮；常态不虚化）
  const { highlightedNodeKeys, highlightedLinkIds, dimUnrelated } = useMemo(() => {
    if (activePath) {
      const mappedLinkIds = new Set<number>();
      for (const id of activePath.linkIds) {
        mappedLinkIds.add(foldedGraph.repIdByMemberId.get(id) ?? id);
      }
      return {
        highlightedNodeKeys: new Set(activePath.nodeKeys),
        highlightedLinkIds: mappedLinkIds,
        dimUnrelated: true,
      };
    }

    if (visibleSelectedLinkId !== null) {
      const selLink = linkMap[visibleSelectedLinkId];
      if (selLink) {
        const relatedIds = getRelatedCanvasLinkIds(visibleSelectedLinkId, canvasBondIndex);
        const hNodes = new Set<string>([selLink.source_key, selLink.target_key]);
        for (const l of foldedGraph.links) {
          if (relatedIds.has(l.id)) {
            hNodes.add(l.source_key);
            hNodes.add(l.target_key);
          }
        }
        return {
          highlightedNodeKeys: hNodes,
          highlightedLinkIds: relatedIds,
          dimUnrelated: true,
        };
      }
    }

    const q = filter.searchQuery.trim();
    if (q) {
      const hNodes = new Set(filtered.matchedNodeKeys);
      const hLinks = new Set<number>();
      for (const id of filtered.matchedLinkIds) {
        hLinks.add(foldedGraph.repIdByMemberId.get(id) ?? id);
      }
      for (const l of filtered.links) {
        if (hNodes.has(l.source_key) || hNodes.has(l.target_key)) {
          hLinks.add(foldedGraph.repIdByMemberId.get(l.id) ?? l.id);
        }
      }
      return {
        highlightedNodeKeys: hNodes,
        highlightedLinkIds: hLinks,
        dimUnrelated: true,
      };
    }

    return {
      highlightedNodeKeys: new Set<string>(),
      highlightedLinkIds: new Set<number>(),
      dimUnrelated: false,
    };
  }, [
    activePath,
    visibleSelectedLinkId,
    linkMap,
    canvasBondIndex,
    foldedGraph.links,
    foldedGraph.repIdByMemberId,
    filter.searchQuery,
    filtered,
  ]);

  // 搜索跳转命中列表
  const searchJumpNodes = useMemo(() => {
    const q = filter.searchQuery.trim();
    if (!q) return [];
    return filtered.nodes
      .filter((n) => filtered.matchedNodeKeys.has(n.key))
      .slice(0, 12);
  }, [filter.searchQuery, filtered.nodes, filtered.matchedNodeKeys]);

  // 可供路径选择器的可见节点列表
  const selectableVisibleNodes = useMemo(
    () =>
      [...filtered.nodes].sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
      ),
    [filtered.nodes],
  );

  const selectedNode = selectedNodeKey ? nodeMap[selectedNodeKey] || null : null;
  const selectedLink =
    effectiveSelectedLinkId !== null ? linkMap[effectiveSelectedLinkId] || null : null;

  const selectedBundledMembers = useMemo(
    () =>
      visibleSelectedLinkId !== null
        ? foldedGraph.bundledLinksByRepId.get(visibleSelectedLinkId)
        : undefined,
    [visibleSelectedLinkId, foldedGraph.bundledLinksByRepId],
  );

  const relatedBondLinks = useMemo(() => {
    if (visibleSelectedLinkId === null) return [];
    const relatedIds = getRelatedCanvasLinkIds(visibleSelectedLinkId, canvasBondIndex);
    if (relatedIds.size <= 1) return [];
    return foldedGraph.links.filter(
      (l) => l.id !== visibleSelectedLinkId && relatedIds.has(l.id),
    );
  }, [visibleSelectedLinkId, canvasBondIndex, foldedGraph.links]);

  const handleExpandBonds = useCallback((focusLinkId?: number) => {
    setCollapseBonds(false);
    if (focusLinkId !== undefined) {
      setSelectedLinkId(focusLinkId);
      setSelectedNodeKey(null);
    }
  }, []);

  const handleSelectNode = useCallback(
    (nodeKey: string | null) => {
      setSelectedNodeKey(nodeKey);
      if (nodeKey) {
        const node = nodeMap[nodeKey];
        setSubgraphFocus({
          kind: 'node',
          title: node?.name || nodeKey,
          seedKeys: [nodeKey],
          expandHops: 1,
        });
        setSelectedLinkId(null);
      }
    },
    [nodeMap],
  );

  const handleSelectLink = useCallback((linkId: number | null) => {
    setSelectedLinkId(linkId);
    if (linkId !== null) setSelectedNodeKey(null);
  }, []);

  const handleExitSubgraph = useCallback(() => {
    setSubgraphFocus(null);
    setSelectedNodeKey(null);
    setSelectedLinkId(null);
  }, []);

  const handleSelectTagEnv = useCallback(
    (tagName: string) => {
      if (!tagName || tagName === 'all') {
        if (subgraphFocus?.kind === 'tag') {
          setSubgraphFocus(null);
        }
        return;
      }
      const found = availableTags.find((t) => t.name === tagName);
      if (!found || found.nodeKeys.length === 0) return;
      setSelectedNodeKey(null);
      setSelectedLinkId(null);
      setSubgraphFocus({
        kind: 'tag',
        title: `环境/标签：${found.name}`,
        tagName: found.name,
        seedKeys: found.nodeKeys,
        expandHops: 1,
      });
    },
    [availableTags, subgraphFocus?.kind],
  );

  const handleApplyMultiFocus = useCallback(() => {
    if (multiFocusKeys.length === 0) return;
    setSelectedNodeKey(null);
    setSelectedLinkId(null);
    setSubgraphFocus({
      kind: 'custom',
      title: `多选聚焦（已选 ${multiFocusKeys.length} 台设备）`,
      seedKeys: [...multiFocusKeys],
      expandHops: multiFocusHops,
    });
    setMultiFocusOpen(false);
  }, [multiFocusKeys, multiFocusHops]);

  const triggerFocusNode = useCallback((nodeKey: string) => {
    setFocusRequest({ key: nodeKey, nonce: Date.now() });
  }, []);

  const handleResetFilters = () => {
    setFilter(INITIAL_TOPOLOGY_FILTER);
    setSearchOpen(false);
    setMsg('');
  };

  const handleExportSvg = () => {
    setExporting('svg');
    setError('');
    try {
      exportTopologySvg({
        layout: effectiveLayout,
        links: foldedGraph.links,
        linkGeometries: exportLinkGeometries,
        theme,
        title: displayGraph.activeFocus
          ? `RackOps 网络拓扑图 (${displayGraph.activeFocus.title})`
          : `RackOps 网络拓扑图 (${layoutMode === 'tier' ? '拓扑视图' : '机柜分组'})`,
        stats: displayGraph.isSubgraph ? undefined : filtered.stats,
        showLinkLabels,
        highlightedNodeKeys,
        highlightedLinkIds,
        selectedNodeKey,
        selectedLinkId: visibleSelectedLinkId,
        dimUnrelated,
        includeLegend: true,
      });
      setMsg('已导出 SVG 拓扑图');
    } catch (err: any) {
      setError(err?.message || '导出 SVG 失败');
    } finally {
      setExporting(null);
    }
  };

  const handleExportPng = async () => {
    setExporting('png');
    setError('');
    try {
      const dim = await exportTopologyPng({
        layout: effectiveLayout,
        links: foldedGraph.links,
        linkGeometries: exportLinkGeometries,
        theme,
        title: displayGraph.activeFocus
          ? `RackOps 网络拓扑图 (${displayGraph.activeFocus.title})`
          : `RackOps 网络拓扑图 (${layoutMode === 'tier' ? '拓扑视图' : '机柜分组'})`,
        stats: displayGraph.isSubgraph ? undefined : filtered.stats,
        showLinkLabels,
        highlightedNodeKeys,
        highlightedLinkIds,
        selectedNodeKey,
        selectedLinkId: visibleSelectedLinkId,
        dimUnrelated,
        includeLegend: true,
      });
      setMsg(`已导出 PNG 拓扑图 (${dim.width}×${dim.height})`);
    } catch (err: any) {
      setError(err?.message || '导出 PNG 失败');
    } finally {
      setExporting(null);
    }
  };

  const renderSelectValue = (val: string | null | undefined, fallback: string) =>
    val ? val : fallback;

  return (
    <div className={PAGE_SHELL_CLASS} data-testid="network-topology-page">
      {/* 顶部工作台主工具栏 */}
      <div className="border-b border-slate-800/70 bg-slate-950/75 px-4 py-2 space-y-2 shrink-0">
        {/* 第一行：视图切换、搜索、路径、布局与导出 */}
        <div className="flex flex-wrap items-center gap-2">
          {returnLabel && onReturnBack && (
            <Button
              size="sm"
              variant="flat"
              color="primary"
              className="h-8 text-xs shrink-0"
              startContent={<ArrowLeft className="w-3.5 h-3.5" />}
              onPress={onReturnBack}
            >
              {returnLabel}
            </Button>
          )}

          <div
            data-testid="topo-stats-chip"
            className="inline-flex items-center gap-2.5 text-xs text-slate-400 shrink-0"
          >
            <span className="inline-flex items-center gap-1.5">
              <Network className="w-3.5 h-3.5 text-slate-500" />
              <span>节点 {filtered.stats.total_nodes}</span>
            </span>
            <span>链路 {filtered.stats.total_links}</span>
            {filtered.stats.fault_links > 0 && (
              <span className="text-rose-400 font-medium">故障 {filtered.stats.fault_links}</span>
            )}
          </div>

          {/* 排版模式与连线样式切换 */}
          <div data-tour="nettopo-layout" className="inline-flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center rounded-lg border border-slate-700/80 bg-slate-900 p-0.5 shrink-0">
              <Button
                size="sm"
                variant={layoutMode === 'tier' ? 'flat' : 'light'}
                color={layoutMode === 'tier' ? 'primary' : 'default'}
                data-testid="topo-mode-tier"
                className="h-7 px-2.5 text-xs"
                startContent={<Network className="w-3.5 h-3.5" />}
                onPress={() => setLayoutMode('tier')}
              >
                拓扑视图
              </Button>
              <Button
                size="sm"
                variant={layoutMode === 'rack' ? 'flat' : 'light'}
                color={layoutMode === 'rack' ? 'primary' : 'default'}
                data-testid="topo-mode-rack"
                className="h-7 px-2.5 text-xs"
                startContent={<Server className="w-3.5 h-3.5" />}
                onPress={() => setLayoutMode('rack')}
              >
                机柜分组
              </Button>
            </div>

            {/* 连线样式切换（默认直线树状图，可切正交折线） */}
            <div className="inline-flex items-center rounded-lg border border-slate-700/80 bg-slate-900 p-0.5 shrink-0">
              <Button
                size="sm"
                variant={edgeStyle === 'straight' ? 'flat' : 'light'}
                color={edgeStyle === 'straight' ? 'primary' : 'default'}
                data-testid="topo-edge-straight"
                className="h-7 px-2.5 text-xs"
                onPress={() => setEdgeStyle('straight')}
              >
                直线
              </Button>
              <Button
                size="sm"
                variant={edgeStyle === 'ortho' ? 'flat' : 'light'}
                color={edgeStyle === 'ortho' ? 'primary' : 'default'}
                data-testid="topo-edge-ortho"
                className="h-7 px-2.5 text-xs"
                onPress={() => setEdgeStyle('ortho')}
              >
                折线
              </Button>
            </div>
          </div>

          {/* 实时搜索、路径追踪与多选聚焦工具组 */}
          <div data-tour="nettopo-search-path" className="inline-flex flex-wrap items-center gap-2">
            {/* 实时搜索与快捷定位下拉 */}
            <div className="relative w-64 max-w-full">
              <Input
                size="sm"
                isClearable
                data-testid="topo-search-input"
                placeholder="搜索设备名 / IP / 机柜 / 标签"
                value={filter.searchQuery}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
                onValueChange={(v) => {
                  setFilter((prev) => ({ ...prev, searchQuery: v }));
                  setSearchOpen(true);
                }}
                startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
                classNames={TOOLBAR_INPUT_CLASSNAMES}
              />
              {searchOpen && filter.searchQuery.trim() !== '' && (
                <div
                  data-testid="topo-search-dropdown"
                  className="absolute left-0 right-0 top-9 z-40 rounded-xl border border-slate-700 bg-slate-900 shadow-xl max-h-64 overflow-y-auto divide-y divide-slate-800"
                >
                  {searchJumpNodes.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-slate-500">
                      无匹配的可见节点
                    </div>
                  ) : (
                    searchJumpNodes.map((n) => (
                      <button
                        key={n.key}
                        type="button"
                        data-testid={`topo-search-hit-${n.key}`}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-slate-800 flex items-center justify-between gap-2"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectNode(n.key);
                          triggerFocusNode(n.key);
                          setSearchOpen(false);
                        }}
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-100 truncate">{n.name}</div>
                          <div className="text-[10px] font-mono text-slate-400 truncate">
                            {n.mgmt_ip || n.bmc_ip || getDeviceTypeLabel(n.device_type)}
                          </div>
                        </div>
                        <span className="text-[10px] font-mono text-sky-400 shrink-0">
                          {n.rack_code || (n.kind === 'external' ? 'EXT' : '')}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <Button
              size="sm"
              variant={pathPanelOpen ? 'flat' : 'bordered'}
              color={pathPanelOpen ? 'primary' : 'default'}
              data-testid="topo-path-toggle"
              className={`h-8 text-xs shrink-0 ${pathPanelOpen ? '' : 'border-slate-700 text-slate-200 bg-slate-900'}`}
              startContent={<Route className="w-3.5 h-3.5" />}
              onPress={() => {
                setPathPanelOpen((v) => !v);
                setMultiFocusOpen(false);
              }}
            >
              路径追踪
            </Button>

            <Button
              size="sm"
              variant={multiFocusOpen || subgraphFocus?.kind === 'custom' ? 'flat' : 'bordered'}
              color={multiFocusOpen || subgraphFocus?.kind === 'custom' ? 'primary' : 'default'}
              data-testid="topo-multi-focus-toggle"
              className={`h-8 text-xs shrink-0 ${
                multiFocusOpen || subgraphFocus?.kind === 'custom'
                  ? ''
                  : 'border-slate-700 text-slate-200 bg-slate-900'
              }`}
              startContent={<Filter className="w-3.5 h-3.5" />}
              onPress={() => {
                setMultiFocusOpen((v) => !v);
                setPathPanelOpen(false);
              }}
            >
              多选聚焦{multiFocusKeys.length > 0 ? ` (${multiFocusKeys.length})` : ''}
            </Button>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="flat"
              data-testid="topo-refresh-btn"
              className={TOOLBAR_REFRESH_BTN_CLASS}
              isLoading={loading}
              startContent={<RefreshCw className="w-3.5 h-3.5" />}
              onPress={() => loadTopology(false)}
            >
              刷新
            </Button>

            <div data-tour="nettopo-export" className="inline-flex items-center gap-1.5">
              <Button
                size="sm"
                variant="flat"
                data-testid="topo-export-svg"
                className={TOOLBAR_REFRESH_BTN_CLASS}
                isLoading={exporting === 'svg'}
                startContent={<Download className="w-3.5 h-3.5" />}
                onPress={handleExportSvg}
              >
                导出 SVG
              </Button>
              <Button
                size="sm"
                variant="flat"
                data-testid="topo-export-png"
                className={TOOLBAR_REFRESH_BTN_CLASS}
                isLoading={exporting === 'png'}
                startContent={<ImageIcon className="w-3.5 h-3.5" />}
                onPress={handleExportPng}
              >
                导出 PNG
              </Button>
            </div>
          </div>
        </div>

        {/* 第二行：多维度筛选栏 */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            disableAnimation
            size="sm"
            aria-label="按机排筛选"
            data-testid="topo-filter-row"
            selectedKeys={[filter.rowId !== null ? String(filter.rowId) : 'all']}
            onChange={(e) => {
              const val = e.target.value;
              const nextRow = !val || val === 'all' ? null : Number(val);
              setFilter((prev) => ({
                ...prev,
                rowId: nextRow,
                rackId: null,
              }));
            }}
            className="w-28"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
          >
            {[
              <SelectItem key="all">全部机排</SelectItem>,
              ...(facets?.rows || []).map((r) => (
                <SelectItem key={String(r.id)}>{r.name}</SelectItem>
              )),
            ]}
          </Select>

          <Select
            disableAnimation
            size="sm"
            aria-label="按机柜筛选"
            data-testid="topo-filter-rack"
            selectedKeys={[
              filter.rackId !== null && availableRacks.some((r) => r.id === filter.rackId)
                ? String(filter.rackId)
                : 'all',
            ]}
            onChange={(e) => {
              const val = e.target.value;
              setFilter((prev) => ({
                ...prev,
                rackId: !val || val === 'all' ? null : Number(val),
              }));
            }}
            className="w-32"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
          >
            {[
              <SelectItem key="all">全部机柜</SelectItem>,
              ...availableRacks.map((rk) => (
                <SelectItem key={String(rk.id)} textValue={rk.code}>
                  {rk.code} ({rk.row_name})
                </SelectItem>
              )),
            ]}
          </Select>

          <Select
            disableAnimation
            size="sm"
            aria-label="按设备类型筛选"
            data-testid="topo-filter-device-type"
            selectedKeys={[filter.deviceType]}
            onChange={(e) =>
              setFilter((prev) => ({
                ...prev,
                deviceType: (e.target.value || 'all') as NetworkNodeDeviceType | 'all',
              }))
            }
            className="w-32"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
          >
            <SelectItem key="all">全部类型</SelectItem>
            <SelectItem key="switch">交换机</SelectItem>
            <SelectItem key="server">服务器</SelectItem>
            <SelectItem key="storage">存储</SelectItem>
            <SelectItem key="other">其他设备</SelectItem>
            <SelectItem key="external">外部端点</SelectItem>
          </Select>

          <Select
            disableAnimation
            size="sm"
            aria-label="按 IP 网段筛选"
            data-testid="topo-filter-subnet"
            selectedKeys={[
              filter.subnet && (facets?.subnets || []).includes(filter.subnet)
                ? filter.subnet
                : 'all',
            ]}
            onChange={(e) => {
              const val = e.target.value;
              setFilter((prev) => ({
                ...prev,
                subnet: !val || val === 'all' ? '' : val,
              }));
            }}
            className="w-40"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
          >
            {[
              <SelectItem key="all">全部网段</SelectItem>,
              ...(facets?.subnets || []).map((s) => (
                <SelectItem key={s}>{s}</SelectItem>
              )),
            ]}
          </Select>

          <Select
            disableAnimation
            size="sm"
            aria-label="按环境或标签筛选关联拓扑"
            data-testid="topo-filter-tag"
            selectedKeys={[
              subgraphFocus?.kind === 'tag' && subgraphFocus.tagName
                ? subgraphFocus.tagName
                : 'all',
            ]}
            onChange={(e) => handleSelectTagEnv(e.target.value)}
            className="w-44"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
          >
            {[
              <SelectItem key="all">全部环境 / 标签</SelectItem>,
              ...availableTags.map((t) => (
                <SelectItem key={t.name} textValue={t.name}>
                  {t.name} ({t.nodeKeys.length} 台)
                </SelectItem>
              )),
            ]}
          </Select>

          <Switch
            size="sm"
            data-testid="topo-toggle-hide-isolated"
            isSelected={filter.hideIsolated}
            onValueChange={(v) => setFilter((prev) => ({ ...prev, hideIsolated: v }))}
            className="text-[11px]"
          >
            隐藏孤立节点
          </Switch>

          <Switch
            size="sm"
            data-testid="topo-toggle-link-labels"
            isSelected={showLinkLabels}
            onValueChange={setShowLinkLabels}
            className="text-[11px]"
          >
            链路标签
          </Switch>

          <Switch
            size="sm"
            data-testid="topo-toggle-collapse-bonds"
            isSelected={collapseBonds}
            onValueChange={setCollapseBonds}
            className="text-[11px]"
          >
            聚合链路折叠
          </Switch>

          {filtered.hasActiveFilters && (
            <Button
              size="sm"
              variant="light"
              color="warning"
              data-testid="topo-reset-filters"
              className="h-7 px-2 text-[11px]"
              startContent={<RotateCcw className="w-3 h-3" />}
              onPress={handleResetFilters}
            >
              重置筛选
            </Button>
          )}
        </div>
      </div>

      {/* 多选设备聚焦面板 */}
      {multiFocusOpen && (
        <div
          data-testid="topo-multi-focus-panel"
          className="border-b border-slate-800 bg-slate-900/95 px-4 py-2.5 space-y-2.5 shrink-0"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-sky-400 flex items-center gap-1.5 shrink-0">
              <Filter className="w-3.5 h-3.5" />
              多选设备聚焦
            </span>
            <Input
              size="sm"
              isClearable
              data-testid="topo-multi-focus-search"
              placeholder="搜索并勾选设备"
              value={multiFocusQuery}
              onValueChange={setMultiFocusQuery}
              startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
              className="w-80 max-w-full"
              classNames={TOOLBAR_INPUT_CLASSNAMES}
            />

            {/* 关联扩展范围 */}
            <div className="inline-flex items-center rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px]">
              {(
                [
                  { hops: 1 as const, label: '直连设备 (1跳)' },
                  { hops: 2 as const, label: '2跳范围' },
                  { hops: 0 as const, label: '仅所选设备' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.hops}
                  type="button"
                  onClick={() => setMultiFocusHops(opt.hops)}
                  className={`px-2 py-1 rounded-md transition ${
                    multiFocusHops === opt.hops
                      ? 'bg-sky-500/20 text-sky-300 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              {multiFocusKeys.length > 0 && (
                <Button
                  size="sm"
                  variant="light"
                  data-testid="topo-multi-focus-clear"
                  className="h-7 text-xs text-slate-400"
                  onPress={() => setMultiFocusKeys([])}
                >
                  清空已选
                </Button>
              )}
              <Button
                size="sm"
                color="primary"
                variant="flat"
                data-testid="topo-multi-focus-apply"
                isDisabled={multiFocusKeys.length === 0}
                className="h-7 px-3 text-xs font-semibold"
                onPress={handleApplyMultiFocus}
              >
                应用聚焦 ({multiFocusKeys.length})
              </Button>
              <Button
                size="sm"
                isIconOnly
                variant="light"
                aria-label="关闭多选面板"
                className="h-7 w-7 min-w-7 text-slate-400"
                onPress={() => setMultiFocusOpen(false)}
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          {/* 快捷按标签批量勾选 */}
          {availableTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-500 flex items-center gap-1">
                <Tag className="w-3 h-3" />
                按标签快选：
              </span>
              {availableTags.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  className="px-2 py-0.5 rounded-full border border-slate-700 bg-slate-800/80 text-slate-300 hover:border-sky-400 hover:text-sky-300 transition"
                  onClick={() =>
                    setMultiFocusKeys((prev) => Array.from(new Set([...prev, ...t.nodeKeys])))
                  }
                >
                  + {t.name} ({t.nodeKeys.length})
                </button>
              ))}
            </div>
          )}

          {/* 设备多选网格 */}
          <div className="max-h-40 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-1 pr-1">
            {multiFocusCandidates.map((n) => {
              const checked = multiFocusKeys.includes(n.key);
              return (
                <button
                  key={n.key}
                  type="button"
                  data-testid={`topo-multi-pick-${n.key}`}
                  onClick={() =>
                    setMultiFocusKeys((prev) =>
                      prev.includes(n.key)
                        ? prev.filter((k) => k !== n.key)
                        : [...prev, n.key],
                    )
                  }
                  className={`flex items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] transition ${
                    checked
                      ? 'bg-sky-500/15 text-sky-200'
                      : 'text-slate-300 hover:bg-slate-800/70'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 border ${
                      checked
                        ? 'bg-[var(--rk-primary-solid)] border-[var(--rk-primary-solid)] text-white'
                        : 'border-slate-600 bg-slate-900'
                    }`}
                  >
                    {checked && <Check className="w-2.5 h-2.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{n.name}</div>
                    <div className="text-[10px] font-mono text-slate-400 truncate">
                      {n.mgmt_ip || n.rack_code || getDeviceTypeLabel(n.device_type)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 路径追踪面板 */}
      {pathPanelOpen && (
        <div
          data-testid="topo-path-panel"
          className="border-b border-slate-800 bg-slate-900/90 px-4 py-2.5 space-y-2 shrink-0"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-sky-400 flex items-center gap-1.5 shrink-0">
              <Route className="w-3.5 h-3.5" />
              路径追踪
            </span>

            <Select
              disableAnimation
              size="sm"
              aria-label="路径起点"
              data-testid="topo-path-source"
              placeholder="选择起点"
              selectedKeys={
                pathSourceKey && selectableVisibleNodes.some((n) => n.key === pathSourceKey)
                  ? [pathSourceKey]
                  : []
              }
              onChange={(e) => setPathSourceKey(e.target.value)}
              className="w-56"
              classNames={TOOLBAR_SELECT_CLASSNAMES}
            >
              {selectableVisibleNodes.map((n) => (
                <SelectItem key={n.key} textValue={n.name}>
                  {n.name} {n.rack_code ? `(${n.rack_code})` : ''}
                </SelectItem>
              ))}
            </Select>

            <Button
              size="sm"
              isIconOnly
              variant="flat"
              aria-label="交换起点和终点"
              className="h-8 w-8 min-w-8 bg-slate-800 text-slate-300"
              onPress={() => {
                setPathSourceKey(pathTargetKey);
                setPathTargetKey(pathSourceKey);
              }}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
            </Button>

            <Select
              disableAnimation
              size="sm"
              aria-label="路径终点"
              data-testid="topo-path-target"
              placeholder="选择终点"
              selectedKeys={
                pathTargetKey && selectableVisibleNodes.some((n) => n.key === pathTargetKey)
                  ? [pathTargetKey]
                  : []
              }
              onChange={(e) => setPathTargetKey(e.target.value)}
              className="w-56"
              classNames={TOOLBAR_SELECT_CLASSNAMES}
            >
              {selectableVisibleNodes.map((n) => (
                <SelectItem key={n.key} textValue={n.name}>
                  {n.name} {n.rack_code ? `(${n.rack_code})` : ''}
                </SelectItem>
              ))}
            </Select>

            <Switch
              size="sm"
              data-testid="topo-path-skip-fault"
              isSelected={pathSkipFault}
              onValueChange={setPathSkipFault}
              className="text-[11px]"
            >
              跳过故障链路
            </Switch>

            {(pathSourceKey || pathTargetKey) && (
              <Button
                size="sm"
                variant="light"
                data-testid="topo-path-clear"
                className="h-7 text-xs text-slate-400"
                startContent={<X className="w-3.5 h-3.5" />}
                onPress={() => {
                  setPathSourceKey('');
                  setPathTargetKey('');
                }}
              >
                清除路径
              </Button>
            )}
          </div>

          {/* 路径结果展示 */}
          {pathSearchResult && (
            <div className="space-y-1.5 text-xs">
              {!pathSearchResult.reachable ? (
                <div
                  data-testid="topo-path-unreachable"
                  className="text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-1.5"
                >
                  {pathSearchResult.reason || '两节点间不可达'}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">
                      找到 {pathSearchResult.paths.length} 条可用路径：
                    </span>
                    {pathSearchResult.paths.map((p, idx) => (
                      <Button
                        key={idx}
                        size="sm"
                        variant={selectedPathIndex === idx ? 'flat' : 'bordered'}
                        color={selectedPathIndex === idx ? 'primary' : 'default'}
                        data-testid={`topo-path-item-${idx}`}
                        className="h-6 px-2.5 text-[11px]"
                        onPress={() => setSelectedPathIndex(idx)}
                      >
                        {p.isSelf
                          ? '同节点 (0 跳)'
                          : `路径 ${idx + 1}（${p.hopCount} 跳）`}
                      </Button>
                    ))}
                  </div>

                  {activePath && !activePath.isSelf && (
                    <div
                      data-testid="topo-path-hops"
                      className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]"
                    >
                      {activePath.hops.map((hop, idx) => {
                        const fromNode = nodeMap[hop.fromKey];
                        const toNode = nodeMap[hop.toKey];
                        const link = hop.representativeLink;
                        const aIsFrom = link.source_key === hop.fromKey;
                        const fromPort = aIsFrom
                          ? link.a_port_name
                          : link.b_port_name || link.b_external;
                        const toPort = aIsFrom
                          ? link.b_port_name || link.b_external
                          : link.a_port_name;
                        const spd = formatSpeedShort(
                          Math.max(link.a_port_speed_mbps || 0, link.b_port_speed_mbps || 0),
                        );
                        const edgeMeta = [
                          spd,
                          link.cable_kind ? link.cable_kind.toUpperCase() : '',
                          getNetworkPlaneLabel(link.network_plane),
                        ]
                          .filter(Boolean)
                          .join(' / ');
                        return (
                          <div key={idx} className="inline-flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              className="font-semibold text-sky-300 hover:underline"
                              onClick={() => {
                                handleSelectNode(hop.fromKey);
                                triggerFocusNode(hop.fromKey);
                              }}
                            >
                              {renderSelectValue(fromNode?.name, hop.fromKey)}
                            </button>
                            <span className="font-mono text-slate-400">({fromPort || '?'})</span>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-emerald-300 hover:bg-slate-800 font-mono text-[10px] transition-colors"
                              onClick={() => handleSelectLink(link.id)}
                            >
                              <ArrowRight className="w-3 h-3 text-slate-500" />
                              <span>{edgeMeta}</span>
                              {hop.parallelCount > 1 && (
                                <span className="text-slate-400">(+{hop.parallelCount - 1} 冗余)</span>
                              )}
                              <ArrowRight className="w-3 h-3 text-slate-500" />
                            </button>
                            <span className="font-mono text-slate-400">({toPort || '?'})</span>
                            {idx === activePath.hops.length - 1 && (
                              <button
                                type="button"
                                className="font-semibold text-sky-300 hover:underline"
                                onClick={() => {
                                  handleSelectNode(hop.toKey);
                                  triggerFocusNode(hop.toKey);
                                }}
                              >
                                {renderSelectValue(toNode?.name, hop.toKey)}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* 状态反馈条 */}
      {msg && (
        <div
          data-testid="topo-msg-banner"
          className="px-4 py-1.5 text-xs text-emerald-400 bg-emerald-500/10 border-b border-emerald-500/20 flex items-center justify-between shrink-0"
        >
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg('')} className="hover:opacity-75">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div
          data-testid="topo-error-banner"
          className="px-4 py-1.5 text-xs text-red-400 bg-red-500/10 border-b border-red-500/20 flex items-center justify-between shrink-0"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="hover:opacity-75">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 主画布 + 右侧详情检查器 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 min-w-0 relative">
          {displayGraph.activeFocus && (
            <div
              data-testid="topo-subgraph-banner"
              className="absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2.5 rounded-full border border-sky-500/40 bg-slate-900/92 px-3.5 py-1 text-xs text-slate-100 shadow-lg backdrop-blur"
            >
              <span className="text-sky-400 font-semibold truncate max-w-[260px]">
                {displayGraph.activeFocus.title}
              </span>
              <span className="text-slate-400 text-[11px] shrink-0">
                {displayGraph.nodes.length} 节点 / {displayGraph.links.length} 链路
              </span>
              {displayGraph.activeFocus.kind !== 'node' && (
                <div className="inline-flex items-center gap-1 border-l border-slate-700/80 pl-2 text-[11px]">
                  {(
                    [
                      { hops: 1 as const, label: '1跳' },
                      { hops: 2 as const, label: '2跳' },
                      { hops: 0 as const, label: '仅所选' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.hops}
                      type="button"
                      onClick={() =>
                        setSubgraphFocus((prev) =>
                          prev ? { ...prev, expandHops: opt.hops } : prev,
                        )
                      }
                      className={`px-1.5 py-0.5 rounded transition ${
                        displayGraph.activeFocus?.expandHops === opt.hops
                          ? 'bg-sky-500/15 text-sky-300 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
              <Button
                size="sm"
                variant="flat"
                color="primary"
                data-testid="topo-exit-subgraph"
                className="h-6 px-2.5 text-[11px] min-w-0"
                startContent={<ArrowLeft className="w-3 h-3" />}
                onPress={handleExitSubgraph}
              >
                返回完整拓扑
              </Button>
            </div>
          )}

          <NetworkTopoCanvas
            layout={effectiveLayout}
            linkGeometries={linkGeometries}
            bundledLinksByRepId={foldedGraph.bundledLinksByRepId}
            showLinkLabels={showLinkLabels}
            selectedNodeKey={selectedNodeKey}
            selectedLinkId={visibleSelectedLinkId}
            highlightedNodeKeys={highlightedNodeKeys}
            highlightedLinkIds={highlightedLinkIds}
            dimUnrelated={dimUnrelated}
            fitNonce={fitNonce}
            focusRequest={focusRequest}
            onSelectNode={handleSelectNode}
            onSelectLink={handleSelectLink}
          />
        </div>

        {(selectedNode || selectedLink) && (
          <NetworkTopoInspector
            selectedNode={selectedNode}
            selectedLink={selectedLink}
            bundledMembers={selectedBundledMembers}
            relatedBondLinks={relatedBondLinks}
            bundledLinksByRepId={foldedGraph.bundledLinksByRepId}
            onExpandBonds={handleExpandBonds}
            nodeMap={nodeMap}
            allLinks={allLinks}
            onClose={() => {
              setSelectedNodeKey(null);
              setSelectedLinkId(null);
            }}
            onSelectNode={(key) => handleSelectNode(key)}
            onSelectLink={(id) => handleSelectLink(id)}
            onFocusNode={triggerFocusNode}
            onSetPathSource={(key) => {
              setPathPanelOpen(true);
              setPathSourceKey(key);
            }}
            onSetPathTarget={(key) => {
              setPathPanelOpen(true);
              setPathTargetKey(key);
            }}
            onLocateDevice={onLocateDevice}
          />
        )}
      </div>
    </div>
  );
}
