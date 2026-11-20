#!/usr/bin/env python3
"""按《MCloud网络规划.xlsx》的交换机端口表导入接线（port_links）。

口径：
- 本端 = 表里的交换机端口（端口名兼容 "port 0" / "port0"）。
- 只导入能精确映射的端口↔端口链路：备注里必须同时有「库内对端设备 IP」和
  「该设备上存在的具体端口名」。
- 无法映射的行（只有 IPMI/管理口、只有 IP、上联说明、聚合/VLAN 备注等）全部丢弃，
  不创建外部端点链路。
- --replace 会先删除所有现有链路再导入；加 --db 可在导入后同步端口 link_status。

用法：
    python3 scripts/import_switch_links.py --xlsx MCloud网络规划.xlsx \\
        --base http://127.0.0.1:8080 --password admin123 --dry-run
    python3 scripts/import_switch_links.py ... --replace --db /home/hml/.rackops-test/rackops.db --yes
"""

import argparse
import json
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from typing import Optional

import import_switch_ports as xlsx

IPRE = xlsx.IPRE
PORTRE = xlsx.PORTRE
COLIDX = xlsx.COLIDX
IP_ALIAS = {"172.20.3.1": "172.30.3.1"}


def col_of(index: int) -> Optional[str]:
    for c, i in COLIDX.items():
        if i == index:
            return c
    return None


def norm(s: str) -> str:
    return re.sub(r"\s+", "", (s or "")).lower()


def cell(row: dict, index: int) -> str:
    c = col_of(index)
    return (row.get(c, "") if c else "").strip()


def parse_rows(path: str):
    """返回 [{sheet, ip, name, peer, note, detail}]"""
    import zipfile

    z = zipfile.ZipFile(path)
    shared = xlsx.load_shared_strings(z)
    names = re.findall(
        r'<sheet[^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"',
        z.read("xl/workbook.xml").decode("utf8"),
    )
    rels = dict(
        (i, t)
        for i, t in re.findall(
            r'Id="(rId\d+)"[^>]*Target="([^"]+)"',
            z.read("xl/_rels/workbook.xml.rels").decode("utf8"),
        )
    )
    out = []
    for sheet_name, rid in names:
        if not re.search(r"sw", sheet_name, re.I):
            continue
        target = rels.get(rid)
        if not target:
            continue
        rows = xlsx.sheet_rows(z, shared, "xl/" + target.lstrip("/").replace("xl/", "", 1))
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
            if not ip_cols:
                continue
            best = min(ip_cols, key=lambda x: abs(x[0] - COLIDX[pc]))
            ip = best[1]
            for r in body:
                name = r.get(pc, "").strip()
                if not PORTRE.match(name):
                    continue
                out.append(
                    {
                        "sheet": sheet_name,
                        "ip": ip,
                        "name": name,
                        "peer": cell(r, COLIDX[pc] + 1),
                        "note": cell(r, COLIDX[pc] + 2),
                        "detail": cell(r, COLIDX[pc] + 3),
                    }
                )
    return out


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
        return {"__error__": e.code, "body": e.read().decode()[:300]}


def extract_ip_list(text: str):
    return [m.group(1) for m in IPRE.finditer(text or "")]


def peer_port_candidates(text: str):
    """从一段说明里提取可能的对端端口名（返回归一化后的候选）"""
    t = text or ""
    cands = []

    # eth-1:2:1 / eth-1-2-1 → eth_1_2_1
    for a, b, c in re.findall(r"eth[-\s]?(\d+)[:\-.](\d+)[:\-.](\d+)", t, re.I):
        cands.append(f"eth_{a}_{b}_{c}")
        cands.append(f"eth-{a}-{b}-{c}")

    # SW19口 → eth-0-19 / port19
    for n in re.findall(r"(?:SW|sw)\s*(\d+)\s*口", t):
        cands += [f"eth-0-{n}", f"port{n}", f"eth{n}"]

    # port 0 → port0
    for n in re.findall(r"(?:port|Port|PORT)\s*(\d+)", t):
        cands.append(f"port{n}")

    # GE1 / eth7 / eth-0-19 / eth-0-7
    for m in re.findall(r"(?:eth|GE|ge)[-\s]?(?:0[-\s]?)?(\d{1,3})(?![A-Za-z0-9])", t):
        cands += [f"eth-0-{m}", f"eth{m}", f"ge{m}"]
    for lit in re.findall(r"(?:eth|GE|ge)-0-\d{1,3}", t, re.I):
        cands.append(lit)

    return [norm(c) for c in cands]


