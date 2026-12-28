import { useEffect, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Chip,
  Input,
} from '@heroui/react';
import { ArrowDown, ArrowUp, Check, Cpu, Database, EthernetPort, Grid2x2, Server, ShieldAlert } from 'lucide-react';
import { Rack, Device } from '../types';
import { useTheme } from '../useTheme';

const CELL = 12;
const RAIL_W = 28;

interface Props {
  isOpen: boolean;
  onClose: () => void;
  rack: Rack | null;
  initialStartU?: number;
  onConfirm: (startU: number, uHeight: number) => void;
  tourActive?: boolean;
}

const TYPE_STYLE: Record<string, { bg: string; border: string; icon: typeof Server }> = {
  server: { bg: 'linear-gradient(135deg, #0284c7 0%, #1d4ed8 100%)', border: 'rgba(125, 211, 252, 0.5)', icon: Server },
  switch: { bg: 'linear-gradient(135deg, #059669 0%, #047857 100%)', border: 'rgba(110, 231, 183, 0.5)', icon: EthernetPort },
  storage: { bg: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)', border: 'rgba(252, 211, 77, 0.5)', icon: Database },
  other: { bg: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)', border: 'rgba(196, 181, 253, 0.5)', icon: Cpu },
};

function findOverlap(devices: Device[], start: number, height: number): Device | null {
  const end = start + height - 1;
  for (const d of devices) {
    const dStart = d.start_u;
    const dEnd = d.start_u + d.u_height - 1;
    if (start <= dEnd && end >= dStart) return d;
  }
  return null;
}

