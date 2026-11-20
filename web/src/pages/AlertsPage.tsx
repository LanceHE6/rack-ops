import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
} from '@heroui/react';
import {
  AlertTriangle,
  Box,
  Cable,
  ExternalLink,
  HardDrive,
  Info,
  RefreshCw,
  Search,
  ServerCrash,
  Thermometer,
  WifiOff,
} from 'lucide-react';
import { api } from '../api/client';
import { CablingLinkRow, Device, DiskDetail, TempReading } from '../types';

interface Props {
  onLocateDevice: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
  onOpenCabling: () => void;
}

type AlertSeverity = 'critical' | 'warning';
type AlertCategory = 'offline' | 'temp' | 'hardware' | 'link_fault';

interface AlertItem {
  id: string;
  severity: AlertSeverity;
  categories: AlertCategory[];
  primaryCategory: AlertCategory;
  title: string;
  subtitle: string;
  rowName: string;
  rackCode: string;
  rackId?: number;
  deviceId?: number;
  uRange: string;
  ipText: string;
  tempText: string;
  reasons: string[];
  updatedAt?: string;
  kind: 'device' | 'link';
  device?: Device;
  link?: CablingLinkRow;
}

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  offline: '设备离线',
  temp: '高温告警',
  hardware: '硬件/系统异常',
  link_fault: '链路故障',
};

const TEMP_GROUP_LABEL: Record<string, string> = {
  inlet: '进风口',
  exhaust: '出风口',
  cpu: 'CPU',
  memory: '内存',
  psu: '电源',
  board: '主板',
  other: '其他',
};

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

function isAbnormalStatus(status?: string): boolean {
  if (!status) return false;
  const s = status.trim().toLowerCase();
  return s !== '' && s !== 'ok' && s !== 'normal';
}

function deriveDeviceAlert(d: Device): AlertItem | null {
  const t = d.telemetry;
  if (!t) return null;

  const isOffline = t.online_status === 'offline';
  const isCritical = t.health_status === 'critical';
  const isWarning = t.health_status === 'warning';
  if (!isCritical && !isWarning && !isOffline) {
    return null;
  }

  const severity: AlertSeverity = isCritical || isOffline ? 'critical' : 'warning';
  const categories: AlertCategory[] = [];
  const reasons: string[] = [];

  if (isOffline) {
    categories.push('offline');
    reasons.push(t.last_error ? `离线 / 连接失败：${t.last_error}` : '设备离线（探测无响应）');
  }

  if (t.max_temp_c != null && t.max_temp_c >= 60) {
    categories.push('temp');
    const levelText = t.max_temp_c >= 75 ? '严重高温 (>=75°C)' : '高温预警 (>=60°C)';
    reasons.push(`${levelText}：最高 ${Math.round(t.max_temp_c * 10) / 10}°C`);
  }

  const abnormalTemps = (t.temps || []).filter((item) => isAbnormalStatus(item.status));
  if (abnormalTemps.length > 0) {
    if (!categories.includes('temp')) categories.push('temp');
    reasons.push(
      `温度传感器异常：${abnormalTemps
        .slice(0, 3)
        .map((x) => `${x.name}(${Math.round(x.value)}°C/${x.status})`)
        .join('、')}${abnormalTemps.length > 3 ? ` 等 ${abnormalTemps.length} 项` : ''}`
    );
  }

  const abnormalDisks = (t.disk_details || []).filter((disk) => isAbnormalStatus(disk.health));
  if (abnormalDisks.length > 0) {
    categories.push('hardware');
    reasons.push(
      `物理磁盘异常：${abnormalDisks
        .slice(0, 3)
        .map((disk) => `${disk.name}${disk.model ? `(${disk.model})` : ''}:${disk.health}`)
        .join('、')}${abnormalDisks.length > 3 ? ` 等 ${abnormalDisks.length} 块` : ''}`
    );
  }

  if (categories.length === 0) {
    categories.push('hardware');
    reasons.push(
      t.last_error
        ? `硬件/带外健康状态为 ${t.health_status}：${t.last_error}`
        : `带外 Redfish 健康状态上报为 ${t.health_status}（请检查电源/风扇/RAID/BMC 事件日志）`
    );
  } else if (!isOffline && t.last_error) {
    reasons.push(`附加信息：${t.last_error}`);
  }

  const primaryCategory: AlertCategory = categories.includes('offline')
    ? 'offline'
    : categories.includes('temp')
    ? 'temp'
    : 'hardware';

  const ips = [d.mgmt_ip, d.bmc_ip].filter(Boolean).join(' / ');
  const tempParts: string[] = [];
  if (t.max_temp_c != null && t.max_temp_c > 0) {
    tempParts.push(`最高 ${Math.round(t.max_temp_c * 10) / 10}°C`);
  }
  if (t.inlet_temp_c != null && t.inlet_temp_c > 0) {
    tempParts.push(`进风 ${Math.round(t.inlet_temp_c * 10) / 10}°C`);
  }

  return {
    id: `dev-${d.id}`,
    severity,
    categories,
    primaryCategory,
    title: d.name,
    subtitle: [d.vendor, d.model].filter(Boolean).join(' ') || d.hostname || d.type,
    rowName: d.row_name || '',
    rackCode: d.rack_code || '',
    rackId: d.rack_id,
    deviceId: d.id,
    uRange: formatURange(d.start_u, d.u_height),
    ipText: ips || '--',
    tempText: tempParts.join(' · ') || '--',
    reasons,
    updatedAt: t.last_collected_at,
    kind: 'device',
    device: d,
  };
}

