const UPDATE_INTERVAL_MS = 10000;

const TOAST_VARIANTS = {
    success: 'toast-item toast-item--success',
    error: 'toast-item toast-item--error',
    info: 'toast-item'
};

const EM_DASH = '—';

// Mirrors the check in routes/metrics.js. The proxy already rejects malformed
// payloads, but the row must never render an unreadable response as healthy
// even if it reaches the browser some other way.
const REQUIRED_METRIC_FIELDS = [
    ['system', 'uptime_seconds'],
    ['cpu', 'percent'],
    ['memory', 'percent'],
    ['disk', 'percent']
];

function isNumeric(value) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string' && value.trim() !== '') return Number.isFinite(Number(value));
    return false;
}

function findMissingMetricFields(payload) {
    const allFields = REQUIRED_METRIC_FIELDS.map(([group, key]) => `${group}.${key}`);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return allFields;
    }

    return REQUIRED_METRIC_FIELDS
        .filter(([group, key]) => {
            const section = payload[group];
            if (!section || typeof section !== 'object') return true;
            return !isNumeric(section[key]);
        })
        .map(([group, key]) => `${group}.${key}`);
}

// Returns a finite number or null, so every formatter below has one thing to
// branch on instead of juggling undefined / NaN / numeric strings.
function toNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
}

function formatUsage(used, total, unit = 'GB') {
    const u = toNumber(used);
    const t = toNumber(total);
    if (u === null || t === null) return EM_DASH;
    return `${u.toFixed(1)} / ${t.toFixed(1)} ${unit}`;
}

function formatUptime(seconds) {
    const total = toNumber(seconds);
    if (total === null) return EM_DASH;

    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    if (days > 0) return `${days}d ${hours}h`;

    const minutes = Math.floor((total % 3600) / 60);
    return `${hours}h ${minutes}m`;
}

// Not every platform reports a load average — Windows agents send nulls — so an
// absent reading is rendered as absent rather than as zero.
function formatLoad(load) {
    if (!load) return EM_DASH;
    const values = ['1min', '5min', '15min'].map((key) => toNumber(load[key]));
    if (values.some((value) => value === null)) return EM_DASH;
    return values.map((value) => value.toFixed(2)).join('  ');
}

function formatCpuDetail(cpu) {
    const parts = [];
    const cores = toNumber(cpu?.count);
    if (cores !== null) parts.push(`${cores} ${cores === 1 ? 'core' : 'cores'}`);

    const mhz = toNumber(cpu?.frequency_mhz);
    if (mhz !== null && mhz > 0) parts.push(`${(mhz / 1000).toFixed(1)} GHz`);

    return parts.length > 0 ? parts.join(' · ') : EM_DASH;
}

function formatThroughput(network) {
    const interfaces = Object.values(network || {});
    if (interfaces.length === 0 || interfaces[0]?.error) return EM_DASH;

    const sent = interfaces.reduce((sum, i) => sum + (toNumber(i.sent_mbps) ?? 0), 0);
    const recv = interfaces.reduce((sum, i) => sum + (toNumber(i.recv_mbps) ?? 0), 0);
    return `↑ ${sent.toFixed(1)}  ↓ ${recv.toFixed(1)} Mbps`;
}

class ServerMonitor {
    constructor() {
        this.servers = new Map();
        this.updateTimer = null;
        this.inFlight = false;

        this.container = document.getElementById('servers-container');
        this.emptyState = document.getElementById('empty-state');
        this.cardTemplate = document.getElementById('server-card-template');
        this.toastContainer = document.getElementById('toast-container');
        this.summary = {
            total: document.querySelector('[data-summary="total"]'),
            live: document.querySelector('[data-summary="live"]'),
            degraded: document.querySelector('[data-summary="degraded"]'),
            swept: document.querySelector('[data-summary="swept"]')
        };

        this.addModal = document.getElementById('add-server-modal');
        this.addForm = document.getElementById('add-server-form');
        this.addError = document.getElementById('add-server-error');
        this.addSubmit = document.getElementById('add-server-submit');
        this.confirmModal = document.getElementById('confirm-modal');
        this.confirmResolve = null;

        this.init();
    }

    init() {
        this.setupEventListeners();
        this.hydrate();
    }

    /* ----------------------------------------------------------------------
       Bootstrapping
       ------------------------------------------------------------------- */

