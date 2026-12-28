import React, { useState, useEffect, useRef, useCallback } from 'react';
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
  Switch,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
  Tooltip,
} from '@heroui/react';
import { ResizableTable } from '../components/ResizableTable';
import { ArrowLeft, Cable, Download, RefreshCw, ExternalLink, Wand2, Edit, Unplug, Box } from 'lucide-react';
import { api } from '../api/client';
import { CablingLinkRow, Role, User } from '../types';
import { hasPermission } from '../utils/permissions';
import { AutoDiscoverLinksModal } from '../components/AutoDiscoverLinksModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFullScreenLoading } from '../components/FullScreenLoading';
import type { TourCommand } from '../components/onboarding/guideConfig';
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

const CABLE_OPTIONS = [
  { key: 'cat6', label: 'Cat6 网线' },
  { key: 'cat6a', label: 'Cat6a 网线' },
  { key: 'om3', label: 'OM3 光纤' },
  { key: 'om4', label: 'OM4 光纤' },
  { key: 'dac', label: 'DAC 直连铜缆' },
  { key: 'mpo', label: 'MPO 主干' },
  { key: 'other', label: '其他' },
];

const CABLE_TEXT: Record<string, string> = {
  cat6: 'Cat6',
  cat6a: 'Cat6a',
  om3: 'OM3',
  om4: 'OM4',
  dac: 'DAC',
  mpo: 'MPO',
  other: '其他',
};

const KIND_TEXT: Record<string, string> = {
  rj45: 'RJ45 电口',
  sfp: 'SFP',
  sfp_plus: 'SFP+',
  sfp28: 'SFP28',
  qsfp: 'QSFP',
  qsfp28: 'QSFP28',
  lc: 'LC 光口',
  unknown: '未知',
};

const SPEED_TEXT = (v: number) => (v >= 1000 ? `${v / 1000}G` : v > 0 ? `${v}M` : '—');

const STATUS_TEXT: Record<string, string> = {
  up: '在用',
  reserved: '预留',
  fault: '故障',
};

interface Props {
  role?: Role;
  currentUser?: User | null;
  onLocateDevice?: (deviceId: number, rackId: number, mode: 'drawer' | '3d', linkId?: number) => void;
  isActive?: boolean;
  mutationVersion?: number;
  onDataMutated?: () => void;
  returnLabel?: string;
  onReturnBack?: () => void;
  tourCommand?: TourCommand | null;
  onTourCommandHandled?: () => void;
  tourActive?: boolean;
}

