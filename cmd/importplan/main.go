// Command importplan 把外部导入计划（JSON）写入 RackOps 数据库。
//
// 计划文件由表格（Excel/CSV）离线转换生成，包含机房机排、机柜与设备清单。
// 导入过程会清空现有拓扑（机排/机柜/设备/遥测/凭据），账号与审计日志保留，
// 设备凭据沿用应用自身的 AES-256-GCM 加密方式写入。
//
// 用法：
//
//	go run ./cmd/importplan -plan plan.json [-keep]
//
// 参数：
//
//	-plan  计划文件路径（必填）
//	-keep  保留现有拓扑，改为追加导入（默认先清空）
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/LanceHE6/rackops/internal/config"
	"github.com/LanceHE6/rackops/internal/crypto"
	"github.com/LanceHE6/rackops/internal/db"
)

type planRack struct {
	Code        string  `json:"code"`
	Name        string  `json:"name"`
	TotalU      int     `json:"total_u"`
	ColIndex    int     `json:"col_index"`
	RelX        float64 `json:"rel_x"`
	RelY        float64 `json:"rel_y"`
	Description string  `json:"description"`
}

type planRow struct {
	Name        string     `json:"name"`
	Prefix      string     `json:"prefix"`
	Aisle       string     `json:"aisle_direction"`
	DefaultU    int        `json:"default_u_height"`
	SortOrder   int        `json:"sort_order"`
	PosX        float64    `json:"pos_x"`
	PosY        float64    `json:"pos_y"`
	Description string     `json:"description"`
	Racks       []planRack `json:"racks"`
}

type planTelemetry struct {
	CPUModel  string `json:"cpu_model"`
	CPUCount  int    `json:"cpu_count"`
	MemoryGB  int    `json:"memory_gb"`
	DiskCount int    `json:"disk_count"`
}

type planDevice struct {
	Rack      string        `json:"rack"`
	StartU    int           `json:"start_u"`
	UHeight   int           `json:"u_height"`
	Type      string        `json:"type"`
	SubBrand  string        `json:"sub_brand"`
	Name      string        `json:"name"`
	Vendor    string        `json:"vendor"`
	Model     string        `json:"model"`
	IP        string        `json:"ip"`
	Owner     string        `json:"owner"`
	BmcUser   string        `json:"bmc_user"`
	BmcPass   string        `json:"bmc_pass"`
	SSHUser   string        `json:"ssh_user"`
	SSHPass   string        `json:"ssh_pass"`
	Notes     string        `json:"notes"`
	Telemetry planTelemetry `json:"telemetry"`
}

type planFile struct {
	Room struct {
		Rows []planRow `json:"rows"`
	} `json:"room"`
	Devices []planDevice `json:"devices"`
}

