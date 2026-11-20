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
  History,
  Users,
  Cable,
  LayoutList,
  AlertTriangle,
  Tag as TagIcon,
  Sun,
  Moon,
  LogOut,
  User as UserIcon,
} from 'lucide-react';
import { User } from './types';
import { api, getToken, clearToken } from './api/client';
import { LoginPage } from './pages/LoginPage';
import { TopologyPage } from './pages/TopologyPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { UsersPage } from './pages/UsersPage';
import { TagsPage } from './pages/TagsPage';
import { CablingPage } from './pages/CablingPage';
import { DevicesPage } from './pages/DevicesPage';
import { AlertsPage } from './pages/AlertsPage';
import { getTheme, applyTheme } from './theme';

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState<'topology' | 'cabling' | 'devices' | 'alerts' | 'audit' | 'users' | 'tags'>('topology');
  const [locateRequest, setLocateRequest] = useState<{ deviceId: number; rackId: number; mode: 'drawer' | '3d'; nonce: number } | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [theme, setThemeState] = useState<'dark' | 'light'>(getTheme());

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
        classNames={{ wrapper: 'max-w-full px-6' }}
      >
        <NavbarBrand className="gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-sky-500 to-indigo-600 flex items-center justify-center shadow-md shadow-sky-500/20">
            <Server className="w-4 h-4 text-white" />
          </div>
          <div className="flex items-center gap-2">
            <span className="font-bold text-lg text-slate-100 tracking-tight">RackOps</span>
            <Chip size="sm" variant="flat" color="primary" className="text-[10px] h-4 px-1 font-mono">
              v0.1.0
            </Chip>
          </div>
        </NavbarBrand>

        <NavbarContent className="hidden sm:flex gap-4" justify="center">
          <NavbarItem isActive={activeTab === 'topology'}>
            <Button
              variant={activeTab === 'topology' ? 'flat' : 'light'}
              color={activeTab === 'topology' ? 'primary' : 'default'}
              size="sm"
              startContent={<Layers className="w-4 h-4" />}
              onPress={() => setActiveTab('topology')}
              className="text-xs"
            >
              机房拓扑透视
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'cabling'}>
            <Button
              variant={activeTab === 'cabling' ? 'flat' : 'light'}
              color={activeTab === 'cabling' ? 'primary' : 'default'}
              size="sm"
              startContent={<Cable className="w-4 h-4" />}
              onPress={() => setActiveTab('cabling')}
              className="text-xs"
            >
              网口接线
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'devices'}>
            <Button
              variant={activeTab === 'devices' ? 'flat' : 'light'}
              color={activeTab === 'devices' ? 'primary' : 'default'}
              size="sm"
              startContent={<LayoutList className="w-4 h-4" />}
              onPress={() => setActiveTab('devices')}
              className="text-xs"
            >
              设备总览
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'alerts'}>
            <Button
              variant={activeTab === 'alerts' ? 'flat' : 'light'}
              color={activeTab === 'alerts' ? 'primary' : 'default'}
              size="sm"
              startContent={<AlertTriangle className="w-4 h-4" />}
              onPress={() => setActiveTab('alerts')}
              className="text-xs"
            >
              告警监控
            </Button>
          </NavbarItem>
          <NavbarItem isActive={activeTab === 'audit'}>
            <Button
              variant={activeTab === 'audit' ? 'flat' : 'light'}
              color={activeTab === 'audit' ? 'primary' : 'default'}
              size="sm"
              startContent={<History className="w-4 h-4" />}
              onPress={() => setActiveTab('audit')}
              className="text-xs"
            >
              审计追踪
            </Button>
          </NavbarItem>
          {currentUser.role === 'admin' && (
            <NavbarItem isActive={activeTab === 'users'}>
              <Button
                variant={activeTab === 'users' ? 'flat' : 'light'}
                color={activeTab === 'users' ? 'primary' : 'default'}
                size="sm"
                startContent={<Users className="w-4 h-4" />}
                onPress={() => setActiveTab('users')}
                className="text-xs"
              >
                成员管理
              </Button>
            </NavbarItem>
          )}
          <NavbarItem isActive={activeTab === 'tags'}>
            <Button
              variant={activeTab === 'tags' ? 'flat' : 'light'}
              color={activeTab === 'tags' ? 'primary' : 'default'}
              size="sm"
              startContent={<TagIcon className="w-4 h-4" />}
              onPress={() => setActiveTab('tags')}
              className="text-xs"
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
                <span>{currentUser.username}</span>
                <Chip size="sm" variant="bordered" className="text-[10px] h-4 border-slate-600">
                  {currentUser.role}
                </Chip>
              </Button>
            </DropdownTrigger>
            <DropdownMenu aria-label="User Actions" variant="flat">
              <DropdownItem key="profile" className="h-12 gap-2" textValue="登录身份">
                <p className="font-semibold text-xs">当前身份</p>
                <p className="font-semibold text-xs text-sky-400">{currentUser.username} ({currentUser.role})</p>
              </DropdownItem>
              <DropdownItem
                key="logout"
                color="danger"
                startContent={<LogOut className="w-4 h-4" />}
                onPress={handleLogout}
              >
                退出登录
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </NavbarContent>
      </Navbar>

      {/* 视图内容切换 */}
      <main className="flex-1">
        {activeTab === 'topology' && (
          <TopologyPage
            currentUser={currentUser}
            locateRequest={locateRequest}
            onLocateHandled={() => setLocateRequest(null)}
          />
        )}
        {activeTab === 'cabling' && <CablingPage />}
        {activeTab === 'devices' && (
          <DevicesPage
            onLocateDevice={(deviceId, rackId, mode) => {
              setLocateRequest({ deviceId, rackId, mode, nonce: Date.now() });
              setActiveTab('topology');
            }}
          />
        )}
        {activeTab === 'alerts' && (
          <AlertsPage
            onLocateDevice={(deviceId, rackId, mode) => {
              setLocateRequest({ deviceId, rackId, mode, nonce: Date.now() });
              setActiveTab('topology');
            }}
            onOpenCabling={() => setActiveTab('cabling')}
          />
        )}
        {activeTab === 'audit' && <AuditLogsPage />}
        {activeTab === 'users' && currentUser.role === 'admin' && <UsersPage />}
        {activeTab === 'tags' && <TagsPage userRole={currentUser.role} />}
      </main>
    </div>
  );
}