export function CablingPage({
  role,
  currentUser,
  onLocateDevice,
  isActive = true,
  mutationVersion = 0,
  onDataMutated,
  returnLabel,
  onReturnBack,
  tourCommand,
  onTourCommandHandled,
  tourActive = false,
}: Props) {
  const { runWithLoading } = useFullScreenLoading();
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [onlyExternal, setOnlyExternal] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [speedFilter, setSpeedFilter] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const discoverBusyRef = useRef(false);
  const handleDiscoverBusyChange = useCallback((busy: boolean) => {
    discoverBusyRef.current = busy;
  }, []);

  useEffect(() => {
    if (!tourCommand) return;
    if (tourCommand.action === 'cabling:open-discover') {
      const canWrite = currentUser ? hasPermission(currentUser, 'cabling:write') : role === 'admin';
      if (canWrite && !discoverOpen) {
        setDiscoverOpen(true);
      }
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'cabling:close-discover') {
      setDiscoverOpen(false);
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'cabling:close-discover-if-clean') {
      if (!discoverBusyRef.current) {
        setDiscoverOpen(false);
      }
      onTourCommandHandled?.();
    }
  }, [tourCommand, currentUser, role, discoverOpen, onTourCommandHandled]);

  // 编辑单条链路弹窗
  const [editLink, setEditLink] = useState<CablingLinkRow | null>(null);
  const [editCableKind, setEditCableKind] = useState('cat6a');
  const [editCableLabel, setEditCableLabel] = useState('');
  const [editLength, setEditLength] = useState('');
  const [editStatus, setEditStatus] = useState('up');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');

  // 断开确认弹窗
  const [unlinkTarget, setUnlinkTarget] = useState<CablingLinkRow | null>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const list = await api.listLinks({
        only_external: onlyExternal,
        status: statusFilter === 'all' ? undefined : statusFilter,
      });
      setLinks(list);
    } catch (err: any) {
      setError(err?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyExternal, statusFilter]);

  const lastMutationRef = useRef(mutationVersion);
  useEffect(() => {
    if (isActive && mutationVersion !== lastMutationRef.current) {
      lastMutationRef.current = mutationVersion;
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, mutationVersion]);

  const speedOptions = Array.from(
    new Set(
      links
        .flatMap((l) => [l.a_port_speed_mbps, l.b_port_id ? l.b_port_speed_mbps : 0])
        .filter((v) => v > 0)
    )
  ).sort((a, b) => a - b);

  const kw = keyword.trim().toLowerCase();
  const filtered = links.filter((l) => {
    if (kindFilter !== 'all') {
      const matchKind = l.a_port_kind === kindFilter || (!!l.b_port_id && l.b_port_kind === kindFilter);
      if (!matchKind) return false;
    }
    if (speedFilter !== 'all') {
      const spd = Number(speedFilter);
      const matchSpd = l.a_port_speed_mbps === spd || (!!l.b_port_id && l.b_port_speed_mbps === spd);
      if (!matchSpd) return false;
    }
    if (!kw) return true;
    return [
      l.a_device_name,
      l.a_port_name,
      l.a_port_kind,
      KIND_TEXT[l.a_port_kind],
      l.b_device_name,
      l.b_port_name,
      l.b_port_kind,
      l.b_port_kind ? KIND_TEXT[l.b_port_kind] : '',
      l.b_external,
      l.cable_label,
      l.note,
    ]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw));
  });

  const openEditModal = (l: CablingLinkRow) => {
    setEditLink(l);
    setEditCableKind(l.cable_kind || 'other');
    setEditCableLabel(l.cable_label || '');
    setEditLength(l.length_m != null ? String(l.length_m) : '');
    setEditStatus(l.status || 'up');
    setEditNote(l.note || '');
    setEditError('');
  };

  const saveEditLink = async () => {
    if (!editLink) return;
    setEditSaving(true);
    setEditError('');
    try {
      const parsedLen = editLength.trim() ? Number(editLength.trim()) : null;
      await api.updateLink(editLink.id, {
        a_port_id: editLink.a_port_id,
        b_port_id: editLink.b_port_id ?? null,
        b_external: editLink.b_external || '',
        cable_kind: editCableKind,
        cable_label: editCableLabel.trim(),
        length_m: parsedLen !== null && !Number.isNaN(parsedLen) ? parsedLen : null,
        status: editStatus,
        note: editNote.trim(),
      });
      setMsg(`已更新链路：${editLink.a_device_name}:${editLink.a_port_name}`);
      setEditLink(null);
      await load();
      onDataMutated?.();
    } catch (err: any) {
      setEditError(err?.message || '更新失败');
    } finally {
      setEditSaving(false);
    }
  };

  const doUnlink = async () => {
    if (!unlinkTarget) return;
    try {
      await api.deleteLink(unlinkTarget.id);
      setMsg(`已断开链路：${unlinkTarget.a_device_name}:${unlinkTarget.a_port_name}`);
      setError('');
      await load();
      onDataMutated?.();
    } catch (err: any) {
      setError(err?.message || '断开失败');
    } finally {
      setUnlinkTarget(null);
    }
  };

  const exportCsv = () => {
    const header = [
      '本端设备',
      '本端端口',
      '本端类型',
      '本端速率',
      '本端机柜',
      '对端设备',
      '对端端口',
      '对端类型',
      '对端速率',
      '外部端点',
      '对端机柜',
      '线缆类型',
      '线缆标签',
      '长度(m)',
      '状态',
      '备注',
      '创建时间',
    ];
    const rows = filtered.map((l) => [
      l.a_device_name,
      l.a_port_name,
      KIND_TEXT[l.a_port_kind] || l.a_port_kind || '',
      SPEED_TEXT(l.a_port_speed_mbps),
      l.a_rack_code || '',
      l.b_device_name || '',
      l.b_port_name || '',
      l.b_port_id ? KIND_TEXT[l.b_port_kind] || l.b_port_kind || '' : '',
      l.b_port_id ? SPEED_TEXT(l.b_port_speed_mbps) : '',
      l.b_external || '',
      l.b_rack_code || '',
      CABLE_TEXT[l.cable_kind] || l.cable_kind,
      l.cable_label || '',
      l.length_m ?? '',
      STATUS_TEXT[l.status] || l.status,
      l.note || '',
      formatDateTime(l.created_at),
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cabling-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const crossRack = (l: CablingLinkRow) =>
    !!l.b_port_id && l.a_rack_id !== (l.b_rack_id ?? 0);

  return (
    <div className={PAGE_SHELL_CLASS}>
      <div className={PAGE_TOOLBAR_CLASS}>
        {returnLabel && onReturnBack && (
          <Button
            size="sm"
            variant="flat"
            color="primary"
            className="h-8 text-xs"
            startContent={<ArrowLeft className="w-3.5 h-3.5" />}
            onPress={onReturnBack}
          >
            {returnLabel}
          </Button>
        )}
        <Chip
          size="sm"
          variant="flat"
          className={TOOLBAR_CHIP_CLASS}
          startContent={<Cable className="w-3 h-3 ml-1 text-sky-400" />}
        >
          共 {filtered.length} 条链路
        </Chip>
        <div data-tour="cabling-filters" className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            isClearable
            placeholder="搜索设备 / 端口 / 标签 / 备注"
            value={keyword}
            onValueChange={setKeyword}
            className="w-72 max-w-full"
            classNames={TOOLBAR_INPUT_CLASSNAMES}
          />
          <Select
            disableAnimation
            size="sm"
            selectedKeys={[statusFilter]}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-28"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="状态筛选"
          >
            <SelectItem key="all">全部状态</SelectItem>
            <SelectItem key="up">在用</SelectItem>
            <SelectItem key="reserved">预留</SelectItem>
            <SelectItem key="fault">故障</SelectItem>
          </Select>
          <Select
            disableAnimation
            size="sm"
            selectedKeys={[kindFilter]}
            onChange={(e) => setKindFilter(e.target.value || 'all')}
            className="w-36"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="网口类型筛选"
          >
            <SelectItem key="all">全部网口类型</SelectItem>
            <SelectItem key="rj45">RJ45 电口</SelectItem>
            <SelectItem key="sfp">SFP (1G)</SelectItem>
            <SelectItem key="sfp_plus">SFP+ (10G)</SelectItem>
            <SelectItem key="sfp28">SFP28 (25G)</SelectItem>
            <SelectItem key="qsfp">QSFP (40G)</SelectItem>
            <SelectItem key="qsfp28">QSFP28 (100G)</SelectItem>
            <SelectItem key="lc">LC 光口</SelectItem>
          </Select>
          <Select
            disableAnimation
            size="sm"
            selectedKeys={[speedFilter === 'all' || speedOptions.some((s) => String(s) === speedFilter) ? speedFilter : 'all']}
            onChange={(e) => setSpeedFilter(e.target.value || 'all')}
            className="w-28"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="速率筛选"
          >
            {[
              <SelectItem key="all">全部速率</SelectItem>,
              ...speedOptions.map((sp) => (
                <SelectItem key={String(sp)}>{SPEED_TEXT(sp)}</SelectItem>
              )),
            ]}
          </Select>
          <Switch size="sm" isSelected={onlyExternal} onValueChange={setOnlyExternal} className="text-[11px]">
            只看外部端点
          </Switch>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {((currentUser ? hasPermission(currentUser, 'cabling:write') : role === 'admin')) && (
            <Button
              size="sm"
              color="secondary"
              variant="flat"
              data-tour="cabling-discover"
              className={TOOLBAR_ACTION_BTN_CLASS}
              startContent={<Wand2 className="w-3.5 h-3.5" />}
              onPress={() => setDiscoverOpen(true)}
            >
              自动发现连线 (LLDP/MAC)
            </Button>
          )}
          <Button
            size="sm"
            variant="flat"
            className={TOOLBAR_REFRESH_BTN_CLASS}
            startContent={<RefreshCw className="w-3.5 h-3.5" />}
            onPress={() => runWithLoading(load, '正在刷新网口接线...')}
            isLoading={loading}
          >
            刷新
          </Button>
          <Button
            size="sm"
            color="primary"
            variant="flat"
            data-tour="cabling-export"
            className={TOOLBAR_ACTION_BTN_CLASS}
            startContent={<Download className="w-3.5 h-3.5" />}
            onPress={exportCsv}
          >
            导出 CSV
          </Button>
        </div>
      </div>

      {msg && (
        <div className="px-5 py-2 text-xs text-emerald-400 bg-emerald-500/10 border-b border-emerald-500/20">
          {msg}
        </div>
      )}
      {error && <div className="px-5 py-2 text-xs text-rose-400">{error}</div>}

      <div className={PAGE_CONTENT_CLASS}>
        <ResizableTable
          aria-label="机房布线表"
          radius="lg"
          classNames={{
            ...MANAGEMENT_TABLE_CLASSNAMES,
            table: 'min-w-[920px] text-xs',
          }}
        >
          <TableHeader>
            <TableColumn className="w-12 text-center">序号</TableColumn>
            <TableColumn>本端（设备 / 端口 / 规格）</TableColumn>
            <TableColumn>对端（设备 / 端口 / 规格）</TableColumn>
            <TableColumn>线缆信息</TableColumn>
            <TableColumn className="w-20">状态</TableColumn>
            <TableColumn>备注</TableColumn>
            <TableColumn>创建时间</TableColumn>
            <TableColumn className="text-center w-28">操作</TableColumn>
          </TableHeader>
          <TableBody
            emptyContent={
              loading
                ? '加载中...'
                : '暂无接线记录，可在机柜抽屉网口面板接线或使用「自动发现连线」'
            }
            items={filtered.map((l, idx) => ({ ...l, _idx: idx + 1 }))}
          >
            {(l) => (
              <TableRow key={l.id}>
                <TableCell className="text-center font-mono text-slate-400 whitespace-nowrap">{l._idx}</TableCell>
                <TableCell className="px-3 py-2 align-top">
                  <div className="flex items-center flex-wrap gap-1.5">
                    {onLocateDevice && l.a_rack_id ? (
                      <button
                        onClick={() => onLocateDevice(l.a_device_id, l.a_rack_id, 'drawer')}
                        className="text-slate-200 hover:text-sky-300 hover:underline decoration-dotted underline-offset-2 font-medium text-left"
                        title="点击跳转至机柜详情定位该设备"
                      >
                        {l.a_device_name}
                      </button>
                    ) : (
                      <span className="text-slate-200 font-medium">{l.a_device_name}</span>
                    )}
                    {l.a_rack_code && (
                      <Chip size="sm" variant="flat" className="h-4 text-[10px] bg-slate-800 text-slate-400">
                        {l.a_rack_code} 柜
                      </Chip>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center flex-wrap gap-1.5">
                    <span className="text-sky-300 font-mono">{l.a_port_name}</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800/80 text-slate-300 border border-slate-700/70">
                      {KIND_TEXT[l.a_port_kind] || l.a_port_kind || '未知'} · {SPEED_TEXT(l.a_port_speed_mbps)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="px-3 py-2 align-top">
                  {l.b_port_id ? (
                    <>
                      <div className="flex items-center flex-wrap gap-1.5">
                        {onLocateDevice && l.b_device_id && l.b_rack_id ? (
                          <button
                            onClick={() => onLocateDevice(l.b_device_id!, l.b_rack_id!, 'drawer')}
                            className="text-slate-200 hover:text-sky-300 hover:underline decoration-dotted underline-offset-2 font-medium text-left"
                            title="点击跳转至机柜详情定位该设备"
                          >
                            {l.b_device_name}
                          </button>
                        ) : (
                          <span className="text-slate-200 font-medium">{l.b_device_name}</span>
                        )}
                        {l.b_rack_code && (
                          <Chip size="sm" variant="flat" className="h-4 text-[10px] bg-slate-800 text-slate-400">
                            {l.b_rack_code} 柜
                          </Chip>
                        )}
                        {crossRack(l) && (
                          <Chip size="sm" variant="flat" color="warning" className="h-4 text-[10px]">
                            跨柜
                          </Chip>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center flex-wrap gap-1.5">
                        <span className="text-emerald-300 font-mono">{l.b_port_name}</span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800/80 text-slate-300 border border-slate-700/70">
                          {KIND_TEXT[l.b_port_kind] || l.b_port_kind || '未知'} · {SPEED_TEXT(l.b_port_speed_mbps)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <span className="text-amber-300 inline-flex items-center gap-1">
                      <ExternalLink className="w-3 h-3" />
                      {l.b_external || '外部端点'}
                    </span>
                  )}
                </TableCell>
                <TableCell className="px-3 py-2 align-top text-slate-300">
                  <div>{CABLE_TEXT[l.cable_kind] || l.cable_kind}</div>
                  {(l.cable_label || l.length_m != null) && (
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {[l.cable_label, l.length_m != null ? `${l.length_m}m` : ''].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </TableCell>
                <TableCell className="px-3 py-2 align-top">
                  <span
                    className={
                      l.status === 'fault'
                        ? 'text-rose-400 font-medium'
                        : l.status === 'reserved'
                        ? 'text-amber-300 font-medium'
                        : 'text-emerald-400 font-medium'
                    }
                  >
                    {STATUS_TEXT[l.status] || l.status}
                  </span>
                </TableCell>
                <TableCell className="px-3 py-2 align-top text-slate-400 max-w-[18rem] break-words">
                  {l.note ? (
                    <span>{l.note}</span>
                  ) : (
                    <span className="text-slate-600">—</span>
                  )}
                </TableCell>
                <TableCell className="px-3 py-2 align-top font-mono text-slate-400 whitespace-nowrap">
                  {formatDateTime(l.created_at)}
                </TableCell>
                <TableCell className="px-3 py-2 align-top text-right">
                  <div className="inline-flex items-center gap-1">
                    {onLocateDevice && (
                      <Tooltip content="在 3D 视图中定位该线缆及本端/对端设备" placement="top" className="text-[11px]">
                        <Button
                          size="sm"
                          isIconOnly
                          variant="light"
                          className="h-6 w-6 min-w-6 text-sky-400 hover:text-sky-200"
                          onPress={() => onLocateDevice(l.a_device_id, l.a_rack_id, '3d', l.id)}
                          aria-label="3D 定位线缆"
                        >
                          <Box className="w-3.5 h-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                    {((currentUser ? hasPermission(currentUser, 'cabling:write') : role === 'admin')) && (
                      <>
                        <Tooltip content="修改线缆 / 状态 / 备注" placement="top" className="text-[11px]">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            className="h-6 w-6 min-w-6 text-slate-400 hover:text-sky-300"
                            onPress={() => openEditModal(l)}
                            aria-label="编辑链路"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip content="断开该条网线" placement="top" className="text-[11px]">
                          <Button
                            size="sm"
                            isIconOnly
                            variant="light"
                            className="h-6 w-6 min-w-6 text-rose-500 hover:text-rose-300"
                            onPress={() => setUnlinkTarget(l)}
                            aria-label="断开链路"
                          >
                            <Unplug className="w-3.5 h-3.5" />
                          </Button>
                        </Tooltip>
                      </>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </ResizableTable>
      </div>

      {/* 修改链路信息弹窗 */}
      <Modal isOpen={!!editLink} onClose={() => setEditLink(null)} size="md" placement="center">
        <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
          <ModalHeader className="text-sm font-semibold">
            修改链路 · {editLink?.a_device_name}:{editLink?.a_port_name}
          </ModalHeader>
          <ModalBody className="gap-3">
            <div className="text-xs text-slate-400 bg-slate-800/50 rounded px-2.5 py-1.5">
              对端：
              {editLink?.b_port_id
                ? `${editLink.b_device_name} : ${editLink.b_port_name}`
                : editLink?.b_external || '外部端点'}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select
                disableAnimation
                size="sm"
                label="线缆类型"
                selectedKeys={[editCableKind]}
                onChange={(e) => setEditCableKind(e.target.value || 'other')}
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
                selectedKeys={[editStatus]}
                onChange={(e) => setEditStatus(e.target.value || 'up')}
                classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
              >
                <SelectItem key="up">在用</SelectItem>
                <SelectItem key="reserved">预留</SelectItem>
                <SelectItem key="fault">故障</SelectItem>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Input
                size="sm"
                label="线缆标签"
                value={editCableLabel}
                onValueChange={setEditCableLabel}
                classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
              />
              <Input
                size="sm"
                type="number"
                label="线长 (米)"
                value={editLength}
                onValueChange={setEditLength}
                classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
              />
            </div>
            <Input
              size="sm"
              label="链路备注"
              value={editNote}
              onValueChange={setEditNote}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            {editError && <div className="text-xs text-rose-400">{editError}</div>}
          </ModalBody>
          <ModalFooter className="gap-2">
            <Button size="sm" variant="light" onPress={() => setEditLink(null)}>
              取消
            </Button>
            <Button size="sm" color="primary" isLoading={editSaving} onPress={saveEditLink}>
              保存修改
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={!!unlinkTarget}
        title="断开链路"
        message={`确定断开 ${unlinkTarget?.a_device_name}:${unlinkTarget?.a_port_name} 与对端之间的链路吗？两端端口都会恢复空闲。`}
        onConfirm={doUnlink}
        onClose={() => setUnlinkTarget(null)}
      />

      <AutoDiscoverLinksModal
        isOpen={discoverOpen}
        tourActive={tourActive}
        onBusyChange={handleDiscoverBusyChange}
        onClose={() => setDiscoverOpen(false)}
        onApplied={(summary) => {
          setMsg(summary);
          load();
          onDataMutated?.();
        }}
      />
    </div>
  );
}
