import React from 'react';

/** 端口形状图标：电口画 RJ45 卡口，光口画 SFP 笼子；颜色跟随状态 */
interface Props {
  kind: string;
  size?: number;
  className?: string;
}

export function PortIcon({ kind, size = 16, className = '' }: Props) {
  const isFiber = ['sfp', 'sfp_plus', 'sfp28', 'qsfp', 'qsfp28', 'lc'].includes(kind);
  if (isFiber) {
    // 光口：外框 + 内部弹片，右侧留 latch 缺口
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} fill="none" aria-hidden>
        <rect x="1.5" y="4" width="11" height="8" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="3.2" y="6" width="7.4" height="4" rx="0.6" fill="currentColor" opacity="0.35" />
        <path d="M12.5 6.2h1.6v3.6h-1.6" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'rj45') {
    // 电口：RJ45 插座轮廓 + 8 个金手指 + 下方卡扣缺口
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} fill="none" aria-hidden>
        <path
          d="M2.6 3.2h10.8v7.2h-2.6l-.9 2.4H6.1l-.9-2.4H2.6z"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <path key={i} d={`M4.4 ${5 + i * 0.62}v0.4`} stroke="currentColor" strokeWidth="0.9" />
        ))}
        <rect x="4.4" y="4.6" width="7.2" height="4.4" rx="0.4" fill="currentColor" opacity="0.22" />
      </svg>
    );
  }
  // 未知/其他：通用方块缺口
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} fill="none" aria-hidden>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.4" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2.4 1.6" />
    </svg>
  );
}
