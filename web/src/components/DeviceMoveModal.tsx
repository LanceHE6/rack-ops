import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Input,
  Checkbox,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  Chip,
} from '@heroui/react';
import {
  ArrowRightLeft,
  Cable,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Server,
} from 'lucide-react';
import {
  CablingLinkRow,
  Device,
  DeviceLinkAction,
  MoveDeviceResult,
  Rack,
  RoomRow,
} from '../types';
import { api } from '../api/client';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  device: Device | null;
  onMoved: (result: MoveDeviceResult) => void | Promise<void>;
}

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

export function DeviceMoveModal({ isOpen, onClose, device, onMoved }: Props) {
  const [rows, setRows] = useState<RoomRow[]>([]);
  const [loadingInit, setLoadingInit] = useState(false);

  const [targetRowId, setTargetRowId] = useState<number>(0);
  const [targetRackId, setTargetRackId] = useState<number>(0);
  const [targetRack, setTargetRack] = useState<Rack | null>(null);
  const [loadingRack, setLoadingRack] = useState(false);

  const [targetStartU, setTargetStartU] = useState<number>(1);
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [linkAction, setLinkAction] = useState<DeviceLinkAction>('keep');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  // 打开弹窗时拉取机排/机柜列表以及当前设备连线情况
  useEffect(() => {
    if (!isOpen || !device) return;
    let cancelled = false;
    setError('');
    setLinkAction('keep');
    setConfirmOpen(false);
    setTargetStartU(device.start_u || 1);
    setLoadingInit(true);

    Promise.all([api.getRows(), api.listLinks({ device_id: device.id })])
      .then(([rowList, devLinks]) => {
        if (cancelled) return;
        const sortedRows = [...(rowList || [])].sort(
          (a, b) => a.sort_order - b.sort_order || a.id - b.id
        );
        setRows(sortedRows);
        setLinks(devLinks || []);

        const curRow = sortedRows.find((r) =>
          (r.racks || []).some((rk) => rk.id === device.rack_id)
        );
        const initRowId = curRow?.id || sortedRows[0]?.id || 0;
        setTargetRowId(initRowId);
        const initRacks =
          sortedRows.find((r) => r.id === initRowId)?.racks || [];
        const initRackId =
          initRacks.some((rk) => rk.id === device.rack_id)
            ? device.rack_id
            : initRacks[0]?.id || 0;
        setTargetRackId(initRackId);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || '加载机房机柜信息失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingInit(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, device]);

  // 目标机柜变化时加载机柜完整 U 位与设备占用情况
  useEffect(() => {
    if (!isOpen || !targetRackId || !device) {
      setTargetRack(null);
      return;
    }
    let cancelled = false;
    setLoadingRack(true);
    setError('');

    api
      .getRack(targetRackId)
      .then((rk) => {
        if (cancelled) return;
        setTargetRack(rk);

        const totalU = rk.total_u || 42;
        const uHeight = Math.max(1, device.u_height || 1);
        const others = (rk.devices || []).filter((d) => d.id !== device.id);
        const fits = (s: number) => {
          if (s < 1 || s + uHeight - 1 > totalU) return false;
          const end = s + uHeight - 1;
          return !others.some(
            (o) => !(o.start_u + Math.max(1, o.u_height || 1) - 1 < s || o.start_u > end)
          );
        };

        // 优先保留原 U 位，否则自动定位首个空闲起始 U 位
        const preferred = device.start_u || 1;
        if (fits(preferred)) {
          setTargetStartU(preferred);
        } else {
          for (let s = 1; s <= totalU - uHeight + 1; s++) {
            if (fits(s)) {
              setTargetStartU(s);
              break;
            }
          }
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || '加载目标机柜空间失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingRack(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, targetRackId, device]);

  const rowRacks = useMemo(() => {
    const row = rows.find((r) => r.id === targetRowId);
    return [...(row?.racks || [])].sort(
      (a, b) => a.col_index - b.col_index || a.id - b.id
    );
  }, [rows, targetRowId]);

  const currentLocationText = useMemo(() => {
    if (!device) return '--';
    const curRow = rows.find((r) =>
      (r.racks || []).some((rk) => rk.id === device.rack_id)
    );
    const curRack = curRow?.racks?.find((rk) => rk.id === device.rack_id);
    const rowLabel = device.row_name || curRow?.name || '';
    const rackLabel = device.rack_code || curRack?.code || `#${device.rack_id}`;
    return `${rowLabel ? `${rowLabel} · ` : ''}${rackLabel} · ${formatURange(
      device.start_u,
      device.u_height
    )}`;
  }, [device, rows]);

  const targetRowName = useMemo(
    () => rows.find((r) => r.id === targetRowId)?.name || '',
    [rows, targetRowId]
  );

  const uHeight = Math.max(1, device?.u_height || 1);
  const totalU = targetRack?.total_u || 42;

  // 构建目标机柜每 U 的占用映射（忽略正在移动的当前设备自身）
  const slotOwnerMap = useMemo(() => {
    const map: Record<number, Device> = {};
    if (!targetRack?.devices) return map;
    for (const d of targetRack.devices) {
      if (device && d.id === device.id) continue;
      const h = Math.max(1, d.u_height || 1);
      for (let u = d.start_u; u < d.start_u + h; u++) {
        map[u] = d;
      }
    }
    return map;
  }, [targetRack, device]);

  const canPlaceAt = (startU: number): { valid: boolean; reason?: string } => {
    if (!targetRack) return { valid: false, reason: '请先选择目标机柜' };
    if (startU < 1) return { valid: false, reason: '起始 U 位不能小于 1' };
    const endU = startU + uHeight - 1;
    if (endU > totalU) {
      return {
        valid: false,
        reason: `超出目标机柜高度上限（需 U${startU}~U${endU}，机柜共 ${totalU}U）`,
      };
    }
    const conflicts: string[] = [];
    const seen = new Set<number>();
    for (let u = startU; u <= endU; u++) {
      const occ = slotOwnerMap[u];
      if (occ && !seen.has(occ.id)) {
        seen.add(occ.id);
        conflicts.push(`${occ.name} (${formatURange(occ.start_u, occ.u_height)})`);
      }
    }
    if (conflicts.length > 0) {
      return { valid: false, reason: `与设备重叠：${conflicts.join('、')}` };
    }
    return { valid: true };
  };

  const placementCheck = canPlaceAt(targetStartU);

  const findFirstFreeStartU = (): number | null => {
    for (let s = 1; s <= totalU - uHeight + 1; s++) {
      if (canPlaceAt(s).valid) return s;
    }
    return null;
  };

  const isCrossRack = Boolean(device && targetRackId && targetRackId !== device.rack_id);
  const isUnchanged = Boolean(
    device && targetRackId === device.rack_id && targetStartU === device.start_u
  );

  // 统计当前设备关联的物理连线分类
  const linkStats = useMemo(() => {
    if (!device) return { total: 0, sameRack: 0, other: 0 };
    let sameRack = 0;
    let other = 0;
    for (const l of links) {
      const peerDeviceId =
        l.a_device_id === device.id ? l.b_device_id : l.a_device_id;
      const peerRackId =
        l.a_device_id === device.id ? l.b_rack_id : l.a_rack_id;
      if (peerDeviceId && peerDeviceId !== device.id && peerRackId === device.rack_id) {
        sameRack++;
      } else {
        other++;
      }
    }
    return { total: links.length, sameRack, other };
  }, [links, device]);

  // 防止选了 unlink_same_rack 后又切回同机柜或同机柜无连线
  useEffect(() => {
    if (!isCrossRack && linkAction === 'unlink_same_rack') {
      setLinkAction('keep');
    }
    if (isCrossRack && linkStats.sameRack === 0 && linkAction === 'unlink_same_rack') {
      setLinkAction('keep');
    }
  }, [isCrossRack, linkStats.sameRack, linkAction]);

  const handleRowChange = (newRowIdStr: string) => {
    const newRowId = Number(newRowIdStr);
    if (!newRowId) return;
    setTargetRowId(newRowId);
    const nextRacks = [...(rows.find((r) => r.id === newRowId)?.racks || [])].sort(
      (a, b) => a.col_index - b.col_index || a.id - b.id
    );
    setTargetRackId(nextRacks[0]?.id || 0);
  };

  const handleSlotClick = (clickedU: number) => {
    // 若直接以 clickedU 为起点可放下，直接使用；若靠近机柜顶部导致越界，尝试贴顶拟合
    if (canPlaceAt(clickedU).valid) {
      setTargetStartU(clickedU);
      return;
    }
    const clamped = Math.max(1, Math.min(clickedU, totalU - uHeight + 1));
    setTargetStartU(clamped);
  };

  const executeMove = async () => {
    if (!device || !targetRackId) return;
    setConfirmOpen(false);
    setSubmitting(true);
    setError('');
    try {
      const resp = await api.moveDevice(device.id, {
        target_rack_id: targetRackId,
        target_start_u: targetStartU,
        link_action: linkAction,
      });
      await onMoved(resp.result);
      onClose();
    } catch (err: any) {
      setError(err?.message || '设备迁移失败');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmSummary = useMemo(() => {
    if (!device || !targetRack) return '';
    const toDesc = `${targetRowName ? `${targetRowName} · ` : ''}${targetRack.code} · ${formatURange(
      targetStartU,
      uHeight
    )}`;
    let linkDesc = '';
    if (linkStats.total > 0) {
      if (linkAction === 'unlink_all') {
        linkDesc = `同时断开该设备的全部 ${linkStats.total} 条网口连线（不可恢复）。`;
      } else if (linkAction === 'unlink_same_rack' && isCrossRack) {
        linkDesc = `同时断开与原机柜设备的 ${linkStats.sameRack} 条跳线，保留其余 ${linkStats.other} 条连线（不可恢复）。`;
      } else {
        linkDesc = `保留现有全部 ${linkStats.total} 条网口连线并随设备迁至目标机柜。`;
      }
    }
    return `确定将设备「${device.name}」（${uHeight}U）从 ${currentLocationText} 迁移至 ${toDesc} 吗？${
      linkDesc ? `\n\n连线处理：${linkDesc}` : ''
    }`;
  }, [
    device,
    targetRack,
    targetRowName,
    targetStartU,
    uHeight,
    currentLocationText,
    linkStats,
    linkAction,
    isCrossRack,
  ]);

  if (!device) return null;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        size="3xl"
        scrollBehavior="inside"
        classNames={{
          base: 'bg-slate-900 border border-slate-700 text-slate-100',
          header: 'border-b border-slate-800',
          footer: 'border-t border-slate-800',
        }}
      >
        <ModalContent>
          <ModalHeader className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
                <ArrowRightLeft className="w-4 h-4 text-sky-400" />
              </div>
              <div>
                <div className="text-base font-bold text-slate-100">
                  迁移设备
                </div>
                <div className="text-xs text-slate-400 font-normal flex items-center gap-2">
                  <span className="font-semibold text-slate-200">{device.name}</span>
                  <span>·</span>
                  <span>当前位置：{currentLocationText}</span>
                  <Chip size="sm" variant="flat" className="h-4 text-[10px]">
                    {uHeight}U
                  </Chip>
                </div>
              </div>
            </div>
          </ModalHeader>

          <ModalBody className="py-4">
            {error && (
              <div className="mb-3 px-3 py-2 text-xs rounded-lg bg-red-950/80 border border-red-700 text-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              {/* 左侧：目标位置与连线可选项 */}
              <div className="md:col-span-7 space-y-4">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
                  <div className="text-xs font-semibold text-slate-300">
                    1. 目标位置
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Select
                      disableAnimation
                      label="目标机排"
                      size="sm"
                      isLoading={loadingInit}
                      selectedKeys={targetRowId ? [String(targetRowId)] : []}
                      onChange={(e) => handleRowChange(e.target.value)}
                      classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                    >
                      {rows.map((r) => (
                        <SelectItem key={String(r.id)} textValue={r.name}>
                          {r.name}（{(r.racks || []).length} 柜）
                        </SelectItem>
                      ))}
                    </Select>

                    <Select
                      disableAnimation
                      label="目标机柜"
                      size="sm"
                      isDisabled={rowRacks.length === 0}
                      selectedKeys={targetRackId ? [String(targetRackId)] : []}
                      onChange={(e) => {
                        const id = Number(e.target.value);
                        if (id) setTargetRackId(id);
                      }}
                      classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                    >
                      {rowRacks.map((rk) => (
                        <SelectItem key={String(rk.id)} textValue={`${rk.code} ${rk.name}`}>
                          {rk.code} · {rk.name} ({rk.used_u}/{rk.total_u}U)
                        </SelectItem>
                      ))}
                    </Select>
                  </div>

                  <div className="flex items-end gap-2">
                    <Input
                      label={`目标起始 U 位 (占用 ${uHeight}U → ${formatURange(
                        targetStartU,
                        uHeight
                      )})`}
                      type="number"
                      size="sm"
                      min={1}
                      max={totalU}
                      value={String(targetStartU)}
                      onChange={(e) => setTargetStartU(parseInt(e.target.value, 10) || 1)}
                      classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                    />
                    <Button
                      size="sm"
                      variant="flat"
                      color="primary"
                      className="h-10 px-3 shrink-0 text-xs"
                      startContent={<Sparkles className="w-3.5 h-3.5" />}
                      isDisabled={!targetRack || loadingRack}
                      onPress={() => {
                        const first = findFirstFreeStartU();
                        if (first !== null) {
                          setTargetStartU(first);
                          setError('');
                        } else {
                          setError(`目标机柜无连续 ${uHeight}U 空闲空间`);
                        }
                      }}
                    >
                      自动找空位
                    </Button>
                  </div>

                  {/* 空间校验状态条 */}
                  {targetRack && (
                    <div
                      className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
                        placementCheck.valid
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                      }`}
                    >
                      {placementCheck.valid ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>
                            目标区间{' '}
                            <strong className="font-mono">
                              {targetRack.code} · {formatURange(targetStartU, uHeight)}
                            </strong>{' '}
                            可用
                            {isCrossRack ? '（跨机柜迁移）' : isUnchanged ? '（位置未变化）' : '（同机柜调位）'}
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>{placementCheck.reason}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* 连线处理选项 */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <Cable className="w-3.5 h-3.5 text-sky-400" />
                      <span>2. 连线处理</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      共 {linkStats.total} 条连线
                      {linkStats.total > 0 && isCrossRack
                        ? `（原机柜内 ${linkStats.sameRack} / 跨柜或外部 ${linkStats.other}）`
                        : ''}
                    </span>
                  </div>

                  {linkStats.total === 0 ? (
                    <p className="text-xs text-slate-500">
                      当前设备暂无已登记连线
                    </p>
                  ) : !isCrossRack ? (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-400">
                        同机柜调位默认保留全部 {linkStats.total} 条连线
                      </p>
                      <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/50">
                        <Checkbox
                          size="sm"
                          color="danger"
                          isSelected={linkAction === 'unlink_all'}
                          onValueChange={(checked) => setLinkAction(checked ? 'unlink_all' : 'keep')}
                          classNames={{ label: 'text-xs' }}
                        >
                          <div>
                            <div className="font-medium text-slate-200">
                              断开该设备全部 {linkStats.total} 条连线
                            </div>
                            <div className="text-[11px] text-slate-500">
                              清除所有物理连线记录（不可恢复）
                            </div>
                          </div>
                        </Checkbox>
                      </div>
                    </div>
                  ) : (
                    <RadioGroup
                      value={linkAction}
                      onValueChange={(v) => setLinkAction(v as DeviceLinkAction)}
                      classNames={{ wrapper: 'gap-2' }}
                    >
                      {(
                        [
                          {
                            value: 'keep' as DeviceLinkAction,
                            title: `保留全部连线（${linkStats.total} 条）`,
                            desc:
                              linkStats.sameRack > 0
                                ? `连线随设备迁至目标机柜，原同机柜 ${linkStats.sameRack} 条跳线转为跨机柜连线`
                                : '连线随设备迁至目标机柜',
                            disabled: false,
                          },
                          {
                            value: 'unlink_same_rack' as DeviceLinkAction,
                            title: `断开原机柜内连线（断开 ${linkStats.sameRack} 条，保留 ${linkStats.other} 条）`,
                            desc:
                              linkStats.sameRack > 0
                                ? '移除与原机柜内其他设备的连线，保留跨机柜及外部连线'
                                : '无连向原机柜内其他设备的跳线',
                            disabled: linkStats.sameRack === 0,
                          },
                          {
                            value: 'unlink_all' as DeviceLinkAction,
                            title: `断开全部连线（${linkStats.total} 条）`,
                            desc: '清除该设备全部现有网口连线',
                            disabled: false,
                          },
                        ]
                      ).map((opt) => (
                        <div
                          key={opt.value}
                          onClick={() => {
                            if (!opt.disabled) setLinkAction(opt.value);
                          }}
                          className={`p-2.5 rounded-lg border text-xs transition-colors ${
                            opt.disabled
                              ? 'opacity-45 border-slate-800/60 bg-slate-900/20 cursor-not-allowed'
                              : linkAction === opt.value
                              ? opt.value === 'keep'
                                ? 'border-sky-500/60 bg-sky-500/10 cursor-pointer'
                                : 'border-amber-500/60 bg-amber-500/10 cursor-pointer'
                              : 'border-slate-800 bg-slate-900/40 hover:bg-slate-900/80 cursor-pointer'
                          }`}
                        >
                          <Radio
                            value={opt.value}
                            isDisabled={opt.disabled}
                            size="sm"
                            color={opt.value === 'keep' ? 'primary' : 'warning'}
                            classNames={{ label: 'text-xs' }}
                          >
                            <div>
                              <div className="font-medium text-slate-200">{opt.title}</div>
                              <div className="text-[11px] text-slate-400 mt-0.5">{opt.desc}</div>
                            </div>
                          </Radio>
                        </div>
                      ))}
                    </RadioGroup>
                  )}
                </div>
              </div>

              {/* 右侧：目标机柜 U 位可视化预览（点击直接选槽） */}
              <div className="md:col-span-5 flex flex-col rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-slate-300">
                    目标机柜 U 位
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {targetRack ? `${targetRack.code} · ${totalU}U` : '--'}
                  </span>
                </div>

                {loadingRack ? (
                  <div className="flex-1 min-h-[280px] flex items-center justify-center text-xs text-slate-500">
                    加载目标机柜 U 位...
                  </div>
                ) : (
                  <div className="max-h-[340px] overflow-y-auto pr-1 space-y-0.5 font-mono text-[11px]">
                    {Array.from({ length: totalU }, (_, idx) => totalU - idx).map((u) => {
                      const occ = slotOwnerMap[u];
                      const inSelectedRange =
                        u >= targetStartU && u <= targetStartU + uHeight - 1;
                      const isOriginalSlot =
                        !isCrossRack &&
                        u >= device.start_u &&
                        u < device.start_u + uHeight;

                      let rowStyle =
                        'border-slate-800/70 bg-slate-900/40 text-slate-500 hover:border-sky-500/50 hover:bg-sky-500/10 cursor-pointer';
                      if (inSelectedRange && placementCheck.valid) {
                        rowStyle =
                          'border-emerald-400 bg-emerald-500/20 text-emerald-200 font-semibold cursor-pointer';
                      } else if (inSelectedRange && !placementCheck.valid) {
                        rowStyle =
                          'border-rose-400 bg-rose-500/25 text-rose-200 font-semibold cursor-pointer';
                      } else if (occ) {
                        rowStyle =
                          'border-slate-800 bg-slate-800/70 text-slate-400 cursor-not-allowed';
                      } else if (isOriginalSlot) {
                        rowStyle =
                          'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:border-sky-400 cursor-pointer';
                      }

                      return (
                        <div
                          key={u}
                          onClick={() => {
                            if (!occ) handleSlotClick(u);
                          }}
                          className={`flex items-center justify-between px-2 py-1 rounded border transition-colors ${rowStyle}`}
                          title={
                            occ
                              ? `已占用：${occ.name} (${formatURange(occ.start_u, occ.u_height)})`
                              : `点击将设备放置从 U${u} 开始`
                          }
                        >
                          <span className="w-9 shrink-0">U{u}</span>
                          {occ ? (
                            <span className="truncate flex items-center gap-1 text-[10px]">
                              <Server className="w-3 h-3 shrink-0 opacity-70" />
                              <span className="truncate">{occ.name}</span>
                            </span>
                          ) : inSelectedRange ? (
                            <span className="text-[10px] truncate">
                              {placementCheck.valid
                                ? `← 放入 ${device.name}`
                                : '← 冲突'}
                            </span>
                          ) : isOriginalSlot ? (
                            <span className="text-[10px] text-sky-300/80">原位置</span>
                          ) : (
                            <span className="text-[10px] text-slate-600">空闲</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="flat" size="sm" onPress={onClose} isDisabled={submitting}>
              取消
            </Button>
            <Button
              color="primary"
              size="sm"
              isLoading={submitting}
              isDisabled={loadingInit || loadingRack || !placementCheck.valid || isUnchanged}
              onPress={() => setConfirmOpen(true)}
            >
              确认迁移
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={confirmOpen}
        title="确认迁移设备"
        message={confirmSummary}
        confirmLabel={linkAction === 'keep' ? '确认迁移' : '确认迁移并断开连线'}
        confirmColor={linkAction === 'keep' ? 'primary' : 'warning'}
        onConfirm={executeMove}
        onClose={() => setConfirmOpen(false)}
      />
    </>
  );
}