def find_peer_port(peer_port_map, local_port_id, texts):
    """在候选文本里依次找对端设备上存在的端口"""
    for text in texts:
        if not text:
            continue
        # 先看文本里是否直接包含对端完整端口名（如 enp94s0f0 / eth_1_2_1）
        for n, p in peer_port_map.items():
            if len(n) >= 3 and re.search(r"(?<![a-z0-9])" + re.escape(n) + r"(?![a-z0-9])", norm(text)):
                if p["id"] != local_port_id:
                    return p
        for cand in peer_port_candidates(text):
            p = peer_port_map.get(cand)
            if p and p["id"] != local_port_id:
                return p
    return None


def cable_kind(local_port, peer_port=None):
    kinds = {local_port.get("kind"), (peer_port or {}).get("kind")}
    if kinds & {"qsfp", "qsfp28"}:
        return "mpo"
    media = local_port.get("media") or (peer_port or {}).get("media")
    kind = local_port.get("kind")
    if media == "fiber" or kind in {"sfp", "sfp_plus", "sfp28", "lc"}:
        speed = max(local_port.get("speed_mbps") or 0, (peer_port or {}).get("speed_mbps") or 0)
        return "om4" if speed >= 25000 else "om3"
    if kind == "rj45" or media == "copper":
        return "cat6"
    return "other"


def build_intents(rows, devices, ports, log):
    by_ip = {}
    for d in devices:
        for ip in (d.get("mgmt_ip"), d.get("bmc_ip")):
            if ip:
                by_ip.setdefault(ip, []).append(d)
    port_by_dev = {}
    port_by_id = {}
    for p in ports:
        port_by_dev.setdefault(p["device_id"], []).append(p)
        port_by_id[p["id"]] = p
    port_map_by_dev = {
        dev_id: {norm(p["name"]): p for p in ps} for dev_id, ps in port_by_dev.items()
    }

    used = set()
    intents = []
    stats = {"rows": len(rows), "no_local_port": 0, "no_peer": 0, "unmapped": 0,
             "internal": 0, "dup_local": 0, "dup_peer": 0}

    for r in rows:
        local_ip = IP_ALIAS.get(r["ip"], r["ip"])
        dev_cands = by_ip.get(local_ip) or []
        if not dev_cands:
            stats["no_local_port"] += 1
            log(f"[跳过] 找不到交换机 {r['ip']} / {r['name']}")
            continue
        # 选包含该端口名的设备（防止同 IP 多设备）
        local_dev = None
        local_port = None
        for d in dev_cands:
            p = port_map_by_dev.get(d["id"], {}).get(norm(r["name"]))
            if p:
                local_dev, local_port = d, p
                break
        if not local_port:
            stats["no_local_port"] += 1
            log(f"[跳过] {r['ip']} 没有端口 {r['name']}")
            continue
        if local_port["id"] in used:
            stats["dup_local"] += 1
            continue

        peer_texts = [r["peer"], r["detail"], r["note"]]
        combined = " / ".join([x for x in peer_texts if x])
        # 没有对端描述（只有 VLAN/聚合备注）不建链
        if not (r["peer"] or r["detail"]):
            stats["no_peer"] += 1
            continue

        peer_dev = None
        peer_port = None
        peer_ips = [ip for ip in extract_ip_list(" ".join(peer_texts)) if IP_ALIAS.get(ip, ip) not in
                    {local_dev.get("mgmt_ip"), local_dev.get("bmc_ip")}]
        for ip in peer_ips:
            for d in by_ip.get(IP_ALIAS.get(ip, ip), []):
                if d["id"] == local_dev["id"]:
                    continue
                p = find_peer_port(port_map_by_dev.get(d["id"], {}), local_port["id"], [r["detail"], r["peer"], r["note"]])
                if p:
                    peer_dev, peer_port = d, p
                    break
            if peer_port:
                break

        # 无法精确映射到库内端口：直接丢弃，不建外部端点
        if not peer_port:
            stats["unmapped"] += 1
            continue
        if peer_port["id"] in used:
            stats["dup_peer"] += 1
            log(f"[跳过] 对端端口已被占用: {r['ip']}:{r['name']} -> {peer_dev['name']}:{peer_port['name']}")
            continue

        used.add(local_port["id"])
        used.add(peer_port["id"])
        stats["internal"] += 1
        intents.append({
            "sheet": r["sheet"], "local": local_port, "peer": peer_port,
            "note": combined,
            "cable_kind": cable_kind(local_port, peer_port),
            "desc": f"{local_dev['name']}:{local_port['name']} <-> {peer_dev['name']}:{peer_port['name']}",
        })
    return intents, stats


