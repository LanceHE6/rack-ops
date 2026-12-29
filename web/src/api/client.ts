import { User, RBACMeta, Permission, Role, RoomRow, Rack, Device, DeviceEnvironment, VerifyConnectionRequest, VerifyConnectionResult, AuditLog, LayoutApplyPayload, Tag, DevicePort, CablingLinkRow,
  DiscoverLinksResponse,
  ApplyDiscoveredResult,
  IgnoredAlert,
  ResolvedAlert, PortSummaryEntry, PortGeom, DeviceLinkAction, MoveDeviceResult, PortReadinessSummary, SyncDevicePortsResult,
  DeviceBondGroup, UnmountDeviceResult, MountDeviceResult } from '../types';
import type {
  LayoutMode,
  NetworkTopologyQueryParams,
  NetworkTopologyResponse,
  ResetNetworkTopologyLayoutResponse,
  SaveNetworkTopologyLayoutRequest,
  SaveNetworkTopologyLayoutResponse,
} from '../types/networkTopology';

const TOKEN_KEY = 'rackops_jwt_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  headers.set('Content-Type', 'application/json');
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...options, headers });
  if (res.status === 401 && path !== '/api/v1/auth/login') {
    clearToken();
    if (!window.location.pathname.includes('/login')) {
      window.location.href = '/login';
    }
    throw new Error('未授权或登录已过期');
  }

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || `请求失败: ${res.status}`);
  }
  return json as T;
}

