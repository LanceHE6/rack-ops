import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Input,
  Select,
  SelectItem,
} from '@heroui/react';
import { api } from '../api/client';
import { Device, DevicePort } from '../types';
import { resolveServerRearLayout } from '../three/serverLayouts';
import { ServerRearSchematic } from './ServerRearSchematic';

const KIND_OPTIONS = [
  { key: 'rj45', label: 'RJ45 电口', media: 'copper', speeds: [100, 1000, 2500, 10000] },
  { key: 'sfp', label: 'SFP 1G 光口', media: 'fiber', speeds: [1000] },
  { key: 'sfp_plus', label: 'SFP+ 10G 光口', media: 'fiber', speeds: [10000] },
  { key: 'sfp28', label: 'SFP28 25G 光口', media: 'fiber', speeds: [25000] },
  { key: 'qsfp', label: 'QSFP 40G 光口', media: 'fiber', speeds: [40000] },
  { key: 'qsfp28', label: 'QSFP28 100G 光口', media: 'fiber', speeds: [100000] },
  { key: 'lc', label: 'LC 光纤口', media: 'fiber', speeds: [10000] },
  { key: 'unknown', label: '其他/未知', media: 'copper', speeds: [1000] },
];

export interface CardEditTarget {
  key: string;
  ports: DevicePort[];
  adapter: string;
  speed: number;
  fiber: boolean;
  slots: string[];
  isLockedCard: boolean;
}

interface Props {
  isOpen: boolean;
  deviceId: number;
  device?: Device | null;
  existingPorts?: DevicePort[];
  card: CardEditTarget | null;
  onClose: () => void;
  onSaved: () => void;
}

/** 批量修改已有网卡的属性（网卡型号 / 端口类型 / 速率 / 介质 / 物理槽位，保留端口名） */
export function CardEditModal({
  isOpen,
  deviceId,
  device,
  existingPorts = [],
  card,
  onClose,
  onSaved,
}: Props) {
  const [adapter, setAdapter] = useState('');
  const [kind, setKind] = useState('rj45');
  const [speed, setSpeed] = useState('1000');
  const [media, setMedia] = useState<'copper' | 'fiber'>('copper');
  const [slot, setSlot] = useState('');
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
    const selfIds = new Set((card?.ports || []).map((p) => p.id));
    for (const p of existingPorts) {
      if (!p.slot || selfIds.has(p.id)) continue;
      if (!map[p.slot]) map[p.slot] = p.adapter || p.name;
    }
    return map;
  }, [existingPorts, card]);

  useEffect(() => {
    if (!isOpen || !card) return;
    const first = card.ports[0];
    setAdapter(card.adapter || '');
    setKind(first?.kind || 'rj45');
    setSpeed(String(card.speed || first?.speed_mbps || 1000));
    setMedia((card.fiber || first?.media === 'fiber') ? 'fiber' : 'copper');
    const curSlot = card.slots.find((s) => s !== 'BMC' && s !== 'MGMT') || '';
    setSlot(curSlot);
    setError('');
  }, [isOpen, card]);

  const kindMeta = KIND_OPTIONS.find((k) => k.key === kind) || KIND_OPTIONS[0];

  const changeKind = (k: string) => {
    setKind(k);
    const meta = KIND_OPTIONS.find((x) => x.key === k);
    if (meta) {
      setSpeed(String(meta.speeds[0]));
      setMedia(meta.media === 'fiber' ? 'fiber' : 'copper');
    }
  };

  const submit = async () => {
    if (!card || card.ports.length === 0) return;
    const sp = Number(speed) || 0;
    if (sp <= 0) {
      setError('请选择或填写有效的端口速率');
      return;
    }
    if (!card.isLockedCard && (slot === 'BMC' || slot === 'MGMT')) {
      setError('带外管理专用槽位不可用于普通网卡');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.updatePortCard(deviceId, {
        port_ids: card.ports.map((p) => p.id),
        adapter: adapter.trim(),
        kind,
        speed_mbps: sp,
        media,
        ...(layout && !card.isLockedCard ? { slot } : {}),
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '修改网卡失败');
    } finally {
      setSaving(false);
    }
  };

  const speedChoices = Array.from(new Set([...kindMeta.speeds, Number(speed) || 1000])).sort((a, b) => a - b);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size={layout && !card?.isLockedCard ? 'lg' : 'md'} placement="center">
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
        <ModalHeader className="text-sm font-semibold">
          修改网卡信息 · {card?.key}（共 {card?.ports.length || 0} 个端口）
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input
            size="sm"
            label="网卡型号 / 驱动标签"
            placeholder="例如 Intel X710-DA2 / Mellanox CX-5"
            value={adapter}
            onValueChange={setAdapter}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          <div className="grid grid-cols-3 gap-2">
            <Select
              disableAnimation
              size="sm"
              label="接口类型"
              selectedKeys={[KIND_OPTIONS.some((k) => k.key === kind) ? kind : 'unknown']}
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
              label="单口速率"
              selectedKeys={[speed]}
              onChange={(e) => setSpeed(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {speedChoices.map((sp) => (
                <SelectItem key={String(sp)}>{sp >= 1000 ? `${sp / 1000}G` : `${sp}M`}</SelectItem>
              ))}
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="传输介质"
              selectedKeys={[media]}
              onChange={(e) => setMedia((e.target.value === 'fiber' ? 'fiber' : 'copper'))}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              <SelectItem key="copper">铜缆（电口）</SelectItem>
              <SelectItem key="fiber">光纤（光口）</SelectItem>
            </Select>
          </div>

          {layout && !card?.isLockedCard && (
            <div className="space-y-2 pt-1 border-t border-slate-800">
              <Select
                disableAnimation
                size="sm"
                label="物理卡槽位置"
                selectedKeys={[selectableSlots.some((s) => s.id === slot) ? slot : '__auto__']}
                onChange={(e) => setSlot(e.target.value === '__auto__' ? '' : e.target.value)}
                classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
              >
                {[
                  <SelectItem key="__auto__">自动排布（不指定槽位）</SelectItem>,
                  ...selectableSlots.map((sl) => (
                    <SelectItem key={sl.id}>
                      {`${sl.label}${occupiedMap[sl.id] ? ` (已有: ${occupiedMap[sl.id]})` : ''}`}
                    </SelectItem>
                  )),
                ]}
              </Select>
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

          <div className="text-[11px] text-slate-400 bg-slate-800/50 rounded px-2.5 py-1.5">
            修改将同步应用到该网卡下全部 {card?.ports.length || 0} 个端口，端口名称与已有连线不受影响。
          </div>
          {error && <div className="text-xs text-rose-400">{error}</div>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>
            取消
          </Button>
          <Button size="sm" color="primary" isLoading={saving} onPress={submit}>
            保存修改
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
