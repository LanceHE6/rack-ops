import React, { useState, useEffect } from 'react';
import {
  Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input, Select, SelectItem, Tabs, Tab, Chip,
} from '@heroui/react';
import { api } from '../api/client';
import { Device, DevicePort } from '../types';

const CABLE_KINDS: { key: string; label: string }[] = [
  { key: 'cat6', label: 'Cat6 网线' },
  { key: 'cat6a', label: 'Cat6a 网线' },
  { key: 'om3', label: 'OM3 光纤' },
  { key: 'om4', label: 'OM4 光纤' },
  { key: 'dac', label: 'DAC 直连铜缆' },
  { key: 'mpo', label: 'MPO 光纤' },
  { key: 'other', label: '其他' },
];

const SPEED_TEXT = (v: number) => (v >= 1000 ? `${v / 1000}G` : v > 0 ? `${v}M` : '—');

interface Props {
  isOpen: boolean;
  port: DevicePort | null;
  deviceName: string;
  onClose: () => void;
  onSaved: () => void;
}

export function LinkModal({ isOpen, port, deviceName, onClose, onSaved }: Props) {
  const [mode, setMode] = useState<'internal' | 'external'>('internal');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Device[]>([]);
  const [peerDevice, setPeerDevice] = useState<Device | null>(null);
  const [peerPorts, setPeerPorts] = useState<DevicePort[]>([]);
  const [peerPortId, setPeerPortId] = useState<number | null>(null);
  const [externalText, setExternalText] = useState('');
  const [cableKind, setCableKind] = useState('cat6');
  const [cableLabel, setCableLabel] = useState('');
  const [length, setLength] = useState('');
  const [status, setStatus] = useState('up');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [skipped, setSkipped] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setMode('internal');
      setQuery('');
      setResults([]);
      setPeerDevice(null);
      setPeerPorts([]);
      setPeerPortId(null);
      setExternalText('');
      setCableKind(port?.media === 'fiber' ? 'om3' : 'cat6');
      setCableLabel('');
      setLength('');
      setStatus('up');
      setNote('');
      setError('');
      setSkipped(false);
    }
  }, [isOpen, port]);

  const doSearch = async (val: string) => {
    setQuery(val);
    setPeerDevice(null);
    setPeerPortId(null);
    if (!val.trim()) {
      setResults([]);
      return;
    }
    try {
      const list = (await api.searchDevices(val.trim())) || [];
      setResults(list.slice(0, 8));
    } catch {
      setResults([]);
    }
  };

  const pickPeerDevice = async (dev: Device) => {
    setPeerDevice(dev);
    setPeerPortId(null);
    try {
      const ports = await api.listPorts(dev.id);
      setPeerPorts(ports);
      // 同速率端口优先排在前面，方便挑选
      setSkipped(false);
    } catch {
      setPeerPorts([]);
    }
  };

  const submit = async () => {
    if (!port) return;
    if (mode === 'internal' && !peerPortId) {
      setError('请选择对端设备的端口');
      return;
    }
    if (mode === 'external' && !externalText.trim()) {
      setError('请填写外部端点的名称/位置');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.createLink({
        a_port_id: port.id,
        b_port_id: mode === 'internal' ? peerPortId : null,
        b_external: mode === 'external' ? externalText.trim() : '',
        cable_kind: cableKind,
        cable_label: cableLabel.trim(),
        length_m: length ? Number(length) : null,
        status,
        note: note.trim(),
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '建链失败');
    } finally {
      setSaving(false);
    }
  };

  const free = peerPorts.filter((p) => !p.link);
  const busy = peerPorts.length - free.length;

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" placement="center">
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
        <ModalHeader className="text-sm font-semibold flex items-center gap-2">
          <span>接线</span>
          {port && (
            <Chip size="sm" variant="flat" className="bg-slate-800 text-sky-300 text-[11px]">
              {deviceName} · {port.name}
            </Chip>
          )}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Tabs
            size="sm"
            selectedKey={mode}
            onSelectionChange={(k) => setMode(k as 'internal' | 'external')}
            classNames={{ tabList: 'bg-slate-800 border border-slate-700', cursor: 'bg-sky-600' }}
          >
            <Tab key="internal" title="库内设备端口" />
            <Tab key="external" title="外部端点" />
          </Tabs>

          {mode === 'internal' ? (
            <>
              <Input
                size="sm"
                label="搜索对端设备"
                placeholder="设备名 / IP / BMC 地址 / 资产号"
                value={query}
                onValueChange={doSearch}
                classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
              />
              {results.length > 0 && !peerDevice && (
                <div className="max-h-40 overflow-y-auto rounded border border-slate-700 divide-y divide-slate-800">
                  {results.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => pickPeerDevice(d)}
                      className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{d.name}</span>
                      <span className="text-slate-500 font-mono shrink-0">{d.rack_code || ''}</span>
                    </button>
                  ))}
                </div>
              )}
              {peerDevice && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>
                      对端：<span className="text-slate-200">{peerDevice.name}</span>
                      {peerDevice.rack_code ? ` · ${peerDevice.rack_code} 机柜` : ''}
                    </span>
                    <button className="text-sky-400 hover:underline" onClick={() => { setPeerDevice(null); setPeerPorts([]); }}>
                      重新选择
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    空闲 {free.length} 个 / 已占用 {busy} 个 / 共 {peerPorts.length} 个
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 max-h-52 overflow-y-auto">
                    {[...free, ...peerPorts.filter((p) => Boolean(p.link))].map((p) => {
                      const occupied = Boolean(p.link);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={occupied}
                          onClick={() => !occupied && setPeerPortId(p.id)}
                          className={`px-2 py-1 rounded border text-[11px] font-mono transition ${
                            occupied
                              ? 'border-slate-800 bg-slate-900/50 text-slate-600 opacity-50 cursor-not-allowed'
                              : peerPortId === p.id
                              ? 'border-sky-400 bg-sky-600/20 text-sky-200'
                              : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700'
                          }`}
                          title={
                            occupied
                              ? `${p.name} · 已占用${p.link?.peer_device_name ? ` → ${p.link.peer_device_name}` : p.link?.peer_external ? ` → ${p.link.peer_external}` : ''}`
                              : `${p.name} · ${p.kind} ${SPEED_TEXT(p.speed_mbps)}`
                          }
                        >
                          <span className="block truncate">{p.name}</span>
                          <span className="block text-[10px] text-slate-500">
                            {occupied ? '已占用' : SPEED_TEXT(p.speed_mbps)}
                          </span>
                        </button>
                      );
                    })}
                    {peerPorts.length === 0 && <span className="text-[11px] text-slate-500 col-span-4">该设备暂无端口</span>}
                  </div>
                  {skipped && <span className="text-[11px] text-amber-400">提示：只列出空闲端口</span>}
                </div>
              )}
            </>
          ) : (
            <Input
              size="sm"
              label="外部端点"
              placeholder="如：核心交换机A · GE1 / 配线架A-12口"
              value={externalText}
              onValueChange={setExternalText}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          )}

          <div className="grid grid-cols-3 gap-2">
            <Select
                  disableAnimation
              size="sm"
              label="线缆类型"
              selectedKeys={[cableKind]}
              onChange={(e) => setCableKind(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {CABLE_KINDS.map((c) => (
                <SelectItem key={c.key}>{c.label}</SelectItem>
              ))}
            </Select>
            <Input
              size="sm"
              label="线缆标签"
              placeholder="如 L-0031"
              value={cableLabel}
              onValueChange={setCableLabel}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              size="sm"
              label="长度（米）"
              type="number"
              value={length}
              onValueChange={setLength}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>
          <Select
                  disableAnimation
            size="sm"
            label="链路状态"
            selectedKeys={[status]}
            onChange={(e) => setStatus(e.target.value)}
            classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
          >
            <SelectItem key="up">在用</SelectItem>
            <SelectItem key="reserved">预留（占口但不算在用）</SelectItem>
          </Select>
          {error && <p className="text-xs text-rose-400">{error}</p>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>
            取消
          </Button>
          <Button size="sm" color="primary" isLoading={saving} onPress={submit}>
            保存接线
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
