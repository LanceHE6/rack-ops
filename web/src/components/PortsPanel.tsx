import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Button, Tooltip } from '@heroui/react';
import { Plug, Unplug, Plus, Wand2, Edit, Trash2, Box, Lock, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { Device, DeviceBondGroup, DevicePort, PortBondBrief, Role } from '../types';
import {
  formatBondStatusLabel,
  formatBondSummary,
  formatPortIP,
  formatPortIPSourceLabel,
} from '../utils/bond';
import { LinkModal } from './LinkModal';
import { PortEditModal } from './PortEditModal';
import { CardAddModal } from './CardAddModal';
import { CardEditModal, CardEditTarget } from './CardEditModal';
import { ConfirmDialog } from './ConfirmDialog';
import { PortIcon } from './PortIcon';
import { resolveServerRearLayout } from '../three/serverLayouts';
import { ServerRear3DPreview } from './ServerRear3DPreview';

const SPEED_TEXT = (v: number) => (v >= 1000 ? `${v / 1000}G` : v > 0 ? `${v}M` : '—');

function bondStatusColor(status?: string): string {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
    case 'ok':
    case 'active':
      return 'text-emerald-400';
    case 'degraded':
      return 'text-amber-400';
    case 'down':
    case 'inactive':
      return 'text-red-400';
    default:
      return 'text-slate-400';
  }
}

function bondStatusDotColor(status?: string): string {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
    case 'ok':
    case 'active':
      return 'bg-emerald-400';
    case 'degraded':
      return 'bg-amber-400';
    case 'down':
    case 'inactive':
      return 'bg-red-400';
    default:
      return 'bg-slate-500';
  }
}

function formatSVIStatusLabel(status?: string): string {
  const normalized = (status || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'up' || normalized === 'ok' || normalized === 'active') return '正常';
  if (normalized === 'down' || normalized === 'inactive') return '断开';
  if (normalized.includes('admin')) return '管理关闭';
  if (normalized === 'degraded') return '降级';
  return '未知';
}

const KIND_TEXT: Record<string, string> = {
  rj45: '电口',
  sfp: 'SFP',
  sfp_plus: 'SFP+',
  sfp28: 'SFP28',
  qsfp: 'QSFP',
  qsfp28: 'QSFP28',
  lc: 'LC 光口',
  unknown: '未知',
};

/** 端口名归到所属网卡：enp94s0f3 → enp94s0，eth_1_0_7 → eth_1_0，inner0 → inner */
function cardBase(p: DevicePort): string {
  const n = p.name || '';
  let m = n.match(/^(.*?s\d+)f\d+(np\d+)?$/i);
  if (m) return m[1];
  m = n.match(/^(.*?)f\d+(np\d+)?$/i);
  if (m) return m[1];
  m = n.match(/^(eth_\d+_\d+)_\d+$/i);
  if (m) return m[1];
  m = n.match(/^([A-Za-z][A-Za-z_]*)\d+$/);
  if (m) return m[1];
  return p.adapter || '其他端口';
}

/** 端口短名：去掉网卡前缀，只留端口序号部分 */
function shortName(p: DevicePort): string {
  const base = cardBase(p);
  const n = p.name || '';
  if (base && n.startsWith(base) && n.length > base.length) return n.slice(base.length);
  return n;
}

interface Props {
  deviceId: number;
  deviceName: string;
  device?: Device | null;
  role: Role;
  canWrite?: boolean;
  initialPortId?: number | null;
  onChanged: () => void;
  /** 点击对端设备时跳转到 3D 视图并定位该设备 */
  onJumpToPeer?: (deviceId: number, rackId?: number, linkId?: number) => void;
}