def update_status(db_path, log):
    con = sqlite3.connect(db_path, timeout=10)
    con.execute("PRAGMA busy_timeout=10000")
    try:
        with con:
            con.execute("UPDATE device_ports SET link_status='down' WHERE link_status='up'")
            con.execute(
                "UPDATE device_ports SET link_status='up' WHERE id IN ("
                "SELECT a_port_id FROM port_links UNION SELECT b_port_id FROM port_links WHERE b_port_id IS NOT NULL)"
            )
        counts = con.execute("SELECT link_status, count(*) FROM device_ports GROUP BY link_status").fetchall()
        log("端口状态: " + ", ".join(f"{k}={v}" for k, v in counts))
    finally:
        con.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", default="MCloud网络规划.xlsx")
    ap.add_argument("--base", default="http://127.0.0.1:8080")
    ap.add_argument("--user", default="admin")
    ap.add_argument("--password", default="admin123")
    ap.add_argument("--replace", action="store_true", help="先删除所有现有链路")
    ap.add_argument("--db", default="", help="导入后更新端口 link_status 的 sqlite 路径")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--yes", action="store_true", help="跳过执行确认")
    ap.add_argument("--verbose", action="store_true", help="打印每条导入详情")
    args = ap.parse_args()

    base = args.base.rstrip("/") + "/api/v1"
    tok = api(base, None, "/auth/login", "POST", {"username": args.user, "password": args.password})
    if not tok.get("token"):
        sys.exit(f"登录失败: {tok}")
    token = tok["token"]
    devices = api(base, token, "/devices")
    devices = devices if isinstance(devices, list) else devices.get("devices", [])
    ports = api(base, token, "/ports/all")
    links = api(base, token, "/links")
    if not isinstance(ports, list) or not isinstance(links, list):
        sys.exit("读取端口/链路失败")

    rows = parse_rows(args.xlsx)
    intents, stats = build_intents(rows, devices, ports, print)
    print(f"\nExcel 交换机端口行: {stats['rows']}")
    print(f"可导入（仅端口↔端口）: {len(intents)}")
    print(f"丢弃/跳过: 无本端端口 {stats['no_local_port']}，无对端描述 {stats['no_peer']}，"
          f"无法精确映射 {stats['unmapped']}，本端重复 {stats['dup_local']}，对端重复 {stats['dup_peer']}")
    if args.verbose:
        for it in intents:
            print("  +", it["desc"], "|", it["cable_kind"])

    if args.dry_run:
        for it in intents[:15]:
            print("  [预演]", it["desc"], "|", it["cable_kind"])
        return

    if not args.yes:
        ans = input(f"\n将删除现有 {len(links)} 条链路并导入 {len(intents)} 条，继续？[y/N] ")
        if ans.strip().lower() not in ("y", "yes"):
            return

    if args.replace and links:
        for l in links:
            r = api(base, token, f"/links/{l['id']}", "DELETE")
            if "__error__" in r:
                print(f"[删除失败] link {l['id']}: {r}")

    created = 0
    for it in intents:
        body = {
            "a_port_id": it["local"]["id"],
            "b_port_id": it["peer"]["id"] if it.get("peer") else None,
            "b_external": "",
            "cable_kind": it["cable_kind"],
            "cable_label": "",
            "status": "up",
            "note": it["note"][:300],
        }
        r = api(base, token, "/links", "POST", body)
        if "__error__" in r:
            print(f"[创建失败] {it['desc']}: {r}")
        else:
            created += 1
    print(f"\n已创建链路 {created}/{len(intents)}")

    if args.db:
        update_status(args.db, print)


if __name__ == "__main__":
    main()
