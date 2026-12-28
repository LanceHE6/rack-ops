import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@heroui/react';
import { ResizableTable } from '../components/ResizableTable';
import {
  AlertTriangle,
  Box,
  Cable,
  ExternalLink,
  HardDrive,
  Info,
  KeyRound,
  BellOff,
  CheckCircle2,
  RotateCcw,
  RefreshCw,
  Search,
  Thermometer,
  WifiOff,
} from 'lucide-react';
import { api } from '../api/client';
import { CablingLinkRow, Device, DiskDetail, IgnoredAlert, ResolvedAlert, Role, TempReading, User } from '../types';
import { hasPermission } from '../utils/permissions';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFullScreenLoading } from '../components/FullScreenLoading';
import {
  MANAGEMENT_TABLE_CLASSNAMES,
  PAGE_CONTENT_CLASS,
  PAGE_SHELL_CLASS,
  PAGE_TOOLBAR_CLASS,
  TOOLBAR_CHIP_CLASS,
  TOOLBAR_INPUT_CLASSNAMES,
  TOOLBAR_REFRESH_BTN_CLASS,
  TOOLBAR_SELECT_CLASSNAMES,
} from '../components/tableStyles';
import type { TourCommand } from '../components/onboarding/guideConfig';

interface Props {
  role?: Role;
  currentUser?: User | null;
  onLocateDevice: (deviceId: number, rackId: number, mode: 'drawer' | '3d') => void;
  onOpenCabling: () => void;
  isActive?: boolean;
  mutationVersion?: number;
  tourCommand?: TourCommand | null;
  onTourCommandHandled?: () => void;
  tourActive?: boolean;
}

type AlertSeverity = 'critical' | 'warning';
type AlertCategory = 'offline' | 'temp' | 'hardware' | 'auth_connect' | 'link_fault';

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
  fingerprint: string;
  ignoredMeta?: IgnoredAlert;
  resolvedMeta?: ResolvedAlert;
}

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  offline: '设备离线',
  temp: '高温告警',
  hardware: '硬件/系统异常',
  auth_connect: '凭据/连接异常',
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

function isCredentialOrConnectError(msg?: string): boolean {
  if (!msg) return false;
  const s = msg.trim().toLowerCase();
  if (!s) return false;
  return (
    s.includes('401') ||
    s.includes('unauthorized') ||
    s.includes('unable to authenticate') ||
    s.includes('auth failed') ||
    s.includes('redfish connect') ||
    s.includes('ipmi') ||
    s.includes('ssh dial') ||
    s.includes('no route') ||
    s.includes('connection refused') ||
    s.includes('handshake') ||
    s.includes('timeout')
  );
}

function formatAuthConnectReason(err: string): string {
  const low = err.toLowerCase();
  if (low.includes('401') || low.includes('unauthorized') || low.includes('authenticate') || low.includes('auth failed')) {
    return `凭据认证失败（用户名或密码/密钥不正确）：${err}`;
  }
  return `BMC / 管理口连接失败：${err}`;
}