    // The server list is inlined by the template, so the first paint already
    // shows the right shell instead of flashing an empty list.
    readBootstrapServers() {
        const node = document.getElementById('bootstrap-servers');
        if (!node) return null;
        try {
            const parsed = JSON.parse(node.textContent || '[]');
            return Array.isArray(parsed) ? parsed : null;
        } catch (error) {
            console.warn('Could not parse bootstrapped server list:', error);
            return null;
        }
    }

    async hydrate() {
        const bootstrapped = this.readBootstrapServers();
        if (bootstrapped) {
            this.renderServers(bootstrapped);
            return;
        }
        await this.loadServers();
    }

    async loadServers() {
        try {
            const response = await fetch('/api/servers');
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            this.renderServers(await response.json());
        } catch (error) {
            console.error('Failed to load servers:', error);
            this.toast('Could not load the server list.', 'error');
            this.updateEmptyState();
        }
    }

    renderServers(servers) {
        this.stopMonitoring();
        this.container.innerHTML = '';
        this.servers.clear();

        servers.forEach((server, index) => this.registerServer(server, index));

        this.updateEmptyState();
        this.startMonitoring();
    }

    registerServer(server, index = 0) {
        const card = this.createServerCard(server, index);
        this.container.appendChild(card);
        this.servers.set(server.id, { ...server, element: card });
        return card;
    }

    updateEmptyState() {
        const isEmpty = this.servers.size === 0;
        this.emptyState.classList.toggle('hidden', !isEmpty);
        this.container.classList.toggle('hidden', isEmpty);
        this.updateSummary();
    }

    /* ----------------------------------------------------------------------
       Fleet summary
       Derived from the rows themselves, so the totals can never disagree with
       what is on screen.
       ------------------------------------------------------------------- */

    updateSummary() {
        const statuses = Array.from(this.servers.values(), (s) => s.element.dataset.status);
        const live = statuses.filter((status) => status === 'online').length;
        const degraded = statuses.filter((status) => status === 'error' || status === 'invalid').length;

        if (this.summary.total) this.summary.total.textContent = String(statuses.length);
        if (this.summary.live) this.summary.live.textContent = String(live);
        if (this.summary.degraded) {
            this.summary.degraded.textContent = String(degraded);
            this.summary.degraded.dataset.tone = degraded > 0 ? 'crit' : 'neutral';
        }
    }

    markSweep() {
        if (this.summary.swept) {
            this.summary.swept.textContent = new Date().toLocaleTimeString();
        }
    }

    /* ----------------------------------------------------------------------
       Feedback: toasts and a real confirmation dialog
       ------------------------------------------------------------------- */

    toast(message, type = 'info') {
        const node = document.createElement('div');
        node.className = TOAST_VARIANTS[type] || TOAST_VARIANTS.info;
        node.textContent = message;
        this.toastContainer.appendChild(node);
        setTimeout(() => node.remove(), 4000);
    }

    askConfirm(message) {
        const messageEl = this.confirmModal.querySelector('[data-field="confirm-message"]');
        messageEl.textContent = message;

        return new Promise((resolve) => {
            this.confirmResolve = resolve;
            this.confirmModal.showModal();
        });
    }

    settleConfirm(result) {
        const resolve = this.confirmResolve;
        this.confirmResolve = null;
        if (this.confirmModal.open) this.confirmModal.close();
        if (resolve) resolve(result);
    }

    /* ----------------------------------------------------------------------
       Event wiring
       ------------------------------------------------------------------- */

    setupEventListeners() {
        document.querySelectorAll('[data-action="open-add-server"]').forEach((btn) => {
            btn.addEventListener('click', () => this.openAddModal());
        });
        document.getElementById('add-server-btn').addEventListener('click', () => this.openAddModal());

        this.addModal.querySelectorAll('[data-action="close-modal"]').forEach((btn) => {
            btn.addEventListener('click', () => this.addModal.close());
        });
        this.addForm.addEventListener('submit', (e) => this.handleAddServer(e));

        this.confirmModal.querySelector('[data-action="confirm-accept"]')
            .addEventListener('click', () => this.settleConfirm(true));
        this.confirmModal.querySelector('[data-action="confirm-cancel"]')
            .addEventListener('click', () => this.settleConfirm(false));
        // Covers Escape and backdrop dismissal, which close the dialog natively.
        this.confirmModal.addEventListener('close', () => this.settleConfirm(false));
    }

    openAddModal() {
        this.hideAddError();
        this.addForm.reset();
        this.addModal.showModal();
        this.addModal.querySelector('#server-name').focus();
    }

    showAddError(message) {
        this.addError.textContent = message;
        this.addError.classList.remove('hidden');
    }

