package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v3/cpu"
	"github.com/shirou/gopsutil/v3/disk"
	"github.com/shirou/gopsutil/v3/host"
	"github.com/shirou/gopsutil/v3/load"
	"github.com/shirou/gopsutil/v3/mem"
	"github.com/shirou/gopsutil/v3/net"
)

type Metrics struct {
	Timestamp int64       `json:"timestamp"`
	System    SystemInfo  `json:"system"`
	CPU       CPUInfo     `json:"cpu"`
	Memory    MemoryInfo  `json:"memory"`
	Disk      DiskInfo    `json:"disk"`
	Network   interface{} `json:"network"`
	GPU       GPUInfo     `json:"gpu"`
}

type SystemInfo struct {
	Platform      string `json:"platform"`
	Hostname      string `json:"hostname"`
	UptimeSeconds int64  `json:"uptime_seconds"`
	BootTime      int64  `json:"boot_time"`
}

type CPUInfo struct {
	Percent      float64 `json:"percent"`
	Count        int     `json:"count"`
	FrequencyMHz float64 `json:"frequency_mhz"`
	LoadAverage  LoadAvg `json:"load_average"`
}

type LoadAvg struct {
	Min1  float64 `json:"1min"`
	Min5  float64 `json:"5min"`
	Min15 float64 `json:"15min"`
}

type MemoryInfo struct {
	TotalGB     float64 `json:"total_gb"`
	UsedGB      float64 `json:"used_gb"`
	AvailableGB float64 `json:"available_gb"`
	Percent     float64 `json:"percent"`
	SwapTotalGB float64 `json:"swap_total_gb"`
	SwapUsedGB  float64 `json:"swap_used_gb"`
	SwapPercent float64 `json:"swap_percent"`
}

type DiskInfo struct {
	TotalGB float64 `json:"total_gb"`
	UsedGB  float64 `json:"used_gb"`
	FreeGB  float64 `json:"free_gb"`
	Percent float64 `json:"percent"`
	DiskIO  DiskIO  `json:"disk_io"`
}

type DiskIO struct {
	ReadMB  *float64 `json:"read_mb"`
	WriteMB *float64 `json:"write_mb"`
}

type GPUInfo struct {
	Available bool        `json:"available"`
	Error     string      `json:"error,omitempty"`
	GPUs      []GPUDevice `json:"gpus,omitempty"`
}

type GPUDevice struct {
	ID            int     `json:"id"`
	Name          string  `json:"name"`
	Load          float64 `json:"load"`
	MemoryUsed    uint64  `json:"memory_used"`
	MemoryTotal   uint64  `json:"memory_total"`
	MemoryPercent float64 `json:"memory_percent"`
	Temperature   float64 `json:"temperature"`
}

type NetworkStats struct {
	SentMbps    float64 `json:"sent_mbps"`
	RecvMbps    float64 `json:"recv_mbps"`
	BytesSent   uint64  `json:"bytes_sent"`
	BytesRecv   uint64  `json:"bytes_recv"`
	PacketsSent uint64  `json:"packets_sent"`
	PacketsRecv uint64  `json:"packets_recv"`
	Errors      uint64  `json:"errors"`
	Dropped     uint64  `json:"dropped"`
}

var (
	snapshotMu      sync.RWMutex
	metricsSnapshot *Metrics
	metricsError    string
)

func getGPUUsage() GPUInfo {
	return GPUInfo{
		Available: false,
		Error:     "GPU monitoring not implemented in Go version",
	}
}

func roundFloat(val float64, precision int) float64 {
	ratio := math.Pow(10, float64(precision))
	return math.Round(val*ratio) / ratio
}

func counterDelta(current uint64, previous uint64) uint64 {
	if current < previous {
		return 0
	}
	return current - previous
}

func sampleInterval() time.Duration {
	raw := os.Getenv("SAMPLE_INTERVAL_SECONDS")
	if raw == "" {
		return 5 * time.Second
	}

	seconds, err := strconv.ParseFloat(raw, 64)
	if err != nil || seconds <= 0 {
		return 5 * time.Second
	}

	return time.Duration(seconds * float64(time.Second))
}

func getNetworkStats(previous []net.IOCountersStat, elapsed time.Duration) (map[string]NetworkStats, []net.IOCountersStat, error) {
	current, err := net.IOCounters(true)
	if err != nil {
		return nil, previous, err
	}

	previousByName := make(map[string]net.IOCountersStat, len(previous))
	for _, item := range previous {
		previousByName[item.Name] = item
	}

	seconds := elapsed.Seconds()
	if seconds <= 0 {
		seconds = 1
	}

	stats := make(map[string]NetworkStats, len(current))
	for _, item := range current {
		previousItem, ok := previousByName[item.Name]

		var sentMbps float64
		var recvMbps float64
		if ok {
			sentBytesPerSecond := float64(counterDelta(item.BytesSent, previousItem.BytesSent)) / seconds
			recvBytesPerSecond := float64(counterDelta(item.BytesRecv, previousItem.BytesRecv)) / seconds
			sentMbps = (sentBytesPerSecond * 8) / (1024 * 1024)
			recvMbps = (recvBytesPerSecond * 8) / (1024 * 1024)
		}

		stats[item.Name] = NetworkStats{
			SentMbps:    roundFloat(sentMbps, 2),
			RecvMbps:    roundFloat(recvMbps, 2),
			BytesSent:   item.BytesSent,
			BytesRecv:   item.BytesRecv,
			PacketsSent: item.PacketsSent,
			PacketsRecv: item.PacketsRecv,
			Errors:      item.Errout + item.Errin,
			Dropped:     item.Dropout + item.Dropin,
		}
	}

	return stats, current, nil
}

