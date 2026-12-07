import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  Tab,
  Tabs,
} from '@heroui/react';
import { api } from '../api/client';
import type { DevicePort } from '../types';
import type {
  NetworkLinkStatus,
  NetworkTopologyNode,
} from '../types/networkTopology';

const CABLE_OPTIONS = [
  { key: 'cat6', label: 'Cat6 网线' },
  { key: 'cat6a', label: 'Cat6a 网线' },
  { key: 'om3', label: 'OM3 光纤' },
  { key: 'om4', label: 'OM4 光纤' },
  { key: 'dac', label: 'DAC 直连铜缆' },
  { key: 'mpo', label: 'MPO 主干' },
  { key: 'other', label: '其他' },
];

const PLANE_OPTIONS = [
  { key: 'auto', label: '自动推导' },
  { key: 'business', label: '业务网' },
  { key: 'mgmt', label: '管理网' },
  { key: 'bmc', label: 'BMC 带外' },
  { key: 'storage', label: '存储网' },
  { key: 'uplink', label: '上联' },
];

function formatSpeed(mbps?: number): string {
  if (!mbps || mbps <= 0) return '—';
  return mbps >= 1000 ? `${Math.round(mbps / 1000)}G` : `${mbps}M`;
}

interface Props {
  isOpen: boolean;
  nodes: NetworkTopologyNode[];
  initialSourceNodeKey?: string | null;
  onClose: () => void;
  onCreated: (summary: string) => void;
}

