/**
 * Behaviour shared by every page: theme, navigation, notifications,
 * dialogs, connectivity and PWA install/update.
 */

const ICONS = new URL('../assets/icons.svg', import.meta.url).pathname;

/** Inline SVG icon, hidden from assistive technology. */
export function icon(name, cls = '') {
    return `<svg class="icon ${cls}" aria-hidden="true" focusable="false"><use href="${ICONS}#i-${name}"></use></svg>`;
}

/* ---------------- Theme ---------------- */

const THEMES = [
    { id: 'system', label: 'Tema do sistema', icon: 'monitor' },
    { id: 'light', label: 'Tema claro', icon: 'sun' },
    { id: 'dark', label: 'Tema escuro', icon: 'moon' },
    { id: 'contrast', label: 'Alto contraste', icon: 'contrast' }
];
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function readTheme() {
    try { return localStorage.getItem('djen.theme') || 'system'; } catch { return 'system'; }
}

function applyTheme(choice) {
    const applied = choice === 'system' ? (darkQuery.matches ? 'dark' : 'light') : choice;
    document.documentElement.dataset.theme = applied;
    document.documentElement.dataset.themeChoice = choice;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = applied === 'light' ? '#045742' : '#0b1220';
    const btn = document.getElementById('themeToggle');
    if (btn) {
        const current = THEMES.find((t) => t.id === choice) || THEMES[0];
        const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
        btn.innerHTML = `${icon(current.icon)}<span class="visually-hidden">${current.label}. Ativar ${next.label.toLowerCase()}</span>`;
        btn.title = `${current.label} (clique para ${next.label.toLowerCase()})`;
    }
}

function initTheme() {
    applyTheme(readTheme());
    document.getElementById('themeToggle')?.addEventListener('click', () => {
        const idx = THEMES.findIndex((t) => t.id === readTheme());
        const next = THEMES[(idx + 1) % THEMES.length];
        try { localStorage.setItem('djen.theme', next.id); } catch { /* ignore */ }
        applyTheme(next.id);
        toast(`${next.label} ativado.`, 'info');
    });
    darkQuery.addEventListener('change', () => { if (readTheme() === 'system') applyTheme('system'); });
}

/* ---------------- Navigation ---------------- */

function initNav() {
    const toggle = document.getElementById('menuToggle');
    const nav = document.getElementById('primaryNav');
    if (!toggle || !nav) return;

    toggle.innerHTML = `${icon('menu')}<span class="visually-hidden">Abrir menu</span>`;
    const use = toggle.querySelector('use');
    const label = toggle.querySelector('.visually-hidden');
    // Update in place: replacing the button content would detach the click
    // target and make the outside-click handler close the menu immediately.
    const setOpen = (open) => {
        toggle.setAttribute('aria-expanded', String(open));
        nav.classList.toggle('is-open', open);
        use.setAttribute('href', `${ICONS}#i-${open ? 'x' : 'menu'}`);
        label.textContent = open ? 'Fechar menu' : 'Abrir menu';
    };
    setOpen(false);
    toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && nav.classList.contains('is-open')) { setOpen(false); toggle.focus(); }
    });
    document.addEventListener('click', (e) => {
        if (nav.classList.contains('is-open') && !nav.contains(e.target) && !toggle.contains(e.target)) setOpen(false);
    });

    // Mark the current page (WCAG 2.4.8 / eMAG 3.2).
    const here = location.pathname.split('/').pop() || 'index.html';
    for (const a of nav.querySelectorAll('a')) {
        if (a.getAttribute('href') === here) a.setAttribute('aria-current', 'page');
    }
}

/* ---------------- Toasts ---------------- */

/**
 * Short, non-blocking message. Errors use role=alert, the rest a polite region.
 * @param {string} message plain text
 * @param {'success'|'error'|'info'|'warning'} [type]
 */
