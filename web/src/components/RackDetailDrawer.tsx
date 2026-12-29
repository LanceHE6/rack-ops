import { useCallback, useState, useEffect, useRef, type PointerEvent as RPointerEvent } from 'react';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerBody,
  Button,
  Chip,
  Tooltip,
  Tabs,
  Tab,
} from '@heroui/react';
import {
  Server,
  EthernetPort,
  Database,
  Plus,
  Terminal,
  Cpu,
  Trash2,
  Edit,
  ExternalLink,
  RefreshCw,
  Box,
  Layers,
  GripVertical,
  X,
  User,
  HardDrive,
  ChevronLeft,
  ChevronRight,
  ArrowRightLeft,
  ArrowLeft,
  Zap,
  PackageMinus,
} from 'lucide-react';
import {
  Rack,
  Device,
  Role,
  User as AuthUser,
  DeviceTelemetry,
  TempReading,
  DiskDetail,
  PowerSupplyDetail,
  UnmountDeviceResult,
} from '../types';
import { hasPermission } from '../utils/permissions';
import {
  formatPowerWatts,
  getEffectivePower,
  formatPowerSourceLabel,
  formatPowerHealthLabel,
  formatPowerStateLabel,
} from '../utils/power';
import { api } from '../api/client';
import { DeviceModal } from './DeviceModal';
import { DeviceMoveModal } from './DeviceMoveModal';
import { DeviceUnmountModal } from './DeviceUnmountModal';
import { WebTerminalModal } from './WebTerminalModal';
import { Rack3DView } from './Rack3DView';
import { PlacementModal } from './PlacementModal';
import { RackEditModal } from './RackEditModal';
import { PortsPanel } from './PortsPanel';
import { EnvironmentInfoPanel } from './EnvironmentInfoPanel';
import { ConfirmDialog } from './ConfirmDialog';
import { UndoToast, ToastState } from './UndoToast';

export type DrawerTourAction =
  | 'open-placement'
  | 'open-device-basic'
  | 'open-device-network'
  | 'close-submodals-if-clean'
  | 'select-first-device';

export interface DrawerTourCommand {
  action: DrawerTourAction;
  nonce: number;
}

function findFirstFreeStartU(r: Rack | null, height = 1): number {
  const totalU = r?.total_u || 42;
  const devs = r?.devices || [];
  for (let u = 1; u <= totalU - height + 1; u++) {
    const end = u + height - 1;
    const conflict = devs.some((d) => u <= d.start_u + d.u_height - 1 && end >= d.start_u);
    if (!conflict) return u;
  }
  return 1;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  rackId: number;
  userRole: Role;
  currentUser?: AuthUser | null;
  highlightDeviceId?: number | null;
  highlightPortId?: number | null;
  onSelectDeviceId?: (id: number | null) => void;
  /** 从网口对端跳转到 3D 视图定位设备 */
  onJumpToPeer?: (deviceId: number, rackId?: number, linkId?: number) => void;
  rowRacks?: Rack[];
  onSelectRack?: (rack: Rack) => void;
  onDeviceChange: () => void;
  onToast?: (message: string) => void;
  /** 若由其他页面跳转打开抽屉，传入返回提示文案（关闭时自动返回来源页） */
  returnLabel?: string;
  /** 操作向导激活期间禁用点击遮罩/Esc 误关抽屉 */
  tourActive?: boolean;
  /** 抽屉内有打开的子弹窗或远程终端时通知父级避免导览收尾误关 */
  onBusyChange?: (busy: boolean) => void;
  /** 抽屉内部导览联动指令（打开选 U 位 / 设备信息表单 / 选中首台设备等） */
  drawerTourCmd?: DrawerTourCommand | null;
  onDrawerTourCmdHandled?: () => void;
}

