# RackOps · 机房与机架拓扑管理平台

面向中小型机房（单机房、多机排、标准 42U 机柜）的设备与拓扑管理工具：以机房平面图、3D 全景视角与网络拓扑图呈现设备真实位置与物理连线，按 U 位管理机柜内部设备，并通过带外（Redfish/IPMI）与带内（SSH/Telnet）通道采集硬件状态与端口信息。

前端 React + HeroUI + Three.js，后端 Go + SQLite，前端构建产物内嵌进 Go 二进制，**最终交付为单个静态编译可执行文件，零外部运行依赖，可直接在任意主流 Linux 虚拟机或物理机上运行**。

## 功能特性

**拓扑与视图**

- 2D 机房平面图：按机房真实方位摆放机排与机柜，1 格 = 1 个机柜位，支持滚轮缩放、拖拽平移、一键适配视图。
- 机排视角：机柜卡片按设备真实 U 位标注占用情况，卡片右侧提供竖向设备示意条，悬停显示设备名称、管理 IP、厂商型号、U 位区间、在线状态与温度。
- 3D 机房全景与机柜透视：机柜内部按 U 位堆叠设备并按实物呈现端口与跳线，支持上下俯仰、平移与跟随光标缩放。
- 网络拓扑图与接线管理：支持交换机网口同步与基于 LLDP / MAC 表的物理连线自动发现。
- 搜索定位：按设备名、IP、型号、资产号、序列号、使用人、标签检索；2D 下命中即定位并打开机柜，3D 下直接在机柜正面高亮设备块（不跳转视图）。

**布局编辑（管理员）**

- 编辑模式严格按整格吸附，拖动时显示吸附落点虚线框，可拖动/新增/删除机排与机柜。
- 编辑过程只改本地草稿，工具栏提供撤销、重做、保存修改、放弃修改；只有点击「保存修改」才通过批量接口一次性落库。

**设备管理**

- 新增设备分两步：先选择 U 高度并在机柜条上点选位置（冲突实时标红），再填写资产与网络信息。
- 设备类型优先选择，品牌与型号按类型联动过滤，也可手动输入。
- 机柜 U 位视图中，管理员可按住行首 U 标签上下拖动设备，实时显示目标 U 位并在冲突时拒绝保存。

**状态采集与告警**

- 支持 Redfish、IPMI、Linux SSH、交换机 SSH 四类采集通道，默认每 5 分钟轮询一次，也可在界面中手动触发单台或全局采集与连通性校验。
- 带外遥测支持逐项温度传感器（进风/出风/CPU/内存/电源分组）与物理磁盘型号、容量、介质、健康度；磁盘优先取 BMC 口径。
- 支持服务器基础环境按需探测（架构、操作系统、部署与软件版本）、告警监控与处置、设备总览导出。
- 设备标签体系：全局维护彩色标签，设备可多选打标，机柜 U 位视图与 3D 视图均以徽标展示。
- 支持深色/浅色主题切换（偏好保存在本地），采集结果缓存进数据库，拓扑打开即有数据。

**运维入口**

- 内置 WebSSH / Telnet 终端（xterm.js + WebSocket 后端 PTY）；BMC 采用浏览器直连跳转，点击即在新标签页打开厂商原生管理页面。

**账号与审计**

- JWT 鉴权 + RBAC 细粒度权限控制，预设角色分 `admin`（管理员）、`operator`（运维员）与 `viewer`（只读访客），支持按权限点定制与登录限流。
- IPMI/SSH 密码经 AES-256-GCM 加密存库，密钥由独立密钥文件或环境变量提供。
- 登录、拓扑变更、设备增删改、采集触发、终端连接等操作全部写入审计日志。

## 技术栈

| 层次 | 选型 |
| --- | --- |
| 后端 | Go 1.26+、net/http、modernc.org/sqlite（纯 Go，无 CGO，静态编译） |
| 鉴权 | golang-jwt/jwt v5、bcrypt、RBAC 细粒度权限 |
| 终端 | WebSocket + golang.org/x/crypto/ssh + Telnet + xterm.js |
| 前端 | React 18、TypeScript、HeroUI 2.7、Tailwind CSS 3.4、Three.js 0.173、React Flow |
| 构建 | Vite 6，`//go:embed` 内嵌前端产物 |

## 部署环境与机器规格

### 交付形态