export const api = {
  // Auth
  login: (body: { username: string; password: string }) =>
    request<{ token: string; user: User }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () =>
    request<{ message: string }>('/api/v1/auth/logout', {
      method: 'POST',
    }),
  getMe: () => request<User>('/api/v1/auth/me'),
  getRBACMeta: () => request<RBACMeta>('/api/v1/rbac/meta'),
  changePassword: (body: { old_password: string; new_password: string }) =>
    request<{ message: string; token?: string; user?: User }>('/api/v1/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Topology
  getRows: () => request<RoomRow[]>('/api/v1/topology/rows'),
  createRow: (body: { name: string; sort_order: number; rack_count: number; default_u_height: number; aisle_direction: string; front_dir?: string; view_side?: string; prefix: string }) =>
    request<RoomRow>('/api/v1/topology/rows', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateRow: (id: number, body: { name: string; sort_order: number; aisle_direction: string; front_dir?: string; view_side?: string; prefix: string }) =>
    request<{ message: string }>(`/api/v1/topology/rows/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteRow: (id: number) =>
    request<{ message: string; undo_token: string; label: string }>(`/api/v1/topology/rows/${id}`, {
      method: 'DELETE',
    }),
  getRack: (id: number) => request<Rack>(`/api/v1/topology/racks/${id}`),
  updateRack: (id: number, body: { name: string; total_u: number; description: string }) =>
    request<{ message: string }>(`/api/v1/topology/racks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getRowDetail: (id: number) => request<RoomRow>(`/api/v1/topology/rows/${id}`),
  updateRowPosition: (id: number, body: { pos_x: number; pos_y: number }) =>
    request<{ message: string }>(`/api/v1/topology/rows/${id}/position`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  updateRackPosition: (id: number, body: { rel_x: number; rel_y: number }) =>
    request<{ message: string }>(`/api/v1/topology/racks/${id}/position`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  createRackInRow: (rowId: number, totalU?: number) =>
    request<Rack>(`/api/v1/topology/rows/${rowId}/racks`, {
      method: 'POST',
      body: JSON.stringify({ total_u: totalU || 0 }),
    }),
  deleteRack: (id: number) =>
    request<{ message: string; undo_token: string; label: string }>(`/api/v1/topology/racks/${id}`, {
      method: 'DELETE',
    }),
  restoreRack: (undoToken: string) =>
    request<Rack>('/api/v1/topology/racks/restore', {
      method: 'POST',
      body: JSON.stringify({ undo_token: undoToken }),
    }),
  restoreRow: (undoToken: string) =>
    request<RoomRow>('/api/v1/topology/rows/restore', {
      method: 'POST',
      body: JSON.stringify({ undo_token: undoToken }),
    }),
  applyLayout: (body: LayoutApplyPayload) =>
    request<{ message: string; rows: RoomRow[] }>('/api/v1/topology/layout/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Devices
  // 网口与接线
  listPorts: (deviceId: number) => request<DevicePort[]>(`/api/v1/devices/${deviceId}/ports`),
  listDeviceBonds: (deviceId: number) => request<DeviceBondGroup[]>(`/api/v1/devices/${deviceId}/bonds`),
  addCard: (deviceId: number, body: {
    name: string; kind: string; speed_mbps: number; media: string;
    count: number; seq_start: number; naming: string; slot?: string; note: string;
  }) => request<{ created: number; ports: string[] }>(`/api/v1/devices/${deviceId}/ports`, { method: 'POST', body: JSON.stringify({ card: body }) }),
  assignPortsSlot: (deviceId: number, portIds: number[], slot: string) =>
    request<{ updated: number }>(`/api/v1/devices/${deviceId}/ports`, { method: 'PUT', body: JSON.stringify({ port_ids: portIds, slot }) }),
  updatePortCard: (
    deviceId: number,
    body: {
      port_ids: number[];
      adapter?: string;
      kind?: string;
      speed_mbps?: number;
      media?: string;
      slot?: string;
    }
  ) => request<{ updated: number }>(`/api/v1/devices/${deviceId}/ports`, { method: 'PUT', body: JSON.stringify(body) }),
  generatePorts: (deviceId: number) =>
    request<{ created: number }>(`/api/v1/devices/${deviceId}/ports`, { method: 'POST', body: JSON.stringify({ generate: true }) }),
  createPort: (deviceId: number, body: { name: string; kind: string; speed_mbps: number; media: string; seq: number; slot?: string; note: string }) =>
    request<DevicePort>(`/api/v1/devices/${deviceId}/ports`, { method: 'POST', body: JSON.stringify(body) }),
  updatePort: (portId: number, body: { name: string; kind: string; speed_mbps: number; media: string; seq: number; slot?: string; note: string }) =>
    request<{ message: string }>(`/api/v1/ports/${portId}`, { method: 'PUT', body: JSON.stringify(body) }),
  deletePortsBatch: (deviceId: number, portIds: number[]) =>
    request<{ deleted: number }>(`/api/v1/devices/${deviceId}/ports`, { method: 'DELETE', body: JSON.stringify({ port_ids: portIds }) }),
  deletePort: (portId: number) => request<{ message: string }>(`/api/v1/ports/${portId}`, { method: 'DELETE' }),
  portSummary: () => request<Record<string, PortSummaryEntry>>('/api/v1/ports/summary'),
  getPortReadiness: () => request<PortReadinessSummary>('/api/v1/ports/sync'),
  syncDevicePorts: (body: { device_ids?: number[]; missing_only?: boolean }) =>
    request<{ results: SyncDevicePortsResult[] }>('/api/v1/ports/sync', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listPortTemplates: () => request<any[]>('/api/v1/port-templates'),

  listAllPorts: () => request<PortGeom[]>('/api/v1/ports/all'),
  listLinks: (params: { row_id?: number; rack_id?: number; device_id?: number; only_external?: boolean; status?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.row_id) qs.set('row_id', String(params.row_id));
    if (params.rack_id) qs.set('rack_id', String(params.rack_id));
    if (params.device_id) qs.set('device_id', String(params.device_id));
    if (params.only_external) qs.set('only_external', '1');
    if (params.status) qs.set('status', params.status);
    const q = qs.toString();
    return request<CablingLinkRow[]>(`/api/v1/links${q ? `?${q}` : ''}`);
  },
  createLink: (body: {
    a_port_id: number;
    b_port_id?: number | null;
    b_external?: string;
    cable_kind: string;
    cable_label: string;
    length_m?: number | null;
    status: string;
    network_plane?: string;
    vlan?: string;
    note: string;
  }) => request<any>('/api/v1/links', { method: 'POST', body: JSON.stringify(body) }),
  updateLink: (
    id: number,
    body: {
      a_port_id?: number;
      b_port_id?: number | null;
      b_external?: string;
      cable_kind: string;
      cable_label: string;
      length_m?: number | null;
      status: string;
      network_plane?: string;
      vlan?: string;
      note: string;
    } | any
  ) => request<{ message: string }>(`/api/v1/links/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteLink: (id: number) => request<{ message: string }>(`/api/v1/links/${id}`, { method: 'DELETE' }),

  // Network Topology
  getNetworkTopology: (params: NetworkTopologyQueryParams = {}) => {
    const qs = new URLSearchParams();
    if (params.row_id) qs.set('row_id', String(params.row_id));
    if (params.rack_id) qs.set('rack_id', String(params.rack_id));
    if (params.device_type) qs.set('device_type', params.device_type);
    if (params.subnet) qs.set('subnet', params.subnet);
    if (params.network_plane) qs.set('network_plane', params.network_plane);
    if (params.status) qs.set('status', params.status);
    if (params.q) qs.set('q', params.q);
    const q = qs.toString();
    return request<NetworkTopologyResponse>(`/api/v1/network-topology${q ? `?${q}` : ''}`);
  },
  saveNetworkTopologyLayout: (body: SaveNetworkTopologyLayoutRequest) =>
    request<SaveNetworkTopologyLayoutResponse>('/api/v1/network-topology/layout', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  resetNetworkTopologyLayout: (layoutMode?: LayoutMode) => {
    const q = layoutMode ? `?layout_mode=${encodeURIComponent(layoutMode)}` : '';
    return request<ResetNetworkTopologyLayoutResponse>(`/api/v1/network-topology/layout${q}`, {
      method: 'DELETE',
    });
  },
  discoverLinks: (deviceIds?: number[]) =>
    request<DiscoverLinksResponse>('/api/v1/links/discover', {
      method: 'POST',
      body: JSON.stringify(deviceIds && deviceIds.length ? { device_ids: deviceIds } : {}),
    }),
  applyDiscoveredLinks: (
    items: Array<{
      a_port_id: number;
      b_port_id: number;
      cable_kind: string;
      cable_label?: string;
      note?: string;
      replace_existing: boolean;
    }>,
    status = 'up'
  ) =>
    request<ApplyDiscoveredResult>('/api/v1/links/apply-discovered', {
      method: 'POST',
      body: JSON.stringify({ items, status }),
    }),

  listIgnoredAlerts: () => request<IgnoredAlert[]>('/api/v1/alerts/ignored'),
  ignoreAlert: (body: { alert_key: string; severity: string; title: string; reason: string }) =>
    request<{ message: string }>('/api/v1/alerts/ignore', { method: 'POST', body: JSON.stringify(body) }),
  restoreAlert: (alertKey: string) =>
    request<{ message: string }>(`/api/v1/alerts/ignore/${encodeURIComponent(alertKey)}`, { method: 'DELETE' }),
  listResolvedAlerts: () => request<ResolvedAlert[]>('/api/v1/alerts/resolved'),
  resolveAlert: (body: { alert_key: string; fingerprint: string; severity: string; title: string; reason: string }) =>
    request<{ message: string }>('/api/v1/alerts/resolve', { method: 'POST', body: JSON.stringify(body) }),
  unresolveAlert: (alertKey: string) =>
    request<{ message: string }>(`/api/v1/alerts/resolve/${encodeURIComponent(alertKey)}`, { method: 'DELETE' }),

  getAllDevices: (mountStatus?: 'mounted' | 'unmounted' | 'all') =>
    request<Device[]>(
      `/api/v1/devices${mountStatus ? `?mount_status=${encodeURIComponent(mountStatus)}` : ''}`
    ),
  getDevice: (id: number) => request<Device>(`/api/v1/devices/${id}`),
  getDeviceEnvironment: (id: number, signal?: AbortSignal) =>
    request<DeviceEnvironment>(`/api/v1/devices/${id}/environment`, { signal }),
  getDeviceCredential: (id: number) =>
    request<{ bmc_password: string; ssh_secret: string; sp_b_ssh_secret?: string }>(
      `/api/v1/devices/${id}/credential`
    ),
  createDevice: (body: unknown) =>
    request<Device>('/api/v1/devices', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // ---- 标签管理 ----
  getTags: () => request<Tag[]>('/api/v1/tags'),
  createTag: (body: { name: string; color: string }) =>
    request<Tag>('/api/v1/tags', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateTag: (id: number, body: { name: string; color: string }) =>
    request<{ message: string }>(`/api/v1/tags/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteTag: (id: number) =>
    request<{ message: string }>(`/api/v1/tags/${id}`, {
      method: 'DELETE',
    }),
  updateDevice: (id: number, body: unknown) =>
    request<{ message: string }>(`/api/v1/devices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  moveDevice: (
    id: number,
    body: { target_rack_id: number; target_start_u: number; link_action?: DeviceLinkAction }
  ) =>
    request<{ message: string; result: MoveDeviceResult }>(`/api/v1/devices/${id}/move`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unmountDevice: (
    id: number,
    body: { note?: string; unlink_all?: boolean } = {}
  ) =>
    request<{ message: string; result: UnmountDeviceResult }>(`/api/v1/devices/${id}/unmount`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  mountDevice: (
    id: number,
    body: { target_rack_id: number; target_start_u: number; u_height?: number }
  ) =>
    request<{ message: string; result: MountDeviceResult }>(`/api/v1/devices/${id}/mount`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteDevice: (id: number) =>
    request<{ message: string }>(`/api/v1/devices/${id}`, {
      method: 'DELETE',
    }),
  searchDevices: (q: string, mountStatus?: 'mounted' | 'unmounted' | 'all') =>
    request<Device[]>(
      `/api/v1/devices/search?q=${encodeURIComponent(q)}${
        mountStatus ? `&mount_status=${encodeURIComponent(mountStatus)}` : ''
      }`
    ),
  triggerCollect: (deviceId?: number) =>
    request<{ message: string }>(`/api/v1/devices/collect${deviceId ? `?device_id=${deviceId}` : ''}`, {
      method: 'POST',
    }),
  verifyDeviceConnection: (body: VerifyConnectionRequest) =>
    request<VerifyConnectionResult>('/api/v1/devices/verify-connection', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Audit Logs
  getAuditLogs: (
    limit = 50,
    offset = 0,
    query?: {
      q?: string;
      action?: string;
      target_type?: string;
      status?: string;
      start_time?: string;
      end_time?: string;
    }
  ) => {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    if (query?.q) params.set('q', query.q);
    if (query?.action) params.set('action', query.action);
    if (query?.target_type) params.set('target_type', query.target_type);
    if (query?.status) params.set('status', query.status);
    if (query?.start_time) params.set('start_time', query.start_time);
    if (query?.end_time) params.set('end_time', query.end_time);
    return request<{
      items: AuditLog[];
      total: number;
      limit: number;
      offset: number;
      actions?: string[];
      target_types?: string[];
    }>(`/api/v1/audit-logs?${params.toString()}`);
  },

  // Users
  getUsers: () => request<User[]>('/api/v1/users'),
  createUser: (body: {
    username: string;
    display_name?: string;
    department?: string;
    password: string;
    role: Role;
    custom_permissions?: Permission[] | null;
  }) =>
    request<User>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateUser: (
    id: number,
    body: {
      display_name?: string;
      department?: string;
      role: Role;
      enabled: boolean;
      new_password?: string;
      update_custom_permissions?: boolean;
      custom_permissions?: Permission[] | null;
    }
  ) =>
    request<{ message: string; user?: User }>(`/api/v1/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  forceLogoutUser: (id: number) =>
    request<{ message: string; user?: User }>(`/api/v1/users/${id}/force-logout`, {
      method: 'POST',
    }),
  deleteUser: (id: number) =>
    request<{ message: string }>(`/api/v1/users/${id}`, {
      method: 'DELETE',
    }),
};
