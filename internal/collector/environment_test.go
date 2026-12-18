package collector

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

type mockSSHExecHandler func(cmd string) (stdout string, exitStatus uint32)

// startMockSSHServer 启动一个仅用于单测的本地 SSH exec 服务器，用于真实验证命令传递、引号/换行符和超时行为。
func startMockSSHServer(t *testing.T, handler mockSSHExecHandler) (host string, port int, recordedCmds func() []string, cleanup func()) {
	t.Helper()

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("signer from key: %v", err)
	}

	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			return &ssh.Permissions{}, nil
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen tcp: %v", err)
	}

	var mu sync.Mutex
	var cmds []string
	done := make(chan struct{})

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				select {
				case <-done:
					return
				default:
					return
				}
			}
			go func(nc net.Conn) {
				defer nc.Close()
				sconn, chans, reqs, err := ssh.NewServerConn(nc, cfg)
				if err != nil {
					return
				}
				defer sconn.Close()
				go ssh.DiscardRequests(reqs)

				for newCh := range chans {
					if newCh.ChannelType() != "session" {
						_ = newCh.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					ch, requests, err := newCh.Accept()
					if err != nil {
						continue
					}
					go func(channel ssh.Channel, in <-chan *ssh.Request) {
						defer channel.Close()
						for req := range in {
							if req.Type != "exec" {
								if req.WantReply {
									_ = req.Reply(false, nil)
								}
								continue
							}
							var payload struct {
								Command string
							}
							_ = ssh.Unmarshal(req.Payload, &payload)
							if req.WantReply {
								_ = req.Reply(true, nil)
							}
							mu.Lock()
							cmds = append(cmds, payload.Command)
							mu.Unlock()

							out, status := handler(payload.Command)
							if out != "" {
								_, _ = channel.Write([]byte(out))
							}
							var statusBuf [4]byte
							binary.BigEndian.PutUint32(statusBuf[:], status)
							_, _ = channel.SendRequest("exit-status", false, statusBuf[:])
							return
						}
					}(ch, requests)
				}
			}(conn)
		}
	}()

	tcpAddr := ln.Addr().(*net.TCPAddr)
	return tcpAddr.IP.String(), tcpAddr.Port, func() []string {
			mu.Lock()
			defer mu.Unlock()
			cp := make([]string, len(cmds))
			copy(cp, cmds)
			return cp
		}, func() {
			close(done)
			_ = ln.Close()
		}
}

func setupEnvTestRepo(t *testing.T) (*repository.Repository, int64) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "env_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	repo := repository.NewRepository(database, make([]byte, 32))
	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) == 0 {
		t.Fatalf("ListRoomRows failed: %v", err)
	}
	return repo, rows[0].Racks[0].ID
}

func TestProbeDeviceEnvironment_FullSoftwareX86(t *testing.T) {
	host, port, recordedCmds, cleanup := startMockSSHServer(t, func(cmd string) (string, uint32) {
		switch {
		case cmd == cmdProbeArch:
			return "x86_64\n", 0
		case cmd == cmdProbeOS:
			return "NAME=\"Kylin Linux Advanced Server\"\nPRETTY_NAME=\"Kylin Linux Advanced Server V10 (Lance)\"\n", 0
		case cmd == cmdProbeDeployer:
			return "  Deployer-3.4.2 \n\n", 0
		case strings.Contains(cmd, "mcloud-bin status"):
			return "Service: running\nVersion: 5.8.1-rc1\nUptime: 12d\n", 0
		case cmd == `rpm -q --qf '%{VERSION}\n' mdbs`:
			return "  2.6.0 \n\n", 0
		default:
			return "", 127
		}
	})
	defer cleanup()

	repo, rackID := setupEnvTestRepo(t)
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "MCloud-Node-01",
		MgmtIP:  host,
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          port,
		SSHUser:          "root",
		SSHAuthType:      "password",
		SSHSecretMask:    "pass123",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	env, err := engine.ProbeDeviceEnvironment(context.Background(), dev.ID)
	if err != nil {
		t.Fatalf("ProbeDeviceEnvironment error: %v", err)
	}

	if env.Architecture != "x86" {
		t.Errorf("Architecture = %q, want %q", env.Architecture, "x86")
	}
	if env.OSVersion != "Kylin Linux Advanced Server V10 (Lance)" {
		t.Errorf("OSVersion = %q, want %q", env.OSVersion, "Kylin Linux Advanced Server V10 (Lance)")
	}
	if env.DeployerVersion != "Deployer-3.4.2" {
		t.Errorf("DeployerVersion = %q, want %q", env.DeployerVersion, "Deployer-3.4.2")
	}
	if env.MCloudVersion != "5.8.1-rc1" {
		t.Errorf("MCloudVersion = %q, want %q", env.MCloudVersion, "5.8.1-rc1")
	}
	if env.MDBSVersion != "MDBS_V2.6.0" {
		t.Errorf("MDBSVersion = %q, want %q", env.MDBSVersion, "MDBS_V2.6.0")
	}

	// 验证 rpm 命令中的引号与 \n 按原样传递
	foundExactRPM := false
	for _, c := range recordedCmds() {
		if c == `rpm -q --qf '%{VERSION}\n' mdbs` {
			foundExactRPM = true
			break
		}
	}
	if !foundExactRPM {
		t.Errorf("expected exact command %q to be sent, got: %#v", `rpm -q --qf '%{VERSION}\n' mdbs`, recordedCmds())
	}
}

