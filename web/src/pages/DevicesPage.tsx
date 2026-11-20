import React, { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Input, Select, SelectItem } from '@heroui/react';
import {
  Box,
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import { api } from '../api/client';
import { Device, DeviceType } from '../types';
import { downloadXlsx, XlsxCellValue } from '../utils/xlsx';

interface Props {
  onLocateDevice: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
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

export function DevicesPage({ onLocateDevice }: Props) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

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
      '管理IP',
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
      ];
    });
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadXlsx(`rackops-devices-${dateStr}.xlsx`, '设备总览', headers, rows);
  };

  return (
    <div className="h-[calc(100vh-65px)] flex flex-col">
      {/* 顶部工具栏与筛选 */}
      <div className="flex flex-wrap items-center gap-2 px-5 py-2.5 border-b border-slate-800/60 bg-slate-950/60">
        <Chip
          size="sm"
          variant="flat"
          className="bg-slate-800/80 text-slate-300 h-6 text-[11px]"
          startContent={<Server className="w-3 h-3 ml-1 text-sky-400" />}
        >
          共 {filtered.length} 台设备
        </Chip>
        <Chip size="sm" variant="flat" color="success" className="h-6 text-[11px]">
          在线 {onlineCount}
        </Chip>
        {alertCount > 0 && (
          <Chip size="sm" variant="flat" color="warning" className="h-6 text-[11px]">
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
          classNames={{ inputWrapper: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
        />

        <Select
          disableAnimation
          size="sm"
          selectedKeys={[rowOptions.some((o) => o.key === rowFilter) ? rowFilter : 'all']}
          onChange={(e) => setRowFilter(e.target.value || 'all')}
          className="w-36"
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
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
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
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
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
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
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
          aria-label="标签筛选"
        >
          {tagOptions.map((opt) => (
            <SelectItem key={opt.key}>{opt.label}</SelectItem>
          ))}
        </Select>

        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="light"
            startContent={<RefreshCw className="w-3.5 h-3.5" />}
            onPress={load}
            isLoading={loading}
          >
            刷新
          </Button>
          <Button
            size="sm"
            color="primary"
            variant="flat"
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
      <div className="flex-1 overflow-auto">
        <table className="w-full text-xs border-collapse">
          <thead className="sticky top-0 z-10 bg-slate-950 border-b border-slate-800 text-slate-400">
            <tr>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">设备名称</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">位置</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">类型</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">状态</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">IP 地址</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">厂商 / 型号</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">硬件配置</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">温度</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">系统</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">使用人</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">标签</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">SN / 资产号</th>
              <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">备注</th>
              <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((d) => {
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
                <tr
                  key={d.id}
                  onClick={() => onLocateDevice(d.id, d.rack_id, 'drawer')}
                  className="border-b border-slate-800/60 hover:bg-slate-900/60 cursor-pointer transition-colors"
                >
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="font-medium text-slate-100">{d.name}</div>
                    {d.hostname && (
                      <div className="text-[10px] font-mono text-slate-500">{d.hostname}</div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-300">
                    <div>{d.row_name || '—'}</div>
                    <div className="text-[10px] font-mono text-sky-400">
                      {d.rack_code ? `${d.rack_code} 柜` : `机柜#${d.rack_id}`} · {formatURange(d.start_u, d.u_height)}
                    </div>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Chip size="sm" variant="flat" color={TYPE_COLOR[d.type] || 'default'} className="h-5 text-[10px]">
                      {TYPE_LABEL[d.type] || d.type}
                    </Chip>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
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
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
                    <div className="text-slate-200">{d.mgmt_ip || '—'}</div>
                    {d.bmc_ip && <div className="text-[10px] text-slate-500">BMC {d.bmc_ip}</div>}
                  </td>
                  <td className="px-3 py-2 max-w-[180px]">
                    <div className="text-slate-200 truncate" title={[d.vendor, d.model].filter(Boolean).join(' ')}>
                      {d.vendor || '—'}
                    </div>
                    {d.model && (
                      <div className="text-[10px] text-slate-400 truncate" title={d.model}>
                        {d.model}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 max-w-[180px]">
                    <div className="font-mono text-slate-200 whitespace-nowrap">
                      {hwParts.length > 0 ? hwParts.join(' / ') : '—'}
                    </div>
                    {t?.cpu_model && (
                      <div className="text-[10px] text-slate-500 truncate" title={t.cpu_model}>
                        {t.cpu_model}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap font-mono">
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
                  </td>
                  <td className="px-3 py-2 max-w-[160px]">
                    <div className="truncate text-slate-300" title={t?.os_info || ''}>
                      {t?.os_info || '—'}
                    </div>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-300">
                    {d.owner || '—'}
                  </td>
                  <td className="px-3 py-2 max-w-[180px]">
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
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
                    <div className="text-slate-300">{d.serial_number || '—'}</div>
                    {d.asset_tag && <div className="text-[10px] text-slate-500">{d.asset_tag}</div>}
                  </td>
                  <td className="px-3 py-2 max-w-[180px]">
                    <div className="truncate text-slate-400" title={d.notes || ''}>
                      {d.notes || '—'}
                    </div>
                  </td>
                  <td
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
                  </td>
                </tr>
              );
            })}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={14} className="text-center py-12 text-slate-500">
                  暂无符合条件的设备记录
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
