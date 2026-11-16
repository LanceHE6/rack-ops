import React, { useState, useEffect } from 'react';
import { Button, Chip, Tooltip } from '@heroui/react';
import { Plug, Unplug, Plus, Wand2 } from 'lucide-react';
import { api } from '../api/client';
import { DevicePort, Role } from '../types';
import { LinkModal } from './LinkModal';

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

interface Props {
  deviceId: number;
  deviceName: string;
  role: Role;
  onChanged: () => void;
}

/** 设备网口面板：端口占用、对端信息、接线/断线 */
export function PortsPanel({ deviceId, deviceName, role, onChanged }: Props) {
  const [ports, setPorts] = useState<DevicePort[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState<DevicePort | null>(null);
  const [linkTarget, setLinkTarget] = useState<DevicePort | null>(null);
  const [msg, setMsg] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.listPorts(deviceId);
      setPorts(list);
      setActive((cur) => (cur ? list.find((p) => p.id === cur.id) || null : null));
    } catch (err: any) {
      setMsg(err?.message || '端口加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setActive(null);
    setMsg('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  const total = ports.length;
  const used = ports.filter((p) => p.link).length;

  const generate = async () => {
    try {
      const r = await api.generatePorts(deviceId);
      setMsg(`已按模板生成 ${r.created} 个端口`);
      load();
      onChanged();
    } catch (err: any) {
      setMsg(err?.message || '生成失败');
    }
  };

  const unlink = async (p: DevicePort) => {
    if (!p.link) return;
    if (!window.confirm(`确定断开 ${p.name} 上的链路吗？`)) return;
    try {
      await api.deleteLink(p.link.id);
      setMsg('已断开');
      load();
      onChanged();
    } catch (err: any) {
      setMsg(err?.message || '断开失败');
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
              <Button size="sm" variant="flat" color="primary" className="h-6 text-[11px]" startContent={<Wand2 className="w-3 h-3" />} onPress={generate}>
                按模板生成
              </Button>
            )}
            <Button size="sm" variant="light" className="h-6 text-[11px] text-slate-400" startContent={<Plus className="w-3 h-3" />} onPress={() => {
              const name = window.prompt('端口名（如 GE1 / eth0）', '');
              if (name) api.createPort(deviceId, { name: name.trim(), kind: 'rj45', speed_mbps: 1000, media: 'copper', seq: total + 1, note: '' }).then(load).catch((e) => setMsg(e.message));
            }}>
              加端口
            </Button>
          </div>
        )}
      </div>

      {loading && total === 0 && <span className="text-[11px] text-slate-500">加载中…</span>}
      {total === 0 && !loading && (
        <span className="text-[11px] text-slate-500">该设备还没有端口信息（可在设备上采集或按模板生成）</span>
      )}

      {total > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {ports.map((p) => {
            const peer = p.link
              ? p.link.peer_device_id
                ? `${p.link.peer_device_name} · ${p.link.peer_port_name}`
                : p.link.peer_external || '外部端点'
              : '';
            return (
              <Tooltip
                key={p.id}
                content={p.link ? `${p.name} → ${peer}` : `${p.name} 空闲`}
                placement="top"
                className="text-[11px]"
              >
                <button
                  onClick={() => setActive(p)}
                  className={`px-1.5 py-1 rounded border text-[11px] font-mono leading-tight transition ${portChipClass(p)} ${
                    active?.id === p.id ? 'ring-1 ring-sky-400' : ''
                  }`}
                >
                  <span className="block truncate">{p.name}</span>
                  <span className="block text-[10px] opacity-70">
                    {SPEED_TEXT(p.speed_mbps)}
                    {p.link ? ' •' : ''}
                  </span>
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}

      {active && (
        <div className="mt-2 rounded border border-slate-700 bg-slate-800/60 p-2 text-[11px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-mono text-slate-200">{active.name}</span>
            <div className="flex items-center gap-1.5">
              {role === 'admin' && !active.link && (
                <Button size="sm" color="primary" className="h-6 text-[11px]" startContent={<Plug className="w-3 h-3" />} onPress={() => setLinkTarget(active)}>
                  接线
                </Button>
              )}
              {role === 'admin' && active.link && (
                <Button size="sm" color="danger" variant="flat" className="h-6 text-[11px]" startContent={<Unplug className="w-3 h-3" />} onPress={() => unlink(active)}>
                  断开
                </Button>
              )}
            </div>
          </div>
          <div className="text-slate-400">
            {KIND_TEXT[active.kind] || active.kind} · {SPEED_TEXT(active.speed_mbps)} · {active.media === 'fiber' ? '光纤' : '铜缆'}
            {active.adapter ? ` · ${active.adapter}` : ''}
            {active.mac ? ` · ${active.mac}` : ''}
          </div>
          {active.link ? (
            <div className="text-sky-300">
              连接 → {active.link.peer_device_id
                ? `${active.link.peer_device_name} · ${active.link.peer_port_name}${active.link.peer_rack_code ? `（${active.link.peer_rack_code} 柜）` : ''}`
                : active.link.peer_external || '外部端点'}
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

      {msg && <div className="mt-2 text-[11px] text-amber-400">{msg}</div>}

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
    </div>
  );
}