func TestProbeDeviceEnvironment_PartialMissingARM(t *testing.T) {
	host, port, _, cleanup := startMockSSHServer(t, func(cmd string) (string, uint32) {
		switch {
		case cmd == cmdProbeArch:
			return "aarch64\n", 0
		case cmd == cmdProbeOS:
			return "PRETTY_NAME=\"openEuler 22.03 (LTS-SP3)\"\n", 0
		case cmd == cmdProbeDeployer:
			// /etc/version 不存在
			return "", 1
		case strings.Contains(cmd, "mcloud-bin status"):
			// 未安装 mcloud-bin
			return "", 127
		case cmd == cmdProbeMDBS:
			// 未安装 mdbs，rpm 会向 stdout 输出提示并返回退出码 1
			return "package mdbs is not installed\n", 1
		default:
			return "", 127
		}
	})
	defer cleanup()

	repo, rackID := setupEnvTestRepo(t)
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  4,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "ARM-Server-01",
		MgmtIP:  host,
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          port,
		SSHUser:          "root",
		SSHAuthType:      "password",
		SSHSecretMask:    "pass123",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	env, err := engine.ProbeDeviceEnvironment(context.Background(), dev.ID)
	if err != nil {
		t.Fatalf("ProbeDeviceEnvironment error: %v", err)
	}

	if env.Architecture != "arm" {
		t.Errorf("Architecture = %q, want %q", env.Architecture, "arm")
	}
	if env.OSVersion != "openEuler 22.03 (LTS-SP3)" {
		t.Errorf("OSVersion = %q, want %q", env.OSVersion, "openEuler 22.03 (LTS-SP3)")
	}
	if env.DeployerVersion != EnvNA {
		t.Errorf("DeployerVersion = %q, want %q", env.DeployerVersion, EnvNA)
	}
	if env.MCloudVersion != EnvNA {
		t.Errorf("MCloudVersion = %q, want %q", env.MCloudVersion, EnvNA)
	}
	if env.MDBSVersion != EnvNA {
		t.Errorf("MDBSVersion = %q, want %q", env.MDBSVersion, EnvNA)
	}
}

