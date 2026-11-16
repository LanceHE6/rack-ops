package collector

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

type Engine struct {
	repo         *repository.Repository
	pollInterval time.Duration
	stopCh       chan struct{}
	mu           sync.Mutex
	collecting   bool
}

func NewEngine(repo *repository.Repository, intervalSec int) *Engine {
	if intervalSec < 30 {
		intervalSec = 300
	}
	return &Engine{
		repo:         repo,
		pollInterval: time.Duration(intervalSec) * time.Second,
		stopCh:       make(chan struct{}),
	}
}

func (e *Engine) Start() {
	go func() {
		// 启动后 3 秒触发一次初次采集
		select {
		case <-time.After(3 * time.Second):
			e.CollectAll()
		case <-e.stopCh:
			return
		}

		ticker := time.NewTicker(e.pollInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				e.CollectAll()
			case <-e.stopCh:
				return
			}
		}
	}()
}

func (e *Engine) Stop() {
	close(e.stopCh)
}

func (e *Engine) CollectAll() {
	e.mu.Lock()
	if e.collecting {
		e.mu.Unlock()
		return
	}
	e.collecting = true
	e.mu.Unlock()

	defer func() {
		e.mu.Lock()
		e.collecting = false
		e.mu.Unlock()
	}()

	devices, err := e.repo.ListAllDevices()
	if err != nil {
		return
	}

	sem := make(chan struct{}, 10) // 最多并发 10 台
	var wg sync.WaitGroup

	for _, dev := range devices {
		wg.Add(1)
		sem <- struct{}{}
		go func(d *model.Device) {
			defer wg.Done()
			defer func() { <-sem }()
			_ = e.CollectDevice(d.ID)
		}(dev)
	}

	wg.Wait()
}

func (e *Engine) CollectDevice(deviceID int64) error {
	dev, err := e.repo.GetDeviceByID(deviceID)
	if err != nil {
		return err
	}
	// 演示设备不参与真实采集，避免覆盖演示遥测数据
	if strings.Contains(dev.Notes, "[demo]") {
		return nil
	}
	cred, bmcPass, sshSecret, _ := e.repo.GetDecryptedDeviceCredential(deviceID)

	telemetry := &model.DeviceTelemetry{
		DeviceID:     deviceID,
		OnlineStatus: "unknown",
		PowerState:   "unknown",
		HealthStatus: "unknown",
	}

	now := time.Now()
	telemetry.LastCollectedAt = &now

	// 1. 如果配置了 BMC，优先尝试带外 (Redfish/IPMI)
	if dev.BmcIP != "" && cred != nil {
		if cred.BmcProtocol == "redfish" || cred.BmcProtocol == "" {
			err = collectRedfish(dev, cred, bmcPass, telemetry)
		} else {
			err = collectIPMIPing(dev, cred, telemetry)
		}
	}

	// 2. 如果配置了 SSH，或者带外未完全获取到系统/硬件信息，通过 SSH 补充探测
	var sshPortList []model.DevicePort
	if dev.MgmtIP != "" && cred != nil && cred.SSHUser != "" {
		_ = collectSSH(dev, cred, sshSecret, telemetry, func(c *ssh.Client) {
			sshPortList = readSSHPorts(c)
		})
	}

	// 3. 如果依然未连通，执行基础 TCP 探测确认存活
	if telemetry.OnlineStatus == "unknown" {
		targetIP := dev.MgmtIP
		if targetIP == "" {
			targetIP = dev.BmcIP
		}
		if targetIP != "" {
			targetPort := 22
			if dev.MgmtIP == "" && cred != nil && cred.BmcPort > 0 {
				targetPort = cred.BmcPort
			}
			conn, err := net.DialTimeout("tcp", net.JoinHostPort(targetIP, strconv.Itoa(targetPort)), 2*time.Second)
			if err == nil {
				conn.Close()
				telemetry.OnlineStatus = "online"
				if telemetry.HealthStatus == "unknown" {
					telemetry.HealthStatus = "ok"
				}
			} else {
				telemetry.OnlineStatus = "offline"
				telemetry.LastError = err.Error()
			}
		}
	}

	// 计算总体健康度
	if telemetry.HealthStatus == "unknown" {
		if telemetry.OnlineStatus == "online" {
			telemetry.HealthStatus = "ok"
		} else if telemetry.OnlineStatus == "offline" {
			telemetry.HealthStatus = "critical"
		}
	}

	// 4. 网口清单同步（全部只读）：Redfish 优先，SSH/OS 视图回退
	func() {
		var ports []model.DevicePort
		if dev.BmcIP != "" && cred != nil && (cred.BmcProtocol == "redfish" || cred.BmcProtocol == "") {
			ports = redfishPorts(dev, cred, bmcPass)
		}
		if len(ports) == 0 {
			ports = sshPortList
		}
		if len(ports) > 0 {
			_, _ = e.repo.UpsertCollectedPorts(deviceID, ports)
		}
	}()

	return e.repo.UpdateTelemetry(telemetry)
}

