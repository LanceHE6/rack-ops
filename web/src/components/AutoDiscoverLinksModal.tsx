import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Chip,
  Checkbox,
  Select,
  SelectItem,
  Spinner,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
  Tooltip,
} from '@heroui/react';
import { ResizableTable } from './ResizableTable';
import { Wand2, RefreshCw, CheckCircle2, AlertTriangle, XCircle, ArrowRight } from 'lucide-react';
import { api } from '../api/client';
import { DiscoveredCandidate, DiscoverLinksResponse, PortReadinessSummary } from '../types';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onApplied: (summary: string) => void;
  tourActive?: boolean;
  onBusyChange?: (busy: boolean) => void;
}

const SOURCE_TEXT: Record<string, { label: string; color: 'success' | 'primary' | 'secondary' | 'warning' }> = {
  lldp_bidirectional: { label: '双向 LLDP', color: 'success' },
  'lldp+mac': { label: 'LLDP + MAC', color: 'success' },
  lldp: { label: 'LLDP', color: 'primary' },
  mac: { label: 'MAC 地址表', color: 'warning' },
};

const CONF_TEXT: Record<string, { label: string; cls: string }> = {
  high: { label: '高', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' },
  medium: { label: '中', cls: 'text-sky-300 bg-sky-500/15 border-sky-500/30' },
  low: { label: '低', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/30' },
};

const CABLE_OPTIONS = [
  { key: 'cat6a', label: 'Cat6a 网线' },
  { key: 'cat6', label: 'Cat6 网线' },
  { key: 'om3', label: 'OM3 光纤' },
  { key: 'om4', label: 'OM4 光纤' },
  { key: 'dac', label: 'DAC 高速线' },
  { key: 'mpo', label: 'MPO 主干' },
  { key: 'other', label: '其他' },
];

const speedLabel = (mbps: number) =>
  mbps >= 1000 ? `${mbps / 1000}G` : mbps > 0 ? `${mbps}M` : '';

export function AutoDiscoverLinksModal({
  isOpen,
  onClose,
  onApplied,
  tourActive = false,
  onBusyChange,
}: Props) {
  const [scanning, setScanning] = useState(false);
  const [syncingPorts, setSyncingPorts] = useState(false);
  const [applying, setApplying] = useState(false);
  const [userModified, setUserModified] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const [readiness, setReadiness] = useState<PortReadinessSummary | null>(null);
  const [data, setData] = useState<DiscoverLinksResponse | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'all' | 'new' | 'conflict' | 'exact_match'>('all');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [cableOverrides, setCableOverrides] = useState<Record<string, string>>({});

  const loadReadiness = async () => {
    try {
      const sum = await api.getPortReadiness();
      setReadiness(sum);
    } catch {
      // 忽略前置统计拉取失败，不阻塞扫描
    }
  };

  const runScan = async () => {
    setScanning(true);
    setError('');
    try {
      const res = await api.discoverLinks();
      setData(res);
      if (res.readiness) {
        setReadiness(res.readiness);
      } else {
        loadReadiness();
      }
      // 默认自动勾选高/中置信度的新增连线（同一端口只默认选中优先级最高的一条，避免同批冲突）
      const initial = new Set<string>();
      const usedPorts = new Set<number>();
      for (const c of res.candidates) {
        if (c.status === 'new' && c.confidence !== 'low') {
          if (!usedPorts.has(c.a_port_id) && !usedPorts.has(c.b_port_id)) {
            initial.add(c.key);
            usedPorts.add(c.a_port_id);
            usedPorts.add(c.b_port_id);
          }
        }
      }
      setSelectedKeys(initial);
      setCableOverrides({});
      setUserModified(false);
    } catch (err: any) {
      setError(err?.message || '交换机拓扑发现失败');
    } finally {
      setScanning(false);
    }
  };

  const syncMissingAndRescan = async () => {
    setSyncingPorts(true);
    setError('');
    setSyncNotice('');
    try {
      const resp = await api.syncDevicePorts({ missing_only: true });
      const results = resp.results || [];
      const nicOk = results.filter((r) => r.synced > 0).length;
      const bmcOk = results.filter((r) => r.bmc_synced).length;
      const failCount = results.filter((r) => r.error).length;
      setSyncNotice(
        results.length === 0
          ? '没有需要补采 MAC 的主机'
          : `补采完成（共 ${results.length} 台）：同步业务网口 ${nicOk} 台，回填 BMC MAC ${bmcOk} 台${
              failCount > 0 ? `，未连通 ${failCount} 台` : ''
            }`
      );
      await loadReadiness();
      await runScan();
    } catch (err: any) {
      setError(err?.message || '补采主机网口 MAC 失败');
    } finally {
      setSyncingPorts(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setTab('all');
      setSyncNotice('');
      setUserModified(false);
      loadReadiness();
      runScan();
    } else {
      setUserModified(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const isBusy = Boolean(syncingPorts || applying || userModified);

  useEffect(() => {
    onBusyChange?.(isOpen && isBusy);
  }, [isOpen, isBusy, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  const candidates = data?.candidates || [];
  const filtered = useMemo(() => {
    if (tab === 'all') return candidates;
    return candidates.filter((c) => c.status === tab);
  }, [candidates, tab]);

  const toggleKey = (c: DiscoveredCandidate) => {
    if (c.status === 'exact_match') return;
    setUserModified(true);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(c.key)) next.delete(c.key);
      else next.add(c.key);
      return next;
    });
  };

  const selectAllNew = () => {
    setUserModified(true);
    const next = new Set<string>();
    for (const c of candidates) {
      if (c.status === 'new') next.add(c.key);
    }
    setSelectedKeys(next);
  };

  const selectWithConflicts = () => {
    setUserModified(true);
    const next = new Set(selectedKeys);
    for (const c of candidates) {
      if (c.status === 'new' || c.status === 'conflict') next.add(c.key);
    }
    setSelectedKeys(next);
  };

  const selectedItems = useMemo(
    () => candidates.filter((c) => selectedKeys.has(c.key) && c.status !== 'exact_match'),
    [candidates, selectedKeys]
  );

  const conflictSelectedCount = useMemo(
    () => selectedItems.filter((c) => c.status === 'conflict').length,
    [selectedItems]
  );

  const handleApply = async () => {
    if (selectedItems.length === 0) return;
    setApplying(true);
    setError('');
    try {
      const items = selectedItems.map((c) => ({
        a_port_id: c.a_port_id,
        b_port_id: c.b_port_id,
        cable_kind: cableOverrides[c.key] || c.cable_kind || 'other',
        cable_label: '',
        note: `自动发现 (${SOURCE_TEXT[c.source]?.label || c.source})`,
        replace_existing: c.status === 'conflict',
      }));
      const res = await api.applyDiscoveredLinks(items, 'up');
      const parts: string[] = [];
      if (res.created > 0) parts.push(`新建 ${res.created} 条`);
      if (res.replaced > 0) parts.push(`覆盖替换 ${res.replaced} 条`);
      if (res.skipped_existing > 0) parts.push(`已一致跳过 ${res.skipped_existing} 条`);
      if (res.skipped_conflict > 0) parts.push(`冲突跳过 ${res.skipped_conflict} 条`);
      onApplied(parts.length ? `自动连线完成：${parts.join('，')}` : '已完成应用');
      onClose();
    } catch (err: any) {
      setError(err?.message || '应用候选连线失败');
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="5xl"
      placement="center"
      isDismissable={!tourActive}
      isKeyboardDismissDisabled={tourActive}
    >
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100 max-h-[88vh] flex flex-col overflow-hidden">
        <ModalHeader className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3 shrink-0">
          <div className="flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-sky-400" />
            <span className="text-sm font-semibold">自动发现连线（交换机 LLDP + MAC 预览审核）</span>
          </div>
          <div data-tour="discover-header-actions" className="flex items-center gap-2 mr-6">
            {readiness && (readiness.missing_bmc_mac_hosts > 0 || readiness.missing_nic_mac_hosts > 0) && (
              <Button
                size="sm"
                variant="flat"
                color="secondary"
                className="h-7 text-xs"
                isLoading={syncingPorts}
                startContent={!syncingPorts ? <RefreshCw className="w-3.5 h-3.5" /> : undefined}
                onPress={syncMissingAndRescan}
                isDisabled={scanning || applying}
              >
                补采缺失 MAC 并重扫
              </Button>
            )}
            <Button
              size="sm"
              variant="flat"
              color="primary"
              className="h-7 text-xs"
              startContent={<RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />}
              onPress={runScan}
              isDisabled={scanning || syncingPorts || applying}
            >
              重新只读扫描
            </Button>
          </div>
        </ModalHeader>

        <ModalBody data-tour="discover-body" className="py-3 flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
          {readiness && (
            <div
              className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 shrink-0 ${
                readiness.missing_bmc_mac_hosts > 0 || readiness.missing_nic_mac_hosts > 0
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              }`}
            >
              <span>
                端口 MAC 就绪情况：共 {readiness.total_hosts} 台主机
                {readiness.missing_bmc_mac_hosts > 0 || readiness.missing_nic_mac_hosts > 0
                  ? `，${readiness.missing_bmc_mac_hosts} 台缺 BMC MAC，${readiness.missing_nic_mac_hosts} 台缺业务口 MAC`
                  : '，业务口与 BMC MAC 均已就绪'}
              </span>
              {syncNotice && <span className="text-sky-300">{syncNotice}</span>}
            </div>
          )}

          {error && (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {syncingPorts ? (
            <div className="flex flex-col items-center justify-center py-14 gap-3 text-slate-400 text-xs">
              <Spinner size="md" color="secondary" />
              <span>正在并发采集缺失 MAC 的主机网卡与带外 BMC 口…</span>
            </div>
          ) : scanning ? (
            <div className="flex flex-col items-center justify-center py-14 gap-3 text-slate-400 text-xs">
              <Spinner size="md" color="primary" />
              <span>正在只读登录以太网交换机抓取 LLDP 邻居与 MAC 地址表，请稍候…</span>
            </div>
          ) : data ? (
            <>
              {/* 交换机采集状态概览 */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 shrink-0">
                <div className="text-[11px] text-slate-400 mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    交换机探测状态（{data.stats.ok_switches}/{data.stats.total_switches} 台成功；已跳过博科 FC 与无管理设备）
                  </span>
                  {(data.stats.unmatched_macs || 0) > 0 && (
                    <span className="text-amber-300">
                      另有 {data.stats.unmatched_switch_ports} 个交换机端口学到 {data.stats.unmatched_macs} 个未匹配 MAC（可能来自缺 MAC 的网卡/BMC 或未纳管设备）
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {data.switches.map((sw) => (
                    <Tooltip
                      key={sw.device_id}
                      content={
                        sw.ok
                          ? `${sw.mgmt_ip} (${sw.protocol.toUpperCase()}) · LLDP 邻居 ${sw.lldp_count} 条 · MAC 表 ${sw.mac_count} 条`
                          : `${sw.mgmt_ip} · 失败: ${sw.error}`
                      }
                      placement="top"
                      className="text-[11px]"
                    >
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono ${
                          sw.ok
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                        }`}
                      >
                        {sw.ok ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                        {sw.device_name}
                        {sw.ok && (
                          <span className="text-[10px] opacity-75">
                            L:{sw.lldp_count}/M:{sw.mac_count}
                          </span>
                        )}
                      </span>
                    </Tooltip>
                  ))}
                </div>
              </div>

              {/* 状态筛选与快速勾选工具栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5">
                  {[
                    { k: 'all' as const, label: `全部 (${candidates.length})` },
                    { k: 'new' as const, label: `可新增 (${data.stats.new_count})` },
                    { k: 'conflict' as const, label: `冲突可覆盖 (${data.stats.conflict_count})` },
                    { k: 'exact_match' as const, label: `已一致 (${data.stats.exact_count})` },
                  ].map((item) => (
                    <button
                      key={item.k}
                      onClick={() => setTab(item.k)}
                      className={`px-2.5 py-1 rounded text-xs transition border ${
                        tab === item.k
                          ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                          : 'bg-slate-800/60 border-slate-700/70 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="flat" className="h-7 text-[11px] bg-slate-800" onPress={selectAllNew}>
                    全选可新增
                  </Button>
                  {data.stats.conflict_count > 0 && (
                    <Button
                      size="sm"
                      variant="flat"
                      color="warning"
                      className="h-7 text-[11px]"
                      onPress={selectWithConflicts}
                    >
                      含冲突覆盖全选
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="light"
                    className="h-7 text-[11px] text-slate-400"
                    onPress={() => {
                      setUserModified(true);
                      setSelectedKeys(new Set());
                    }}
                  >
                    清空勾选
                  </Button>
                </div>
              </div>

              {/* 候选列表（独立滚动区域 + 吸顶表头） */}
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <ResizableTable
                  aria-label="自动发现候选连线表"
                  radius="lg"
                  classNames={{
                    base: 'flex-1 min-h-0 flex flex-col',
                    wrapper: 'flex-1 min-h-0 bg-slate-950/55 border border-slate-800 shadow-sm rounded-2xl p-2.5 overflow-auto',
                    table: 'min-w-[820px] w-full text-xs',
                    th: 'bg-slate-800/80 text-slate-400 text-xs font-medium h-9 px-2.5 whitespace-nowrap first:rounded-l-xl last:rounded-r-xl',
                    td: 'text-xs py-2.5 px-2.5 align-middle',
                  }}
                >
                  <TableHeader>
                    <TableColumn className="w-12 text-center">序号</TableColumn>
                    <TableColumn className="w-9 text-center">选</TableColumn>
                    <TableColumn>本端（交换机）</TableColumn>
                    <TableColumn className="w-6 text-center" aria-label="方向"> </TableColumn>
                    <TableColumn>对端（设备 / 网口）</TableColumn>
                    <TableColumn>依据 / 置信度</TableColumn>
                    <TableColumn className="w-32">线缆类型</TableColumn>
                    <TableColumn>状态与冲突说明</TableColumn>
                  </TableHeader>
                  <TableBody
                    emptyContent="当前筛选条件下未匹配到候选连线，可先核查端口 MAC 与交换机连通性"
                    items={filtered.map((c, idx) => ({ ...c, _idx: idx + 1 }))}
                  >
                    {(c) => {
                      const checked = selectedKeys.has(c.key);
                      const isExact = c.status === 'exact_match';
                      const srcMeta = SOURCE_TEXT[c.source] || { label: c.source, color: 'primary' as const };
                      const confMeta = CONF_TEXT[c.confidence] || CONF_TEXT.medium;
                      const cableVal = cableOverrides[c.key] || c.cable_kind || 'other';
                      return (
                        <TableRow
                          key={c.key}
                          onClick={() => toggleKey(c)}
                          className={`transition ${
                            isExact
                              ? 'opacity-55 bg-slate-950/30'
                              : checked
                              ? 'bg-sky-500/8 hover:bg-sky-500/12 cursor-pointer'
                              : 'hover:bg-slate-800/40 cursor-pointer'
                          }`}
                        >
                          <TableCell className="text-center font-mono text-slate-400 whitespace-nowrap">{c._idx}</TableCell>
                          <TableCell className="px-2.5 py-2 text-center" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              size="sm"
                              isSelected={isExact ? true : checked}
                              isDisabled={isExact}
                              onValueChange={() => toggleKey(c)}
                              aria-label={`选择 ${c.a_device_name}:${c.a_port_name}`}
                            />
                          </TableCell>
                          <TableCell className="px-2.5 py-2">
                            <div className="font-medium text-slate-200 flex items-center gap-1.5">
                              <span>{c.a_device_name}</span>
                              {c.a_rack_code && (
                                <span className="text-[10px] px-1 rounded bg-slate-800 text-slate-400">
                                  {c.a_rack_code}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-sky-300">
                              {c.a_port_name}
                              {speedLabel(c.a_port_speed_mbps) && (
                                <span className="text-slate-500 ml-1">({speedLabel(c.a_port_speed_mbps)})</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-center text-slate-600">
                            <ArrowRight className="w-3.5 h-3.5 inline" />
                          </TableCell>
                          <TableCell className="px-2.5 py-2">
                            <div className="font-medium text-slate-200 flex items-center gap-1.5">
                              <span>{c.b_device_name}</span>
                              {c.b_rack_code && (
                                <span className="text-[10px] px-1 rounded bg-slate-800 text-slate-400">
                                  {c.b_rack_code}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-emerald-300">
                              {c.b_port_name}
                              {speedLabel(c.b_port_speed_mbps) && (
                                <span className="text-slate-500 ml-1">({speedLabel(c.b_port_speed_mbps)})</span>
                              )}
                              {c.b_port_mac && <span className="text-slate-500 ml-1.5">{c.b_port_mac}</span>}
                            </div>
                          </TableCell>
                          <TableCell className="px-2.5 py-2">
                            <div className="flex items-center gap-1">
                              <Chip size="sm" variant="flat" color={srcMeta.color} className="h-5 text-[10px]">
                                {srcMeta.label}
                              </Chip>
                              <span className={`text-[10px] px-1.5 py-0.5 rounded border ${confMeta.cls}`}>
                                {confMeta.label}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 mt-0.5 max-w-[14rem] truncate" title={c.reason}>
                              {c.reason}
                            </div>
                          </TableCell>
                          <TableCell className="px-2.5 py-2" onClick={(e) => e.stopPropagation()}>
                            <Select
                              disableAnimation
                              size="sm"
                              isDisabled={isExact}
                              selectedKeys={[cableVal]}
                              onChange={(e) => {
                                setUserModified(true);
                                setCableOverrides((prev) => ({ ...prev, [c.key]: e.target.value || c.cable_kind }));
                              }}
                              aria-label="线缆类型"
                              classNames={{ trigger: 'bg-slate-800 border-slate-700 h-7 min-h-7' }}
                            >
                              {CABLE_OPTIONS.map((opt) => (
                                <SelectItem key={opt.key}>{opt.label}</SelectItem>
                              ))}
                            </Select>
                          </TableCell>
                          <TableCell className="px-2.5 py-2">
                            {c.status === 'new' && (
                              <span className="text-emerald-400 font-medium">可新增</span>
                            )}
                            {c.status === 'exact_match' && (
                              <span className="text-sky-400">已一致（无需重复）</span>
                            )}
                            {c.status === 'conflict' && (
                              <div className="space-y-0.5">
                                <span className="text-amber-300 inline-flex items-center gap-1 font-medium">
                                  <AlertTriangle className="w-3 h-3" />
                                  冲突（勾选将覆盖）
                                </span>
                                {c.existing_links?.map((ex) => (
                                  <div key={`${ex.link_id}-${ex.side}`} className="text-[10px] text-rose-300/90">
                                    原 {ex.port_name} ↔ {ex.peer_text}
                                  </div>
                                ))}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    }}
                  </TableBody>
                </ResizableTable>
              </div>
            </>
          ) : null}
        </ModalBody>

        <ModalFooter data-tour="discover-footer" className="border-t border-slate-800 flex items-center justify-between shrink-0">
          <span className="text-xs text-slate-400">
            已选 <span className="text-slate-100 font-semibold">{selectedItems.length}</span> 条待生成
            {conflictSelectedCount > 0 && (
              <span className="text-amber-300 ml-1.5">（其中 {conflictSelectedCount} 条将覆盖替换现有连线）</span>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="light" onPress={onClose} isDisabled={applying}>
              取消
            </Button>
            <Button
              size="sm"
              color="primary"
              isLoading={applying}
              isDisabled={scanning || selectedItems.length === 0}
              onPress={handleApply}
            >
              确认生成 {selectedItems.length} 条网线
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
