import React, { useEffect, useState } from 'react';
import {
  Button,
  Chip,
  Tooltip,
} from '@heroui/react';
import {
  Activity,
  Box,
  Cable,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flag,
  Layers,
  Link2,
  MapPin,
  Network,
  Route,
  Server,
  Unlink,
  X,
} from 'lucide-react';
import type { PortBondBrief, PortIPAddress } from '../types';
import type {
  NetworkTopologyLink,
  NetworkTopologyNode,
} from '../types/networkTopology';
import {
  formatBondStatusLabel,
  formatBondSummary,
  formatPortIP,
  formatPortIPSourceLabel,
} from '../utils/bond';
import {
  getDeviceTypeLabel,
  getLinkStatusLabel,
  getNetworkPlaneLabel,
} from '../utils/networkTopoExport';
import { pickPrimaryLinkBond } from '../utils/networkTopoGraph';

const ONLINE_LABEL: Record<string, string> = {
  online: '在线',
  offline: '离线',
  unknown: '未知',
};

const HEALTH_LABEL: Record<string, string> = {
  ok: '健康',
  warning: '告警',
  critical: '严重告警',
  unknown: '未知',
};

function formatSpeed(mbps?: number): string {
  if (!mbps || mbps <= 0) return '—';
  return mbps >= 1000 ? `${Math.round(mbps / 1000)}G` : `${mbps}M`;
}

function formatCableKindLabel(kind?: string): string {
  switch ((kind || '').trim().toLowerCase()) {
    case 'fiber':
      return '光纤';
    case 'copper':
      return '网线';
    case 'dac':
      return 'DAC';
    case 'om3':
      return 'OM3 光纤';
    case 'om4':
      return 'OM4 光纤';
    case 'mpo':
      return 'MPO 光纤';
    case 'lc':
      return 'LC 光纤';
    case 'cat5e':
      return '超五类网线';
    case 'cat6':
      return '六类网线';
    case 'cat6a':
      return '超六类网线';
    case 'other':
      return '其他';
    case 'unknown':
      return '未知';
    case '':
      return '—';
    default:
      return kind!.toUpperCase();
  }
}

function formatPortMediaOrKindLabel(media?: string, kind?: string): string {
  const m = (media || '').trim().toLowerCase();
  if (m === 'fiber') return '光纤';
  if (m === 'copper') return '铜缆';
  if (m === 'dac') return 'DAC';

  const k = (kind || m).trim().toLowerCase();
  switch (k) {
    case 'rj45':
      return 'RJ45 电口';
    case 'sfp':
      return 'SFP';
    case 'sfp_plus':
    case 'sfp+':
      return 'SFP+';
    case 'sfp28':
      return 'SFP28';
    case 'qsfp':
      return 'QSFP';
    case 'qsfp28':
      return 'QSFP28';
    case 'qsfp_dd':
    case 'qsfp-dd':
      return 'QSFP-DD';
    case 'lc':
      return 'LC 光口';
    case 'other':
      return '其他';
    case 'unknown':
      return '未知';
    case '':
      return '—';
    default:
      return (kind || media || '—').trim();
  }
}

function getBondStatusChipColor(status?: string): 'success' | 'warning' | 'danger' | 'default' {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
      return 'success';
    case 'degraded':
      return 'warning';
    case 'down':
      return 'danger';
    default:
      return 'default';
  }
}

function getBondStatusTextClass(status?: string): string {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
      return 'text-emerald-400';
    case 'degraded':
      return 'text-amber-400';
    case 'down':
      return 'text-red-400';
    default:
      return 'text-slate-400';
  }
}

function getLinkStatusTextClass(status?: string): string {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
      return 'text-emerald-400';
    case 'reserved':
      return 'text-amber-400';
    case 'fault':
      return 'text-red-400';
    default:
      return 'text-slate-400';
  }
}

function PortIPAddressLines({ ips, label }: { ips?: PortIPAddress[]; label?: string }) {
  if (!ips || ips.length === 0) return null;
  const formatted = ips
    .map((addr) => ({
      text: formatPortIP(addr),
      source: formatPortIPSourceLabel(addr.source),
      via: (addr.via || '').trim(),
    }))
    .filter((item) => Boolean(item.text));
  if (formatted.length === 0) return null;

  return (
    <div className="mt-1 space-y-0.5 text-[10px]">
      {label && <div className="text-slate-500">{label}</div>}
      {formatted.map((item, idx) => (
        <div key={`${item.text}-${idx}`} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="font-mono text-sky-300 break-all">{item.text}</span>
          <span className="text-slate-400">
            {item.via ? `${item.source} (${item.via})` : item.source}
          </span>
        </div>
      ))}
    </div>
  );
}