- **不是虚拟机镜像（OVA/QCOW2），也不是复杂安装包**，而是**单个静态编译的 Linux 可执行二进制文件**（已内置前端页面与 SQLite 数据库引擎）。
- **零外部运行依赖**：无需在目标机器上安装 Docker、MySQL/PostgreSQL、Node.js、Python 或 `ipmitool`，直接拷贝二进制到任意 Linux 虚拟机或物理机即可运行，天然适配**内网离线机房**。
- **多机房独立部署**：不同地域/机房（如异地分支机房）可直接各自部署一台轻量虚拟机独立管理，互不干扰；全部数据存放在指定数据目录中，备份与迁移只需打包该目录。

### 部署机器（虚拟机）规格要求

**操作系统与 CPU 架构**

- 操作系统：任意主流 64 位 Linux 发行版（二进制采用 `CGO_ENABLED=0` 静态编译，无 glibc 版本限制），兼容 CentOS 7/8、Rocky Linux / AlmaLinux、Ubuntu 18.04+、Debian 10+、openEuler（欧拉）、Kylin（银河麒麟 V10）、Anolis 等。
- CPU 架构：支持 `x86_64 (amd64)` 与 `ARM64 (aarch64)`，[GitHub Releases](https://github.com/LanceHE6/rack-ops/releases) 同时提供双架构预编译二进制。

**计算与存储规格建议**

| 机房规模 | vCPU | 内存 | 磁盘空间 | 说明 |
| --- | --- | --- | --- | --- |
| 试用 / 小型机房（≤ 100 台设备） | 1 核 | 1 GB | 2 GB | 满足拓扑展示、5 分钟定时采集与日常运维 |
| 常规单机房（100 ~ 500 台设备，推荐） | 2 核 | 2 ~ 4 GB | 10 ~ 20 GB | 预留 SQLite WAL、审计日志与定期备份空间 |
| 中大型机房（500+ 台设备 / 多人并发终端） | 4 核 | 4 GB | 20 GB+ SSD | 支持更高采集频次与多路并发 WebSSH/Telnet |

> 说明：服务端本身非常轻量（空闲内存约 30 ~ 80 MB，采集并发上限为 10 台），**服务端不需要 GPU**；3D 机房全景在运维人员本地浏览器侧通过 WebGL 渲染，使用 Chrome / Edge / Firefox 现代桌面浏览器即可。

**网络与端口要求**

- **部署位置**：建议将虚拟机部署在**可同时访问机房带内管理网与带外 BMC 网**的网段；若管理网与 BMC 网二层/三层隔离，可为虚拟机配置双网卡分别接入管理网与 BMC 网，或打通路由。

| 方向 | 协议与端口 | 用途 | 备注 |
| --- | --- | --- | --- |
| 入方向（浏览器 → RackOps 虚拟机） | `TCP 8080` | Web 管理界面、API、WebSocket（WebSSH/Telnet） | 可通过 `RACKOPS_PORT` 修改；如挂 Nginx 反向代理，需开启 WebSocket 转发（`Upgrade` / `Connection`） |
| 出方向（RackOps 虚拟机 → 目标设备） | `TCP 443`（或自定义 BMC 端口） | Redfish 带外硬件遥测采集 | 获取温度、磁盘、电源、固件、BMC 网口信息 |
| 出方向（RackOps 虚拟机 → 目标设备） | `UDP 623` | IPMI 带外探测 | 仅在设备选用 IPMI 协议时需要 |
| 出方向（RackOps 虚拟机 → 目标设备） | `TCP 22`（或自定义 SSH 端口） | 服务器/交换机/存储 SSH 采集、环境探测、网口同步、LLDP 拓扑发现、WebSSH 终端 | 采集与远程终端核心端口 |
| 出方向（RackOps 虚拟机 → 目标设备） | `TCP 23`（按需） | Telnet 终端接入 | 仅在对接老旧交换机等 Telnet 设备时需要 |

> 说明：界面中的「打开 BMC」按钮会在浏览器新标签页直接打开厂商原生 BMC 管理地址；若运维人员需点击直达 BMC，请保证操作终端浏览器到 BMC 网段可达（即使浏览器不可达 BMC，只要 RackOps 虚拟机可达 BMC，带外硬件状态采集仍可正常工作）。

## 部署指南（使用 Release 二进制，推荐）

### 1. 下载二进制文件

先在目标虚拟机上确认 CPU 架构：

```bash
uname -m
# 输出 x86_64 下载 rackops-linux-amd64
# 输出 aarch64 / arm64 下载 rackops-linux-arm64
```

**方式 A：在线下载（虚拟机可访问 GitHub）**

```bash
# x86_64 (amd64)
curl -fSL https://github.com/LanceHE6/rack-ops/releases/latest/download/rackops-linux-amd64 -o rackops

# ARM64 (aarch64，如鲲鹏/飞腾等信创服务器)
# curl -fSL https://github.com/LanceHE6/rack-ops/releases/latest/download/rackops-linux-arm64 -o rackops

chmod +x rackops
```

**方式 B：离线部署（内网机房无公网，推荐）**

1. 在可联网电脑浏览器中打开 [GitHub Releases](https://github.com/LanceHE6/rack-ops/releases)，下载最新版本的 `rackops-linux-amd64`（或 `rackops-linux-arm64`）以及可选的 `SHA256SUMS.txt`。
2. 通过 `scp` 或堡垒机上传到目标虚拟机：

```bash
scp rackops-linux-amd64 root@<VM_IP>:/tmp/rackops
```

3. 登录目标虚拟机校验（可选）并安装到系统路径：

```bash
# 可选：若一并上传了 SHA256SUMS.txt，可校验文件完整性
# sha256sum -c --ignore-missing SHA256SUMS.txt

sudo install -m 0755 /tmp/rackops /usr/local/bin/rackops
```

### 2. 快速试跑（前台验证）

如果只是先临时体验效果，可直接前台启动：

```bash
/usr/local/bin/rackops
```

程序默认监听 `0.0.0.0:8080`，浏览器访问 `http://<VM_IP>:8080` 即可打开登录页。

- 默认管理员账号：`admin / admin123`（首次登录后请立即修改）。
- 首次启动会自动创建 SQLite 数据库与密钥文件（默认位于 `~/.rackops`），并初始化一批带 `[demo]` 标记的演示机排、机柜与设备（采集器会自动跳过演示设备），便于开箱查看 2D / 3D / 网络拓扑效果。

### 3. 生产部署（使用 systemd 后台托管）

建议在长期运行的运维虚拟机上通过 `systemd` 托管服务，并将数据固定存放在 `/var/lib/rackops`：

```bash
# 1. 创建持久化数据目录
sudo mkdir -p /var/lib/rackops

# 2. 写入 systemd 服务单元
sudo tee /etc/systemd/system/rackops.service > /dev/null <<'EOF'
[Unit]
Description=RackOps Data Center & Rack Management Platform
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/var/lib/rackops
Environment="RACKOPS_PORT=8080"
Environment="RACKOPS_DATA_DIR=/var/lib/rackops"
Environment="RACKOPS_POLL_INTERVAL=300"
ExecStart=/usr/local/bin/rackops
Restart=on-failure
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

# 3. 启动并设置开机自启
sudo systemctl daemon-reload
sudo systemctl enable --now rackops

# 4. 检查服务状态与日志
sudo systemctl status rackops
sudo journalctl -u rackops -f
```

**放行系统防火墙端口**（如开启了系统防火墙，按发行版二选一）：

```bash
# CentOS / Rocky / AlmaLinux / openEuler / 银河麒麟 (firewalld)
sudo firewall-cmd --permanent --add-port=8080/tcp && sudo firewall-cmd --reload

# Ubuntu / Debian (ufw)
sudo ufw allow 8080/tcp
```

### 4. 首次接管新机房操作指引

部署完成并登录后，可按以下四步快速把目标机房管理起来：

1. **修改默认密码与账号**：使用 `admin / admin123` 登录后立即修改管理员密码，并可在「用户管理」中为其他同事创建运维员（`operator`）或只读访客（`viewer`）账号。
2. **搭建真实机房布局**：在 2D 机房平面图点击「编辑布局」，删除自带的演示机排/机柜，按实际机房的机排名称、机柜数量和位置重新排布，完成后点击「保存修改」。
3. **录入设备与验证采集**：点击机柜进入 U 位视图新增服务器、交换机或存储设备，填写管理 IP、BMC IP 及对应凭据，使用「连通性校验」或「一键采集」确认网络与采集通道畅通。
4. **同步端口与发现连线**：在交换机配置 SSH 凭据后，可在「接线管理」中一键同步交换机物理网口，并执行 LLDP / MAC 表自动发现生成物理接线与网络拓扑图。

### 5. 数据备份与版本升级

- **数据备份**：所有持久化状态均位于 `RACKOPS_DATA_DIR`（如 `/var/lib/rackops`），包含 `rackops.db`、`master.key`、`jwt.key`。**备份时必须保留 `master.key`**，否则无法解密已保存的设备凭据。

```bash
sudo systemctl stop rackops
sudo tar -czf /root/rackops-backup-$(date +%F).tar.gz -C /var/lib rackops
sudo systemctl start rackops
```

- **版本升级**：完成上述备份后，用新版本二进制覆盖 `/usr/local/bin/rackops` 并重启服务即可，数据库结构会在启动时自动向前迁移：

```bash
sudo install -m 0755 /tmp/rackops-new /usr/local/bin/rackops
sudo systemctl restart rackops
```

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `RACKOPS_PORT` | HTTP 监听端口（监听 `0.0.0.0:<PORT>`） | `8080` |
| `RACKOPS_DATA_DIR` | 数据目录（存放数据库与密钥文件） | `~/.rackops` |
| `RACKOPS_DB_PATH` | SQLite 文件路径 | `<数据目录>/rackops.db` |
| `RACKOPS_SECRET_KEY` | 凭据加密主密钥（64 位十六进制；未设置则自动生成并写入 `master.key`） | 自动生成 |
| `RACKOPS_JWT_SECRET` | JWT 签名密钥（未设置则自动生成并写入 `jwt.key`） | 自动生成 |
| `RACKOPS_POLL_INTERVAL` | 采集轮询间隔（秒，最小 30） | `300` |
| `RACKOPS_COLLECT` | 设为 `0`/`false`/`off` 时暂停定时自动采集（手动「一键采集」不受影响） | 自动采集开启 |

## 源码构建（开发 / 自定义编译）

构建依赖：Go 1.26+、Node.js 18+。

```bash
# 编译当前平台单二进制（先编译前端，再静态编译 Go）
make build

# 交叉编译 Linux amd64 / arm64 发布产物到 dist/
make release

# 本地运行，默认监听 0.0.0.0:8080
./rackops
```

## 目录结构

```
.
├── main.go                 程序入口，内嵌前端产物与 HTTP 服务
├── internal
│   ├── api/                REST 路由、鉴权与 RBAC 中间件、处理器
│   ├── audit/              审计日志
│   ├── auth/               JWT 签发与校验、登录限流
│   ├── collector/          Redfish / IPMI / SSH 采集、环境探测与 LLDP 拓扑发现
│   ├── config/             配置加载与密钥文件
│   ├── console/            WebSSH / Telnet 终端（PTY over WebSocket）
│   ├── crypto/             bcrypt 与 AES-256-GCM
│   ├── db/                 SQLite 建表、自动迁移、演示数据
│   ├── model/              领域模型与 RBAC 权限定义
│   └── repository/         数据访问层（含 U 位冲突校验、批量布局）
└── web                     前端工程（React + HeroUI + Three.js + React Flow）
```

## 主要接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/auth/login` | 登录获取 JWT |
| GET | `/api/v1/topology/rows` | 机排、机柜与坐标 |
| GET | `/api/v1/topology/rows/{id}` | 机排详情 |
| POST | `/api/v1/topology/layout/apply` | 批量应用布局草稿（新增/删除/移动，单事务） |
| GET | `/api/v1/network-topology` | 网络拓扑图节点与连线 |
| POST | `/api/v1/ports/sync` | 同步设备/交换机物理网口 |
| POST | `/api/v1/links/discover` | 基于 LLDP / MAC 表自动发现物理连线 |
| GET/POST/PUT/DELETE | `/api/v1/devices[/{id}]` | 设备增删改查 |
| GET | `/api/v1/devices/search?q=` | 设备检索 |
| POST | `/api/v1/devices/collect` | 手动触发采集 |
| POST | `/api/v1/devices/verify-connection` | 校验设备 SSH / BMC 连通性 |
| GET | `/api/v1/audit-logs` | 审计日志 |
| GET/POST/PUT/DELETE | `/api/v1/users[/{id}]` | 用户与权限管理 |
| WS | `/api/v1/console/webssh` | WebSSH / Telnet 终端（WebSocket 升级） |

## 数据与安全说明

- 数据库为单文件 SQLite，开启 WAL 与外键约束，可直接备份整个数据目录（或 `rackops.db` + `master.key`）。
- 凭据密文与主密钥分离存放：密钥文件权限默认 `0600`，建议限制为仅服务账号可读，丢失 `master.key` 将无法解密已有凭据。
- 终端与采集通道涉及设备登录凭据，建议仅在受控运维网段内开放服务端口，或前置 HTTPS 反向代理。

## 后续计划

- 多机房统一管理与机柜容量统计报表。
- 采集规则模板化，按厂商/型号下发不同解析策略。
