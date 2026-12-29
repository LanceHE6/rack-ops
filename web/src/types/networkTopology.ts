import type { Theme } from '../theme';
import type { DeviceType, PortBondBrief, PortIPAddress } from './index';

export type NetworkTopologyNodeKind = 'device' | 'external';

export type NetworkNodeDeviceType = DeviceType | 'external';

export type NetworkTier = 'external' | 'core' | 'access' | 'endpoint';

export type NetworkPlane = 'business' | 'mgmt' | 'bmc' | 'storage' | 'uplink';

export type NetworkLinkStatus = 'up' | 'reserved' | 'fault';

export type LayoutMode = 'tier' | 'rack';

export type OnlineStatus = 'online' | 'offline' | 'unknown';

export type HealthStatus = 'ok' | 'warning' | 'critical' | 'unknown';

export interface NetworkTopologyTag {
  id: number;
  name: string;
  color: string;
}

export interface NodePosition {
  x: number;
  y: number;
}

export interface NetworkTopologyNode {
  key: string;
  kind: NetworkTopologyNodeKind;
  device_id?: number;
  name: string;
  hostname: string;
  device_type: NetworkNodeDeviceType;
  sub_brand: string;
  vendor: string;
  model: string;
  tier: NetworkTier;
  row_id?: number;
  row_name: string;
  rack_id?: number;
  rack_code: string;
  rack_name: string;
  start_u: number;
  u_height: number;
  mgmt_ip: string;
  sp_b_ip: string;
  bmc_ip: string;
  subnets: string[];
  online_status: OnlineStatus;
  health_status: HealthStatus;
  port_total: number;
  port_used: number;
  tags: NetworkTopologyTag[];
  positions?: Partial<Record<LayoutMode, NodePosition>>;
}

export interface NetworkTopologyLink {
  id: number;
  source_key: string;
  target_key: string;
  a_port_id: number;
  a_port_name: string;
  a_port_kind: string;
  a_port_speed_mbps: number;
  a_port_media: string;
  a_port_ips?: PortIPAddress[];
  a_bond_group?: PortBondBrief | null;
  b_port_id?: number | null;
  b_port_name: string;
  b_port_kind: string;
  b_port_speed_mbps: number;
  b_port_media: string;
  b_port_ips?: PortIPAddress[];
  b_bond_group?: PortBondBrief | null;
  b_external: string;
  cable_kind: string;
  cable_label: string;
  length_m?: number;
  status: NetworkLinkStatus;
  network_plane: NetworkPlane;
  vlan: string;
  note: string;
}

export interface NetworkTopologyRowFacet {
  id: number;
  name: string;
}

export interface NetworkTopologyRackFacet {
  id: number;
  code: string;
  name: string;
  row_id: number;
  row_name: string;
}

export interface NetworkTopologyFacets {
  rows: NetworkTopologyRowFacet[];
  racks: NetworkTopologyRackFacet[];
  subnets: string[];
  network_planes: NetworkPlane[];
  cable_kinds: string[];
  statuses: NetworkLinkStatus[];
}

export interface NetworkTopologyStats {
  total_nodes: number;
  device_nodes: number;
  external_nodes: number;
  total_links: number;
  up_links: number;
  reserved_links: number;
  fault_links: number;
  isolated_devices: number;
}

export interface NetworkTopologyResponse {
  nodes: NetworkTopologyNode[];
  links: NetworkTopologyLink[];
  facets: NetworkTopologyFacets;
  stats: NetworkTopologyStats;
}

export interface NetworkTopologyQueryParams {
  row_id?: number;
  rack_id?: number;
  device_type?: NetworkNodeDeviceType;
  subnet?: string;
  network_plane?: NetworkPlane;
  status?: NetworkLinkStatus;
  q?: string;
}

export interface SaveNetworkTopologyLayoutItem {
  node_key: string;
  x: number;
  y: number;
}

export interface SaveNetworkTopologyLayoutRequest {
  layout_mode: LayoutMode;
  positions: SaveNetworkTopologyLayoutItem[];
}

export interface SaveNetworkTopologyLayoutResponse {
  message: string;
  saved: number;
}

export interface ResetNetworkTopologyLayoutResponse {
  message: string;
}

/* ---- 前端筛选 / 检索 / 路径追踪类型 ---- */

export type DeviceFilterStatus = 'all' | 'online' | 'offline' | 'alert';

export interface NetworkTopologyFilterState {
  rowId: number | null;
  rackId: number | null;
  deviceType: NetworkNodeDeviceType | 'all';
  deviceStatus: DeviceFilterStatus;
  hideIsolated: boolean;
  subnet: string;
  networkPlane: NetworkPlane | 'all';
  linkStatus: NetworkLinkStatus | 'all';
  searchQuery: string;
}

