import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Chip,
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
  ArrowRightLeft,
  Box,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  ExternalLink,
  GripVertical,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import { api } from '../api/client';
import { Device, DeviceType, Role, User } from '../types';
import { hasPermission } from '../utils/permissions';
import { DeviceMoveModal } from '../components/DeviceMoveModal';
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
  TOOLBAR_CHIP_CLASS,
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

const TYPE_COLOR: Record<DeviceType, 'primary' | 'success' | 'warning' | 'secondary'> = {
  server: 'primary',
  switch: 'success',
  storage: 'warning',
  other: 'secondary',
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

export function DevicesPage({
  role = 'viewer',
  currentUser,
  onLocateDevice,
  isActive = true,
  mutationVersion = 0,
  onDataMutated,
}: Props) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [moveTarget, setMoveTarget] = useState<Device | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const { runWithLoading } = useFullScreenLoading();

  const [keyword, setKeyword] = useState('');
  const [rowFilter, setRowFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [onlineFilter, setOnlineFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [colConfigs, setColConfigs] = useState<DeviceColumnConfig[]>(loadColConfigs);
  const [dragColKey, setDragColKey] = useState<DeviceColumnKey | null>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const list = await api.getAllDevices();
      setDevices(list || []);
    } catch (err: any) {
      setError(err?.message || '设备列表加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const lastMutationRef = useRef(mutationVersion);
  useEffect(() => {
    if (isActive && mutationVersion !== lastMutationRef.current) {
      lastMutationRef.current = mutationVersion;
      load();
    }
  }, [isActive, mutationVersion]);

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
    const kw = keyword.trim().toLowerCase();
    return devices.filter((d) => {
      if (rowFilter !== 'all' && (d.row_name || '') !== rowFilter) return false;
      if (typeFilter !== 'all' && d.type !== typeFilter) return false;
      const online = d.telemetry?.online_status || 'unknown';
      if (onlineFilter !== 'all' && online !== onlineFilter) return false;
      if (tagFilter !== 'all' && !(d.tags || []).some((t) => String(t.id) === tagFilter)) {
        return false;
      }
      if (!kw) return true;
      const fields = [
        d.name,
        d.hostname,
        d.mgmt_ip,
        d.sp_b_ip,
        d.bmc_ip,
        d.rack_code,
        d.row_name,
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
  }, [devices, keyword, rowFilter, typeFilter, onlineFilter, tagFilter]);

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
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadXlsx(`rackops-devices-${dateStr}.xlsx`, '设备总览', headers, rows);
  };

  return (
    <div className={PAGE_SHELL_CLASS}>
      {/* 顶部工具栏与筛选 */}
      <div className={PAGE_TOOLBAR_CLASS}>
        <Chip
          size="sm"
          variant="flat"
          className={TOOLBAR_CHIP_CLASS}
          startContent={<Server className="w-3 h-3 ml-1 text-sky-400" />}
        >
          共 {filtered.length} 台设备
        </Chip>
        <Chip size="sm" variant="flat" color="success" className="h-7 text-[11px]">
          在线 {onlineCount}
        </Chip>
        {alertCount > 0 && (
          <Chip size="sm" variant="flat" color="warning" className="h-7 text-[11px]">
            告警 {alertCount}
          </Chip>
        )}

        <div data-tour="devices-filters" className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            isClearable
            placeholder="搜索设备名 / IP / 机柜 / SN / 使用人"
            value={keyword}
            onValueChange={setKeyword}
            startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
            className="w-80 max-w-full"
            classNames={TOOLBAR_INPUT_CLASSNAMES}
          />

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
        </div>

        <div className="ml-auto flex items-center gap-2">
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
                  <div>
                    <div className="text-xs font-semibold text-slate-200">自定义表格字段</div>
                    <div className="text-[11px] text-slate-400">勾选显隐，拖拽或点箭头调整列顺序</div>
                  </div>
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
          <Button
            size="sm"
            variant="flat"
            className={TOOLBAR_REFRESH_BTN_CLASS}
            startContent={<RefreshCw className="w-3.5 h-3.5" />}
            onPress={() => runWithLoading(load, '正在刷新设备总览...')}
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
            导出 Excel (.xlsx)
          </Button>
        </div>
      </div>

      {error && <div className="px-5 py-2 text-xs text-rose-400">{error}</div>}

      {/* 设备总览表格 */}
      <div className={PAGE_CONTENT_CLASS}>
        {(() => {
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
                      {d.rack_code ? `${d.rack_code} 柜` : `机柜#${d.rack_id}`} · {formatURange(d.start_u, d.u_height)}
                    </div>
                  </div>
                );
              case 'type':
                return (
                  <Chip size="sm" variant="flat" color={TYPE_COLOR[d.type] || 'default'} className="h-5 text-[11px]">
                    {TYPE_LABEL[d.type] || d.type}
                  </Chip>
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
                      variant="flat"
                      className="h-6 px-2 min-w-0 text-[11px] bg-slate-800 text-slate-200"
                      startContent={<ExternalLink className="w-3 h-3" />}
                      onPress={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                    >
                      详情
                    </Button>
                    {(currentUser ? hasPermission(currentUser, 'device:write') : role === 'admin') && (
                      <Button
                        size="sm"
                        variant="flat"
                        color="secondary"
                        className="h-6 px-2 min-w-0 text-[11px]"
                        startContent={<ArrowRightLeft className="w-3 h-3" />}
                        onPress={() => setMoveTarget(d)}
                      >
                        迁移
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="flat"
                      color="primary"
                      className="h-6 px-2 min-w-0 text-[11px]"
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
                    {col.label}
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
          await load();
          onDataMutated?.();
          const unlinkNote =
            res.unlinked_count > 0 ? `，已断开 ${res.unlinked_count} 条连线` : '';
          setToast({
            id: Date.now(),
            message: `已将「${res.device_name}」迁移至 ${res.to_rack_code} U${res.to_start_u}${unlinkNote}`,
          });
        }}
      />

      <UndoToast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