/** 设备网口面板：端口占用、对端信息、接线/断线、端口增删改、物理槽位绑定与 3D 背面实时渲染 */
export function PortsPanel({
  deviceId,
  deviceName,
  device,
  role,
  canWrite: canWriteProp,
  initialPortId,
  onChanged,
  onJumpToPeer,
}: Props) {
  const [ports, setPorts] = useState<DevicePort[]>([]);
  const [bonds, setBonds] = useState<DeviceBondGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const loadSeqRef = useRef(0);
  const [syncing, setSyncing] = useState(false);
  const [active, setActive] = useState<DevicePort | null>(null);
  const [selectedCardKey, setSelectedCardKey] = useState<string | null>(null);
  const [linkTarget, setLinkTarget] = useState<DevicePort | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  // 端口编辑弹窗：editTarget 为 null 表示新增
  const [editOpen, setEditOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DevicePort | null>(null);
  // 网卡属性编辑弹窗
  const [cardEditTarget, setCardEditTarget] = useState<CardEditTarget | null>(null);
  // 删除/断开确认
  const [confirm, setConfirm] = useState<{ title: string; message: string; action: () => Promise<void> } | null>(null);

  const isServer = device?.type === 'server';
  const isStorage = device?.type === 'storage';
  const isSwitch = device?.type === 'switch';
  const layout = useMemo(
    () => (isServer || isStorage ? resolveServerRearLayout(device) : null),
    [isServer, isStorage, device]
  );

  const isLockedMgmtPort = (p: DevicePort) =>
    Boolean(
      (isServer && (p.slot === 'BMC' || p.name.trim().toUpperCase() === 'BMC')) ||
      (isSwitch && (p.slot === 'MGMT' || p.name.trim().toUpperCase() === 'MGMT'))
    );

  const load = async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const [list, bondList] = await Promise.all([
        api.listPorts(deviceId),
        api.listDeviceBonds(deviceId).catch(() => [] as DeviceBondGroup[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      setPorts(list);
      setBonds(Array.isArray(bondList) ? bondList : []);
      setActive((cur) => {
        if (initialPortId != null) {
          const hit = list.find((p) => p.id === initialPortId);
          if (hit) return hit;
        }
        return cur ? list.find((p) => p.id === cur.id) || null : null;
      });
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      setError(err?.message || '端口加载失败');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    setActive(null);
    setSelectedCardKey(null);
    setBonds([]);
    setMsg('');
    setError('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  const portByName = useMemo(() => {
    const map = new Map<string, DevicePort>();
    for (const p of ports) {
      const key = (p.name || '').trim().toLowerCase();
      if (key) map.set(key, p);
    }
    return map;
  }, [ports]);

  const bondById = useMemo(() => {
    const map = new Map<number, DeviceBondGroup>();
    for (const b of bonds) {
      if (b.id != null) map.set(b.id, b);
    }
    return map;
  }, [bonds]);

  const bondByMemberName = useMemo(() => {
    const map = new Map<string, DeviceBondGroup>();
    for (const b of bonds) {
      for (const member of b.members || []) {
        const key = member.trim().toLowerCase();
        if (key && !map.has(key)) map.set(key, b);
      }
    }
    return map;
  }, [bonds]);

  const getPortBond = (p: DevicePort): PortBondBrief | DeviceBondGroup | null => {
    if (p.bond_group) return p.bond_group;
    if (p.bond_group_id != null) {
      const hit = bondById.get(p.bond_group_id);
      if (hit) return hit;
    }
    const key = (p.name || '').trim().toLowerCase();
    return key ? bondByMemberName.get(key) || null : null;
  };

  const sviIPs = useMemo(
    () => (device?.telemetry?.svi_ips || []).filter((item) => item.ip || item.interface),
    [device?.telemetry?.svi_ips]
  );

  const total = ports.length;
  const used = ports.filter((p) => p.link).length;

  // 按网卡分组：同一张卡的多个口（同槽位或同驱动/同前缀）排在一起
  const groups = (() => {
    const map = new Map<string, DevicePort[]>();
    for (const p of ports) {
      const key = cardBase(p);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(p);
    }
    return Array.from(map.entries())
      .map(([key, list]) => {
        list.sort((a, b) => (a.seq || 0) - (b.seq || 0) || a.name.localeCompare(b.name));
        const speeds = list.map((p) => p.speed_mbps).filter((v) => v > 0);
        const maxSpeed = speeds.length ? Math.max(...speeds) : 0;
        const fiber = list.some((p) => p.media === 'fiber');
        const adapter = list.find((p) => p.adapter)?.adapter || '';
        const slots = Array.from(new Set(list.map((p) => p.slot).filter((s): s is string => Boolean(s))));
        const isBmc = Boolean(isServer && (slots.includes('BMC') || list.some((p) => p.name.trim().toUpperCase() === 'BMC')));
        const isMgmt = Boolean(isSwitch && (slots.includes('MGMT') || list.some((p) => p.name.trim().toUpperCase() === 'MGMT')));
        const isLockedCard = isBmc || isMgmt;
        return {
          key,
          ports: list,
          speed: maxSpeed,
          fiber,
          adapter,
          slots,
          isBmc,
          isMgmt,
          isLockedCard,
          usedCount: list.filter((p) => p.link).length,
        };
      })
      .sort((a, b) => {
        if (a.isLockedCard !== b.isLockedCard) return a.isLockedCard ? 1 : -1;
        return b.speed - a.speed || a.key.localeCompare(b.key);
      });
  })();

  const selectedCardPortIds = useMemo(() => {
    if (!selectedCardKey) return [];
    const hit = groups.find((g) => g.key === selectedCardKey);
    return hit ? hit.ports.map((p) => p.id) : [];
  }, [selectedCardKey, groups]);

  const generate = async () => {
    try {
      const r = await api.generatePorts(deviceId);
      setMsg(`已按模板生成 ${r.created} 个端口`);
      setError('');
      load();
      onChanged();
    } catch (err: any) {
      setError(err?.message || '生成失败');
    }
  };

  const syncPorts = async () => {
    setSyncing(true);
    setMsg('');
    setError('');
    try {
      const resp = await api.syncDevicePorts({ device_ids: [deviceId] });
      const res = resp.results?.[0];
      if (!res) {
        setError('未返回同步结果');
        return;
      }
      if (res.error) {
        setError(res.error);
      } else {
        const parts: string[] = [];
        if (res.synced > 0) {
          parts.push(isSwitch ? `已探测并同步 ${res.synced} 个交换机物理网口` : `已同步 ${res.synced} 个业务网口`);
        }
        if (res.bmc_synced) parts.push(`已回填 BMC MAC (${res.bmc_mac})`);
        setMsg(parts.join('，') || '同步完成');
        if (res.warning) setError(res.warning);
      }
      await load();
      onChanged();
    } catch (err: any) {
      setError(err?.message || '网口同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const [cardOpen, setCardOpen] = useState(false);

  const openCard = () => setCardOpen(true);

  const openEdit = (p: DevicePort) => {
    setEditTarget(p);
    setEditOpen(true);
  };

  const askDelete = (p: DevicePort) => {
    if (isLockedMgmtPort(p)) {
      setError(isSwitch ? '交换机默认 MGMT 带外管理网口不能被删除' : '服务器默认 BMC 管理网口不能被删除');
      return;
    }
    setConfirm({
      title: '删除端口',
      message: p.link
        ? `端口 ${p.name} 上还有链路，请先点击「断开」再删除。`
        : `确定删除端口 ${p.name} 吗？该操作不可恢复。${
            p.source === 'ssh' || p.source === 'redfish' ? '（该端口来自采集，下次采集会重新出现）' : ''
          }`,
      action: async () => {
        if (p.link) return;
        await api.deletePort(p.id);
        setMsg(`已删除端口 ${p.name}`);
        await load();
        onChanged();
      },
    });
  };

  const askDeleteCard = (g: { key: string; ports: DevicePort[]; isLockedCard: boolean; isMgmt: boolean }) => {
    if (g.isLockedCard) {
      setError(g.isMgmt ? '交换机默认 MGMT 带外管理网口不能被删除' : '服务器默认 BMC 管理网口不能被删除');
      return;
    }
    const linked = g.ports.filter((p) => p.link);
    setConfirm({
      title: `删除网卡 ${g.key}`,
      message:
        linked.length > 0
          ? `网卡 ${g.key} 上有 ${linked.length} 个端口还接着线（${linked.map((p) => p.name).slice(0, 4).join('、')}），请先断开再删除。`
          : `确定删除网卡 ${g.key} 的 ${g.ports.length} 个端口（${g.ports
              .map((p) => p.name)
              .slice(0, 6)
              .join('、')}${g.ports.length > 6 ? ' 等' : ''}）吗？该操作不可恢复。`,
      action: async () => {
        if (linked.length > 0) return;
        await api.deletePortsBatch(deviceId, g.ports.map((p) => p.id));
        setMsg(`已删除网卡 ${g.key}（${g.ports.length} 个端口）`);
        await load();
        onChanged();
      },
    });
  };

  const askUnlink = (p: DevicePort) => {
    if (!p.link) return;
    setConfirm({
      title: '断开链路',
      message: `确定断开 ${p.name} 上的链路吗？两端端口都会恢复空闲。`,
      action: async () => {
        await api.deleteLink(p.link!.id);
        setMsg('已断开链路');
        await load();
        onChanged();
      },
    });
  };

  const runConfirm = async () => {
    if (!confirm) return;
    try {
      await confirm.action();
      setError('');
    } catch (err: any) {
      setError(err?.message || '操作失败');
    } finally {
      setConfirm(null);
    }
  };

  const portChipClass = (p: DevicePort) => {
    if (p.link) {
      return p.link.status === 'fault'
        ? 'border-rose-500/70 bg-rose-500/10 text-rose-200'
        : p.link.status === 'reserved'
        ? 'border-amber-400/70 bg-amber-400/10 text-amber-200'
        : 'border-sky-400/70 bg-sky-500/15 text-sky-200';
    }
    return 'border-slate-700 bg-slate-800/60 text-slate-400 hover:bg-slate-700/70';
  };

  return (
    <div data-tour="rack-device-ports" className="border-t border-slate-800 pt-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Plug className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
            网口 <span className="font-normal normal-case text-slate-500 ml-1">{used}/{total} 已用</span>
          </span>
        </div>
        {(canWriteProp ?? role === 'admin') && (
          <div className="flex items-center gap-1.5 flex-wrap justify-end">
            <Tooltip
              content={
                isSwitch
                  ? '通过 SSH / Telnet 自动探测交换机物理端口、速率与状态（支持盛科 / 华三 / 博科）'
                  : isStorage
                    ? '同时连接 SP-1 与 SP-2 同步双控网卡与 MAC（保留现有槽位）'
                    : '通过 SSH / Redfish 同步网卡与 BMC MAC（保留现有槽位）'
              }
            >
              <Button
                size="sm"
                variant="flat"
                className="h-6 text-[11px] bg-slate-800 text-sky-300"
                isLoading={syncing}
                startContent={!syncing ? <RefreshCw className="w-3 h-3" /> : undefined}
                onPress={syncPorts}
              >
                {isSwitch ? '自动探测网口' : '同步网卡/MAC'}
              </Button>
            </Tooltip>
            {ports.filter((p) => !isLockedMgmtPort(p)).length === 0 && (
              <Button
                size="sm"
                variant="flat"
                color="primary"
                className="h-6 text-[11px]"
                startContent={<Wand2 className="w-3 h-3" />}
                onPress={generate}
              >
                按模板生成
              </Button>
            )}
            <Button
              size="sm"
              variant="flat"
              className="h-6 text-[11px] bg-slate-800 text-slate-200"
              startContent={<Plus className="w-3 h-3" />}
              onPress={openCard}
            >
              添加网卡
            </Button>
            <Button
              size="sm"
              variant="light"
              className="h-6 text-[11px] text-slate-400"
              onPress={() => {
                setEditTarget(null);
                setEditOpen(true);
              }}
            >
              单口
            </Button>
          </div>
        )}
      </div>

      {loading && total === 0 && <span className="text-[11px] text-slate-500">加载中…</span>}
      {total === 0 && !loading && (
        <span className="text-[11px] text-slate-500">暂无端口</span>
      )}

      {total > 0 && (() => {
        const isGroupSpB = (g: (typeof groups)[number]) => {
          if (g.slots.some((s) => s.startsWith('B-'))) return true;
          if (g.slots.some((s) => s.startsWith('A-'))) return false;
          const k = g.key.toLowerCase();
          return k.startsWith('eth_2_') || k.startsWith('sp2_') || g.ports.some((p) => /^(eth_2_|sp2_)/i.test(p.name));
        };

        const renderCardGroup = (g: (typeof groups)[number]) => {
          const cardSelected = selectedCardKey === g.key;
          return (
            <div
              key={g.key}
              onClick={() => {
                setSelectedCardKey((prev) => (prev === g.key ? null : g.key));
                setActive(null);
              }}
              title={isServer || isStorage || isSwitch ? '点击在下方 3D 视图中高亮整组网口' : undefined}
              className={`py-2 px-1 rounded transition cursor-pointer ${
                cardSelected
                  ? 'bg-sky-500/10 ring-1 ring-sky-400/50'
                  : 'hover:bg-slate-800/30'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5 px-0.5 gap-1">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="text-[11px] font-mono text-slate-200 truncate max-w-[9rem]" title={g.adapter}>
                    {g.key}
                  </span>
                  {g.adapter && g.adapter !== g.key && (
                    <span className="text-[10px] px-1 rounded bg-slate-800 text-slate-400 shrink-0">{g.adapter}</span>
                  )}
                  <span className="text-[10px] px-1 rounded bg-slate-800/70 text-sky-300 shrink-0">
                    {g.speed >= 1000 ? `${g.speed / 1000}GE` : g.speed > 0 ? `${g.speed}M` : '—'}
                    {g.fiber ? ' 光' : ' 电'}
                  </span>
                  {(layout || g.isLockedCard) && (
                    <span
                      className={`text-[10px] px-1 rounded font-mono shrink-0 ${
                        g.isLockedCard
                          ? 'bg-teal-500/20 text-teal-300 border border-teal-500/30'
                          : g.slots.length > 0
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                          : 'bg-slate-800/60 text-slate-500'
                      }`}
                    >
                      {g.slots.length > 0 ? g.slots.join(' / ') : '未绑槽位'}
                    </span>
                  )}
                </div>
                <div
                  className="flex items-center gap-1 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="text-[10px] text-slate-500">
                    {g.usedCount}/{g.ports.length} 口
                  </span>
                  {(canWriteProp ?? role === 'admin') && (
                    <Tooltip content={`修改网卡 ${g.key} 信息（型号 / 类型 / 速率 / 介质${layout && !g.isLockedCard ? ' / 槽位' : ''}）`} placement="top" className="text-[11px]">
                      <button
                        onClick={() => setCardEditTarget(g)}
                        className="p-0.5 rounded text-slate-400 hover:text-sky-300 hover:bg-sky-500/10 transition"
                        aria-label={`编辑网卡 ${g.key}`}
                      >
                        <Edit className="w-3 h-3" />
                      </button>
                    </Tooltip>
                  )}
                  {(canWriteProp ?? role === 'admin') && (
                    g.isLockedCard ? (
                      <Tooltip content={g.isMgmt ? '默认 MGMT 带外管理网口不可删除' : '默认 BMC 管理网口不可删除'} placement="top" className="text-[11px]">
                        <span className="p-0.5 text-teal-500/70 cursor-not-allowed inline-flex items-center">
                          <Lock className="w-3 h-3" />
                        </span>
                      </Tooltip>
                    ) : (
                      <Tooltip content={`删除网卡 ${g.key}（${g.ports.length} 个端口）`} placement="top" className="text-[11px]">
                        <button
                          onClick={() => askDeleteCard(g)}
                          className="p-0.5 rounded text-rose-500 hover:text-rose-300 hover:bg-rose-500/10 transition"
                          aria-label={`删除网卡 ${g.key}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </Tooltip>
                    )
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {g.ports.map((p) => {
                  const peer = p.link
                    ? p.link.peer_device_id
                      ? `${p.link.peer_device_name}:${p.link.peer_port_name}`
                      : p.link.peer_external || '外部端点'
                    : '';
                  const stateText = p.link
                    ? p.link.status === 'reserved'
                      ? `预留 → ${peer}`
                      : `已接 → ${peer}`
                    : '空闲';
                  const portBond = getPortBond(p);
                  const portBondSummary = formatBondSummary(portBond);
                  const portIPs = (p.ip_addresses || []).filter((addr) => formatPortIP(addr));
                  const tooltipParts = [
                    p.name,
                    stateText,
                    p.slot ? `槽位 ${p.slot}` : '',
                    portBondSummary
                      ? `聚合组 ${portBondSummary} (${formatBondStatusLabel(portBond?.link_status)})`
                      : '',
                    portIPs.length > 0 ? `IP ${portIPs.map(formatPortIP).join(', ')}` : '',
                  ].filter(Boolean);
                  const hasAnnotation = Boolean(portBondSummary || portIPs.length > 0);
                  return (
                    <Tooltip key={p.id} content={tooltipParts.join(' / ')} placement="top" className="text-[11px]">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setActive(p);
                          setSelectedCardKey(g.key);
                        }}
                        className={`${
                          hasAnnotation ? 'min-w-[3.8rem] max-w-[6.4rem] px-1.5' : 'w-[3.4rem] px-1'
                        } pt-1 pb-0.5 rounded border flex flex-col items-center gap-0.5 transition ${portChipClass(p)} ${
                          active?.id === p.id
                            ? 'ring-2 ring-violet-400 ring-offset-2 ring-offset-slate-950 scale-105 z-10'
                            : 'hover:border-slate-500'
                        }`}
                      >
                        <PortIcon kind={p.kind} size={16} />
                        <span className="text-[9px] font-mono leading-none truncate w-full text-center">
                          {shortName(p)}
                        </span>
                        <span className="text-[9px] leading-none opacity-60">{SPEED_TEXT(p.speed_mbps)}</span>
                        {portBondSummary && (
                          <span className="inline-flex items-center justify-center gap-1 max-w-full text-[8.5px] font-mono leading-tight text-indigo-400">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${bondStatusDotColor(portBond?.link_status)}`}
                            />
                            <span className="truncate">{portBondSummary}</span>
                          </span>
                        )}
                        {portIPs.length > 0 && (
                          <span className="max-w-full truncate text-[8.5px] font-mono leading-tight text-cyan-400">
                            {portIPs.length === 1
                              ? formatPortIP(portIPs[0])
                              : `${formatPortIP(portIPs[0])} +${portIPs.length - 1}`}
                          </span>
                        )}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          );
        };

        if (isStorage) {
          const spAGroups = groups.filter((g) => !isGroupSpB(g));
          const spBGroups = groups.filter((g) => isGroupSpB(g));
          return (
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1 px-0.5">
                  <span className="font-semibold text-sky-400">
                    控 1 (SP-1){device?.mgmt_ip ? ` ${device.mgmt_ip}` : ''}
                  </span>
                  <span className="text-slate-500">
                    {spAGroups.reduce((s, g) => s + g.ports.length, 0)} 口
                  </span>
                </div>
                <div className="divide-y divide-slate-800/70">{spAGroups.map(renderCardGroup)}</div>
              </div>
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1 px-0.5">
                  <span className="font-semibold text-amber-400">
                    控 2 (SP-2){device?.sp_b_ip ? ` ${device.sp_b_ip}` : ''}
                  </span>
                  <span className="text-slate-500">
                    {spBGroups.reduce((s, g) => s + g.ports.length, 0)} 口
                  </span>
                </div>
                {spBGroups.length > 0 ? (
                  <div className="divide-y divide-slate-800/70">{spBGroups.map(renderCardGroup)}</div>
                ) : (
                  <div className="text-[11px] text-slate-500 py-1.5">
                    {device?.sp_b_ip
                      ? '暂未采集到 SP-2 网口，可点击「同步网卡/MAC」获取'
                      : '未配置 SP-2 管理 IP'}
                  </div>
                )}
              </div>
            </div>
          );
        }

        return <div className="divide-y divide-slate-800/70">{groups.map(renderCardGroup)}</div>;
      })()}

      {active && (
        <div className="mt-2 pt-2 border-t border-slate-800 text-[11px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-mono text-slate-200">{active.name}</span>
            {(canWriteProp ?? role === 'admin') && (
              <div className="flex items-center gap-1.5">
                {!active.link ? (
                  <Button
                    size="sm"
                    color="primary"
                    className="h-6 text-[11px]"
                    startContent={<Plug className="w-3 h-3" />}
                    onPress={() => setLinkTarget(active)}
                  >
                    接线
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    color="danger"
                    variant="flat"
                    className="h-6 text-[11px]"
                    startContent={<Unplug className="w-3 h-3" />}
                    onPress={() => askUnlink(active)}
                  >
                    断开
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="light"
                  isIconOnly
                  className="h-6 w-6 min-w-6 text-slate-300"
                  onPress={() => openEdit(active)}
                  aria-label="编辑端口"
                >
                  <Edit className="w-3.5 h-3.5" />
                </Button>
                {!isLockedMgmtPort(active) && (
                  <Button
                    size="sm"
                    variant="light"
                    isIconOnly
                    className="h-6 w-6 min-w-6 text-rose-400"
                    onPress={() => askDelete(active)}
                    aria-label="删除端口"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-slate-400">
            <span>{KIND_TEXT[active.kind] || active.kind}</span>
            <span>{SPEED_TEXT(active.speed_mbps)}</span>
            <span>{active.media === 'fiber' ? '光纤' : '铜缆'}</span>
            {active.slot && <span>槽位 {active.slot}</span>}
            {active.adapter && <span>{active.adapter}</span>}
            {active.mac && <span className="font-mono">{active.mac}</span>}
          </div>
          {active.link ? (
            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-sky-300">
              <span>
                连接 →{' '}
                {active.link.peer_device_id ? (
                  <button
                    onClick={() => onJumpToPeer?.(active.link!.peer_device_id!, active.link!.peer_rack_id, active.link!.id)}
                    className="underline decoration-dotted underline-offset-2 hover:text-sky-200 hover:decoration-solid inline-flex items-center gap-0.5"
                    title="在 3D 视图中定位该对端设备"
                  >
                    {active.link.peer_device_name}:{active.link.peer_port_name}
                    {active.link.peer_rack_code ? `（${active.link.peer_rack_code} 柜）` : ''}
                    <Box className="w-3 h-3" />
                  </button>
                ) : (
                  active.link.peer_external || '外部端点'
                )}
              </span>
              <span className="text-slate-400">
                {active.link.cable_kind}
                {active.link.cable_label ? ` / ${active.link.cable_label}` : ''}
                {active.link.length_m ? ` / ${active.link.length_m}m` : ''}
                {active.link.status === 'reserved' ? ' / 预留' : ''}
              </span>
            </div>
          ) : (
            <div className="text-slate-500">空闲</div>
          )}
          {(() => {
            const activeBond = getPortBond(active);
            const activeBondSummary = formatBondSummary(activeBond);
            const activeIPs = (active.ip_addresses || []).filter((addr) => formatPortIP(addr));
            return (
              <>
                {activeBondSummary && (
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5">
                    <span className="text-slate-500">所属聚合组</span>
                    <span className="font-mono text-indigo-400">{activeBondSummary}</span>
                    <span className={bondStatusColor(activeBond?.link_status)}>
                      {formatBondStatusLabel(activeBond?.link_status)}
                    </span>
                    {activeBond?.speed_mbps && activeBond.speed_mbps > 0 ? (
                      <span className="font-mono text-slate-400">{SPEED_TEXT(activeBond.speed_mbps)}</span>
                    ) : null}
                  </div>
                )}
                {activeIPs.length > 0 && (
                  <div className="space-y-0.5 pt-0.5">
                    <div className="text-slate-500">识别 IP</div>
                    <div className="space-y-0.5 pl-1">
                      {activeIPs.map((addr, idx) => {
                        const ipText = formatPortIP(addr);
                        const sourceText = formatPortIPSourceLabel(addr.source);
                        const via = (addr.via || '').trim();
                        return (
                          <div
                            key={`${ipText}-${addr.source}-${via}-${idx}`}
                            className="flex items-center flex-wrap gap-x-2 gap-y-0.5"
                          >
                            <span className="font-mono text-cyan-400">{ipText}</span>
                            <span className="text-slate-400">{via ? `${sourceText} ${via}` : sourceText}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {bonds.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-slate-800">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-400">
              聚合组 ({bonds.length})
            </span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {bonds.map((b) => {
              const bondSummary = formatBondSummary(b);
              const members = (b.members || []).filter((m) => m.trim().length > 0);
              const bondIPs = (b.ip_addresses || []).filter((addr) => formatPortIP(addr));
              return (
                <div key={b.id || b.name} className="py-1.5 text-[11px] space-y-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 min-w-0">
                      <span className="font-mono font-medium text-slate-200">{bondSummary}</span>
                      <span className={bondStatusColor(b.link_status)}>
                        {formatBondStatusLabel(b.link_status)}
                      </span>
                      {b.speed_mbps > 0 && (
                        <span className="font-mono text-slate-400">{SPEED_TEXT(b.speed_mbps)}</span>
                      )}
                    </div>
                    {b.active_slave && (
                      <span className="text-[10px] font-mono text-slate-400">
                        活跃口 {b.active_slave}
                      </span>
                    )}
                  </div>
                  {members.length > 0 && (
                    <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5 text-[10px] text-slate-400">
                      <span className="text-slate-500 mr-1">成员口</span>
                      {members.map((memberName, idx) => {
                        const matchedPort = portByName.get(memberName.trim().toLowerCase());
                        return (
                          <React.Fragment key={`${memberName}-${idx}`}>
                            {idx > 0 && <span className="text-slate-600">,</span>}
                            {matchedPort ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setActive(matchedPort);
                                  setSelectedCardKey(cardBase(matchedPort));
                                }}
                                className={`font-mono underline decoration-dotted underline-offset-2 transition ${
                                  active?.id === matchedPort.id
                                    ? 'text-sky-400 decoration-solid font-medium'
                                    : 'text-sky-300 hover:text-sky-400 hover:decoration-solid'
                                }`}
                                title={`选中端口 ${matchedPort.name}`}
                              >
                                {memberName}
                              </button>
                            ) : (
                              <span className="font-mono text-slate-300">{memberName}</span>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  )}
                  {bondIPs.length > 0 && (
                    <div className="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 text-[10px]">
                      <span className="text-slate-500">IP</span>
                      {bondIPs.map((addr, idx) => {
                        const ipText = formatPortIP(addr);
                        const sourceText = formatPortIPSourceLabel(addr.source);
                        const via = (addr.via || '').trim();
                        return (
                          <span
                            key={`${ipText}-${addr.source}-${via}-${idx}`}
                            className="inline-flex items-center gap-1"
                          >
                            <span className="font-mono text-cyan-400">{ipText}</span>
                            <span className="text-slate-400">{via ? `${sourceText} ${via}` : sourceText}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {sviIPs.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-slate-800">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-400">
              三层接口 IP ({sviIPs.length})
            </span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {sviIPs.map((svi, idx) => {
              const rawIP = (svi.ip || '').trim();
              const ipText = rawIP
                ? typeof svi.prefix === 'number' && Number.isFinite(svi.prefix) && svi.prefix > 0
                  ? `${rawIP}/${svi.prefix}`
                  : rawIP
                : '';
              const vlanText = svi.vlan
                ? /^vlan/i.test(svi.vlan.trim())
                  ? svi.vlan.trim()
                  : `VLAN ${svi.vlan.trim()}`
                : '';
              const statusLabel = formatSVIStatusLabel(svi.status);
              return (
                <div
                  key={`${svi.interface}-${ipText}-${idx}`}
                  className="py-1.5 text-[11px] flex items-center justify-between gap-2 flex-wrap"
                >
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 min-w-0">
                    <span className="font-mono text-slate-200">{svi.interface}</span>
                    {ipText && <span className="font-mono text-cyan-400">{ipText}</span>}
                    {vlanText && <span className="text-[10px] text-slate-400">{vlanText}</span>}
                  </div>
                  {statusLabel && (
                    <span className={`text-[10px] ${bondStatusColor(svi.status)}`}>{statusLabel}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(isServer || isStorage || isSwitch) && device && (
        <ServerRear3DPreview
          device={device}
          ports={ports}
          activePortId={active?.id}
          activeCardPortIds={selectedCardPortIds}
          onSelectPort={(pt) => {
            setActive(pt);
            setSelectedCardKey(cardBase(pt));
          }}
        />
      )}

      {msg && <div className="mt-2 text-[11px] text-emerald-400">{msg}</div>}
      {error && <div className="mt-1 text-[11px] text-rose-400">{error}</div>}

      <LinkModal
        isOpen={!!linkTarget}
        port={linkTarget}
        deviceName={deviceName}
        onClose={() => setLinkTarget(null)}
        onSaved={() => {
          load();
          onChanged();
        }}
      />

      <CardAddModal
        isOpen={cardOpen}
        deviceId={deviceId}
        device={device}
        existingPorts={ports}
        defaultName={`NIC${groups.filter((g) => !g.isLockedCard).length + 1}`}
        onClose={() => setCardOpen(false)}
        onSaved={() => {
          load();
          onChanged();
        }}
      />

      <CardEditModal
        isOpen={!!cardEditTarget}
        deviceId={deviceId}
        device={device}
        existingPorts={ports}
        card={cardEditTarget}
        onClose={() => setCardEditTarget(null)}
        onSaved={() => {
          setMsg(`已更新网卡 ${cardEditTarget?.key || ''} 信息`);
          load();
          onChanged();
        }}
      />

      <PortEditModal
        isOpen={editOpen}
        deviceId={deviceId}
        device={device}
        port={editTarget}
        nextSeq={total + 1}
        onClose={() => setEditOpen(false)}
        onSaved={() => {
          load();
          onChanged();
        }}
      />

      <ConfirmDialog
        isOpen={!!confirm}
        title={confirm?.title || ''}
        message={confirm?.message || ''}
        onConfirm={runConfirm}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
