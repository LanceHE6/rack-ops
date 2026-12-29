import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Input,
  Select,
  SelectItem,
} from '@heroui/react';
import { AlertTriangle, PackagePlus, Server } from 'lucide-react';
import { Device, MountDeviceResult, Rack, RoomRow } from '../types';
import { api } from '../api/client';

export interface DeviceMountModalProps {
  isOpen: boolean;
  device: Device | null;
  onClose: () => void;
  onSuccess: (result: MountDeviceResult) => void;
}

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

export function DeviceMountModal({
  isOpen,
  device,
  onClose,
  onSuccess,
}: DeviceMountModalProps) {
  const [rows, setRows] = useState<RoomRow[]>([]);
  const [loadingInit, setLoadingInit] = useState(false);

  const [targetRowId, setTargetRowId] = useState<number>(0);
  const [targetRackId, setTargetRackId] = useState<number>(0);
  const [targetRack, setTargetRack] = useState<Rack | null>(null);
  const [loadingRack, setLoadingRack] = useState(false);

  const [uHeight, setUHeight] = useState<number>(1);
  const uHeightRef = useRef<number>(1);
  const [targetStartU, setTargetStartU] = useState<number>(1);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const deviceId = device?.id;
  const deviceUHeight = device?.u_height;
  const deviceOriginRackId = device?.origin_rack_id;
  const deviceOriginStartU = device?.origin_start_u;

  useEffect(() => {
    uHeightRef.current = Math.max(1, uHeight || 1);
  }, [uHeight]);

  useEffect(() => {
    if (!isOpen || !deviceId) {
      setTargetRowId(0);
      setTargetRackId(0);
      setTargetRack(null);
      setTargetStartU(1);
      setError('');
      setLoadingInit(false);
      return;
    }
    let cancelled = false;
    setError('');
    setTargetRowId(0);
    setTargetRackId(0);
    setTargetRack(null);
    const initHeight = Math.max(1, deviceUHeight || 1);
    setUHeight(initHeight);
    uHeightRef.current = initHeight;
    setTargetStartU(1);
    setLoadingInit(true);

    api
      .getRows()
      .then((rowList) => {
        if (cancelled) return;
        const sortedRows = [...(rowList || [])].sort(
          (a, b) => a.sort_order - b.sort_order || a.id - b.id
        );
        setRows(sortedRows);

        const originRackId = deviceOriginRackId || 0;
        const originRow = originRackId
          ? sortedRows.find((r) => (r.racks || []).some((rk) => rk.id === originRackId))
          : undefined;

        const initRow =
          originRow ||
          sortedRows.find((r) => (r.racks || []).length > 0) ||
          sortedRows[0];
        const initRowId = initRow?.id || 0;
        setTargetRowId(initRowId);

        const initRacks = [...(initRow?.racks || [])].sort(
          (a, b) => a.col_index - b.col_index || a.id - b.id
        );
        const initRackId =
          originRackId && initRacks.some((rk) => rk.id === originRackId)
            ? originRackId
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
  }, [isOpen, deviceId, deviceUHeight, deviceOriginRackId]);

  useEffect(() => {
    if (!isOpen || !targetRackId || !deviceId) {
      setTargetRack(null);
      setLoadingRack(false);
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
        const height = Math.max(1, uHeightRef.current || deviceUHeight || 1);
        const occupied = (rk.devices || []).filter(
          (d) => d.id !== deviceId && d.mount_status !== 'unmounted'
        );
        const fits = (s: number) => {
          if (s < 1 || s + height - 1 > totalU) return false;
          const end = s + height - 1;
          return !occupied.some(
            (o) => !(o.start_u + Math.max(1, o.u_height || 1) - 1 < s || o.start_u > end)
          );
        };

        let picked: number | null = null;
        if (
          deviceOriginRackId &&
          targetRackId === deviceOriginRackId &&
          deviceOriginStartU &&
          fits(deviceOriginStartU)
        ) {
          picked = deviceOriginStartU;
        } else {
          for (let s = 1; s <= totalU - height + 1; s++) {
            if (fits(s)) {
              picked = s;
              break;
            }
          }
        }
        setTargetStartU(picked ?? 1);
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
  }, [isOpen, targetRackId, deviceId, deviceUHeight, deviceOriginRackId, deviceOriginStartU]);

  const rowRacks = useMemo(() => {
    const row = rows.find((r) => r.id === targetRowId);
    return [...(row?.racks || [])].sort(
      (a, b) => a.col_index - b.col_index || a.id - b.id
    );
  }, [rows, targetRowId]);

  const originLocationText = useMemo(() => {
    if (!device || !device.origin_rack_code) return '';
    const parts: string[] = [];
    if (device.origin_row_name) parts.push(device.origin_row_name);
    parts.push(device.origin_rack_code);
    if (device.origin_start_u && device.origin_start_u > 0) {
      parts.push(formatURange(device.origin_start_u, device.u_height));
    }
    return parts.join(' / ');
  }, [device]);

  const safeUHeight = Math.max(1, uHeight || 1);
  const totalU = targetRack?.total_u || 42;

  const slotOwnerMap = useMemo(() => {
    const map: Record<number, Device> = {};
    if (!targetRack?.devices) return map;
    for (const d of targetRack.devices) {
      if ((device && d.id === device.id) || d.mount_status === 'unmounted') continue;
      const h = Math.max(1, d.u_height || 1);
      for (let u = d.start_u; u < d.start_u + h; u++) {
        map[u] = d;
      }
    }
    return map;
  }, [targetRack, device]);

  const canPlaceAt = (startU: number, height = safeUHeight): { valid: boolean; reason?: string } => {
    if (!targetRack) return { valid: false, reason: '请先选择目标机柜' };
    if (height < 1) return { valid: false, reason: '占用 U 高不能小于 1' };
    if (startU < 1) return { valid: false, reason: '起始 U 位不能小于 1' };
    const endU = startU + height - 1;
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

  const placementCheck = canPlaceAt(targetStartU, safeUHeight);

  const findFirstFreeStartU = (height = safeUHeight): number | null => {
    for (let s = 1; s <= totalU - height + 1; s++) {
      if (canPlaceAt(s, height).valid) return s;
    }
    return null;
  };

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
    if (canPlaceAt(clickedU).valid) {
      setTargetStartU(clickedU);
      return;
    }
    const clamped = Math.max(1, Math.min(clickedU, totalU - safeUHeight + 1));
    setTargetStartU(clamped);
  };

  const handleSubmit = async () => {
    if (!device || !targetRackId || !placementCheck.valid) return;
    setSubmitting(true);
    setError('');
    try {
      const resp = await api.mountDevice(device.id, {
        target_rack_id: targetRackId,
        target_start_u: targetStartU,
        u_height: safeUHeight,
      });
      onSuccess(resp.result);
      onClose();
    } catch (err: any) {
      setError(err?.message || '重新上架失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (!device) return null;

  return (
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
        <ModalHeader className="flex items-center gap-2">
          <PackagePlus className="w-4 h-4 text-sky-400 shrink-0" />
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-base font-bold text-slate-100">重新上架</span>
            <span className="text-xs text-slate-400 font-normal">
              {device.name}
            </span>
          </div>
        </ModalHeader>

        <ModalBody className="py-4">
          {error && (
            <div className="mb-3 px-3 py-2 text-xs rounded-lg bg-red-500/10 border border-red-500/35 text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
            {/* 左侧：目标机排、机柜、U高与起始U位 */}
            <div className="md:col-span-7 space-y-4">
              {originLocationText && (
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800 text-xs">
                  <span className="text-slate-400 shrink-0">原位置快照</span>
                  <span className="font-mono text-slate-200 text-right">
                    {originLocationText}
                  </span>
                </div>
              )}

              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-300">
                  目标入柜位置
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
                        {rk.code} {rk.name} ({rk.used_u}/{rk.total_u}U)
                      </SelectItem>
                    ))}
                  </Select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="占用 U 高"
                    type="number"
                    size="sm"
                    min={1}
                    max={totalU}
                    value={String(uHeight)}
                    onChange={(e) => {
                      const nextH = Math.max(1, parseInt(e.target.value, 10) || 1);
                      setUHeight(nextH);
                    }}
                    classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                  />

                  <div className="flex items-end gap-2">
                    <Input
                      label={`起始 U 位 (${formatURange(targetStartU, safeUHeight)})`}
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
                      className="h-10 px-2.5 shrink-0 text-xs"
                      isDisabled={!targetRack || loadingRack}
                      onPress={() => {
                        const first = findFirstFreeStartU();
                        if (first !== null) {
                          setTargetStartU(first);
                          setError('');
                        } else {
                          setError(`目标机柜无连续 ${safeUHeight}U 空闲空间`);
                        }
                      }}
                    >
                      找空位
                    </Button>
                  </div>
                </div>

                {targetRack && !placementCheck.valid && (
                  <div className="px-3 py-2 rounded-lg border text-xs flex items-center gap-2 bg-red-500/10 border-red-500/35 text-red-300">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{placementCheck.reason}</span>
                  </div>
                )}
              </div>
            </div>

            {/* 右侧：目标机柜 U 位占用可视化 */}
            <div className="md:col-span-5 flex flex-col md:border-l md:border-slate-800 md:pl-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-300">
                  目标机柜 U 位
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {targetRack ? `${targetRack.code} / ${totalU}U` : '—'}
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
                      u >= targetStartU && u <= targetStartU + safeUHeight - 1;

                    let rowStyle =
                      'border-[var(--border-subtle)] bg-[var(--bg-slot)] text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:bg-[var(--accent-soft)] cursor-pointer';
                    if (inSelectedRange && placementCheck.valid) {
                      rowStyle =
                        'border-emerald-400 bg-emerald-500/20 text-emerald-300 font-semibold cursor-pointer';
                    } else if (inSelectedRange && !placementCheck.valid) {
                      rowStyle =
                        'border-red-400 bg-red-500/20 text-red-300 font-semibold cursor-pointer';
                    } else if (occ) {
                      rowStyle =
                        'border-slate-800 bg-slate-800/70 text-slate-400 cursor-not-allowed';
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
                            {placementCheck.valid ? `← 放入 ${device.name}` : '← 冲突'}
                          </span>
                        ) : (
                          <span className="text-[10px] text-[var(--text-muted)]">空闲</span>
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
            isDisabled={
              loadingInit || loadingRack || !targetRack || !placementCheck.valid
            }
            onPress={handleSubmit}
          >
            确认上架
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
