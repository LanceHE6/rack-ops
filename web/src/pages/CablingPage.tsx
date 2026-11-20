import React, { useState, useEffect } from 'react';
import { Button, Chip, Input, Select, SelectItem, Switch } from '@heroui/react';
import { Cable, Download, RefreshCw, ExternalLink } from 'lucide-react';
import { api } from '../api/client';
import { CablingLinkRow } from '../types';

const CABLE_TEXT: Record<string, string> = {
  cat6: 'Cat6',
  cat6a: 'Cat6a',
  om3: 'OM3',
  om4: 'OM4',
  dac: 'DAC',
  mpo: 'MPO',
  other: '其他',
};

const STATUS_TEXT: Record<string, string> = {
  up: '在用',
  reserved: '预留',
  fault: '故障',
};

export function CablingPage() {
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [onlyExternal, setOnlyExternal] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const list = await api.listLinks({
        only_external: onlyExternal,
        status: statusFilter === 'all' ? undefined : statusFilter,
      });
      setLinks(list);
    } catch (err: any) {
      setError(err?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyExternal, statusFilter]);

  const kw = keyword.trim().toLowerCase();
  const filtered = kw
    ? links.filter((l) =>
        [l.a_device_name, l.a_port_name, l.b_device_name, l.b_port_name, l.b_external, l.cable_label]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(kw))
      )
    : links;

  const exportCsv = () => {
    const header = ['本端设备', '本端端口', '本端机柜', '对端设备', '对端端口', '外部端点', '对端机柜', '线缆类型', '线缆标签', '长度(m)', '状态', '备注'];
    const rows = filtered.map((l) => [
      l.a_device_name, l.a_port_name, l.a_rack_code || '',
      l.b_device_name || '', l.b_port_name || '', l.b_external || '', l.b_rack_code || '',
      CABLE_TEXT[l.cable_kind] || l.cable_kind, l.cable_label || '', l.length_m ?? '',
      STATUS_TEXT[l.status] || l.status, l.note || '',
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cabling-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const crossRack = (l: CablingLinkRow) =>
    !!l.b_port_id && (l.a_rack_id !== (l.b_rack_id ?? 0));

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-5 py-2 border-b border-slate-800/60 bg-slate-950/60">
        <Chip size="sm" variant="flat" className="bg-slate-800/80 text-slate-300 h-5 text-[11px]" startContent={<Cable className="w-3 h-3 ml-1 text-sky-400" />}>
          共 {filtered.length} 条链路
        </Chip>
        <Input
          size="sm"
          placeholder="搜索设备 / 端口 / 线缆标签"
          value={keyword}
          onValueChange={setKeyword}
          className="max-w-[16rem]"
          classNames={{ inputWrapper: 'bg-slate-900 border-slate-700' }}
        />
        <Select
                  disableAnimation
          size="sm"
          selectedKeys={[statusFilter]}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="max-w-[8rem]"
          classNames={{ trigger: 'bg-slate-900 border-slate-700' }}
          aria-label="状态筛选"
        >
          <SelectItem key="all">全部状态</SelectItem>
          <SelectItem key="up">在用</SelectItem>
          <SelectItem key="reserved">预留</SelectItem>
          <SelectItem key="fault">故障</SelectItem>
        </Select>
        <Switch size="sm" isSelected={onlyExternal} onValueChange={setOnlyExternal} className="text-[11px]">
          只看外部端点
        </Switch>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="light" startContent={<RefreshCw className="w-3.5 h-3.5" />} onPress={load} isLoading={loading}>
            刷新
          </Button>
          <Button size="sm" color="primary" variant="flat" startContent={<Download className="w-3.5 h-3.5" />} onPress={exportCsv}>
            导出 CSV
          </Button>
        </div>
      </div>

      {error && <div className="px-5 py-2 text-xs text-rose-400">{error}</div>}

      <div className="flex-1 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-slate-950 border-b border-slate-800 text-slate-400">
            <tr>
              <th className="text-left px-3 py-2 font-medium">本端</th>
              <th className="text-left px-3 py-2 font-medium">对端</th>
              <th className="text-left px-3 py-2 font-medium">线缆</th>
              <th className="text-left px-3 py-2 font-medium">状态</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((l) => (
              <tr key={l.id} className="border-b border-slate-800/60 hover:bg-slate-900/50">
                <td className="px-3 py-1.5">
                  <span className="text-slate-200">{l.a_device_name}</span>
                  <span className="text-slate-500 font-mono ml-1.5">{l.a_port_name}</span>
                  {l.a_rack_code && <Chip size="sm" variant="flat" className="ml-1.5 h-4 text-[10px] bg-slate-800 text-slate-400">{l.a_rack_code} 柜</Chip>}
                </td>
                <td className="px-3 py-1.5">
                  {l.b_port_id ? (
                    <>
                      <span className="text-slate-200">{l.b_device_name}</span>
                      <span className="text-slate-500 font-mono ml-1.5">{l.b_port_name}</span>
                      {l.b_rack_code && <Chip size="sm" variant="flat" className="ml-1.5 h-4 text-[10px] bg-slate-800 text-slate-400">{l.b_rack_code} 柜</Chip>}
                      {crossRack(l) && <Chip size="sm" variant="flat" color="warning" className="ml-1.5 h-4 text-[10px]">跨柜</Chip>}
                    </>
                  ) : (
                    <span className="text-amber-300 inline-flex items-center gap-1">
                      <ExternalLink className="w-3 h-3" />
                      {l.b_external || '外部端点'}
                    </span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-slate-400">
                  {CABLE_TEXT[l.cable_kind] || l.cable_kind}
                  {l.cable_label ? ` · ${l.cable_label}` : ''}
                  {l.length_m ? ` · ${l.length_m}m` : ''}
                </td>
                <td className="px-3 py-1.5">
                  <span
                    className={
                      l.status === 'fault'
                        ? 'text-rose-400'
                        : l.status === 'reserved'
                        ? 'text-amber-300'
                        : 'text-emerald-400'
                    }
                  >
                    {STATUS_TEXT[l.status] || l.status}
                  </span>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && !loading && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                  还没有接线记录。到机柜抽屉里选中设备，在「网口」面板点空闲端口即可接线。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
