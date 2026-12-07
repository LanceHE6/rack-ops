import React, { useState, useEffect, useMemo } from 'react';
import {
  Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input, Select, SelectItem, Chip,
} from '@heroui/react';
import { api } from '../api/client';
import { Device, DevicePort } from '../types';
import { resolveServerRearLayout, suggestSlotForCard } from '../three/serverLayouts';
import { ServerRearSchematic } from './ServerRearSchematic';

const KIND_OPTIONS = [
  { key: 'rj45', label: 'RJ45 电口', media: 'copper', speeds: [100, 1000, 2500, 10000] },
  { key: 'sfp', label: 'SFP 1G 光口', media: 'fiber', speeds: [1000] },
  { key: 'sfp_plus', label: 'SFP+ 10G 光口', media: 'fiber', speeds: [10000] },
  { key: 'sfp28', label: 'SFP28 25G 光口', media: 'fiber', speeds: [25000] },
  { key: 'qsfp', label: 'QSFP 40G 光口', media: 'fiber', speeds: [40000] },
  { key: 'qsfp28', label: 'QSFP28 100G 光口', media: 'fiber', speeds: [100000] },
  { key: 'lc', label: 'LC 光纤口', media: 'fiber', speeds: [10000] },
];

const COUNT_OPTIONS = [1, 2, 4, 8, 12, 16, 24, 48];

interface Props {
  isOpen: boolean;
  deviceId: number;
  device?: Device | null;
  existingPorts?: DevicePort[];
  defaultName: string;
  onClose: () => void;
  onSaved: () => void;
}