function deriveLinkAlert(l: CablingLinkRow): AlertItem {
  const endpointA = `${l.a_device_name}:${l.a_port_name}`;
  const endpointB = l.b_port_id
    ? `${l.b_device_name || ''}:${l.b_port_name || ''}`
    : l.b_external || '外部端点';
  const details = [
    `链路类型：${l.cable_kind}`,
    l.cable_label ? `标签：${l.cable_label}` : '',
    l.note ? `备注：${l.note}` : '',
  ].filter(Boolean);

  return {
    id: `link-${l.id}`,
    severity: 'critical',
    categories: ['link_fault'],
    primaryCategory: 'link_fault',
    title: `${endpointA} ↔ ${endpointB}`,
    subtitle: '端口链路人工标记为故障 (fault)',
    rowName: '',
    rackCode: [l.a_rack_code, l.b_rack_code].filter(Boolean).join(' ↔ '),
    rackId: l.a_rack_id,
    deviceId: l.a_device_id,
    uRange: '--',
    ipText: l.cable_label || '--',
    tempText: '--',
    reasons: details.length > 0 ? details : ['网口接线状态标记为故障 (fault)'],
    kind: 'link',
    link: l,
  };
}

export function AlertsPage({ onLocateDevice, onOpenCabling }: Props) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [keyword, setKeyword] = useState('');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [rowFilter, setRowFilter] = useState('all');
  const [detailAlert, setDetailAlert] = useState<AlertItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [devList, linkList] = await Promise.all([api.getAllDevices(), api.listLinks()]);
      setDevices(devList || []);
      setLinks(linkList || []);
    } catch (err: any) {
      setError(err?.message || '告警信息加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const allAlerts = useMemo<AlertItem[]>(() => {
    const items: AlertItem[] = [];
    for (const d of devices) {
      const item = deriveDeviceAlert(d);
      if (item) items.push(item);
    }
    for (const l of links) {
      if (l.status === 'fault') {
        items.push(deriveLinkAlert(l));
      }
    }
    items.sort((a, b) => {
      if (a.severity !== b.severity) {
        return a.severity === 'critical' ? -1 : 1;
      }
      if (a.rowName !== b.rowName) return a.rowName.localeCompare(b.rowName, 'zh-CN');
      if (a.rackCode !== b.rackCode) return a.rackCode.localeCompare(b.rackCode, 'zh-CN');
      return a.title.localeCompare(b.title, 'zh-CN');
    });
    return items;
  }, [devices, links]);

  const rowOptions = useMemo(() => {
    const names = Array.from(
      new Set(allAlerts.map((a) => a.rowName).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    return [{ key: 'all', label: '全部机排' }, ...names.map((n) => ({ key: n, label: n }))];
  }, [allAlerts]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return allAlerts.filter((item) => {
      if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
      if (
        categoryFilter !== 'all' &&
        !item.categories.includes(categoryFilter as AlertCategory)
      ) {
        return false;
      }
      if (rowFilter !== 'all' && item.rowName !== rowFilter) return false;
      if (!kw) return true;
      const fields = [
        item.title,
        item.subtitle,
        item.rowName,
        item.rackCode,
        item.uRange,
        item.ipText,
        ...item.reasons,
      ];
      return fields.filter(Boolean).some((v) => v.toLowerCase().includes(kw));
    });
  }, [allAlerts, keyword, severityFilter, categoryFilter, rowFilter]);

  const summary = useMemo(() => {
    let critical = 0;
    let warning = 0;
    let offline = 0;
    let temp = 0;
    let hardware = 0;
    let linkFault = 0;
    for (const item of filtered) {
      if (item.severity === 'critical') critical += 1;
      else warning += 1;
      if (item.categories.includes('offline')) offline += 1;
      if (item.categories.includes('temp')) temp += 1;
      if (item.categories.includes('hardware')) hardware += 1;
      if (item.categories.includes('link_fault')) linkFault += 1;
    }
    return { critical, warning, offline, temp, hardware, linkFault };
  }, [filtered]);

  const renderCategoryBadge = (cat: AlertCategory) => {
    switch (cat) {
      case 'offline':
        return (
          <Chip
            key={cat}
            size="sm"
            variant="flat"
            color="danger"
            className="h-5 text-[10px]"
            startContent={<WifiOff className="w-3 h-3 ml-0.5" />}
          >
            {CATEGORY_LABEL[cat]}
          </Chip>
        );
      case 'temp':
        return (
          <Chip
            key={cat}
            size="sm"
            variant="flat"
            color="warning"
            className="h-5 text-[10px]"
            startContent={<Thermometer className="w-3 h-3 ml-0.5" />}
          >
            {CATEGORY_LABEL[cat]}
          </Chip>
        );
      case 'link_fault':
        return (
          <Chip
            key={cat}
            size="sm"
            variant="flat"
            color="danger"
            className="h-5 text-[10px]"
            startContent={<Cable className="w-3 h-3 ml-0.5" />}
          >
            {CATEGORY_LABEL[cat]}
          </Chip>
        );
      default:
        return (
          <Chip
            key={cat}
            size="sm"
            variant="flat"
            color="secondary"
            className="h-5 text-[10px]"
            startContent={<HardDrive className="w-3 h-3 ml-0.5" />}
          >
            {CATEGORY_LABEL[cat]}
          </Chip>
        );
    }
  };

  const sortedTemps = useMemo<TempReading[]>(() => {
    const temps = detailAlert?.device?.telemetry?.temps || [];
    return [...temps].sort((a, b) => {
      const aBad = isAbnormalStatus(a.status) || a.value >= 60 ? 1 : 0;
      const bBad = isAbnormalStatus(b.status) || b.value >= 60 ? 1 : 0;
      if (aBad !== bBad) return bBad - aBad;
      return b.value - a.value;
    });
  }, [detailAlert]);

  const sortedDisks = useMemo<DiskDetail[]>(() => {
    const disks = detailAlert?.device?.telemetry?.disk_details || [];
    return [...disks].sort((a, b) => {
      const aBad = isAbnormalStatus(a.health) ? 1 : 0;
      const bBad = isAbnormalStatus(b.health) ? 1 : 0;
      if (aBad !== bBad) return bBad - aBad;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [detailAlert]);

  return (
    <div className="h-[calc(100vh-65px)] flex flex-col">
      {/* 顶部统计与筛选栏 */}
      <div className="flex flex-wrap items-center gap-2 px-5 py-2.5 border-b border-slate-800/60 bg-slate-950/60">
        <Chip
          size="sm"
          variant="flat"
          className="bg-slate-800/80 text-slate-200 h-6 text-[11px]"
          startContent={<AlertTriangle className="w-3 h-3 ml-1 text-amber-400" />}
        >
          共 {filtered.length} 条告警
        </Chip>
        <Chip size="sm" variant="flat" color="danger" className="h-6 text-[11px]">
          严重 {summary.critical}
        </Chip>
        <Chip size="sm" variant="flat" color="warning" className="h-6 text-[11px]">
          一般 {summary.warning}
        </Chip>
        <Chip size="sm" variant="flat" className="bg-slate-800/70 text-slate-300 h-6 text-[11px]">
          离线 {summary.offline} · 硬件 {summary.hardware} · 高温 {summary.temp} · 链路 {summary.linkFault}
        </Chip>

        <Input
          size="sm"
          isClearable
          placeholder="搜索设备名 / IP / 机柜 / 告警原因 / 端口"
          value={keyword}
          onValueChange={setKeyword}
          startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
          className="w-72 max-w-full ml-auto"
          classNames={{ inputWrapper: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
        />

        <Select
          disableAnimation
          size="sm"
          selectedKeys={[severityFilter]}
          onChange={(e) => setSeverityFilter(e.target.value || 'all')}
          className="w-32"
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
          aria-label="告警等级筛选"
        >
          <SelectItem key="all">全部等级</SelectItem>
          <SelectItem key="critical">严重告警</SelectItem>
          <SelectItem key="warning">一般告警</SelectItem>
        </Select>

        <Select
          disableAnimation
          size="sm"
          selectedKeys={[categoryFilter]}
          onChange={(e) => setCategoryFilter(e.target.value || 'all')}
          className="w-36"
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
          aria-label="告警类型筛选"
        >
          <SelectItem key="all">全部类型</SelectItem>
          <SelectItem key="offline">设备离线</SelectItem>
          <SelectItem key="hardware">硬件/系统异常</SelectItem>
          <SelectItem key="temp">高温告警</SelectItem>
          <SelectItem key="link_fault">链路故障</SelectItem>
        </Select>

        <Select
          disableAnimation
          size="sm"
          selectedKeys={[rowOptions.some((o) => o.key === rowFilter) ? rowFilter : 'all']}
          onChange={(e) => setRowFilter(e.target.value || 'all')}
          className="w-32"
          classNames={{ trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8' }}
          aria-label="机排筛选"
        >
          {rowOptions.map((opt) => (
            <SelectItem key={opt.key}>{opt.label}</SelectItem>
          ))}
        </Select>

        <Button
          size="sm"
          variant="flat"
          className="h-8 text-xs bg-slate-800 text-slate-200"
          startContent={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onPress={load}
        >
          刷新
        </Button>
      </div>

      {error && (
        <div className="mx-5 mt-3 px-3 py-2 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* 告警列表 */}
      <div className="flex-1 overflow-auto p-5">
        {filtered.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center text-slate-400 border border-dashed border-slate-800 rounded-xl bg-slate-900/30">
            <ServerCrash className="w-8 h-8 mb-2 text-slate-600" />
            <p className="text-sm font-medium text-slate-300">
              {loading ? '正在加载告警信息...' : '当前没有匹配的告警'}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              所有已监测设备运行正常，且无人工标记的故障链路
            </p>
          </div>
        ) : (
          <div className="border border-slate-800/80 rounded-xl overflow-hidden bg-slate-900/40">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                  <th className="py-2.5 px-3 font-semibold w-24">等级</th>
                  <th className="py-2.5 px-3 font-semibold w-44">告警类型</th>
                  <th className="py-2.5 px-3 font-semibold w-60">告警对象</th>
                  <th className="py-2.5 px-3 font-semibold w-40">位置</th>
                  <th className="py-2.5 px-3 font-semibold w-40">IP / 标识</th>
                  <th className="py-2.5 px-3 font-semibold w-32">温度</th>
                  <th className="py-2.5 px-3 font-semibold">告警详情 / 原因</th>
                  <th className="py-2.5 px-3 font-semibold w-36">采集时间</th>
                  <th className="py-2.5 px-3 font-semibold w-36 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr
                    key={item.id}
                    onClick={() => setDetailAlert(item)}
                    className="border-b border-slate-800/60 hover:bg-slate-800/40 transition-colors align-top cursor-pointer"
                  >
                    <td className="py-2.5 px-3">
                      <Chip
                        size="sm"
                        variant="dot"
                        color={item.severity === 'critical' ? 'danger' : 'warning'}
                        className="text-[11px]"
                      >
                        {item.severity === 'critical' ? '严重' : '告警'}
                      </Chip>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {item.categories.map((cat) => renderCategoryBadge(cat))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-100">{item.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{item.subtitle}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-300">
                      <div>{[item.rowName, item.rackCode].filter(Boolean).join(' · ') || '--'}</div>
                      {item.uRange !== '--' && (
                        <div className="text-[11px] text-slate-400">{item.uRange}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-300 break-all">
                      {item.ipText}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-300">
                      {item.tempText}
                    </td>
                    <td className="py-2.5 px-3">
                      <ul className="space-y-0.5 text-slate-200">
                        {item.reasons.map((r, idx) => (
                          <li key={idx} className="leading-relaxed break-words">
                            {r}
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '--'}
                    </td>
                    <td
                      className="py-2.5 px-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="flat"
                          className="h-6 min-w-0 px-2 text-[11px] bg-slate-800 text-slate-200"
                          startContent={<Info className="w-3 h-3" />}
                          onPress={() => setDetailAlert(item)}
                        >
                          详情
                        </Button>
                        {item.kind === 'device' && item.deviceId && item.rackId ? (
                          <Button
                            size="sm"
                            variant="flat"
                            color="primary"
                            className="h-6 min-w-0 px-2 text-[11px]"
                            startContent={<Box className="w-3 h-3" />}
                            onPress={() => onLocateDevice(item.deviceId!, item.rackId!, '3d')}
                          >
                            3D
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="flat"
                            color="warning"
                            className="h-6 min-w-0 px-2 text-[11px]"
                            startContent={<Cable className="w-3 h-3" />}
                            onPress={onOpenCabling}
                          >
                            网口接线
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 告警详情弹窗 */}
      <Modal
        isOpen={Boolean(detailAlert)}
        onClose={() => setDetailAlert(null)}
        size="3xl"
        scrollBehavior="inside"
        classNames={{
          base: 'bg-slate-900 border border-slate-700 text-slate-100',
          header: 'border-b border-slate-800',
          footer: 'border-t border-slate-800',
        }}
      >
        <ModalContent>
          {detailAlert && (
            <>
              <ModalHeader className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip
                    size="sm"
                    variant="dot"
                    color={detailAlert.severity === 'critical' ? 'danger' : 'warning'}
                    className="text-xs"
                  >
                    {detailAlert.severity === 'critical' ? '严重告警' : '一般告警'}
                  </Chip>
                  {detailAlert.categories.map((cat) => renderCategoryBadge(cat))}
                  <span className="text-base font-bold text-slate-100">{detailAlert.title}</span>
                </div>
                <p className="text-xs font-normal text-slate-400">{detailAlert.subtitle}</p>
              </ModalHeader>

              <ModalBody className="py-4 space-y-4 text-xs">
                {/* 告警原因与原始错误 */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                  <div className="text-slate-300 font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                    告警原因与诊断
                  </div>
                  <ul className="space-y-1 text-slate-200 list-disc pl-4">
                    {detailAlert.reasons.map((r, idx) => (
                      <li key={idx} className="leading-relaxed break-words">
                        {r}
                      </li>
                    ))}
                  </ul>
                  {detailAlert.device?.telemetry?.last_error && (
                    <div className="mt-2 pt-2 border-t border-slate-800/80">
                      <div className="text-[11px] text-slate-400 mb-1">原始报错（last_error）</div>
                      <pre className="p-2 rounded bg-rose-950/40 border border-rose-900/60 text-rose-200 font-mono text-[11px] whitespace-pre-wrap break-all">
                        {detailAlert.device.telemetry.last_error}
                      </pre>
                    </div>
                  )}
                </div>

                {/* 设备告警详情 */}
                {detailAlert.kind === 'device' && detailAlert.device && (
                  <>
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                      <div className="text-slate-300 font-semibold mb-2">设备位置与采集快照</div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
                        <div>
                          <span className="text-slate-400">机房位置：</span>
                          <span className="font-mono text-slate-200">
                            {[detailAlert.rowName, detailAlert.rackCode, detailAlert.uRange]
                              .filter(Boolean)
                              .join(' · ') || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">管理 IP：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.mgmt_ip || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">BMC IP：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.bmc_ip || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">在线状态：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.telemetry?.online_status || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">电源状态：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.telemetry?.power_state || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">健康状态：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.telemetry?.health_status || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">采集时间：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.updatedAt
                              ? new Date(detailAlert.updatedAt).toLocaleString()
                              : '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">固件版本：</span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.telemetry?.firmware_version || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">操作系统：</span>
                          <span className="text-slate-200">
                            {detailAlert.device.telemetry?.os_info || '--'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 温度传感器明细 */}
                    {(sortedTemps.length > 0 || detailAlert.tempText !== '--') && (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                            <Thermometer className="w-3.5 h-3.5 text-amber-400" />
                            温度传感器明细（{sortedTemps.length} 个）
                          </span>
                          <span className="font-mono text-slate-400">{detailAlert.tempText}</span>
                        </div>
                        {sortedTemps.length > 0 && (
                          <div className="max-h-44 overflow-auto border border-slate-800/80 rounded">
                            <table className="w-full text-left border-collapse text-[11px]">
                              <thead>
                                <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                                  <th className="py-1.5 px-2.5">传感器</th>
                                  <th className="py-1.5 px-2.5">分组</th>
                                  <th className="py-1.5 px-2.5">温度</th>
                                  <th className="py-1.5 px-2.5">状态</th>
                                </tr>
                              </thead>
                              <tbody>
                                {sortedTemps.map((temp, idx) => {
                                  const bad = isAbnormalStatus(temp.status) || temp.value >= 60;
                                  return (
                                    <tr
                                      key={`${temp.name}-${idx}`}
                                      className={`border-b border-slate-800/50 ${
                                        bad ? 'bg-rose-950/30 text-rose-200' : 'text-slate-300'
                                      }`}
                                    >
                                      <td className="py-1.5 px-2.5 font-mono">{temp.name}</td>
                                      <td className="py-1.5 px-2.5">
                                        {TEMP_GROUP_LABEL[temp.group || 'other'] || temp.group || '--'}
                                      </td>
                                      <td className="py-1.5 px-2.5 font-mono font-semibold">
                                        {Math.round(temp.value * 10) / 10}°C
                                      </td>
                                      <td className="py-1.5 px-2.5 font-mono">
                                        {temp.status || '--'}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 物理磁盘明细 */}
                    {(sortedDisks.length > 0 || (detailAlert.device.telemetry?.disk_count || 0) > 0) && (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                            <HardDrive className="w-3.5 h-3.5 text-sky-400" />
                            物理磁盘明细（{sortedDisks.length || detailAlert.device.telemetry?.disk_count} 块）
                          </span>
                          <span className="text-slate-400">
                            {detailAlert.device.telemetry?.disk_health_summary || ''}
                          </span>
                        </div>
                        {sortedDisks.length > 0 && (
                          <div className="max-h-48 overflow-auto border border-slate-800/80 rounded">
                            <table className="w-full text-left border-collapse text-[11px]">
                              <thead>
                                <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                                  <th className="py-1.5 px-2.5">盘位 / 名称</th>
                                  <th className="py-1.5 px-2.5">型号</th>
                                  <th className="py-1.5 px-2.5">序列号</th>
                                  <th className="py-1.5 px-2.5">容量 / 介质</th>
                                  <th className="py-1.5 px-2.5">健康状态</th>
                                </tr>
                              </thead>
                              <tbody>
                                {sortedDisks.map((disk, idx) => {
                                  const bad = isAbnormalStatus(disk.health);
                                  return (
                                    <tr
                                      key={`${disk.name || 'disk'}-${idx}`}
                                      className={`border-b border-slate-800/50 ${
                                        bad ? 'bg-rose-950/40 text-rose-200 font-semibold' : 'text-slate-300'
                                      }`}
                                    >
                                      <td className="py-1.5 px-2.5 font-mono">{disk.name || '--'}</td>
                                      <td className="py-1.5 px-2.5 font-mono">{disk.model || '--'}</td>
                                      <td className="py-1.5 px-2.5 font-mono">{disk.serial || '--'}</td>
                                      <td className="py-1.5 px-2.5 font-mono">
                                        {disk.size_gb ? `${disk.size_gb}GB` : '--'}
                                        {disk.media ? ` · ${disk.media}` : ''}
                                      </td>
                                      <td className="py-1.5 px-2.5 font-mono">
                                        {disk.health || '--'}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                {/* 链路故障详情 */}
                {detailAlert.kind === 'link' && detailAlert.link && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                    <div className="text-slate-300 font-semibold mb-2">故障链路详情</div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                      <div>
                        <span className="text-slate-400">本端设备/端口：</span>
                        <span className="font-mono text-slate-200">
                          {detailAlert.link.a_device_name} : {detailAlert.link.a_port_name}
                          {detailAlert.link.a_rack_code ? ` (${detailAlert.link.a_rack_code})` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">对端设备/端口：</span>
                        <span className="font-mono text-slate-200">
                          {detailAlert.link.b_port_id
                            ? `${detailAlert.link.b_device_name || ''} : ${detailAlert.link.b_port_name || ''}${
                                detailAlert.link.b_rack_code ? ` (${detailAlert.link.b_rack_code})` : ''
                              }`
                            : detailAlert.link.b_external || '外部端点'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">线缆类型：</span>
                        <span className="font-mono text-slate-200">{detailAlert.link.cable_kind}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">线缆标签：</span>
                        <span className="font-mono text-slate-200">
                          {detailAlert.link.cable_label || '--'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">长度：</span>
                        <span className="font-mono text-slate-200">
                          {detailAlert.link.length_m != null ? `${detailAlert.link.length_m} m` : '--'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">备注：</span>
                        <span className="text-slate-200">{detailAlert.link.note || '--'}</span>
                      </div>
                    </div>
                  </div>
                )}
              </ModalBody>

              <ModalFooter>
                <Button variant="flat" onPress={() => setDetailAlert(null)}>
                  关闭
                </Button>
                {detailAlert.kind === 'device' && detailAlert.deviceId && detailAlert.rackId ? (
                  <>
                    <Button
                      variant="flat"
                      className="bg-slate-800 text-slate-100"
                      startContent={<ExternalLink className="w-3.5 h-3.5" />}
                      onPress={() => {
                        const { deviceId, rackId } = detailAlert;
                        setDetailAlert(null);
                        onLocateDevice(deviceId!, rackId!, 'drawer');
                      }}
                    >
                      前往设备详情
                    </Button>
                    <Button
                      color="primary"
                      startContent={<Box className="w-3.5 h-3.5" />}
                      onPress={() => {
                        const { deviceId, rackId } = detailAlert;
                        setDetailAlert(null);
                        onLocateDevice(deviceId!, rackId!, '3d');
                      }}
                    >
                      3D 定位
                    </Button>
                  </>
                ) : (
                  <>
                    {detailAlert.deviceId && detailAlert.rackId && (
                      <Button
                        variant="flat"
                        className="bg-slate-800 text-slate-100"
                        startContent={<ExternalLink className="w-3.5 h-3.5" />}
                        onPress={() => {
                          const { deviceId, rackId } = detailAlert;
                          setDetailAlert(null);
                          onLocateDevice(deviceId!, rackId!, 'drawer');
                        }}
                      >
                        定位本端设备
                      </Button>
                    )}
                    <Button
                      color="warning"
                      startContent={<Cable className="w-3.5 h-3.5" />}
                      onPress={() => {
                        setDetailAlert(null);
                        onOpenCabling();
                      }}
                    >
                      前往网口接线
                    </Button>
                  </>
                )}
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  );
}
