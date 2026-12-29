/** 后台管理类表格页面（网口接线 / 设备总览 / 告警监控 / 审计追踪 / 成员管理）统一布局与 HeroUI Table 样式 */
export const PAGE_SHELL_CLASS = 'h-[calc(100vh-65px)] flex flex-col';

export const PAGE_TOOLBAR_CLASS =
  'rk-toolbar flex flex-wrap items-center gap-2 px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] shrink-0';

export const PAGE_CONTENT_CLASS = 'flex-1 min-h-0 p-4 flex flex-col overflow-hidden';

export const TOOLBAR_INPUT_CLASSNAMES = {
  inputWrapper: 'bg-slate-900 border-slate-700 h-8 min-h-8',
};

export const TOOLBAR_SELECT_CLASSNAMES = {
  trigger: 'bg-slate-900 border-slate-700 h-8 min-h-8',
};

export const TOOLBAR_CHIP_CLASS = 'bg-slate-800/80 text-slate-300 h-7 text-xs';

export const TOOLBAR_REFRESH_BTN_CLASS = 'h-8 text-[13px] bg-slate-800 text-slate-200';

export const TOOLBAR_ACTION_BTN_CLASS = 'h-8 text-[13px]';

export const MANAGEMENT_TABLE_CLASSNAMES = {
  base: 'flex-1 min-h-0 flex flex-col',
  wrapper:
    'rk-table-wrapper flex-1 min-h-0 bg-slate-900/70 border border-slate-800/80 shadow-sm rounded-2xl p-0 overflow-auto',
  table: 'min-w-[720px] w-full text-[13.5px]',
  th: 'bg-slate-800 text-slate-300 text-[13px] font-semibold h-11 px-3.5 whitespace-nowrap text-left first:rounded-none last:rounded-none',
  td: 'text-[13.5px] py-2.5 px-3.5 align-middle text-left text-slate-200',
};

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}
