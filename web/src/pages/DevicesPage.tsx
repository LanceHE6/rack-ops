import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectItem,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@heroui/react';
import { ResizableTable } from '../components/ResizableTable';
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  Box,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  ExternalLink,
  GripVertical,
  PackageMinus,
  PackagePlus,
  Pencil,
  RefreshCw,
  Search,
  Server,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { Device, DeviceType, MountStatus, Role, User } from '../types';
import { hasPermission } from '../utils/permissions';
import { formatPowerSourceLabel, formatPowerWatts, getEffectivePower } from '../utils/power';
import { DeviceMoveModal } from '../components/DeviceMoveModal';
import { DeviceUnmountModal } from '../components/DeviceUnmountModal';
import { DeviceMountModal } from '../components/DeviceMountModal';
import { DeviceModal } from '../components/DeviceModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { UndoToast, ToastState } from '../components/UndoToast';
import { useFullScreenLoading } from '../components/FullScreenLoading';
import { downloadXlsx, XlsxCellValue } from '../utils/xlsx';
import {
  formatDateTime,
  MANAGEMENT_TABLE_CLASSNAMES,
  PAGE_CONTENT_CLASS,
  PAGE_SHELL_CLASS,
  PAGE_TOOLBAR_CLASS,
  TOOLBAR_ACTION_BTN_CLASS,
  TOOLBAR_INPUT_CLASSNAMES,
  TOOLBAR_REFRESH_BTN_CLASS,
  TOOLBAR_SELECT_CLASSNAMES,
} from '../components/tableStyles';

interface Props {
  role?: Role;
  currentUser?: User | null;
  onLocateDevice: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
  isActive?: boolean;
  mutationVersion?: number;
  onDataMutated?: () => void;
}

const TYPE_LABEL: Record<DeviceType, string> = {
  server: '服务器',
  switch: '交换机',
  storage: '存储',
  other: '其他',
};

const ONLINE_LABEL: Record<string, string> = {
  online: '在线',
  offline: '离线',
  unknown: '未知',
};

const HEALTH_LABEL: Record<string, string> = {
  ok: '正常',
  warning: '告警',
  critical: '严重告警',
  unknown: '未知',
};

type DeviceColumnKey =
  | 'idx'
  | 'name'
  | 'location'
  | 'type'
  | 'status'
  | 'power'
  | 'ip'
  | 'vendor_model'
  | 'hardware'
  | 'temp'
  | 'os'
  | 'owner'
  | 'tags'
  | 'sn'
  | 'asset_tag'
  | 'notes'
  | 'created_at'
  | 'actions';

type UnmountedColumnKey =
  | 'idx'
  | 'name'
  | 'type'
  | 'origin_location'
  | 'unmounted_at'
  | 'unmount_note'
  | 'ip'
  | 'vendor_model'
  | 'owner'
  | 'sn'
  | 'actions';

type PowerSortOrder = 'none' | 'desc' | 'asc';

interface DeviceColumnDef {
  key: DeviceColumnKey;
  label: string;
  defaultVisible: boolean;
  locked?: boolean;
  className?: string;
}

const DEVICE_COLUMNS: DeviceColumnDef[] = [
  { key: 'idx', label: '序号', defaultVisible: true, locked: true, className: 'w-14' },
  { key: 'name', label: '设备名称', defaultVisible: true, locked: true },
  { key: 'location', label: '位置', defaultVisible: true },
  { key: 'type', label: '类型', defaultVisible: true },
  { key: 'status', label: '状态', defaultVisible: true },
  { key: 'power', label: '功耗', defaultVisible: true },
  { key: 'ip', label: 'IP 地址', defaultVisible: true },
  { key: 'vendor_model', label: '厂商 / 型号', defaultVisible: true },
  { key: 'hardware', label: '硬件配置', defaultVisible: false },
  { key: 'temp', label: '温度', defaultVisible: false },
  { key: 'os', label: '系统', defaultVisible: false },
  { key: 'owner', label: '使用人', defaultVisible: true },
  { key: 'tags', label: '标签', defaultVisible: true },
  { key: 'sn', label: 'SN', defaultVisible: true },
  { key: 'asset_tag', label: '资产号', defaultVisible: false },
  { key: 'notes', label: '备注', defaultVisible: true },
  { key: 'created_at', label: '创建时间', defaultVisible: true },
  { key: 'actions', label: '操作', defaultVisible: true, locked: true },
];

const UNMOUNTED_COLUMNS: { key: UnmountedColumnKey; label: string; className?: string }[] = [
  { key: 'idx', label: '序号', className: 'w-14' },
  { key: 'name', label: '设备名称' },
  { key: 'type', label: '类型' },
  { key: 'origin_location', label: '原位置' },
  { key: 'unmounted_at', label: '下架时间' },
  { key: 'unmount_note', label: '下架备注' },
  { key: 'ip', label: 'IP 地址' },
  { key: 'vendor_model', label: '厂商 / 型号' },
  { key: 'owner', label: '使用人' },
  { key: 'sn', label: 'SN' },
  { key: 'actions', label: '操作' },
];

interface DeviceColumnConfig {
  key: DeviceColumnKey;
  visible: boolean;
}