export function toast(message, type = 'success', { timeout = 5000 } = {}) {
    let region = document.getElementById('toastRegion');
    if (!region) {
        region = document.createElement('div');
        region.id = 'toastRegion';
        region.className = 'toast-region';
        document.body.append(region);
    }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const iconName = { success: 'check', error: 'alert', warning: 'alert', info: 'info' }[type] || 'info';
    el.innerHTML = `${icon(iconName)}<span></span><button type="button" class="toast-close">${icon('x')}<span class="visually-hidden">Fechar aviso</span></button>`;
    el.querySelector('span').textContent = message;
    el.querySelector('.toast-close').addEventListener('click', () => el.remove());
    region.append(el);
    // WCAG 2.2.1: errors stay until dismissed; others leave after a while, but not while hovered/focused.
    if (type !== 'error') {
        let t = setTimeout(() => el.remove(), timeout);
        el.addEventListener('mouseenter', () => clearTimeout(t));
        el.addEventListener('focusin', () => clearTimeout(t));
        el.addEventListener('mouseleave', () => { t = setTimeout(() => el.remove(), timeout); });
    }
}

/* ---------------- Dialogs (native <dialog>: focus trap + Esc for free) ---------------- */

/**
 * Opens a modal dialog.
 * @param {{title: string, body?: string|Node, actions?: {label: string, value: any, primary?: boolean}[], input?: {label: string, value?: string, maxLength?: number}}} opts
 * @returns {Promise<any>} value of the chosen action (input text for prompts), or null
 */
export function openDialog(opts) {
    return new Promise((resolve) => {
        const dlg = document.createElement('dialog');
        dlg.className = 'dialog';
        const titleId = `dlg-${Math.random().toString(36).slice(2)}`;
        dlg.setAttribute('aria-labelledby', titleId);
        dlg.innerHTML = `
            <form method="dialog" class="dialog-inner">
                <header class="dialog-header">
                    <h2 id="${titleId}"></h2>
                    <button type="submit" value="__close" class="icon-btn" formnovalidate>${icon('x')}<span class="visually-hidden">Fechar</span></button>
                </header>
                <div class="dialog-body"></div>
                <footer class="dialog-actions"></footer>
            </form>`;
        dlg.querySelector('h2').textContent = opts.title;
        const body = dlg.querySelector('.dialog-body');
        if (typeof opts.body === 'string') {
            const p = document.createElement('p');
            p.textContent = opts.body;
            body.append(p);
        } else if (opts.body) {
            body.append(opts.body);
        }
        let input = null;
        if (opts.input) {
            const id = `${titleId}-input`;
            const wrap = document.createElement('div');
            wrap.className = 'field';
            wrap.innerHTML = `<label for="${id}"></label><input id="${id}" type="text" required autocomplete="off">`;
            wrap.querySelector('label').textContent = opts.input.label;
            input = wrap.querySelector('input');
            input.value = opts.input.value || '';
            input.maxLength = opts.input.maxLength || 120;
            body.append(wrap);
        }
        const actions = opts.actions || [{ label: 'Cancelar', value: null }, { label: 'Confirmar', value: true, primary: true }];
        const footer = dlg.querySelector('.dialog-actions');
        actions.forEach((a, i) => {
            const b = document.createElement('button');
            b.type = 'submit';
            b.value = String(i);
            b.className = `btn ${a.primary ? 'btn-primary' : 'btn-secondary'}`;
            b.textContent = a.label;
            if (a.value === null) b.formNoValidate = true;
            footer.append(b);
        });

        const opener = document.activeElement;
        dlg.addEventListener('close', () => {
            const rv = dlg.returnValue;
            dlg.remove();
            opener?.focus?.();
            if (rv === '__close' || rv === '' || rv === undefined) return resolve(null);
            const action = actions[Number(rv)];
            if (!action || action.value === null) return resolve(null);
            resolve(input ? input.value.trim() || null : action.value);
        });
        document.body.append(dlg);
        dlg.showModal();
        (input || footer.querySelector('.btn-primary') || footer.querySelector('button'))?.focus();
        if (input) input.select();
    });
}

export const confirmDialog = (title, body, okLabel = 'Confirmar') =>
    openDialog({ title, body, actions: [{ label: 'Cancelar', value: null }, { label: okLabel, value: true, primary: true }] });

