import { useState, useEffect, useCallback, useRef } from 'react';
import { Button, Tooltip } from '@heroui/react';
import { Cpu, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { DeviceEnvironment } from '../types';

interface Props {
  deviceId: number;
  onProbed?: (env: DeviceEnvironment) => void;
}

const NA = 'N/A';

const EMPTY_ENV = (deviceId: number): DeviceEnvironment => ({
  device_id: deviceId,
  architecture: NA,
  os_version: NA,
  deployer_version: NA,
  mcloud_version: NA,
  mdbs_version: NA,
});

function displayValue(v?: string | null): string {
  const s = (v || '').trim();
  return s || NA;
}

function formatMDBSVersion(v?: string | null): string {
  const s = displayValue(v);
  if (s === NA) return NA;
  if (/^mdbs_/i.test(s)) return s;
  if (s.startsWith('V')) return `MDBS_${s}`;
  if (s.startsWith('v')) return `MDBS_V${s.slice(1)}`;
  return `MDBS_V${s}`;
}

/** 服务器环境信息板块：异步按需探测架构、系统版本、Deployer、MCloud 与 MDBS 版本 */
export function EnvironmentInfoPanel({ deviceId, onProbed }: Props) {
  const [env, setEnv] = useState<DeviceEnvironment | null>(null);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const onProbedRef = useRef(onProbed);
  onProbedRef.current = onProbed;

  const load = useCallback(async (id: number) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoading(true);
    try {
      const data = await api.getDeviceEnvironment(id, ctrl.signal);
      if (!ctrl.signal.aborted) {
        const normalized: DeviceEnvironment = {
          device_id: data.device_id ?? id,
          architecture: displayValue(data.architecture),
          os_version: displayValue(data.os_version),
          deployer_version: displayValue(data.deployer_version),
          mcloud_version: displayValue(data.mcloud_version),
          mdbs_version: formatMDBSVersion(data.mdbs_version),
          probe_note: data.probe_note || '',
          probed_at: data.probed_at,
        };
        setEnv(normalized);
        onProbedRef.current?.(normalized);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || ctrl.signal.aborted) {
        return;
      }
      // 探测异常或超时时统一降级为 N/A，不阻塞或报错
      setEnv(EMPTY_ENV(id));
    } finally {
      if (!ctrl.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setEnv(null);
    load(deviceId);
    return () => {
      abortRef.current?.abort();
    };
  }, [deviceId, load]);

  const items: { label: string; value: string; fullWidth?: boolean }[] = [
    { label: '系统版本', value: env ? displayValue(env.os_version) : '', fullWidth: true },
    { label: '服务器架构', value: env ? displayValue(env.architecture) : '' },
    { label: 'Deployer 版本', value: env ? displayValue(env.deployer_version) : '' },
    { label: 'MCloud 版本', value: env ? displayValue(env.mcloud_version) : '' },
    { label: 'MDBS 版本', value: env ? formatMDBSVersion(env.mdbs_version) : '' },
  ];

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Cpu className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-xs font-medium text-slate-200">环境信息</span>
          {loading && <span className="text-[10px] text-slate-500">探测中…</span>}
          {!loading && env?.probe_note && (
            <span className="text-[10px] text-amber-400/90 truncate max-w-[170px]" title={env.probe_note}>
              {env.probe_note}
            </span>
          )}
        </div>
        <Tooltip content="重新探测服务器架构与基础软件版本">
          <Button
            size="sm"
            variant="light"
            className="h-6 text-[11px] text-sky-400 px-2 min-w-0"
            isLoading={loading}
            startContent={!loading ? <RefreshCw className="w-3 h-3" /> : undefined}
            onPress={() => load(deviceId)}
          >
            刷新
          </Button>
        </Tooltip>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {items.map((item) => {
          const text = loading && !env ? '…' : item.value || NA;
          const isNA = text === NA || text === '…';
          return (
            <div
              key={item.label}
              className={`p-2 rounded bg-slate-900 border border-slate-800 ${
                item.fullWidth ? 'col-span-2' : ''
              }`}
            >
              <span className="text-[10px] text-slate-500 block">{item.label}</span>
              <span
                className={`font-mono text-xs truncate block mt-0.5 ${
                  isNA ? 'text-slate-500' : 'text-slate-200'
                }`}
                title={text}
              >
                {text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
