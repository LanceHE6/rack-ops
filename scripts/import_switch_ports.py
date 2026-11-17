#!/usr/bin/env python3
"""把《MCloud网络规划.xlsx》里的交换机端口表导入 RackOps。

用法：
    python3 scripts/import_switch_ports.py --xlsx MCloud网络规划.xlsx \
        --base http://127.0.0.1:20001 --user admin --password admin123 [--dry-run]

做三件事：
1. 解析每个“交换机端口”工作表：端口名列（eth-0-N / port N）+ 备注列，端口列按最近的
   管理 IP 归属到对应交换机（一张表里可能并排两台交换机）。
2. 按型号推断每段端口的类型（GE 电口 / 10GE / 25GE / 100GE / 16G FC），调用
   POST /api/v1/devices/{id}/ports 建端口；设备按管理 IP 精确匹配。
3. 表格里填了备注的端口，用 PUT /api/v1/ports/{id} 写备注并把 link_status 置为 up
   （3D 里显示已插线的绿灯）。

已存在端口的交换机默认跳过，加 --force 才会重复导入。
"""

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
IPRE = re.compile(r"(172\.\d+\.\d+\.\d+)")
PORTRE = re.compile(r"^(eth-0-\d+|port ?\d+)$", re.I)
COLIDX = {c: i for i, c in enumerate("ABCDEFGHIJKLMN", start=1)}

# 端口规格：型号里没写清楚的按机架常见配置补全（IP -> [(起序号, 数量, kind, 速率, 介质)])
SPECS = {
    "172.20.1.1": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.2": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.3": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.4": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.27": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.29": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp_plus", 10000, "fiber")],
    "172.20.1.21": [(1, 32, "sfp_plus", 10000, "fiber")],
    "172.20.1.5": [(1, 24, "rj45", 1000, "copper"), (25, 16, "sfp28", 25000, "fiber")],
    "172.20.1.6": [
        (1, 16, "rj45", 1000, "copper"),
        (17, 8, "sfp_plus", 10000, "fiber"),
        (25, 8, "sfp28", 25000, "fiber"),
        (33, 2, "qsfp", 40000, "fiber"),
    ],
    "172.20.1.22": [(1, 24, "sfp_plus", 10000, "fiber")],
    "172.20.1.23": [(1, 48, "sfp28", 25000, "fiber"), (49, 6, "qsfp28", 100000, "fiber")],
    "172.20.3.191": [(1, 48, "sfp28", 25000, "fiber"), (49, 6, "qsfp28", 100000, "fiber")],
    "172.20.2.129": [(0, 24, "lc", 16000, "fiber", "port ")],
    "172.20.3.1": [(0, 24, "lc", 16000, "fiber", "port ")],
}


def load_shared_strings(z):
    try:
        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
    except KeyError:
        return []
    out = []
    for si in root.findall("m:si", NS):
        out.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    return out


def sheet_rows(z, shared, path):
    root = ET.fromstring(z.read(path))
    rows = []
    for r in root.iter("{%s}row" % NS["m"]):
        cells = {}
        for c in r.findall("m:c", NS):
            ref = c.get("r") or ""
            m = re.match(r"[A-Z]+", ref or "")
            if not m:
                continue
            col = m.group(0)
            t = c.get("t")
            v = c.find("m:v", NS)
            isv = c.find("m:is", NS)
            if t == "s" and v is not None:
                val = shared[int(v.text or 0)]
            elif isv is not None:
                val = "".join(x.text or "" for x in isv.iter("{%s}t" % NS["m"]))
            else:
                val = v.text if v is not None else ""
            val = (val or "").strip()
            if val:
                cells[col] = val
        rows.append(cells)
    return rows


def parse_workbook(path):
    """返回 {ip: {"sheet": 名字, "ports": [{"name","remark"}]}}"""
    z = zipfile.ZipFile(path)
    shared = load_shared_strings(z)
    names = re.findall(r'<sheet[^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"', z.read("xl/workbook.xml").decode("utf8"))
    rels = dict(
        (i, t) for i, t in re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', z.read("xl/_rels/workbook.xml.rels").decode("utf8"))
    )
    result = {}
    for sheet_name, rid in names:
        if not re.search(r"(sw|SW)", sheet_name):
            continue
        target = rels.get(rid)
        if not target:
            continue
        rows = sheet_rows(z, shared, "xl/" + target.lstrip("/").replace("xl/", "", 1))
        header = None
        for i, r in enumerate(rows):
            if any("管理口" in v for v in r.values()):
                header = i
                break
        if header is None:
            continue
        hdr = rows[header]
        ip_cols = [(COLIDX[c], IPRE.search(v).group(1)) for c, v in hdr.items() if IPRE.search(v)]
        body = rows[header + 1:]
        port_cols = []
        for col in sorted(COLIDX, key=lambda k: COLIDX[k]):
            vals = [r.get(col, "") for r in body if r.get(col, "")]
            if vals and sum(1 for v in vals if PORTRE.match(v)) >= 3:
                port_cols.append(col)
        for pc in port_cols:
            best = None
            for ic, ip in ip_cols:
                d = abs(ic - COLIDX[pc])
                if best is None or d < abs(best[0] - COLIDX[pc]):
                    best = (ic, ip)
            if not best:
                continue
            ip = best[1]
            entry = result.setdefault(ip, {"sheet": sheet_name, "ports": []})
            for r in body:
                name = r.get(pc, "")
                if not PORTRE.match(name):
                    continue
                remark = ""
                for k in range(COLIDX[pc] + 1, COLIDX[pc] + 4):
                    col = [c for c, v in COLIDX.items() if v == k]
                    if not col:
                        continue
                    val = r.get(col[0], "")
                    if val and not IPRE.match(val) and not PORTRE.match(val):
                        remark = val
                        break
                entry["ports"].append({"name": name.strip(), "remark": remark})
    return result