// Redfish 规范采集（兼容浪潮 M5/M6、超聚变、宁畅、海光）
func collectRedfish(dev *model.Device, cred *model.DeviceCredential, password string, t *model.DeviceTelemetry) error {
	port := cred.BmcPort
	if port <= 0 {
		port = 443
	}

	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		DialContext: (&net.Dialer{
			Timeout: 3 * time.Second,
		}).DialContext,
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   6 * time.Second,
	}

	baseURL := fmt.Sprintf("https://%s:%d/redfish/v1", dev.BmcIP, port)

	// GET /redfish/v1/Systems
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, "GET", baseURL+"/Systems", nil)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = err.Error()
		return err
	}
	if cred.BmcUser != "" {
		req.SetBasicAuth(cred.BmcUser, password)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = "Redfish connect failed: " + err.Error()
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		t.OnlineStatus = "online"
		t.LastError = "Redfish auth failed: 401 Unauthorized"
		return fmt.Errorf("redfish 401 unauthorized")
	}

	t.OnlineStatus = "online"

	var systemsCollection struct {
		Members []struct {
			ODataID string `json:"@odata.id"`
		} `json:"Members"`
	}
	body, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(body, &systemsCollection); err == nil && len(systemsCollection.Members) > 0 {
		sysURL := systemsCollection.Members[0].ODataID
		if !strings.HasPrefix(sysURL, "http") {
			sysURL = fmt.Sprintf("https://%s:%d%s", dev.BmcIP, port, sysURL)
		}
		parseRedfishSystem(client, sysURL, cred.BmcUser, password, t)
		// 物理磁盘与存储控制器信息
		parseRedfishStorage(client, fmt.Sprintf("https://%s:%d", dev.BmcIP, port), sysURL, cred.BmcUser, password, t)
	}

	// 探测温度：优先 Chassis/1，失败则从 Chassis 集合取第一个机箱
	thermalURL := fmt.Sprintf("https://%s:%d/redfish/v1/Chassis/1/Thermal", dev.BmcIP, port)
	if !parseRedfishThermal(client, thermalURL, cred.BmcUser, password, t) {
		if chassisURL := firstChassisURL(client, dev.BmcIP, port, cred.BmcUser, password); chassisURL != "" {
			parseRedfishThermal(client, chassisURL+"/Thermal", cred.BmcUser, password, t)
		}
	}

	return nil
}

// redfishGET 简单封装：带 BasicAuth 的 GET，返回 body 与是否成功
func redfishGET(client *http.Client, url, user, pass string) ([]byte, bool) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, false
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, false
	}
	return body, true
}

// firstChassisURL 从 /Chassis 集合里取第一个机箱的 @odata.id
func firstChassisURL(client *http.Client, ip string, port int, user, pass string) string {
	body, ok := redfishGET(client, fmt.Sprintf("https://%s:%d/redfish/v1/Chassis", ip, port), user, pass)
	if !ok {
		return ""
	}
	var coll struct {
		Members []struct {
			ODataID string `json:"@odata.id"`
		} `json:"Members"`
	}
	if json.Unmarshal(body, &coll) != nil || len(coll.Members) == 0 {
		return ""
	}
	id := coll.Members[0].ODataID
	if !strings.HasPrefix(id, "http") {
		id = fmt.Sprintf("https://%s:%d%s", ip, port, id)
	}
	return id
}