func getMetrics(previousNetwork []net.IOCountersStat, elapsed time.Duration) (*Metrics, []net.IOCountersStat, error) {
	cpuPercent, err := cpu.Percent(0, false)
	if err != nil {
		return nil, previousNetwork, err
	}

	cpuCount, err := cpu.Counts(true)
	if err != nil {
		return nil, previousNetwork, err
	}

	cpuFreq, err := cpu.Info()
	if err != nil {
		cpuFreq = nil
	}

	loadAvg, err := load.Avg()
	if err != nil {
		loadAvg = &load.AvgStat{}
	}

	memInfo, err := mem.VirtualMemory()
	if err != nil {
		return nil, previousNetwork, err
	}

	swap, err := mem.SwapMemory()
	if err != nil {
		return nil, previousNetwork, err
	}

	diskUsage, err := disk.Usage("/")
	if err != nil {
		return nil, previousNetwork, err
	}

	diskIO, err := disk.IOCounters()
	if err != nil {
		diskIO = map[string]disk.IOCountersStat{}
	}

	networkStats, nextNetwork, err := getNetworkStats(previousNetwork, elapsed)
	if err != nil {
		networkStats = map[string]NetworkStats{}
		nextNetwork = previousNetwork
	}

	bootTime, err := host.BootTime()
	if err != nil {
		return nil, nextNetwork, err
	}

	hostInfo, err := host.Info()
	if err != nil {
		return nil, nextNetwork, err
	}

	var readMB, writeMB *float64
	for _, io := range diskIO {
		if io.ReadBytes > 0 {
			val := roundFloat(float64(io.ReadBytes)/(1024*1024), 2)
			readMB = &val
		}
		if io.WriteBytes > 0 {
			val := roundFloat(float64(io.WriteBytes)/(1024*1024), 2)
			writeMB = &val
		}
		break
	}

	var freqMHz float64
	if len(cpuFreq) > 0 {
		freqMHz = float64(cpuFreq[0].Mhz)
	}

	var percent float64
	if len(cpuPercent) > 0 {
		percent = roundFloat(cpuPercent[0], 2)
	}

	now := time.Now()
	metrics := &Metrics{
		Timestamp: now.Unix(),
		System: SystemInfo{
			Platform:      runtime.GOOS,
			Hostname:      hostInfo.Hostname,
			UptimeSeconds: now.Unix() - int64(bootTime),
			BootTime:      int64(bootTime),
		},
		CPU: CPUInfo{
			Percent:      percent,
			Count:        cpuCount,
			FrequencyMHz: freqMHz,
			LoadAverage: LoadAvg{
				Min1:  roundFloat(loadAvg.Load1, 2),
				Min5:  roundFloat(loadAvg.Load5, 2),
				Min15: roundFloat(loadAvg.Load15, 2),
			},
		},
		Memory: MemoryInfo{
			TotalGB:     roundFloat(float64(memInfo.Total)/(1024*1024*1024), 2),
			UsedGB:      roundFloat(float64(memInfo.Used)/(1024*1024*1024), 2),
			AvailableGB: roundFloat(float64(memInfo.Available)/(1024*1024*1024), 2),
			Percent:     roundFloat(memInfo.UsedPercent, 2),
			SwapTotalGB: roundFloat(float64(swap.Total)/(1024*1024*1024), 2),
			SwapUsedGB:  roundFloat(float64(swap.Used)/(1024*1024*1024), 2),
			SwapPercent: roundFloat(swap.UsedPercent, 2),
		},
		Disk: DiskInfo{
			TotalGB: roundFloat(float64(diskUsage.Total)/(1024*1024*1024), 2),
			UsedGB:  roundFloat(float64(diskUsage.Used)/(1024*1024*1024), 2),
			FreeGB:  roundFloat(float64(diskUsage.Free)/(1024*1024*1024), 2),
			Percent: roundFloat(diskUsage.UsedPercent, 2),
			DiskIO: DiskIO{
				ReadMB:  readMB,
				WriteMB: writeMB,
			},
		},
		Network: networkStats,
		GPU:     getGPUUsage(),
	}

	return metrics, nextNetwork, nil
}

func collectAndStore(previousNetwork []net.IOCountersStat, lastSample time.Time) ([]net.IOCountersStat, time.Time) {
	now := time.Now()
	elapsed := now.Sub(lastSample)
	if lastSample.IsZero() {
		elapsed = time.Second
	}

	metrics, nextNetwork, err := getMetrics(previousNetwork, elapsed)

	snapshotMu.Lock()
	defer snapshotMu.Unlock()
	if err != nil {
		metricsError = err.Error()
		return previousNetwork, now
	}

	metricsSnapshot = metrics
	metricsError = ""
	return nextNetwork, now
}

func startSampler() {
	previousNetwork, lastSample := collectAndStore(nil, time.Time{})
	interval := sampleInterval()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for range ticker.C {
			previousNetwork, lastSample = collectAndStore(previousNetwork, lastSample)
		}
	}()
}

func metricsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Content-Type", "application/json")

	snapshotMu.RLock()
	snapshot := metricsSnapshot
	errMessage := metricsError
	snapshotMu.RUnlock()

	if snapshot == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		if errMessage == "" {
			errMessage = "metrics not ready"
		}
		json.NewEncoder(w).Encode(map[string]string{"error": errMessage})
		return
	}

	json.NewEncoder(w).Encode(snapshot)
}

func main() {
	http.HandleFunc("/metrics", metricsHandler)
	startSampler()

	port := os.Getenv("AGENT_PORT")
	if port == "" {
		port = "5000"
	}

	fmt.Printf("Server monitoring agent starting on port %s...\n", port)
	fmt.Printf("Metrics endpoint: http://localhost:%s/metrics\n", port)

	log.Fatal(http.ListenAndServe(":"+port, nil))
}