func TestProbeDeviceEnvironment_CommandTimeoutDegradesToNA(t *testing.T) {
	origCmdTimeout := envCommandTimeout
	origOverallTimeout := envOverallTimeout
	envCommandTimeout = 200 * time.Millisecond
	envOverallTimeout = 2 * time.Second
	t.Cleanup(func() {
		envCommandTimeout = origCmdTimeout
		envOverallTimeout = origOverallTimeout
	})

	host, port, _, cleanup := startMockSSHServer(t, func(cmd string) (string, uint32) {
		switch {
		case cmd == cmdProbeArch:
			return "x86_64\n", 0
		case cmd == cmdProbeOS:
			return "PRETTY_NAME=\"CentOS Linux 7 (Core)\"\n", 0
		case cmd == cmdProbeDeployer:
			return "1.0.0\n", 0
		case strings.Contains(cmd, "mcloud-bin status"):
			// 模拟命令卡死超时
			time.Sleep(1 * time.Second)
			return "Version: 9.9.9\n", 0
		case cmd == cmdProbeMDBS:
			return "3.1.4\n", 0
		default:
			return "", 127
		}
	})
	defer cleanup()

	repo, rackID := setupEnvTestRepo(t)
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  8,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Timeout-Server-01",
		MgmtIP:  host,
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          port,
		SSHUser:          "root",
		SSHAuthType:      "password",
		SSHSecretMask:    "pass123",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	env, err := engine.ProbeDeviceEnvironment(context.Background(), dev.ID)
	if err != nil {
		t.Fatalf("ProbeDeviceEnvironment error: %v", err)
	}

	if env.Architecture != "x86" {
		t.Errorf("Architecture = %q, want x86", env.Architecture)
	}
	if env.OSVersion != "CentOS Linux 7 (Core)" {
		t.Errorf("OSVersion = %q, want CentOS Linux 7 (Core)", env.OSVersion)
	}
	if env.DeployerVersion != "1.0.0" {
		t.Errorf("DeployerVersion = %q, want 1.0.0", env.DeployerVersion)
	}
	if env.MCloudVersion != EnvNA {
		t.Errorf("MCloudVersion = %q, want %q on timeout", env.MCloudVersion, EnvNA)
	}
	if env.MDBSVersion != "MDBS_V3.1.4" {
		t.Errorf("MDBSVersion = %q, want MDBS_V3.1.4", env.MDBSVersion)
	}
}

func TestProbeDeviceEnvironment_UnreachableDegradesToNA(t *testing.T) {
	origDial := envDialTimeout
	envDialTimeout = 200 * time.Millisecond
	t.Cleanup(func() { envDialTimeout = origDial })

	// 找一个未监听的本地端口
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	_, portStr, _ := net.SplitHostPort(ln.Addr().String())
	closedPort, _ := strconv.Atoi(portStr)
	_ = ln.Close()

	repo, rackID := setupEnvTestRepo(t)
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  12,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Offline-Server-01",
		MgmtIP:  "127.0.0.1",
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          closedPort,
		SSHUser:          "root",
		SSHAuthType:      "password",
		SSHSecretMask:    "pass123",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	env, err := engine.ProbeDeviceEnvironment(context.Background(), dev.ID)
	if err != nil {
		t.Fatalf("ProbeDeviceEnvironment should not fail on unreachable host, got: %v", err)
	}
	if env.Architecture != EnvNA || env.OSVersion != EnvNA || env.DeployerVersion != EnvNA || env.MCloudVersion != EnvNA || env.MDBSVersion != EnvNA {
		t.Errorf("expected all N/A on unreachable host, got: %+v", env)
	}
}

