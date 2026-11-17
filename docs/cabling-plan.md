# 网口与接线管理 · 设计方案

> 目标：设备能定义网口类型与数量；能看到哪些端口被占用；能看到端口连到了哪里；3D 里能按关注对象画出跳线。

## 1. 已确认的决策

| 决策点 | 结论 |
| --- | --- |
| 连线粒度 | 端口 ↔ 端口精确对应（本端设备+端口名 ↔ 对端设备+端口名），附带线缆类型/标签/长度 |
| 端口来源 | 采集为主（Redfish 读真实网卡端口自动生成），模板兜底 |
| 对端范围 | 库内设备端口优先，允许切成「外部端点」（只填名称/位置，不占库内端口） |
| 3D 跳线 | 按关注对象渲染（选中设备/机柜时画其相关跳线），另有「全部显示」开关 |

## 2. 数据模型

### device_ports（端口）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | INTEGER PK | |
| device_id | INTEGER FK | 所属设备 |
| name | TEXT | 端口标签，如 `GE1` / `eth0` / `NIC1-P1` |
| kind | TEXT | `rj45` / `sfp` / `sfp_plus` / `sfp28` / `qsfp` / `lc` / `unknown` |
| speed_mbps | INTEGER | 1000 / 10000 / 25000 / 100000 |
| media | TEXT | `copper` / `fiber` |
| seq | INTEGER | 前面板从左到右的顺序位，决定 3D 端口位置 |
| source | TEXT | `redfish` / `template` / `manual` |
| mac | TEXT NULL | 采集到的 MAC |
| adapter | TEXT NULL | 网卡型号，如 `Mellanox CX-4` |
| link_status | TEXT NULL | `up` / `down` / `unknown`（采集） |
| note | TEXT | 备注 |
| created_at / updated_at | TEXT | |

约束：`UNIQUE(device_id, name)`。

### port_links（链路）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | INTEGER PK | |
| a_port_id | INTEGER FK | 本端端口 |
| b_port_id | INTEGER FK NULL | 对端端口（库内） |
| b_external | TEXT NULL | 对端外部端点描述（如 `核心交换机A-GE1`） |
| cable_kind | TEXT | `cat6` / `cat6a` / `om3` / `om4` / `dac` / `mpo` / `other` |
| cable_label | TEXT NULL | 贴纸号 |
| length_m | REAL NULL | 长度（米） |
| status | TEXT | `up`（在用）/ `reserved`（预留）/ `fault`（故障） |
| note | TEXT | |

约束：
- `b_port_id` 与 `b_external` 二选一，至少一个。
- 端口占用唯一：`UNIQUE` 分别加在 `a_port_id` 与 `b_port_id`（后者 `WHERE b_port_id IS NOT NULL`），`status='fault'` 的链路视为已断、不占端口（用 partial index 表达）。
- 自环/自己连自己禁止。

### device_port_templates（端口模板，兜底）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | INTEGER PK | |
| device_type | TEXT | `server` / `switch` / `storage` / `other` |
| name_pattern | TEXT | `GE{n}` / `eth{n}` |
| kind / speed_mbps / media | | 同端口表 |
| qty | INTEGER | 数量 |
| seq_start | INTEGER | 起始序号 |

预置：服务器 `2×1G(rj45)` + `2×10G(sfp_plus)`；交换机 `24×1G(rj45)` + `4×10G(sfp_plus)`；存储 `4×25G(sfp28)`。

## 3. 采集（Redfish / SSH 双通道）

### 实测结论（浪潮 M5 类设备）

对一台浪潮服务器的 BMC 做只读探测（仅 GET）：`RedfishVersion=1.0.2`，service root 正常返回，但 `/Systems`、`/Chassis`、`/Managers` 及 `/Systems/1/NetworkAdapters` 均返回 500 且响应体是 BMC Web 的 HTML 错误页——该机型的 Redfish 实现不完整，无法用于网卡发现。因此采集改为**双通道**：Redfish 优先，失败则回退 OS 视图。

### Redfish 通道

- `GET /redfish/v1/Systems/1/NetworkAdapters`（含各 Adapter 的 `Ports` 列表），失败回退 `/Chassis/1/NetworkAdapters`。
- 提取：网卡型号、每端口标签（`PhysicalPortNumber`/`Name`）、当前速率、介质类型、链路状态、MAC。
- 写库：按 `(device_id, name)` upsert，`source='redfish'`；不删手工端口；模板生成的同名端口被采集命中时标记为已核实。
- 容错：网卡探测失败只记 `last_error` 片段，不影响 CPU/内存/磁盘等既有遥测。

### SSH/OS 通道（主力）

- 只读命令：遍历 `/sys/class/net/*`，读取 `address`(MAC)、`operstate`、`speed`、`device/driver`。
- 只保留物理网口：`/sys/class/net/<if>/device/driver` 存在才算真实 NIC，据此过滤 bond / bridge / docker / veth / 覆盖网络等逻辑口；名字含 `.` 的 VLAN 子接口同样跳过。
- 端口名直接用 OS 名（如 `enp59s0f0np0`、存储设备的 `eth_1_0_7`），速率按 1G/10G/25G/40G+ 映射类型，介质按驱动（ixgbe/mlx5/i40e/bnxt…）与速率推断。
- 与已有 SSH 采集复用同一条连接（`collectSSH` 回调内读取），不额外建立会话。
- 采集结果 upsert 到 `device_ports`（`source=ssh/redfish`）；采集成功时清理该设备无链路的模板端口，以及本次未返回且无链路的旧采集端口。