const DEVICE_COL_MAP = new Map<DeviceColumnKey, DeviceColumnDef>(
  DEVICE_COLUMNS.map((c) => [c.key, c])
);
const DEFAULT_COL_CONFIGS: DeviceColumnConfig[] = DEVICE_COLUMNS.map((c) => ({
  key: c.key,
  visible: c.defaultVisible,
}));
const DEVICE_COLS_STORAGE_KEY = 'rackops_devices_cols_config_v2';

function normalizeColConfigs(raw: DeviceColumnConfig[]): DeviceColumnConfig[] {
  const seen = new Set<DeviceColumnKey>();
  const middle: DeviceColumnConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item.key !== 'string') continue;
    const def = DEVICE_COL_MAP.get(item.key);
    if (!def || seen.has(def.key)) continue;
    seen.add(def.key);
    if (def.key === 'idx' || def.key === 'actions') continue;
    middle.push({ key: def.key, visible: def.locked ? true : Boolean(item.visible) });
  }
  for (const def of DEVICE_COLUMNS) {
    if (def.key === 'idx' || def.key === 'actions' || seen.has(def.key)) continue;
    middle.push({ key: def.key, visible: def.defaultVisible });
  }
  return [
    { key: 'idx', visible: true },
    ...middle,
    { key: 'actions', visible: true },
  ];
}

function loadColConfigs(): DeviceColumnConfig[] {
  try {
    const raw = localStorage.getItem(DEVICE_COLS_STORAGE_KEY);
    if (!raw) return DEFAULT_COL_CONFIGS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_COL_CONFIGS;
    return normalizeColConfigs(parsed);
  } catch {
    return DEFAULT_COL_CONFIGS;
  }
}

function saveColConfigs(configs: DeviceColumnConfig[]) {
  try {
    localStorage.setItem(DEVICE_COLS_STORAGE_KEY, JSON.stringify(configs));
  } catch {
    // ignore storage errors
  }
}

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

function formatOriginLocation(d: Device): string {
  const parts: string[] = [];
  if (d.origin_row_name) parts.push(d.origin_row_name);
  if (d.origin_rack_code) parts.push(d.origin_rack_code);
  if (d.origin_start_u && d.origin_start_u > 0) {
    parts.push(formatURange(d.origin_start_u, d.u_height));
  }
  return parts.length > 0 ? parts.join(' / ') : '—';
}

