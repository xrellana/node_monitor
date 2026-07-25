const UPDATE_INTERVAL_MS = 10000;

// Full literal class names so the Tailwind/daisyUI build can see them.
const TOAST_VARIANTS = {
    success: 'alert alert-success',
    error: 'alert alert-error',
    info: 'alert alert-info'
};

// Mirrors the check in routes/metrics.js. The proxy already rejects malformed
// payloads, but the card must never render an unreadable response as healthy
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

class ServerMonitor {
    constructor() {
        this.servers = new Map();
        this.updateTimer = null;
        this.inFlight = false;

        this.container = document.getElementById('servers-container');
        this.emptyState = document.getElementById('empty-state');
        this.cardTemplate = document.getElementById('server-card-template');
        this.toastContainer = document.getElementById('toast-container');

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
    // shows the right shell instead of flashing an empty grid.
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

        servers.forEach((server) => this.registerServer(server));

        this.updateEmptyState();
        this.startMonitoring();
    }

    registerServer(server) {
        const card = this.createServerCard(server);
        this.container.appendChild(card);
        this.servers.set(server.id, { ...server, element: card });
        return card;
    }

    updateEmptyState() {
        const isEmpty = this.servers.size === 0;
        this.emptyState.classList.toggle('hidden', !isEmpty);
        this.emptyState.classList.toggle('flex', isEmpty);
        this.container.classList.toggle('hidden', isEmpty);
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
       Cards
       ------------------------------------------------------------------- */

    createServerCard(server) {
        if (!this.cardTemplate) {
            throw new Error('Missing #server-card-template in page');
        }

        const card = this.cardTemplate.content.firstElementChild.cloneNode(true);
        card.dataset.serverId = server.id;
        card.querySelector('[data-field="server-name"]').textContent = server.name;
        card.querySelector('[data-field="server-url"]').textContent = server.url;
        card.querySelector('[data-action="remove-server"]')
            .setAttribute('aria-label', `Remove ${server.name}`);
        card.querySelector('[data-action="remove-server"]')
            .addEventListener('click', () => this.removeServer(server.id));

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
        if (server) server.element.dataset.status = status;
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

        const updateProgress = (metric, value) => {
            const fill = field(`${metric}-fill`);
            const label = field(metric);
            if (!fill || !label) return;

            const numeric = Number(value);
            if (!Number.isFinite(numeric)) {
                label.textContent = '--';
                fill.style.width = '0%';
                delete fill.dataset.level;
                return;
            }

            const percentage = Math.min(Math.max(numeric, 0), 100);
            fill.style.width = `${percentage}%`;
            label.textContent = `${percentage.toFixed(1)}%`;
            // Threshold colours are applied via data-level and resolved from the
            // active daisyUI theme in CSS, so they follow light/dark correctly.
            fill.dataset.level = percentage > 85 ? 'crit' : percentage > 60 ? 'warn' : 'ok';
        };

        const updateText = (metric, value) => {
            const el = field(metric);
            if (el) el.textContent = value ?? '--';
        };

        const uptimeSeconds = Number(data.system?.uptime_seconds);
        if (Number.isFinite(uptimeSeconds)) {
            const days = Math.floor(uptimeSeconds / 86400);
            const hours = Math.floor((uptimeSeconds % 86400) / 3600);
            updateText('uptime', `${days}d ${hours}h`);
        }

        updateProgress('cpu-percent', data.cpu?.percent);
        const load = data.cpu?.load_average;
        if (load && load['1min'] !== null && load['1min'] !== undefined) {
            updateText('load1', Number(load['1min']).toFixed(2));
            updateText('load5', Number(load['5min']).toFixed(2));
            updateText('load15', Number(load['15min']).toFixed(2));
        }

        updateProgress('mem-percent', data.memory?.percent);
        updateText('mem-used', data.memory?.used_gb);
        updateText('mem-total', data.memory?.total_gb);

        if (data.memory?.swap_percent !== undefined) {
            updateProgress('swap-percent', data.memory.swap_percent);
            updateText('swap-used', data.memory.swap_used_gb);
            updateText('swap-total', data.memory.swap_total_gb);
        }

        updateProgress('disk-percent', data.disk?.percent);
        updateText('disk-used', data.disk?.used_gb);
        updateText('disk-total', data.disk?.total_gb);

        const interfaces = Object.values(data.network || {});
        if (interfaces.length > 0 && !interfaces[0].error) {
            const sent = interfaces.reduce((sum, i) => sum + (Number(i.sent_mbps) || 0), 0);
            const recv = interfaces.reduce((sum, i) => sum + (Number(i.recv_mbps) || 0), 0);
            updateText('net_up', sent.toFixed(1));
            updateText('net_down', recv.toFixed(1));
        }

        const gpuContainer = field('gpu-container');
        const gpus = data.gpu?.available ? data.gpu.gpus ?? [] : [];
        if (gpus.length > 0) {
            gpuContainer.classList.remove('hidden');
            const details = field('gpu-details');
            details.textContent = '';
            gpus.forEach((gpu) => {
                const row = document.createElement('div');
                row.className = 'rounded-lg bg-base-300/50 px-3 py-2 text-xs tabular-nums';
                row.textContent =
                    `${gpu.name} · Load ${Number(gpu.load).toFixed(1)}% · ` +
                    `${gpu.temperature}°C · ` +
                    `${(gpu.memory_used / 1024).toFixed(1)}/${(gpu.memory_total / 1024).toFixed(1)} GB`;
                details.appendChild(row);
            });
        } else {
            gpuContainer.classList.add('hidden');
        }

        updateText('last-update', new Date().toLocaleTimeString());
        const wrap = element.querySelector('[data-metric="last-update-wrap"]');
        // Drop any tooltip left over from an earlier failure, otherwise a
        // recovered server keeps reporting a stale error on hover.
        if (wrap) wrap.removeAttribute('title');
        this.setStatus(serverId, 'online');
    }

    // A failed poll must be visible on the card itself: the status flips away from
    // "Live" and the ping stops, so stale numbers cannot read as fresh. `status` is
    // "error" for an unreachable host and "invalid" when it answered with junk.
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
