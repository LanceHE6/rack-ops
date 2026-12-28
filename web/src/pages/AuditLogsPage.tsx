import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Chip,
  Pagination,
  Button,
  Input,
  Select,
  SelectItem,
} from '@heroui/react';
import { ResizableTable } from '../components/ResizableTable';
import { useFullScreenLoading } from '../components/FullScreenLoading';
import { Calendar, History, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { AuditLog } from '../types';
import { api } from '../api/client';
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

type TimePreset = 'all' | '1h' | 'today' | '7d' | '30d' | 'custom';

const TIME_PRESETS: { key: Exclude<TimePreset, 'custom'>; label: string }[] = [
  { key: 'all', label: '全部时间' },
  { key: '1h', label: '最近 1 小时' },
  { key: 'today', label: '今天' },
  { key: '7d', label: '最近 7 天' },
  { key: '30d', label: '最近 30 天' },
];

const ACTION_LABELS: Record<string, string> = {
  login: '登录',
  change_password: '修改密码',
  user_create: '创建用户',
  user_update: '更新用户',
  user_delete: '删除用户',
  row_create: '创建机排',
  row_update: '更新机排',
  row_delete: '删除机排',
  row_position: '调整机排位置',
  row_restore: '恢复机排',
  rack_create: '创建机柜',
  rack_update: '更新机柜',
  rack_delete: '删除机柜',
  rack_position: '调整机柜位置',
  rack_restore: '恢复机柜',
  layout_apply: '应用机房布局',
  device_create: '创建设备',
  device_update: '更新设备',
  device_move: '迁移设备',
  device_delete: '删除设备',
  tag_create: '创建标签',
  tag_update: '更新标签',
  tag_delete: '删除标签',
  card_create: '添加板卡',
  card_update: '更新板卡',
  card_delete: '删除板卡',
  ports_generate: '批量生成端口',
  port_create: '创建端口',
  port_update: '更新端口',
  port_delete: '删除端口',
  link_create: '创建链路',
  link_update: '更新链路',
  link_delete: '删除链路',
  ports_sync: '同步网口/MAC',
  links_discover: '自动发现连线',
  links_auto_apply: '应用发现连线',
  collect_refresh: '触发采集',
  webssh_connect: '终端连接',
  ipmisol_connect: 'IPMI 控制台连接',
  alert_ignore: '忽略告警',
  alert_restore: '取消忽略告警',
  alert_resolve: '标记告警恢复',
  alert_unresolve: '重新激活告警',
};

const TARGET_TYPE_LABELS: Record<string, string> = {
  device: '设备',
  rack: '机柜',
  row: '机排',
  port: '端口',
  link: '链路',
  tag: '标签',
  topology: '拓扑',
  user: '用户',
  system: '系统',
};

const STATUS_LABELS: Record<string, string> = {
  success: '成功',
  failure: '失败',
};

function formatActionLabel(action: string): string {
  const cn = ACTION_LABELS[action];
  return cn ? `${cn} (${action})` : action;
}

function formatTargetTypeLabel(targetType: string): string {
  const cn = TARGET_TYPE_LABELS[targetType];
  return cn ? `${cn} (${targetType})` : targetType;
}

function formatStatusLabel(status: string): string {
  return STATUS_LABELS[status] || status;
}

function resolveTimeRange(
  preset: TimePreset,
  customStart: string,
  customEnd: string
): { startTime?: string; endTime?: string; validationError?: string } {
  if (preset === 'all') {
    return {};
  }
  if (preset === 'custom') {
    if (customStart && customEnd && customStart > customEnd) {
      return { validationError: '开始时间不能晚于结束时间' };
    }
    let startTime: string | undefined;
    let endTime: string | undefined;
    if (customStart) {
      const d = new Date(customStart);
      if (!Number.isNaN(d.getTime())) startTime = d.toISOString();
    }
    if (customEnd) {
      const d = new Date(customEnd);
      if (!Number.isNaN(d.getTime())) {
        d.setSeconds(59, 999);
        endTime = d.toISOString();
      }
    }
    return { startTime, endTime };
  }

  const now = new Date();
  let start: Date;
  if (preset === '1h') {
    start = new Date(now.getTime() - 60 * 60 * 1000);
  } else if (preset === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  } else if (preset === '7d') {
    start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  } else {
    start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  }
  return {
    startTime: start.toISOString(),
    endTime: now.toISOString(),
  };
}

export function AuditLogsPage() {
  const { runWithLoading } = useFullScreenLoading();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [targetTypeFilter, setTargetTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [timePreset, setTimePreset] = useState<TimePreset>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [availableActions, setAvailableActions] = useState<string[]>([]);
  const [availableTargetTypes, setAvailableTargetTypes] = useState<string[]>([]);

  const requestIdRef = useRef(0);
  const limit = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = keyword.trim();
      setDebouncedKeyword((prev) => {
        if (prev !== trimmed) {
          setPage(1);
        }
        return trimmed;
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const fetchLogs = useCallback(async () => {
    const { startTime, endTime, validationError } = resolveTimeRange(
      timePreset,
      customStart,
      customEnd
    );
    if (validationError) {
      setError(validationError);
      setLogs([]);
      setTotal(0);
      return;
    }

    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const data = await api.getAuditLogs(limit, (page - 1) * limit, {
        q: debouncedKeyword || undefined,
        action: actionFilter !== 'all' ? actionFilter : undefined,
        target_type: targetTypeFilter !== 'all' ? targetTypeFilter : undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        start_time: startTime,
        end_time: endTime,
      });
      if (reqId !== requestIdRef.current) return;
      setLogs(data.items || []);
      setTotal(data.total || 0);
      if (Array.isArray(data.actions)) {
        setAvailableActions(data.actions);
      }
      if (Array.isArray(data.target_types)) {
        setAvailableTargetTypes(data.target_types);
      }
    } catch (err: any) {
      if (reqId !== requestIdRef.current) return;
      setError(err?.message || '审计日志加载失败');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [
    page,
    debouncedKeyword,
    actionFilter,
    targetTypeFilter,
    statusFilter,
    timePreset,
    customStart,
    customEnd,
  ]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const actionOptions = useMemo(
    () => [
      { key: 'all', label: '全部行为' },
      ...availableActions.map((a) => ({ key: a, label: formatActionLabel(a) })),
    ],
    [availableActions]
  );

  const targetTypeOptions = useMemo(
    () => [
      { key: 'all', label: '全部类型' },
      ...availableTargetTypes.map((t) => ({ key: t, label: formatTargetTypeLabel(t) })),
    ],
    [availableTargetTypes]
  );

  const hasActiveFilters = Boolean(
    keyword.trim() ||
      actionFilter !== 'all' ||
      targetTypeFilter !== 'all' ||
      statusFilter !== 'all' ||
      timePreset !== 'all' ||
      customStart ||
      customEnd
  );

  const handleReset = () => {
    setKeyword('');
    setDebouncedKeyword('');
    setActionFilter('all');
    setTargetTypeFilter('all');
    setStatusFilter('all');
    setTimePreset('all');
    setCustomStart('');
    setCustomEnd('');
    setError('');
    setPage(1);
  };

  const handlePresetSelect = (preset: Exclude<TimePreset, 'custom'>) => {
    setTimePreset(preset);
    setCustomStart('');
    setCustomEnd('');
    setPage(1);
  };

  const handleCustomTimeChange = (kind: 'start' | 'end', value: string) => {
    if (kind === 'start') {
      setCustomStart(value);
      if (!value && !customEnd) {
        setTimePreset('all');
      } else {
        setTimePreset('custom');
      }
    } else {
      setCustomEnd(value);
      if (!customStart && !value) {
        setTimePreset('all');
      } else {
        setTimePreset('custom');
      }
    }
    setPage(1);
  };

  const getActionColor = (action: string) => {
    if (action.includes('delete')) return 'danger';
    if (action.includes('create') || action.includes('connect')) return 'primary';
    if (action.includes('update')) return 'warning';
    return 'default';
  };

  return (
    <div className={PAGE_SHELL_CLASS}>
      {/* 顶部工具栏与筛选 */}
      <div className={`${PAGE_TOOLBAR_CLASS} flex-col items-stretch`} data-tour="audit-filters">
        <div className="flex flex-wrap items-center gap-2">
          <Chip
            size="sm"
            variant="flat"
            className={TOOLBAR_CHIP_CLASS}
            startContent={<History className="w-3 h-3 ml-1 text-sky-400" />}
          >
            共 {total} 条审计记录
          </Chip>

          <Input
            size="sm"
            isClearable
            placeholder="搜索操作人 / 行为 / 目标对象 / IP"
            value={keyword}
            onValueChange={(val) => {
              setKeyword(val);
              if (val === '') {
                setDebouncedKeyword('');
                setPage(1);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setDebouncedKeyword(keyword.trim());
                setPage(1);
              }
            }}
            startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
            className="w-80 flex-1 min-w-[240px]"
            classNames={TOOLBAR_INPUT_CLASSNAMES}
          />

          <Select
            disableAnimation
            size="sm"
            selectedKeys={[
              actionOptions.some((o) => o.key === actionFilter) ? actionFilter : 'all',
            ]}
            onChange={(e) => {
              setActionFilter(e.target.value || 'all');
              setPage(1);
            }}
            className="w-48"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="操作行为筛选"
          >
            {actionOptions.map((opt) => (
              <SelectItem key={opt.key}>{opt.label}</SelectItem>
            ))}
          </Select>

          <Select
            disableAnimation
            size="sm"
            selectedKeys={[
              targetTypeOptions.some((o) => o.key === targetTypeFilter) ? targetTypeFilter : 'all',
            ]}
            onChange={(e) => {
              setTargetTypeFilter(e.target.value || 'all');
              setPage(1);
            }}
            className="w-36"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="目标类型筛选"
          >
            {targetTypeOptions.map((opt) => (
              <SelectItem key={opt.key}>{opt.label}</SelectItem>
            ))}
          </Select>

          <Select
            disableAnimation
            size="sm"
            selectedKeys={[statusFilter]}
            onChange={(e) => {
              setStatusFilter(e.target.value || 'all');
              setPage(1);
            }}
            className="w-28"
            classNames={TOOLBAR_SELECT_CLASSNAMES}
            aria-label="状态筛选"
          >
            <SelectItem key="all">全部状态</SelectItem>
            <SelectItem key="success">成功</SelectItem>
            <SelectItem key="failure">失败</SelectItem>
          </Select>

          <div className="ml-auto flex items-center gap-2">
            {hasActiveFilters && (
              <Button
                size="sm"
                variant="flat"
                color="warning"
                className="h-8 text-xs"
                startContent={<RotateCcw className="w-3 h-3" />}
                onPress={handleReset}
              >
                重置筛选
              </Button>
            )}
            <Button
              size="sm"
              variant="flat"
              className={TOOLBAR_REFRESH_BTN_CLASS}
              startContent={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onPress={() => runWithLoading(() => fetchLogs(), '正在刷新审计日志...')}
            >
              刷新
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400 flex items-center gap-1 mr-1">
            <Calendar className="w-3.5 h-3.5 text-sky-400" />
            时间范围:
          </span>

          <div className="flex flex-wrap items-center gap-1">
            {TIME_PRESETS.map((preset) => {
              const active = timePreset === preset.key;
              return (
                <Button
                  key={preset.key}
                  size="sm"
                  variant={active ? 'solid' : 'flat'}
                  color={active ? 'primary' : 'default'}
                  className={`h-7 min-w-0 px-2.5 text-xs ${
                    active ? '' : 'bg-slate-800/70 text-slate-300 hover:bg-slate-700/70'
                  }`}
                  onPress={() => handlePresetSelect(preset.key)}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 ml-0 sm:ml-2">
            <input
              type="datetime-local"
              aria-label="开始时间"
              value={customStart}
              onChange={(e) => handleCustomTimeChange('start', e.target.value)}
              className={`h-7 rounded-lg border px-2 text-xs font-mono text-slate-200 bg-slate-900 [color-scheme:dark] focus:outline-none focus:border-sky-500 ${
                timePreset === 'custom' && customStart ? 'border-sky-500/80' : 'border-slate-700'
              }`}
            />
            <span className="text-xs text-slate-500">至</span>
            <input
              type="datetime-local"
              aria-label="结束时间"
              value={customEnd}
              onChange={(e) => handleCustomTimeChange('end', e.target.value)}
              className={`h-7 rounded-lg border px-2 text-xs font-mono text-slate-200 bg-slate-900 [color-scheme:dark] focus:outline-none focus:border-sky-500 ${
                timePreset === 'custom' && customEnd ? 'border-sky-500/80' : 'border-slate-700'
              }`}
            />
          </div>
        </div>
      </div>

      {error && <div className="px-5 py-2 text-xs text-rose-400">{error}</div>}

      <div className={PAGE_CONTENT_CLASS}>
        <ResizableTable
          aria-label="审计追踪表"
          radius="lg"
          classNames={MANAGEMENT_TABLE_CLASSNAMES}
        >
          <TableHeader>
            <TableColumn className="w-12 text-center">序号</TableColumn>
            <TableColumn>时间</TableColumn>
            <TableColumn>操作人</TableColumn>
            <TableColumn>操作行为</TableColumn>
            <TableColumn>目标对象</TableColumn>
            <TableColumn>客户端 IP</TableColumn>
            <TableColumn>状态</TableColumn>
            <TableColumn>变更明细</TableColumn>
          </TableHeader>
          <TableBody
            emptyContent={hasActiveFilters ? '未找到匹配的审计记录' : '暂无审计记录'}
            items={logs.map((log, idx) => ({ ...log, _idx: (page - 1) * limit + idx + 1 }))}
          >
            {(item) => (
              <TableRow key={item.id}>
                <TableCell className="text-center font-mono text-slate-400">{item._idx}</TableCell>
                <TableCell className="font-mono text-slate-400">
                  {new Date(item.created_at).toLocaleString()}
                </TableCell>
                <TableCell>
                  <span className="font-semibold">{item.username}</span>
                  <span className="text-[10px] text-slate-400 ml-1">({item.role})</span>
                </TableCell>
                <TableCell>
                  <Chip size="sm" variant="flat" color={getActionColor(item.action)} className="text-[11px] h-5">
                    {formatActionLabel(item.action)}
                  </Chip>
                </TableCell>
                <TableCell>
                  <span className="font-mono text-slate-300">
                    {formatTargetTypeLabel(item.target_type)}: {item.target_name || item.target_id}
                  </span>
                </TableCell>
                <TableCell className="font-mono text-slate-400">
                  {item.client_ip || 'local'}
                </TableCell>
                <TableCell>
                  <Chip
                    size="sm"
                    variant="dot"
                    color={item.status === 'success' ? 'success' : 'danger'}
                    className="text-[11px]"
                  >
                    {formatStatusLabel(item.status)}
                  </Chip>
                </TableCell>
                <TableCell>
                  <span
                    className="font-mono text-[11px] text-slate-400 truncate max-w-xs block"
                    title={item.detail_json}
                  >
                    {item.detail_json || '--'}
                  </span>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </ResizableTable>

        {total > limit && (
          <div className="flex justify-center pt-3 shrink-0">
            <Pagination
              total={Math.ceil(total / limit)}
              page={page}
              onChange={setPage}
              size="sm"
              color="primary"
            />
          </div>
        )}
      </div>
    </div>
  );
}