// parseRedfishStorage 解析存储控制器与物理磁盘（型号/容量/介质/健康）
func parseRedfishStorage(client *http.Client, base, sysURL, user, pass string, t *model.DeviceTelemetry) {
	// 不同厂商的存储集合路径不一致：标准 /Storage，部分平台 /Storages
	var storageURLs []string
	for _, cand := range []string{sysURL + "/Storage", sysURL + "/Storages"} {
		body, ok := redfishGET(client, cand, user, pass)
		if !ok {
			continue
		}
		refs := odataRefs(body)
		if len(refs) == 0 {
			continue
		}
		for _, r := range refs {
			storageURLs = append(storageURLs, absURL(base, r))
		}
		if len(storageURLs) > 0 {
			break
		}
	}

	var drives []model.DiskDetail
	seen := map[string]bool{}

	collect := func(driveRefs []string) {
		for _, du := range driveRefs {
			if len(drives) >= 128 {
				return
			}
			du = absURL(base, du)
			if seen[du] {
				continue
			}
			seen[du] = true
			d, ok := readDrive(client, du, user, pass)
			if ok {
				drives = append(drives, d)
			}
		}
	}

	for _, su := range storageURLs {
		body, ok := redfishGET(client, su, user, pass)
		if !ok {
			continue
		}
		var ctrl struct {
			Drives []json.RawMessage `json:"Drives"`
			Links  struct {
				Drives []json.RawMessage `json:"Drives"`
			} `json:"Links"`
		}
		if json.Unmarshal(body, &ctrl) != nil {
			continue
		}
		refs := rawToRefs(ctrl.Drives)
		if len(refs) == 0 {
			refs = rawToRefs(ctrl.Links.Drives)
		}
		collect(refs)
	}

	// 兜底：直接从机箱的 Drives 集合读取（部分平台只暴露机箱级磁盘）
	if len(drives) == 0 {
		if body, ok := redfishGET(client, base+"/redfish/v1/Chassis/1/Drives", user, pass); ok {
			collect(odataRefs(body))
		}
	}

	if len(drives) == 0 {
		return
	}
	t.DiskDetails = drives
	t.DiskCount = len(drives)
	t.DiskHealthSummary = diskSummary(drives)
}

// readDrive 解析单块物理磁盘
func readDrive(client *http.Client, url, user, pass string) (model.DiskDetail, bool) {
	body, ok := redfishGET(client, url, user, pass)
	if !ok {
		return model.DiskDetail{}, false
	}
	var drive struct {
		ID            string `json:"Id"`
		Name          string `json:"Name"`
		Model         string `json:"Model"`
		Manufacturer  string `json:"Manufacturer"`
		SerialNumber  string `json:"SerialNumber"`
		CapacityBytes int64  `json:"CapacityBytes"`
		MediaType     string `json:"MediaType"`
		Protocol      string `json:"Protocol"`
		RotationRPM   int    `json:"RotationSpeedRPM"`
		Location      any    `json:"Location"`
		Status        struct {
			Health string `json:"Health"`
			State  string `json:"State"`
		} `json:"Status"`
	}
	if json.Unmarshal(body, &drive) != nil {
		return model.DiskDetail{}, false
	}
	if drive.ID == "" && drive.Model == "" && drive.CapacityBytes == 0 {
		return model.DiskDetail{}, false
	}

	dd := model.DiskDetail{
		Name:   drive.ID,
		Model:  strings.TrimSpace(drive.Model),
		Serial: strings.TrimSpace(drive.SerialNumber),
		SizeGB: int(drive.CapacityBytes / 1000000000),
		Health: drive.Status.Health,
	}
	if dd.Name == "" {
		dd.Name = drive.Name
	}
	// 部分平台不报型号，用厂商补位，避免列表里全是“未知”
	if dd.Model == "" {
		dd.Model = strings.TrimSpace(drive.Manufacturer)
	}
	media := strings.ToUpper(strings.TrimSpace(drive.MediaType))
	switch {
	case strings.Contains(media, "SSD"):
		dd.Media = "SSD"
	case strings.Contains(media, "HDD"):
		dd.Media = "HDD"
	case drive.RotationRPM > 0:
		dd.Media = "HDD"
	case drive.CapacityBytes > 0:
		dd.Media = "SSD"
	}
	return dd, true
}