export function NetworkTopoLinkCreateModal({
  isOpen,
  nodes,
  initialSourceNodeKey,
  onClose,
  onCreated,
}: Props) {
  const deviceNodes = useMemo(
    () =>
      nodes
        .filter((n) => n.kind === 'device' && Boolean(n.device_id))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    [nodes],
  );

  const externalNames = useMemo(
    () =>
      Array.from(
        new Set(nodes.filter((n) => n.kind === 'external').map((n) => n.name)),
      ),
    [nodes],
  );

  const [sourceDeviceId, setSourceDeviceId] = useState<string>('');
  const [sourcePorts, setSourcePorts] = useState<DevicePort[]>([]);
  const [sourcePortId, setSourcePortId] = useState<string>('');

  const [targetMode, setTargetMode] = useState<'internal' | 'external'>('internal');
  const [targetDeviceId, setTargetDeviceId] = useState<string>('');
  const [targetPorts, setTargetPorts] = useState<DevicePort[]>([]);
  const [targetPortId, setTargetPortId] = useState<string>('');
  const [externalText, setExternalText] = useState('');

  const [cableKind, setCableKind] = useState('om4');
  const [cableLabel, setCableLabel] = useState('');
  const [lengthM, setLengthM] = useState('');
  const [status, setStatus] = useState<NetworkLinkStatus>('up');
  const [networkPlane, setNetworkPlane] = useState('auto');
  const [vlan, setVlan] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setCableKind('om4');
    setCableLabel('');
    setLengthM('');
    setStatus('up');
    setNetworkPlane('auto');
    setVlan('');
    setNote('');
    setTargetMode('internal');
    setTargetDeviceId('');
    setTargetPorts([]);
    setTargetPortId('');
    setExternalText('');

    const initNode = initialSourceNodeKey
      ? deviceNodes.find((n) => n.key === initialSourceNodeKey)
      : undefined;
    const initId = initNode?.device_id ? String(initNode.device_id) : '';
    setSourceDeviceId(initId);
    setSourcePorts([]);
    setSourcePortId('');
  }, [isOpen, initialSourceNodeKey, deviceNodes]);

  // 加载本端端口
  useEffect(() => {
    if (!isOpen || !sourceDeviceId) {
      setSourcePorts([]);
      setSourcePortId('');
      return;
    }
    let cancelled = false;
    api
      .listPorts(Number(sourceDeviceId))
      .then((ports) => {
        if (cancelled) return;
        setSourcePorts(ports || []);
        const firstFree = (ports || []).find((p) => !p.link);
        setSourcePortId(firstFree ? String(firstFree.id) : '');
      })
      .catch(() => {
        if (!cancelled) setSourcePorts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, sourceDeviceId]);

  // 加载对端端口
  useEffect(() => {
    if (!isOpen || targetMode !== 'internal' || !targetDeviceId) {
      setTargetPorts([]);
      setTargetPortId('');
      return;
    }
    let cancelled = false;
    api
      .listPorts(Number(targetDeviceId))
      .then((ports) => {
        if (cancelled) return;
        setTargetPorts(ports || []);
        const firstFree = (ports || []).find(
          (p) => !p.link && String(p.id) !== sourcePortId,
        );
        setTargetPortId(firstFree ? String(firstFree.id) : '');
      })
      .catch(() => {
        if (!cancelled) setTargetPorts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, targetMode, targetDeviceId, sourcePortId]);

  const submit = async () => {
    if (!sourcePortId) {
      setError('请选择本端空闲端口');
      return;
    }
    if (targetMode === 'internal') {
      if (!targetPortId) {
        setError('请选择对端空闲端口');
        return;
      }
      if (targetPortId === sourcePortId) {
        setError('不能将同一端口连接到自己');
        return;
      }
    } else if (!externalText.trim()) {
      setError('请填写外部端点名称');
      return;
    }

    const parsedLen = lengthM.trim() ? Number(lengthM.trim()) : null;
    if (parsedLen !== null && (Number.isNaN(parsedLen) || parsedLen < 0)) {
      setError('线缆长度必须为非负数字');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await api.createLink({
        a_port_id: Number(sourcePortId),
        b_port_id: targetMode === 'internal' ? Number(targetPortId) : null,
        b_external: targetMode === 'external' ? externalText.trim() : '',
        cable_kind: cableKind,
        cable_label: cableLabel.trim(),
        length_m: parsedLen,
        status,
        network_plane: networkPlane === 'auto' ? '' : networkPlane,
        vlan: vlan.trim(),
        note: note.trim(),
      });
      const srcName =
        deviceNodes.find((n) => String(n.device_id) === sourceDeviceId)?.name || '设备';
      onCreated(`已新建拓扑连线：${srcName}`);
      onClose();
    } catch (err: any) {
      setError(err?.message || '建链失败');
    } finally {
      setSaving(false);
    }
  };

  const freeSourcePorts = sourcePorts.filter((p) => !p.link);
  const freeTargetPorts = targetPorts.filter(
    (p) => !p.link && String(p.id) !== sourcePortId,
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" placement="center">
      <ModalContent
        data-testid="topo-link-create-modal"
        className="bg-slate-900 border border-slate-700 text-slate-100"
      >
        <ModalHeader className="text-sm font-semibold">新建网络拓扑连线</ModalHeader>
        <ModalBody className="gap-3">
          {/* 本端 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
            <div className="text-xs font-semibold text-sky-300">本端 (A)</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Select
                disableAnimation
                size="sm"
                label="选择本端设备"
                placeholder="请选择设备"
                selectedKeys={sourceDeviceId ? [sourceDeviceId] : []}
                onChange={(e) => setSourceDeviceId(e.target.value)}
                classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
              >
                {deviceNodes.map((d) => (
                  <SelectItem key={String(d.device_id)} textValue={d.name}>
                    {d.name} {d.rack_code ? `(${d.rack_code})` : ''}
                  </SelectItem>
                ))}
              </Select>
              <Select
                disableAnimation
                size="sm"
                label={`选择本端端口 (空闲 ${freeSourcePorts.length})`}
                placeholder={sourceDeviceId ? '请选择空闲端口' : '请先选择设备'}
                isDisabled={!sourceDeviceId}
                selectedKeys={sourcePortId ? [sourcePortId] : []}
                onChange={(e) => setSourcePortId(e.target.value)}
                classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
              >
                {freeSourcePorts.map((p) => (
                  <SelectItem key={String(p.id)} textValue={p.name}>
                    {p.name} · {formatSpeed(p.speed_mbps)} ({p.kind})
                  </SelectItem>
                ))}
              </Select>
            </div>
          </div>

          {/* 对端 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-300">对端 (B)</span>
              <Tabs
                size="sm"
                selectedKey={targetMode}
                onSelectionChange={(k) => setTargetMode(k as 'internal' | 'external')}
                classNames={{
                  tabList: 'bg-slate-800 border border-slate-700 h-7 p-0.5',
                  tab: 'h-6 text-[11px] px-2.5',
                  cursor: 'bg-sky-600',
                }}
              >
                <Tab key="internal" title="库内设备端口" />
                <Tab key="external" title="外部端点" />
              </Tabs>
            </div>

            {targetMode === 'internal' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Select
                  disableAnimation
                  size="sm"
                  label="选择对端设备"
                  placeholder="请选择设备"
                  selectedKeys={targetDeviceId ? [targetDeviceId] : []}
                  onChange={(e) => setTargetDeviceId(e.target.value)}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {deviceNodes.map((d) => (
                    <SelectItem key={String(d.device_id)} textValue={d.name}>
                      {d.name} {d.rack_code ? `(${d.rack_code})` : ''}
                    </SelectItem>
                  ))}
                </Select>
                <Select
                  disableAnimation
                  size="sm"
                  label={`选择对端端口 (空闲 ${freeTargetPorts.length})`}
                  placeholder={targetDeviceId ? '请选择空闲端口' : '请先选择设备'}
                  isDisabled={!targetDeviceId}
                  selectedKeys={targetPortId ? [targetPortId] : []}
                  onChange={(e) => setTargetPortId(e.target.value)}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {freeTargetPorts.map((p) => (
                    <SelectItem key={String(p.id)} textValue={p.name}>
                      {p.name} · {formatSpeed(p.speed_mbps)} ({p.kind})
                    </SelectItem>
                  ))}
                </Select>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Input
                  size="sm"
                  label="外部端点名称"
                  placeholder="如：核心路由器 Core-GW (10.0.0.1)"
                  value={externalText}
                  onValueChange={setExternalText}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />
                {externalNames.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-slate-500">已有外部端点:</span>
                    {externalNames.map((ext) => (
                      <Chip
                        key={ext}
                        size="sm"
                        variant="flat"
                        className="h-5 text-[10px] bg-slate-800 text-sky-300 cursor-pointer hover:bg-slate-700"
                        onClick={() => setExternalText(ext)}
                      >
                        {ext}
                      </Chip>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 线缆与网络属性 */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <Select
              disableAnimation
              size="sm"
              label="线缆类型"
              selectedKeys={[cableKind]}
              onChange={(e) => setCableKind(e.target.value || 'other')}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {CABLE_OPTIONS.map((opt) => (
                <SelectItem key={opt.key}>{opt.label}</SelectItem>
              ))}
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="链路状态"
              selectedKeys={[status]}
              onChange={(e) => setStatus((e.target.value as NetworkLinkStatus) || 'up')}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              <SelectItem key="up">正常 (up)</SelectItem>
              <SelectItem key="reserved">预留 (reserved)</SelectItem>
              <SelectItem key="fault">故障 (fault)</SelectItem>
            </Select>
            <Select
              disableAnimation
              size="sm"
              label="网络平面"
              selectedKeys={[networkPlane]}
              onChange={(e) => setNetworkPlane(e.target.value || 'auto')}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              {PLANE_OPTIONS.map((opt) => (
                <SelectItem key={opt.key}>{opt.label}</SelectItem>
              ))}
            </Select>
            <Input
              size="sm"
              label="线缆标签"
              placeholder="如 C-01"
              value={cableLabel}
              onValueChange={setCableLabel}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              size="sm"
              label="VLAN"
              placeholder="如 100 / Trunk"
              value={vlan}
              onValueChange={setVlan}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              size="sm"
              type="number"
              label="线长 (米)"
              placeholder="如 3"
              value={lengthM}
              onValueChange={setLengthM}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>

          <Input
            size="sm"
            label="备注"
            placeholder="链路说明"
            value={note}
            onValueChange={setNote}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />

          {error && <div className="text-xs text-red-400">{error}</div>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>
            取消
          </Button>
          <Button
            size="sm"
            color="primary"
            data-testid="topo-link-create-submit"
            isLoading={saving}
            onPress={submit}
          >
            确认建链
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