    hideAddError() {
        this.addError.textContent = '';
        this.addError.classList.add('hidden');
    }

    async handleAddServer(event) {
        event.preventDefault();
        this.hideAddError();

        const name = document.getElementById('server-name').value.trim();
        const url = document.getElementById('server-url').value.trim();
        if (!name || !url) return;

        this.addSubmit.disabled = true;
        try {
            const response = await fetch('/api/servers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, url })
            });

            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                this.showAddError(payload.error || `Could not add the server (HTTP ${response.status}).`);
                return;
            }

            const created = await response.json();
            this.registerServer(created);
            this.updateEmptyState();
            this.startMonitoring();
            this.addModal.close();
            this.toast(`${created.name} added.`, 'success');
            this.refreshServer(created.id);
        } catch (error) {
            console.error('Error adding server:', error);
            this.showAddError('Network error while contacting the dashboard API.');
        } finally {
            this.addSubmit.disabled = false;
        }
    }

    /* ----------------------------------------------------------------------
       Rows
       ------------------------------------------------------------------- */

    createServerCard(server, index = 0) {
        if (!this.cardTemplate) {
            throw new Error('Missing #server-card-template in page');
        }

        const card = this.cardTemplate.content.firstElementChild.cloneNode(true);
        card.dataset.serverId = server.id;
        // Drives the staggered reveal, so the fleet resolves top to bottom.
        card.style.setProperty('--i', String(index));
        card.querySelector('[data-field="server-name"]').textContent = server.name;
        card.querySelector('[data-field="server-url"]').textContent = server.url;

        const removeBtn = card.querySelector('[data-action="remove-server"]');
        removeBtn.setAttribute('aria-label', `Remove ${server.name}`);
        removeBtn.setAttribute('title', `Remove ${server.name}`);
        removeBtn.addEventListener('click', () => this.removeServer(server.id));

        return card;
    }

    async removeServer(serverId) {
        const server = this.servers.get(serverId);
        if (!server) return;

        const confirmed = await this.askConfirm(`Stop monitoring "${server.name}"? This cannot be undone.`);
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/servers/${serverId}`, { method: 'DELETE' });
            if (!response.ok) {
                this.toast('Failed to remove the server.', 'error');
                return;
            }

            server.element.remove();
            this.servers.delete(serverId);
            this.updateEmptyState();
            if (this.servers.size === 0) this.stopMonitoring();
            this.toast(`${server.name} removed.`, 'success');
        } catch (error) {
            console.error('Error removing server:', error);
            this.toast('Network error while removing the server.', 'error');
        }
    }

    setStatus(serverId, status) {
        const server = this.servers.get(serverId);
        if (!server) return;
        server.element.dataset.status = status;
        this.updateSummary();
    }

    /* ----------------------------------------------------------------------
       Metrics
       ------------------------------------------------------------------- */

    async refreshServer(serverId) {
        const server = this.servers.get(serverId);
        if (!server) return;

        try {
            const response = await fetch(`/api/metrics/${serverId}`);
            const payload = await response.json().catch(() => null);

            if (!response.ok) {
                throw Object.assign(
                    new Error(payload?.error || `HTTP ${response.status}`),
                    { statusKind: payload?.reason === 'invalid_payload' ? 'invalid' : 'error' }
                );
            }

            const missing = findMissingMetricFields(payload);
            if (missing.length > 0) {
                throw Object.assign(
                    new Error(`Malformed metrics payload (missing or non-numeric: ${missing.join(', ')})`),
                    { statusKind: 'invalid' }
                );
            }

            this.updateServerDisplay(serverId, payload);
        } catch (error) {
            console.error(`Failed to fetch ${server.name}:`, error);
            this.showError(serverId, error.message, error.statusKind || 'error');
        }
    }

    updateServerDisplay(serverId, data) {
        const server = this.servers.get(serverId);
        if (!server) return;

        const element = server.element;
        const field = (metric) => element.querySelector(`[data-metric="${metric}"]`);

        const updateText = (metric, value) => {
            const el = field(metric);
            if (el) el.textContent = value ?? EM_DASH;
        };

        const updateGauge = (metric, value) => {
            const fill = field(`${metric}-fill`);
            const label = field(metric);
            if (!fill || !label) return;

            const numeric = toNumber(value);
            if (numeric === null) {
                label.textContent = 'n/a';
                fill.style.width = '0%';
                delete fill.dataset.level;
                return;
            }

            const percentage = Math.min(Math.max(numeric, 0), 100);
            fill.style.width = `${percentage}%`;
            label.textContent = `${percentage.toFixed(1)}%`;
            // Thresholds resolve to theme colours in CSS via data-level, so they
            // stay correct in both light and dark mode. 85% matches the redline
            // drawn on the gauge.
            fill.dataset.level = percentage > 85 ? 'crit' : percentage > 60 ? 'warn' : 'ok';
        };

        updateGauge('cpu-percent', data.cpu?.percent);
        updateText('cpu-detail', formatCpuDetail(data.cpu));

        updateGauge('mem-percent', data.memory?.percent);
        updateText('mem-detail', formatUsage(data.memory?.used_gb, data.memory?.total_gb));

        updateGauge('disk-percent', data.disk?.percent);
        updateText('disk-detail', formatUsage(data.disk?.used_gb, data.disk?.total_gb));

        // A host with swap turned off reports a zero-byte pool; say so instead of
        // drawing a reassuring empty gauge.
        const swapTotal = toNumber(data.memory?.swap_total_gb);
        if (swapTotal !== null && swapTotal === 0) {
            updateGauge('swap-percent', 0);
            updateText('swap-detail', 'disabled');
        } else {
            updateGauge('swap-percent', data.memory?.swap_percent);
            updateText('swap-detail', formatUsage(data.memory?.swap_used_gb, data.memory?.swap_total_gb));
        }

        updateText('load', formatLoad(data.cpu?.load_average));
        updateText('net', formatThroughput(data.network));
        updateText('uptime', formatUptime(data.system?.uptime_seconds));

        this.renderGpus(element, data.gpu);

        updateText('last-update', new Date().toLocaleTimeString());
        const wrap = field('last-update-wrap');
        // Drop any tooltip left over from an earlier failure, otherwise a
        // recovered server keeps reporting a stale error on hover.
        if (wrap) wrap.removeAttribute('title');
        this.setStatus(serverId, 'online');
    }

    renderGpus(element, gpu) {
        const container = element.querySelector('[data-metric="gpu-container"]');
        const details = element.querySelector('[data-metric="gpu-details"]');
        if (!container || !details) return;

        const gpus = gpu?.available ? gpu.gpus ?? [] : [];
        container.classList.toggle('hidden', gpus.length === 0);
        details.textContent = '';

        gpus.forEach((entry) => {
            const chip = document.createElement('span');
            chip.className = 'chip';

            const name = document.createElement('span');
            name.className = 'chip__name';
            name.textContent = entry.name ?? 'GPU';
            chip.appendChild(name);

            const readings = [];
            const load = toNumber(entry.load);
            if (load !== null) readings.push(`${load.toFixed(0)}%`);
            const temp = toNumber(entry.temperature);
            if (temp !== null) readings.push(`${temp}°C`);
            const usedMb = toNumber(entry.memory_used);
            const totalMb = toNumber(entry.memory_total);
            if (usedMb !== null && totalMb !== null) {
                readings.push(`${(usedMb / 1024).toFixed(1)} / ${(totalMb / 1024).toFixed(1)} GB`);
            }

            if (readings.length > 0) {
                const reading = document.createElement('span');
                reading.textContent = readings.join(' · ');
                chip.appendChild(reading);
            }

            details.appendChild(chip);
        });
    }

    // A failed poll must be visible on the row itself: the status flips away from
    // "Live" and the indicator stops breathing, so stale numbers cannot read as
    // fresh. `status` is "error" for an unreachable host and "invalid" when it
    // answered with junk.
    showError(serverId, message, status = 'error') {
        const server = this.servers.get(serverId);
        if (!server) return;

        this.setStatus(serverId, status);
        const wrap = server.element.querySelector('[data-metric="last-update-wrap"]');
        if (wrap) wrap.title = `Last error: ${message}`;
    }

    /* ----------------------------------------------------------------------
       Polling
       ------------------------------------------------------------------- */

    async updateAllServers() {
        if (this.inFlight) return;
        this.inFlight = true;
        try {
            await Promise.all(Array.from(this.servers.keys(), (id) => this.refreshServer(id)));
            this.markSweep();
        } finally {
            this.inFlight = false;
        }
    }

    startMonitoring() {
        if (this.updateTimer || this.servers.size === 0) return;
        this.updateAllServers();
        this.updateTimer = setInterval(() => this.updateAllServers(), UPDATE_INTERVAL_MS);
    }

    stopMonitoring() {
        if (this.updateTimer) {
            clearInterval(this.updateTimer);
            this.updateTimer = null;
        }
    }
}

const monitor = new ServerMonitor();
