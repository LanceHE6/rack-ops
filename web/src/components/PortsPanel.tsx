import React, { useState, useEffect } from 'react';
import { Button, Tooltip } from '@heroui/react';
import { Plug, Unplug, Plus, Wand2, Edit, Trash2, Box } from 'lucide-react';
import { api } from '../api/client';
import { DevicePort, Role } from '../types';
import { LinkModal } from './LinkModal';
import { PortEditModal } from './PortEditModal';
import { CardAddModal } from './CardAddModal';
import { ConfirmDialog } from './ConfirmDialog';
import { PortIcon } from './PortIcon';

const SPEED_TEXT = (v: number) => (v >= 1000 ? `${v / 1000}G` : v > 0 ? `${v}M` : '—');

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
  role: Role;
  initialPortId?: number | null;
  onChanged: () => void;
  /** 点击对端设备时跳转到 3D 视图并定位该设备 */
  onJumpToPeer?: (deviceId: number, rackId?: number, linkId?: number) => void;
}

/** 设备网口面板：端口占用、对端信息、接线/断线、端口增删改 */
export function PortsPanel({ deviceId, deviceName, role, initialPortId, onChanged, onJumpToPeer }: Props) {
  const [ports, setPorts] = useState<DevicePort[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState<DevicePort | null>(null);
  const [linkTarget, setLinkTarget] = useState<DevicePort | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  // 端口编辑弹窗：editTarget 为 null 表示新增
  const [editOpen, setEditOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DevicePort | null>(null);
  // 删除/断开确认
  const [confirm, setConfirm] = useState<{ title: string; message: string; action: () => Promise<void> } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.listPorts(deviceId);
      setPorts(list);
      setActive((cur) => {
        if (initialPortId != null) {
          const hit = list.find((p) => p.id === initialPortId);
          if (hit) return hit;
        }
        return cur ? list.find((p) => p.id === cur.id) || null : null;
      });
    } catch (err: any) {
      setError(err?.message || '端口加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setActive(null);
    setMsg('');
    setError('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  const total = ports.length;
  const used = ports.filter((p) => p.link).length;

  // 按网卡分组：同一张卡的多个口（同速率/同驱动/同前缀）排在一起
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
        return {
          key,
          ports: list,
          speed: maxSpeed,
          fiber,
          adapter,
          usedCount: list.filter((p) => p.link).length,
        };
      })
      .sort((a, b) => b.speed - a.speed || a.key.localeCompare(b.key));
  })();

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

  const [cardOpen, setCardOpen] = useState(false);

  const openCard = () => setCardOpen(true);

  const openEdit = (p: DevicePort) => {
    setEditTarget(p);
    setEditOpen(true);
  };

  const askDelete = (p: DevicePort) => {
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

  const askDeleteCard = (g: { key: string; ports: DevicePort[] }) => {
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
    <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Plug className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-xs font-medium text-slate-200">
            网口 <span className="text-slate-400">{used}/{total} 已用</span>
          </span>
        </div>
        {role === 'admin' && (
          <div className="flex items-center gap-1.5">
            {total === 0 && (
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
              variant="light"
              className="h-6 text-[11px] text-slate-400"
              startContent={<Plus className="w-3 h-3" />}
              onPress={openCard}
            >
              添加网卡
            </Button>
          </div>
        )}
      </div>

      {loading && total === 0 && <span className="text-[11px] text-slate-500">加载中…</span>}
      {total === 0 && !loading && (
        <span className="text-[11px] text-slate-500">该设备还没有端口信息（可在设备上采集或按模板生成）</span>
      )}

      {total > 0 && (
        <div className="space-y-2">
          {groups.map((g) => (
            <div key={g.key} className="rounded border border-slate-800 bg-slate-950/40 p-1.5">
              <div className="flex items-center justify-between mb-1.5 px-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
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
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[10px] text-slate-500">
                    {g.usedCount}/{g.ports.length} 口
                  </span>
                  {role === 'admin' && (
                    <Tooltip content={`删除网卡 ${g.key}（${g.ports.length} 个端口）`} placement="top" className="text-[11px]">
                      <button
                        onClick={() => askDeleteCard(g)}
                        className="p-0.5 rounded text-rose-500 hover:text-rose-300 hover:bg-rose-500/10 transition"
                        aria-label={`删除网卡 ${g.key}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {g.ports.map((p) => {
                  const peer = p.link
                    ? p.link.peer_device_id
                      ? `${p.link.peer_device_name} · ${p.link.peer_port_name}`
                      : p.link.peer_external || '外部端点'
                    : '';
                  const stateText = p.link
                    ? p.link.status === 'reserved'
                      ? `预留 → ${peer}`
                      : `已接 → ${peer}`
                    : '空闲';
                  return (
                    <Tooltip key={p.id} content={`${p.name} · ${stateText}`} placement="top" className="text-[11px]">
                      <button
                        onClick={() => setActive(p)}
                        className={`w-[3.4rem] px-1 pt-1 pb-0.5 rounded border flex flex-col items-center gap-0.5 transition ${portChipClass(p)} ${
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
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {active && (
        <div className="mt-2 rounded border border-slate-700 bg-slate-800/60 p-2 text-[11px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-mono text-slate-200">{active.name}</span>
            {role === 'admin' && (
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
              </div>
            )}
          </div>
          <div className="text-slate-400">
            {KIND_TEXT[active.kind] || active.kind} · {SPEED_TEXT(active.speed_mbps)} ·{' '}
            {active.media === 'fiber' ? '光纤' : '铜缆'}
            {active.adapter ? ` · ${active.adapter}` : ''}
            {active.mac ? ` · ${active.mac}` : ''}
          </div>
          {active.link ? (
            <div className="text-sky-300">
              连接 →{' '}
              {active.link.peer_device_id ? (
                <button
                  onClick={() => onJumpToPeer?.(active.link!.peer_device_id!, active.link!.peer_rack_id, active.link!.id)}
                  className="underline decoration-dotted underline-offset-2 hover:text-sky-200 hover:decoration-solid inline-flex items-center gap-0.5"
                  title="在 3D 视图中定位该对端设备"
                >
                  {active.link.peer_device_name} · {active.link.peer_port_name}
                  {active.link.peer_rack_code ? `（${active.link.peer_rack_code} 柜）` : ''}
                  <Box className="w-3 h-3" />
                </button>
              ) : (
                active.link.peer_external || '外部端点'
              )}
              {' · '}
              <span className="text-slate-400">
                {active.link.cable_kind}
                {active.link.cable_label ? ` / ${active.link.cable_label}` : ''}
                {active.link.length_m ? ` / ${active.link.length_m}m` : ''}
                {active.link.status === 'reserved' ? ' · 预留' : ''}
              </span>
            </div>
          ) : (
            <div className="text-slate-500">空闲</div>
          )}
        </div>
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
        defaultName={`NIC${groups.length + 1}`}
        onClose={() => setCardOpen(false)}
        onSaved={() => {
          load();
          onChanged();
        }}
      />

      <PortEditModal
        isOpen={editOpen}
        deviceId={deviceId}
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
        confirmLabel={confirm?.title?.startsWith('删除') ? '删除' : '断开'}
        onConfirm={runConfirm}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