export function DevicesPage({
  role = 'viewer',
  currentUser,
  onLocateDevice,
  isActive = true,
  mutationVersion = 0,
  onDataMutated,
}: Props) {
  const [mountView, setMountView] = useState<MountStatus>('mounted');
  const [loadedView, setLoadedView] = useState<MountStatus>('mounted');
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [moveTarget, setMoveTarget] = useState<Device | null>(null);
  const [unmountTarget, setUnmountTarget] = useState<Device | null>(null);
  const [mountTarget, setMountTarget] = useState<Device | null>(null);
  const [editTarget, setEditTarget] = useState<Device | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Device | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const { runWithLoading } = useFullScreenLoading();

  const [keyword, setKeyword] = useState('');
  const [rowFilter, setRowFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [onlineFilter, setOnlineFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [powerSort, setPowerSort] = useState<PowerSortOrder>('none');
  const [colConfigs, setColConfigs] = useState<DeviceColumnConfig[]>(loadColConfigs);
  const [dragColKey, setDragColKey] = useState<DeviceColumnKey | null>(null);

  const canWrite = currentUser ? hasPermission(currentUser, 'device:write') : role === 'admin';
  const loadSeqRef = useRef(0);

  const load = async (targetView: MountStatus = mountView) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const list = await api.getAllDevices(targetView);
      if (seq !== loadSeqRef.current) return;
      setDevices(list || []);
      setLoadedView(targetView);
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      setError(err?.message || '设备列表加载失败');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    load(mountView);
  }, [mountView]);

  const lastMutationRef = useRef(mutationVersion);
  useEffect(() => {
    if (isActive && mutationVersion !== lastMutationRef.current) {
      lastMutationRef.current = mutationVersion;
      load(mountView);
    }
  }, [isActive, mutationVersion, mountView]);

  const rowOptions = useMemo(() => {
    const names = Array.from(
      new Set(devices.map((d) => d.row_name).filter((n): n is string => Boolean(n)))
    ).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    return [{ key: 'all', label: '全部机排' }, ...names.map((n) => ({ key: n, label: n }))];
  }, [devices]);

  const tagOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of devices) {
      for (const t of d.tags || []) {
        map.set(String(t.id), t.name);
      }
    }
    const items = Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
    return [{ key: 'all', label: '全部标签' }, ...items];
  }, [devices]);

  const filtered = useMemo(() => {
    if (loadedView !== mountView) return [];
    const kw = keyword.trim().toLowerCase();
    const list = devices.filter((d) => {
      if (mountView === 'mounted') {
        if (rowFilter !== 'all' && (d.row_name || '') !== rowFilter) return false;
        const online = d.telemetry?.online_status || 'unknown';
        if (onlineFilter !== 'all' && online !== onlineFilter) return false;
        if (tagFilter !== 'all' && !(d.tags || []).some((t) => String(t.id) === tagFilter)) {
          return false;
        }
      }
      if (typeFilter !== 'all' && d.type !== typeFilter) return false;
      if (!kw) return true;
      const fields = [
        d.name,
        d.hostname,
        d.mgmt_ip,
        d.sp_b_ip,
        d.bmc_ip,
        d.rack_code,
        d.row_name,
        d.origin_rack_code,
        d.origin_row_name,
        d.unmount_note,
        d.vendor,
        d.model,
        d.serial_number,
        d.asset_tag,
        d.owner,
        d.notes,
        d.telemetry?.os_info,
        ...(d.tags || []).map((t) => t.name),
      ];
      return fields.filter(Boolean).some((v) => String(v).toLowerCase().includes(kw));
    });

    if (mountView === 'mounted' && powerSort !== 'none') {
      return [...list].sort((a, b) => {
        const pa = getEffectivePower(a).watts;
        const pb = getEffectivePower(b).watts;
        if (pa === null && pb === null) return 0;
        if (pa === null) return 1;
        if (pb === null) return -1;
        return powerSort === 'asc' ? pa - pb : pb - pa;
      });
    }
    return list;
  }, [devices, loadedView, mountView, keyword, rowFilter, typeFilter, onlineFilter, tagFilter, powerSort]);

  const togglePowerSort = () => {
    setPowerSort((prev) => (prev === 'none' ? 'desc' : prev === 'desc' ? 'asc' : 'none'));
  };

  const handleMountViewChange = (next: MountStatus) => {
    if (next === mountView) return;
    setDevices([]);
    setLoading(true);
    setError('');
    setMountView(next);
  };

  const handleDeleteUnmounted = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await api.deleteDevice(target.id);
      await load(mountView);
      onDataMutated?.();
      setToast({
        id: Date.now(),
        message: `已删除设备「${target.name}」`,
      });
    } catch (err: any) {
      setError(err?.message || '删除设备失败');
    }
  };

  const onlineCount = useMemo(
    () => filtered.filter((d) => d.telemetry?.online_status === 'online').length,
    [filtered]
  );

  const alertCount = useMemo(
    () =>
      filtered.filter(
        (d) => d.telemetry?.health_status === 'warning' || d.telemetry?.health_status === 'critical'
      ).length,
    [filtered]
  );

  const exportXlsx = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    if (mountView === 'unmounted') {
      const headers = [
        '设备名称',
        '主机名',
        '设备类型',
        '原位置',
        '下架时间',
        '下架备注',
        '管理IP / SP-1 IP',
        'SP-2 管理IP',
        'BMC IP',
        '厂商',
        '型号',
        '序列号(SN)',
        '资产编号',
        '使用人',
        '备注',
      ];
      const rows: XlsxCellValue[][] = filtered.map((d) => [
        d.name,
        d.hostname || '',
        TYPE_LABEL[d.type] || d.type,
        formatOriginLocation(d),
        formatDateTime(d.unmounted_at),
        d.unmount_note || '',
        d.mgmt_ip || '',
        d.sp_b_ip || '',
        d.bmc_ip || '',
        d.vendor || '',
        d.model || '',
        d.serial_number || '',
        d.asset_tag || '',
        d.owner || '',
        d.notes || '',
      ]);
      downloadXlsx(`rackops-unmounted-devices-${dateStr}.xlsx`, '已下架设备', headers, rows);
      return;
    }

    const headers = [
      '机排',
      '机柜',
      '起始U位',
      '占用U数',
      'U位范围',
      '设备名称',
      '主机名',
      '设备类型',
      '在线状态',
      '健康状态',
      '有效功耗(W)',
      '功耗来源',
      '估算功耗(W)',
      '峰值功耗(W)',
      '均值功耗(W)',
      '额定容量(W)',
      '管理IP / SP-1 IP',
      'SP-2 管理IP',
      'BMC IP',
      '厂商',
      '型号',
      '序列号(SN)',
      '资产编号',
      'CPU型号',
      'CPU核数',
      '内存(GB)',
      '硬盘数',
      '最高温度(°C)',
      '进风口温度(°C)',
      '操作系统',
      '使用人',
      '标签',
      '备注',
      '创建时间',
    ];
    const rows: XlsxCellValue[][] = filtered.map((d) => {
      const t = d.telemetry;
      const online = t?.online_status || 'unknown';
      const health = t?.health_status || 'unknown';
      const eff = getEffectivePower(d);
      return [
        d.row_name || '',
        d.rack_code || '',
        d.start_u,
        d.u_height || 1,
        formatURange(d.start_u, d.u_height),
        d.name,
        d.hostname || '',
        TYPE_LABEL[d.type] || d.type,
        ONLINE_LABEL[online] || online,
        HEALTH_LABEL[health] || health,
        eff.watts != null ? Math.round(eff.watts * 10) / 10 : '',
        eff.source !== 'none' ? formatPowerSourceLabel(eff.source) : '',
        d.estimated_power_watts != null ? Math.round(d.estimated_power_watts * 10) / 10 : '',
        t?.power_peak_watts != null ? Math.round(t.power_peak_watts * 10) / 10 : '',
        t?.power_avg_watts != null ? Math.round(t.power_avg_watts * 10) / 10 : '',
        t?.power_capacity_watts != null ? Math.round(t.power_capacity_watts * 10) / 10 : '',
        d.mgmt_ip || '',
        d.sp_b_ip || '',
        d.bmc_ip || '',
        d.vendor || '',
        d.model || '',
        d.serial_number || '',
        d.asset_tag || '',
        t?.cpu_model || '',
        t?.cpu_count && t.cpu_count > 0 ? t.cpu_count : '',
        t?.memory_gb && t.memory_gb > 0 ? t.memory_gb : '',
        t?.disk_count && t.disk_count > 0 ? t.disk_count : '',
        t?.max_temp_c != null && t.max_temp_c > 0 ? Math.round(t.max_temp_c * 10) / 10 : '',
        t?.inlet_temp_c != null && t.inlet_temp_c > 0 ? Math.round(t.inlet_temp_c * 10) / 10 : '',
        t?.os_info || '',
        d.owner || '',
        (d.tags || []).map((tag) => tag.name).join(', '),
        d.notes || '',
        formatDateTime(d.created_at),
      ];
    });
    downloadXlsx(`rackops-devices-${dateStr}.xlsx`, '设备总览', headers, rows);
  };

  return (
    <div className={PAGE_SHELL_CLASS}>
      {/* 顶部工具栏与筛选 */}
      <div className={PAGE_TOOLBAR_CLASS}>
        <div className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 p-0.5">
          <Button
            size="sm"
            variant={mountView === 'mounted' ? 'solid' : 'light'}
            color={mountView === 'mounted' ? 'primary' : 'default'}
            className={`h-7 min-w-0 px-2.5 text-xs ${
              mountView === 'mounted' ? '' : 'text-slate-300'
            }`}
            onPress={() => handleMountViewChange('mounted')}
          >
            已上架
          </Button>
          <Button
            size="sm"
            variant={mountView === 'unmounted' ? 'solid' : 'light'}
            color={mountView === 'unmounted' ? 'primary' : 'default'}
            className={`h-7 min-w-0 px-2.5 text-xs ${
              mountView === 'unmounted' ? '' : 'text-slate-300'
            }`}
            onPress={() => handleMountViewChange('unmounted')}
          >
            已下架
          </Button>
        </div>

        <div className="inline-flex items-center gap-3 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-slate-500" />
            <span>共 {filtered.length} 台</span>
          </span>
          {mountView === 'mounted' && (
            <>
              <span>在线 {onlineCount}</span>
              {alertCount > 0 && (
                <span className="text-amber-400 font-medium">告警 {alertCount}</span>
              )}
            </>
          )}
        </div>

        <div data-tour="devices-filters" className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            isClearable
            placeholder={
              mountView === 'mounted'
                ? '搜索设备名 / IP / 机柜 / SN / 使用人'
                : '搜索设备名 / IP / 原机柜 / 备注 / SN / 使用人'
            }
            value={keyword}
            onValueChange={setKeyword}
            startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
            className="w-80 max-w-full"
            classNames={TOOLBAR_INPUT_CLASSNAMES}
          />

          {mountView === 'mounted' && (
            <Select
              disableAnimation
              size="sm"
              selectedKeys={[rowOptions.some((o) => o.key === rowFilter) ? rowFilter : 'all']}
              onChange={(e) => setRowFilter(e.target.value || 'all')}
              className="w-36"
              classNames={TOOLBAR_SELECT_CLASSNAMES}
              aria-label="机排筛选"
            >
              {rowOptions.map((opt) => (
                <SelectItem key={opt.key}>{opt.label}</SelectItem>
              ))}
            </Select>
          )}

          <Select
            disableAnimation
            size="sm"
            selectedKeys={[typeFilter]}
            onChange={(e) => setTypeFilter(e.target.value || 'all')}
            className="w-28"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="类型筛选"
          >
            <SelectItem key="all">全部类型</SelectItem>
            <SelectItem key="server">服务器</SelectItem>
            <SelectItem key="switch">交换机</SelectItem>
            <SelectItem key="storage">存储</SelectItem>
            <SelectItem key="other">其他</SelectItem>
          </Select>

          {mountView === 'mounted' && (
            <>
              <Select
                disableAnimation
                size="sm"
                selectedKeys={[onlineFilter]}
                onChange={(e) => setOnlineFilter(e.target.value || 'all')}
                className="w-28"
                classNames={TOOLBAR_SELECT_CLASSNAMES}
                aria-label="在线状态筛选"
              >
                <SelectItem key="all">全部状态</SelectItem>
                <SelectItem key="online">在线</SelectItem>
                <SelectItem key="offline">离线</SelectItem>
                <SelectItem key="unknown">未知</SelectItem>
              </Select>

              <Select
                disableAnimation
                size="sm"
                selectedKeys={[tagOptions.some((o) => o.key === tagFilter) ? tagFilter : 'all']}
                onChange={(e) => setTagFilter(e.target.value || 'all')}
                className="w-32"
                classNames={TOOLBAR_SELECT_CLASSNAMES}
                aria-label="标签筛选"
              >
                {tagOptions.map((opt) => (
                  <SelectItem key={opt.key}>{opt.label}</SelectItem>
                ))}
              </Select>
            </>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {mountView === 'mounted' && (
            <Popover placement="bottom-end">
              <PopoverTrigger>
                <Button
                  size="sm"
                  variant="flat"
                  className={TOOLBAR_REFRESH_BTN_CLASS}
                  startContent={<Columns3 className="w-3.5 h-3.5 text-sky-400" />}
                >
                  自定义列 ({colConfigs.filter((c) => c.visible).length}/{DEVICE_COLUMNS.length})
                </Button>
              </PopoverTrigger>
              <PopoverContent className="bg-slate-900 border border-slate-700 text-slate-100 p-3 w-72">
                <div className="w-full space-y-2.5">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <div className="text-xs font-semibold text-slate-200">自定义表格字段</div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        className="text-[11px] text-sky-400 hover:underline"
                        onClick={() => {
                          const next = colConfigs.map((c) => ({ ...c, visible: true }));
                          setColConfigs(next);
                          saveColConfigs(next);
                        }}
                      >
                        全选
                      </button>
                      <span className="text-slate-600">|</span>
                      <button
                        type="button"
                        className="text-[11px] text-slate-400 hover:text-slate-200 hover:underline"
                        onClick={() => {
                          setColConfigs(DEFAULT_COL_CONFIGS);
                          saveColConfigs(DEFAULT_COL_CONFIGS);
                        }}
                      >
                        恢复默认
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1 max-h-72 overflow-y-auto pr-1">
                    {(() => {
                      const movable = colConfigs.filter((c) => c.key !== 'idx' && c.key !== 'actions');
                      const reorder = (fromKey: DeviceColumnKey, toKey: DeviceColumnKey) => {
                        if (fromKey === toKey) return;
                        setColConfigs((prev) => {
                          const middle = prev.filter((c) => c.key !== 'idx' && c.key !== 'actions');
                          const fromIdx = middle.findIndex((c) => c.key === fromKey);
                          const toIdx = middle.findIndex((c) => c.key === toKey);
                          if (fromIdx < 0 || toIdx < 0) return prev;
                          const [moved] = middle.splice(fromIdx, 1);
                          middle.splice(toIdx, 0, moved);
                          const next = normalizeColConfigs(middle);
                          saveColConfigs(next);
                          return next;
                        });
                      };
                      const moveBy = (idx: number, delta: number) => {
                        const target = idx + delta;
                        if (target < 0 || target >= movable.length) return;
                        reorder(movable[idx].key, movable[target].key);
                      };

                      return movable.map((cfg, idx) => {
                        const def = DEVICE_COL_MAP.get(cfg.key);
                        if (!def) return null;
                        return (
                          <div
                            key={cfg.key}
                            draggable
                            onDragStart={() => setDragColKey(cfg.key)}
                            onDragOver={(e) => {
                              e.preventDefault();
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              if (dragColKey) reorder(dragColKey, cfg.key);
                              setDragColKey(null);
                            }}
                            onDragEnd={() => setDragColKey(null)}
                            className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded-md border transition-colors ${
                              dragColKey === cfg.key
                                ? 'border-sky-500/60 bg-sky-500/10'
                                : 'border-transparent hover:bg-slate-800/70'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <GripVertical className="w-3.5 h-3.5 text-slate-500 cursor-grab shrink-0" />
                              <Checkbox
                                size="sm"
                                isSelected={cfg.visible}
                                isDisabled={Boolean(def.locked)}
                                onValueChange={(val) => {
                                  setColConfigs((prev) => {
                                    const next = prev.map((c) =>
                                      c.key === cfg.key ? { ...c, visible: val } : c
                                    );
                                    saveColConfigs(next);
                                    return next;
                                  });
                                }}
                                classNames={{ label: 'text-xs text-slate-200' }}
                              >
                                {def.label}
                              </Checkbox>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                aria-label="上移"
                                className="p-0.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/70 disabled:opacity-30 disabled:pointer-events-none"
                                onClick={() => moveBy(idx, -1)}
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === movable.length - 1}
                                aria-label="下移"
                                className="p-0.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/70 disabled:opacity-30 disabled:pointer-events-none"
                                onClick={() => moveBy(idx, 1)}
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          )}
          <Button
            size="sm"
            variant="flat"
            className={TOOLBAR_REFRESH_BTN_CLASS}
            startContent={<RefreshCw className="w-3.5 h-3.5" />}
            onPress={() => runWithLoading(() => load(mountView), '正在刷新设备列表...')}
            isLoading={loading}
          >
            刷新
          </Button>
          <Button
            size="sm"
            color="primary"
            variant="flat"
            data-tour="devices-export"
            className={TOOLBAR_ACTION_BTN_CLASS}
            startContent={<Download className="w-3.5 h-3.5" />}
            onPress={exportXlsx}
            isDisabled={filtered.length === 0}
          >
            导出 Excel
          </Button>
        </div>
      </div>

      {error && <div className="px-5 py-2 text-xs text-red-400">{error}</div>}

      {/* 设备总览表格 */}
      <div className={PAGE_CONTENT_CLASS}>
        {mountView === 'unmounted' ? (() => {
          const renderUnmountedCell = (d: Device & { _idx: number }, colKey: UnmountedColumnKey) => {
            switch (colKey) {
              case 'idx':
                return <span className="font-mono text-slate-400 whitespace-nowrap">{d._idx}</span>;
              case 'name':
                return (
                  <div className="whitespace-nowrap">
                    <div className="font-medium text-slate-100">{d.name}</div>
                    {d.hostname && (
                      <div className="text-[11px] font-mono text-slate-500">{d.hostname}</div>
                    )}
                  </div>
                );
              case 'type':
                return (
                  <span className="text-slate-300 whitespace-nowrap">
                    {TYPE_LABEL[d.type] || d.type}
                  </span>
                );
              case 'origin_location':
                return (
                  <span className="font-mono text-xs text-slate-300 whitespace-nowrap">
                    {formatOriginLocation(d)}
                  </span>
                );
              case 'unmounted_at':
                return (
                  <span className="whitespace-nowrap font-mono text-xs text-slate-400">
                    {formatDateTime(d.unmounted_at)}
                  </span>
                );
              case 'unmount_note':
                return (
                  <div className="max-w-[200px] truncate text-slate-300" title={d.unmount_note || ''}>
                    {d.unmount_note || '—'}
                  </div>
                );
              case 'ip':
                return (
                  <div className="whitespace-nowrap font-mono text-xs">
                    {d.type === 'storage' ? (
                      <>
                        <div className="text-slate-200">
                          {d.mgmt_ip ? <span className="text-slate-500 mr-1">SP-1</span> : null}
                          {d.mgmt_ip || '—'}
                        </div>
                        {d.sp_b_ip && (
                          <div className="text-[11px] text-amber-300/80">SP-2 {d.sp_b_ip}</div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="text-slate-200">{d.mgmt_ip || '—'}</div>
                        {d.bmc_ip && <div className="text-[11px] text-slate-500">BMC {d.bmc_ip}</div>}
                      </>
                    )}
                  </div>
                );
              case 'vendor_model':
                return (
                  <div className="max-w-[180px]">
                    <div className="text-slate-200 truncate" title={[d.vendor, d.model].filter(Boolean).join(' ')}>
                      {d.vendor || '—'}
                    </div>
                    {d.model && (
                      <div className="text-[11px] text-slate-400 truncate" title={d.model}>
                        {d.model}
                      </div>
                    )}
                  </div>
                );
              case 'owner':
                return <span className="whitespace-nowrap text-slate-300">{d.owner || '—'}</span>;
              case 'sn':
                return (
                  <span className="whitespace-nowrap font-mono text-xs text-slate-300">
                    {d.serial_number || '—'}
                  </span>
                );
              case 'actions':
                return canWrite ? (
                  <div className="inline-flex items-center gap-1 whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 px-2 min-w-0 text-[11px] text-sky-400 hover:text-sky-300"
                      startContent={<PackagePlus className="w-3 h-3" />}
                      onPress={() => setMountTarget(d)}
                    >
                      重新上架
                    </Button>
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 px-2 min-w-0 text-[11px] text-slate-300 hover:text-slate-100"
                      startContent={<Pencil className="w-3 h-3" />}
                      onPress={() => setEditTarget(d)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 px-2 min-w-0 text-[11px] text-red-400 hover:text-red-300"
                      startContent={<Trash2 className="w-3 h-3" />}
                      onPress={() => setDeleteTarget(d)}
                    >
                      删除
                    </Button>
                  </div>
                ) : (
                  <span className="text-slate-500">—</span>
                );
            }
          };

          return (
            <ResizableTable
              key="unmounted-table"
              storageKey="devices-unmounted-table-v1"
              aria-label="已下架设备台账表"
              radius="lg"
              classNames={MANAGEMENT_TABLE_CLASSNAMES}
            >
              <TableHeader columns={UNMOUNTED_COLUMNS}>
                {(col) => (
                  <TableColumn key={col.key} className={col.className}>
                    {col.label}
                  </TableColumn>
                )}
              </TableHeader>
              <TableBody
                emptyContent={loading ? '加载中...' : '暂无已下架设备记录'}
                items={filtered.map((d, idx) => ({ ...d, _idx: idx + 1 }))}
              >
                {(d) => (
                  <TableRow key={d.id}>
                    {(columnKey) => (
                      <TableCell>
                        {renderUnmountedCell(d, columnKey as UnmountedColumnKey)}
                      </TableCell>
                    )}
                  </TableRow>
                )}
              </TableBody>
            </ResizableTable>
          );
        })() : (() => {
          const visibleCols = colConfigs
            .filter((c) => c.visible)
            .map((c) => DEVICE_COL_MAP.get(c.key)!)
            .filter(Boolean);
          const colSig = visibleCols.map((c) => c.key).join(',');
          const renderCell = (d: Device & { _idx: number }, colKey: DeviceColumnKey) => {
            const t = d.telemetry;
            const online = t?.online_status || 'unknown';
            const health = t?.health_status || 'unknown';
            const dotClass =
              online === 'online'
                ? 'bg-emerald-400'
                : online === 'offline'
                ? 'bg-rose-400'
                : 'bg-slate-500';
            const hwParts: string[] = [];
            if (t?.cpu_count && t.cpu_count > 0) hwParts.push(`${t.cpu_count}C`);
            if (t?.memory_gb && t.memory_gb > 0) hwParts.push(`${t.memory_gb}G`);
            if (t?.disk_count && t.disk_count > 0) hwParts.push(`${t.disk_count}盘`);

            switch (colKey) {
              case 'idx':
                return <span className="font-mono text-slate-400 whitespace-nowrap">{d._idx}</span>;
              case 'name':
                return (
                  <div className="whitespace-nowrap">
                    <div className="font-medium text-slate-100">{d.name}</div>
                    {d.hostname && (
                      <div className="text-[11px] font-mono text-slate-500">{d.hostname}</div>
                    )}
                  </div>
                );
              case 'location':
                return (
                  <div className="whitespace-nowrap text-slate-300">
                    <div>{d.row_name || '—'}</div>
                    <div className="text-[11px] font-mono text-sky-400">
                      {d.rack_code ? `${d.rack_code} 柜` : `机柜#${d.rack_id}`} {formatURange(d.start_u, d.u_height)}
                    </div>
                  </div>
                );
              case 'type':
                return (
                  <span className="text-slate-300 whitespace-nowrap">
                    {TYPE_LABEL[d.type] || d.type}
                  </span>
                );
              case 'status':
                return (
                  <div className="whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                      <span
                        className={
                          online === 'online'
                            ? 'text-emerald-400'
                            : online === 'offline'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }
                      >
                        {ONLINE_LABEL[online] || online}
                      </span>
                    </div>
                    {(health === 'warning' || health === 'critical') && (
                      <div
                        className={`text-[11px] mt-0.5 ${
                          health === 'critical' ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      >
                        {HEALTH_LABEL[health]}
                      </div>
                    )}
                  </div>
                );
              case 'power': {
                const eff = getEffectivePower(d);
                if (eff.watts === null) {
                  return <span className="text-slate-500">—</span>;
                }
                const sourceLabel = formatPowerSourceLabel(eff.source);
                const tipParts = [`来源：${sourceLabel}`];
                if (t?.power_avg_watts != null) {
                  tipParts.push(`均值 ${formatPowerWatts(t.power_avg_watts)}`);
                }
                if (t?.power_peak_watts != null) {
                  tipParts.push(`峰值 ${formatPowerWatts(t.power_peak_watts)}`);
                }
                if (t?.power_capacity_watts != null) {
                  tipParts.push(`额定 ${formatPowerWatts(t.power_capacity_watts)}`);
                }
                return (
                  <div className="whitespace-nowrap" title={tipParts.join(' / ')}>
                    <div className="font-mono text-slate-200">{formatPowerWatts(eff.watts)}</div>
                    <div className="text-[11px] text-slate-400">{sourceLabel}</div>
                  </div>
                );
              }
              case 'ip':
                return (
                  <div className="whitespace-nowrap font-mono text-xs">
                    {d.type === 'storage' ? (
                      <>
                        <div className="text-slate-200">
                          {d.mgmt_ip ? <span className="text-slate-500 mr-1">SP-1</span> : null}
                          {d.mgmt_ip || '—'}
                        </div>
                        {d.sp_b_ip && (
                          <div className="text-[11px] text-amber-300/80">SP-2 {d.sp_b_ip}</div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="text-slate-200">{d.mgmt_ip || '—'}</div>
                        {d.bmc_ip && <div className="text-[11px] text-slate-500">BMC {d.bmc_ip}</div>}
                      </>
                    )}
                  </div>
                );
              case 'vendor_model':
                return (
                  <div className="max-w-[180px]">
                    <div className="text-slate-200 truncate" title={[d.vendor, d.model].filter(Boolean).join(' ')}>
                      {d.vendor || '—'}
                    </div>
                    {d.model && (
                      <div className="text-[11px] text-slate-400 truncate" title={d.model}>
                        {d.model}
                      </div>
                    )}
                  </div>
                );
              case 'hardware':
                return (
                  <div className="max-w-[180px]">
                    <div className="font-mono text-slate-200 whitespace-nowrap">
                      {hwParts.length > 0 ? hwParts.join(' / ') : '—'}
                    </div>
                    {t?.cpu_model && (
                      <div className="text-[11px] text-slate-500 truncate" title={t.cpu_model}>
                        {t.cpu_model}
                      </div>
                    )}
                  </div>
                );
              case 'temp':
                return (
                  <div className="whitespace-nowrap font-mono">
                    {t?.max_temp_c != null && t.max_temp_c > 0 ? (
                      <span className={t.max_temp_c >= 70 ? 'text-rose-400' : 'text-amber-300'}>
                        {Math.round(t.max_temp_c)}°C
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                    {t?.inlet_temp_c != null && t.inlet_temp_c > 0 && (
                      <div className="text-[11px] text-slate-500">
                        进风 {Math.round(t.inlet_temp_c)}°C
                      </div>
                    )}
                  </div>
                );
              case 'os':
                return (
                  <div className="max-w-[160px]">
                    <div className="truncate text-slate-300" title={t?.os_info || ''}>
                      {t?.os_info || '—'}
                    </div>
                    {d.type === 'server' && t?.mcloud_version && (
                      <span
                        title={`MCloud 版本：${t.mcloud_version}`}
                        className="inline-flex items-center mt-0.5 px-1.5 h-4 rounded-full border text-[10px] font-mono text-violet-300 bg-violet-500/15 border-violet-500/35"
                      >
                        {t.mcloud_version.includes('_') ? t.mcloud_version : `MCloud ${t.mcloud_version}`}
                      </span>
                    )}
                  </div>
                );
              case 'owner':
                return <span className="whitespace-nowrap text-slate-300">{d.owner || '—'}</span>;
              case 'tags':
                return (
                  <div className="max-w-[180px]">
                    {d.tags && d.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {d.tags.map((tag) => (
                          <span
                            key={tag.id}
                            className="text-[11px] rounded px-1.5 py-[1px] font-medium whitespace-nowrap"
                            style={{
                              background: `${tag.color}22`,
                              color: tag.color,
                              border: `1px solid ${tag.color}66`,
                            }}
                          >
                            {tag.name}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </div>
                );
              case 'sn':
                return <span className="whitespace-nowrap font-mono text-xs text-slate-300">{d.serial_number || '—'}</span>;
              case 'asset_tag':
                return <span className="whitespace-nowrap font-mono text-xs text-slate-300">{d.asset_tag || '—'}</span>;
              case 'notes':
                return (
                  <div className="max-w-[180px] truncate text-slate-400" title={d.notes || ''}>
                    {d.notes || '—'}
                  </div>
                );
              case 'created_at':
                return <span className="whitespace-nowrap font-mono text-slate-400">{formatDateTime(d.created_at)}</span>;
              case 'actions':
                return (
                  <div
                    data-tour={d._idx === 1 ? 'devices-row-actions' : undefined}
                    className="inline-flex items-center gap-1 whitespace-nowrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 px-2 min-w-0 text-[11px] text-slate-300 hover:text-slate-100"
                      startContent={<ExternalLink className="w-3 h-3" />}
                      onPress={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                    >
                      详情
                    </Button>
                    {canWrite && (
                      <>
                        <Button
                          size="sm"
                          variant="light"
                          className="h-6 px-2 min-w-0 text-[11px] text-slate-300 hover:text-sky-300"
                          startContent={<ArrowRightLeft className="w-3 h-3" />}
                          onPress={() => setMoveTarget(d)}
                        >
                          迁移
                        </Button>
                        <Button
                          size="sm"
                          variant="light"
                          className="h-6 px-2 min-w-0 text-[11px] text-amber-400 hover:text-amber-300"
                          startContent={<PackageMinus className="w-3 h-3" />}
                          onPress={() => setUnmountTarget(d)}
                        >
                          下架
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 px-2 min-w-0 text-[11px] text-sky-400 hover:text-sky-300"
                      startContent={<Box className="w-3 h-3" />}
                      onPress={() => onLocateDevice(d.id, d.rack_id, '3d')}
                    >
                      3D 定位
                    </Button>
                  </div>
                );
            }
          };

          return (
            <ResizableTable
              key={colSig}
              storageKey={`devices-table-${colSig}`}
              aria-label="设备总览表"
              radius="lg"
              classNames={MANAGEMENT_TABLE_CLASSNAMES}
            >
              <TableHeader columns={visibleCols}>
                {(col) => (
                  <TableColumn key={col.key} className={col.className}>
                    {col.key === 'power' ? (
                      <button
                        type="button"
                        onClick={togglePowerSort}
                        className="inline-flex items-center gap-1 hover:text-sky-400 transition-colors"
                        title="点击按功耗排序"
                      >
                        <span>{col.label}</span>
                        {powerSort === 'desc' ? (
                          <ArrowDown className="w-3.5 h-3.5 text-sky-400" />
                        ) : powerSort === 'asc' ? (
                          <ArrowUp className="w-3.5 h-3.5 text-sky-400" />
                        ) : (
                          <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" />
                        )}
                      </button>
                    ) : (
                      col.label
                    )}
                  </TableColumn>
                )}
              </TableHeader>
              <TableBody
                emptyContent={loading ? '加载中...' : '暂无符合条件的设备记录'}
                items={filtered.map((d, idx) => ({ ...d, _idx: idx + 1 }))}
              >
                {(d) => (
                  <TableRow
                    key={d.id}
                    onClick={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                    className="cursor-pointer transition-colors"
                  >
                    {(columnKey) => (
                      <TableCell>
                        {renderCell(d, columnKey as DeviceColumnKey)}
                      </TableCell>
                    )}
                  </TableRow>
                )}
              </TableBody>
            </ResizableTable>
          );
        })()}
      </div>

      <DeviceMoveModal
        isOpen={Boolean(moveTarget)}
        onClose={() => setMoveTarget(null)}
        device={moveTarget}
        onMoved={async (res) => {
          await load(mountView);
          onDataMutated?.();
          const unlinkNote =
            res.unlinked_count > 0 ? `，已断开 ${res.unlinked_count} 条连线` : '';
          setToast({
            id: Date.now(),
            message: `已将「${res.device_name}」迁移至 ${res.to_rack_code} U${res.to_start_u}${unlinkNote}`,
          });
        }}
      />

      <DeviceUnmountModal
        isOpen={Boolean(unmountTarget)}
        onClose={() => setUnmountTarget(null)}
        device={unmountTarget}
        onSuccess={async (res) => {
          await load(mountView);
          onDataMutated?.();
          const unlinkNote =
            res.unlinked_count > 0 ? `，已断开 ${res.unlinked_count} 条连线` : '';
          setToast({
            id: Date.now(),
            message: `已下架设备「${res.device_name}」${unlinkNote}`,
          });
        }}
      />

      <DeviceMountModal
        isOpen={Boolean(mountTarget)}
        onClose={() => setMountTarget(null)}
        device={mountTarget}
        onSuccess={async (res) => {
          await load(mountView);
          onDataMutated?.();
          setToast({
            id: Date.now(),
            message: `已将「${res.device_name}」重新上架至 ${res.rack_code} ${formatURange(res.start_u, res.u_height)}`,
          });
        }}
      />

      <DeviceModal
        isOpen={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        rackId={0}
        rackCode=""
        totalU={42}
        editingDevice={editTarget}
        onSave={async (payload) => {
          if (!editTarget) return;
          await api.updateDevice(editTarget.id, payload);
          await load(mountView);
          onDataMutated?.();
          setToast({
            id: Date.now(),
            message: `已保存设备「${payload.name || editTarget.name}」的修改`,
          });
        }}
      />

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="确认删除设备"
        message={
          deleteTarget
            ? `确定永久删除已下架设备「${deleteTarget.name}」吗？该操作不可恢复。`
            : ''
        }
        confirmLabel="确认删除"
        confirmColor="danger"
        onConfirm={handleDeleteUnmounted}
        onClose={() => setDeleteTarget(null)}
      />

      <UndoToast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