// odataRefs 从集合响应里取出成员引用（成员可能是字符串或对象）
func odataRefs(body []byte) []string {
	var coll struct {
		Members []json.RawMessage `json:"Members"`
	}
	if json.Unmarshal(body, &coll) != nil {
		return nil
	}
	return rawToRefs(coll.Members)
}

func rawToRefs(raw []json.RawMessage) []string {
	var out []string
	for _, r := range raw {
		var s string
		if json.Unmarshal(r, &s) == nil && s != "" {
			out = append(out, s)
			continue
		}
		var obj struct {
			ODataID string `json:"@odata.id"`
		}
		if json.Unmarshal(r, &obj) == nil && obj.ODataID != "" {
			out = append(out, obj.ODataID)
		}
	}
	return out
}

// absURL 把相对 @odata.id 拼成绝对地址
func absURL(base, ref string) string {
	if ref == "" {
		return ""
	}
	if strings.HasPrefix(ref, "http") {
		return ref
	}
	return base + ref
}

func diskSummary(drives []model.DiskDetail) string {
	byKey := map[string]int{}
	order := []string{}
	for _, d := range drives {
		size := ""
		if d.SizeGB >= 1000 {
			size = fmt.Sprintf("%.1gTB", float64(d.SizeGB)/1000)
		} else {
			size = fmt.Sprintf("%dGB", d.SizeGB)
		}
		key := strings.TrimSpace(size + " " + d.Media)
		if byKey[key] == 0 {
			order = append(order, key)
		}
		byKey[key]++
	}
	parts := make([]string, 0, len(order))
	for _, k := range order {
		parts = append(parts, fmt.Sprintf("%d*%s", byKey[k], k))
	}
	return fmt.Sprintf("%d 块 · %s", len(drives), strings.Join(parts, " + "))
}

// parseLsblkSize 把 lsblk 的 SIZE 文本（如 8T / 1.92T / 500G）换算为 GB
func parseLsblkSize(s string) int {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	unit := s[len(s)-1]
	if unit < '0' || unit > '9' {
		s = s[:len(s)-1]
	} else {
		unit = 'G'
	}
	val, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil {
		return 0
	}
	switch unit {
	case 'T', 't':
		return int(val * 1000)
	case 'G', 'g':
		return int(val)
	case 'M', 'm':
		return int(val / 1000)
	}
	return 0
}

func parseRedfishSystem(client *http.Client, url, user, pass string, t *model.DeviceTelemetry) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return
	}
	defer resp.Body.Close()

	var data struct {
		PowerState string `json:"PowerState"`
		Status     struct {
			Health     string `json:"Health"`
			HealthRoll string `json:"HealthRollup"`
			State      string `json:"State"`
		} `json:"Status"`
		Manufacturer     string `json:"Manufacturer"`
		Model            string `json:"Model"`
		SerialNumber     string `json:"SerialNumber"`
		ProcessorSummary struct {
			Count int    `json:"Count"`
			Model string `json:"Model"`
		} `json:"ProcessorSummary"`
		MemorySummary struct {
			TotalSystemMemoryGiB int `json:"TotalSystemMemoryGiB"`
		} `json:"MemorySummary"`
		BiosVersion string `json:"BiosVersion"`
	}

	body, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(body, &data); err != nil {
		return
	}

	if data.PowerState != "" {
		t.PowerState = strings.ToLower(data.PowerState)
	}
	health := strings.ToLower(data.Status.Health)
	if health == "" {
		health = strings.ToLower(data.Status.HealthRoll)
	}
	switch health {
	case "ok":
		t.HealthStatus = "ok"
	case "warning":
		t.HealthStatus = "warning"
	case "critical":
		t.HealthStatus = "critical"
	}

	if data.ProcessorSummary.Count > 0 {
		t.CPUCount = data.ProcessorSummary.Count
	}
	if data.ProcessorSummary.Model != "" {
		t.CPUModel = data.ProcessorSummary.Model
	}
	if data.MemorySummary.TotalSystemMemoryGiB > 0 {
		t.MemoryGB = data.MemorySummary.TotalSystemMemoryGiB
	}
	if data.BiosVersion != "" {
		t.FirmwareVersion = data.BiosVersion
	}
}