def api(base, token, path, method="GET", body=None):
    req = urllib.request.Request(
        base + path,
        method=method,
        data=json.dumps(body).encode() if body else None,
        headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return {"__error__": e.code, "body": e.read().decode()[:200]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", required=True)
    ap.add_argument("--base", default="http://127.0.0.1:20001")
    ap.add_argument("--user", default="admin")
    ap.add_argument("--password", required=True)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true", help="设备已有端口时也导入")
    args = ap.parse_args()

    base = args.base.rstrip("/") + "/api/v1"
    token = api(base, None, "/auth/login", "POST", {"username": args.user, "password": args.password}).get("token")
    if not token:
        sys.exit("登录失败")

    devices = api(base, token, "/devices")
    devices = devices if isinstance(devices, list) else devices.get("devices", [])
    by_ip = {d.get("mgmt_ip"): d for d in devices if d.get("mgmt_ip")}
    # 表里个别 IP 与库里登记的不一致（历史录入差异），按别名兜底匹配
    IP_ALIAS = {"172.20.3.1": "172.30.3.1"}

    parsed = parse_workbook(args.xlsx)
    total_created = total_links = 0
    for ip, info in sorted(parsed.items()):
        dev = by_ip.get(ip) or by_ip.get(IP_ALIAS.get(ip, ""))
        if not dev:
            print(f"[跳过] 库里没有管理 IP 为 {ip} 的设备（表：{info['sheet']}）")
            continue
        spec = SPECS.get(ip)
        if not spec:
            print(f"[跳过] 没有 {ip} 的端口规格，请先在 SPECS 里补上")
            continue
        existing = api(base, token, f"/devices/{dev['id']}/ports")
        existing = existing if isinstance(existing, list) else []
        if existing and not args.force:
            print(f"[跳过] {ip} 已有 {len(existing)} 个端口（{dev['name']}）")
            continue
        if args.dry_run:
            print(f"[预演] {ip} {dev['name']} 将建 {sum(x[1] for x in spec)} 个端口")
            continue
        for block in spec:
            seq, count, kind, speed, media = block[:5]
            prefix = block[5] if len(block) > 5 else "eth-0-"
            res = api(
                base,
                token,
                f"/devices/{dev['id']}/ports",
                "POST",
                {
                    "card": {
                        "name": prefix,
                        "naming": "plain",
                        "seq_start": seq,
                        "count": count,
                        "kind": kind,
                        "speed_mbps": speed,
                        "media": media,
                        "note": "",
                    }
                },
            )
            if "__error__" in res:
                print(f"[失败] {ip} {prefix}{seq}+{count}: {res}")
        total_created += sum(x[1] for x in spec)

        # 备注 + 已插线状态
        ports = api(base, token, f"/devices/{dev['id']}/ports")
        ports = ports if isinstance(ports, list) else []
        byname = {p.get("name"): p for p in ports}
        for pt in info["ports"]:
            p = byname.get(pt["name"])
            rmk = (pt.get("remark") or "").strip()
            if not p or not rmk:
                continue
            upd = api(
                base,
                token,
                f"/ports/{p['id']}",
                "PUT",
                {
                    "name": p["name"],
                    "kind": p["kind"],
                    "speed_mbps": p["speed_mbps"],
                    "media": p["media"],
                    "seq": p["seq"],
                    "note": rmk[:120],
                    "link_status": "up",
                },
            )
            if "__error__" not in upd:
                total_links += 1
        print(f"[完成] {ip} {dev['name']}：建 {sum(x[1] for x in spec)} 个端口，标注已插线 {len(info['ports'])} 条")

    print(f"\n合计：新建端口 {total_created}，标注备注/已插线 {total_links}")


if __name__ == "__main__":
    main()