## 4. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/devices/{id}/ports` | 端口列表 + 每个端口的链路与对端（设备名/机柜/端口/线缆） |
| POST | `/api/v1/devices/{id}/ports` | 按模板批量生成 / 单条新增 |
| PUT | `/api/v1/ports/{id}` | 改名、类型、速率、备注 |
| DELETE | `/api/v1/ports/{id}` | 有在用链路时拒绝 |
| POST | `/api/v1/links` | 建链（本端 + 对端端口或外部端点 + 线缆信息） |
| PUT | `/api/v1/links/{id}` | 改线缆信息 / 换端口 / 改状态 |
| DELETE | `/api/v1/links/{id}` | 断链 |
| GET | `/api/v1/links` | 过滤：机排/机柜/设备/未接线/仅交换机/仅外部端点 |
| GET | `/api/v1/links/export.csv` | 接线清单导出 |

写操作全部进审计日志；`viewer` 只读，`admin` 可写。

## 5. 前端

### 机柜抽屉 · 新增「网口」页签
- 按设备分组，端口用小格子铺开（已用=亮、未用=暗、预留=虚框、故障=红）。
- 点端口：右栏显示对端（设备 + 机柜 + 端口 + 线缆标签/类型/长度），可改、可断。
- 「接线」按钮进入选择器：`库内设备端口` / `外部端点` 两个页签；库内路径 = 搜索设备 → 只列空闲端口 → 填线缆信息 → 保存后两端同时标占用。

### 设备卡片
- 2D 机柜视图与抽屉设备行显示 `12/24 口` 小计，点击直达网口页签。

### 全局「接线清单」页
- 表格：本端设备/端口 ↔ 对端设备/端口、线缆、状态、所在机柜。
- 过滤与导出 CSV；另设「未接线端口」「跨柜链路」快捷视图。

### 3D 跳线（已实现）
- 端口 3D 坐标：`seq` 映射到设备面板横向均分位置，Y 由设备 U 位决定，Z 贴面板前沿。
- 曲线：二次贝塞尔，两端水平外伸 + 中段下垂，避免穿柜体。
- 渲染策略：默认只画关注对象（选中设备 / 所在机柜 / 搜索命中设备）相关的跳线；「全部显示」开关可强制全画，超过阈值（建议 300 条）给出提示并只画当前视野内的。
- 颜色：按线缆介质区分（铜=青、光纤=黄、DAC=紫），故障链路红色。

## 6. 分期

| 阶段 | 内容 | 产出 |
| --- | --- | --- |
| P0 | 建表 + 迁移 + 端口/链路 CRUD + 模板预置 + 审计 | 接口可用，可建端口与连线 |
| P1 | Redfish 网卡采集与端口 upsert | 服务器端口自动出现 |
| P2 | 抽屉网口页签 + 接线选择器 + 设备卡片小计 + 接线清单页/CSV | 全流程可视化录入 |
| P3 | 3D 跳线曲线（关注对象渲染 + 全显开关）+ 交换机端口矩阵视图 | 可视化闭环 |

## 7. 默认口径（如无异议按此实现）

- 端口命名：模板按 `GE{n}`/`eth{n}` 生成；采集到真实标签优先覆盖。
- 只有一端在库内（外部端点）的链路，只计本端端口占用。
- `reserved` 占用端口但不画跳线；`fault` 不占端口，保留历史。
- 线缆字段必填项仅 `cable_kind` 与 `status`，标签/长度可后补。
- 交换机端口矩阵：24 口一屏，一屏内直接点格子连线。

## 8. 待确认

1. 推进顺序：先 P0+P1+P2 让你验证录入体验，还是四期一次做完？
2. 需要一台有 BMC 凭据的服务器，我实际 GET 一次 `NetworkAdapters` 验证字段（只读，不触发登录锁定风险的话）；若无凭据，就按通用 Redfish 结构实现，用 mock 校验解析。

### P3 改版：按网卡建模端口 + 端口直连（取代柜顶桥架方案）

- 数据：`GET /api/v1/ports/all` 返回全部端口 + 设备（类型/起始 U/高度）+ 机柜（id/总 U），3D 视图据此建模端口。
- 端口布局：按**网卡 + 端口类型**分组（网卡规则 `enp94s0f3→enp94s0`、`eth_1_0_7→eth_1_0`、`NIC1f0→NIC1`、`GE1→GE`），所有网卡横向一字排开；组内端口按 seq 从左到右紧排（间距 = 口宽 1.12 倍），列数超出 19 寸面板宽度时让最宽的一组折行，1~2U 设备竖向最多两行（4U 及以上放宽到四行）。
- 端口模型：按真实尺寸建模（RJ45 约 13×9mm、SFP 笼约 14×7.5mm、QSFP 约 18×8.6mm、LC 约 10×7mm），整体放大 1.2 倍以便辨识；RJ45 是塑料壳 + 金属屏蔽框 + 防呆凹槽 + 暗色内腔，SFP 系是金属笼 + 内腔 + 卡扣横杆，已插线的光口会露出带拉手环的金属模块，LC 为双芯双孔。
- 端口位置：`z = rackD/2 - devD - 0.05`（devD 按设备类型取 0.45/0.72/0.8/0.6），确保端口贴在设备真实后表面而不是机柜后壁。
- 跳线：端口 → 沿网口轴线直出 2.5cm（带插头小方块）→ 中段按跨距自然下垂（最多 32cm）→ 对端插头 → 端口；不借助桥架、理线夹等附加结构。
- 交互：端口可悬停（显示设备名/端口名/类型/速率/电口光口/是否已连线），跳线悬停加亮并显示两端设备端口与线缆标签。
