import { useEffect, useState } from 'react';
import { Button, Chip, Tabs, Tab } from '@heroui/react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Compass,
  HelpCircle,
  History,
  KeyRound,
  Layers,
  LayoutList,
  Network,
  RefreshCw,
  Tag as TagIcon,
  Users,
  X,
} from 'lucide-react';
import { User } from '../../types';
import { roleChipColor, roleLabel } from '../../utils/permissions';
import {
  ChecklistItemView,
  FULL_WALKTHROUGH_TOUR_ID,
  GuideAction,
  GuideAppTab,
  GuideProgressMetrics,
  GuideStorageState,
  getChecklistItems,
  getGuideFaqs,
  getModuleGuides,
  getTourScenario,
} from './guideConfig';

interface Props {
  isOpen: boolean;
  disableEsc?: boolean;
  currentUser: User;
  guideState: GuideStorageState;
  metrics: GuideProgressMetrics | null;
  metricsLoading: boolean;
  metricsError: string | null;
  onClose: () => void;
  onRefreshMetrics: () => void;
  onToggleManualDone: (stepId: string) => void;
  onSwitchTab: (tab: GuideAppTab) => void;
  onOpenChangePassword: () => void;
  onStartTour: (tourId?: string) => void;
}

type DrawerTab = 'checklist' | 'modules' | 'faq';

function renderModuleIcon(tab: GuideAppTab) {
  const cls = 'w-4 h-4 text-sky-400 shrink-0';
  switch (tab) {
    case 'topology':
      return <Layers className={cls} />;
    case 'nettopo':
      return <Network className={cls} />;
    case 'cabling':
      return <Cable className={cls} />;
    case 'devices':
      return <LayoutList className={cls} />;
    case 'alerts':
      return <AlertTriangle className={cls} />;
    case 'audit':
      return <History className={cls} />;
    case 'users':
      return <Users className={cls} />;
    case 'tags':
      return <TagIcon className={cls} />;
  }
}