export interface FilteredTopologyResult {
  nodes: NetworkTopologyNode[];
  links: NetworkTopologyLink[];
  stats: NetworkTopologyStats;
  matchedNodeKeys: Set<string>;
  matchedLinkIds: Set<number>;
  hasActiveFilters: boolean;
}

export interface NetworkPathHop {
  fromKey: string;
  toKey: string;
  representativeLink: NetworkTopologyLink;
  parallelLinkIds: number[];
  parallelCount: number;
}

export interface NetworkPathResult {
  nodeKeys: string[];
  hops: NetworkPathHop[];
  linkIds: number[];
  hopCount: number;
  isSelf: boolean;
}

export interface FindNetworkPathsOptions {
  skipFault?: boolean;
  maxPaths?: number;
  maxDepth?: number;
}

export interface NetworkPathSearchResult {
  sourceKey: string;
  targetKey: string;
  paths: NetworkPathResult[];
  reachable: boolean;
  reason?: string;
}

/* ---- 布局、连线几何与主题导出类型 ---- */

export interface MeasuredNodeCard {
  width: number;
  height: number;
  titleLines: string[];
  subtitleText: string;
  ipLine: string;
  metaLine: string;
  horizontalPadding: number;
  maxTextWidth: number;
}

export interface LayoutNodeBox {
  key: string;
  node: NetworkTopologyNode;
  x: number;
  y: number;
  width: number;
  height: number;
  zoneId: string;
  hasSavedPosition: boolean;
  measured: MeasuredNodeCard;
  busSide?: 'left' | 'right';
  busChannelX?: number;
}

export interface LayoutZoneBox {
  id: string;
  title: string;
  subtitle?: string;
  kind: 'tier' | 'rack' | 'external';
  tier?: NetworkTier;
  rowName?: string;
  rackCode?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  nodeKeys: string[];
}

export interface TopologyLayoutBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface TopologyLayoutResult {
  mode: LayoutMode;
  nodes: LayoutNodeBox[];
  nodeMap: Record<string, LayoutNodeBox>;
  zones: LayoutZoneBox[];
  bounds: TopologyLayoutBounds;
}

export interface LinkAnchorPoint {
  x: number;
  y: number;
}

export interface ComputedLinkGeometry {
  link: NetworkTopologyLink;
  pathD: string;
  isSelfLoop: boolean;
  parallelIndex: number;
  parallelTotal: number;
  sourcePoint: LinkAnchorPoint;
  targetPoint: LinkAnchorPoint;
  controlPoint1: LinkAnchorPoint;
  controlPoint2: LinkAnchorPoint;
  labelPoint: LinkAnchorPoint;
  labelText: string;
  labelOccluded?: boolean;
  strokeWidth: number;
  dashed: boolean;
}

export interface TopologyThemeTokens {
  theme: Theme;
  canvasBg: string;
  gridLine: string;
  zoneBg: string;
  zoneBorder: string;
  zoneHeaderBg: string;
  zoneTitle: string;
  zoneSubtitle: string;
  cardFill: string;
  cardGradTop: string;
  cardGradBottom: string;
  cardBorder: string;
  cardBorderHover: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  badgeBg: string;
  badgeBorder: string;
  labelBg: string;
  labelBorder: string;
  labelText: string;
  legendBg: string;
  legendBorder: string;
  pathHighlight: string;
  searchHighlight: string;
  selectionHighlight: string;
  typeAccents: Record<NetworkNodeDeviceType, string>;
  statusColors: {
    online: string;
    offline: string;
    unknown: string;
    ok: string;
    warning: string;
    critical: string;
  };
  linkColors: {
    fault: string;
    reserved: string;
    fiber: string;
    dac: string;
    copper: string;
    uplink: string;
    default: string;
  };
}

export interface BuildTopologySvgOptions {
  layout: TopologyLayoutResult;
  links: NetworkTopologyLink[];
  linkGeometries?: ComputedLinkGeometry[];
  theme: Theme;
  title?: string;
  stats?: NetworkTopologyStats;
  showLinkLabels?: boolean;
  highlightedNodeKeys?: Iterable<string>;
  highlightedLinkIds?: Iterable<number>;
  selectedNodeKey?: string | null;
  selectedLinkId?: number | null;
  dimUnrelated?: boolean;
  includeLegend?: boolean;
}

export interface ExportTopologyOptions extends BuildTopologySvgOptions {
  filenamePrefix?: string;
  dateSuffix?: string;
}