export function PlacementModal({ isOpen, onClose, rack, initialStartU, onConfirm, tourActive = false }: Props) {
  const totalU = rack?.total_u || 42;
  const devices = rack?.devices || [];
  const light = useTheme() === 'light';
  const [uHeight, setUHeight] = useState(1);
  const [startU, setStartU] = useState(1);

  const clampStart = (value: number, height: number) => {
    const maxStart = Math.max(1, totalU - height + 1);
    return Math.max(1, Math.min(maxStart, value));
  };

  useEffect(() => {
    if (!isOpen) return;
    const h = Math.max(1, uHeight);
    setStartU(clampStart(initialStartU || 1, h));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialStartU, rack?.id]);

  useEffect(() => {
    setStartU((s) => clampStart(s, uHeight));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uHeight]);

  const overlap = findOverlap(devices, startU, uHeight);
  const valid = !overlap && startU >= 1 && startU + uHeight - 1 <= totalU;
  const heights = [1, 2, 4, 6, 8];

  const uLabels = [];
  for (let u = totalU; u >= 1; u -= 2) {
    uLabels.push(
      <span
        key={u}
        className="absolute left-0 w-[24px] text-right text-[8px] font-mono text-slate-500 leading-none select-none"
        style={{ bottom: (u - 1) * CELL + CELL / 2 - 4 }}
      >
        {u}
      </span>
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      isDismissable={!tourActive}
      isKeyboardDismissDisabled={tourActive}
      classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
    >
      <ModalContent>
        <ModalHeader className="border-b border-slate-800 flex items-center gap-2">
          <Grid2x2 className="w-4 h-4 text-sky-400" />
          选择设备 U 数与安装位置
          {rack && (
            <span className="text-xs font-mono text-sky-400 ml-1">
              ({rack.code} · {rack.name})
            </span>
          )}
        </ModalHeader>
        <ModalBody className="py-4 space-y-4">
          <div data-tour="placement-height" className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-slate-400">占用高度：</span>
            {heights.map((h) => (
              <Button
                key={h}
                size="sm"
                variant={uHeight === h ? 'solid' : 'bordered'}
                color={uHeight === h ? 'primary' : 'default'}
                className={`text-xs h-7 min-w-12 ${uHeight === h ? '' : 'border-slate-600 text-slate-300'}`}
                onPress={() => setUHeight(h)}
              >
                {h}U
              </Button>
            ))}
            <div className="w-24">
              <Input
                size="sm"
                type="number"
                value={String(uHeight)}
                onChange={(e) => setUHeight(Math.max(1, Math.min(totalU, parseInt(e.target.value) || 1)))}
                classNames={{ inputWrapper: 'bg-slate-800 border-slate-700 h-7 min-h-7' }}
              />
            </div>
            <span className="text-[11px] text-slate-500">机柜共 {totalU}U</span>
          </div>

          <div data-tour="placement-ruler" className="flex items-start gap-3">
            <div className="flex-1 max-h-[340px] overflow-y-auto rounded-xl border border-slate-700/80 bg-slate-950 p-3">
              <div
                className="relative mx-auto w-full max-w-[320px] cursor-pointer"
                style={{ height: totalU * CELL }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const fromBottom = rect.bottom - e.clientY;
                  const clickedU = Math.floor(fromBottom / CELL) + 1;
                  setStartU(clampStart(clickedU, uHeight));
                }}
              >
                {/* 背景网格（每 U 一格，与 2D 机排视图一致） */}
                <div
                  className="absolute inset-0 rounded border border-slate-700/60"
                  style={{
                    background: light ? '#eef3fa' : '#0a0f1c',
                    backgroundImage: light
                      ? `repeating-linear-gradient(0deg, transparent 0 ${CELL - 1}px, rgba(148, 163, 184, 0.5) ${CELL - 1}px ${CELL}px)`
                      : `repeating-linear-gradient(0deg, transparent 0 ${CELL - 1}px, rgba(71, 85, 105, 0.35) ${CELL - 1}px ${CELL}px)`,
                  }}
                />
                {uLabels}

                {devices.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="text-[10px] text-slate-600 italic">空机柜 · 点击任意 U 位放置</span>
                  </div>
                )}

                {/* 已安装设备块 */}
                {devices.map((dev) => {
                  const style = TYPE_STYLE[dev.type] || TYPE_STYLE.other;
                  const Icon = style.icon;
                  const offline = dev.telemetry?.online_status === 'offline';
                  const critical = dev.telemetry?.health_status === 'critical';
                  const warning = dev.telemetry?.health_status === 'warning';
                  const ledColor = offline || critical ? '#f87171' : warning ? '#fbbf24' : '#4ade80';
                  const h = dev.u_height * CELL - 2;
                  return (
                    <div
                      key={dev.id}
                      className="absolute rounded-[4px] border overflow-hidden pointer-events-none"
                      style={{
                        left: RAIL_W + 3,
                        right: 6,
                        bottom: (dev.start_u - 1) * CELL + 1,
                        height: h,
                        background: style.bg,
                        borderColor: style.border,
                        filter: offline ? 'saturate(0.35) brightness(0.75)' : undefined,
                        boxShadow: '0 2px 6px rgba(0,0,0,0.4)',
                      }}
                    >
                      <div className="flex items-center h-full px-1.5 gap-1">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: ledColor, boxShadow: `0 0 5px ${ledColor}` }}
                        />
                        {h >= 20 && <Icon className="w-3 h-3 text-white/80 shrink-0" />}
                        <span className="text-[9px] font-semibold text-white truncate leading-none">
                          {dev.name}
                        </span>
                        <span className="ml-auto text-[8px] font-mono text-white/75 shrink-0">
                          U{dev.start_u}{dev.u_height > 1 ? `~${dev.start_u + dev.u_height - 1}` : ''}
                        </span>
                      </div>
                    </div>
                  );
                })}

                {/* 待放置设备预览块 */}
                <div
                  className={`absolute rounded-[4px] border-2 border-dashed pointer-events-none flex items-center px-2 transition-all ${
                    valid
                      ? 'bg-sky-500/30 border-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.45)]'
                      : 'bg-red-500/30 border-red-400 shadow-[0_0_12px_rgba(248,113,113,0.45)]'
                  }`}
                  style={{
                    left: RAIL_W + 3,
                    right: 6,
                    bottom: (startU - 1) * CELL + 1,
                    height: Math.max(uHeight * CELL - 2, 10),
                  }}
                >
                  <span className={`text-[9px] font-mono font-bold truncate ${valid ? 'text-sky-100' : 'text-red-100'}`}>
                    U{startU}{uHeight > 1 ? `~U${startU + uHeight - 1}` : ''}（{valid ? '待放置' : '位置冲突'}）
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 pt-1">
              <Button
                size="sm"
                isIconOnly
                variant="flat"
                className="text-slate-300 bg-slate-800"
                onPress={() => setStartU((s) => clampStart(s + 1, uHeight))}
                title="上移 1U"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </Button>
              <Button
                size="sm"
                isIconOnly
                variant="flat"
                className="text-slate-300 bg-slate-800"
                onPress={() => setStartU((s) => clampStart(s - 1, uHeight))}
                title="下移 1U"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className={`font-mono font-semibold ${valid ? 'text-sky-300' : 'text-red-300'}`}>
              将占用 U{startU} ~ U{startU + uHeight - 1}（{uHeight}U）
            </span>
            {overlap ? (
              <Chip size="sm" color="danger" variant="flat" startContent={<ShieldAlert className="w-3 h-3" />}>
                与「{overlap.name}」(U{overlap.start_u}~U{overlap.start_u + overlap.u_height - 1}) 冲突
              </Chip>
            ) : (
              <Chip size="sm" color="success" variant="flat" startContent={<Check className="w-3 h-3" />}>
                位置可用
              </Chip>
            )}
          </div>
        </ModalBody>
        <ModalFooter className="border-t border-slate-800">
          <Button variant="light" onPress={onClose}>
            取消
          </Button>
          <Button
            color="primary"
            data-tour="placement-confirm"
            isDisabled={!valid}
            onPress={() => {
              onConfirm(startU, uHeight);
            }}
          >
            确定并填写设备信息
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