func TestParsersEdgeCases(t *testing.T) {
	if got := parseArchOutput("  arm64 \n"); got != "arm" {
		t.Errorf("parseArchOutput(arm64) = %q, want arm", got)
	}
	if got := parseArchOutput("i686"); got != "x86" {
		t.Errorf("parseArchOutput(i686) = %q, want x86", got)
	}
	if got := parseMCloudVersionOutput(`{"status":"running","version":"6.1.0"}`); got != "6.1.0" {
		t.Errorf("parseMCloudVersionOutput(json) = %q, want 6.1.0", got)
	}
	if got := parseMCloudVersionOutput("WARNING: MCLOUD_HOME is not set, default to /usr/local/apache-tomcat/webapps/mcloud\nV3.4.7P07G01\nstatus: Running [PID:2557676]\n"); got != "V3.4.7P07G01" {
		t.Errorf("parseMCloudVersionOutput(warning+version+status) = %q, want V3.4.7P07G01", got)
	}
	if got := parseMCloudVersionOutput("V3.5.1\nstatus: Running [PID:3787335]\n"); got != "V3.5.1" {
		t.Errorf("parseMCloudVersionOutput(version+status) = %q, want V3.5.1", got)
	}
	if got := parseMCloudOEMOutput("WARNING: MCLOUD_HOME is not set\noem = macrosan\nmy.sshPort = 22\n"); got != "macrosan" {
		t.Errorf("parseMCloudOEMOutput(macrosan) = %q, want macrosan", got)
	}
	if got := formatMCloudVersion("V3.5.1", "macrosan"); got != "MCloud_V3.5.1" {
		t.Errorf("formatMCloudVersion(macrosan) = %q, want MCloud_V3.5.1", got)
	}
	if got := formatMCloudVersion("V3.4.7P07", "nologo"); got != "Nologo_V3.4.7P07" {
		t.Errorf("formatMCloudVersion(nologo) = %q, want Nologo_V3.4.7P07", got)
	}
	if got := formatMCloudVersion("V3.5.1", "msphere"); got != "Msphere_V3.5.1" {
		t.Errorf("formatMCloudVersion(msphere) = %q, want Msphere_V3.5.1", got)
	}
	if got := formatMCloudVersion("V3.5.1", ""); got != "V3.5.1" {
		t.Errorf("formatMCloudVersion(empty oem) = %q, want V3.5.1", got)
	}
	if got := parseMCloudVersionOutput("mcloud-bin 6.2.0 running\n"); got != "mcloud-bin 6.2.0 running" {
		t.Errorf("parseMCloudVersionOutput(single line) = %q", got)
	}
	if got := parseMCloudVersionOutput("bash: mcloud-bin: command not found\n"); got != "" {
		t.Errorf("parseMCloudVersionOutput(not found) = %q, want empty", got)
	}
	if got := parseMDBSVersionOutput("package mdbs is not installed\n"); got != "" {
		t.Errorf("parseMDBSVersionOutput(not installed) = %q, want empty", got)
	}
	if got := parseOSVersionOutput("NAME=\"Ubuntu\"\nVERSION=\"22.04.4 LTS\"\n"); got != "Ubuntu 22.04.4 LTS" {
		t.Errorf("parseOSVersionOutput(name+version) = %q, want Ubuntu 22.04.4 LTS", got)
	}
}

func TestVerifyConnection_SSHAndBMC(t *testing.T) {
	// 1. SSH 校验成功
	host, port, _, cleanup := startMockSSHServer(t, func(cmd string) (string, uint32) {
		return "ok\n", 0
	})
	defer cleanup()

	repo, _ := setupEnvTestRepo(t)
	engine := NewEngine(repo, 300)

	sshOK := engine.VerifyConnection(context.Background(), VerifyConnectionRequest{
		Target:   "ssh",
		IP:       host,
		Port:     port,
		Protocol: "ssh",
		User:     "root",
		Secret:   "pass123",
	})
	if !sshOK.OK {
		t.Errorf("expected SSH verify OK, got: %+v", sshOK)
	}

	// 2. SSH 缺少密码返回失败
	sshNoPass := engine.VerifyConnection(context.Background(), VerifyConnectionRequest{
		Target:   "ssh",
		IP:       host,
		Port:     port,
		Protocol: "ssh",
		User:     "root",
		Secret:   "",
	})
	if sshNoPass.OK {
		t.Errorf("expected SSH verify failure on empty secret, got: %+v", sshNoPass)
	}

	// 3. BMC Redfish 校验（成功与 401 认证失败）
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "admin" || p != "bmc-pass" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Members":[]}`))
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	bmcPort, _ := strconv.Atoi(u.Port())

	bmcOK := engine.VerifyConnection(context.Background(), VerifyConnectionRequest{
		Target:   "bmc",
		IP:       u.Hostname(),
		Port:     bmcPort,
		Protocol: "redfish",
		User:     "admin",
		Secret:   "bmc-pass",
	})
	if !bmcOK.OK {
		t.Errorf("expected BMC Redfish verify OK, got: %+v", bmcOK)
	}

	bmcFail := engine.VerifyConnection(context.Background(), VerifyConnectionRequest{
		Target:   "bmc",
		IP:       u.Hostname(),
		Port:     bmcPort,
		Protocol: "redfish",
		User:     "admin",
		Secret:   "wrong",
	})
	if bmcFail.OK {
		t.Errorf("expected BMC Redfish verify failure on 401, got: %+v", bmcFail)
	}
}

