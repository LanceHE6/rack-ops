import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Navbar,
  NavbarBrand,
  NavbarContent,
  NavbarItem,
  Button,
  Chip,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from '@heroui/react';
import {
  Server,
  Layers,
  Network,
  History,
  Users,
  Cable,
  LayoutList,
  AlertTriangle,
  Tag as TagIcon,
  Sun,
  Moon,
  LogOut,
  KeyRound,
  User as UserIcon,
  BookOpen,
} from 'lucide-react';
import { User } from './types';
import { api, getToken, clearToken } from './api/client';
import { hasPermission, roleLabel } from './utils/permissions';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import {
  ADMIN_ACCOUNT_SECURITY_STEP_ID,
  FULL_WALKTHROUGH_TOUR_ID,
  GuideProgressMetrics,
  GuideStorageState,
  TourCommand,
  TourStepAction,
  TourStepConfig,
  computeGuideMetrics,
  getChecklistItems,
  getDefaultGuideState,
  getTourScenario,
  loadGuideState,
  saveGuideState,
  tourDisruptsTopologyEdit,
} from './components/onboarding/guideConfig';
import { WelcomeGuideModal } from './components/onboarding/WelcomeGuideModal';
import { OnboardingGuideDrawer } from './components/onboarding/OnboardingGuideDrawer';
import { SpotlightTour } from './components/onboarding/SpotlightTour';
import { LoginPage } from './pages/LoginPage';
import { TopologyPage, LocateDeviceRequest } from './pages/TopologyPage';
import { NetworkTopologyPage } from './pages/NetworkTopologyPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { UsersPage } from './pages/UsersPage';
import { TagsPage } from './pages/TagsPage';
import { CablingPage } from './pages/CablingPage';
import { DevicesPage } from './pages/DevicesPage';
import { AlertsPage } from './pages/AlertsPage';
import { getTheme, applyTheme } from './theme';

type AppTab = 'topology' | 'nettopo' | 'cabling' | 'devices' | 'alerts' | 'audit' | 'users' | 'tags';

