import React, { useState, useEffect, useRef } from 'react';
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
  Textarea,
  Tabs,
  Tab,
  Autocomplete,
  AutocompleteItem,
  Switch,
} from '@heroui/react';
import { Device, DeviceType, PowerDisplayMode, Rack, RoomRow, Tag, VerifyConnectionResult } from '../types';
import {
  SERVER_REAR_LAYOUT_OPTIONS,
  STORAGE_REAR_LAYOUT_OPTIONS,
  resolveServerRearLayout,
} from '../three/serverLayouts';
import { api } from '../api/client';
import { Eye, EyeOff, Grid2x2, Tag as TagIcon, CheckCircle2, XCircle, PlugZap } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';

// 按设备类型给出品牌候选，型号候选再按品牌过滤；两者都允许手动输入
const BRANDS_BY_TYPE: Record<DeviceType, string[]> = {
  server: ['浪潮', '超聚变', '宁畅', '中科可控（海光）', '华为', '联想', '戴尔', 'H3C'],
  switch: ['华三 H3C', '盛科 Centec', '博科 Brocade', '华为', '思科 Cisco', '锐捷 Ruijie'],
  storage: ['宏杉 MacrosSAN', '华为', '浪潮', 'NetApp', 'Dell EMC'],
  other: ['动环监控', 'KVM', 'PDU', '其他'],
};

const MODELS_BY_BRAND: Record<string, string[]> = {
  浪潮: ['NF5280M5', 'NF5280M6', 'NF5180M6', 'NF8480M6', 'NF5270M5'],
  超聚变: ['FusionServer 2288H V5', 'FusionServer 2288H V6', 'FusionServer 1288H V6'],
  宁畅: ['R620 G40', 'R420 G40', 'X620 G40'],
  '中科可控（海光）': ['海光 C86 2 代平台', '海光 C86 3 代平台', '海光 C86 4 代平台'],
  '华三 H3C': ['S6800-54QT', 'S5560-30C-EI', 'S6520X-30HC'],
  '盛科 Centec': ['CTC7132 (V580)', 'CTC8164'],
  '博科 Brocade': ['G620', '6505'],
  '宏杉 MacrosSAN': ['MS5000G2', 'MS2000G2', 'MS7000G2'],
};