func TestProbeDeviceEnvironment_PersistsMCloudVersion(t *testing.T) {
	host, port, _, cleanup := startMockSSHServer(t, func(cmd string) (string, uint32) {
		switch {
		case cmd == cmdProbeArch:
			return "x86_64\n", 0
		case cmd == cmdProbeOS:
			return "PRETTY_NAME=\"openEuler 22.03\"\n", 0
		case strings.Contains(cmd, "mcloud-bin status"):
			return "WARNING: MCLOUD_HOME is not set\nV3.5.1\nstatus: Running\n", 0
		default:
			return "", 1
		}
	})
	defer cleanup()

	repo, rackID := setupEnvTestRepo(t)
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  16,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Persist-MCloud-Server",
		MgmtIP:  host,
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          port,
		SSHUser:          "root",
		SSHAuthType:      "password",
		SSHSecretMask:    "pass123",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	env, err := engine.ProbeDeviceEnvironment(context.Background(), dev.ID)
	if err != nil {
		t.Fatalf("ProbeDeviceEnvironment failed: %v", err)
	}
	if env.MCloudVersion != "V3.5.1" {
		t.Fatalf("MCloudVersion = %q, want V3.5.1", env.MCloudVersion)
	}

	rack, err := repo.GetRackByID(rackID)
	if err != nil {
		t.Fatalf("GetRackByID failed: %v", err)
	}
	var found *model.Device
	for _, d := range rack.Devices {
		if d.ID == dev.ID {
			found = d
			break
		}
	}
	if found == nil || found.Telemetry == nil || found.Telemetry.MCloudVersion != "V3.5.1" {
		t.Fatalf("expected persisted telemetry.MCloudVersion=V3.5.1 on rack device, got: %+v", found)
	}
}

func TestParseLocalLSBLKDisks_FiltersMultipathAndRemoteLUNs(t *testing.T) {
	raw := `NAME="loop0" TYPE="loop" TRAN="" SUBSYSTEMS="block" SIZE="512M" ROTA="1" MODEL=""
NAME="sda" TYPE="disk" TRAN="" SUBSYSTEMS="block:scsi:pci" SIZE="7.3T" ROTA="1" MODEL="MG08SDA800E"
NAME="sdb" TYPE="disk" TRAN="sata" SUBSYSTEMS="block:scsi:pci" SIZE="1.7T" ROTA="0" MODEL="US4A11T9SM003LX"
NAME="nvme0n1" TYPE="disk" TRAN="nvme" SUBSYSTEMS="block:nvme:pci" SIZE="1.92T" ROTA="0" MODEL="INTEL SSDPE2KX020T8"
NAME="sdc" TYPE="disk" TRAN="iscsi" SUBSYSTEMS="block:scsi" SIZE="200G" ROTA="1" MODEL="LU"
NAME="sdd" TYPE="disk" TRAN="fc" SUBSYSTEMS="block:scsi:pci" SIZE="100G" ROTA="1" MODEL="LU"
NAME="sde" TYPE="disk" TRAN="" SUBSYSTEMS="block:scsi:pci" SIZE="50G" ROTA="1" MODEL="LU"
NAME="nvme1n1" TYPE="disk" TRAN="nvme" SUBSYSTEMS="block:nvme:nvme-fabrics" SIZE="200G" ROTA="0" MODEL="MacroSAN-MDBS"
NAME="sdf" TYPE="disk" TRAN="usb" SUBSYSTEMS="block:scsi:usb:pci" SIZE="32G" ROTA="1" MODEL="USB Flash"
___MPATH___
sde
sdc
`
	disks := parseLocalLSBLKDisks(raw)
	if len(disks) != 3 {
		t.Fatalf("expected 3 local disks, got %d: %+v", len(disks), disks)
	}
	wantNames := []string{"sda", "sdb", "nvme0n1"}
	for i, w := range wantNames {
		if disks[i].Name != w {
			t.Errorf("disk[%d].Name = %q, want %q", i, disks[i].Name, w)
		}
	}
	if disks[0].Media != "HDD" || disks[1].Media != "SSD" || disks[2].Media != "SSD" {
		t.Errorf("unexpected media types: %+v", disks)
	}
}
