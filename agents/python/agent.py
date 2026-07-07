# agent.py - A server monitoring agent with background sampling.

from flask import Flask, jsonify
from flask_cors import CORS
import os
import platform
import threading
import time

import psutil

try:
    import GPUtil
    GPU_AVAILABLE = True
except ImportError:
    GPU_AVAILABLE = False

app = Flask(__name__)
CORS(app)

SAMPLE_INTERVAL_SECONDS = float(os.getenv("SAMPLE_INTERVAL_SECONDS", "5"))

_snapshot_lock = threading.Lock()
_metrics_snapshot = None
_metrics_error = None
_last_network_sample = None


def get_gpu_usage():
    """Get GPU usage statistics."""
    if not GPU_AVAILABLE:
        return {"available": False, "error": "GPUtil not installed or no GPU found"}

    try:
        gpus = GPUtil.getGPUs()
        if not gpus:
            return {"available": False, "error": "No GPUs detected"}

        gpu_data = []
        for gpu in gpus:
            gpu_data.append({
                "id": gpu.id,
                "name": gpu.name,
                "load": gpu.load * 100,
                "memory_used": gpu.memoryUsed,
                "memory_total": gpu.memoryTotal,
                "memory_percent": (gpu.memoryUsed / gpu.memoryTotal) * 100,
                "temperature": gpu.temperature
            })
        return {"available": True, "gpus": gpu_data}
    except Exception as e:
        return {"available": False, "error": str(e)}


def _counter_delta(current, previous):
    return current - previous if current >= previous else 0


def get_network_stats():
    """Get network interface statistics from the delta between sampler ticks."""
    global _last_network_sample

    try:
        now = time.time()
        current_counters = psutil.net_io_counters(pernic=True)
        previous_sample = _last_network_sample
        _last_network_sample = (now, current_counters)

        elapsed = 1
        previous_counters = {}
        if previous_sample is not None:
            previous_time, previous_counters = previous_sample
            elapsed = max(now - previous_time, 0.001)

        network_data = {}
        for interface, current in current_counters.items():
            previous = previous_counters.get(interface)

            bytes_sent_rate = 0
            bytes_recv_rate = 0
            if previous is not None:
                bytes_sent_rate = _counter_delta(current.bytes_sent, previous.bytes_sent) / elapsed
                bytes_recv_rate = _counter_delta(current.bytes_recv, previous.bytes_recv) / elapsed

            sent_mbps = round((bytes_sent_rate * 8) / (1024 * 1024), 2)
            recv_mbps = round((bytes_recv_rate * 8) / (1024 * 1024), 2)

            network_data[interface] = {
                "sent_mbps": sent_mbps,
                "recv_mbps": recv_mbps,
                "bytes_sent": current.bytes_sent,
                "bytes_recv": current.bytes_recv,
                "packets_sent": current.packets_sent,
                "packets_recv": current.packets_recv,
                "errors": current.errout + current.errin,
                "dropped": current.dropout + current.dropin
            }

        return network_data
    except Exception as e:
        return {"error": str(e)}


def collect_metrics():
    """Collect a full metrics snapshot without blocking the HTTP request path."""
    cpu_percent = psutil.cpu_percent(interval=None)
    cpu_count = psutil.cpu_count()
    cpu_freq = psutil.cpu_freq()
    cpu_load = psutil.getloadavg() if hasattr(psutil, "getloadavg") else None

    mem = psutil.virtual_memory()
    swap = psutil.swap_memory()

    disk = psutil.disk_usage("/")
    disk_io = psutil.disk_io_counters()

    boot_time = psutil.boot_time()
    uptime_seconds = time.time() - boot_time

    return {
        "timestamp": time.time(),
        "system": {
            "platform": platform.platform(),
            "hostname": platform.node(),
            "uptime_seconds": int(uptime_seconds),
            "boot_time": boot_time
        },
        "cpu": {
            "percent": cpu_percent,
            "count": cpu_count,
            "frequency_mhz": cpu_freq.current if cpu_freq else None,
            "load_average": {
                "1min": cpu_load[0] if cpu_load else None,
                "5min": cpu_load[1] if cpu_load else None,
                "15min": cpu_load[2] if cpu_load else None
            }
        },
        "memory": {
            "total_gb": round(mem.total / (1024**3), 2),
            "used_gb": round(mem.used / (1024**3), 2),
            "available_gb": round(mem.available / (1024**3), 2),
            "percent": mem.percent,
            "swap_total_gb": round(swap.total / (1024**3), 2),
            "swap_used_gb": round(swap.used / (1024**3), 2),
            "swap_percent": swap.percent
        },
        "disk": {
            "total_gb": round(disk.total / (1024**3), 2),
            "used_gb": round(disk.used / (1024**3), 2),
            "free_gb": round(disk.free / (1024**3), 2),
            "percent": disk.percent,
            "disk_io": {
                "read_mb": round(disk_io.read_bytes / (1024**2), 2) if disk_io else None,
                "write_mb": round(disk_io.write_bytes / (1024**2), 2) if disk_io else None
            }
        },
        "network": get_network_stats(),
        "gpu": get_gpu_usage()
    }


def update_metrics_snapshot():
    global _metrics_snapshot, _metrics_error

    try:
        snapshot = collect_metrics()
        error = None
    except Exception as e:
        snapshot = None
        error = str(e)

    with _snapshot_lock:
        if snapshot is not None:
            _metrics_snapshot = snapshot
            _metrics_error = None
        else:
            _metrics_error = error


def sampler_loop():
    while True:
        update_metrics_snapshot()
        time.sleep(SAMPLE_INTERVAL_SECONDS)


def start_sampler():
    psutil.cpu_percent(interval=None)
    update_metrics_snapshot()
    thread = threading.Thread(target=sampler_loop, daemon=True)
    thread.start()


@app.route("/metrics")
def get_metrics():
    with _snapshot_lock:
        snapshot = _metrics_snapshot
        error = _metrics_error

    if snapshot is None:
        return jsonify({"error": error or "metrics not ready"}), 503

    return jsonify(snapshot)


if __name__ == "__main__":
    start_sampler()
    app.run(host="0.0.0.0", port=int(os.getenv("AGENT_PORT", "5000")))
