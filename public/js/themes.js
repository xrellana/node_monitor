(function (rootScope) {
    'use strict';

    const STORAGE_KEY = 'theme-preference';
    const SYSTEM_PREFERENCE = 'system';

    // Single source of truth for built-in themes. Adding an entry here alongside
    // its [data-theme="<id>"] token block in src/css/app.css automatically adds
    // it to the homepage theme picker and one-click cycle order.
    const THEMES = Object.freeze([
        Object.freeze({
            id: 'light',
            name: 'Paper',
            subtitle: 'Warm archival',
            scheme: 'light',
            preview: Object.freeze({
                paper: '#edebe4',
                panel: '#f7f6f2',
                rule: '#c3bdac',
                ink: '#1b1a16',
                ok: '#5d7c33',
                warn: '#a97812',
                crit: '#a5382a'
            })
        }),
        Object.freeze({
            id: 'blueprint',
            name: 'Blueprint',
            subtitle: 'Drafting sheet',
            scheme: 'light',
            preview: Object.freeze({
                paper: '#e6eef7',
                panel: '#f4f8fc',
                rule: '#9fb7d1',
                ink: '#10253f',
                ok: '#1d7a56',
                warn: '#b56d12',
                crit: '#c23939'
            })
        }),
        Object.freeze({
            id: 'dark',
            name: 'Obsidian',
            subtitle: 'Matte graphite',
            scheme: 'dark',
            preview: Object.freeze({
                paper: '#100f0d',
                panel: '#1a1917',
                rule: '#3d3b34',
                ink: '#eae7dd',
                ok: '#9bbb6b',
                warn: '#e0b45a',
                crit: '#de7259'
            })
        }),
        Object.freeze({
            id: 'nord',
            name: 'Nordic',
            subtitle: 'Arctic slate',
            scheme: 'dark',
            preview: Object.freeze({
                paper: '#0f141b',
                panel: '#161d27',
                rule: '#36485f',
                ink: '#e2ebf5',
                ok: '#4ec9a0',
                warn: '#ebb352',
                crit: '#ef6f6c'
            })
        }),
        Object.freeze({
            id: 'phosphor',
            name: 'Phosphor',
            subtitle: 'CRT terminal',
            scheme: 'dark',
            preview: Object.freeze({
                paper: '#080f0a',
                panel: '#0e1811',
                rule: '#2c4d36',
                ink: '#c6f6d5',
                ok: '#4ade80',
                warn: '#eab308',
                crit: '#f87171'
            })
        }),
        Object.freeze({
            id: 'amber',
            name: 'Amber',
            subtitle: 'Mainframe console',
            scheme: 'dark',
            preview: Object.freeze({
                paper: '#120d08',
                panel: '#1c150d',
                rule: '#473624',
                ink: '#f6dcb4',
                ok: '#9bc963',
                warn: '#f5b041',
                crit: '#ec6b52'
            })
        })
    ]);

    const THEME_MAP = new Map(THEMES.map((theme) => [theme.id, theme]));

    function normalizePreference(value) {
        if (value === SYSTEM_PREFERENCE) return SYSTEM_PREFERENCE;
        return THEME_MAP.has(value) ? value : SYSTEM_PREFERENCE;
    }

    function resolveTheme(preference, prefersDark) {
        const normalized = normalizePreference(preference);
        if (normalized === SYSTEM_PREFERENCE) {
            return prefersDark ? 'dark' : 'light';
        }
        return normalized;
    }

    function getThemeMeta(themeId) {
        return THEME_MAP.get(themeId) || THEMES[0];
    }

    function getNextThemeId(currentThemeId) {
        const currentIndex = THEMES.findIndex((theme) => theme.id === currentThemeId);
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % THEMES.length;
        return THEMES[nextIndex].id;
    }

    const exported = {
        STORAGE_KEY,
        SYSTEM_PREFERENCE,
        THEMES,
        normalizePreference,
        resolveTheme,
        getThemeMeta,
        getNextThemeId
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }

    // Stop here when imported in Node tests without a DOM.
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
    }

    const docRoot = document.documentElement;
    const media = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : { matches: false };

    function readStoredPreference() {
        try {
            return normalizePreference(window.localStorage.getItem(STORAGE_KEY) || SYSTEM_PREFERENCE);
        } catch (error) {
            return SYSTEM_PREFERENCE;
        }
    }

    function applyTheme(preference) {
        const normalized = normalizePreference(preference);
        const resolved = resolveTheme(normalized, Boolean(media.matches));
        const meta = getThemeMeta(resolved);

        docRoot.dataset.themePreference = normalized;
        docRoot.setAttribute('data-theme', meta.id);
        docRoot.setAttribute('data-color-scheme', meta.scheme);

        document.dispatchEvent(new CustomEvent('theme-preference-change', {
            detail: {
                preference: normalized,
                theme: meta.id,
                scheme: meta.scheme,
                meta
            }
        }));

        return { preference: normalized, theme: meta.id, scheme: meta.scheme, meta };
    }

    function setPreference(preference) {
        const normalized = normalizePreference(preference);
        try {
            window.localStorage.setItem(STORAGE_KEY, normalized);
        } catch (error) {
            // Ignore storage failures and keep the selection in memory.
        }
        return applyTheme(normalized);
    }

    function getPreference() {
        return normalizePreference(docRoot.dataset.themePreference || SYSTEM_PREFERENCE);
    }

    function getResolvedTheme() {
        return resolveTheme(getPreference(), Boolean(media.matches));
    }

    function cycleTheme() {
        const nextId = getNextThemeId(getResolvedTheme());
        return setPreference(nextId);
    }

    // Apply immediately in <head> before first paint to prevent a theme flash.
    applyTheme(readStoredPreference());

    const handleSystemChange = () => {
        if (getPreference() === SYSTEM_PREFERENCE) {
            applyTheme(SYSTEM_PREFERENCE);
        }
    };

    if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', handleSystemChange);
    } else if (typeof media.addListener === 'function') {
        media.addListener(handleSystemChange);
    }

    window.addEventListener('storage', (event) => {
        if (event.key === STORAGE_KEY) {
            applyTheme(event.newValue || SYSTEM_PREFERENCE);
        }
    });

    const controls = {
        themes: THEMES,
        storageKey: STORAGE_KEY,
        getPreference,
        getResolvedTheme,
        getThemeMeta,
        setPreference,
        cycleTheme
    };

    rootScope.__themeControls = controls;

    function createThemeOptionButton(theme) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'theme-option';
        button.setAttribute('role', 'menuitemradio');
        button.setAttribute('aria-checked', 'false');
        button.dataset.themeOption = theme.id;

        const preview = document.createElement('span');
        preview.className = 'theme-option__preview';
        preview.setAttribute('aria-hidden', 'true');
        preview.style.setProperty('--swatch-paper', theme.preview.paper);
        preview.style.setProperty('--swatch-panel', theme.preview.panel);
        preview.style.setProperty('--swatch-rule', theme.preview.rule);
        preview.style.setProperty('--swatch-ink', theme.preview.ink);
        preview.style.setProperty('--swatch-ok', theme.preview.ok);
        preview.style.setProperty('--swatch-warn', theme.preview.warn);
        preview.style.setProperty('--swatch-crit', theme.preview.crit);

        const panel = document.createElement('span');
        panel.className = 'theme-option__panel';

        const bar = document.createElement('span');
        bar.className = 'theme-option__bar';

        const warnDot = document.createElement('span');
        warnDot.className = 'theme-option__dot';

        const critDot = document.createElement('span');
        critDot.className = 'theme-option__dot theme-option__dot--crit';

        panel.appendChild(bar);
        panel.appendChild(warnDot);
        panel.appendChild(critDot);
        preview.appendChild(panel);

        const row = document.createElement('span');
        row.className = 'theme-option__row';

        const name = document.createElement('span');
        name.className = 'theme-option__name';
        name.textContent = theme.name;

        const badge = document.createElement('span');
        badge.className = 'theme-option__badge';
        badge.textContent = theme.scheme;

        row.appendChild(name);
        row.appendChild(badge);

        const sub = document.createElement('span');
        sub.className = 'theme-option__sub';
        sub.textContent = theme.subtitle;

        button.appendChild(preview);
        button.appendChild(row);
        button.appendChild(sub);

        return button;
    }

    function initThemePicker() {
        const picker = document.getElementById('theme-picker');
        const trigger = document.getElementById('theme-trigger');
        const cycleBtn = document.getElementById('theme-cycle-btn');
        const menu = document.getElementById('theme-menu');
        const optionsGrid = document.getElementById('theme-options');
        const systemBtn = document.getElementById('theme-system-btn');
        if (!picker || !trigger || !menu || !optionsGrid) return;

        const swatchChips = trigger.querySelectorAll('[data-swatch-chip]');
        const triggerLabel = trigger.querySelector('[data-theme-label]');
        const menuStatus = menu.querySelector('[data-theme-status]');

        optionsGrid.textContent = '';
        THEMES.forEach((theme) => {
            optionsGrid.appendChild(createThemeOptionButton(theme));
        });

        const getAllOptions = () => Array.from(menu.querySelectorAll('[data-theme-option]'));

        const setMenuOpen = (open, { focusActive = false, returnFocus = false } = {}) => {
            menu.hidden = !open;
            trigger.setAttribute('aria-expanded', String(open));
            if (open && focusActive) {
                const active = menu.querySelector('[data-theme-option][aria-checked="true"]') || getAllOptions()[0];
                if (active) active.focus();
            } else if (!open && returnFocus) {
                trigger.focus();
            }
        };

        const syncUI = () => {
            const preference = getPreference();
            const resolved = getResolvedTheme();
            const meta = getThemeMeta(resolved);
            const nextMeta = getThemeMeta(getNextThemeId(resolved));

            if (swatchChips.length >= 3) {
                swatchChips[0].style.backgroundColor = meta.preview.paper;
                swatchChips[1].style.backgroundColor = meta.preview.ink;
                swatchChips[2].style.backgroundColor = meta.preview.ok;
            }

            if (triggerLabel) {
                triggerLabel.textContent = preference === SYSTEM_PREFERENCE ? 'Auto' : meta.name;
            }

            trigger.title = preference === SYSTEM_PREFERENCE
                ? `Theme: System (${meta.name})`
                : `Theme: ${meta.name}`;

            if (cycleBtn) {
                cycleBtn.title = `Switch theme to ${nextMeta.name}`;
                cycleBtn.setAttribute('aria-label', `Switch theme to ${nextMeta.name}`);
            }

            if (menuStatus) {
                menuStatus.textContent = preference === SYSTEM_PREFERENCE
                    ? `AUTO · ${meta.name.toUpperCase()}`
                    : `${meta.name.toUpperCase()} · ${meta.scheme.toUpperCase()}`;
            }

            getAllOptions().forEach((option) => {
                const isSelected = option.dataset.themeOption === preference;
                option.setAttribute('aria-checked', String(isSelected));
            });

            if (systemBtn) {
                const systemSub = systemBtn.querySelector('[data-system-current]');
                if (systemSub) {
                    const systemMeta = getThemeMeta(resolveTheme(SYSTEM_PREFERENCE, Boolean(media.matches)));
                    systemSub.textContent = `Follow OS (${systemMeta.name})`;
                }
            }
        };

        trigger.addEventListener('click', (event) => {
            event.stopPropagation();
            const isOpen = !menu.hidden;
            setMenuOpen(!isOpen, { focusActive: !isOpen });
        });

        if (cycleBtn) {
            cycleBtn.addEventListener('click', () => {
                cycleTheme();
                if (!menu.hidden) setMenuOpen(false);
            });
        }

        menu.addEventListener('click', (event) => {
            const option = event.target.closest('[data-theme-option]');
            if (!option) return;
            setPreference(option.dataset.themeOption);
            setMenuOpen(false, { returnFocus: true });
        });

        menu.addEventListener('keydown', (event) => {
            const options = getAllOptions();
            if (options.length === 0) return;

            const currentIndex = options.indexOf(document.activeElement);

            if (event.key === 'Escape') {
                event.preventDefault();
                setMenuOpen(false, { returnFocus: true });
                return;
            }

            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                event.preventDefault();
                const next = options[(currentIndex + 1) % options.length];
                next.focus();
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                event.preventDefault();
                const prev = options[(currentIndex - 1 + options.length) % options.length];
                prev.focus();
            } else if (event.key === 'Home') {
                event.preventDefault();
                options[0].focus();
            } else if (event.key === 'End') {
                event.preventDefault();
                options[options.length - 1].focus();
            }
        });

        document.addEventListener('click', (event) => {
            if (!menu.hidden && !picker.contains(event.target)) {
                setMenuOpen(false);
            }
        });

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !menu.hidden) {
                setMenuOpen(false, { returnFocus: true });
            }
        });

        document.addEventListener('theme-preference-change', syncUI);
        syncUI();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initThemePicker, { once: true });
    } else {
        initThemePicker();
    }
})(typeof window !== 'undefined' ? window : globalThis);