function EndpointBondSummary({ bond }: { bond?: PortBondBrief | null }) {
  if (!bond) return null;
  const summary = formatBondSummary(bond);
  const statusLabel = formatBondStatusLabel(bond.link_status);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
      <span className="text-slate-500">聚合组</span>
      <span className="font-mono text-slate-200">{summary || '—'}</span>
      <span className={getBondStatusTextClass(bond.link_status)}>{statusLabel}</span>
    </div>
  );
}

interface Props {
  selectedNode: NetworkTopologyNode | null;
  selectedLink: NetworkTopologyLink | null;
  bundledMembers?: NetworkTopologyLink[];
  relatedBondLinks?: NetworkTopologyLink[];
  bundledLinksByRepId?: Map<number, NetworkTopologyLink[]>;
  onExpandBonds?: (focusLinkId?: number) => void;
  nodeMap: Record<string, NetworkTopologyNode>;
  allLinks: NetworkTopologyLink[];
  onClose: () => void;
  onSelectNode: (nodeKey: string) => void;
  onSelectLink: (linkId: number) => void;
  onFocusNode: (nodeKey: string) => void;
  onSetPathSource: (nodeKey: string) => void;
  onSetPathTarget: (nodeKey: string) => void;
  onLocateDevice?: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
}

export function NetworkTopoInspector({
  selectedNode,
  selectedLink,
  bundledMembers,
  relatedBondLinks,
  bundledLinksByRepId,
  onExpandBonds,
  nodeMap,
  allLinks,
  onClose,
  onSelectNode,
  onSelectLink,
  onFocusNode,
  onSetPathSource,
  onSetPathTarget,
  onLocateDevice,
}: Props) {
  const [membersExpanded, setMembersExpanded] = useState(true);

  useEffect(() => {
    setMembersExpanded(true);
  }, [selectedLink?.id]);

  if (!selectedNode && !selectedLink) return null;

  const isFoldedBundle = Boolean(
    selectedLink && bundledMembers && bundledMembers.length >= 2,
  );

  const connectedLinks = selectedNode
    ? allLinks.filter(
        (l) => l.source_key === selectedNode.key || l.target_key === selectedNode.key,
      )
    : [];

  const bundlePrimaryBond = isFoldedBundle && selectedLink
    ? pickPrimaryLinkBond(selectedLink, bundledMembers)
    : null;

  const bundleMlagId = isFoldedBundle && bundledMembers
    ? bundledMembers
        .map((m) => (m.a_bond_group?.mlag_id || m.b_bond_group?.mlag_id || '').trim())
        .find(Boolean) || ''
    : '';

  const bundleTotalSpeedMbps = isFoldedBundle && bundledMembers
    ? bundledMembers.reduce(
        (sum, m) => sum + Math.max(m.a_port_speed_mbps || 0, m.b_port_speed_mbps || 0),
        0,
      )
    : 0;

  const bundleTitle = isFoldedBundle && selectedLink
    ? formatBondSummary(bundlePrimaryBond) || `聚合链路 #${selectedLink.id}`
    : '';

  const bundleMetaLine = (() => {
    if (!isFoldedBundle || !bundledMembers) return '';
    const formattedMlag = bundleMlagId
      ? /^mlag(?:\b|[-_\s]|\d)/i.test(bundleMlagId)
        ? bundleMlagId
        : `MLAG ${bundleMlagId}`
      : '';
    const showExtraMlag = Boolean(
      formattedMlag && !bundleTitle.toLowerCase().includes(formattedMlag.toLowerCase()),
    );
    const extraMode = (bundlePrimaryBond?.mode || '').trim();
    const showExtraMode = Boolean(
      extraMode && !bundleTitle.toLowerCase().includes(extraMode.toLowerCase()),
    );
    return [
      `${bundledMembers.length} 条成员链路`,
      bundleTotalSpeedMbps > 0 ? formatSpeed(bundleTotalSpeedMbps) : '',
      showExtraMode ? extraMode : '',
      showExtraMlag ? formattedMlag : '',
    ]
      .filter(Boolean)
      .join(' / ');
  })();

  const renderRelatedBondLinksSection = () => {
    if (!relatedBondLinks || relatedBondLinks.length === 0) return null;
    return (
      <div
        data-testid="inspector-related-bond-links"
        className="pt-4 border-t border-slate-800 space-y-2"
      >
        <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
          <Link2 className="w-3.5 h-3.5 text-sky-400" />
          同聚合组关联链路 ({relatedBondLinks.length})
        </div>
        <div className="divide-y divide-slate-800/70">
          {relatedBondLinks.map((rel) => {
            const relMembers = bundledLinksByRepId?.get(rel.id);
            const relIsBundle = Boolean(relMembers && relMembers.length >= 2);
            const srcName = nodeMap[rel.source_key]?.name || rel.source_key;
            const tgtName = nodeMap[rel.target_key]?.name || rel.b_external || rel.target_key;
            const relBond = pickPrimaryLinkBond(rel, relMembers);
            const relBondSummary = formatBondSummary(relBond);
            const spd = relIsBundle && relMembers
              ? relMembers.reduce(
                  (acc, m) => acc + Math.max(m.a_port_speed_mbps || 0, m.b_port_speed_mbps || 0),
                  0,
                )
              : Math.max(rel.a_port_speed_mbps || 0, rel.b_port_speed_mbps || 0);
            return (
              <button
                key={rel.id}
                type="button"
                data-testid={`inspector-related-link-${rel.id}`}
                className="w-full text-left py-2 hover:bg-slate-800/40 transition"
                onClick={() => onSelectLink(rel.id)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-200 hover:text-sky-300 truncate">
                    {srcName} → {tgtName}
                  </span>
                  <span className={`text-[10px] shrink-0 ${getLinkStatusTextClass(rel.status)}`}>
                    {getLinkStatusLabel(rel.status)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                  <span className="truncate">
                    {relIsBundle && relMembers
                      ? `${relBondSummary || '聚合链路'} / ${relMembers.length} 条成员`
                      : `${rel.a_port_name || '—'} → ${rel.b_port_name || rel.b_external || '—'}`}
                  </span>
                  <span className="shrink-0">{formatSpeed(spd)}</span>
                </div>
                {!relIsBundle && relBondSummary && (
                  <div className="mt-0.5 text-[10px] font-mono text-sky-300 truncate">
                    {relBondSummary}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <aside
      data-testid="topo-inspector"
      className="w-80 lg:w-96 shrink-0 h-full border-l border-slate-800 bg-slate-900/95 flex flex-col overflow-hidden"
    >
      {/* 头部 */}
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {selectedNode ? (
            <Server className="w-4 h-4 text-sky-400 shrink-0" />
          ) : (
            <Cable className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span className="text-sm font-semibold text-slate-100 truncate">
            {selectedNode ? '节点详情' : isFoldedBundle ? '聚合链路详情' : '链路详情'}
          </span>
        </div>
        <Button
          size="sm"
          isIconOnly
          variant="light"
          data-testid="inspector-close"
          aria-label="关闭检查器"
          className="h-7 w-7 min-w-7 text-slate-400"
          onPress={onClose}
        >
          <X className="w-4 h-4" />
        </Button>
      </div>

      {/* 内容滚动区 */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs">
        {selectedNode && (
          <>
            {/* 节点主标题与状态 */}
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div
                    data-testid="inspector-node-name"
                    className="text-sm font-bold text-slate-100 break-words"
                  >
                    {selectedNode.name}
                  </div>
                  {selectedNode.hostname && (
                    <div className="text-[11px] font-mono text-slate-400 break-all">
                      {selectedNode.hostname}
                    </div>
                  )}
                </div>
                <Button
                  size="sm"
                  isIconOnly
                  variant="flat"
                  className="h-7 w-7 min-w-7 bg-slate-800 text-sky-400 shrink-0"
                  title="居中定位节点"
                  onPress={() => onFocusNode(selectedNode.key)}
                >
                  <MapPin className="w-3.5 h-3.5" />
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Chip size="sm" variant="flat" color="primary" className="h-5 text-[10px]">
                  {getDeviceTypeLabel(selectedNode.device_type)}
                </Chip>
                {selectedNode.kind === 'device' && (
                  <>
                    <Chip
                      size="sm"
                      variant="flat"
                      color={
                        selectedNode.online_status === 'online'
                          ? 'success'
                          : selectedNode.online_status === 'offline'
                            ? 'danger'
                            : 'default'
                      }
                      className="h-5 text-[10px]"
                    >
                      {ONLINE_LABEL[selectedNode.online_status] || selectedNode.online_status}
                    </Chip>
                    <Chip
                      size="sm"
                      variant="flat"
                      color={
                        selectedNode.health_status === 'critical'
                          ? 'danger'
                          : selectedNode.health_status === 'warning'
                            ? 'warning'
                            : selectedNode.health_status === 'ok'
                              ? 'success'
                              : 'default'
                      }
                      className="h-5 text-[10px]"
                    >
                      {HEALTH_LABEL[selectedNode.health_status] || selectedNode.health_status}
                    </Chip>
                  </>
                )}
              </div>

              {/* 快捷操作按钮 */}
              <div className="pt-1 flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="flat"
                  color="primary"
                  data-testid="inspector-set-source"
                  className="h-7 text-[11px]"
                  startContent={<Flag className="w-3 h-3" />}
                  onPress={() => onSetPathSource(selectedNode.key)}
                >
                  设为路径起点
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  color="secondary"
                  data-testid="inspector-set-target"
                  className="h-7 text-[11px]"
                  startContent={<Route className="w-3 h-3" />}
                  onPress={() => onSetPathTarget(selectedNode.key)}
                >
                  设为路径终点
                </Button>
                {selectedNode.kind === 'device' &&
                  selectedNode.device_id &&
                  selectedNode.rack_id &&
                  onLocateDevice && (
                    <>
                      <Button
                        size="sm"
                        variant="flat"
                        data-testid="inspector-locate-rack"
                        className="h-7 text-[11px] bg-slate-800 text-slate-200"
                        startContent={<ExternalLink className="w-3 h-3" />}
                        onPress={() =>
                          onLocateDevice(selectedNode.device_id!, selectedNode.rack_id!, 'drawer')
                        }
                      >
                        在机柜中查看
                      </Button>
                      <Tooltip content="在 3D 视图中定位" placement="top" className="text-[11px]">
                        <Button
                          size="sm"
                          isIconOnly
                          variant="flat"
                          className="h-7 w-7 min-w-7 bg-slate-800 text-sky-400"
                          aria-label="在 3D 中查看"
                          onPress={() =>
                            onLocateDevice(selectedNode.device_id!, selectedNode.rack_id!, '3d')
                          }
                        >
                          <Box className="w-3.5 h-3.5" />
                        </Button>
                      </Tooltip>
                    </>
                  )}
              </div>
            </div>

            {/* 设备属性明细 */}
            {selectedNode.kind === 'device' && (
              <div className="pt-4 border-t border-slate-800 space-y-2">
                <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-sky-400" />
                  资产与网络属性
                </div>
                <dl className="grid grid-cols-[76px_1fr] gap-y-1.5 gap-x-2 text-[11px]">
                  <dt className="text-slate-500">位置</dt>
                  <dd className="text-slate-200">
                    {[
                      selectedNode.row_name,
                      selectedNode.rack_code ? `${selectedNode.rack_code} 柜` : '',
                      selectedNode.start_u > 0
                        ? `U${selectedNode.start_u}${selectedNode.u_height > 1 ? `~U${selectedNode.start_u + selectedNode.u_height - 1}` : ''}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' / ') || '—'}
                  </dd>
                  <dt className="text-slate-500">厂商型号</dt>
                  <dd className="text-slate-200 break-words">
                    {[selectedNode.vendor, selectedNode.model].filter(Boolean).join(' ') || '—'}
                  </dd>
                  <dt className="text-slate-500">管理 IP</dt>
                  <dd className="font-mono text-sky-300 break-all">
                    {selectedNode.mgmt_ip || '—'}
                  </dd>
                  {selectedNode.sp_b_ip && (
                    <>
                      <dt className="text-slate-500">SP-B IP</dt>
                      <dd className="font-mono text-slate-200 break-all">
                        {selectedNode.sp_b_ip}
                      </dd>
                    </>
                  )}
                  {selectedNode.bmc_ip && (
                    <>
                      <dt className="text-slate-500">BMC IP</dt>
                      <dd className="font-mono text-amber-300 break-all">
                        {selectedNode.bmc_ip}
                      </dd>
                    </>
                  )}
                  <dt className="text-slate-500">端口占用</dt>
                  <dd className="font-mono text-slate-200">
                    {selectedNode.port_used} / {selectedNode.port_total} 口
                  </dd>
                </dl>

                {selectedNode.subnets && selectedNode.subnets.length > 0 && (
                  <div className="pt-1">
                    <div className="text-[11px] text-slate-500 mb-1">所属网段</div>
                    <div className="flex flex-wrap gap-1">
                      {selectedNode.subnets.map((sub) => (
                        <Chip
                          key={sub}
                          size="sm"
                          variant="flat"
                          className="h-5 text-[10px] font-mono bg-slate-800 text-sky-300"
                        >
                          {sub}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}

                {selectedNode.tags && selectedNode.tags.length > 0 && (
                  <div className="pt-1">
                    <div className="text-[11px] text-slate-500 mb-1">标签</div>
                    <div className="flex flex-wrap gap-1">
                      {selectedNode.tags.map((tag) => (
                        <Chip
                          key={tag.id}
                          size="sm"
                          variant="bordered"
                          className="h-5 text-[10px] bg-slate-800/80 text-slate-200"
                          style={{ borderColor: tag.color || '#38bdf8' }}
                        >
                          {tag.name}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 关联链路列表 */}
            <div className="pt-4 border-t border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                  <Network className="w-3.5 h-3.5 text-emerald-400" />
                  关联链路 ({connectedLinks.length})
                </span>
              </div>
              {connectedLinks.length === 0 ? (
                <div className="text-[11px] text-slate-500 py-2">当前可见视图下暂无关联链路</div>
              ) : (
                <div className="divide-y divide-slate-800/70">
                  {connectedLinks.map((l) => {
                    const isSource = l.source_key === selectedNode.key;
                    const peerKey = isSource ? l.target_key : l.source_key;
                    const peerNode = nodeMap[peerKey];
                    const localPort = isSource ? l.a_port_name : l.b_port_name;
                    const peerPort = isSource
                      ? l.b_port_name || l.b_external
                      : l.a_port_name;
                    const spd = Math.max(l.a_port_speed_mbps || 0, l.b_port_speed_mbps || 0);
                    return (
                      <div
                        key={l.id}
                        className="py-2 transition"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <button
                            type="button"
                            className="text-left font-medium text-slate-200 hover:text-sky-300 truncate"
                            onClick={() => onSelectLink(l.id)}
                          >
                            {peerNode?.name || peerKey}
                          </button>
                          <Chip
                            size="sm"
                            variant="flat"
                            color={
                              l.status === 'fault'
                                ? 'danger'
                                : l.status === 'reserved'
                                  ? 'warning'
                                  : 'success'
                            }
                            className="h-4 text-[10px] shrink-0"
                          >
                            {getLinkStatusLabel(l.status)}
                          </Chip>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400 font-mono">
                          <span className="truncate">
                            {localPort || '?'} → {peerPort || '?'}
                          </span>
                          <span className="shrink-0">
                            {formatSpeed(spd)} / {getNetworkPlaneLabel(l.network_plane)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            className="text-sky-400 hover:underline"
                            onClick={() => onSelectLink(l.id)}
                          >
                            查看链路
                          </button>
                          {peerNode && (
                            <button
                              type="button"
                              className="text-slate-400 hover:text-slate-200 hover:underline"
                              onClick={() => {
                                onSelectNode(peerNode.key);
                                onFocusNode(peerNode.key);
                              }}
                            >
                              跳转对端
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {selectedLink && isFoldedBundle && bundledMembers && (
          <>
            {/* 聚合链路摘要头 */}
            <div data-testid="inspector-bundle-summary" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-slate-100 break-words">
                  {bundleTitle}
                </span>
                <Chip
                  size="sm"
                  variant="flat"
                  color={getBondStatusChipColor(bundlePrimaryBond?.link_status)}
                  className="h-5 text-[10px] shrink-0"
                >
                  {formatBondStatusLabel(bundlePrimaryBond?.link_status)}
                </Chip>
              </div>

              <div className="text-[11px] font-mono text-slate-300">
                {bundleMetaLine}
              </div>

              <div className="divide-y divide-slate-800/70 text-[11px]">
                <div className="py-2">
                  <div className="text-[10px] text-slate-500">本端 (A)</div>
                  <button
                    type="button"
                    className="font-semibold text-sky-300 hover:underline text-left break-words mt-0.5"
                    onClick={() => {
                      onSelectNode(selectedLink.source_key);
                      onFocusNode(selectedLink.source_key);
                    }}
                  >
                    {nodeMap[selectedLink.source_key]?.name || selectedLink.source_key}
                  </button>
                  <EndpointBondSummary bond={selectedLink.a_bond_group} />
                </div>

                <div className="py-2">
                  <div className="text-[10px] text-slate-500">对端 (B)</div>
                  <button
                    type="button"
                    className="font-semibold text-emerald-300 hover:underline text-left break-words mt-0.5"
                    onClick={() => {
                      onSelectNode(selectedLink.target_key);
                      onFocusNode(selectedLink.target_key);
                    }}
                  >
                    {nodeMap[selectedLink.target_key]?.name ||
                      selectedLink.b_external ||
                      selectedLink.target_key}
                  </button>
                  <EndpointBondSummary bond={selectedLink.b_bond_group} />
                </div>
              </div>

              {onExpandBonds && (
                <div className="pt-1">
                  <Button
                    size="sm"
                    variant="flat"
                    data-testid="inspector-expand-bundle"
                    className="h-7 text-[11px] bg-slate-800 text-slate-200"
                    startContent={<Unlink className="w-3 h-3" />}
                    onPress={() => onExpandBonds(selectedLink.id)}
                  >
                    展开物理链路
                  </Button>
                </div>
              )}
            </div>

            {/* 成员物理链路折叠列表 */}
            <div className="pt-4 border-t border-slate-800 space-y-2">
              <button
                type="button"
                data-testid="inspector-bundle-members-toggle"
                className="w-full flex items-center justify-between text-[11px] font-semibold text-slate-300 hover:text-slate-100"
                onClick={() => setMembersExpanded((prev) => !prev)}
              >
                <span className="flex items-center gap-1.5">
                  {membersExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  成员物理链路 ({bundledMembers.length})
                </span>
                <span className="text-[10px] font-normal text-slate-400">
                  {membersExpanded ? '收起' : '展开'}
                </span>
              </button>

              {membersExpanded && (
                <div
                  data-testid="inspector-bundle-members-list"
                  className="divide-y divide-slate-800/70"
                >
                  {bundledMembers.map((member) => {
                    const aligned = member.source_key === selectedLink.source_key;
                    const aPortName = aligned ? member.a_port_name : member.b_port_name;
                    const bPortName = aligned
                      ? member.b_port_name || member.b_external
                      : member.a_port_name;
                    const aPortIPs = aligned ? member.a_port_ips : member.b_port_ips;
                    const bPortIPs = aligned ? member.b_port_ips : member.a_port_ips;
                    const spd = Math.max(
                      member.a_port_speed_mbps || 0,
                      member.b_port_speed_mbps || 0,
                    );
                    const meta = [
                      formatSpeed(spd),
                      formatCableKindLabel(member.cable_kind),
                      member.cable_label,
                    ]
                      .filter((v) => v && v !== '—')
                      .join(' / ');

                    return (
                      <div
                        key={member.id}
                        data-testid={`inspector-bundle-member-${member.id}`}
                        className="py-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-slate-200 truncate">
                            {aPortName || '—'} → {bPortName || '—'}
                          </span>
                          <span
                            className={`text-[10px] shrink-0 ${getLinkStatusTextClass(member.status)}`}
                          >
                            {getLinkStatusLabel(member.status)}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {meta || '—'}
                        </div>
                        <PortIPAddressLines ips={aPortIPs} label="本端 IP" />
                        <PortIPAddressLines ips={bPortIPs} label="对端 IP" />
                        {onExpandBonds && (
                          <div className="pt-0.5">
                            <button
                              type="button"
                              className="text-[10px] text-sky-400 hover:underline"
                              onClick={() => onExpandBonds(member.id)}
                            >
                              展开并查看此链路
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {renderRelatedBondLinksSection()}
          </>
        )}

        {selectedLink && !isFoldedBundle && (
          <>
            {/* 链路端点概览 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-slate-200">
                  链路 #{selectedLink.id}
                </span>
                <Chip
                  size="sm"
                  variant="flat"
                  color={
                    selectedLink.status === 'fault'
                      ? 'danger'
                      : selectedLink.status === 'reserved'
                        ? 'warning'
                        : 'success'
                  }
                  className="h-5 text-[10px]"
                >
                  {getLinkStatusLabel(selectedLink.status)}
                </Chip>
              </div>

              <div className="divide-y divide-slate-800/70 text-[11px]">
                <div className="py-2">
                  <div className="text-[10px] text-slate-500">本端 (A)</div>
                  <button
                    type="button"
                    className="font-semibold text-sky-300 hover:underline text-left break-words mt-0.5"
                    onClick={() => {
                      onSelectNode(selectedLink.source_key);
                      onFocusNode(selectedLink.source_key);
                    }}
                  >
                    {nodeMap[selectedLink.source_key]?.name || selectedLink.source_key}
                  </button>
                  <div className="font-mono text-slate-300 mt-0.5">
                    {selectedLink.a_port_name || '—'} /{' '}
                    {formatSpeed(selectedLink.a_port_speed_mbps)} /{' '}
                    {formatPortMediaOrKindLabel(selectedLink.a_port_media, selectedLink.a_port_kind)}
                  </div>
                  <EndpointBondSummary bond={selectedLink.a_bond_group} />
                  <PortIPAddressLines ips={selectedLink.a_port_ips} label="端口 IP" />
                </div>

                <div className="py-2">
                  <div className="text-[10px] text-slate-500">对端 (B)</div>
                  <button
                    type="button"
                    className="font-semibold text-emerald-300 hover:underline text-left break-words mt-0.5"
                    onClick={() => {
                      onSelectNode(selectedLink.target_key);
                      onFocusNode(selectedLink.target_key);
                    }}
                  >
                    {nodeMap[selectedLink.target_key]?.name ||
                      selectedLink.b_external ||
                      selectedLink.target_key}
                  </button>
                  <div className="font-mono text-slate-300 mt-0.5">
                    {selectedLink.b_port_id
                      ? `${selectedLink.b_port_name || '—'} / ${formatSpeed(selectedLink.b_port_speed_mbps)} / ${formatPortMediaOrKindLabel(selectedLink.b_port_media, selectedLink.b_port_kind)}`
                      : `外部端点: ${selectedLink.b_external || '—'}`}
                  </div>
                  <EndpointBondSummary bond={selectedLink.b_bond_group} />
                  <PortIPAddressLines ips={selectedLink.b_port_ips} label="端口 IP" />
                </div>
              </div>
            </div>

            {/* 链路属性（只读展示） */}
            <div className="pt-4 border-t border-slate-800 space-y-2.5">
              <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-sky-400" />
                链路属性
              </div>

              <dl className="grid grid-cols-[76px_1fr] gap-y-1.5 gap-x-2 text-[11px]">
                <dt className="text-slate-500">线缆类型</dt>
                <dd className="text-slate-200">{formatCableKindLabel(selectedLink.cable_kind)}</dd>
                <dt className="text-slate-500">线缆标签</dt>
                <dd className="font-mono text-slate-200">{selectedLink.cable_label || '—'}</dd>
                <dt className="text-slate-500">线缆长度</dt>
                <dd className="font-mono text-slate-200">
                  {selectedLink.length_m != null ? `${selectedLink.length_m} m` : '—'}
                </dd>
                <dt className="text-slate-500">网络平面</dt>
                <dd className="text-slate-200">
                  {getNetworkPlaneLabel(selectedLink.network_plane)}
                </dd>
                <dt className="text-slate-500">VLAN</dt>
                <dd className="font-mono text-slate-200">{selectedLink.vlan || '—'}</dd>
                <dt className="text-slate-500">备注</dt>
                <dd className="text-slate-300 break-words">{selectedLink.note || '—'}</dd>
              </dl>
            </div>

            {renderRelatedBondLinksSection()}
          </>
        )}
      </div>
    </aside>
  );
}