func parseRedfishThermal(client *http.Client, url, user, pass string, t *model.DeviceTelemetry) bool {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return false
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return false
	}
	defer resp.Body.Close()

	var data struct {
		Temperatures []struct {
			Name           string   `json:"Name"`
			MemberID       string   `json:"MemberId"`
			ReadingCelsius *float64 `json:"ReadingCelsius"`
			Status         struct {
				Health string `json:"Health"`
			} `json:"Status"`
		} `json:"Temperatures"`
	}

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err := json.Unmarshal(body, &data); err != nil || len(data.Temperatures) == 0 {
		return false
	}

	var maxTemp float64
	var foundMax bool
	var inletTemp *float64
	for _, temp := range data.Temperatures {
		if temp.ReadingCelsius == nil {
			continue
		}
		val := *temp.ReadingCelsius
		if val <= 0 || val > 150 {
			continue // 过滤未接入/异常传感器
		}
		name := strings.TrimSpace(temp.Name)
		if name == "" {
			name = temp.MemberID
		}
		group := tempGroup(name)
		t.Temps = append(t.Temps, model.TempReading{
			Name:   name,
			Value:  val,
			Group:  group,
			Status: temp.Status.Health,
		})
		if !foundMax || val > maxTemp {
			maxTemp = val
			foundMax = true
		}
		if group == "inlet" && inletTemp == nil {
			v := val
			inletTemp = &v
		}
	}

	if !foundMax {
		return false
	}
	t.MaxTempC = &maxTemp
	t.InletTempC = inletTemp
	if maxTemp >= 75 {
		t.HealthStatus = "critical"
	} else if maxTemp >= 60 && t.HealthStatus != "critical" {
		t.HealthStatus = "warning"
	}
	return true
}

// tempGroup 按传感器名称归类：进风、出风、CPU、内存、电源、主板、其他
func tempGroup(name string) string {
	n := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(name, "_", " "), "-", " "))
	switch {
	case strings.Contains(n, "inlet") || strings.Contains(n, "intake") || strings.Contains(n, "ambient"):
		return "inlet"
	case strings.Contains(n, "exhaust") || strings.Contains(n, "outlet") || strings.Contains(n, "outlet"):
		return "exhaust"
	case strings.Contains(n, "cpu") || strings.Contains(n, "processor") || strings.Contains(n, "proc"):
		return "cpu"
	case strings.Contains(n, "dimm") || strings.Contains(n, "memory") || strings.Contains(n, "mem") || strings.Contains(n, "dram"):
		return "memory"
	case strings.Contains(n, "psu") || strings.Contains(n, "power supply") || strings.Contains(n, "pwr"):
		return "psu"
	case strings.Contains(n, "board") || strings.Contains(n, "system") || strings.Contains(n, "main") || strings.Contains(n, "chipset"):
		return "board"
	}
	return "other"
}

func collectIPMIPing(dev *model.Device, cred *model.DeviceCredential, t *model.DeviceTelemetry) error {
	port := cred.BmcPort
	if port <= 0 {
		port = 623
	}
	// UDP 端口简单连通性测试 (RMCP 协议端口)
	conn, err := net.DialTimeout("udp", net.JoinHostPort(dev.BmcIP, strconv.Itoa(port)), 2*time.Second)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = "IPMI UDP unconnectable: " + err.Error()
		return err
	}
	_ = conn.Close()
	t.OnlineStatus = "online"
	return nil
}