const TAB_LABEL: Record<AppTab, string> = {
  topology: '机房拓扑',
  nettopo: '网络拓扑',
  cabling: '网口接线',
  devices: '设备总览',
  alerts: '告警监控',
  audit: '审计追踪',
  users: '成员管理',
  tags: '标签管理',
};

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('topology');
  const [returnStack, setReturnStack] = useState<AppTab[]>([]);
  const [mutationVersion, setMutationVersion] = useState(0);
  const [locateRequest, setLocateRequest] = useState<LocateDeviceRequest | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [theme, setThemeState] = useState<'dark' | 'light'>(getTheme());
  const [pwdModalOpen, setPwdModalOpen] = useState(false);

  // 应用内操作向导状态（按用户 ID 持久化）
  const currentUserRef = useRef<User | null>(null);
  currentUserRef.current = currentUser;
  const activeTabRef = useRef<AppTab>(activeTab);
  activeTabRef.current = activeTab;
  const returnStackRef = useRef<AppTab[]>(returnStack);
  returnStackRef.current = returnStack;
  const [guideState, setGuideState] = useState<GuideStorageState>(getDefaultGuideState);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [guideDrawerOpen, setGuideDrawerOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [activeTourId, setActiveTourId] = useState<string>(FULL_WALKTHROUGH_TOUR_ID);
  const [tourRunKey, setTourRunKey] = useState(0);
  const [topologyTourCmd, setTopologyTourCmd] = useState<TourCommand | null>(null);
  const [cablingTourCmd, setCablingTourCmd] = useState<TourCommand | null>(null);
  const [alertsTourCmd, setAlertsTourCmd] = useState<TourCommand | null>(null);
  const [tagsTourCmd, setTagsTourCmd] = useState<TourCommand | null>(null);
  const [usersTourCmd, setUsersTourCmd] = useState<TourCommand | null>(null);
  const [topologyEditMode, setTopologyEditMode] = useState(false);
  const [tourEditConfirmOpen, setTourEditConfirmOpen] = useState(false);
  const [guideMetrics, setGuideMetrics] = useState<GuideProgressMetrics | null>(null);
  const [guideMetricsLoading, setGuideMetricsLoading] = useState(false);
  const [guideMetricsError, setGuideMetricsError] = useState<string | null>(null);
  const pendingTourIdRef = useRef<string | null>(null);
  const forceTopologyResetRef = useRef(false);
  const metricsReqSeqRef = useRef(0);
  const tourCmdSeqRef = useRef(0);
  const tourOpenedRef = useRef({
    topologyEdit: false,
    topologyRowModal: false,
    topologyDrawer: false,
    cablingDiscover: false,
    alertsDetail: false,
    tagsCreate: false,
    usersCreate: false,
  });

  const updateGuideState = useCallback(
    (updater: (prev: GuideStorageState) => GuideStorageState) => {
      setGuideState((prev) => {
        const next = updater(prev);
        if (currentUserRef.current) {
          saveGuideState(currentUserRef.current.id, next);
        }
        return next;
      });
    },
    []
  );

  const toggleGuideManualDone = useCallback(
    (stepId: string) => {
      updateGuideState((prev) => {
        const exists = prev.manualDoneIds.includes(stepId);
        return {
          ...prev,
          manualDoneIds: exists
            ? prev.manualDoneIds.filter((id) => id !== stepId)
            : [...prev.manualDoneIds, stepId],
        };
      });
    },
    [updateGuideState]
  );

  const markGuideStepDone = useCallback(
    (stepId: string) => {
      updateGuideState((prev) => {
        if (prev.manualDoneIds.includes(stepId)) return prev;
        return {
          ...prev,
          manualDoneIds: [...prev.manualDoneIds, stepId],
        };
      });
    },
    [updateGuideState]
  );

  const fetchGuideMetrics = useCallback(async () => {
    const user = currentUserRef.current;
    if (!user) return;
    const reqUserId = user.id;
    const seq = ++metricsReqSeqRef.current;
    const canManageUsers = hasPermission(user, 'user:manage');

    setGuideMetricsLoading(true);
    setGuideMetricsError(null);
    try {
      const [rows, devices, links, users] = await Promise.all([
        api.getRows(),
        api.getAllDevices(),
        api.listLinks({}),
        canManageUsers ? api.getUsers() : Promise.resolve(null),
      ]);
      if (currentUserRef.current?.id !== reqUserId || metricsReqSeqRef.current !== seq) return;
      setGuideMetrics(computeGuideMetrics(rows, devices, links, users));
    } catch (err: any) {
      if (currentUserRef.current?.id !== reqUserId || metricsReqSeqRef.current !== seq) return;
      setGuideMetricsError(err?.message || '网络异常');
    } finally {
      if (currentUserRef.current?.id === reqUserId && metricsReqSeqRef.current === seq) {
        setGuideMetricsLoading(false);
      }
    }
  }, []);

  const currentUserId = currentUser?.id ?? null;

  // 账号登录 / 退出 / 切换时，按新用户 ID 重置本地向导状态与首次登录弹窗判定
  useEffect(() => {
    metricsReqSeqRef.current += 1;
    pendingTourIdRef.current = null;
    forceTopologyResetRef.current = false;
    tourOpenedRef.current = {
      topologyEdit: false,
      topologyRowModal: false,
      topologyDrawer: false,
      cablingDiscover: false,
      alertsDetail: false,
      tagsCreate: false,
      usersCreate: false,
    };

    if (currentUserId === null) {
      setGuideState(getDefaultGuideState());
      setWelcomeOpen(false);
      setGuideDrawerOpen(false);
      setTourOpen(false);
      setActiveTourId(FULL_WALKTHROUGH_TOUR_ID);
      setTopologyTourCmd(null);
      setCablingTourCmd(null);
      setAlertsTourCmd(null);
      setTagsTourCmd(null);
      setUsersTourCmd(null);
      setTopologyEditMode(false);
      setTourEditConfirmOpen(false);
      setLocateRequest(null);
      setGuideMetrics(null);
      setGuideMetricsError(null);
      setGuideMetricsLoading(false);
      setActiveTab('topology');
      setReturnStack([]);
      return;
    }

    const saved = loadGuideState(currentUserId);
    setGuideState(saved);
    setWelcomeOpen(!saved.welcomeDismissed);
    setGuideDrawerOpen(false);
    setTourOpen(false);
    setActiveTourId(FULL_WALKTHROUGH_TOUR_ID);
    setTopologyTourCmd(null);
    setCablingTourCmd(null);
    setAlertsTourCmd(null);
    setTagsTourCmd(null);
    setUsersTourCmd(null);
    setTopologyEditMode(false);
    setTourEditConfirmOpen(false);
    setGuideMetrics(null);
    setGuideMetricsError(null);
    fetchGuideMetrics();
  }, [currentUserId, fetchGuideMetrics]);

  // 页面发生数据变更时刷新向导进度（保持顶栏角标准确）
  useEffect(() => {
    if (mutationVersion > 0 && currentUserRef.current) {
      fetchGuideMetrics();
    }
  }, [mutationVersion, fetchGuideMetrics]);

  const clearUnkeptPageCommands = useCallback((leavingTab: AppTab, clearingReturnStack: boolean) => {
    if (leavingTab === 'topology') {
      setTopologyTourCmd(null);
      tourOpenedRef.current.topologyEdit = false;
      tourOpenedRef.current.topologyRowModal = false;
      tourOpenedRef.current.topologyDrawer = false;
    } else if (leavingTab === 'cabling' && (clearingReturnStack || !returnStackRef.current.includes('cabling'))) {
      setCablingTourCmd(null);
      tourOpenedRef.current.cablingDiscover = false;
    } else if (leavingTab === 'alerts' && (clearingReturnStack || !returnStackRef.current.includes('alerts'))) {
      setAlertsTourCmd(null);
      tourOpenedRef.current.alertsDetail = false;
    } else if (leavingTab === 'tags') {
      setTagsTourCmd(null);
      tourOpenedRef.current.tagsCreate = false;
    } else if (leavingTab === 'users') {
      setUsersTourCmd(null);
      tourOpenedRef.current.usersCreate = false;
    }
  }, []);

  const dispatchTourAction = useCallback((action: TourStepAction) => {
    const cmd: TourCommand = { action, nonce: ++tourCmdSeqRef.current };
    if (action.startsWith('topology:')) {
      if (
        action === 'topology:2d' ||
        action === 'topology:2d-force' ||
        action === 'topology:open-first-rack' ||
        action === 'topology:open-placement' ||
        action === 'topology:open-device-basic' ||
        action === 'topology:open-device-network' ||
        action === 'topology:select-first-device'
      ) {
        setLocateRequest(null);
      }
      setTopologyTourCmd(cmd);
      return;
    }
    if (action.startsWith('cabling:')) {
      setCablingTourCmd(cmd);
      return;
    }
    if (action.startsWith('alerts:')) {
      setAlertsTourCmd(cmd);
      return;
    }
    if (action.startsWith('tags:')) {
      setTagsTourCmd(cmd);
      return;
    }
    if (action.startsWith('users:')) {
      setUsersTourCmd(cmd);
    }
  }, []);

  const cleanupTourTempStates = useCallback(() => {
    const opened = tourOpenedRef.current;
    const curTab = activeTabRef.current;
    if (curTab === 'topology') {
      if (opened.topologyDrawer) {
        dispatchTourAction('topology:close-drawer-if-clean');
      } else if (opened.topologyEdit) {
        dispatchTourAction('topology:exit-edit-if-clean');
      } else if (opened.topologyRowModal) {
        dispatchTourAction('topology:close-row-modal-if-clean');
      }
    }
    if (opened.cablingDiscover && (curTab === 'cabling' || returnStackRef.current.includes('cabling'))) {
      dispatchTourAction('cabling:close-discover-if-clean');
    }
    if (opened.alertsDetail && (curTab === 'alerts' || returnStackRef.current.includes('alerts'))) {
      dispatchTourAction('alerts:close-detail-if-clean');
    }
    if (opened.tagsCreate && curTab === 'tags') {
      dispatchTourAction('tags:close-create-if-clean');
    }
    if (opened.usersCreate && curTab === 'users') {
      dispatchTourAction('users:close-create-if-clean');
    }
    forceTopologyResetRef.current = false;
    tourOpenedRef.current = {
      topologyEdit: false,
      topologyRowModal: false,
      topologyDrawer: false,
      cablingDiscover: false,
      alertsDetail: false,
      tagsCreate: false,
      usersCreate: false,
    };
  }, [dispatchTourAction]);

  const launchTourScenario = useCallback(
    (tourId: string, forceResetTopologyEdit = false) => {
      const user = currentUserRef.current;
      if (!user) return;
      const scenario = getTourScenario(user, tourId);
      if (scenario.steps.length === 0) return;

      pendingTourIdRef.current = null;
      forceTopologyResetRef.current = forceResetTopologyEdit;
      tourOpenedRef.current = {
        topologyEdit: false,
        topologyRowModal: false,
        topologyDrawer: false,
        cablingDiscover: false,
        alertsDetail: false,
        tagsCreate: false,
        usersCreate: false,
      };
      // 若确认放弃草稿且首步未携带 topology:2d，主动派发一次强制复位
      const firstStep = scenario.steps[0];
      if (
        forceResetTopologyEdit &&
        activeTabRef.current === 'topology' &&
        (!firstStep.tab || firstStep.tab === 'topology') &&
        firstStep.stepAction !== 'topology:2d'
      ) {
        forceTopologyResetRef.current = false;
        dispatchTourAction('topology:2d-force');
      }
      setWelcomeOpen(false);
      setGuideDrawerOpen(false);
      setTourEditConfirmOpen(false);
      setActiveTourId(scenario.id);
      setTourRunKey((k) => k + 1);
      setTourOpen(true);
    },
    [dispatchTourAction]
  );

  const startTour = useCallback(
    (tourId: string = FULL_WALKTHROUGH_TOUR_ID) => {
      const user = currentUserRef.current;
      if (!user) return;
      const scenario = getTourScenario(user, tourId);
      if (scenario.steps.length === 0) return;

      if (
        activeTabRef.current === 'topology' &&
        topologyEditMode &&
        tourDisruptsTopologyEdit(scenario.steps)
      ) {
        pendingTourIdRef.current = scenario.id;
        setWelcomeOpen(false);
        setGuideDrawerOpen(false);
        setTourEditConfirmOpen(true);
        return;
      }

      launchTourScenario(scenario.id, false);
    },
    [topologyEditMode, launchTourScenario]
  );

  const handleEnsureStepContext = useCallback(
    (step: TourStepConfig) => {
      const prevTab = activeTabRef.current;
      const targetTab = step.tab ?? prevTab;
      if (step.tab && step.tab !== prevTab) {
        clearUnkeptPageCommands(prevTab, true);
        setActiveTab(step.tab);
        setReturnStack([]);
      }
      if (!step.stepAction) return;

      let effectiveAction: TourStepAction = step.stepAction;
      if (effectiveAction === 'topology:2d' && forceTopologyResetRef.current) {
        forceTopologyResetRef.current = false;
        effectiveAction = 'topology:2d-force';
      }

      // 仅向当前活跃/目标挂载页面派发指令，防止向被卸载页面滞留未消费指令
      if (effectiveAction.startsWith('topology:') && targetTab !== 'topology') return;
      if (effectiveAction.startsWith('cabling:') && targetTab !== 'cabling') return;
      if (effectiveAction.startsWith('alerts:') && targetTab !== 'alerts') return;
      if (effectiveAction.startsWith('tags:') && targetTab !== 'tags') return;
      if (effectiveAction.startsWith('users:') && targetTab !== 'users') return;

      if (effectiveAction === 'topology:enter-edit') {
        tourOpenedRef.current.topologyEdit = true;
        tourOpenedRef.current.topologyDrawer = false;
      } else if (effectiveAction === 'topology:open-row-modal') {
        tourOpenedRef.current.topologyEdit = true;
        tourOpenedRef.current.topologyRowModal = true;
        tourOpenedRef.current.topologyDrawer = false;
      } else if (effectiveAction === 'topology:close-row-modal-if-clean') {
        tourOpenedRef.current.topologyRowModal = false;
      } else if (
        effectiveAction === 'topology:open-first-rack' ||
        effectiveAction === 'topology:open-placement' ||
        effectiveAction === 'topology:open-device-basic' ||
        effectiveAction === 'topology:open-device-network' ||
        effectiveAction === 'topology:select-first-device'
      ) {
        tourOpenedRef.current.topologyDrawer = true;
      } else if (
        effectiveAction === 'topology:close-drawer' ||
        effectiveAction === 'topology:close-drawer-if-clean'
      ) {
        tourOpenedRef.current.topologyDrawer = false;
      } else if (effectiveAction === 'topology:2d' || effectiveAction === 'topology:2d-force') {
        tourOpenedRef.current.topologyEdit = false;
        tourOpenedRef.current.topologyRowModal = false;
        tourOpenedRef.current.topologyDrawer = false;
      } else if (effectiveAction === 'cabling:open-discover') {
        tourOpenedRef.current.cablingDiscover = true;
      } else if (
        effectiveAction === 'cabling:close-discover' ||
        effectiveAction === 'cabling:close-discover-if-clean'
      ) {
        tourOpenedRef.current.cablingDiscover = false;
      } else if (effectiveAction === 'alerts:open-first-detail') {
        tourOpenedRef.current.alertsDetail = true;
      } else if (
        effectiveAction === 'alerts:close-detail' ||
        effectiveAction === 'alerts:close-detail-if-clean'
      ) {
        tourOpenedRef.current.alertsDetail = false;
      } else if (effectiveAction === 'tags:open-create') {
        tourOpenedRef.current.tagsCreate = true;
      } else if (
        effectiveAction === 'tags:close-create' ||
        effectiveAction === 'tags:close-create-if-clean'
      ) {
        tourOpenedRef.current.tagsCreate = false;
      } else if (effectiveAction === 'users:open-create') {
        tourOpenedRef.current.usersCreate = true;
      } else if (effectiveAction === 'users:close-create' || effectiveAction === 'users:close-create-if-clean') {
        tourOpenedRef.current.usersCreate = false;
      }

      dispatchTourAction(effectiveAction);
    },
    [clearUnkeptPageCommands, dispatchTourAction]
  );

  const handleTopologyTourCmdHandled = useCallback(() => setTopologyTourCmd(null), []);
  const handleCablingTourCmdHandled = useCallback(() => setCablingTourCmd(null), []);
  const handleAlertsTourCmdHandled = useCallback(() => setAlertsTourCmd(null), []);
  const handleTagsTourCmdHandled = useCallback(() => setTagsTourCmd(null), []);
  const handleUsersTourCmdHandled = useCallback(() => setUsersTourCmd(null), []);

  const handleWelcomeStartTour = useCallback(() => {
    updateGuideState((prev) => ({ ...prev, welcomeDismissed: true }));
    startTour(FULL_WALKTHROUGH_TOUR_ID);
  }, [updateGuideState, startTour]);

  const handleWelcomeOpenDrawer = useCallback(() => {
    updateGuideState((prev) => ({ ...prev, welcomeDismissed: true }));
    setWelcomeOpen(false);
    setGuideDrawerOpen(true);
  }, [updateGuideState]);

  const handleWelcomeDismiss = useCallback(
    (dontShowAgain: boolean) => {
      if (dontShowAgain) {
        updateGuideState((prev) => ({ ...prev, welcomeDismissed: true }));
      }
      setWelcomeOpen(false);
    },
    [updateGuideState]
  );

  const handleTourComplete = useCallback(() => {
    updateGuideState((prev) => ({ ...prev, tourCompleted: true }));
    setTourOpen(false);
    cleanupTourTempStates();
  }, [updateGuideState, cleanupTourTempStates]);

  const handleTourClose = useCallback(() => {
    setTourOpen(false);
    cleanupTourTempStates();
  }, [cleanupTourTempStates]);

  const remainingChecklistCount = useMemo(() => {
    if (!currentUser) return 0;
    const items = getChecklistItems(currentUser, guideMetrics, guideState);
    const hasAutoDetected = items.some((item) => item.autoDetected);
    if (hasAutoDetected && guideMetrics === null) {
      return 0;
    }
    return items.filter((item) => !item.completed).length;
  }, [currentUser, guideMetrics, guideState]);

  const activeTourScenario = useMemo(() => {
    if (!currentUser) return null;
    return getTourScenario(currentUser, activeTourId);
  }, [currentUser, activeTourId]);

  const switchTab = (next: AppTab) => {
    if (next !== activeTabRef.current) {
      clearUnkeptPageCommands(activeTabRef.current, true);
    }
    setActiveTab(next);
    setReturnStack([]);
  };

  const jumpToTopology = (
    fromTab: AppTab,
    deviceId: number,
    rackId: number,
    mode: 'drawer' | '3d',
    linkId?: number
  ) => {
    setReturnStack((prev) => (prev[prev.length - 1] === fromTab ? prev : [...prev, fromTab]));
    setLocateRequest({ deviceId, rackId, mode, linkId, fromTab, nonce: Date.now() });
    setActiveTab('topology');
  };

  const jumpToCabling = (fromTab: AppTab) => {
    setReturnStack((prev) => (prev[prev.length - 1] === fromTab ? prev : [...prev, fromTab]));
    setActiveTab('cabling');
  };

  const handleReturnBack = () => {
    setReturnStack((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      setActiveTab(target);
      return prev.slice(0, -1);
    });
  };

  const currentReturnTab = returnStack.length > 0 ? returnStack[returnStack.length - 1] : null;
  const currentReturnLabel = currentReturnTab ? `返回${TAB_LABEL[currentReturnTab]}` : undefined;

  // 主题写入 html 属性 + HeroUI 的 dark 类，配合 index.css 的浅色覆盖层生效
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => setThemeState((t) => (t === 'dark' ? 'light' : 'dark'));

  useEffect(() => {
    const checkAuth = async () => {
      const token = getToken();
      if (!token) {
        setInitializing(false);
        return;
      }
      try {
        const user = await api.getMe();
        setCurrentUser(user);
      } catch (err) {
        clearToken();
      } finally {
        setInitializing(false);
      }
    };
    checkAuth();
  }, []);

  const handleLogout = () => {
    clearToken();
    setCurrentUser(null);
  };

  if (initializing) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#070a13] text-slate-400 text-sm">
        <Server className="w-6 h-6 mr-2 animate-bounce text-sky-400" />
        RackOps 正在加载环境...
      </div>
    );
  }

  if (!currentUser) {
    return <LoginPage onLoginSuccess={(u) => setCurrentUser(u)} />;
  }

  return (
    <div className="min-h-screen bg-[#070a13] text-slate-100 flex flex-col font-sans">
      {/* 顶部主导航 */}
      <Navbar
        isBordered
        className="bg-slate-900/80 border-b border-slate-800 backdrop-blur max-w-full"
        classNames={{ wrapper: 'max-w-full px-4 lg:px-6' }}
      >
        <NavbarBrand className="gap-3 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-sky-500 to-indigo-600 flex items-center justify-center shadow-md shadow-sky-500/20">
            <Server className="w-4 h-4 text-white" />
          </div>
          <div className="flex items-center gap-2">
            <span className="font-bold text-lg text-slate-100 tracking-tight">RackOps</span>
            <Chip size="sm" variant="flat" color="primary" className="text-[10px] h-4 px-1 font-mono">
              v0.5.1
            </Chip>
          </div>
        </NavbarBrand>

        <NavbarContent
          data-tour="nav-tabs"
          className="hidden sm:flex gap-1.5 lg:gap-2.5 overflow-x-auto"
          justify="center"
        >
          <NavbarItem isActive={activeTab === 'topology'} className="shrink-0">
            <Button
              variant={activeTab === 'topology' ? 'flat' : 'light'}
              color={activeTab === 'topology' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-topology"
              startContent={<Layers className="w-4 h-4" />}
              onPress={() => switchTab('topology')}
              className="text-xs shrink-0 px-2.5"
            >
              机房拓扑透视
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'nettopo'} className="shrink-0">
            <Button
              variant={activeTab === 'nettopo' ? 'flat' : 'light'}
              color={activeTab === 'nettopo' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-nettopo"
              startContent={<Network className="w-4 h-4" />}
              onPress={() => switchTab('nettopo')}
              className="text-xs shrink-0 px-2.5"
            >
              网络拓扑
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'cabling'} className="shrink-0">
            <Button
              variant={activeTab === 'cabling' ? 'flat' : 'light'}
              color={activeTab === 'cabling' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-cabling"
              startContent={<Cable className="w-4 h-4" />}
              onPress={() => switchTab('cabling')}
              className="text-xs shrink-0 px-2.5"
            >
              网口接线
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'devices'} className="shrink-0">
            <Button
              variant={activeTab === 'devices' ? 'flat' : 'light'}
              color={activeTab === 'devices' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-devices"
              startContent={<LayoutList className="w-4 h-4" />}
              onPress={() => switchTab('devices')}
              className="text-xs shrink-0 px-2.5"
            >
              设备总览
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'alerts'} className="shrink-0">
            <Button
              variant={activeTab === 'alerts' ? 'flat' : 'light'}
              color={activeTab === 'alerts' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-alerts"
              startContent={<AlertTriangle className="w-4 h-4" />}
              onPress={() => switchTab('alerts')}
              className="text-xs shrink-0 px-2.5"
            >
              告警监控
            </Button>
          </NavbarItem>
          {hasPermission(currentUser, 'audit:read') && (
            <NavbarItem isActive={activeTab === 'audit'} className="shrink-0">
              <Button
                variant={activeTab === 'audit' ? 'flat' : 'light'}
                color={activeTab === 'audit' ? 'primary' : 'default'}
                size="sm"
                data-testid="nav-tab-audit"
                startContent={<History className="w-4 h-4" />}
                onPress={() => switchTab('audit')}
                className="text-xs shrink-0 px-2.5"
              >
                审计追踪
              </Button>
            </NavbarItem>
          )}
          {hasPermission(currentUser, 'user:manage') && (
            <NavbarItem isActive={activeTab === 'users'} className="shrink-0">
              <Button
                variant={activeTab === 'users' ? 'flat' : 'light'}
                color={activeTab === 'users' ? 'primary' : 'default'}
                size="sm"
                data-testid="nav-tab-users"
                startContent={<Users className="w-4 h-4" />}
                onPress={() => switchTab('users')}
                className="text-xs shrink-0 px-2.5"
              >
                成员管理
              </Button>
            </NavbarItem>
          )}
          <NavbarItem isActive={activeTab === 'tags'} className="shrink-0">
            <Button
              variant={activeTab === 'tags' ? 'flat' : 'light'}
              color={activeTab === 'tags' ? 'primary' : 'default'}
              size="sm"
              data-testid="nav-tab-tags"
              startContent={<TagIcon className="w-4 h-4" />}
              onPress={() => switchTab('tags')}
              className="text-xs shrink-0 px-2.5"
            >
              标签管理
            </Button>
          </NavbarItem>
        </NavbarContent>

        <NavbarContent justify="end">
          <Button
            size="sm"
            variant="flat"
            data-tour="guide-trigger"
            className="bg-slate-800 text-slate-200 text-xs gap-1.5 px-2.5 h-8 shrink-0"
            title="打开操作向导"
            startContent={<BookOpen className="w-3.5 h-3.5 text-sky-400" />}
            onPress={() => {
              if (tourOpen) {
                handleTourClose();
              }
              setGuideDrawerOpen(true);
            }}
          >
            <span className="hidden md:inline">操作向导</span>
            {remainingChecklistCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-sky-500 text-[10px] font-semibold leading-none text-white">
                {remainingChecklistCount}
              </span>
            )}
          </Button>
          <Button
            size="sm"
            variant="flat"
            isIconOnly
            className="bg-slate-800 text-slate-200 min-w-8 w-8 h-8"
            title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            onPress={toggleTheme}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </Button>
          <Dropdown placement="bottom-end" className="bg-slate-900 border border-slate-700 text-slate-100">
            <DropdownTrigger>
              <Button
                size="sm"
                variant="flat"
                data-tour="user-menu"
                className="gap-2 bg-slate-800 text-slate-200 text-xs"
              >
                <UserIcon className="w-3.5 h-3.5 text-sky-400" />
                <span>{currentUser.display_name || currentUser.username}</span>
                <Chip size="sm" variant="bordered" className="text-[10px] h-4 border-slate-600">
                  {roleLabel(currentUser.role)}
                </Chip>
              </Button>
            </DropdownTrigger>
            <DropdownMenu aria-label="User Actions" variant="flat">
              <DropdownItem key="profile" className="h-14 gap-1" textValue="登录身份">
                <p className="font-semibold text-xs text-slate-300">
                  {currentUser.display_name ? `${currentUser.display_name} (${currentUser.username})` : currentUser.username}
                </p>
                <p className="text-xs text-sky-400">
                  {roleLabel(currentUser.role)}
                  {currentUser.department ? ` · ${currentUser.department}` : ''}
                </p>
              </DropdownItem>
              <DropdownItem
                key="change-password"
                startContent={<KeyRound className="w-4 h-4 text-sky-400" />}
                onPress={() => setPwdModalOpen(true)}
              >
                修改密码
              </DropdownItem>
              <DropdownItem
                key="logout"
                color="danger"
                startContent={<LogOut className="w-4 h-4" />}
                onPress={() => {
                  api.logout().catch(() => {});
                  handleLogout();
                }}
              >
                退出登录
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </NavbarContent>
      </Navbar>

      {/* 视图内容切换：跳转来源页在返回栈中时保活隐藏，返回后保留筛选与滚动位置 */}
      <main className="flex-1">
        {activeTab === 'topology' && (
          <TopologyPage
            currentUser={currentUser}
            locateRequest={locateRequest}
            onLocateHandled={() => setLocateRequest(null)}
            returnLabel={currentReturnLabel}
            onReturnBack={currentReturnTab ? handleReturnBack : undefined}
            onDataMutated={() => setMutationVersion((v) => v + 1)}
            tourCommand={topologyTourCmd}
            onTourCommandHandled={handleTopologyTourCmdHandled}
            tourActive={tourOpen}
            onEditModeChange={setTopologyEditMode}
          />
        )}
        {(activeTab === 'nettopo' || returnStack.includes('nettopo')) && (
          <div className={activeTab === 'nettopo' ? 'contents' : 'hidden'}>
            <NetworkTopologyPage
              role={currentUser.role}
              isActive={activeTab === 'nettopo'}
              mutationVersion={mutationVersion}
              onDataMutated={() => setMutationVersion((v) => v + 1)}
              returnLabel={activeTab === 'nettopo' ? currentReturnLabel : undefined}
              onReturnBack={activeTab === 'nettopo' && currentReturnTab ? handleReturnBack : undefined}
              onLocateDevice={(deviceId, rackId, mode) =>
                jumpToTopology('nettopo', deviceId, rackId, mode)
              }
            />
          </div>
        )}
        {(activeTab === 'cabling' || returnStack.includes('cabling')) && (
          <div className={activeTab === 'cabling' ? 'contents' : 'hidden'}>
            <CablingPage
              role={currentUser.role}
              currentUser={currentUser}
              isActive={activeTab === 'cabling'}
              mutationVersion={mutationVersion}
              onDataMutated={() => setMutationVersion((v) => v + 1)}
              returnLabel={activeTab === 'cabling' ? currentReturnLabel : undefined}
              onReturnBack={activeTab === 'cabling' && currentReturnTab ? handleReturnBack : undefined}
              onLocateDevice={(deviceId, rackId, mode, linkId) =>
                jumpToTopology('cabling', deviceId, rackId, mode, linkId)
              }
              tourCommand={cablingTourCmd}
              onTourCommandHandled={handleCablingTourCmdHandled}
              tourActive={tourOpen}
            />
          </div>
        )}
        {(activeTab === 'devices' || returnStack.includes('devices')) && (
          <div className={activeTab === 'devices' ? 'contents' : 'hidden'}>
            <DevicesPage
              role={currentUser.role}
              currentUser={currentUser}
              isActive={activeTab === 'devices'}
              mutationVersion={mutationVersion}
              onDataMutated={() => setMutationVersion((v) => v + 1)}
              onLocateDevice={(deviceId, rackId, mode) =>
                jumpToTopology('devices', deviceId, rackId, mode)
              }
            />
          </div>
        )}
        {(activeTab === 'alerts' || returnStack.includes('alerts')) && (
          <div className={activeTab === 'alerts' ? 'contents' : 'hidden'}>
            <AlertsPage
              role={currentUser.role}
              currentUser={currentUser}
              isActive={activeTab === 'alerts'}
              mutationVersion={mutationVersion}
              onLocateDevice={(deviceId, rackId, mode) =>
                jumpToTopology('alerts', deviceId, rackId, mode)
              }
              onOpenCabling={() => jumpToCabling('alerts')}
              tourCommand={alertsTourCmd}
              onTourCommandHandled={handleAlertsTourCmdHandled}
              tourActive={tourOpen}
            />
          </div>
        )}
        {activeTab === 'audit' && hasPermission(currentUser, 'audit:read') && <AuditLogsPage />}
        {activeTab === 'users' && hasPermission(currentUser, 'user:manage') && (
          <UsersPage
            currentUser={currentUser}
            onCurrentUserUpdated={(u) => setCurrentUser(u)}
            tourCommand={usersTourCmd}
            onTourCommandHandled={handleUsersTourCmdHandled}
            tourActive={tourOpen}
          />
        )}
        {activeTab === 'tags' && (
          <TagsPage
            userRole={currentUser.role}
            currentUser={currentUser}
            tourCommand={tagsTourCmd}
            onTourCommandHandled={handleTagsTourCmdHandled}
            tourActive={tourOpen}
          />
        )}
      </main>

      <ChangePasswordModal
        isOpen={pwdModalOpen}
        onClose={() => setPwdModalOpen(false)}
        onSuccess={(u) => {
          if (u) setCurrentUser(u);
          if (currentUserRef.current?.role === 'admin') {
            markGuideStepDone(ADMIN_ACCOUNT_SECURITY_STEP_ID);
          }
        }}
      />

      <WelcomeGuideModal
        isOpen={welcomeOpen}
        currentUser={currentUser}
        onStartTour={handleWelcomeStartTour}
        onOpenDrawer={handleWelcomeOpenDrawer}
        onDismiss={handleWelcomeDismiss}
      />

      <OnboardingGuideDrawer
        isOpen={guideDrawerOpen}
        disableEsc={pwdModalOpen || tourEditConfirmOpen}
        currentUser={currentUser}
        guideState={guideState}
        metrics={guideMetrics}
        metricsLoading={guideMetricsLoading}
        metricsError={guideMetricsError}
        onClose={() => setGuideDrawerOpen(false)}
        onRefreshMetrics={fetchGuideMetrics}
        onToggleManualDone={toggleGuideManualDone}
        onSwitchTab={switchTab}
        onOpenChangePassword={() => setPwdModalOpen(true)}
        onStartTour={startTour}
      />

      <ConfirmDialog
        isOpen={tourEditConfirmOpen}
        title="当前处于 2D 布局编辑模式"
        message={
          '您当前处于 2D 布局编辑状态，可能包含尚未保存的机排/机柜草稿。\n启动本次跨页气泡引导需要退出编辑模式或离开机房拓扑页。\n\n请选择放弃未保存草稿并开始引导，或取消返回先点击「保存修改」。'
        }
        confirmLabel="放弃草稿并开始引导"
        confirmColor="warning"
        onConfirm={() => {
          const targetId = pendingTourIdRef.current || FULL_WALKTHROUGH_TOUR_ID;
          pendingTourIdRef.current = null;
          launchTourScenario(targetId, true);
        }}
        onClose={() => {
          pendingTourIdRef.current = null;
          setTourEditConfirmOpen(false);
        }}
      />

      <SpotlightTour
        key={tourRunKey}
        isOpen={tourOpen}
        tourTitle={activeTourScenario?.title}
        steps={activeTourScenario?.steps || []}
        activeTab={activeTab}
        onEnsureStepContext={handleEnsureStepContext}
        onComplete={handleTourComplete}
        onClose={handleTourClose}
      />
    </div>
  );
}
