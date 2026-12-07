import React, { useState, useEffect, useMemo } from 'react';
import {
  Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input, Select, SelectItem,
} from '@heroui/react';
import { api } from '../api/client';
import { Device, DevicePort } from '../types';
import { resolveServerRearLayout } from '../three/serverLayouts';

const KIND_OPTIONS = [
  { key: 'rj45', label: 'RJ45 电口' },
  { key: 'sfp', label: 'SFP 光口' },
  { key: 'sfp_plus', label: 'SFP+ 10G' },
  { key: 'sfp28', label: 'SFP28 25G' },
  { key: 'qsfp', label: 'QSFP 40G' },
  { key: 'qsfp28', label: 'QSFP28 100G' },
  { key: 'lc', label: 'LC 光纤口' },
  { key: 'unknown', label: '未知/其他' },
];

const SPEED_OPTIONS = [100, 1000, 2500, 10000, 25000, 40000, 100000];

const MEDIA_OPTIONS = [
  { key: 'copper', label: '铜缆' },
  { key: 'fiber', label: '光纤' },
];

interface Props {
  isOpen: boolean;
  deviceId: number;
  device?: Device | null;
  port: DevicePort | null;   // null = 新增
  nextSeq: number;
  onClose: () => void;
  onSaved: () => void;
}

/** 端口新增/编辑弹窗 */
export function PortEditModal({ isOpen, deviceId, device, port, nextSeq, onClose, onSaved }: Props) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState('rj45');
  const [speed, setSpeed] = useState('1000');
  const [media, setMedia] = useState('copper');
  const [seq, setSeq] = useState('1');
  const [slot, setSlot] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isStorage = device?.type === 'storage';
  const layout = useMemo(
    () => (device?.type === 'server' || isStorage ? resolveServerRearLayout(device) : null),
    [device, isStorage]
  );

  const isEditingBmc = Boolean(
    port && device?.type === 'server' && (port.slot === 'BMC' || port.name.trim().toUpperCase() === 'BMC')
  );
  const isEditingSwitchMgmt = Boolean(
    port && device?.type === 'switch' && (port.slot === 'MGMT' || port.name.trim().toUpperCase() === 'MGMT')
  );
  const isLockedMgmt = isEditingBmc || isEditingSwitchMgmt;

  const selectableSlots = useMemo(
    () => (layout ? layout.slots.filter((sl) => isStorage || isEditingBmc || sl.kind !== 'bmc') : []),
    [layout, isStorage, isEditingBmc]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (port) {
      setName(port.name);
      setKind(port.kind || 'unknown');
      setSpeed(String(port.speed_mbps || 0));
      setMedia(port.media || 'copper');
      setSeq(String(port.seq || 1));
      setSlot(port.slot || '');
      setNote(port.note || '');
    } else {
      setName('');
      setKind('rj45');
      setSpeed('1000');
      setMedia('copper');
      setSeq(String(nextSeq));
      setSlot('');
      setNote('');
    }
    setError('');
  }, [isOpen, port, nextSeq]);

  const submit = async () => {
    if (!name.trim()) {
      setError('请输入端口名（如 GE1 / eth0）');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const body = {
        name: name.trim(),
        kind,
        speed_mbps: Number(speed) || 0,
        media,
        seq: Number(seq) || 0,
        slot: isEditingBmc ? 'BMC' : isEditingSwitchMgmt ? 'MGMT' : slot || '',
        note: note.trim(),
      };
      if (port) {
        await api.updatePort(port.id, body);
      } else {
        await api.createPort(deviceId, body);
      }
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" placement="center">
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
        <ModalHeader className="text-sm font-semibold">
          {port ? `编辑端口 · ${port.name}` : '新增端口'}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input
            size="sm"
            label="端口名"
            placeholder="如 GE1 / eth0 / SFP+1"
            value={name}
            isDisabled={isLockedMgmt}
            onValueChange={setName}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            isRequired
          />
          <div className="grid grid-cols-2 gap-2">
            <Select
              disableAnimation
              size="sm"
              label="接口类型"
              selectedKeys={[kind]}
              onChange={(e) => setKind(e.target.value)}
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
              {SPEED_OPTIONS.map((s) => (
                <SelectItem key={String(s)}>{s >= 1000 ? `${s / 1000}G` : `${s}M`}</SelectItem>
              ))}
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="介质"
              selectedKeys={[media]}
              onChange={(e) => setMedia(e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {MEDIA_OPTIONS.map((m) => (
                <SelectItem key={m.key}>{m.label}</SelectItem>
              ))}
            </Select>
            <Input
              size="sm"
              label="顺序位"
              type="number"
              description="决定在面板上从左到右的排位"
              value={seq}
              onValueChange={setSeq}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>
          {layout && (
            <Select
              disableAnimation
              size="sm"
              label="物理卡槽位置"
              isDisabled={isEditingBmc}
              selectedKeys={[selectableSlots.some((s) => s.id === slot) ? slot : '__auto__']}
              onChange={(e) => setSlot(e.target.value === '__auto__' ? '' : e.target.value)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {[
                <SelectItem key="__auto__">自动排布（不指定物理槽位）</SelectItem>,
                ...selectableSlots.map((sl) => (
                  <SelectItem key={sl.id}>{sl.label}</SelectItem>
                )),
              ]}
            </Select>
          )}
          <Input
            size="sm"
            label="备注"
            value={note}
            onValueChange={setNote}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          {error && <p className="text-xs text-rose-400">{error}</p>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>取消</Button>
          <Button size="sm" color="primary" isLoading={saving} onPress={submit}>保存</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