export function RackDetailDrawer({
  isOpen,
  onClose,
  rackId,
  userRole,
  currentUser,
  highlightDeviceId,
  highlightPortId,
  onSelectDeviceId,
  onJumpToPeer,
  rowRacks,
  onSelectRack,
  onDeviceChange,
  onToast,
  returnLabel,
  tourActive = false,
  onBusyChange,
  drawerTourCmd = null,
  onDrawerTourCmdHandled,
}: Props) {
  const [rack, setRack] = useState<Rack | null>(null);
  const [loading, setLoading] = useState(false);
  const [rackLoaded, setRackLoaded] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);
  // 焦点设备：进入抽屉时取外部高亮，之后跟随用户在抽屉内点选的设备
  const [focusDeviceId, setFocusDeviceId] = useState<number | null>(null);

  const selectDevice = (dev: Device | null) => {
    setSelectedDevice(dev);
    setFocusDeviceId(dev?.id ?? null);
    onSelectDeviceId?.(dev?.id ?? null);
  };
  const [rackView, setRackView] = useState<'2d' | '3d'>('2d');

  // 弹窗状态
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [deviceModalStartU, setDeviceModalStartU] = useState<number>(1);
  const [deviceModalUHeight, setDeviceModalUHeight] = useState<number>(1);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [placementOpen, setPlacementOpen] = useState(false);
  const [rackEditOpen, setRackEditOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Device | null>(null);
  const [moveTarget, setMoveTarget] = useState<Device | null>(null);
  const [unmountTarget, setUnmountTarget] = useState<Device | null>(null);
  const [actionError, setActionError] = useState('');
  const [localToast, setLocalToast] = useState<ToastState | null>(null);
  const [placementStartU, setPlacementStartU] = useState<number>(1);

  const [termOpen, setTermOpen] = useState(false);
  const [termDevice, setTermDevice] = useState<{
    id: number;
    name: string;
    ip: string;
    protocol: string;
    target?: 'sp1' | 'sp2';
  } | null>(null);

  const [deviceModalDirty, setDeviceModalDirty] = useState(false);
  const deviceModalDirtyRef = useRef(false);
  const handleDeviceModalDirtyChange = useCallback((dirty: boolean) => {
    deviceModalDirtyRef.current = dirty;
    setDeviceModalDirty(dirty);
  }, []);
  const [deviceTourTabReq, setDeviceTourTabReq] = useState<{ tab: 'basic' | 'network'; nonce: number } | null>(null);
  const deviceTabSeqRef = useRef(0);
  const handleDeviceTourTabReqHandled = useCallback(() => setDeviceTourTabReq(null), []);

  useEffect(() => {
    if (!tourActive) {
      setDeviceTourTabReq(null);
    }
  }, [tourActive]);

  const hasOpenSubDialog = Boolean(
    (deviceModalOpen && (Boolean(editingDevice) || deviceModalDirty)) ||
      rackEditOpen ||
      termOpen ||
      deleteTarget !== null ||
      moveTarget !== null ||
      unmountTarget !== null
  );

  useEffect(() => {
    onBusyChange?.(hasOpenSubDialog);
  }, [hasOpenSubDialog, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  // U 位拖动改位：拖动交互点固定在行首（U 标签）
  const [dragU, setDragU] = useState<{ id: number; delta: number; valid: boolean } | null>(null);
  const dragRef = useRef<{ id: number; startU: number; uHeight: number; y0: number } | null>(null);
  const dragMovedRef = useRef(false);
  const [moveErr, setMoveErr] = useState<string | null>(null);

  const fetchRack = async () => {
    if (!rackId) return;
    setLoading(true);
    try {
      const data = await api.getRack(rackId);
      setRack(data);
      if (highlightDeviceId && data.devices) {
        const found = data.devices.find((d) => d.id === highlightDeviceId);
        if (found) {
          setSelectedDevice(found);
          setFocusDeviceId(found.id);
        }
      } else {
        setFocusDeviceId(null);
        setSelectedDevice((cur) => (cur ? (data.devices || []).find((d) => d.id === cur.id) || null : null));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
      setRackLoaded(true);
    }
  };

  useEffect(() => {
    if (isOpen && rackId) {
      setRackLoaded(false);
      fetchRack();
    }
  }, [isOpen, rackId]);

  useEffect(() => {
    if (!isOpen || !drawerTourCmd) return;
    if (!rackLoaded || !rack || rack.id !== rackId) return;

    if (drawerTourCmd.action === 'open-placement') {
      if (deviceModalOpen && (deviceModalDirtyRef.current || editingDevice)) {
        onDrawerTourCmdHandled?.();
        return;
      }
      setDeviceModalOpen(false);
      setDeviceTourTabReq(null);
      if (!placementOpen) {
        setEditingDevice(null);
        setPlacementStartU(findFirstFreeStartU(rack, 1));
        setPlacementOpen(true);
      }
      onDrawerTourCmdHandled?.();
      return;
    }

    if (drawerTourCmd.action === 'open-device-basic' || drawerTourCmd.action === 'open-device-network') {
      setPlacementOpen(false);
      if (!deviceModalOpen) {
        setEditingDevice(null);
        setDeviceModalStartU(findFirstFreeStartU(rack, 1));
        setDeviceModalUHeight(1);
        setDeviceModalOpen(true);
      }
      setDeviceTourTabReq({
        tab: drawerTourCmd.action === 'open-device-basic' ? 'basic' : 'network',
        nonce: ++deviceTabSeqRef.current,
      });
      onDrawerTourCmdHandled?.();
      return;
    }

    if (drawerTourCmd.action === 'close-submodals-if-clean') {
      setPlacementOpen(false);
      if (!deviceModalDirtyRef.current && !editingDevice) {
        setDeviceModalOpen(false);
      }
      onDrawerTourCmdHandled?.();
      return;
    }

    if (drawerTourCmd.action === 'select-first-device') {
      setPlacementOpen(false);
      if (!deviceModalDirtyRef.current && !editingDevice) {
        setDeviceModalOpen(false);
      }
      if (!selectedDevice && rack.devices && rack.devices.length > 0) {
        selectDevice(rack.devices[0]);
      }
      onDrawerTourCmdHandled?.();
    }
  }, [
    isOpen,
    drawerTourCmd,
    rackLoaded,
    rack,
    rackId,
    placementOpen,
    deviceModalOpen,
    editingDevice,
    selectedDevice,
    onDrawerTourCmdHandled,
  ]);

  // 抽屉关闭时同步关闭内部浮层，避免遗留遮罩层阻塞页面点击
  useEffect(() => {
    if (!isOpen) {
      setPlacementOpen(false);
      setDeviceModalOpen(false);
      setDeviceTourTabReq(null);
      setRackEditOpen(false);
      setTermOpen(false);
      setMoveTarget(null);
      setUnmountTarget(null);
      setSelectedDevice(null);
      setFocusDeviceId(null);
    }
  }, [isOpen]);

  const handleDeleteDevice = async (dev: Device) => {
    setDeleteTarget(dev);
  };

  const doDeleteDevice = async () => {
    const dev = deleteTarget;
    if (!dev) return;
    setDeleteTarget(null);
    try {
      await api.deleteDevice(dev.id);
      fetchRack();
      onDeviceChange();
      if (selectedDevice?.id === dev.id) selectDevice(null);
    } catch (err: any) {
      setActionError(err.message || '删除失败');
    }
  };

  const notifyToast = (message: string) => {
    if (onToast) {
      onToast(message);
    } else {
      setLocalToast({ id: Date.now(), message });
    }
  };

  const handleCollectRefresh = async (dev: Device) => {
    try {
      await api.triggerCollect(dev.id);
      setActionError('');
      notifyToast(`已触发 ${dev.name} 的状态探测，约 10~20 秒后刷新即可看到最新结果`);
      setTimeout(fetchRack, 2500);
    } catch (err: any) {
      setActionError(err.message || '刷新触发失败');
    }
  };

  // U 位拖动：行首 U 标签即拖动交互点，松手后调用设备更新接口改位
  const U_STEP = 30;

  const uRangeFree = (devId: number, startU: number, uHeight: number) => {
    const total = rack?.total_u || 42;
    if (startU < 1 || startU + uHeight - 1 > total) return false;
    for (const d of rack?.devices || []) {
      if (d.id === devId) continue;
      if (startU <= d.start_u + d.u_height - 1 && d.start_u <= startU + uHeight - 1) return false;
    }
    return true;
  };

  const targetStartU = (startU: number, uHeight: number, dy: number) => {
    const total = rack?.total_u || 42;
    const raw = Math.round(dy / U_STEP); // 向上拖动 => U 位升高
    return Math.min(Math.max(startU - raw, 1), total - uHeight + 1);
  };

  const canTopologyWrite = currentUser ? hasPermission(currentUser, 'topology:write') : userRole === 'admin';
  const canDeviceWrite = currentUser ? hasPermission(currentUser, 'device:write') : userRole === 'admin';
  const canCablingWrite = currentUser ? hasPermission(currentUser, 'cabling:write') : userRole === 'admin';
  const canWebSSH = currentUser ? hasPermission(currentUser, 'console:webssh') : userRole === 'admin';

  const onDevDragStart = (e: RPointerEvent, dev: Device) => {
    if (!canDeviceWrite) return;
    e.stopPropagation();
    dragMovedRef.current = false;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* 部分环境不支持指针捕获，忽略即可 */
    }
    dragRef.current = { id: dev.id, startU: dev.start_u, uHeight: dev.u_height, y0: e.clientY };
    setMoveErr(null);
    setDragU({ id: dev.id, delta: 0, valid: true });
  };

  const onDevDragMove = (e: RPointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const t = targetStartU(d.startU, d.uHeight, e.clientY - d.y0);
    const delta = t - d.startU;
    if (delta !== 0) dragMovedRef.current = true;
    setDragU({ id: d.id, delta, valid: uRangeFree(d.id, t, d.uHeight) });
  };

  const onDevDragEnd = async (e: RPointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const t = targetStartU(d.startU, d.uHeight, e.clientY - d.y0);
    setDragU(null);
    if (t === d.startU) return;
    if (!uRangeFree(d.id, t, d.uHeight)) {
      setMoveErr('目标 U 位与其他设备重叠，未做修改');
      return;
    }
    const dev = (rack?.devices || []).find((x) => x.id === d.id);
    if (!dev || !rack) return;
    try {
      await api.updateDevice(dev.id, {
        rack_id: rack.id,
        start_u: t,
        u_height: dev.u_height,
        type: dev.type,
        sub_brand: dev.sub_brand || '',
        rear_layout: dev.rear_layout || '',
        name: dev.name,
        hostname: dev.hostname || '',
        asset_tag: dev.asset_tag || '',
        vendor: dev.vendor || '',
        model: dev.model || '',
        serial_number: dev.serial_number || '',
        mgmt_ip: dev.mgmt_ip || '',
        sp_b_ip: dev.sp_b_ip || '',
        bmc_ip: dev.bmc_ip || '',
        notes: dev.notes || '',
        owner: dev.owner || '',
        estimated_power_watts: dev.estimated_power_watts ?? null,
        power_display_mode: dev.power_display_mode || 'auto',
      });
      setMoveErr(null);
      await fetchRack();
      onDeviceChange();
    } catch (err) {
      setMoveErr(err instanceof Error ? err.message : '移动失败');
    }
  };

  const renderSlotList = () => {
    if (!rack) return null;
    const totalU = rack.total_u || 42;
    const devices = rack.devices || [];

    // 建立 U 位查找表
    const uMap: { [u: number]: { device: Device; isStart: boolean } } = {};
    for (const d of devices) {
      for (let u = d.start_u; u < d.start_u + d.u_height; u++) {
        uMap[u] = { device: d, isStart: u === d.start_u };
      }
    }

    const rows = [];
    let u = totalU;
    while (u >= 1) {
      const entry = uMap[u];
      if (entry) {
        const dev = entry.device;
        const isHighlight = dev.id === (selectedDevice?.id ?? focusDeviceId);
        // 渲染连续 U 位块
        const uHeight = dev.u_height;
        const blockTopU = u;
        const blockBottomU = dev.start_u;

        const dragging = dragU?.id === dev.id;

        rows.push(
          <div
            key={`u-${blockTopU}-${blockBottomU}`}
            onClick={() => {
              if (dragMovedRef.current) {
                dragMovedRef.current = false;
                return;
              }
              selectDevice(dev);
            }}
            className={`relative flex items-center justify-between px-3 py-1.5 my-0.5 rounded cursor-pointer border transition-all ${
              isHighlight
                ? 'border-sky-400 rk-sel shadow-lg ring-1 ring-sky-400'
                : 'border-slate-700 bg-slate-800/90 hover:bg-slate-700/80'
            } ${dragging ? (dragU!.valid ? 'ring-2 ring-emerald-400' : 'ring-2 ring-red-400') : ''}`}
            style={{
              minHeight: `${Math.max(uHeight * 28, 36)}px`,
              transform: dragging ? `translateY(${-dragU!.delta * U_STEP}px)` : undefined,
              zIndex: dragging ? 30 : undefined,
              position: 'relative',
              transition: 'none',
            }}
          >
            <div className="flex items-center gap-2">
              <div
                className={`font-mono text-xs font-bold w-16 shrink-0 flex items-center justify-center gap-0.5 bg-slate-900/80 px-1 py-0.5 rounded border border-slate-700 select-none ${
                  canDeviceWrite
                    ? 'cursor-grab active:cursor-grabbing text-slate-200 hover:border-sky-500/70'
                    : 'text-slate-400'
                }`}
                title={canDeviceWrite ? '按住左侧 U 标签上下拖动，可修改设备在机柜中的 U 位' : undefined}
                onPointerDown={(e) => onDevDragStart(e, dev)}
                onPointerMove={onDevDragMove}
                onPointerUp={onDevDragEnd}
                onPointerCancel={() => {
                  dragRef.current = null;
                  setDragU(null);
                }}
              >
                {canDeviceWrite && <GripVertical className="w-3 h-3 text-slate-500" />}
                <span className={dragging ? 'text-emerald-300' : ''}>
                  {uHeight > 1 ? `U${blockBottomU}~${blockTopU}` : `U${blockTopU}`}
                </span>
              </div>
              {dragging && (
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${
                    dragU!.valid
                      ? 'text-emerald-300 border-emerald-500/50 bg-emerald-500/10'
                      : 'text-red-300 border-red-500/50 bg-red-500/10'
                  }`}
                >
                  {dragU!.valid
                    ? `→ U${dev.start_u + dragU!.delta}${uHeight > 1 ? `~U${dev.start_u + dragU!.delta + uHeight - 1}` : ''}`
                    : '位置冲突'}
                </span>
              )}
              <div className="flex items-center gap-1.5">
                {dev.type === 'server' && <Server className="w-4 h-4 text-sky-400" />}
                {dev.type === 'switch' && <EthernetPort className="w-4 h-4 text-emerald-400" />}
                {dev.type === 'storage' && <Database className="w-4 h-4" style={{ color: 'var(--rk-storage)' }} />}
                {dev.type === 'other' && <Cpu className="w-4 h-4" style={{ color: 'var(--rk-other)' }} />}
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                    {dev.name}
                    {dev.vendor && (
                      <span className="text-[10px] text-slate-400 font-normal">
                        ({dev.vendor} {dev.model})
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400 font-mono flex-wrap">
                    {dev.type === 'storage' ? (
                      <>
                        {dev.mgmt_ip && <span>SP-1: {dev.mgmt_ip}</span>}
                        {dev.sp_b_ip && <span>SP-2: {dev.sp_b_ip}</span>}
                      </>
                    ) : (
                      <>
                        {dev.mgmt_ip && <span>IP: {dev.mgmt_ip}</span>}
                        {dev.bmc_ip && <span>BMC: {dev.bmc_ip}</span>}
                      </>
                    )}
                  </div>
                  {dev.tags && dev.tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                      {dev.tags.map((t) => (
                        <span
                          key={t.id}
                          className="px-1.5 py-[1px] rounded text-[9px] leading-4 font-medium"
                          style={{
                            background: `${t.color}22`,
                            color: t.color,
                            border: `1px solid ${t.color}66`,
                          }}
                        >
                          {t.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {dev.owner && (
                <span
                  className="flex items-center gap-1 text-[10px] text-slate-300 bg-slate-900/80 border border-slate-700 rounded px-1.5 py-0.5 shrink-0"
                  title={`使用人：${dev.owner}`}
                >
                  <User className="w-3 h-3 text-sky-400" />
                  {dev.owner}
                </span>
              )}
              {dev.telemetry && (() => {
                const temps = dev.telemetry.temps || [];
                const normName = (s: string) => s.toLowerCase().replace(/[_-]/g, ' ').trim();

                // 排除子部件（M.2 / PSU / PCIe 等）的进风口传感器，精准取机箱前进风口温度
                const inletCandidates = temps.filter(
                  (item) => item.group === 'inlet' && Number.isFinite(item.value),
                );
                const chassisInlets = inletCandidates.filter((item) => {
                  const n = normName(item.name);
                  return !/(m\.?2|nvme|ps\d|psu|power|pcie|riser|nic|hdd|ssd|drive)/.test(n);
                });
                const inletTemp =
                  chassisInlets.length > 0
                    ? Math.min(...chassisInlets.map((i) => i.value))
                    : inletCandidates.length > 0
                      ? Math.min(...inletCandidates.map((i) => i.value))
                      : (dev.telemetry.inlet_temp_c ?? null);

                // 精准取机箱出风口温度（排除电源出风）
                const exhaustCandidates = temps.filter(
                  (item) => item.group === 'exhaust' && Number.isFinite(item.value),
                );
                const chassisExhausts = exhaustCandidates.filter((item) => {
                  const n = normName(item.name);
                  return !/(ps\d|psu|power)/.test(n);
                });
                const exhaustTemp =
                  chassisExhausts.length > 0
                    ? Math.max(...chassisExhausts.map((i) => i.value))
                    : exhaustCandidates.length > 0
                      ? Math.max(...exhaustCandidates.map((i) => i.value))
                      : null;

                // 精准取 CPU 核心温度（优先排除 VR 供电、DTS 余量、内存 DIMM）
                const cpuCandidates = temps.filter(
                  (item) => item.group === 'cpu' && Number.isFinite(item.value),
                );
                const coreCpus = cpuCandidates.filter((item) => {
                  const n = normName(item.name);
                  return !/(vr|dts|dimm|mem|vddq)/.test(n);
                });
                const cpuTemp =
                  coreCpus.length > 0
                    ? Math.max(...coreCpus.map((i) => i.value))
                    : cpuCandidates.length > 0
                      ? Math.max(...cpuCandidates.map((i) => i.value))
                      : null;

                const hasSpecificTemp = cpuTemp !== null || inletTemp !== null || exhaustTemp !== null;

                const tempTextStyle = (val: number, warnAt: number, critAt: number) => {
                  if (val >= critAt) {
                    return 'text-red-400 font-semibold';
                  }
                  if (val >= warnAt) {
                    return 'text-amber-400 font-semibold';
                  }
                  return 'text-slate-400';
                };

                return (
                  <>
                    <Chip
                      size="sm"
                      variant="flat"
                      color={
                        dev.telemetry.online_status === 'online'
                          ? 'success'
                          : dev.telemetry.online_status === 'offline'
                          ? 'danger'
                          : 'default'
                      }
                      className="text-[10px] h-5"
                    >
                      {dev.telemetry.online_status === 'online' ? '在线' : '离线/未知'}
                    </Chip>
                    {dev.type === 'server' && dev.telemetry.mcloud_version && (
                      <span
                        title={`MCloud 版本：${dev.telemetry.mcloud_version}`}
                        className="text-[10px] font-mono shrink-0 text-slate-400"
                      >
                        {dev.telemetry.mcloud_version.includes('_')
                          ? dev.telemetry.mcloud_version
                          : `MCloud ${dev.telemetry.mcloud_version}`}
                      </span>
                    )}
                    {cpuTemp !== null && (
                      <span
                        title={`CPU 最高温度：${Math.round(cpuTemp)}°C`}
                        className={`text-[10px] font-mono shrink-0 ${tempTextStyle(cpuTemp, 65, 78)}`}
                      >
                        CPU {Math.round(cpuTemp)}°C
                      </span>
                    )}
                    {inletTemp !== null && (
                      <span
                        title={`进风口温度：${Math.round(inletTemp)}°C`}
                        className={`text-[10px] font-mono shrink-0 ${tempTextStyle(inletTemp, 30, 36)}`}
                      >
                        进风 {Math.round(inletTemp)}°C
                      </span>
                    )}
                    {exhaustTemp !== null && (
                      <span
                        title={`出风口温度：${Math.round(exhaustTemp)}°C`}
                        className={`text-[10px] font-mono shrink-0 ${tempTextStyle(exhaustTemp, 50, 60)}`}
                      >
                        出风 {Math.round(exhaustTemp)}°C
                      </span>
                    )}
                    {!hasSpecificTemp && dev.telemetry.max_temp_c != null && (
                      <span
                        className={`text-[10px] font-mono shrink-0 ${tempTextStyle(dev.telemetry.max_temp_c, 60, 70)}`}
                      >
                        {Math.round(dev.telemetry.max_temp_c)}°C
                      </span>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        );

        u = blockBottomU - 1;
      } else {
        // 空位槽
        const slotU = u;
        rows.push(
          <div
            key={`empty-${slotU}`}
            className="rk-rack-slot-bg flex items-center justify-between px-3 py-1 my-0.5 rounded border border-dashed border-[var(--border-subtle)] bg-[var(--bg-slot)] hover:bg-slate-850 group transition-colors"
          >
            <span className="font-mono text-xs text-[var(--text-muted)] w-12 text-center">
              U{slotU}
            </span>
            <span className="text-xs text-[var(--text-muted)] italic">空闲槽位</span>
            {canDeviceWrite ? (
              <Button
                size="sm"
                variant="light"
                isIconOnly
                className="opacity-0 group-hover:opacity-100 text-sky-400 hover:bg-sky-500/20 h-6 w-6 min-w-6"
                onPress={() => {
                  setEditingDevice(null);
                  setPlacementStartU(slotU);
                  setPlacementOpen(true);
                }}
              >
                <Plus className="w-3.5 h-3.5" />
              </Button>
            ) : (
              <span className="w-6" />
            )}
          </div>
        );
        u--;
      }
    }
    if (moveErr) {
      rows.unshift(
        <div
          key="move-err"
          className="mb-2 px-3 py-1.5 rounded border border-red-500/50 bg-red-500/10 text-[11px] text-red-300"
        >
          {moveErr}
        </div>
      );
    }
    return rows;
  };

  return (
    <>
      <Drawer
        isOpen={isOpen}
        onClose={onClose}
        size="4xl"
        hideCloseButton
        isDismissable={!tourActive}
        isKeyboardDismissDisabled={tourActive}
        classNames={{
          base: 'bg-slate-950 border-l border-slate-800 text-slate-100 max-w-full',
          header: 'border-b border-slate-800 bg-slate-900/60',
          body: 'p-0',
        }}
      >
        <DrawerContent>
          <DrawerHeader className="flex justify-between items-center py-3 pl-5 pr-4">
            <div className="flex items-center gap-3">
              <span className="text-lg font-bold text-sky-400 font-mono">
                {rack?.code}
              </span>
              <span className="text-sm font-semibold text-slate-200">
                {rack?.name}
              </span>
              {(() => {
                const siblings = [...(rowRacks || [])].sort(
                  (a, b) => a.rel_x - b.rel_x || a.rel_y - b.rel_y || a.col_index - b.col_index || a.id - b.id
                );
                if (siblings.length <= 1) return null;
                const curIdx = siblings.findIndex((r) => r.id === rackId);
                const prevRack = curIdx > 0 ? siblings[curIdx - 1] : null;
                const nextRack = curIdx >= 0 && curIdx < siblings.length - 1 ? siblings[curIdx + 1] : null;
                return (
                  <div className="flex items-center gap-1 ml-1">
                    <Button
                      size="sm"
                      variant="bordered"
                      className="text-xs border-slate-700 text-slate-300 h-7 px-2 min-w-0"
                      isDisabled={!prevRack}
                      startContent={<ChevronLeft className="w-3.5 h-3.5" />}
                      onPress={() => prevRack && onSelectRack?.(prevRack)}
                    >
                      上一个机柜
                    </Button>
                    <Button
                      size="sm"
                      variant="bordered"
                      className="text-xs border-slate-700 text-slate-300 h-7 px-2 min-w-0"
                      isDisabled={!nextRack}
                      endContent={<ChevronRight className="w-3.5 h-3.5" />}
                      onPress={() => nextRack && onSelectRack?.(nextRack)}
                    >
                      下一个机柜
                    </Button>
                  </div>
                );
              })()}
            </div>
            <div className="flex items-center gap-2">
              {returnLabel && (
                <Button
                  size="sm"
                  variant="flat"
                  color="primary"
                  className="text-xs h-7 px-2.5"
                  startContent={<ArrowLeft className="w-3.5 h-3.5" />}
                  onPress={onClose}
                >
                  {returnLabel}
                </Button>
              )}
              {canTopologyWrite && (
                <Button
                  size="sm"
                  variant="bordered"
                  data-tour="rack-edit-btn"
                  className="text-xs border-slate-700 text-slate-300"
                  startContent={<Edit className="w-3.5 h-3.5" />}
                  onPress={() => setRackEditOpen(true)}
                >
                  编辑机柜
                </Button>
              )}
              {canDeviceWrite && (
                <Button
                  size="sm"
                  color="primary"
                  data-tour="rack-add-device"
                  startContent={<Plus className="w-4 h-4" />}
                  onPress={() => {
                    setEditingDevice(null);
                    setPlacementStartU(1);
                    setPlacementOpen(true);
                  }}
                >
                  添加设备
                </Button>
              )}
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={returnLabel ? `关闭并${returnLabel}` : '关闭'}
                title={returnLabel ? `关闭并${returnLabel}` : '关闭'}
                className="text-slate-400 hover:text-slate-100 min-w-8 w-8 h-8"
                onPress={onClose}
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          </DrawerHeader>

          <DrawerBody className="flex flex-row h-full overflow-hidden">
            {/* 左侧：U 位标尺视图 / 机柜 3D 透视 */}
            <div className="w-7/12 border-r border-slate-800 p-4 overflow-y-auto">
              <div className="flex justify-between items-center mb-3">
                <div data-tour="rack-view-tabs" className="inline-flex">
                  <Tabs
                    size="sm"
                    selectedKey={rackView}
                    onSelectionChange={(k) => setRackView(k as '2d' | '3d')}
                    color="primary"
                    variant="solid"
                    classNames={{
                      tabList: 'bg-slate-800 border border-slate-700',
                      cursor: 'bg-sky-600',
                      tabContent: 'group-data-[selected=true]:text-white',
                    }}
                  >
                    <Tab
                      key="2d"
                      title={
                        <div className="flex items-center gap-1 px-1">
                          <Layers className="w-3 h-3" />
                          <span className="text-xs">U位视图</span>
                        </div>
                      }
                    />
                    <Tab
                      key="3d"
                      title={
                        <div className="flex items-center gap-1 px-1">
                          <Box className="w-3 h-3" />
                          <span className="text-xs">3D视图</span>
                        </div>
                      }
                    />
                  </Tabs>
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-500 font-mono">
                  <span
                    className={`inline-flex items-center gap-1 ${
                      rack?.power_device_count && rack.power_device_count > 0
                        ? 'text-sky-300'
                        : 'text-slate-500'
                    }`}
                    title={
                      rack?.power_device_count && rack.power_device_count > 0
                        ? `已统计 ${rack.power_device_count} 台设备功耗`
                        : '暂无功耗数据'
                    }
                  >
                    <Zap className="w-3 h-3 shrink-0" />
                    {formatPowerWatts(rack?.total_power_watts)}
                  </span>
                  <span>
                    已占用: {rack?.used_u || 0} / {rack?.total_u || 42} U
                  </span>
                </div>
              </div>
              {rackView === '3d' && rack ? (
                <Rack3DView
                  rack={rack}
                  selectedDeviceId={selectedDevice?.id ?? focusDeviceId ?? null}
                  onSelectDevice={(d) => selectDevice(d)}
                />
              ) : (
                <div className="space-y-0.5">{renderSlotList()}</div>
              )}
            </div>

            {/* 右侧：选中设备详情与控制台面板 */}
            <div data-tour="rack-device-detail" className="w-5/12 p-4 overflow-y-auto bg-slate-900/30">
              {selectedDevice ? (
                <div className="space-y-4">
                  <div className="flex justify-between items-start border-b border-slate-800 pb-3">
                    <div>
                      <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                        {selectedDevice.name}
                      </h3>
                      <p className="text-xs text-slate-400 font-mono mt-0.5">
                        {selectedDevice.vendor} {selectedDevice.model}
                      </p>
                    </div>
                    {canDeviceWrite && (
                      <div className="flex items-center gap-1">
                        <Tooltip content="迁移机柜 / 调 U 位">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            className="text-sky-400"
                            onPress={() => setMoveTarget(selectedDevice)}
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="下架">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            aria-label="下架"
                            className="text-amber-400"
                            onPress={() =>
                              setUnmountTarget({
                                ...selectedDevice,
                                rack_code: selectedDevice.rack_code || rack?.code,
                              })
                            }
                          >
                            <PackageMinus className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="编辑设备">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            className="text-slate-300"
                            onPress={() => {
                              setEditingDevice(selectedDevice);
                              setDeviceModalOpen(true);
                            }}
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="删除设备">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            className="text-red-400"
                            onPress={() => handleDeleteDevice(selectedDevice)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                      </div>
                    )}
                  </div>

                  {/* 1. 在线探测（状态徽标与快捷刷新） */}
                  <div className="flex items-center justify-between py-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          selectedDevice.telemetry?.online_status === 'online'
                            ? 'bg-emerald-400'
                            : 'bg-red-400'
                        }`}
                      />
                      <span className="text-xs font-medium">
                        {selectedDevice.telemetry?.online_status === 'online' ? '正常在线' : '离线 / 未响应'}
                      </span>
                    </div>
                    {canDeviceWrite && (
                      <Button
                        size="sm"
                        variant="light"
                        className="text-xs text-sky-400 h-6 px-2"
                        startContent={<RefreshCw className="w-3 h-3" />}
                        onPress={() => handleCollectRefresh(selectedDevice)}
                      >
                        立即探测
                      </Button>
                    )}
                  </div>

                  {/* 2. 硬件状态 */}
                  <div className="space-y-2 text-xs border-t border-slate-800 pt-3">
                    <span className="font-semibold text-slate-400 block text-[11px] uppercase tracking-wider">
                      硬件状态
                    </span>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                      <div>
                        <span className="text-[10px] text-slate-500 block">CPU 规格</span>
                        <span className="text-xs text-slate-200 truncate block mt-0.5" title={selectedDevice.telemetry?.cpu_model}>
                          {selectedDevice.telemetry?.cpu_count ? `${selectedDevice.telemetry.cpu_count} × ` : ''}
                          {selectedDevice.telemetry?.cpu_model || '--'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-500 block">总内存</span>
                        <span className="font-mono text-xs font-semibold text-slate-200 block mt-0.5">
                          {selectedDevice.telemetry?.memory_gb ? `${selectedDevice.telemetry.memory_gb} GB` : '--'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 温度传感器分组显示 */}
                  <TemperaturePanel telemetry={selectedDevice.telemetry} />

                  {/* 功耗与电源 */}
                  <PowerPanel device={selectedDevice} />

                  {/* 3. 环境信息（服务器设备，位于网口组上方） */}
                  {selectedDevice.type === 'server' && (
                    <EnvironmentInfoPanel
                      deviceId={selectedDevice.id}
                      onProbed={(env) => {
                        if (env.probe_note) return;
                        const ver = env.mcloud_version && env.mcloud_version !== 'N/A' ? env.mcloud_version : '';
                        setRack((prev) => {
                          if (!prev?.devices) return prev;
                          return {
                            ...prev,
                            devices: prev.devices.map((d) =>
                              d.id === env.device_id && d.telemetry
                                ? { ...d, telemetry: { ...d.telemetry, mcloud_version: ver } }
                                : d
                            ),
                          };
                        });
                      }}
                    />
                  )}

                  {/* 4. 网口与接线 */}
                  <PortsPanel
                    deviceId={selectedDevice.id}
                    deviceName={selectedDevice.name}
                    device={selectedDevice}
                    role={userRole}
                    canWrite={canCablingWrite}
                    initialPortId={highlightPortId}
                    onChanged={() => {
                      fetchRack();
                      onDeviceChange();
                    }}
                    onJumpToPeer={onJumpToPeer}
                  />

                  {/* 5. 物理磁盘明细 */}
                  <DiskPanel telemetry={selectedDevice.telemetry} />

                  {/* 控制台操作入口 */}
                  <div data-tour="rack-device-ops" className="space-y-2 border-t border-slate-800 pt-3">
                    <span className="font-semibold text-slate-400 block text-[11px] uppercase tracking-wider">
                      远程交互控制台
                    </span>
                    <div className="grid grid-cols-1 gap-2">
                      {onJumpToPeer && (
                        <Button
                          size="sm"
                          variant="flat"
                          color="secondary"
                          className="justify-start text-xs"
                          startContent={<Box className="w-3.5 h-3.5" />}
                          onPress={() => onJumpToPeer(selectedDevice.id, rack?.id)}
                        >
                          在 3D 视图下查看
                        </Button>
                      )}

                      {(selectedDevice.type === 'storage'
                        ? ([
                            selectedDevice.mgmt_ip
                              ? { ip: selectedDevice.mgmt_ip, label: 'SP-1', target: 'sp1' as const }
                              : null,
                            selectedDevice.sp_b_ip
                              ? { ip: selectedDevice.sp_b_ip, label: 'SP-2', target: 'sp2' as const }
                              : null,
                          ].filter(Boolean) as { ip: string; label: string; target: 'sp1' | 'sp2' }[])
                        : selectedDevice.mgmt_ip
                        ? [{ ip: selectedDevice.mgmt_ip, label: '', target: 'sp1' as const }]
                        : []
                      ).map((sp) => {
                        const protoText =
                          selectedDevice.credential?.terminal_protocol === 'telnet' ? 'Telnet' : 'WebSSH';
                        return (
                          <div key={sp.target} className="flex flex-col gap-1.5">
                            <Button
                              size="sm"
                              variant="flat"
                              color="primary"
                              className="justify-start text-xs"
                              startContent={<Terminal className="w-3.5 h-3.5" />}
                              isDisabled={!canWebSSH}
                              onPress={() => {
                                setTermDevice({
                                  id: selectedDevice.id,
                                  name: sp.label ? `${selectedDevice.name} (${sp.label})` : selectedDevice.name,
                                  ip: sp.ip,
                                  protocol: selectedDevice.credential?.terminal_protocol || 'ssh',
                                  target: sp.target,
                                });
                                setTermOpen(true);
                              }}
                            >
                              {sp.label ? `打开 ${sp.label} ${protoText} 终端` : `打开 ${protoText} 终端`} ({sp.ip})
                            </Button>
                            {selectedDevice.type === 'storage' && (
                              <Button
                                size="sm"
                                variant="bordered"
                                className="justify-start text-xs border-slate-700 text-slate-200"
                                startContent={<ExternalLink className="w-3.5 h-3.5" />}
                                onPress={() =>
                                  window.open(`https://${sp.ip}`, '_blank', 'noopener,noreferrer')
                                }
                              >
                                打开 {sp.label} Web 管理台 ({sp.ip})
                              </Button>
                            )}
                          </div>
                        );
                      })}

                      {selectedDevice.bmc_ip && (
                        <Button
                          size="sm"
                          variant="bordered"
                          className="justify-start text-xs border-slate-700 text-slate-200"
                          startContent={<ExternalLink className="w-3.5 h-3.5" />}
                          onPress={() => {
                            const port = selectedDevice.credential?.bmc_port || 443;
                            const scheme = port === 80 ? 'http' : 'https';
                            const host =
                              port && port !== 80 && port !== 443
                                ? `${selectedDevice.bmc_ip}:${port}`
                                : selectedDevice.bmc_ip;
                            window.open(`${scheme}://${host}`, '_blank', 'noopener,noreferrer');
                          }}
                        >
                          打开 BMC 控制台 ({selectedDevice.bmc_ip})
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* 资产与网络详细信息 */}
                  <div className="space-y-1.5 text-xs border-t border-slate-800 pt-3 text-slate-400">
                    <div>
                      <span className="text-slate-500">位置：</span>
                      {rack?.name} ({rack?.code}) / U{selectedDevice.start_u}~U
                      {selectedDevice.start_u + selectedDevice.u_height - 1}
                    </div>
                    {selectedDevice.asset_tag && (
                      <div>
                        <span className="text-slate-500">资产号：</span>
                        <span className="font-mono">{selectedDevice.asset_tag}</span>
                      </div>
                    )}
                    {selectedDevice.serial_number && (
                      <div>
                        <span className="text-slate-500">序列号：</span>
                        <span className="font-mono">{selectedDevice.serial_number}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-500">使用人：</span>
                      <span>{selectedDevice.owner || '（未指定）'}</span>
                    </div>
                    {selectedDevice.notes && (
                      <div className="pt-1 text-[11px] text-slate-400 whitespace-pre-wrap">
                        <span className="text-slate-500">备注：</span>
                        {selectedDevice.notes}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center h-full text-slate-500 text-xs text-center py-12">
                  <Server className="w-8 h-8 mb-2 opacity-30" />
                  <span>选择左侧设备查看详情</span>
                </div>
              )}
            </div>
            <ConfirmDialog
              isOpen={!!deleteTarget}
              title="删除设备"
              message={`确定要删除设备 ${deleteTarget?.name || ''} 吗？机柜内该 U 位会被释放，该操作不可恢复。`}
              onConfirm={doDeleteDevice}
              onClose={() => setDeleteTarget(null)}
            />
            {actionError && <div className="text-xs text-rose-400 px-2">{actionError}</div>}
            <RackEditModal
              isOpen={rackEditOpen}
              rack={rack}
              onClose={() => setRackEditOpen(false)}
              onSaved={() => {
                fetchRack();
                onDeviceChange();
              }}
            />
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      {/* 设备位置选择（先选 U 数，再选位置） */}
      {rack && placementOpen && (
        <PlacementModal
          isOpen={placementOpen}
          rack={rack}
          initialStartU={placementStartU}
          tourActive={tourActive}
          onClose={() => setPlacementOpen(false)}
          onConfirm={(startU, uHeight) => {
            setPlacementOpen(false);
            setEditingDevice(null);
            setDeviceModalStartU(startU);
            setDeviceModalUHeight(uHeight);
            setDeviceModalOpen(true);
          }}
        />
      )}

      {/* 设备编辑/添加弹窗 */}
      {rack && deviceModalOpen && (
        <DeviceModal
          isOpen={deviceModalOpen}
          onClose={() => {
            setDeviceModalOpen(false);
            setDeviceTourTabReq(null);
          }}
          rackId={rack.id}
          rackCode={rack.code}
          totalU={rack.total_u || 42}
          initialStartU={deviceModalStartU}
          initialUHeight={deviceModalUHeight}
          editingDevice={editingDevice}
          tourActive={tourActive}
          tourTabReq={deviceTourTabReq}
          onTourTabReqHandled={handleDeviceTourTabReqHandled}
          onDirtyChange={handleDeviceModalDirtyChange}
          onSave={async (payload) => {
            if (editingDevice) {
              await api.updateDevice(editingDevice.id, payload);
              if (payload.rack_id && payload.rack_id !== rack.id) {
                notifyToast(`已将「${editingDevice.name}」跨机柜迁移并保存`);
              }
            } else {
              await api.createDevice(payload);
            }
            fetchRack();
            onDeviceChange();
          }}
        />
      )}

      {/* 跨机柜迁移可视化弹窗 */}
      {moveTarget && (
        <DeviceMoveModal
          isOpen={Boolean(moveTarget)}
          onClose={() => setMoveTarget(null)}
          device={{
            ...moveTarget,
            rack_code: moveTarget.rack_code || rack?.code,
          }}
          onMoved={async (res) => {
            await fetchRack();
            onDeviceChange();
            const unlinkNote =
              res.unlinked_count > 0 ? `，已断开 ${res.unlinked_count} 条连线` : '';
            notifyToast(
              `已将「${res.device_name}」迁移至 ${res.to_rack_code} U${res.to_start_u}${unlinkNote}`
            );
          }}
        />
      )}

      {/* 设备下架弹窗 */}
      <DeviceUnmountModal
        isOpen={Boolean(unmountTarget)}
        device={unmountTarget}
        onClose={() => setUnmountTarget(null)}
        onSuccess={async (result: UnmountDeviceResult) => {
          setUnmountTarget(null);
          selectDevice(null);
          await fetchRack();
          onDeviceChange();
          const unlinkNote =
            result.unlinked_count > 0 ? `，已断开 ${result.unlinked_count} 条连线` : '';
          notifyToast(`已下架 ${result.device_name}${unlinkNote}`);
        }}
      />

      {/* WebSSH / IPMI 弹窗 */}
      {termDevice && (
        <WebTerminalModal
          isOpen={termOpen}
          onClose={() => setTermOpen(false)}
          deviceId={termDevice.id}
          deviceName={termDevice.name}
          ip={termDevice.ip}
          protocol={termDevice.protocol}
          target={termDevice.target}
        />
      )}

      {!onToast && <UndoToast toast={localToast} onDismiss={() => setLocalToast(null)} />}
    </>
  );
}

// ---- 功耗与电源 ----

function formatPsuWatts(psu: PowerSupplyDetail): string {
  const parts: string[] = [];
  if (psu.input_watts != null && Number.isFinite(psu.input_watts)) {
    parts.push(`输入 ${formatPowerWatts(psu.input_watts)}`);
  }
  if (psu.output_watts != null && Number.isFinite(psu.output_watts)) {
    parts.push(`输出 ${formatPowerWatts(psu.output_watts)}`);
  }
  if (psu.capacity_watts != null && Number.isFinite(psu.capacity_watts)) {
    parts.push(`额定 ${formatPowerWatts(psu.capacity_watts)}`);
  }
  return parts.length > 0 ? parts.join(' / ') : '--';
}

function psuHealthClass(health?: string): string {
  switch ((health || '').trim().toLowerCase()) {
    case 'critical':
      return 'text-red-400 font-medium';
    case 'warning':
      return 'text-amber-400 font-medium';
    case 'ok':
      return 'text-emerald-400';
    default:
      return 'text-slate-400';
  }
}

function PowerPanel({ device }: { device: Device }) {
  const tel = device.telemetry;
  const eff = getEffectivePower(device);
  const powerSupplies = tel?.power_supplies || [];

  return (
    <div className="space-y-2 border-t border-slate-800 pt-3">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-400 flex items-center gap-1.5 text-[11px] uppercase tracking-wider">
          <Zap className="w-3.5 h-3.5 text-sky-400" />
          功耗与电源
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <div>
          <span className="text-[10px] text-slate-500 block">有效功耗</span>
          <div className="flex items-baseline gap-1.5 mt-0.5">
            <span className="font-mono text-xs font-semibold text-slate-100">
              {formatPowerWatts(eff.watts)}
            </span>
            {eff.source !== 'none' && (
              <span className="text-[10px] text-slate-400">
                {formatPowerSourceLabel(eff.source)}
              </span>
            )}
          </div>
        </div>
        <div>
          <span className="text-[10px] text-slate-500 block">均值功耗</span>
          <span className="font-mono text-xs text-slate-200 block mt-0.5">
            {formatPowerWatts(tel?.power_avg_watts)}
          </span>
        </div>
        <div>
          <span className="text-[10px] text-slate-500 block">峰值功耗</span>
          <span className="font-mono text-xs text-slate-200 block mt-0.5">
            {formatPowerWatts(tel?.power_peak_watts)}
          </span>
        </div>
        <div>
          <span className="text-[10px] text-slate-500 block">额定容量</span>
          <span className="font-mono text-xs text-slate-200 block mt-0.5">
            {formatPowerWatts(tel?.power_capacity_watts)}
          </span>
        </div>
        {device.estimated_power_watts != null && (
          <div className="col-span-2 flex items-center justify-between text-[11px] pt-1.5 border-t border-slate-800/60">
            <span className="text-slate-500">手动估算</span>
            <span className="text-slate-300">
              <span className="font-mono font-medium text-slate-200">
                {formatPowerWatts(device.estimated_power_watts)}
              </span>
              {' / '}
              {device.power_display_mode === 'manual' ? '手动覆盖' : '自动兜底'}
            </span>
          </div>
        )}
      </div>
      {powerSupplies.length > 0 && (
        <div className="pt-1.5 border-t border-slate-800/60">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] text-slate-500">电源模块</span>
            <span className="text-[10px] font-mono text-slate-500">{powerSupplies.length} 个</span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {powerSupplies.map((psu, idx) => {
              const title = psu.name || `电源 ${idx + 1}`;
              return (
                <div key={`${title}-${idx}`} className="py-1.5 space-y-0.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-slate-200 truncate"
                      title={psu.model ? `${title} / ${psu.model}` : title}
                    >
                      {title}
                      {psu.model && (
                        <span className="text-slate-400 font-normal"> / {psu.model}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-[10px] flex items-center gap-1">
                      <span className={psuHealthClass(psu.health)}>
                        {formatPowerHealthLabel(psu.health)}
                      </span>
                      <span className="text-slate-600">/</span>
                      <span className="text-slate-400">
                        {formatPowerStateLabel(psu.state)}
                      </span>
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {formatPsuWatts(psu)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- 温度传感器分组展示 ----

const TEMP_GROUPS: { key: string; label: string }[] = [
  { key: 'inlet', label: '进风口' },
  { key: 'exhaust', label: '出风口' },
  { key: 'cpu', label: 'CPU' },
  { key: 'memory', label: '内存' },
  { key: 'psu', label: '电源' },
  { key: 'board', label: '主板' },
  { key: 'other', label: '其他' },
];

function tempColor(v: number): string {
  if (v >= 75) return 'var(--rk-critical)';
  if (v >= 60) return 'var(--rk-warning)';
  return 'var(--rk-ok)';
}

function shortTempName(name: string): string {
  return name.length > 18 ? `${name.slice(0, 17)}…` : name;
}

function TemperaturePanel({ telemetry }: { telemetry?: DeviceTelemetry }) {
  if (!telemetry) return null;
  const temps: TempReading[] = telemetry.temps || [];

  if (temps.length === 0) {
    if (telemetry.max_temp_c == null && telemetry.inlet_temp_c == null) return null;
    return (
      <div className="space-y-2 border-t border-slate-800 pt-3">
        <span className="font-semibold text-slate-400 block text-[11px] uppercase tracking-wider">温度</span>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
          <div>
            <span className="text-[10px] text-slate-500 block">进风温度</span>
            <span className="font-mono text-sm font-semibold text-sky-300">
              {telemetry.inlet_temp_c != null ? `${Math.round(telemetry.inlet_temp_c)}°C` : '--'}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">最高温度</span>
            <span className="font-mono text-sm font-semibold" style={{ color: tempColor(telemetry.max_temp_c || 0) }}>
              {telemetry.max_temp_c != null ? `${Math.round(telemetry.max_temp_c)}°C` : '--'}
            </span>
          </div>
        </div>
      </div>
    );
  }

  const grouped = TEMP_GROUPS.map((g) => ({
    ...g,
    items: temps.filter((t) => (t.group || 'other') === g.key),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="space-y-2 border-t border-slate-800 pt-3">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-400 block text-[11px] uppercase tracking-wider">温度传感器</span>
        <span className="text-[10px] text-slate-500 font-mono">{temps.length} 项</span>
      </div>
      <div className="space-y-1.5">
        {grouped.map((g) => (
          <div key={g.key} className="flex items-start gap-2">
            <span className="text-[10px] text-slate-500 w-12 shrink-0 pt-0.5">{g.label}</span>
            <div className="flex flex-wrap gap-x-2.5 gap-y-1">
              {g.items.map((t, i) => (
                <span
                  key={`${t.name}-${i}`}
                  className="font-mono text-[11px]"
                  style={{ color: tempColor(t.value) }}
                  title={`${t.name}${t.status ? ` (${t.status})` : ''}`}
                >
                  <span className="text-slate-400">{shortTempName(t.name)}</span> {Math.round(t.value)}°C
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- 物理磁盘明细 ----

function DiskPanel({ telemetry }: { telemetry?: DeviceTelemetry }) {
  if (!telemetry) return null;
  const disks: DiskDetail[] = telemetry.disk_details || [];
  if (disks.length === 0 && !telemetry.disk_count) return null;

  // 按 型号+容量+介质 聚合
  const agg = new Map<string, { model: string; size: number; media: string; count: number }>();
  for (const d of disks) {
    const key = `${d.model || '未知型号'}|${d.size_gb || 0}|${d.media || ''}`;
    const cur = agg.get(key);
    if (cur) cur.count += 1;
    else agg.set(key, { model: d.model || '未知型号', size: d.size_gb || 0, media: d.media || '', count: 1 });
  }
  const rows = Array.from(agg.values());
  const sizeText = (gb: number) => (gb >= 1000 ? `${(gb / 1000).toFixed(2)} TB` : gb > 0 ? `${gb} GB` : '--');

  return (
    <div className="space-y-2 border-t border-slate-800 pt-3">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-400 flex items-center gap-1.5 text-[11px] uppercase tracking-wider">
          <HardDrive className="w-3.5 h-3.5 text-amber-400" />
          物理磁盘
        </span>
        <span className="text-[10px] text-slate-500 font-mono">
          {disks.length > 0 ? `${disks.length} 块` : `${telemetry.disk_count} 块`}
        </span>
      </div>
      {telemetry.disk_health_summary && (
        <div className="text-[11px] text-slate-400">{telemetry.disk_health_summary}</div>
      )}
      {rows.length > 0 && (
        <div className="divide-y divide-slate-800/70">
          {rows.map((r) => (
            <div
              key={`${r.model}-${r.size}-${r.media}`}
              className="flex items-center justify-between gap-2 py-1 text-[11px]"
            >
              <span className="text-slate-200 truncate" title={r.model}>{r.model}</span>
              <span className="flex items-center gap-2 shrink-0 font-mono text-slate-400">
                {r.media && <span className="text-slate-500">{r.media}</span>}
                <span>{sizeText(r.size)}</span>
                <span className="text-amber-300 font-semibold">× {r.count}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {disks.length > 0 && (
        <details className="text-[10px] text-slate-500">
          <summary className="cursor-pointer select-none hover:text-slate-300">查看逐块明细</summary>
          <div className="mt-1 space-y-0.5 max-h-40 overflow-auto pr-1">
            {disks.map((d, i) => (
              <div key={i} className="flex items-center justify-between gap-2 font-mono">
                <span className="truncate">{d.name || `Disk${i + 1}`}</span>
                <span className="shrink-0">
                  {sizeText(d.size_gb || 0)} {d.media || ''}{d.health ? ` / ${d.health}` : ''}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
      {disks.length === 0 && (
        <span className="text-[10px] text-slate-500 block">暂无逐块明细</span>
      )}
    </div>
  );
}