export function OnboardingGuideDrawer({
  isOpen,
  disableEsc = false,
  currentUser,
  guideState,
  metrics,
  metricsLoading,
  metricsError,
  onClose,
  onRefreshMetrics,
  onToggleManualDone,
  onSwitchTab,
  onOpenChangePassword,
  onStartTour,
}: Props) {
  const faqs = getGuideFaqs(currentUser);
  const [activeTab, setActiveTab] = useState<DrawerTab>('checklist');
  const [expandedFaqId, setExpandedFaqId] = useState<string | null>(faqs[0]?.id ?? null);

  // 切换账号时恢复默认 Tab 与 FAQ 展开项
  useEffect(() => {
    setActiveTab('checklist');
    setExpandedFaqId(getGuideFaqs(currentUser)[0]?.id ?? null);
  }, [currentUser.id]);

  // 打开抽屉时刷新真实进度
  useEffect(() => {
    if (isOpen) {
      onRefreshMetrics();
    }
  }, [isOpen, onRefreshMetrics]);

  // Esc 关闭（有上层弹窗打开时交由上层弹窗处理 Esc）
  useEffect(() => {
    if (!isOpen || disableEsc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, disableEsc, onClose]);

  if (!isOpen) return null;

  const checklist = getChecklistItems(currentUser, metrics, guideState);
  const doneCount = checklist.filter((item) => item.completed).length;
  const totalCount = checklist.length;
  const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const moduleGuides = getModuleGuides(currentUser);

  const isActionAvailable = (action: GuideAction): boolean => {
    if (action.type !== 'start_tour') return true;
    return getTourScenario(currentUser, action.tourId).steps.length > 0;
  };

  const handleAction = (action: GuideAction) => {
    if (action.type === 'open_change_password') {
      onOpenChangePassword();
      return;
    }
    if (action.type === 'start_tour') {
      onStartTour(action.tourId);
      return;
    }
    if (action.type === 'switch_tab' && action.tab) {
      onSwitchTab(action.tab);
      onClose();
    }
  };

  const renderChecklistCard = (item: ChecklistItemView) => {
    const manualLabel = currentUser.role === 'admin' ? '标记已完成' : '标记已掌握';
    const manualDoneLabel = currentUser.role === 'admin' ? '已完成' : '已掌握';

    return (
      <div
        key={item.id}
        className={`rounded-xl border p-3.5 transition-colors ${
          item.completed
            ? 'bg-emerald-500/10 border-emerald-500/35'
            : 'bg-slate-800 border-slate-700'
        }`}
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 shrink-0">
            {item.completed ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            ) : (
              <Circle className="w-4 h-4 text-slate-500" />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-100 leading-snug">
                  {item.step}. {item.title}
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">{item.summary}</p>
              </div>
              <Chip
                size="sm"
                variant="flat"
                color={item.completed ? 'success' : item.autoDetected ? 'default' : 'primary'}
                className="text-[10px] h-5 shrink-0"
              >
                {item.completed
                  ? item.autoDetected
                    ? '自动达标'
                    : manualDoneLabel
                  : item.autoDetected
                  ? '自动检测'
                  : '手动勾选'}
              </Chip>
            </div>

            {item.metricBadge && (
              <div className="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-500/10 border border-sky-500/25 text-[11px] font-mono text-sky-400">
                {item.metricBadge}
              </div>
            )}

            <ul className="space-y-1 text-[11px] text-slate-300 leading-relaxed pl-3.5 list-disc">
              {item.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>

            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                {item.actions.filter(isActionAvailable).map((act) => {
                  const tourStepCount =
                    act.type === 'start_tour'
                      ? getTourScenario(currentUser, act.tourId).steps.length
                      : 0;
                  const btnLabel =
                    act.type === 'start_tour' && tourStepCount > 0
                      ? `${tourStepCount} 步${act.label}`
                      : act.label;
                  return (
                    <Button
                      key={`${item.id}-${act.label}`}
                      size="sm"
                      variant="flat"
                      color="primary"
                      className="h-7 text-[11px] px-2.5"
                      startContent={
                        act.type === 'open_change_password' ? (
                          <KeyRound className="w-3 h-3" />
                        ) : act.type === 'start_tour' ? (
                          <Compass className="w-3 h-3" />
                        ) : undefined
                      }
                      endContent={
                        act.type === 'switch_tab' ? <ArrowRight className="w-3 h-3" /> : undefined
                      }
                      onPress={() => handleAction(act)}
                    >
                      {btnLabel}
                    </Button>
                  );
                })}
              </div>

              {item.canManualToggle && (
                <Button
                  size="sm"
                  variant={item.completed ? 'flat' : 'bordered'}
                  color={item.completed ? 'success' : 'default'}
                  className="h-7 text-[11px] px-2.5 border-slate-600"
                  startContent={item.completed ? <Check className="w-3 h-3" /> : undefined}
                  onPress={() => onToggleManualDone(item.id)}
                >
                  {item.completed ? manualDoneLabel : manualLabel}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="操作向导">
      {/* 遮罩层 */}
      <div
        className="fixed inset-0 rk-guide-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* 右侧抽屉本体 */}
      <aside className="relative z-10 w-full max-w-[520px] h-full bg-slate-900 border-l border-slate-700 text-slate-100 shadow-2xl flex flex-col rk-drawer-in">
        {/* 顶栏 */}
        <header className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <BookOpen className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-bold text-slate-100 truncate">操作向导</h2>
            <Chip size="sm" variant="flat" color={roleChipColor(currentUser.role)} className="text-[11px] h-5 shrink-0">
              {roleLabel(currentUser.role)}
            </Chip>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              size="sm"
              variant="flat"
              className="h-7 text-xs bg-slate-800 text-slate-200 border border-slate-700 px-2.5"
              startContent={
                <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${metricsLoading ? 'animate-spin' : ''}`} />
              }
              isDisabled={metricsLoading}
              onPress={onRefreshMetrics}
            >
              刷新状态
            </Button>
            <Button
              size="sm"
              variant="light"
              isIconOnly
              aria-label="关闭操作向导"
              className="w-7 h-7 min-w-7 rk-guide-icon-btn"
              onPress={onClose}
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        </header>

        {/* Tab 栏 */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-800 shrink-0">
          <Tabs
            selectedKey={activeTab}
            onSelectionChange={(k) => setActiveTab(k as DrawerTab)}
            color="primary"
            size="sm"
            variant="solid"
            fullWidth
            classNames={{
              tabList: 'bg-slate-800 border border-slate-700 p-1',
              cursor: 'bg-sky-600',
            }}
          >
            <Tab
              key="checklist"
              title={
                <div className="flex items-center gap-1.5 text-xs">
                  <span>上手清单</span>
                  <span className="text-[10px] font-mono opacity-80">
                    {doneCount}/{totalCount}
                  </span>
                </div>
              }
            />
            <Tab
              key="modules"
              title={<span className="text-xs">分模块指南</span>}
            />
            <Tab
              key="faq"
              title={<span className="text-xs">常见排错 FAQ</span>}
            />
          </Tabs>
        </div>

        {/* 主内容滚动区 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3.5">
          {activeTab === 'checklist' && (
            <>
              {/* 总进度卡片 */}
              <div className="rounded-xl bg-slate-800 border border-slate-700 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-100">
                    上手完成进度
                  </div>
                  <div className="text-xs font-mono font-semibold text-sky-400">
                    {doneCount} / {totalCount} ({progressPct}%)
                  </div>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-700 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                {metrics && (
                  <div className="flex items-center gap-2 flex-wrap pt-0.5 text-[11px] text-slate-400 font-mono">
                    <span>
                      机房：{metrics.rowCount} 排 / {metrics.totalRacks} 机柜
                    </span>
                    <span>·</span>
                    <span>真实设备：{metrics.realDeviceCount} 台</span>
                    {metrics.demoDeviceCount > 0 && (
                      <>
                        <span>·</span>
                        <span className="text-amber-400">
                          演示设备：{metrics.demoDeviceCount} 台
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span>真实连线：{metrics.realLinkCount} 条</span>
                  </div>
                )}
                {metricsError && (
                  <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                    实时指标拉取失败（{metricsError}），可点击右上角「刷新状态」重试。
                  </div>
                )}
              </div>

              {/* 逐项清单 */}
              <div className="space-y-2.5">
                {checklist.map(renderChecklistCard)}
              </div>
            </>
          )}

          {activeTab === 'modules' && (
            <div className="space-y-3">
              <div className="text-[11px] text-slate-400">
                已按您当前账号权限展示 {moduleGuides.length} 个可用功能模块的核心用途与现场避坑提示：
              </div>
              {moduleGuides.map((mod) => {
                const modStepCount = getTourScenario(currentUser, mod.tourId).steps.length;
                const hasModTour = modStepCount > 0;
                return (
                <div
                  key={mod.id}
                  className="rounded-xl bg-slate-800 border border-slate-700 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {renderModuleIcon(mod.id)}
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {mod.title}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="flat"
                      color="primary"
                      className="h-7 text-[11px] px-2.5 shrink-0"
                      startContent={hasModTour ? <Compass className="w-3 h-3" /> : undefined}
                      endContent={!hasModTour ? <ArrowRight className="w-3 h-3" /> : undefined}
                      onPress={() => {
                        if (hasModTour) {
                          onStartTour(mod.tourId);
                        } else {
                          onSwitchTab(mod.id);
                          onClose();
                        }
                      }}
                    >
                      {hasModTour ? `${modStepCount} 步${mod.actionLabel}` : `前往${mod.title}`}
                    </Button>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">{mod.purpose}</p>
                  <ul className="space-y-1 text-[11px] text-slate-300 leading-relaxed pl-3.5 list-disc">
                    {mod.tips.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                </div>
                );
              })}
            </div>
          )}

          {activeTab === 'faq' && (
            <div className="space-y-2.5">
              <div className="text-[11px] text-slate-400">
                汇总现场实施与日常运维最常见的 6 类排查问题，点击展开查看处理步骤：
              </div>
              {faqs.map((faq, idx) => {
                const expanded = expandedFaqId === faq.id;
                const availableAction =
                  faq.relatedAction && isActionAvailable(faq.relatedAction)
                    ? faq.relatedAction
                    : null;
                return (
                  <div
                    key={faq.id}
                    className="rounded-xl bg-slate-800 border border-slate-700 overflow-hidden"
                  >
                    <button
                      type="button"
                      aria-expanded={expanded}
                      className="w-full px-3.5 py-3 text-left flex items-start justify-between gap-2.5 rk-guide-hover transition-colors"
                      onClick={() => setExpandedFaqId(expanded ? null : faq.id)}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <HelpCircle className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                        <span className="text-xs font-semibold text-slate-100 leading-snug">
                          Q{idx + 1}. {faq.question}
                        </span>
                      </div>
                      {expanded ? (
                        <ChevronUp className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      )}
                    </button>
                    {expanded && (
                      <div className="px-3.5 pb-3.5 pt-0.5 border-t border-slate-700/70 space-y-2">
                        <ul className="space-y-1.5 text-[11px] text-slate-300 leading-relaxed pl-4 list-disc pt-2">
                          {faq.answers.map((ans) => (
                            <li key={ans}>{ans}</li>
                          ))}
                        </ul>
                        {availableAction && (
                          <div className="pt-1">
                            <Button
                              size="sm"
                              variant="flat"
                              color="primary"
                              className="h-7 text-[11px] px-2.5"
                              startContent={
                                availableAction.type === 'start_tour' ? (
                                  <Compass className="w-3 h-3" />
                                ) : undefined
                              }
                              endContent={
                                availableAction.type === 'switch_tab' ? (
                                  <ArrowRight className="w-3 h-3" />
                                ) : undefined
                              }
                              onPress={() => handleAction(availableAction)}
                            >
                              {availableAction.label}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部常驻导览入口 */}
        <footer className="px-5 py-3 border-t border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-400 min-w-0 truncate">
            {guideState.tourCompleted ? '已完成跨页引导，可随时重新体验' : '自动跨页跳转 + 可点击高亮气泡指引'}
          </div>
          <Button
            size="sm"
            color="primary"
            variant="flat"
            className="text-xs font-medium shrink-0"
            startContent={<Compass className="w-3.5 h-3.5" />}
            onPress={() => onStartTour(FULL_WALKTHROUGH_TOUR_ID)}
          >
            全流程跨页气泡导览
          </Button>
        </footer>
      </aside>
    </div>
  );
}