/* ---------------- Clipboard / share ---------------- */

export async function copyText(text, okMessage = 'Copiado para a área de transferência.') {
    try {
        await navigator.clipboard.writeText(text);
        toast(okMessage, 'success');
        return true;
    } catch {
        toast('Não foi possível copiar automaticamente. Selecione o texto e copie manualmente.', 'error');
        return false;
    }
}

/** Uses the system share sheet on phones; falls back to copying the link. */
export async function shareLink({ title, text, url }) {
    if (navigator.share) {
        try {
            await navigator.share({ title, text, url });
            return;
        } catch (err) {
            if (err?.name === 'AbortError') return;
        }
    }
    const body = document.createElement('div');
    body.className = 'share-options';
    const enc = encodeURIComponent;
    const msg = `${text ? `${text}\n` : ''}${url}`;
    body.innerHTML = `
        <div class="field"><label for="shareUrl">Link</label><input id="shareUrl" type="url" readonly></div>
        <div class="share-grid">
            <button type="button" class="btn btn-secondary" data-act="copy">${icon('copy')} Copiar link</button>
            <a class="btn btn-secondary" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=${enc(msg)}">${icon('share')} WhatsApp<span class="visually-hidden"> (abre em nova janela)</span></a>
            <a class="btn btn-secondary" target="_blank" rel="noopener noreferrer" href="https://t.me/share/url?url=${enc(url)}&text=${enc(text || title)}">${icon('share')} Telegram<span class="visually-hidden"> (abre em nova janela)</span></a>
            <a class="btn btn-secondary" href="mailto:?subject=${enc(title)}&body=${enc(msg)}">${icon('mail')} E-mail</a>
        </div>
        <p class="hint">O link contém os filtros da busca (inclusive números de processo e nomes). Compartilhe apenas com quem pode vê-los.</p>`;
    body.querySelector('#shareUrl').value = url;
    body.querySelector('[data-act="copy"]').addEventListener('click', () => copyText(url, 'Link copiado.'));
    await openDialog({ title, body, actions: [{ label: 'Fechar', value: null }] });
}

/* ---------------- Connectivity ---------------- */

function initConnectivity() {
    const banner = document.getElementById('offlineBanner');
    if (!banner) return;
    const update = () => { banner.hidden = navigator.onLine; };
    window.addEventListener('online', () => { update(); toast('Conexão restabelecida.', 'success'); });
    window.addEventListener('offline', update);
    update();
}

/* ---------------- PWA ---------------- */

let deferredInstall = null;

function initPwa() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;

    navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname })
        .then((reg) => {
            reg.addEventListener('updatefound', () => {
                const worker = reg.installing;
                worker?.addEventListener('statechange', () => {
                    if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateNotice(worker);
                });
            });
        })
        .catch((err) => console.warn('[pwa] service worker não registrado:', err));

    // Reload only when a new version replaces an old one, not on the first install.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading || !hadController) return;
        reloading = true;
        location.reload();
    });

    const installBtn = document.getElementById('installBtn');
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstall = e;
        if (installBtn) installBtn.hidden = false;
    });
    installBtn?.addEventListener('click', async () => {
        if (!deferredInstall) return;
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
        installBtn.hidden = true;
    });
    window.addEventListener('appinstalled', () => {
        if (installBtn) installBtn.hidden = true;
        toast('Aplicativo instalado. Ele também funciona sem internet para rever consultas salvas.', 'success');
    });
}

function showUpdateNotice(worker) {
    const bar = document.createElement('div');
    bar.className = 'update-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `<span>Há uma nova versão disponível.</span><button type="button" class="btn btn-small btn-primary">${icon('refresh')} Atualizar</button>`;
    bar.querySelector('button').addEventListener('click', () => worker.postMessage({ type: 'SKIP_WAITING' }));
    document.body.append(bar);
}

/* ---------------- Boot ---------------- */

function boot() {
    initTheme();
    initNav();
    initConnectivity();
    initPwa();
    const year = document.getElementById('year');
    if (year) year.textContent = String(new Date().getFullYear());
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