function deriveDeviceAlert(d: Device): AlertItem | null {
  const t = d.telemetry;
  if (!t) return null;

  const lastErr = (t.last_error || '').trim();
  const hasAuthConnErr = isCredentialOrConnectError(lastErr);
  const isOffline = t.online_status === 'offline';
  const isCritical = t.health_status === 'critical';
  const isWarning = t.health_status === 'warning';
  if (!isCritical && !isWarning && !isOffline && !hasAuthConnErr) {
    return null;
  }

  const severity: AlertSeverity = isCritical || isOffline ? 'critical' : 'warning';
  const categories: AlertCategory[] = [];
  const reasons: string[] = [];

  if (isOffline) {
    categories.push('offline');
    reasons.push(lastErr ? `离线 / 连接失败：${lastErr}` : '设备离线（探测无响应）');
  }
  if (hasAuthConnErr) {
    categories.push('auth_connect');
    if (!isOffline) {
      reasons.push(formatAuthConnectReason(lastErr));
    }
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
  } else if (!isOffline && !hasAuthConnErr && t.last_error) {
    reasons.push(`附加信息：${t.last_error}`);
  }

  const primaryCategory: AlertCategory = categories.includes('offline')
    ? 'offline'
    : categories.includes('temp')
    ? 'temp'
    : categories.includes('hardware')
    ? 'hardware'
    : 'auth_connect';

  const ips = [d.mgmt_ip, d.sp_b_ip, d.bmc_ip].filter(Boolean).join(' / ');
  const tempParts: string[] = [];
  if (t.max_temp_c != null && t.max_temp_c > 0) {
    tempParts.push(`最高 ${Math.round(t.max_temp_c * 10) / 10}°C`);
  }
  if (t.inlet_temp_c != null && t.inlet_temp_c > 0) {
    tempParts.push(`进风 ${Math.round(t.inlet_temp_c * 10) / 10}°C`);
  }

  const fingerprint = `${severity}|${categories.join(',')}|${reasons.join('||')}`;
  return {
    id: `dev-${d.id}`,
    fingerprint,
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

  const linkReasons = details.length > 0 ? details : ['网口接线状态标记为故障 (fault)'];
  return {
    id: `link-${l.id}`,
    fingerprint: `critical|link_fault|${linkReasons.join('||')}`,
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

export function AlertsPage({
  role,
  currentUser,
  onLocateDevice,
  onOpenCabling,
  isActive = true,
  mutationVersion = 0,
  tourCommand,
  onTourCommandHandled,
  tourActive = false,
}: Props) {
  const { runWithLoading } = useFullScreenLoading();
  const [devices, setDevices] = useState<Device[]>([]);
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [ignoredList, setIgnoredList] = useState<IgnoredAlert[]>([]);
  const [resolvedList, setResolvedList] = useState<ResolvedAlert[]>([]);
  const [viewScope, setViewScope] = useState<'active' | 'resolved' | 'ignored'>('active');
  const [actingId, setActingId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    confirmColor: 'danger' | 'primary' | 'success' | 'warning';
    action: () => Promise<void>;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [alertsLoaded, setAlertsLoaded] = useState(false);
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
      const [devList, linkList, ignList, resList] = await Promise.all([
        api.getAllDevices(),
        api.listLinks(),
        api.listIgnoredAlerts(),
        api.listResolvedAlerts(),
      ]);
      setDevices(devList || []);
      setLinks(linkList || []);
      setIgnoredList(ignList || []);
      setResolvedList(resList || []);
    } catch (err: any) {
      setError(err?.message || '告警信息加载失败');
    } finally {
      setLoading(false);
      setAlertsLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const lastMutationRef = useRef(mutationVersion);
  useEffect(() => {
    if (isActive && mutationVersion !== lastMutationRef.current) {
      lastMutationRef.current = mutationVersion;
      load();
    }
  }, [isActive, mutationVersion, load]);

  const ignoredMap = useMemo(() => {
    const m = new Map<string, IgnoredAlert>();
    for (const ig of ignoredList) m.set(ig.alert_key, ig);
    return m;
  }, [ignoredList]);

  const resolvedMap = useMemo(() => {
    const m = new Map<string, ResolvedAlert>();
    for (const rs of resolvedList) m.set(rs.alert_key, rs);
    return m;
  }, [resolvedList]);

  const { activeAlerts, resolvedAlerts, ignoredAlerts } = useMemo(() => {
    const raw: AlertItem[] = [];
    for (const d of devices) {
      const item = deriveDeviceAlert(d);
      if (item) raw.push(item);
    }
    for (const l of links) {
      if (l.status === 'fault') {
        raw.push(deriveLinkAlert(l));
      }
    }
    raw.sort((a, b) => {
      if (a.severity !== b.severity) {
        return a.severity === 'critical' ? -1 : 1;
      }
      if (a.rowName !== b.rowName) return a.rowName.localeCompare(b.rowName, 'zh-CN');
      if (a.rackCode !== b.rackCode) return a.rackCode.localeCompare(b.rackCode, 'zh-CN');
      return a.title.localeCompare(b.title, 'zh-CN');
    });
    const active: AlertItem[] = [];
    const resolved: AlertItem[] = [];
    const ignored: AlertItem[] = [];
    for (const item of raw) {
      const resMeta = resolvedMap.get(item.id);
      // 手动标记已恢复的告警：若当前告警指纹与标记时完全一致，则相同告警不再报警；若出现新异常原因则自动重新告警
      if (resMeta && resMeta.fingerprint === item.fingerprint) {
        resolved.push({ ...item, resolvedMeta: resMeta });
        continue;
      }
      const ignMeta = ignoredMap.get(item.id);
      // 仅一般告警（warning）可被忽略；若已升级成严重告警则强制保留在活跃告警列表
      if (item.severity === 'warning' && ignMeta) {
        ignored.push({ ...item, ignoredMeta: ignMeta });
      } else {
        active.push(item);
      }
    }
    const seenIgnoredKeys = new Set(ignored.map((x) => x.id));
    for (const ig of ignoredList) {
      if (seenIgnoredKeys.has(ig.alert_key)) continue;
      ignored.push({
        id: ig.alert_key,
        fingerprint: '',
        severity: 'warning',
        categories: ['auth_connect'],
        primaryCategory: 'auth_connect',
        title: ig.title || ig.alert_key,
        subtitle: '原一般告警已消退（可点击取消忽略清理记录）',
        rowName: '',
        rackCode: '',
        uRange: '--',
        ipText: '--',
        tempText: '--',
        reasons: [ig.reason || '已恢复正常'],
        updatedAt: ig.created_at,
        kind: 'device',
        ignoredMeta: ig,
      });
    }
    return { activeAlerts: active, resolvedAlerts: resolved, ignoredAlerts: ignored };
  }, [devices, links, ignoredMap, ignoredList, resolvedMap]);

  const allAlerts =
    viewScope === 'active'
      ? activeAlerts
      : viewScope === 'resolved'
      ? resolvedAlerts
      : ignoredAlerts;

  const askResolve = (item: AlertItem) => {
    setConfirmState({
      title: '确认标记恢复',
      message: `确定将「${item.title}」的当前告警标记为已恢复吗？相同告警原因将不再重复报警；若后续出现新的故障原因会自动重新告警。`,
      confirmLabel: '确认恢复',
      confirmColor: 'success',
      action: () => handleResolve(item),
    });
  };

  const askUnresolve = (item: AlertItem) => {
    setConfirmState({
      title: '确认重新激活',
      message: `确定将「${item.title}」从「已恢复」重新激活回活跃告警列表吗？`,
      confirmLabel: '确认重新激活',
      confirmColor: 'primary',
      action: () => handleUnresolve(item),
    });
  };

  const askIgnore = (item: AlertItem) => {
    if (item.severity !== 'warning') return;
    setConfirmState({
      title: '确认忽略一般告警',
      message: `确定忽略「${item.title}」的当前一般告警吗？忽略后将移入「已忽略」页签；若后续升级为严重告警仍会自动弹出提醒。`,
      confirmLabel: '确认忽略',
      confirmColor: 'warning',
      action: () => handleIgnore(item),
    });
  };

  const askUnignore = (item: AlertItem) => {
    setConfirmState({
      title: '确认取消忽略',
      message: `确定取消忽略「${item.title}」吗？若当前仍存在该异常，将重新显示在活跃告警列表中。`,
      confirmLabel: '确认取消忽略',
      confirmColor: 'primary',
      action: () => handleUnignore(item),
    });
  };

  const runConfirm = async () => {
    if (!confirmState) return;
    const act = confirmState.action;
    setConfirmState(null);
    await act();
  };

  const handleResolve = async (item: AlertItem) => {
    setActingId(item.id);
    setError('');
    try {
      await api.resolveAlert({
        alert_key: item.id,
        fingerprint: item.fingerprint,
        severity: item.severity,
        title: item.title,
        reason: item.reasons.join('；'),
      });
      if (detailAlert?.id === item.id) setDetailAlert(null);
      await load();
    } catch (err: any) {
      setError(err?.message || '标记恢复失败');
    } finally {
      setActingId(null);
    }
  };

  const handleUnresolve = async (item: AlertItem) => {
    setActingId(item.id);
    setError('');
    try {
      await api.unresolveAlert(item.id);
      if (detailAlert?.id === item.id) setDetailAlert(null);
      await load();
    } catch (err: any) {
      setError(err?.message || '重新激活失败');
    } finally {
      setActingId(null);
    }
  };

  const handleIgnore = async (item: AlertItem) => {
    if (item.severity !== 'warning') return;
    setActingId(item.id);
    setError('');
    try {
      await api.ignoreAlert({
        alert_key: item.id,
        severity: item.severity,
        title: item.title,
        reason: item.reasons.join('；'),
      });
      if (detailAlert?.id === item.id) setDetailAlert(null);
      await load();
    } catch (err: any) {
      setError(err?.message || '忽略告警失败');
    } finally {
      setActingId(null);
    }
  };

  const handleUnignore = async (item: AlertItem) => {
    setActingId(item.id);
    setError('');
    try {
      await api.restoreAlert(item.id);
      if (detailAlert?.id === item.id) setDetailAlert(null);
      await load();
    } catch (err: any) {
      setError(err?.message || '取消忽略失败');
    } finally {
      setActingId(null);
    }
  };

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

  useEffect(() => {
    if (!tourCommand) return;
    if (tourCommand.action === 'alerts:open-first-detail') {
      if (!alertsLoaded) return;
      if (!detailAlert) {
        const first = filtered[0] || activeAlerts[0] || resolvedAlerts[0] || ignoredAlerts[0];
        if (first) {
          setDetailAlert(first);
        }
      }
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'alerts:close-detail') {
      setDetailAlert(null);
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'alerts:close-detail-if-clean') {
      if (!confirmState && !actingId) {
        setDetailAlert(null);
      }
      onTourCommandHandled?.();
    }
  }, [
    tourCommand,
    alertsLoaded,
    detailAlert,
    filtered,
    activeAlerts,
    resolvedAlerts,
    ignoredAlerts,
    confirmState,
    actingId,
    onTourCommandHandled,
  ]);

  const summary = useMemo(() => {
    let critical = 0;
    let warning = 0;
    let offline = 0;
    let temp = 0;
    let hardware = 0;
    let authConnect = 0;
    let linkFault = 0;
    for (const item of filtered) {
      if (item.severity === 'critical') critical += 1;
      else warning += 1;
      if (item.categories.includes('offline')) offline += 1;
      if (item.categories.includes('temp')) temp += 1;
      if (item.categories.includes('hardware')) hardware += 1;
      if (item.categories.includes('auth_connect')) authConnect += 1;
      if (item.categories.includes('link_fault')) linkFault += 1;
    }
    return { critical, warning, offline, temp, hardware, authConnect, linkFault };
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
      case 'auth_connect':
        return (
          <Chip
            key={cat}
            size="sm"
            variant="flat"
            color="warning"
            className="h-5 text-[10px]"
            startContent={<KeyRound className="w-3 h-3 ml-0.5" />}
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
    <div className={PAGE_SHELL_CLASS}>
      {/* 顶部统计与筛选栏 */}
      <div className={PAGE_TOOLBAR_CLASS} data-tour="alerts-tabs">
        <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900 p-0.5">
          <button
            onClick={() => setViewScope('active')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
              viewScope === 'active'
                ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            活跃告警 ({activeAlerts.length})
          </button>
          <button
            onClick={() => setViewScope('resolved')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
              viewScope === 'resolved'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            已恢复 ({resolvedAlerts.length})
          </button>
          <button
            onClick={() => setViewScope('ignored')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
              viewScope === 'ignored'
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            已忽略 ({ignoredAlerts.length})
          </button>
        </div>
        <Chip
          size="sm"
          variant="flat"
          className={TOOLBAR_CHIP_CLASS}
          startContent={<AlertTriangle className="w-3 h-3 ml-1 text-amber-400" />}
        >
          当前显示 {filtered.length} 条
        </Chip>
        <Chip size="sm" variant="flat" color="danger" className="h-7 text-[11px]">
          严重 {summary.critical}
        </Chip>
        <Chip size="sm" variant="flat" color="warning" className="h-7 text-[11px]">
          一般 {summary.warning}
        </Chip>
        <Chip size="sm" variant="flat" className={TOOLBAR_CHIP_CLASS}>
          离线 {summary.offline} · 凭据/连接 {summary.authConnect} · 硬件 {summary.hardware} · 高温 {summary.temp} · 链路 {summary.linkFault}
        </Chip>

        <Input
          size="sm"
          isClearable
          placeholder="搜索设备名 / IP / 机柜 / 告警原因"
          value={keyword}
          onValueChange={setKeyword}
          startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
          className="w-72 max-w-full ml-auto"
          classNames={TOOLBAR_INPUT_CLASSNAMES}
        />

        <Select
          disableAnimation
          size="sm"
          selectedKeys={[severityFilter]}
          onChange={(e) => setSeverityFilter(e.target.value || 'all')}
          className="w-32"
          classNames={TOOLBAR_SELECT_CLASSNAMES}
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
          classNames={TOOLBAR_SELECT_CLASSNAMES}
          aria-label="告警类型筛选"
        >
          <SelectItem key="all">全部类型</SelectItem>
          <SelectItem key="offline">设备离线</SelectItem>
          <SelectItem key="auth_connect">凭据/连接异常</SelectItem>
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
          classNames={TOOLBAR_SELECT_CLASSNAMES}
          aria-label="机排筛选"
        >
          {rowOptions.map((opt) => (
            <SelectItem key={opt.key}>{opt.label}</SelectItem>
          ))}
        </Select>

        <Button
          size="sm"
          variant="flat"
          data-tour="alerts-refresh"
          className={TOOLBAR_REFRESH_BTN_CLASS}
          startContent={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onPress={() => runWithLoading(load, '正在刷新告警监控...')}
        >
          刷新
        </Button>
      </div>

      {error && <div className="px-5 py-2 text-xs text-rose-400">{error}</div>}

      {/* 告警列表 */}
      <div className={PAGE_CONTENT_CLASS}>
        <ResizableTable
          aria-label="告警列表"
          radius="lg"
          classNames={MANAGEMENT_TABLE_CLASSNAMES}
        >
              <TableHeader>
                <TableColumn className="w-12 text-center">序号</TableColumn>
                <TableColumn className="w-24">等级</TableColumn>
                <TableColumn className="w-44">告警类型</TableColumn>
                <TableColumn className="w-60">告警对象</TableColumn>
                <TableColumn className="w-40">位置</TableColumn>
                <TableColumn className="w-40">IP / 标识</TableColumn>
                <TableColumn className="w-32">温度</TableColumn>
                <TableColumn>告警详情 / 原因</TableColumn>
                <TableColumn className="w-36">采集时间</TableColumn>
                <TableColumn className="w-56 text-center">操作</TableColumn>
              </TableHeader>
              <TableBody
                emptyContent={loading ? '正在加载告警信息...' : '当前没有匹配的告警'}
                items={filtered.map((item, idx) => ({ ...item, _idx: idx + 1 }))}
              >
                {(item) => (
                  <TableRow
                    key={item.id}
                    onClick={() => setDetailAlert(item)}
                    className="transition-colors cursor-pointer"
                  >
                    <TableCell className="text-center font-mono text-slate-400 whitespace-nowrap">
                      {item._idx}
                    </TableCell>
                    <TableCell className="py-2.5 px-3">
                      <Chip
                        size="sm"
                        variant="dot"
                        color={item.severity === 'critical' ? 'danger' : 'warning'}
                        className="text-[11px]"
                      >
                        {item.severity === 'critical' ? '严重' : '告警'}
                      </Chip>
                    </TableCell>
                    <TableCell className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {item.categories.map((cat) => renderCategoryBadge(cat))}
                      </div>
                    </TableCell>
                    <TableCell className="py-2.5 px-3">
                      <div className="font-semibold text-slate-100">{item.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{item.subtitle}</div>
                    </TableCell>
                    <TableCell className="py-2.5 px-3 font-mono text-slate-300">
                      <div>{[item.rowName, item.rackCode].filter(Boolean).join(' · ') || '--'}</div>
                      {item.uRange !== '--' && (
                        <div className="text-[11px] text-slate-400">{item.uRange}</div>
                      )}
                    </TableCell>
                    <TableCell className="py-2.5 px-3 font-mono text-slate-300 break-all">
                      {item.ipText}
                    </TableCell>
                    <TableCell className="py-2.5 px-3 font-mono text-slate-300">
                      {item.tempText}
                    </TableCell>
                    <TableCell className="py-2.5 px-3">
                      <ul className="space-y-1.5">
                        {item.reasons.map((r, idx) => (
                          <li
                            key={idx}
                            className="rk-alert-reason-card rounded-md px-2.5 py-1.5 leading-relaxed break-words"
                          >
                            {r}
                          </li>
                        ))}
                      </ul>
                      {item.ignoredMeta && (
                        <div className="mt-1 text-[10px] text-amber-300/80">
                          由 {item.ignoredMeta.ignored_by || 'admin'} 忽略于{' '}
                          {new Date(item.ignoredMeta.created_at).toLocaleString()}
                        </div>
                      )}
                      {item.resolvedMeta && (
                        <div className="mt-1 text-[10px] text-emerald-300/80">
                          由 {item.resolvedMeta.resolved_by || 'admin'} 标记恢复于{' '}
                          {new Date(item.resolvedMeta.created_at).toLocaleString()}（同原因不再报警）
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="py-2.5 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '--'}
                    </TableCell>
                    <TableCell
                      className="py-2.5 px-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && viewScope === 'active' && (
                          <Button
                            size="sm"
                            variant="flat"
                            color="success"
                            isLoading={actingId === item.id}
                            className="h-6 min-w-0 px-2 text-[11px]"
                            startContent={<CheckCircle2 className="w-3 h-3" />}
                            onPress={() => askResolve(item)}
                          >
                            标记恢复
                          </Button>
                        )}
                        {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && viewScope === 'active' && item.severity === 'warning' && (
                          <Button
                            size="sm"
                            variant="flat"
                            color="warning"
                            isLoading={actingId === item.id}
                            className="h-6 min-w-0 px-2 text-[11px]"
                            startContent={<BellOff className="w-3 h-3" />}
                            onPress={() => askIgnore(item)}
                          >
                            忽略
                          </Button>
                        )}
                        {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && viewScope === 'resolved' && (
                          <Button
                            size="sm"
                            variant="flat"
                            color="default"
                            isLoading={actingId === item.id}
                            className="h-6 min-w-0 px-2 text-[11px] bg-slate-800 text-slate-200"
                            startContent={<RotateCcw className="w-3 h-3" />}
                            onPress={() => askUnresolve(item)}
                          >
                            重新激活
                          </Button>
                        )}
                        {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && viewScope === 'ignored' && (
                          <Button
                            size="sm"
                            variant="flat"
                            color="warning"
                            isLoading={actingId === item.id}
                            className="h-6 min-w-0 px-2 text-[11px]"
                            startContent={<RotateCcw className="w-3 h-3" />}
                            onPress={() => askUnignore(item)}
                          >
                            取消忽略
                          </Button>
                        )}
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
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
        </ResizableTable>
      </div>

      {/* 告警详情弹窗 */}
      <Modal
        isOpen={Boolean(detailAlert)}
        onClose={() => setDetailAlert(null)}
        size="3xl"
        scrollBehavior="inside"
        isDismissable={!tourActive}
        isKeyboardDismissDisabled={tourActive}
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
                  <ul className="space-y-1.5">
                    {detailAlert.reasons.map((r, idx) => (
                      <li
                        key={idx}
                        className="rk-alert-reason-card rounded-md px-2.5 py-1.5 leading-relaxed break-words"
                      >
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
                          <span className="text-slate-400">
                            {detailAlert.device.type === 'storage' ? 'SP-1 管理 IP：' : '管理 IP：'}
                          </span>
                          <span className="font-mono text-slate-200">
                            {detailAlert.device.mgmt_ip || '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400">
                            {detailAlert.device.type === 'storage' ? 'SP-2 管理 IP：' : 'BMC IP：'}
                          </span>
                          <span className="font-mono text-slate-200">
                            {(detailAlert.device.type === 'storage'
                              ? detailAlert.device.sp_b_ip
                              : detailAlert.device.bmc_ip) || '--'}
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
                          <ResizableTable
                            aria-label="温度传感器明细"
                            radius="lg"
                            classNames={{
                              wrapper: 'max-h-44 bg-slate-900/70 border border-slate-800/80 shadow-none rounded-2xl p-2 overflow-auto',
                              table: 'min-w-full text-[11px]',
                              th: 'bg-slate-800/80 text-slate-400 text-[11px] font-medium h-8 px-2.5 whitespace-nowrap first:rounded-l-lg last:rounded-r-lg',
                              td: 'text-[11px] py-2 px-2.5',
                            }}
                          >
                              <TableHeader>
                                <TableColumn className="w-10 text-center">序号</TableColumn>
                                <TableColumn>传感器</TableColumn>
                                <TableColumn>分组</TableColumn>
                                <TableColumn>温度</TableColumn>
                                <TableColumn>状态</TableColumn>
                              </TableHeader>
                              <TableBody
                                items={sortedTemps.map((temp, idx) => ({
                                  ...temp,
                                  _key: `${temp.name}-${idx}`,
                                  _idx: idx + 1,
                                }))}
                              >
                                {(temp) => {
                                  const bad = isAbnormalStatus(temp.status) || temp.value >= 60;
                                  return (
                                    <TableRow
                                      key={temp._key}
                                      className={bad ? 'bg-rose-950/30 text-rose-200' : 'text-slate-300'}
                                    >
                                      <TableCell className="text-center font-mono text-slate-400">
                                        {temp._idx}
                                      </TableCell>
                                      <TableCell className="font-mono">{temp.name}</TableCell>
                                      <TableCell>
                                        {TEMP_GROUP_LABEL[temp.group || 'other'] || temp.group || '--'}
                                      </TableCell>
                                      <TableCell className="font-mono font-semibold">
                                        {Math.round(temp.value * 10) / 10}°C
                                      </TableCell>
                                      <TableCell className="font-mono">
                                        {temp.status || '--'}
                                      </TableCell>
                                    </TableRow>
                                  );
                                }}
                              </TableBody>
                          </ResizableTable>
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
                          <ResizableTable
                            aria-label="物理磁盘明细"
                            radius="lg"
                            classNames={{
                              wrapper: 'max-h-48 bg-slate-900/70 border border-slate-800/80 shadow-none rounded-2xl p-2 overflow-auto',
                              table: 'min-w-full text-[11px]',
                              th: 'bg-slate-800/80 text-slate-400 text-[11px] font-medium h-8 px-2.5 whitespace-nowrap first:rounded-l-lg last:rounded-r-lg',
                              td: 'text-[11px] py-2 px-2.5',
                            }}
                          >
                              <TableHeader>
                                <TableColumn className="w-10 text-center">序号</TableColumn>
                                <TableColumn>盘位 / 名称</TableColumn>
                                <TableColumn>型号</TableColumn>
                                <TableColumn>序列号</TableColumn>
                                <TableColumn>容量 / 介质</TableColumn>
                                <TableColumn>健康状态</TableColumn>
                              </TableHeader>
                              <TableBody
                                items={sortedDisks.map((disk, idx) => ({
                                  ...disk,
                                  _key: `${disk.name || 'disk'}-${idx}`,
                                  _idx: idx + 1,
                                }))}
                              >
                                {(disk) => {
                                  const bad = isAbnormalStatus(disk.health);
                                  return (
                                    <TableRow
                                      key={disk._key}
                                      className={
                                        bad ? 'bg-rose-950/40 text-rose-200 font-semibold' : 'text-slate-300'
                                      }
                                    >
                                      <TableCell className="text-center font-mono text-slate-400">
                                        {disk._idx}
                                      </TableCell>
                                      <TableCell className="font-mono">{disk.name || '--'}</TableCell>
                                      <TableCell className="font-mono">{disk.model || '--'}</TableCell>
                                      <TableCell className="font-mono">{disk.serial || '--'}</TableCell>
                                      <TableCell className="font-mono">
                                        {disk.size_gb ? `${disk.size_gb}GB` : '--'}
                                        {disk.media ? ` · ${disk.media}` : ''}
                                      </TableCell>
                                      <TableCell className="font-mono">
                                        {disk.health || '--'}
                                      </TableCell>
                                    </TableRow>
                                  );
                                }}
                              </TableBody>
                          </ResizableTable>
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

              <ModalFooter data-tour="alert-detail-actions">
                {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && !(resolvedMap.get(detailAlert.id)?.fingerprint === detailAlert.fingerprint) && (
                  <Button
                    variant="flat"
                    color="success"
                    isLoading={actingId === detailAlert.id}
                    startContent={<CheckCircle2 className="w-3.5 h-3.5" />}
                    onPress={() => askResolve(detailAlert)}
                  >
                    标记恢复
                  </Button>
                )}
                {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && resolvedMap.get(detailAlert.id)?.fingerprint === detailAlert.fingerprint && (
                  <Button
                    variant="flat"
                    isLoading={actingId === detailAlert.id}
                    startContent={<RotateCcw className="w-3.5 h-3.5" />}
                    onPress={() => askUnresolve(detailAlert)}
                  >
                    重新激活
                  </Button>
                )}
                {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && detailAlert.severity === 'warning' && !ignoredMap.has(detailAlert.id) && (
                  <Button
                    variant="flat"
                    color="warning"
                    isLoading={actingId === detailAlert.id}
                    startContent={<BellOff className="w-3.5 h-3.5" />}
                    onPress={() => askIgnore(detailAlert)}
                  >
                    忽略一般告警
                  </Button>
                )}
                {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && detailAlert.severity === 'warning' && ignoredMap.has(detailAlert.id) && (
                  <Button
                    variant="flat"
                    color="warning"
                    isLoading={actingId === detailAlert.id}
                    startContent={<RotateCcw className="w-3.5 h-3.5" />}
                    onPress={() => askUnignore(detailAlert)}
                  >
                    取消忽略
                  </Button>
                )}
                {(currentUser ? hasPermission(currentUser, 'alert:manage') : role === 'admin') && detailAlert.severity === 'critical' && (
                  <span className="text-[11px] text-rose-400/80 mr-auto">严重告警不可忽略（已修复可点击标记恢复）</span>
                )}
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

      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel || '确认'}
        confirmColor={confirmState?.confirmColor || 'primary'}
        onConfirm={runConfirm}
        onClose={() => setConfirmState(null)}
      />
    </div>
  );
}