func collectSSH(dev *model.Device, cred *model.DeviceCredential, secret string, t *model.DeviceTelemetry, onConnected func(*ssh.Client)) error {
	port := cred.SSHPort
	if port <= 0 {
		port = 22
	}

	var authMethods []ssh.AuthMethod
	if cred.SSHAuthType == "key" {
		signer, err := ssh.ParsePrivateKey([]byte(secret))
		if err == nil {
			authMethods = append(authMethods, ssh.PublicKeys(signer))
		}
	}
	if len(authMethods) == 0 && secret != "" {
		authMethods = append(authMethods, ssh.Password(secret))
	}

	sshConfig := &ssh.ClientConfig{
		User:            cred.SSHUser,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         4 * time.Second,
	}

	addr := net.JoinHostPort(dev.MgmtIP, strconv.Itoa(port))
	client, err := ssh.Dial("tcp", addr, sshConfig)
	if err != nil {
		if t.OnlineStatus != "online" {
			t.OnlineStatus = "offline"
			t.LastError = "SSH dial failed: " + err.Error()
		}
		return err
	}
	defer client.Close()

	t.OnlineStatus = "online"
	if t.PowerState == "unknown" {
		t.PowerState = "on"
	}
	if onConnected != nil {
		onConnected(client)
	}

	// 针对不同类型设备执行特征探针
	switch dev.Type {
	case model.DeviceTypeSwitch:
		// 盛科 / 华三 / 博科特征探测
		collectSwitchSSH(client, dev, t)
	default:
		// Linux 服务器：探测磁盘、CPU、操作系统
		collectLinuxSSH(client, t)
	}

	return nil
}

func collectLinuxSSH(client *ssh.Client, t *model.DeviceTelemetry) {
	// 物理磁盘明细：lsblk -d -n -o NAME,TYPE,SIZE,MODEL,ROTA
	session, err := client.NewSession()
	if err == nil {
		out, _ := session.Output("lsblk -d -n -o NAME,TYPE,SIZE,MODEL,ROTA 2>/dev/null")
		session.Close()
		var disks []model.DiskDetail
		for _, line := range strings.Split(string(out), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 || fields[1] != "disk" {
				continue
			}
			sizeGB := parseLsblkSize(fields[2])
			mdl := ""
			if len(fields) > 3 {
				mdl = strings.Join(fields[3:len(fields)-1], " ")
			}
			media := ""
			if len(fields) >= 3 {
				switch fields[len(fields)-1] {
				case "0":
					media = "SSD"
				case "1":
					media = "HDD"
				}
			}
			disks = append(disks, model.DiskDetail{
				Name:   fields[0],
				Model:  mdl,
				SizeGB: sizeGB,
				Media:  media,
			})
		}
		if len(disks) > 0 {
			t.DiskDetails = disks
			t.DiskCount = len(disks)
			t.DiskHealthSummary = diskSummary(disks) + "（OS 视图）"
		}
	}

	// 探测 OS 信息
	session, err = client.NewSession()
	if err == nil {
		out, _ := session.Output("cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2 | tr -d '\"'")
		session.Close()
		osStr := strings.TrimSpace(string(out))
		if osStr != "" {
			t.OSInfo = osStr
		}
	}

	// 探测 CPU 和内存如果 Redfish 没拿到
	if t.CPUModel == "" {
		session, err = client.NewSession()
		if err == nil {
			out, _ := session.Output("grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2")
			session.Close()
			t.CPUModel = strings.TrimSpace(string(out))
		}
	}
	if t.MemoryGB == 0 {
		session, err = client.NewSession()
		if err == nil {
			out, _ := session.Output("grep MemTotal /proc/meminfo 2>/dev/null | awk '{print int($2/1024/1024)}'")
			session.Close()
			if mem, err := strconv.Atoi(strings.TrimSpace(string(out))); err == nil && mem > 0 {
				t.MemoryGB = mem
			}
		}
	}
}

func collectSwitchSSH(client *ssh.Client, dev *model.Device, t *model.DeviceTelemetry) {
	// 执行 display version (华三) 或 show version (盛科/博科)
	cmd := "display version"
	if dev.SubBrand == "centec" || dev.SubBrand == "brocade" {
		cmd = "show version"
	}
	session, err := client.NewSession()
	if err == nil {
		out, _ := session.Output(cmd)
		session.Close()
		text := string(out)
		if len(text) > 0 {
			lines := strings.Split(text, "\n")
			if len(lines) > 0 {
				t.OSInfo = strings.TrimSpace(lines[0])
			}
		}
	}
}
