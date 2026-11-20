# 开发进度 · 2026-11-17

## 今日完成

### 1. 3D 端口 / 跳线建模重做
- 新增 `web/src/three/ports.ts`：端口尺寸、RJ45/SFP/QSFP/LC 笼体、暗腔、金手指、防呆槽、光模块/拉手环、接头几何等统一建模。
- `web/src/components/Room3DView.tsx`：
  - 端口开口、金手指、卡扣、模块都建在朝外一侧；设备是实心盒体，端口采用 2.2mm 浅腔外露方案，内部细节可见。
  - 所有光口统一为单孔金属笼；LC 双孔 / MPO 窗口只画在**光模块正面**。
  - 光模块显示条件改为 `链路 up 或已登记跳线`，有跳线但采集状态 unknown 的端口也会装模块。
  - 跳线接头按端口/线缆类型建模（RJ45、SFP-DAC、QSFP-DAC、LC 双芯、MPO），接头严格沿端口轴线插入，线身从护套末端起弧。
  - 悬停/选中不再缩放设备组，避免跳线锚点与端口脱开。
  - 线缆颜色：RJ45/铜缆 `#9ca3af` 灰，光纤（含 MPO）`#86efac` 浅绿，DAC 琥珀；图例同步。
  - 修复 `Raycaster` 不跳过不可见父对象的问题：只看某一排时，隐藏排的机柜/设备/端口不再可点。
- `web/src/three/hardware.ts`：
  - 有网卡的服务器，背面端口在观察者右侧，左侧补 2 个电源模块、风扇格栅、管理/串口小接口；坐标重新排布，互不重叠。

### 2. 3D 交互
- 左键单击设备：进入设备详情（`RackDetailDrawer`，定位到该设备）。
- 右键单击设备：只显示该设备的跳线；右键拖动仍为平移（移动 >6px 不触发）。
- 左键点击机柜：进入机柜视图，并收起右键跳线。
- 默认 3D 场景不画任何跳线；“全部跳线”开关仍可强制全画。
- 已通过无头浏览器验证：默认 `cables=0`；右键设备 `cables>0`；左键设备详情打开且 `cables=0`。

### 3. 其它 UI
- 交换机图标由 `Network`（小尺寸像剪刀）统一换成 `EthernetPort`（RJ45 网口造型）：
  `RowView.tsx`、`FloorPlan2D.tsx`、`RackDetailDrawer.tsx`。
- Vite 开发服务监听 `0.0.0.0:3000`（`web/vite.config.ts`），可从其它机器访问 `http://172.20.2.202:3000/`。

### 4. 采集开关与数据清理
- 新增 `RACKOPS_COLLECT` 环境变量（`internal/config/config.go`、`main.go`、`README.md`）：
  - `RACKOPS_COLLECT=0/false/off` 暂停定时自动采集；手动「一键采集」仍可用。
  - 原因：采集器每 5 分钟会把端口 `link_status` 写回 `up`，无法保持手工清理结果。
- 按用户口径清理了 **366 个“up 但链路表无登记”的端口**：`link_status` 改为 `down`，链路表未动。
- 清理后状态：`up=16`（全部有登记链路）、`down=389`、`unknown=201`、`port_links=10`。
- 数据库备份：`/home/hml/.rackops-test/rackops.db.bak-20261117-162723`（清理前）。

### 5. Excel 接线导入（仅分析，未执行）
- 新增 `scripts/import_switch_links.py`：按 Excel 交换机表解析本端端口、对端描述、具体端口；只建可精确映射的端口↔端口链路，无法映射直接丢弃，不建外部端点。
- Dry-run 结果：
  - Excel 交换机端口行 526；有对端/备注 370。
  - **可精确映射仅 2 条**：
    1. `盛科 SW 172.20.1.27:eth-0-9` ↔ `盛科SW 172.20.1.5:eth-0-19`
    2. `华三25G 172.20.3.191:eth-0-11` ↔ `宏杉 hyf-MS5520G3 172.20.10.53:eth_1_2_1`
  - 不能映射原因：133 行对端设备存在但库内 0 端口；37 行有端口但备注未写具体端口（多为 IPMI/管理）；216 行对端 IP 不在库；25 行无 IP；113 行只有 VLAN/聚合备注。
- **未执行删除/导入**：现有 10 条链路仍在。

## 当前运行状态
- 数据库：`/home/hml/.rackops-test/rackops.db`（注意：默认 `~/.rackops/rackops.db` 是另一套数据）。
- 后端：
  ```bash
  cd /home/hml/code/rackops
  RACKOPS_DATA_DIR=/home/hml/.rackops-test RACKOPS_COLLECT=0 ./rackops
  ```
  监听 `0.0.0.0:8080`。
- 前端：Vite `0.0.0.0:3000`，代理 `/api` 到 8080。
- `rackops` 单二进制已用最新前端重新编译。

## 明天待办 / 决策点
1. Excel 导入方案（尚未执行）：
   - A. 删除现有 10 条，只导入可精确映射的 2 条；
   - B. 先补齐 39 台无端口服务器的网卡/管理端口，再导入；
   - C. 把 IPMI/管理/BMC/业务建成新的“管理端口”后再导入（会改变端口数据模型）；
   - D. 调整映射规则/Excel 表结构（增加准确的对端设备+端口列）。
2. 若要执行导入，先备份数据库，再：
   ```bash
   python3 scripts/import_switch_links.py --xlsx MCloud网络规划.xlsx \
     --base http://127.0.0.1:8080 --password admin123 \
     --replace --db /home/hml/.rackops-test/rackops.db --yes
   ```
   `--replace` 会删除现有全部链路。
3. 恢复自动采集：重启后端时去掉 `RACKOPS_COLLECT=0`；注意采集会把可达端口的 `link_status` 重新标记为 up。
4. 生产单二进制验证：`make build`（会重新编译前端并内嵌 `web/dist`）。

## 验证记录
- `npx tsc --noEmit`、`npm run build`、`go build` 均通过。
- 3D 截图检查：RJ45 金手指、SFP 模块双 LC 孔、QSFP MPO 窗口、LC/DAC 插头与端口对齐；服务器背面装饰不重叠。
- 自动化交互验证：默认无跳线；右键设备显示跳线；左键设备打开详情并清除跳线。
