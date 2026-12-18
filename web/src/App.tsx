import React, { useState, useEffect } from 'react';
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
} from 'lucide-react';
import { User } from './types';
import { api, getToken, clearToken } from './api/client';
import { hasPermission, roleLabel } from './utils/permissions';
import { ChangePasswordModal } from './components/ChangePasswordModal';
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

  const switchTab = (next: AppTab) => {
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

        <NavbarContent className="hidden sm:flex gap-1.5 lg:gap-2.5 overflow-x-auto" justify="center">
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
            isIconOnly
            className="bg-slate-800 text-slate-200 min-w-8 w-8 h-8"
            title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            onPress={toggleTheme}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </Button>
          <Dropdown placement="bottom-end" className="bg-slate-900 border border-slate-700 text-slate-100">
            <DropdownTrigger>
              <Button size="sm" variant="flat" className="gap-2 bg-slate-800 text-slate-200 text-xs">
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
            />
          </div>
        )}
        {activeTab === 'audit' && hasPermission(currentUser, 'audit:read') && <AuditLogsPage />}
        {activeTab === 'users' && hasPermission(currentUser, 'user:manage') && (
          <UsersPage
            currentUser={currentUser}
            onCurrentUserUpdated={(u) => setCurrentUser(u)}
          />
        )}
        {activeTab === 'tags' && <TagsPage userRole={currentUser.role} currentUser={currentUser} />}
      </main>

      <ChangePasswordModal
        isOpen={pwdModalOpen}
        onClose={() => setPwdModalOpen(false)}
        onSuccess={(u) => {
          if (u) setCurrentUser(u);
        }}
      />
    </div>
  );
}
