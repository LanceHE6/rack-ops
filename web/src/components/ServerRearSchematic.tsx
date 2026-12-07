import React from 'react';
import { ServerRearLayout, RearSlotSpec } from '../three/serverLayouts';

interface Props {
  layout: ServerRearLayout;
  selectedSlot: string;
  onSelectSlot: (slotId: string) => void;
  /** 已占用槽位 -> 占用端口/网卡简要描述 */
  occupiedMap?: Record<string, string>;
  /** 点击已占用槽位时是否允许切换 */
  allowSelectOccupied?: boolean;
  /** 是否允许选择专用 BMC 槽位（默认禁止，避免普通网卡误选） */
  allowBmcSlot?: boolean;
}

/** 2U 服务器背面卡槽交互示意图（与 3D 背面坐标系 1:1 映射） */
export function ServerRearSchematic({
  layout,
  selectedSlot,
  onSelectSlot,
  occupiedMap = {},
  allowSelectOccupied = true,
  allowBmcSlot = false,
}: Props) {
  const toPercentRect = (box: { x: number; y: number; w: number; h: number }) => ({
    left: `${(box.x + 0.5 - box.w / 2) * 100}%`,
    top: `${(0.5 - box.y - box.h / 2) * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
  });

  const renderSlot = (slot: RearSlotSpec) => {
    const occupiedText = occupiedMap[slot.id];
    const isSelected = selectedSlot === slot.id;
    const isOccupied = Boolean(occupiedText);
    const bmcLocked = slot.kind === 'bmc' && !allowBmcSlot;
    const disabled = bmcLocked || (isOccupied && !allowSelectOccupied && !isSelected);

    return (
      <button
        key={slot.id}
        type="button"
        disabled={disabled}
        title={
          bmcLocked
            ? 'BMC 专用管理网口（不可选作业务网卡槽位）'
            : occupiedText
            ? `${slot.label}（已占用：${occupiedText}）`
            : `${slot.label}（空闲，点击选择）`
        }
        onClick={() => onSelectSlot(slot.id)}
        style={toPercentRect(slot)}
        className={`absolute rounded border text-[9px] leading-none flex items-center justify-between px-1.5 transition-all select-none ${
          bmcLocked
            ? 'border-teal-800/60 bg-teal-950/35 text-teal-400/70 opacity-75 cursor-not-allowed'
            : isSelected
            ? 'border-sky-400 bg-sky-500/25 text-sky-100 ring-1 ring-sky-400 shadow-sm shadow-sky-500/30 z-10'
            : isOccupied
            ? 'border-amber-500/60 bg-amber-500/15 text-amber-200 hover:border-amber-400'
            : 'border-slate-600 bg-slate-800/80 text-slate-300 hover:border-sky-400/70 hover:bg-slate-700/80'
        } ${disabled && !bmcLocked ? 'opacity-60 cursor-not-allowed' : !bmcLocked ? 'cursor-pointer' : ''}`}
      >
        <span className="font-mono font-semibold shrink-0">{slot.shortLabel}</span>
        <span className="text-[8px] opacity-75 truncate ml-1">
          {bmcLocked
            ? '专用'
            : occupiedText || (slot.orientation === 'vertical' ? '竖槽' : '空槽')}
        </span>
      </button>
    );
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>背面视图（{layout.label}）</span>
        <div className="flex items-center gap-2 text-[10px]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-sky-500/40 border border-sky-400" />
            已选
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-amber-500/25 border border-amber-500/60" />
            已有网卡
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-slate-800 border border-slate-600" />
            空槽
          </span>
        </div>
      </div>

      {/* 2U 三等分背板交互画布 */}
      <div className="relative w-full h-28 rounded-lg border border-slate-700 bg-slate-950/90 overflow-hidden shadow-inner">
        {/* 右上：2×2 系统盘（左右两列，每列上下两块横盘） */}
        {layout.diskBays.map((disk) => (
          <div
            key={disk.id}
            style={toPercentRect(disk)}
            title={disk.label}
            className="absolute rounded border border-cyan-900/70 bg-slate-900/90 flex items-center justify-between px-1.5 text-[8px] font-mono text-slate-400 pointer-events-none"
          >
            <span className="w-1 h-3 rounded-sm bg-cyan-500/60" />
            <span className="truncate">{disk.label}</span>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/75 shrink-0" />
          </div>
        ))}

        {/* 右下：2 个电源模块 */}
        {layout.psus.map((psu) => (
          <div
            key={psu.id}
            style={toPercentRect(psu)}
            title={`${psu.label}（电源模块）`}
            className="absolute rounded border border-slate-700/90 bg-slate-800/55 flex items-center justify-center gap-1.5 text-[9px] font-mono text-slate-400 pointer-events-none"
          >
            <span>{psu.id}</span>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500/70" />
          </div>
        ))}

        {/* 左下左侧：USB / VGA 管理区 */}
        {layout.ioBlocks.map((io) => (
          <div
            key={io.id}
            style={toPercentRect(io)}
            title={io.label}
            className="absolute rounded border border-indigo-900/70 bg-indigo-950/35 flex items-center justify-center text-[8px] font-mono text-indigo-300 pointer-events-none"
          >
            {io.label}
          </div>
        ))}

        {/* 左 3 + BMC网口 + 中 4 可选槽位 */}
        {layout.slots.map(renderSlot)}
      </div>
    </div>
  );
}
