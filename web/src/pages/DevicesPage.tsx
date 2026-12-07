import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Chip,
  Input,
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
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import { api } from '../api/client';
import { Device, DeviceType, Role } from '../types';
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

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

export function DevicesPage({
  role = 'viewer',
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

        <Input
          size="sm"
          isClearable
          placeholder="搜索设备名 / 主机名 / IP / 机柜 / 型号 / SN / 资产号 / 使用人 / 备注"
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

        <div className="ml-auto flex items-center gap-2">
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
        <ResizableTable
          aria-label="设备总览表"
          radius="lg"
          classNames={MANAGEMENT_TABLE_CLASSNAMES}
        >
          <TableHeader>
            <TableColumn className="w-12 text-center">序号</TableColumn>
            <TableColumn>设备名称</TableColumn>
            <TableColumn>位置</TableColumn>
            <TableColumn>类型</TableColumn>
            <TableColumn>状态</TableColumn>
            <TableColumn>IP 地址</TableColumn>
            <TableColumn>厂商 / 型号</TableColumn>
            <TableColumn>硬件配置</TableColumn>
            <TableColumn>温度</TableColumn>
            <TableColumn>系统</TableColumn>
            <TableColumn>使用人</TableColumn>
            <TableColumn>标签</TableColumn>
            <TableColumn>SN / 资产号</TableColumn>
            <TableColumn>备注</TableColumn>
            <TableColumn>创建时间</TableColumn>
            <TableColumn className="text-center">操作</TableColumn>
          </TableHeader>
          <TableBody
            emptyContent={loading ? '加载中...' : '暂无符合条件的设备记录'}
            items={filtered.map((d, idx) => ({ ...d, _idx: idx + 1 }))}
          >
            {(d) => {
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

              return (
                <TableRow
                  key={d.id}
                  onClick={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                  className="cursor-pointer transition-colors"
                >
                  <TableCell className="text-center font-mono text-slate-400 whitespace-nowrap">{d._idx}</TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap">
                    <div className="font-medium text-slate-100">{d.name}</div>
                    {d.hostname && (
                      <div className="text-[10px] font-mono text-slate-500">{d.hostname}</div>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap text-slate-300">
                    <div>{d.row_name || '—'}</div>
                    <div className="text-[10px] font-mono text-sky-400">
                      {d.rack_code ? `${d.rack_code} 柜` : `机柜#${d.rack_id}`} · {formatURange(d.start_u, d.u_height)}
                    </div>
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap">
                    <Chip size="sm" variant="flat" color={TYPE_COLOR[d.type] || 'default'} className="h-5 text-[10px]">
                      {TYPE_LABEL[d.type] || d.type}
                    </Chip>
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap">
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
                        className={`text-[10px] mt-0.5 ${
                          health === 'critical' ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      >
                        {HEALTH_LABEL[health]}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
                    {d.type === 'storage' ? (
                      <>
                        <div className="text-slate-200">
                          {d.mgmt_ip ? <span className="text-slate-500 mr-1">SP-1</span> : null}
                          {d.mgmt_ip || '—'}
                        </div>
                        {d.sp_b_ip && (
                          <div className="text-[10px] text-amber-300/80">SP-2 {d.sp_b_ip}</div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="text-slate-200">{d.mgmt_ip || '—'}</div>
                        {d.bmc_ip && <div className="text-[10px] text-slate-500">BMC {d.bmc_ip}</div>}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 max-w-[180px]">
                    <div className="text-slate-200 truncate" title={[d.vendor, d.model].filter(Boolean).join(' ')}>
                      {d.vendor || '—'}
                    </div>
                    {d.model && (
                      <div className="text-[10px] text-slate-400 truncate" title={d.model}>
                        {d.model}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 max-w-[180px]">
                    <div className="font-mono text-slate-200 whitespace-nowrap">
                      {hwParts.length > 0 ? hwParts.join(' / ') : '—'}
                    </div>
                    {t?.cpu_model && (
                      <div className="text-[10px] text-slate-500 truncate" title={t.cpu_model}>
                        {t.cpu_model}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap font-mono">
                    {t?.max_temp_c != null && t.max_temp_c > 0 ? (
                      <span className={t.max_temp_c >= 70 ? 'text-rose-400' : 'text-amber-300'}>
                        {Math.round(t.max_temp_c)}°C
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                    {t?.inlet_temp_c != null && t.inlet_temp_c > 0 && (
                      <div className="text-[10px] text-slate-500">
                        进风 {Math.round(t.inlet_temp_c)}°C
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2 max-w-[160px]">
                    <div className="truncate text-slate-300" title={t?.os_info || ''}>
                      {t?.os_info || '—'}
                    </div>
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap text-slate-300">
                    {d.owner || '—'}
                  </TableCell>
                  <TableCell className="px-3 py-2 max-w-[180px]">
                    {d.tags && d.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {d.tags.map((tag) => (
                          <span
                            key={tag.id}
                            className="text-[10px] rounded px-1.5 py-[1px] font-medium whitespace-nowrap"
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
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
                    <div className="text-slate-300">{d.serial_number || '—'}</div>
                    {d.asset_tag && <div className="text-[10px] text-slate-500">{d.asset_tag}</div>}
                  </TableCell>
                  <TableCell className="px-3 py-2 max-w-[180px]">
                    <div className="truncate text-slate-400" title={d.notes || ''}>
                      {d.notes || '—'}
                    </div>
                  </TableCell>
                  <TableCell className="px-3 py-2 whitespace-nowrap font-mono text-slate-400">
                    {formatDateTime(d.created_at)}
                  </TableCell>
                  <TableCell
                    className="px-3 py-2 whitespace-nowrap text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="flat"
                        className="h-6 px-2 min-w-0 text-[11px] bg-slate-800 text-slate-200"
                        startContent={<ExternalLink className="w-3 h-3" />}
                        onPress={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                      >
                        详情
                      </Button>
                      {role === 'admin' && (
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
                  </TableCell>
                </TableRow>
              );
            }}
          </TableBody>
        </ResizableTable>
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
