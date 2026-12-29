import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Checkbox,
  Textarea,
} from '@heroui/react';
import { AlertTriangle, Cable, PackageMinus } from 'lucide-react';
import { CablingLinkRow, Device, UnmountDeviceResult } from '../types';
import { api } from '../api/client';

export interface DeviceUnmountModalProps {
  isOpen: boolean;
  device: Device | null;
  onClose: () => void;
  onSuccess: (result: UnmountDeviceResult) => void;
}

function formatURange(startU: number, uHeight: number): string {
  const h = Math.max(1, uHeight || 1);
  return h > 1 ? `U${startU}~U${startU + h - 1}` : `U${startU}`;
}

export function DeviceUnmountModal({
  isOpen,
  device,
  onClose,
  onSuccess,
}: DeviceUnmountModalProps) {
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [unlinkAll, setUnlinkAll] = useState(true);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const deviceId = device?.id;

  useEffect(() => {
    if (!isOpen || !deviceId) {
      setLinks([]);
      setLoadingLinks(false);
      setError('');
      return;
    }
    let cancelled = false;
    setUnlinkAll(true);
    setNote('');
    setError('');
    setLinks([]);
    setLoadingLinks(true);

    api
      .listLinks({ device_id: deviceId })
      .then((list) => {
        if (!cancelled) {
          setLinks(list || []);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || '加载设备连线信息失败');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingLinks(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, deviceId]);

  const totalLinkCount = links.length;
  const activeLinkCount = useMemo(
    () => links.filter((l) => l.status !== 'fault').length,
    [links]
  );

  const locationText = useMemo(() => {
    if (!device) return '—';
    const parts: string[] = [];
    if (device.row_name) parts.push(device.row_name);
    if (device.rack_code) {
      parts.push(device.rack_code);
    } else if (device.rack_id) {
      parts.push(`机柜#${device.rack_id}`);
    }
    if (device.start_u > 0) {
      parts.push(formatURange(device.start_u, device.u_height));
    }
    return parts.length > 0 ? parts.join(' / ') : '—';
  }, [device]);

  const handleConfirm = async () => {
    if (!device) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await api.unmountDevice(device.id, {
        note: note.trim(),
        unlink_all: unlinkAll,
      });
      onSuccess(res.result);
      onClose();
    } catch (err: any) {
      setError(err?.message || '设备下架失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (!device) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="md"
      classNames={{
        base: 'bg-slate-900 border border-slate-700 text-slate-100',
        header: 'border-b border-slate-800',
        footer: 'border-t border-slate-800',
      }}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2">
          <PackageMinus className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="text-base font-bold text-slate-100">设备下架</span>
        </ModalHeader>

        <ModalBody className="py-4 space-y-4">
          {error && (
            <div className="px-3 py-2 text-xs rounded-lg bg-red-500/10 border border-red-500/35 text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-slate-400 shrink-0">设备名称</span>
              <span className="font-semibold text-slate-100 text-right truncate">
                {device.name}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-slate-400 shrink-0">当前位置</span>
              <span className="font-mono text-xs text-sky-400 text-right">
                {locationText}
              </span>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <Cable className="w-3.5 h-3.5 text-sky-400" />
                <span>连线状态</span>
              </span>
              <span
                className={
                  loadingLinks
                    ? 'text-slate-400'
                    : activeLinkCount > 0
                    ? 'text-amber-300 font-medium'
                    : 'text-slate-400'
                }
              >
                {loadingLinks
                  ? '正在检查连线...'
                  : activeLinkCount > 0
                  ? `当前存在 ${activeLinkCount} 条在用连线`
                  : totalLinkCount > 0
                  ? `当前无在用连线（另有 ${totalLinkCount} 条故障连线）`
                  : '当前无在用连线'}
              </span>
            </div>

            <Checkbox
              size="sm"
              color="warning"
              isSelected={unlinkAll}
              isDisabled={loadingLinks || totalLinkCount === 0}
              onValueChange={setUnlinkAll}
              classNames={{ label: 'text-xs text-slate-200' }}
            >
              同时断开该设备的全部连线
            </Checkbox>
          </div>

          <div className="pt-3 border-t border-slate-800">
            <Textarea
              label="下架备注"
              size="sm"
              placeholder="例如：返修、退库、利旧"
              value={note}
              onValueChange={setNote}
              minRows={2}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>
        </ModalBody>

        <ModalFooter>
          <Button variant="flat" size="sm" onPress={onClose} isDisabled={submitting}>
            取消
          </Button>
          <Button
            color="warning"
            size="sm"
            isLoading={submitting}
            isDisabled={loadingLinks}
            onPress={handleConfirm}
          >
            确认下架
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