/** 添加网卡：选类型/速率/数量/物理卡槽，一次生成多个端口（禁止选择 BMC 专用槽位） */
export function CardAddModal({
  isOpen,
  deviceId,
  device,
  existingPorts = [],
  defaultName,
  onClose,
  onSaved,
}: Props) {
  const [name, setName] = useState('NIC1');
  const [kind, setKind] = useState('rj45');
  const [speed, setSpeed] = useState('1000');
  const [count, setCount] = useState('4');
  const [naming, setNaming] = useState('f');
  const [seqStart, setSeqStart] = useState('0');
  const [slot, setSlot] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isServer = device?.type === 'server' || device?.type === 'storage';
  const layout = useMemo(
    () => (isServer ? resolveServerRearLayout(device) : null),
    [isServer, device]
  );

  const selectableSlots = useMemo(
    () => (layout ? layout.slots.filter((sl) => sl.kind !== 'bmc') : []),
    [layout]
  );

  const occupiedMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of existingPorts) {
      if (!p.slot) continue;
      if (!map[p.slot]) map[p.slot] = p.adapter || p.name;
    }
    return map;
  }, [existingPorts]);

  useEffect(() => {
    if (!isOpen) return;
    setName(defaultName);
    setKind('rj45');
    setSpeed('1000');
    setCount('4');
    setNaming('f');
    setSeqStart('0');
    setNote('');
    setError('');
    if (layout) {
      const occ = new Set(Object.keys(occupiedMap));
      const suggested = suggestSlotForCard(layout, defaultName, occ);
      setSlot(selectableSlots.some((s) => s.id === suggested) ? suggested : '');
    } else {
      setSlot('');
    }
  }, [isOpen, defaultName, layout, occupiedMap, selectableSlots]);

  const kindMeta = KIND_OPTIONS.find((k) => k.key === kind) || KIND_OPTIONS[0];

  const changeKind = (k: string) => {
    setKind(k);
    const meta = KIND_OPTIONS.find((x) => x.key === k);
    if (meta) setSpeed(String(meta.speeds[0]));
  };

  const n = Number(count) || 0;
  const start = Number(seqStart) || 0;
  const preview = (() => {
    if (!n) return '';
    const first = naming === 'plain' ? `${name}${start}` : `${name}f${start}`;
    const last = naming === 'plain' ? `${name}${start + n - 1}` : `${name}f${start + n - 1}`;
    return n === 1 ? first : `${first} … ${last}`;
  })();

  const submit = async () => {
    if (!name.trim()) {
      setError('请填写网卡名称，如 NIC1 / enp94s0 / GE');
      return;
    }
    if (n <= 0 || n > 128) {
      setError('端口数量需在 1~128 之间');
      return;
    }
    if (slot === 'BMC') {
      setError('BMC 专用槽位不可用于添加普通网卡');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.addCard(deviceId, {
        name: name.trim(),
        kind,
        speed_mbps: Number(speed) || 0,
        media: kindMeta.media,
        count: n,
        seq_start: start,
        naming,
        slot: slot || '',
        note: note.trim(),
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '添加失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size={layout ? 'lg' : 'md'} placement="center">
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
        <ModalHeader className="text-sm font-semibold">添加网卡</ModalHeader>
        <ModalBody className="gap-3">
          <div className="grid grid-cols-2 gap-2">
            <Input
              size="sm"
              label="网卡名称"
              placeholder="如 NIC1 / enp94s0 / GE"
              value={name}
              onValueChange={setName}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
              isRequired
            />
            <Select
              disableAnimation
              size="sm"
              label="网卡类型"
              selectedKeys={[kind]}
              onChange={(e) => changeKind(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {KIND_OPTIONS.map((k) => (
                <SelectItem key={k.key}>{k.label}</SelectItem>
              ))}
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="速率"
              selectedKeys={[speed]}
              onChange={(e) => setSpeed(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {kindMeta.speeds.map((s) => (
                <SelectItem key={String(s)}>{s >= 1000 ? `${s / 1000}GE` : `${s}M`}</SelectItem>
              ))}
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="端口数量"
              selectedKeys={[count]}
              onChange={(e) => setCount(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {COUNT_OPTIONS.map((c) => (
                <SelectItem key={String(c)}>{`${c} 口`}</SelectItem>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Select
              disableAnimation
              size="sm"
              label="端口命名"
              selectedKeys={[naming]}
              onChange={(e) => {
                const v = e.target.value;
                setNaming(v);
                setSeqStart(v === 'plain' ? '1' : '0');
              }}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              <SelectItem key="f">{`${name}f0、${name}f1…`}</SelectItem>
              <SelectItem key="plain">{`${name}1、${name}2…`}</SelectItem>
            </Select>
            <Input
              size="sm"
              label="起始编号"
              type="number"
              value={seqStart}
              onValueChange={setSeqStart}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>

          {layout && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Select
                  disableAnimation
                  size="sm"
                  label="物理卡槽位置"
                  selectedKeys={[
                    selectableSlots.some((s) => s.id === slot) ? slot : '__auto__',
                  ]}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSlot(v === '__auto__' ? '' : v);
                  }}
                  className="flex-1"
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {[
                    <SelectItem key="__auto__">自动排布（不指定物理槽位）</SelectItem>,
                    ...selectableSlots.map((sl) => (
                      <SelectItem key={sl.id}>
                        {`${sl.label}${occupiedMap[sl.id] ? ` (已有: ${occupiedMap[sl.id]})` : ''}`}
                      </SelectItem>
                    )),
                  ]}
                </Select>
              </div>
              <ServerRearSchematic
                layout={layout}
                selectedSlot={slot}
                allowBmcSlot={false}
                onSelectSlot={(id) => {
                  if (id === 'BMC') return;
                  setSlot((prev) => (prev === id ? '' : id));
                }}
                occupiedMap={occupiedMap}
              />
            </div>
          )}

          <Input
            size="sm"
            label="备注"
            placeholder="选填"
            value={note}
            onValueChange={setNote}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />

          <div className="rounded border border-slate-700 bg-slate-800/50 px-2 py-1.5 text-[11px] text-slate-400 flex items-center gap-2 flex-wrap">
            <Chip size="sm" variant="flat" className="bg-slate-700/60 text-sky-300 text-[10px] h-5">
              {kindMeta.label}
            </Chip>
            {slot && (
              <Chip size="sm" variant="flat" color="primary" className="text-[10px] h-5 font-mono">
                槽位: {slot}
              </Chip>
            )}
            <span>
              将生成 {n} 个端口：<span className="font-mono text-slate-200">{preview}</span>
            </span>
          </div>
          {error && <p className="text-xs text-rose-400">{error}</p>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>
            取消
          </Button>
          <Button size="sm" color="primary" isLoading={saving} onPress={submit}>
            添加
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