func main() {
	planPath := flag.String("plan", "", "导入计划 JSON 路径")
	keep := flag.Bool("keep", false, "保留现有拓扑，仅追加")
	flag.Parse()

	if *planPath == "" {
		log.Fatal("必须指定 -plan 计划文件")
	}
	raw, err := os.ReadFile(*planPath)
	if err != nil {
		log.Fatalf("读取计划文件失败: %v", err)
	}
	var plan planFile
	if err := json.Unmarshal(raw, &plan); err != nil {
		log.Fatalf("解析计划文件失败: %v", err)
	}

	cfg, err := config.LoadConfig()
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}
	conn, err := db.InitDB(cfg.DBPath)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer conn.Close()

	tx, err := conn.Begin()
	if err != nil {
		log.Fatalf("事务开启失败: %v", err)
	}
	defer tx.Rollback()

	now := time.Now()
	if !*keep {
		for _, stmt := range []string{
			"DELETE FROM device_credentials",
			"DELETE FROM device_telemetry",
			"DELETE FROM devices",
			"DELETE FROM racks",
			"DELETE FROM room_rows",
		} {
			if _, err := tx.Exec(stmt); err != nil {
				log.Fatalf("清空数据失败 (%s): %v", stmt, err)
			}
		}
		fmt.Println("已清空原有拓扑数据")
	}

	rackIDs := map[string]int64{}
	var rackCount int
	for _, row := range plan.Room.Rows {
		aisle := row.Aisle
		if aisle == "" {
			aisle = "cold"
		}
		defU := row.DefaultU
		if defU <= 0 {
			defU = 42
		}
		res, err := tx.Exec(`INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, prefix, pos_x, pos_y, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			row.Name, row.SortOrder, len(row.Racks), defU, aisle, row.Prefix, row.PosX, row.PosY, now, now)
		if err != nil {
			log.Fatalf("写入机排失败: %v", err)
		}
		rowID, _ := res.LastInsertId()

		for i, rk := range row.Racks {
			totalU := rk.TotalU
			if totalU <= 0 {
				totalU = defU
			}
			col := rk.ColIndex
			if col <= 0 {
				col = i + 1
			}
			code := rk.Code
			if code == "" {
				code = fmt.Sprintf("%s%02d", row.Prefix, col)
			}
			rr, err := tx.Exec(`INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				rowID, col, code, rk.Name, totalU, rk.Description, rk.RelX, rk.RelY, now, now)
			if err != nil {
				log.Fatalf("写入机柜 %s 失败: %v", code, err)
			}
			id, _ := rr.LastInsertId()
			rackIDs[code] = id
			rackCount++
		}
	}

	var devCount, credCount, teleCount int
	for _, d := range plan.Devices {
		rackID, ok := rackIDs[d.Rack]
		if !ok {
			log.Fatalf("设备 %s 引用了不存在的机柜 %s", d.Name, d.Rack)
		}
		uHeight := d.UHeight
		if uHeight <= 0 {
			uHeight = 1
		}
		dtype := d.Type
		if dtype == "" {
			dtype = "server"
		}
		sub := d.SubBrand
		if sub == "" {
			sub = "other"
		}
		// 服务器类设备的表中 IP 是带外管理地址，交换机/存储是管理地址
		bmcIP, mgmtIP := "", ""
		if dtype == "server" {
			bmcIP = d.IP
		} else {
			mgmtIP = d.IP
		}
		res, err := tx.Exec(`INSERT INTO devices (rack_id, start_u, u_height, type, sub_brand, name, hostname, asset_tag, vendor, model, serial_number, mgmt_ip, bmc_ip, notes, owner, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, '', '', ?, ?, '', ?, ?, ?, ?, ?, ?)`,
			rackID, d.StartU, uHeight, dtype, sub, d.Name, d.Vendor, d.Model, mgmtIP, bmcIP, d.Notes, d.Owner, now, now)
		if err != nil {
			log.Fatalf("写入设备 %s 失败: %v", d.Name, err)
		}
		devID, _ := res.LastInsertId()
		devCount++

		if d.BmcPass != "" || d.SSHPass != "" {
			encBMC, err := crypto.Encrypt(d.BmcPass, cfg.SecretKey)
			if err != nil {
				log.Fatalf("加密 BMC 凭据失败: %v", err)
			}
			encSSH, err := crypto.Encrypt(d.SSHPass, cfg.SecretKey)
			if err != nil {
				log.Fatalf("加密 SSH 凭据失败: %v", err)
			}
			sshUser := d.SSHUser
			if sshUser == "" {
				sshUser = "root"
			}
			if _, err := tx.Exec(`INSERT INTO device_credentials (device_id, bmc_protocol, bmc_port, bmc_user, bmc_password_enc, bmc_insecure_tls, ssh_port, ssh_user, ssh_auth_type, ssh_secret_enc)
				VALUES (?, 'redfish', 443, ?, ?, 1, 22, ?, 'password', ?)`,
				devID, d.BmcUser, encBMC, sshUser, encSSH); err != nil {
				log.Fatalf("写入凭据失败: %v", err)
			}
			credCount++
		}

		if d.Telemetry.CPUModel != "" || d.Telemetry.MemoryGB > 0 || d.Telemetry.DiskCount > 0 {
			if _, err := tx.Exec(`INSERT INTO device_telemetry (device_id, online_status, power_state, health_status, cpu_model, cpu_count, memory_gb, disk_count, disk_health_summary, firmware_version, os_info, raw_sensors_json, last_error)
				VALUES (?, 'unknown', 'unknown', 'unknown', ?, ?, ?, ?, '', '', '', '', '来自环境规划表的基础配置快照')`,
				devID, d.Telemetry.CPUModel, d.Telemetry.CPUCount, d.Telemetry.MemoryGB, d.Telemetry.DiskCount); err != nil {
				log.Fatalf("写入遥测快照失败: %v", err)
			}
			teleCount++
		}
	}

	if err := tx.Commit(); err != nil {
		log.Fatalf("提交失败: %v", err)
	}

	fmt.Printf("导入完成：机排 %d 个，机柜 %d 个，设备 %d 台，凭据 %d 条，硬件快照 %d 条\n",
		len(plan.Room.Rows), rackCount, devCount, credCount, teleCount)
	fmt.Printf("数据库：%s\n", cfg.DBPath)
}