// 采集器依赖 sub_brand 选择解析规则，这里由品牌+型号自动推断
function inferSubBrand(vendor: string, model: string, type: DeviceType): string {
  const v = (vendor || '').toLowerCase();
  const m = (model || '').toLowerCase();
  if (v.includes('浪潮')) return m.includes('m6') ? 'inspur_m6' : m.includes('m5') ? 'inspur_m5' : 'inspur_m6';
  if (v.includes('超聚变') || v.includes('xfusion')) return 'xfusion';
  if (v.includes('宁畅') || v.includes('netrix')) return 'netrix';
  if (v.includes('可控') || v.includes('海光') || v.includes('hygon')) return 'hygon';
  if (v.includes('宏杉') || v.includes('macrosan')) return 'san';
  if (v.includes('华三') || v.includes('h3c')) return 'h3c';
  if (v.includes('迪普') || v.includes('dptech') || m.includes('lsw')) return 'dptech';
  if (v.includes('盛科') || v.includes('centec')) return 'centec';
  if (v.includes('博科') || v.includes('brodade') || v.includes('brocade')) return 'brocade';
  if (type === 'storage') return 'san';
  return 'other';
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  rackId: number;
  rackCode: string;
  totalU: number;
  initialStartU?: number;
  initialUHeight?: number;
  editingDevice?: Device | null;
  onSave: (payload: any) => Promise<void>;
  tourActive?: boolean;
  tourTabReq?: { tab: 'basic' | 'network'; nonce: number } | null;
  onTourTabReqHandled?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function DeviceModal({
  isOpen,
  onClose,
  rackId,
  rackCode,
  totalU,
  initialStartU,
  initialUHeight,
  editingDevice,
  onSave,
  tourActive = false,
  tourTabReq = null,
  onTourTabReqHandled,
  onDirtyChange,
}: Props) {
  const [activeTab, setActiveTab] = useState<string>('basic');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 基础字段
  const [selectedRackId, setSelectedRackId] = useState<number>(rackId);
  const [roomRows, setRoomRows] = useState<RoomRow[]>([]);
  const [targetRackDetail, setTargetRackDetail] = useState<Rack | null>(null);
  const [crossRackConfirmOpen, setCrossRackConfirmOpen] = useState(false);
  const [startU, setStartU] = useState<number>(1);
  const [uHeight, setUHeight] = useState<number>(1);
  const [type, setType] = useState<DeviceType | ''>('');
  const [rearLayout, setRearLayout] = useState('');
  const [name, setName] = useState('');
  const [hostname, setHostname] = useState('');
  const [assetTag, setAssetTag] = useState('');
  const [vendor, setVendor] = useState('');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [mgmtIP, setMgmtIP] = useState('');
  const [spBIP, setSpBIP] = useState('');
  const [bmcIP, setBmcIP] = useState('');
  const [notes, setNotes] = useState('');
  const [owner, setOwner] = useState('');
  const [estimatedPowerWattsStr, setEstimatedPowerWattsStr] = useState('');
  const [powerDisplayMode, setPowerDisplayMode] = useState<PowerDisplayMode>('auto');
  const [tagIDs, setTagIDs] = useState<number[]>([]);
  const [availableTags, setAvailableTags] = useState<Tag[]>([]);
  const isUnmounted = editingDevice?.mount_status === 'unmounted';

  // 凭据字段
  const [bmcProtocol, setBmcProtocol] = useState('redfish');
  const [bmcPort, setBmcPort] = useState(443);
  const [bmcUser, setBmcUser] = useState('admin');
  const [bmcPassword, setBmcPassword] = useState('');
  const [terminalProtocol, setTerminalProtocol] = useState('ssh');
  const [sshPort, setSshPort] = useState(22);
  const [sshUser, setSshUser] = useState('root');
  const [sshAuthType, setSshAuthType] = useState('password');
  const [sshSecret, setSshSecret] = useState('');
  const [spBReuseCreds, setSpBReuseCreds] = useState(true);
  const [spBSSHPort, setSpBSSHPort] = useState(22);
  const [spBSSHUser, setSpBSSHUser] = useState('');
  const [spBSSHSecret, setSpBSSHSecret] = useState('');
  const [showSshSecret, setShowSshSecret] = useState(false);
  const [showSpBSSHSecret, setShowSpBSSHSecret] = useState(false);
  const [showBmcPassword, setShowBmcPassword] = useState(false);
  const [credSecretsLoaded, setCredSecretsLoaded] = useState(false);
  const sshTouchedRef = useRef(false);
  const spBTouchedRef = useRef(false);
  const bmcTouchedRef = useRef(false);

  // 连接校验状态（SSH / SP-2 / BMC）
  const [verifyingTarget, setVerifyingTarget] = useState<'ssh' | 'sp2' | 'bmc' | null>(null);
  const [verifyResults, setVerifyResults] = useState<
    Partial<Record<'ssh' | 'sp2' | 'bmc', VerifyConnectionResult>>
  >({});

  // 新建模式下跟踪用户是否已输入任何字段，便于导览收尾非破坏性清理
  const createFormDirty = Boolean(
    isOpen &&
      !editingDevice &&
      (type ||
        name.trim() ||
        hostname.trim() ||
        assetTag.trim() ||
        vendor.trim() ||
        model.trim() ||
        serialNumber.trim() ||
        mgmtIP.trim() ||
        spBIP.trim() ||
        bmcIP.trim() ||
        owner.trim() ||
        notes.trim() ||
        estimatedPowerWattsStr.trim() ||
        powerDisplayMode !== 'auto' ||
        tagIDs.length > 0 ||
        sshUser.trim() ||
        sshSecret ||
        bmcUser.trim() ||
        bmcPassword)
  );

  useEffect(() => {
    onDirtyChange?.(createFormDirty);
  }, [createFormDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    setCrossRackConfirmOpen(false);
    setVerifyingTarget(null);
    setVerifyResults({});
    if (editingDevice) {
      const unmounted = editingDevice.mount_status === 'unmounted';
      setSelectedRackId(unmounted ? 0 : editingDevice.rack_id || rackId);
      setStartU(unmounted ? 0 : editingDevice.start_u);
      setUHeight(editingDevice.u_height || 1);
      setType(editingDevice.type);
      setRearLayout(editingDevice.rear_layout || '');
      setName(editingDevice.name);
      setHostname(editingDevice.hostname || '');
      setAssetTag(editingDevice.asset_tag || '');
      setVendor(editingDevice.vendor || '');
      setModel(editingDevice.model || '');
      setSerialNumber(editingDevice.serial_number || '');
      setMgmtIP(editingDevice.mgmt_ip || '');
      setSpBIP(editingDevice.sp_b_ip || '');
      setBmcIP(editingDevice.bmc_ip || '');
      setNotes(editingDevice.notes || '');
      setOwner(editingDevice.owner || '');
      setEstimatedPowerWattsStr(
        editingDevice.estimated_power_watts != null
          ? String(editingDevice.estimated_power_watts)
          : ''
      );
      setPowerDisplayMode(editingDevice.power_display_mode || 'auto');
      setTagIDs((editingDevice.tags || []).map((t) => t.id));

      if (editingDevice.credential) {
        setBmcProtocol(editingDevice.credential.bmc_protocol || 'redfish');
        setBmcPort(editingDevice.credential.bmc_port || 443);
        setBmcUser(editingDevice.credential.bmc_user || '');
        const tp = editingDevice.credential.terminal_protocol || 'ssh';
        setTerminalProtocol(tp);
        setSshPort(editingDevice.credential.ssh_port || (tp === 'telnet' ? 23 : 22));
        setSshUser(editingDevice.credential.ssh_user || 'root');
        setSshAuthType(editingDevice.credential.ssh_auth_type || 'password');
        const hasCustomSpB = Boolean(
          (editingDevice.credential.sp_b_ssh_port && editingDevice.credential.sp_b_ssh_port > 0) ||
            editingDevice.credential.sp_b_ssh_user ||
            editingDevice.credential.sp_b_ssh_secret_mask
        );
        setSpBReuseCreds(!hasCustomSpB);
        setSpBSSHPort(
          editingDevice.credential.sp_b_ssh_port ||
            editingDevice.credential.ssh_port ||
            (tp === 'telnet' ? 23 : 22)
        );
        setSpBSSHUser(editingDevice.credential.sp_b_ssh_user || '');
      } else {
        setBmcProtocol('redfish');
        setBmcPort(443);
        setBmcUser('');
        setTerminalProtocol('ssh');
        setSshPort(22);
        setSshUser('');
        setSshAuthType('password');
        setSpBReuseCreds(true);
        setSpBSSHPort(22);
        setSpBSSHUser('');
      }
      setBmcPassword('');
      setSshSecret('');
      setSpBSSHSecret('');
      setShowBmcPassword(false);
      setShowSshSecret(false);
      setShowSpBSSHSecret(false);
      setCredSecretsLoaded(false);
      sshTouchedRef.current = false;
      spBTouchedRef.current = false;
      bmcTouchedRef.current = false;
    } else {
      setSelectedRackId(rackId);
      setTargetRackDetail(null);
      setStartU(initialStartU || 1);
      setUHeight(initialUHeight && initialUHeight > 0 ? initialUHeight : 1);
      setType('');
      setName('');
      setHostname('');
      setAssetTag('');
      setVendor('');
      setModel('');
      setSerialNumber('');
      setMgmtIP('');
      setSpBIP('');
      setBmcIP('');
      setRearLayout('');
      setNotes('');
      setOwner('');
      setEstimatedPowerWattsStr('');
      setPowerDisplayMode('auto');
      setTagIDs([]);
      setBmcProtocol('redfish');
      setBmcPort(443);
      setBmcUser('');
      setTerminalProtocol('ssh');
      setSshPort(22);
      setSshUser('');
      setSshAuthType('password');
      setSpBReuseCreds(true);
      setSpBSSHPort(22);
      setSpBSSHUser('');
      setBmcPassword('');
      setSshSecret('');
      setSpBSSHSecret('');
      setShowBmcPassword(false);
      setShowSshSecret(false);
      setShowSpBSSHSecret(false);
      setCredSecretsLoaded(false);
      sshTouchedRef.current = false;
      spBTouchedRef.current = false;
      bmcTouchedRef.current = false;
    }
    setError('');
    setActiveTab('basic');
  }, [editingDevice, initialStartU, initialUHeight, isOpen, rackId]);

  // 响应操作向导的一次性切 Tab 指令（置于表单重置 effect 之后，避免被 setActiveTab('basic') 覆盖，消费后立即清零）
  useEffect(() => {
    if (isOpen && tourTabReq) {
      setActiveTab(tourTabReq.tab);
      onTourTabReqHandled?.();
    }
  }, [isOpen, tourTabReq, onTourTabReqHandled]);

  const brandOptions = (type ? BRANDS_BY_TYPE[type] : []).map((b) => ({ key: b, name: b }));
  const modelOptions = modelForBrand(vendor).map((m) => ({ key: m, name: m }));

  // 标签与机柜候选：打开弹窗时拉取最新列表
  useEffect(() => {
    if (!isOpen) return;
    api
      .getTags()
      .then((list) => setAvailableTags(list))
      .catch(() => setAvailableTags([]));
    if (editingDevice) {
      if (editingDevice.mount_status !== 'unmounted') {
        api
          .getRows()
          .then((list) => setRoomRows(list || []))
          .catch(() => setRoomRows([]));
      } else {
        setRoomRows([]);
      }
      let cancelled = false;
      api
        .getDeviceCredential(editingDevice.id)
        .then((cred) => {
          if (cancelled) return;
          if (!bmcTouchedRef.current) setBmcPassword(cred.bmc_password || '');
          if (!sshTouchedRef.current) setSshSecret(cred.ssh_secret || '');
          if (!spBTouchedRef.current) {
            setSpBSSHSecret(cred.sp_b_ssh_secret || '');
            if (cred.sp_b_ssh_secret) setSpBReuseCreds(false);
          }
          setCredSecretsLoaded(true);
        })
        .catch(() => {
          if (!cancelled) setCredSecretsLoaded(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [isOpen, editingDevice]);

  useEffect(() => {
    if (!isOpen || !editingDevice || isUnmounted || !selectedRackId) {
      setTargetRackDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getRack(selectedRackId)
      .then((rk) => {
        if (!cancelled) setTargetRackDetail(rk);
      })
      .catch(() => {
        if (!cancelled) setTargetRackDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, editingDevice, isUnmounted, selectedRackId]);

  const toggleTag = (id: number) => {
    setTagIDs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  function modelForBrand(b: string): string[] {
    const direct = MODELS_BY_BRAND[b];
    if (direct) return direct;
    // 模糊匹配：品牌输入里带品牌关键字
    const key = Object.keys(MODELS_BY_BRAND).find((k) => b && (b.includes(k) || k.includes(b)));
    return key ? MODELS_BY_BRAND[key] : [];
  }

  const handleTypeChange = (val: string) => {
    if (!val) {
      setType('');
      return;
    }
    if (val !== type) {
      setType(val as DeviceType);
    }
  };

  const effectiveTotalU =
    editingDevice && targetRackDetail ? targetRackDetail.total_u || totalU : totalU;

  const targetRackOptions = roomRows
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    .flatMap((row) =>
      (row.racks || [])
        .slice()
        .sort((a, b) => a.col_index - b.col_index || a.id - b.id)
        .map((rk) => ({
          id: rk.id,
          label: `${row.name} / ${rk.code}（${rk.name}，${rk.used_u}/${rk.total_u}U）`,
          shortLabel: `${row.name} / ${rk.code}`,
        }))
    );

  const selectedRackConflict = (() => {
    if (!editingDevice || !targetRackDetail?.devices) return '';
    const endU = startU + uHeight - 1;
    const hit = targetRackDetail.devices.find(
      (d) =>
        d.id !== editingDevice.id &&
        !(d.start_u + Math.max(1, d.u_height || 1) - 1 < startU || d.start_u > endU)
    );
    return hit ? `目标位置与 ${hit.name} (U${hit.start_u}~U${hit.start_u + Math.max(1, hit.u_height || 1) - 1}) 重叠` : '';
  })();

  const findFreeStartInTarget = (): number | null => {
    if (!targetRackDetail) return null;
    const others = (targetRackDetail.devices || []).filter((d) => !editingDevice || d.id !== editingDevice.id);
    for (let s = 1; s <= effectiveTotalU - uHeight + 1; s++) {
      const end = s + uHeight - 1;
      const hit = others.some(
        (d) => !(d.start_u + Math.max(1, d.u_height || 1) - 1 < s || d.start_u > end)
      );
      if (!hit) return s;
    }
    return null;
  };

  const parseEstimatedPowerWatts = (): { valid: boolean; value: number | null } => {
    const trimmed = estimatedPowerWattsStr.trim();
    if (!trimmed) return { valid: true, value: null };
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) {
      return { valid: false, value: null };
    }
    return { valid: true, value: num };
  };

  const performSave = async () => {
    if (!type) return;
    const powerParsed = parseEstimatedPowerWatts();
    if (!powerParsed.valid) {
      setError('估算 / 额定功耗必须为非负数字');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await onSave({
        rack_id: isUnmounted ? 0 : editingDevice ? selectedRackId : rackId,
        start_u: isUnmounted ? 0 : startU,
        u_height: Math.max(1, uHeight || 1),
        type,
        sub_brand: inferSubBrand(vendor.trim(), model.trim(), type),
        rear_layout: type === 'server' || type === 'storage' ? rearLayout : '',
        name: name.trim(),
        hostname: hostname.trim(),
        asset_tag: assetTag.trim(),
        vendor: vendor.trim(),
        model: model.trim(),
        serial_number: serialNumber.trim(),
        mgmt_ip: mgmtIP.trim(),
        sp_b_ip: type === 'storage' ? spBIP.trim() : '',
        bmc_ip: bmcIP.trim(),
        notes: notes.trim(),
        owner: owner.trim(),
        estimated_power_watts: powerParsed.value,
        power_display_mode: powerDisplayMode,
        tag_ids: tagIDs,
        credential: {
          bmc_protocol: bmcProtocol,
          bmc_port: bmcPort,
          bmc_user: bmcUser.trim(),
          bmc_password: bmcPassword,
          clear_bmc_password: Boolean(editingDevice && credSecretsLoaded && bmcPassword === ''),
          terminal_protocol: terminalProtocol,
          ssh_port: sshPort,
          ssh_user: sshUser.trim(),
          ssh_auth_type: sshAuthType,
          ssh_secret: sshSecret,
          clear_ssh_secret: Boolean(editingDevice && credSecretsLoaded && sshSecret === ''),
          sp_b_ssh_port: type === 'storage' && !spBReuseCreds ? spBSSHPort : 0,
          sp_b_ssh_user: type === 'storage' && !spBReuseCreds ? spBSSHUser.trim() : '',
          sp_b_ssh_secret: type === 'storage' && !spBReuseCreds ? spBSSHSecret : '',
          clear_sp_b_ssh_secret: Boolean(
            type === 'storage' &&
              editingDevice &&
              credSecretsLoaded &&
              (spBReuseCreds || spBSSHSecret === '')
          ),
        },
      });
      onClose();
    } catch (err: any) {
      setError(err.message || '保存失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (!type) {
      setError('请先选择设备类型');
      return;
    }
    if (!name.trim()) {
      setError('请输入设备名称');
      return;
    }
    if (!parseEstimatedPowerWatts().valid) {
      setError('估算 / 额定功耗必须为非负数字');
      return;
    }
    if (!isUnmounted) {
      if (startU < 1 || startU + uHeight - 1 > effectiveTotalU) {
        setError(`起始 U 位 + 高度超出机柜有效范围 (1 ~ ${effectiveTotalU}U)`);
        return;
      }
      if (selectedRackConflict) {
        setError(selectedRackConflict);
        return;
      }
      if (editingDevice && selectedRackId !== editingDevice.rack_id) {
        setCrossRackConfirmOpen(true);
        return;
      }
    } else if (uHeight < 1) {
      setError('占用 U 高度至少为 1');
      return;
    }
    await performSave();
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="2xl"
      scrollBehavior="inside"
      isDismissable={!tourActive}
      isKeyboardDismissDisabled={tourActive}
      classNames={{
        base: 'bg-slate-900 border border-slate-700 text-slate-100',
        header: 'border-b border-slate-800',
        footer: 'border-t border-slate-800',
      }}
    >
      <ModalContent>
        <ModalHeader>
          <span className="text-lg font-bold">
            {editingDevice ? `编辑设备: ${editingDevice.name}` : `在 ${rackCode} 机柜新增设备`}
          </span>
        </ModalHeader>
        <ModalBody className="py-4">
          {error && (
            <div className="mb-3 px-3 py-2 text-xs rounded bg-red-950/80 border border-red-700 text-red-200">
              {error}
            </div>
          )}

          <Tabs
            selectedKey={activeTab}
            onSelectionChange={(k) => setActiveTab(k as string)}
            color="primary"
            variant="underlined"
            classNames={{
              tabList: 'border-b border-slate-800 pb-0 gap-6',
              tab: 'text-sm data-[selected=true]:text-[var(--rk-primary)]',
              tabContent: 'group-data-[selected=true]:text-[var(--rk-primary)]',
              cursor: 'bg-[var(--rk-primary)]',
            }}
          >
            <Tab key="basic" title="基础与空间信息">
              <div data-tour="device-modal-basic">
              <div className="grid grid-cols-2 gap-4 mt-3">
                <Select
                  disableAnimation
                  label="设备类型"
                  size="sm"
                  isRequired
                  placeholder="请选择设备类型"
                  selectedKeys={type ? [type] : []}
                  onChange={(e) => handleTypeChange(e.target.value)}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  <SelectItem key="server">服务器</SelectItem>
                  <SelectItem key="switch">交换机</SelectItem>
                  <SelectItem key="storage">存储设备</SelectItem>
                  <SelectItem key="other">其他设备</SelectItem>
                </Select>

                <Autocomplete
                  label="厂商 / 品牌"
                  size="sm"
                  allowsCustomValue
                  items={brandOptions}
                  inputValue={vendor}
                  onInputChange={setVendor}
                  isDisabled={!type}
                  placeholder={type ? '选择或输入品牌' : '请先选择设备类型'}
                  classNames={{ base: 'bg-slate-800/70 rounded-medium' }}
                >
                  {(item) => {
                    const it = item as { key: string; name: string };
                    return <AutocompleteItem key={it.key}>{it.name}</AutocompleteItem>;
                  }}
                </Autocomplete>

                <div className="col-span-2">
                  <Autocomplete
                    label="型号"
                    size="sm"
                    allowsCustomValue
                    items={modelOptions}
                    inputValue={model}
                    onInputChange={setModel}
                    placeholder={modelOptions.length ? '选择或输入型号' : '输入型号'}
                    classNames={{ base: 'bg-slate-800/70 rounded-medium' }}
                  >
                    {(item) => {
                      const it = item as { key: string; name: string };
                      return <AutocompleteItem key={it.key}>{it.name}</AutocompleteItem>;
                    }}
                  </Autocomplete>
                </div>

                {(type === 'server' || type === 'storage') && (() => {
                  const layoutOpts =
                    type === 'storage' ? STORAGE_REAR_LAYOUT_OPTIONS : SERVER_REAR_LAYOUT_OPTIONS;
                  return (
                    <div className="col-span-2">
                      <Select
                        disableAnimation
                        label="3D 背面版型模板"
                        size="sm"
                        selectedKeys={[
                          layoutOpts.some((o) => o.id === rearLayout) ? rearLayout : '__auto__',
                        ]}
                        onChange={(e) => setRearLayout(e.target.value === '__auto__' ? '' : e.target.value)}
                        classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                      >
                        {[
                          <SelectItem key="__auto__">
                            {`自动匹配（当前匹配：${
                              resolveServerRearLayout({
                                type,
                                model: model.trim(),
                                u_height: uHeight,
                                sub_brand: inferSubBrand(vendor.trim(), model.trim(), type),
                                vendor: vendor.trim(),
                              }).label
                            }）`}
                          </SelectItem>,
                          ...layoutOpts.map((opt) => (
                            <SelectItem key={opt.id}>{opt.label}</SelectItem>
                          )),
                        ]}
                      </Select>
                    </div>
                  );
                })()}

                {editingDevice ? (
                  isUnmounted ? (
                    <>
                      <div className="col-span-2 px-3 py-2 rounded-lg border border-slate-700 bg-slate-800/60 text-xs text-slate-300">
                        已下架设备仅修改台账与配置，重新入柜请使用「重新上架」
                      </div>
                      <Input
                        label="占用 U 高度"
                        type="number"
                        size="sm"
                        min={1}
                        value={uHeight.toString()}
                        onChange={(e) => setUHeight(parseInt(e.target.value) || 1)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                    </>
                  ) : (
                    <>
                      <div className="col-span-2 space-y-1.5">
                        <div className="flex items-end gap-2">
                          <Select
                            disableAnimation
                            label="所属机柜"
                            size="sm"
                            selectedKeys={selectedRackId ? [String(selectedRackId)] : []}
                            onChange={(e) => {
                              const id = Number(e.target.value);
                              if (id) setSelectedRackId(id);
                            }}
                            classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                          >
                            {targetRackOptions.length > 0 ? (
                              targetRackOptions.map((opt) => (
                                <SelectItem key={String(opt.id)} textValue={opt.label}>
                                  {opt.label}
                                </SelectItem>
                              ))
                            ) : (
                              <SelectItem key={String(selectedRackId)} textValue={rackCode}>
                                {rackCode}
                              </SelectItem>
                            )}
                          </Select>
                          {selectedRackId !== editingDevice.rack_id && (
                            <Button
                              size="sm"
                              variant="flat"
                              color="primary"
                              className="h-10 shrink-0 text-xs"
                              onPress={() => {
                                const first = findFreeStartInTarget();
                                if (first !== null) {
                                  setStartU(first);
                                  setError('');
                                } else {
                                  setError(`目标机柜无连续 ${uHeight}U 空闲空间`);
                                }
                              }}
                            >
                              自动找空位
                            </Button>
                          )}
                        </div>
                        {selectedRackId !== editingDevice.rack_id && (
                          <div className="text-[11px] text-amber-300/90 px-1">
                            跨机柜变更将保留现有连线；如需可视化选槽或断开旧连线，请使用「迁移机柜」。
                            {selectedRackConflict && (
                              <span className="text-red-400 ml-1">（{selectedRackConflict}）</span>
                            )}
                          </div>
                        )}
                      </div>

                      <Input
                        label={`起始 U 位 (1 ~ ${effectiveTotalU})`}
                        type="number"
                        size="sm"
                        value={startU.toString()}
                        onChange={(e) => setStartU(parseInt(e.target.value) || 1)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />

                      <Input
                        label="占用 U 高度"
                        type="number"
                        size="sm"
                        value={uHeight.toString()}
                        onChange={(e) => setUHeight(parseInt(e.target.value) || 1)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                    </>
                  )
                ) : (
                  <div className="col-span-2 flex items-center gap-2 px-3 py-2 rounded-lg border border-sky-500/30 bg-sky-500/5 text-xs">
                    <Grid2x2 className="w-4 h-4 text-sky-400" />
                    <span className="text-slate-300">已选安装位置：</span>
                    <span className="font-mono font-semibold text-sky-300">
                      U{startU} ~ U{startU + uHeight - 1}（{uHeight}U）
                    </span>
                  </div>
                )}

                <Input
                  label="设备名称"
                  size="sm"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                  isRequired
                />

                <Input
                  label="主机名"
                  size="sm"
                  value={hostname}
                  onChange={(e) => setHostname(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />

                <Input
                  label="资产编号"
                  size="sm"
                  value={assetTag}
                  onChange={(e) => setAssetTag(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />

                <Input
                  label="序列号"
                  size="sm"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />

                <Input
                  label="使用人"
                  size="sm"
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />

                <Input
                  label="估算 / 额定功耗 (W)"
                  type="number"
                  size="sm"
                  min={0}
                  step="any"
                  placeholder="留空表示未设置"
                  value={estimatedPowerWattsStr}
                  onChange={(e) => setEstimatedPowerWattsStr(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />

                <Select
                  disableAnimation
                  label="功耗展示模式"
                  size="sm"
                  selectedKeys={[powerDisplayMode]}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'auto' || val === 'manual') {
                      setPowerDisplayMode(val);
                    }
                  }}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  <SelectItem key="auto">自动（优先 Redfish）</SelectItem>
                  <SelectItem key="manual">手动覆盖</SelectItem>
                </Select>
              </div>

              <div className="mt-3">
                <span className="text-xs text-slate-400 mb-1.5 flex items-center gap-1.5">
                  <TagIcon className="w-3.5 h-3.5 text-sky-400" />
                  设备标签
                </span>
                {availableTags.length === 0 ? (
                  <div className="text-[11px] text-slate-500">
                    暂无可用标签
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {availableTags.map((t) => {
                      const active = tagIDs.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => toggleTag(t.id)}
                          className="px-2 py-1 rounded text-[11px] font-medium transition-all"
                          style={
                            active
                              ? { background: `${t.color}26`, color: t.color, border: `1px solid ${t.color}` }
                              : { background: 'transparent', color: 'var(--rk-text-muted)', border: '1px solid var(--rk-border-strong)' }
                          }
                        >
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="mt-3">
                <Textarea
                  label="备注"
                  size="sm"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                  rows={2}
                />
              </div>
              </div>
            </Tab>

            <Tab key="network" title={type === 'storage' ? '双控 SP 网络与管理配置' : '网络与带外管理配置'}>
              <div data-tour="device-modal-network" className="space-y-4 mt-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <span className="text-xs font-semibold text-slate-200">
                      {type === 'storage'
                        ? 'SP-1（控制器 1）管理 IP 与终端通道'
                        : '业务 / 管理口 SSH 通道'}
                    </span>
                    <Button
                      size="sm"
                      variant="flat"
                      data-tour="device-modal-verify"
                      className="h-6 text-[11px] bg-slate-800 text-sky-300 px-2.5 min-w-0"
                      isLoading={verifyingTarget === 'ssh'}
                      isDisabled={verifyingTarget !== null && verifyingTarget !== 'ssh'}
                      startContent={verifyingTarget !== 'ssh' ? <PlugZap className="w-3 h-3" /> : undefined}
                      onPress={async () => {
                        setVerifyingTarget('ssh');
                        try {
                          const res = await api.verifyDeviceConnection({
                            target: 'ssh',
                            device_id: editingDevice?.id,
                            ip: mgmtIP.trim(),
                            port: sshPort,
                            protocol: terminalProtocol,
                            user: sshUser.trim(),
                            auth_type: sshAuthType,
                            secret: sshSecret,
                            use_saved_secret: Boolean(editingDevice && !credSecretsLoaded && !sshTouchedRef.current),
                          });
                          setVerifyResults((prev) => ({ ...prev, ssh: res }));
                        } catch (err: any) {
                          setVerifyResults((prev) => ({
                            ...prev,
                            ssh: { ok: false, message: err?.message || '校验请求失败', latency_ms: 0 },
                          }));
                        } finally {
                          setVerifyingTarget(null);
                        }
                      }}
                    >
                      校验连接
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      label={type === 'storage' ? 'SP-1 管理 IP' : '管理口 IP'}
                      size="sm"
                      value={mgmtIP}
                      onChange={(e) => setMgmtIP(e.target.value)}
                      classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                    />
                    <Select
                  disableAnimation
                      label="终端协议"
                      size="sm"
                      selectedKeys={[terminalProtocol]}
                      onChange={(e) => {
                        const v = e.target.value || 'ssh';
                        setTerminalProtocol(v);
                        if (v === 'telnet' && sshPort === 22) setSshPort(23);
                        else if (v === 'ssh' && sshPort === 23) setSshPort(22);
                      }}
                      classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                    >
                      <SelectItem key="ssh">SSH</SelectItem>
                      <SelectItem key="telnet">Telnet</SelectItem>
                    </Select>
                    <Input
                      label={terminalProtocol === 'telnet' ? 'Telnet 端口' : 'SSH 端口'}
                      type="number"
                      size="sm"
                      value={sshPort.toString()}
                      onChange={(e) => setSshPort(parseInt(e.target.value) || (terminalProtocol === 'telnet' ? 23 : 22))}
                      classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                    />
                    <Input
                      label={terminalProtocol === 'telnet' ? '用户名' : 'SSH 用户名'}
                      size="sm"
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                    />
                    <Input
                      label={terminalProtocol === 'telnet' ? '登录密码' : 'SSH 密码 / 私钥'}
                      type={showSshSecret ? 'text' : 'password'}
                      placeholder={
                        editingDevice && !credSecretsLoaded
                          ? '正在加载原密码...'
                          : undefined
                      }
                      size="sm"
                      value={sshSecret}
                      onChange={(e) => {
                        sshTouchedRef.current = true;
                        setSshSecret(e.target.value);
                      }}
                      endContent={
                        <button
                          type="button"
                          onClick={() => setShowSshSecret((v) => !v)}
                          className="text-slate-400 hover:text-slate-200 focus:outline-none p-0.5"
                          aria-label={showSshSecret ? '隐藏密码' : '显示密码'}
                          title={showSshSecret ? '隐藏密码' : '显示原密码'}
                        >
                          {showSshSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      }
                      classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                    />
                  </div>
                  {verifyResults.ssh && (
                    <div
                      className={`mt-2 flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] ${
                        verifyResults.ssh.ok
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                          : 'bg-red-500/10 border-red-500/35 text-red-300'
                      }`}
                    >
                      {verifyResults.ssh.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="flex-1 break-all">{verifyResults.ssh.message}</span>
                      {verifyResults.ssh.latency_ms > 0 && (
                        <span className="font-mono text-[10px] opacity-75 shrink-0">
                          {verifyResults.ssh.latency_ms}ms
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {type === 'storage' && (
                  <div className="pt-4 border-t border-slate-800">
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span className="text-xs font-semibold text-slate-200">
                        SP-2（控制器 2）管理 IP 与终端通道
                      </span>
                      <div className="flex items-center gap-2">
                        <Switch
                          size="sm"
                          isSelected={spBReuseCreds}
                          onValueChange={setSpBReuseCreds}
                        >
                          <span className="text-[11px] text-slate-300">复用 SP-1 账号与密码</span>
                        </Switch>
                        <Button
                          size="sm"
                          variant="flat"
                          className="h-6 text-[11px] bg-slate-800 text-amber-300 px-2.5 min-w-0"
                          isLoading={verifyingTarget === 'sp2'}
                          isDisabled={verifyingTarget !== null && verifyingTarget !== 'sp2'}
                          startContent={verifyingTarget !== 'sp2' ? <PlugZap className="w-3 h-3" /> : undefined}
                          onPress={async () => {
                            setVerifyingTarget('sp2');
                            try {
                              const res = await api.verifyDeviceConnection({
                                target: 'sp2',
                                device_id: editingDevice?.id,
                                ip: spBIP.trim(),
                                port: spBReuseCreds ? sshPort : spBSSHPort,
                                protocol: terminalProtocol,
                                user: (spBReuseCreds ? sshUser : spBSSHUser || sshUser).trim(),
                                auth_type: sshAuthType,
                                secret: spBReuseCreds ? sshSecret : spBSSHSecret || sshSecret,
                                use_saved_secret: Boolean(
                                  editingDevice && !credSecretsLoaded && !spBTouchedRef.current
                                ),
                              });
                              setVerifyResults((prev) => ({ ...prev, sp2: res }));
                            } catch (err: any) {
                              setVerifyResults((prev) => ({
                                ...prev,
                                sp2: { ok: false, message: err?.message || '校验请求失败', latency_ms: 0 },
                              }));
                            } finally {
                              setVerifyingTarget(null);
                            }
                          }}
                        >
                          校验连接
                        </Button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        label="SP-2 管理 IP"
                        size="sm"
                        value={spBIP}
                        onChange={(e) => setSpBIP(e.target.value)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                      {!spBReuseCreds && (
                        <Input
                          label={terminalProtocol === 'telnet' ? 'SP-2 Telnet 端口' : 'SP-2 SSH 端口'}
                          type="number"
                          size="sm"
                          value={spBSSHPort.toString()}
                          onChange={(e) =>
                            setSpBSSHPort(parseInt(e.target.value) || (terminalProtocol === 'telnet' ? 23 : 22))
                          }
                          classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                        />
                      )}
                      {!spBReuseCreds && (
                        <>
                          <Input
                            label="SP-2 用户名"
                            size="sm"
                            value={spBSSHUser}
                            onChange={(e) => setSpBSSHUser(e.target.value)}
                            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                          />
                          <Input
                            label="SP-2 密码 / 私钥"
                            type={showSpBSSHSecret ? 'text' : 'password'}
                            placeholder={
                              editingDevice && !credSecretsLoaded
                                ? '正在加载原密码...'
                                : undefined
                            }
                            size="sm"
                            value={spBSSHSecret}
                            onChange={(e) => {
                              spBTouchedRef.current = true;
                              setSpBSSHSecret(e.target.value);
                            }}
                            endContent={
                              <button
                                type="button"
                                onClick={() => setShowSpBSSHSecret((v) => !v)}
                                className="text-slate-400 hover:text-slate-200 focus:outline-none p-0.5"
                                aria-label={showSpBSSHSecret ? '隐藏密码' : '显示密码'}
                                title={showSpBSSHSecret ? '隐藏密码' : '显示原密码'}
                              >
                                {showSpBSSHSecret ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            }
                            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                          />
                        </>
                      )}
                    </div>
                    {verifyResults.sp2 && (
                      <div
                        className={`mt-2 flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] ${
                          verifyResults.sp2.ok
                            ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                            : 'bg-red-500/10 border-red-500/35 text-red-300'
                        }`}
                      >
                        {verifyResults.sp2.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="flex-1 break-all">{verifyResults.sp2.message}</span>
                        {verifyResults.sp2.latency_ms > 0 && (
                          <span className="font-mono text-[10px] opacity-75 shrink-0">
                            {verifyResults.sp2.latency_ms}ms
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {type !== 'storage' && (
                  <div className="pt-4 border-t border-slate-800">
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span className="text-xs font-semibold text-slate-200">
                        BMC / IPMI 带外管理通道
                      </span>
                      <Button
                        size="sm"
                        variant="flat"
                        className="h-6 text-[11px] bg-slate-800 text-amber-300 px-2.5 min-w-0"
                        isLoading={verifyingTarget === 'bmc'}
                        isDisabled={verifyingTarget !== null && verifyingTarget !== 'bmc'}
                        startContent={verifyingTarget !== 'bmc' ? <PlugZap className="w-3 h-3" /> : undefined}
                        onPress={async () => {
                          setVerifyingTarget('bmc');
                          try {
                            const res = await api.verifyDeviceConnection({
                              target: 'bmc',
                              device_id: editingDevice?.id,
                              ip: bmcIP.trim(),
                              port: bmcPort,
                              protocol: bmcProtocol,
                              user: bmcUser.trim(),
                              secret: bmcPassword,
                              use_saved_secret: Boolean(
                                editingDevice && !credSecretsLoaded && !bmcTouchedRef.current
                              ),
                            });
                            setVerifyResults((prev) => ({ ...prev, bmc: res }));
                          } catch (err: any) {
                            setVerifyResults((prev) => ({
                              ...prev,
                              bmc: { ok: false, message: err?.message || '校验请求失败', latency_ms: 0 },
                            }));
                          } finally {
                            setVerifyingTarget(null);
                          }
                        }}
                      >
                        校验连接
                      </Button>
                    </div>
                    <div className="grid grid-cols-3 gap-3 mb-3">
                      <Input
                        label="BMC / IPMI IP"
                        size="sm"
                        value={bmcIP}
                        onChange={(e) => setBmcIP(e.target.value)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                      <Select
                    disableAnimation
                        label="协议"
                        size="sm"
                        selectedKeys={[bmcProtocol]}
                        onChange={(e) => setBmcProtocol(e.target.value)}
                        classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                      >
                        <SelectItem key="redfish">Redfish (HTTPS)</SelectItem>
                        <SelectItem key="ipmi">IPMI 2.0 (RMCP+)</SelectItem>
                      </Select>
                      <Input
                        label="BMC 端口"
                        type="number"
                        size="sm"
                        value={bmcPort.toString()}
                        onChange={(e) => setBmcPort(parseInt(e.target.value) || 443)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        label="BMC 用户名"
                        size="sm"
                        value={bmcUser}
                        onChange={(e) => setBmcUser(e.target.value)}
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                      <Input
                        label="BMC 密码"
                        type={showBmcPassword ? 'text' : 'password'}
                        placeholder={
                          editingDevice && !credSecretsLoaded
                            ? '正在加载原密码...'
                            : undefined
                        }
                        size="sm"
                        value={bmcPassword}
                        onChange={(e) => {
                          bmcTouchedRef.current = true;
                          setBmcPassword(e.target.value);
                        }}
                        endContent={
                          <button
                            type="button"
                            onClick={() => setShowBmcPassword((v) => !v)}
                            className="text-slate-400 hover:text-slate-200 focus:outline-none p-0.5"
                            aria-label={showBmcPassword ? '隐藏密码' : '显示密码'}
                            title={showBmcPassword ? '隐藏密码' : '显示原密码'}
                          >
                            {showBmcPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        }
                        classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                      />
                    </div>
                    {verifyResults.bmc && (
                      <div
                        className={`mt-2 flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-[11px] ${
                          verifyResults.bmc.ok
                            ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                            : 'bg-red-500/10 border-red-500/35 text-red-300'
                        }`}
                      >
                        {verifyResults.bmc.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="flex-1 break-all">{verifyResults.bmc.message}</span>
                        {verifyResults.bmc.latency_ms > 0 && (
                          <span className="font-mono text-[10px] opacity-75 shrink-0">
                            {verifyResults.bmc.latency_ms}ms
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Tab>
          </Tabs>
        </ModalBody>
        <ModalFooter>
          <Button variant="flat" onPress={onClose} isDisabled={loading}>
            取消
          </Button>
          <Button color="primary" data-tour="device-modal-submit" onPress={handleSubmit} isLoading={loading}>
            {editingDevice ? '保存更改' : '确认添加'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
    {editingDevice && (
      <ConfirmDialog
        isOpen={crossRackConfirmOpen}
        title="确认跨机柜变更"
        message={`确定将设备「${name.trim() || editingDevice.name}」从 ${rackCode} 迁移至 ${
          targetRackOptions.find((o) => o.id === selectedRackId)?.shortLabel || `#${selectedRackId}`
        } U${startU} 并保存修改吗？

设备现有网口连线将随设备一并保留迁移。`}
        confirmLabel="确认迁移并保存"
        confirmColor="primary"
        onConfirm={async () => {
          setCrossRackConfirmOpen(false);
          await performSave();
        }}
        onClose={() => setCrossRackConfirmOpen(false)}
      />
    )}
  </>
  );
}
