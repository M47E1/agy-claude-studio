(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createChatActions(runtime) {
  const {
    forkCore, nodeContains, setTimeout, clearTimeout, getLang, uiText, resolveCascadeId,
    findHostReduxStore, SETTINGS_SEC_ID,
  } = runtime;

  // Chat links, message images, installed plugin cards and the right-hand workspace tree.
  const FILE_MENU_CLS = 'ag-cs-file-menu';
  const FILE_TOAST_CLS = 'ag-cs-file-toast';
  const MENU_FLAGS = { chat: 'fileLinkContextMenu', image: 'imageContextMenu', plugin: 'pluginCardContextMenu', tree: 'fileTreeContextMenu' };
  const menuEpoch = { chat: 0, image: 0, plugin: 0, tree: 0 };
  const pendingFileActions = new Map();
  const downloadUrls = new Map();
  let nextFileActionId = 0;
  let openFileMenu = null;
  let fileToastEl = null;
  let fileToastTimer = null;

  function menuEnabled(source, config = runtime.cfg) {
    return !runtime.destroyed && (source === 'chat' ? config.fileLinkContextMenu !== false : config[MENU_FLAGS[source]] === true);
  }

  function clearFileLinkToast() {
    if (fileToastTimer) clearTimeout(fileToastTimer);
    fileToastTimer = null;
    fileToastEl?.remove();
    fileToastEl = null;
  }

  function showFileLinkToast(source, message, isError = false) {
    if (!menuEnabled(source) || !message || !document.body) return;
    clearFileLinkToast();
    const el = document.createElement('div');
    el.className = FILE_TOAST_CLS + (isError ? ' is-error' : '');
    el.menuSource = source;
    el.setAttribute('data-ag-no-i18n', '1');
    el.setAttribute('role', 'status');
    el.textContent = message;
    document.body.appendChild(el);
    fileToastEl = el;
    fileToastTimer = setTimeout(clearFileLinkToast, 2000);
  }

  function closeFileLinkMenu() {
    if (!openFileMenu) return;
    openFileMenu.remove();
    openFileMenu = null;
    for (const [id, pending] of pendingFileActions) {
      if (pending.mode !== 'list-tools') continue;
      clearTimeout(pending.timer);
      pendingFileActions.delete(id);
    }
  }

  function releaseDownload(url) {
    clearTimeout(downloadUrls.get(url));
    downloadUrls.delete(url);
    URL.revokeObjectURL(url);
  }

  function refreshFileMenus(previous, teardown = false) {
    for (const source of Object.keys(MENU_FLAGS)) {
      if (!teardown && (!menuEnabled(source, previous) || menuEnabled(source))) continue;
      menuEpoch[source]++;
      if (openFileMenu?.menuSource === source) closeFileLinkMenu();
      if (fileToastEl?.menuSource === source) clearFileLinkToast();
      for (const [id, pending] of pendingFileActions) {
        if (pending.source !== source) continue;
        clearTimeout(pending.timer);
        pendingFileActions.delete(id);
      }
      if (source === 'image') for (const url of downloadUrls.keys()) releaseDownload(url);
    }
  }

  function decodeLocalFileUriForDisplay(rawUri) {
    if (typeof rawUri !== 'string' || rawUri.length > 4096 || /[\x00-\x1f\x7f"\\]/.test(rawUri)) return null;
    // Inspect before URL normalization, which would silently erase dot segments.
    const match = /^file:\/\/(\/[^?#]*)(?:#L?[1-9]\d{0,7}(?::C?[1-9]\d{0,7})?(?:-L?[1-9]\d{0,7})?)?$/i.exec(rawUri);
    if (!match || /%2f|%5c/i.test(match[1])) return null;
    let decoded;
    try { decoded = decodeURIComponent(match[1]); } catch { return null; }
    if (decoded.includes('//') || /[\x00-\x1f\x7f"\\]/.test(decoded) || decoded.split('/').some(s => s === '.' || s === '..')) return null;
    const isWinPath = /^\/[A-Za-z]:(?:\/|$)/.test(decoded);
    if (isWinPath && (/[<>|?*:]/.test(decoded.slice(3)) || decoded.slice(3).split('/').some(part =>
      /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) return null;
    const fullPath = isWinPath ? decoded.slice(1).replace(/\//g, '\\') : decoded;
    const sep = isWinPath ? '\\' : '/';
    const clean = fullPath.replace(/[\\/]+$/, '');
    const idx = clean.lastIndexOf(sep);
    return { fullPath, baseName: clean.slice(idx + 1) || fullPath, dirName: idx < 0 ? '' : clean.slice(0, idx), uri: rawUri };
  }

  function localPathInfo(value) {
    if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) return null;
    if (/^file:\/\//i.test(value)) return decodeLocalFileUriForDisplay(value);
    const win = /^[A-Za-z]:[\\/]/.test(value);
    if (!win && (!value.startsWith('/') || /\\/.test(value))) return null;
    const path = win ? '/' + value.replace(/\\/g, '/') : value;
    return decodeLocalFileUriForDisplay('file://' + path.split('/').map(encodeURIComponent).join('/'));
  }

  // Data properties only: do not invoke a host getter, traverse a component store,
  // or borrow a parent row's metadata when a recycled/unknown row has none.
  function ownData(obj, key) {
    return obj && Object.getOwnPropertyDescriptor(obj, key)?.value;
  }

  function rowFiberData(row, read, hostParent = null) {
    if (!row) return null;
    const key = Object.keys(row).find(k => k.startsWith('__reactFiber$'));
    let fiber = key && ownData(row, key);
    const alt = ownData(fiber, 'alternate');
    if (alt) {
      // A recycled host node can still point at yesterday's Fiber. Read only
      // the unambiguous committed branch; unknown host layouts retain native UI.
      const committed = start => {
        if (ownData(start, 'stateNode') !== row) return false;
        for (let f = start, d = 0; f && d < 128; f = ownData(f, 'return'), d++) {
          if (ownData(f, 'tag') === 3) return ownData(ownData(f, 'stateNode'), 'current') === f;
        }
        return false;
      };
      const first = committed(fiber), second = committed(alt);
      if (first === second) return null;
      if (second) fiber = alt;
    }
    for (let i = 0; fiber && i < 5; i++, fiber = ownData(fiber, 'return')) {
      const host = ownData(fiber, 'stateNode');
      if (i && (typeof ownData(fiber, 'type') === 'string' || host?.nodeType === 1) && !(hostParent && host === hostParent)) break;
      const found = read(ownData(fiber, 'memoizedProps'));
      if (found) return found;
    }
    return null;
  }

  function chatFileInfo(el, view) {
    if (!view) return null;
    const anchor = el.closest('a[href]');
    if (anchor) return decodeLocalFileUriForDisplay(anchor.getAttribute('href'));
    const pill = el.closest('bdi.context-scope-mention, [data-quotable-inline="true"], .context-scope-mention, [role="link"], [data-href]');
    if (!pill) return null;
    const fromProps = p => decodeLocalFileUriForDisplay(ownData(p, 'href') || ownData(ownData(ownData(p, 'node'), 'properties'), 'href'));
    const parent = pill.parentElement;
    const wrapper = parent && parent !== view && parent.children.length === 1 && parent.tagName === 'SPAN' ? parent : null;
    return decodeLocalFileUriForDisplay(pill.getAttribute('data-href')) || rowFiberData(pill, fromProps, wrapper) || rowFiberData(wrapper, fromProps);
  }

  function pluginInfo(el) {
    const card = el.closest('[data-testid="installed-plugin-card"]');
    const view = card?.closest('[data-testid="plugins-view"], main');
    if (!view?.querySelector('nav[data-testid="plugins-tabs"]')) return null;
    const plugin = rowFiberData(card, p => ownData(p, 'plugin'));
    if (ownData(plugin, 'installed') !== true) return null;
    const file = localPathInfo(ownData(plugin, 'installPath'));
    const controls = card.querySelectorAll('button[data-testid="plugin-enabled"][role="switch"]');
    if (!file || controls.length !== 1) return null;
    const control = controls[0];
    const state = control.getAttribute('aria-checked');
    if (!['true', 'false'].includes(state) || control.disabled || control.getAttribute('aria-disabled') === 'true') return null;
    return { ...file, source: 'plugin', target: card, control, enabled: state === 'true' };
  }

  function treeInfo(el) {
    const row = el.closest('[role="treeitem"]');
    const tree = row?.closest('[role="tree"]');
    if (!tree?.closest('[data-aux-pane-open="true"]')) return null;
    const file = rowFiberData(row, p => {
      const node = ownData(p, 'node') || ownData(p, 'item');
      if (!['file', 'directory', 'folder'].includes(ownData(node, 'type'))) return null;
      return localPathInfo(ownData(node, 'uri') || ownData(node, 'path'));
    });
    return file && { ...file, source: 'tree', target: row };
  }

  const MESSAGE_SEL = '[data-testid="agent-response"], [data-testid="user-message-bubble"], [data-testid="user-message-content"]';

  function imageInfo(img, view) {
    if (!view || !img.closest(MESSAGE_SEL) || img.closest('button, [role="button"], [role="toolbar"], [data-testid="cascade-system-message-toolbar"]')) return null;
    const src = img.currentSrc || img.src;
    if (typeof src !== 'string' || !/^(?:https?:\/\/|file:\/\/|blob:|data:image\/(?:png|jpeg|webp|gif|avif);base64,)/i.test(src)) return null;
    const file = /^file:/i.test(src) ? decodeLocalFileUriForDisplay(src) : null;
    if (/^file:/i.test(src) && !file) return null;
    // Never insert a data/blob URL, signed query string or credentials in a draft.
    const alt = String(img.alt || '').slice(0, 160).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    const baseName = file?.baseName || alt || uiText(getLang()).fileMenuImage || 'Image';
    let reference;
    if (file) reference = '@' + file.fullPath;
    else if (/^https?:/i.test(src)) {
      let url;
      try { url = new URL(src); } catch { return null; }
      const clean = url.origin + url.pathname;
      reference = clean.length <= 2048 ? clean : null;
    }
    if (!reference) {
      const ordinal = Array.from(view.querySelectorAll('img')).filter(el => el.closest(MESSAGE_SEL)).indexOf(img) + 1;
      reference = '[' + (uiText(getLang()).fileMenuImage || 'Image') + (ordinal > 0 ? ' ' + ordinal : '') + (alt ? ': ' + alt : '') + ']';
    }
    return { source: 'image', target: img, view, src, baseName, reference };
  }

  function getContextInfo(el) {
    if (!el?.closest || isOwnPluginNode(el) || el.closest('[contenteditable="true"], textarea, input, [data-testid="agent-input-box"], [hidden], [inert], [aria-hidden="true"]')) return null;
    const view = el.closest('[data-testid="conversation-view"]');
    if (view) {
      if (el.tagName === 'IMG') return menuEnabled('image') ? imageInfo(el, view) : null;
      const file = menuEnabled('chat') && chatFileInfo(el, view);
      return file && { ...file, source: 'chat', target: el, view };
    }
    return (menuEnabled('plugin') && pluginInfo(el)) || (menuEnabled('tree') && treeInfo(el)) || null;
  }

  function getQuoteEditor(info) {
    const scope = info.view || document;
    const editors = Array.from(scope.querySelectorAll?.('[data-testid="agent-input-box"] [data-lexical-editor="true"][contenteditable="true"]') || []).filter(ed => {
      const view = ed.closest('[data-testid="conversation-view"]');
      return view && (!info.view || info.view === view) &&
        ed.closest('[data-testid="subagent-tab-conversation"]') === (info.view ? info.target.closest('[data-testid="subagent-tab-conversation"]') : null) &&
        !ed.closest('[aria-hidden="true"], [hidden], [inert], fieldset[disabled]') && ed.getClientRects().length &&
        ed.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
    });
    return editors.length === 1 ? editors[0] : null;
  }

  function quoteToComposer(info, expectedEditor) {
    const ed = getQuoteEditor(info);
    const lex = ed?.__lexicalEditor;
    if (!ed || ed !== expectedEditor || !ed.isConnected || ed._agCsComposing || !lex?.update || lex.isComposing?.() || lex.isEditable?.() === false) return false;
    // Lexical's own end selection preserves nodes, marks and chips. Never mutate
    // DOM, replace a selection, use global composer fallbacks, or send a message.
    let inserted = false;
    lex.update(() => {
      const root = lex._pendingEditorState?._nodeMap?.get('root');
      const selection = root?.selectEnd?.();
      if (typeof selection?.insertText !== 'function') return;
      const text = root.getTextContent?.();
      const prefix = text && !/\s$/.test(text) ? ' ' : '';
      selection.insertText(prefix + (info.reference || '@' + info.fullPath));
      inserted = true;
    }, { discrete: true });
    if (inserted) ed.focus();
    return inserted;
  }

  async function copyPathToClipboard(info) {
    const ui = uiText(getLang());
    const { source, fullPath } = info;
    const epoch = menuEpoch[source];
    let copied = false;
    try {
      await navigator.clipboard.writeText(fullPath);
      copied = true;
    } catch {}
    if (!menuEnabled(source) || epoch !== menuEpoch[source]) return;
    if (!copied && document.body) {
      const ta = document.createElement('textarea');
      const focused = document.activeElement;
      const selection = document.getSelection?.();
      const ranges = Array.from({ length: selection?.rangeCount || 0 }, (_, i) => selection.getRangeAt(i).cloneRange());
      try {
        ta.value = fullPath;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
      } finally {
        ta.remove();
        focused?.focus?.({ preventScroll: true });
        if (selection && ranges.length) {
          selection.removeAllRanges();
          for (const range of ranges) selection.addRange(range);
        }
      }
    }
    showFileLinkToast(source, copied ? ui.fileMenuCopied : ui.fileMenuCopyFailed, !copied);
  }

  function imageAction(info, mode) {
    const img = info.target;
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!img.complete || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w > 8192 || h > 8192 || w * h > 16777216) throw Error();
    if (mode === 'copy' && (!navigator.clipboard?.write || typeof ClipboardItem !== 'function')) throw Error();
    const epoch = menuEpoch.image;
    const live = () => menuEnabled('image') && menuEpoch.image === epoch && img.isConnected && (img.currentSrc || img.src) === info.src;
    // Draw the already displayed bitmap only. No fetch, refetch, upload, proxy,
    // or origin bypass: a tainted canvas fails as it does in the native browser.
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const blob = new Promise((resolve, reject) => canvas.toBlob(value => {
      if (value?.type === 'image/png' && live()) resolve(value);
      else reject(Error());
    }, 'image/png'));
    if (mode === 'copy') {
      // Call write inside the trusted click, even where PNG serialization is async.
      blob.catch(() => {});
      return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(() => {
        if (live()) showFileLinkToast('image', uiText(getLang()).fileMenuPngCopied || 'PNG copied');
      });
    }
    return blob.then(value => {
      if (!live()) return;
      const url = URL.createObjectURL(value);
      downloadUrls.set(url, setTimeout(() => releaseDownload(url), 30000));
      const a = document.createElement('a');
      a.href = url;
      a.download = (info.baseName.replace(/\.[^.]{1,6}$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || 'image') + '.png';
      a.click();
    });
  }

  const FILE_TOOLS = new Map([
    ['vscode', 'VS Code'], ['cursor', 'Cursor'], ['antigravity', 'Antigravity'], ['notepad-plus-plus', 'Notepad++'],
    ['windows-terminal', 'Windows Terminal'], ['powershell', 'PowerShell'], ['terminal', 'Terminal'],
    ['finder', 'Finder'], ['explorer', 'Explorer'], ['file-manager', 'File Manager'],
  ]);
  const ICON_PATHS = {
    file: 'M4 2h5l3 3v9H4z M9 2v4h3',
    folder: 'M2 4h4l2 2h6v7H2z',
    copy: 'M6 6h7v8H6z M3 11V3h7',
    quote: 'M3 4h4v5l-3 3 M10 4h4v5l-3 3',
    png: 'M2 3h12v10H2z M3 11l4-4 3 3 2-2 2 2 M11 5h.01',
    save: 'M8 2v8 M5 7l3 3 3-3 M3 11v3h10v-3',
    openWith: 'M9 3h4v4 M13 3L7 9 M7 4H3v9h9v-4',
    toggle: 'M8 2v6 M4 4a5.5 5.5 0 1 0 8 0',
    chevron: 'M6 4l4 4-4 4',
  };

  function fileIcon(key) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ class: 'ag-cs-file-menu-ico', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ICON_PATHS[key]);
    svg.appendChild(path);
    return svg;
  }

  function handleFileMenuResult(result) {
    const id = result?.requestId;
    const pending = pendingFileActions.get(id);
    if (!pending || (result.mode && result.mode !== pending.mode)) return;
    pendingFileActions.delete(id);
    clearTimeout(pending.timer);
    const { source, mode } = pending;
    if (!menuEnabled(source)) return;
    if (mode === 'list-tools') {
      if (openFileMenu === pending.menu) pending.onTools(result);
      return;
    }
    const ui = uiText(getLang());
    const ok = result.ok === true;
    const label = !ok ? (result.reason === 'unsupported-platform' ? ui.fileMenuUnsupported || 'Not supported on this platform' : ui.fileMenuActionFailed || 'File action failed') :
      mode === 'copy-file' ? ui.fileMenuFileCopied || 'File copied' : mode === 'reveal' || mode === 'open-plugin' ? ui.fileMenuRevealed || 'Shown in folder' : ui.fileMenuOpened || 'File opened';
    showFileLinkToast(source, label, !ok);
  }

  function requestFileAction(info, mode, toolId, onTools) {
    const send = window[runtime.cfg.binding];
    const requestId = 'file-' + Date.now() + '-' + (++nextFileActionId);
    if (pendingFileActions.size >= 32 || typeof send !== 'function') {
      if (onTools) onTools({ ok: false });
      else showFileLinkToast(info.source, uiText(getLang()).fileMenuActionUnavailable || 'File action unavailable', true);
      return;
    }
    const timer = setTimeout(() => handleFileMenuResult({ requestId, ok: false }), 15000);
    pendingFileActions.set(requestId, { mode, source: info.source, timer, menu: onTools && openFileMenu, onTools });
    try {
      send(JSON.stringify({ action: 'fileLinkAction', source: info.source, mode, uri: info.uri, requestId, ...(toolId ? { toolId } : {}) }));
    } catch {
      handleFileMenuResult({ requestId, ok: false });
    }
  }

  function openFileLinkContextMenu(info, clientX, clientY) {
    closeFileLinkMenu();
    const ui = uiText(getLang());
    const { source } = info;
    const epoch = menuEpoch[source];
    const page = window.location?.href;
    const conversation = info.view?.getAttribute('data-cascade-id');
    const menu = document.createElement('div');
    menu.menuSource = source;
    menu.className = FILE_MENU_CLS;
    menu.setAttribute('data-ag-no-i18n', '1');
    menu.setAttribute('role', 'menu');
    const name = document.createElement('div');
    name.className = 'ag-cs-file-menu-head';
    const heading = document.createElement('div');
    heading.className = 'ag-cs-file-menu-name';
    heading.title = info.fullPath || info.baseName;
    heading.textContent = info.baseName;
    name.appendChild(heading);
    if (info.dirName) {
      const dir = document.createElement('div');
      dir.className = 'ag-cs-file-menu-dir';
      dir.title = dir.textContent = info.dirName;
      name.appendChild(dir);
    }
    menu.appendChild(name);

    const fail = () => {
      if (menuEnabled(source) && epoch === menuEpoch[source]) showFileLinkToast(source, ui.fileMenuActionFailed || 'File action failed', true);
    };
    const current = () => {
      if (menu !== openFileMenu || !menuEnabled(source) || info.target.isConnected === false ||
          window.location?.href !== page || info.view?.getAttribute('data-cascade-id') !== conversation) return false;
      const fresh = getContextInfo(info.target);
      return fresh?.source === source && fresh.view === info.view && fresh.uri === info.uri && fresh.src === info.src &&
        fresh.control === info.control && fresh.enabled === info.enabled;
    };
    const button = (parent, label, icon, action, keepOpen = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-cs-file-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.appendChild(fileIcon(icon));
      const span = document.createElement('span');
      span.textContent = label;
      btn.appendChild(span);
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.isTrusted !== true) return;
        try {
          if (!current()) { closeFileLinkMenu(); return; }
          if (!keepOpen) closeFileLinkMenu();
          Promise.resolve(action()).catch(fail);
        } catch { fail(); }
      });
      parent.appendChild(btn);
      return btn;
    };
    const editor = source === 'plugin' ? null : getQuoteEditor(info);
    const quote = () => button(menu, ui.fileMenuQuote || 'Quote to Input', 'quote', () => {
      if (!quoteToComposer(info, editor)) showFileLinkToast(source, ui.fileMenuQuoteFailed || 'No editable composer available', true);
    });
    const copyPath = () => button(menu, ui.fileMenuCopyPath || 'Copy Full Path', 'copy', () => copyPathToClipboard(info));
    if (source === 'image') {
      quote();
      button(menu, ui.fileMenuCopyPng || 'Copy PNG', 'png', () => imageAction(info, 'copy'));
      button(menu, ui.fileMenuSaveAs || 'Save As', 'save', () => imageAction(info, 'save'));
    } else if (source === 'plugin') {
      button(menu, ui.fileMenuOpenPlugin || 'Open Plugin Folder', 'folder', () => requestFileAction(info, 'open-plugin'));
      copyPath();
      button(menu, info.enabled ? ui.fileMenuDisable || 'Disable' : ui.fileMenuEnable || 'Enable', 'toggle', () => info.control.click());
    } else {
      if (source === 'chat') button(menu, ui.fileMenuOpen || 'Open file', 'file', () => requestFileAction(info, 'open'));
      button(menu, ui.fileMenuReveal || 'Show in folder', 'folder', () => requestFileAction(info, 'reveal'));
      copyPath();
      const holder = document.createElement('div');
      holder.className = 'ag-cs-file-menu-branch';
      menu.appendChild(holder);
      let sub;
      const openTools = () => {
        if (sub || !current()) return;
        sub = document.createElement('div');
        sub.className = 'ag-cs-file-menu ag-cs-file-submenu';
        sub.setAttribute('role', 'menu');
        holder.appendChild(sub);
        trigger.setAttribute('aria-expanded', 'true');
        const status = document.createElement('div');
        status.className = 'ag-cs-file-menu-head';
        status.textContent = ui.fileMenuLoading || 'Looking for apps…';
        sub.appendChild(status);
        status.setAttribute('role', 'status');
        const place = () => {
          const r = holder.getBoundingClientRect();
          const maxX = window.innerWidth - sub.offsetWidth - 8;
          const x = r.right <= maxX ? r.right : Math.max(8, Math.min(maxX, r.left - sub.offsetWidth));
          sub.style.left = (x - r.left) + 'px';
          sub.style.top = (Math.max(8, Math.min(r.top, window.innerHeight - sub.offsetHeight - 8)) - r.top) + 'px';
        };
        place();
        requestFileAction(info, 'list-tools', null, res => {
          if (!current()) { closeFileLinkMenu(); return; }
          const ids = new Set((res.ok === true && Array.isArray(res.tools) ? res.tools : []).slice(0, 32).map(t => t?.id).filter(id => FILE_TOOLS.has(id)));
          if (ids.size) status.remove();
          else status.textContent = res.ok ? ui.fileMenuNoTools || 'No supported apps found' : ui.fileMenuActionUnavailable || 'File action unavailable';
          for (const id of ids) button(sub, FILE_TOOLS.get(id), 'openWith', () => requestFileAction(info, 'open-with', id));
          place();
        });
      };
      const trigger = button(holder, ui.fileMenuOpenWith || 'Open With', 'openWith', openTools, true);
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.appendChild(fileIcon('chevron'));
      trigger.addEventListener('pointerenter', ev => { if (ev.isTrusted === true) openTools(); });
      trigger.addEventListener('keydown', ev => {
        if (ev.isTrusted !== true || ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        openTools();
        sub?.querySelector('button')?.focus();
      });
      button(menu, ui.fileMenuCopyFile || 'Copy File Object', 'copy', () => requestFileAction(info, 'copy-file'));
      quote();
    }
    menu.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); });
    menu.addEventListener('keydown', ev => {
      if (ev.isTrusted !== true || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(ev.key)) return;
      const group = ev.target.closest('[role="menu"]');
      if (!group) return;
      if (ev.key === 'ArrowLeft') {
        if (group === menu) return;
        group.parentElement.querySelector('[aria-haspopup="menu"]')?.focus();
      } else {
        const items = Array.from(group.querySelectorAll('button')).filter(b => b.closest('[role="menu"]') === group);
        if (!items.length) return;
        const i = items.indexOf(ev.target);
        const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? items.length - 1 :
          (i + items.length + (ev.key === 'ArrowDown' ? 1 : -1)) % items.length;
        items[next].focus();
      }
      ev.preventDefault();
      ev.stopPropagation();
    });
    document.body.appendChild(menu);
    openFileMenu = menu;
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min((window.innerWidth || 1024) - rect.width - 8, clientX)) + 'px';
    menu.style.top = Math.max(8, Math.min((window.innerHeight || 768) - rect.height - 8, clientY)) + 'px';
    menu.querySelector('button')?.focus?.({ preventScroll: true });
  }

  function onDocContextMenu(ev) {
    if (runtime.destroyed || ev.isTrusted !== true || !document.body || (openFileMenu && nodeContains(openFileMenu, ev.target))) return;
    let info;
    try {
      const el = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
      info = getContextInfo(el);
      if (info) openFileLinkContextMenu(info, ev.clientX, ev.clientY);
    } catch { info = null; }
    if (!info) { closeFileLinkMenu(); return; }
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation?.();
  }

  function isOwnPluginNode(target) {
    const el = target && target.closest ? target : target?.parentElement;
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest(
        '.ag-cs-sidebar-extensions, .ag-cs-pinned-dock, .ag-cs-dock-toolbar-btn, .ag-cs-toolbar-pin-group, .ag-cs-toolbar-pin-btn, .ag-cs-menu-pin-btn, .ag-cs-home-panel-seat, .ag-cs-ripple-host, .ag-cs-crab, .ag-cs-inline-stats, .ag-cs-periodic-trigger, .ag-cs-orch-switch, .ag-cs-ps-backdrop, .ag-cs-ps-drawer, .ag-cs-context-ring, .ag-cs-um-ctx-proxy, .ag-cs-native-compact, .ag-cs-ctx-popover, .ag-cs-quota-floating-tip, .ag-cs-effort-popover, .ag-cs-smooth-caret, .ag-cs-compact-hint, .ag-cs-turn-bar, .ag-cs-hud-top-bar, .ag-cs-hud-bottom-bar, .ag-cs-hud-footer-chip, .ag-cs-page-translate-btn, .ag-cs-thought-tr-bar, .ag-cs-thought-tr-btn, .ag-cs-thought-tr-box, .ag-cs-quota-retry-wrap, .ag-cs-quota-chat-card, .ag-cs-file-menu, .ag-cs-file-toast, .ag-cs-branch-recovery, .ag-cs-branch-edit, .ag-cs-fork-btn, .ag-cs-fork-toast, .ag-cs-script-chat-card, #' +
          SETTINGS_SEC_ID +
          ', #ag-claude-studio-css, #ag-claude-style-css'
      )
    );
  }

  // ── Message-level Conversation Fork ─────────────────────────────────────
  const FORK_BTN_CLS = 'ag-cs-fork-btn';
  const FORK_TOAST_CLS = 'ag-cs-fork-toast';
  let forkInFlight = false;
  let forkRequestGen = 0;
  let forkToastEl = null;
  let forkToastTimer = null;
  const forkBtnTargetMap = new WeakMap();
  const knownForkIds = new Set();
  const renamedForkIds = new Set();
  let forkLineageSeeded = false;

  function clearForkToast() {
    if (forkToastTimer !== null) {
      clearTimeout(forkToastTimer);
      forkToastTimer = null;
    }
    if (forkToastEl) {
      try {
        forkToastEl.remove();
      } catch {}
      forkToastEl = null;
    }
  }

  function showForkToast(message, isError = false, durationMs = 2600) {
    clearForkToast();
    if (!message || !document.body) return;
    const el = document.createElement('div');
    el.className = FORK_TOAST_CLS + (isError ? ' is-error' : '');
    el.setAttribute('data-ag-no-i18n', '1');
    el.setAttribute('role', 'status');
    el.textContent = String(message);
    document.body.appendChild(el);
    forkToastEl = el;
    forkToastTimer = setTimeout(() => {
      clearForkToast();
    }, durationMs);
  }

  function removeAllForkButtons(scope = document) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    scope.querySelectorAll('.' + FORK_BTN_CLS).forEach((el) => {
      try {
        el.remove();
      } catch {}
    });
  }

  function clearForkedSidebarRows(scope = document) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    scope.querySelectorAll('[data-ag-cs-forked]').forEach((el) => {
      try {
        el.removeAttribute('data-ag-cs-forked');
      } catch {}
    });
    scope.querySelectorAll('[data-ag-cs-forked-title]').forEach((el) => {
      try {
        el.removeAttribute('data-ag-cs-forked-title');
      } catch {}
    });
    scope.querySelectorAll('[data-ag-cs-fork-tip-owned="1"]').forEach((el) => {
      try {
        el.removeAttribute('title');
        el.removeAttribute('data-ag-cs-fork-tip-owned');
      } catch {}
    });
  }

  function autoRenameNewForks(storeState, lineage) {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore || !storeState) return;
    if (typeof forkCore.findNewForksToRename !== 'function') return;

    const allSummaries =
      typeof forkCore.collectAllSummariesFromStoreState === 'function'
        ? forkCore.collectAllSummariesFromStoreState(storeState)
        : {};
    if (Object.keys(allSummaries).length === 0) return;

    if (!forkLineageSeeded) {
      for (const cid of lineage.keys()) knownForkIds.add(cid);
      forkLineageSeeded = true;
      return;
    }

    const candidates = forkCore.findNewForksToRename({
      storeState,
      knownForkIds,
      renamedForkIds,
    });
    for (const cid of lineage.keys()) knownForkIds.add(cid);
    if (!candidates.length) return;

    const ctx = forkCore.inspectHostForkContext(null, document, window, { needRouter: false });
    const svc = ctx?.svc || runtime.cachedSvc;
    if (!svc || typeof svc.updateConversationAnnotations !== 'function') return;

    for (let i = 0; i < candidates.length; i += 1) {
      const item = candidates[i];
      if (!item || !item.cascadeId || renamedForkIds.has(item.cascadeId)) continue;
      renamedForkIds.add(item.cascadeId);
      forkCore
        .renameForkedConversation({
          svc,
          newCascadeId: item.cascadeId,
          sourceTitle: item.sourceTitle,
          existingTitles: item.existingTitles,
        })
        .then((res) => {
          if (res?.ok && !runtime.destroyed && runtime.cfg.conversationFork !== false) {
            syncForkedSidebarRows();
          }
        })
        .catch(() => {});
    }
  }

  function syncForkedSidebarRows() {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) {
      clearForkedSidebarRows(document);
      return;
    }

    const store = findHostReduxStore();
    let storeState = null;
    try {
      storeState = store && typeof store.getState === 'function' ? store.getState() : null;
    } catch {}
    if (!storeState) return;

    const lineage = forkCore.extractForkLineageMap(storeState);
    autoRenameNewForks(storeState, lineage);

    const rows = document.querySelectorAll('[data-testid="conversation-row-sidebar"][data-cascade-id]');
    if (!rows || rows.length === 0) return;
    const ui = uiText(getLang());

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) continue;
      const cid = String(row.getAttribute('data-cascade-id') || '').trim();
      const info = cid ? lineage.get(cid) : null;
      const titleSpan = row.querySelector?.('span.truncate') || null;
      const titleWrap = titleSpan?.parentElement || null;
      const tipTarget = row.querySelector?.('a[href]') || row;

      if (info) {
        if (row.getAttribute('data-ag-cs-forked') !== '1') {
          row.setAttribute('data-ag-cs-forked', '1');
        }
        if (titleWrap && titleWrap.getAttribute('data-ag-cs-forked-title') !== '1') {
          titleWrap.setAttribute('data-ag-cs-forked-title', '1');
        }
        if (tipTarget) {
          const tip = forkCore.formatForkParentTooltip(info.parentTitle, ui);
          const hasNativeForeignTitle =
            tipTarget.hasAttribute?.('title') && tipTarget.getAttribute?.('data-ag-cs-fork-tip-owned') !== '1';
          if (!hasNativeForeignTitle) {
            if (tipTarget.getAttribute('data-ag-cs-fork-tip-owned') !== '1') {
              tipTarget.setAttribute('data-ag-cs-fork-tip-owned', '1');
            }
            if (tipTarget.getAttribute('title') !== tip) {
              tipTarget.setAttribute('title', tip);
            }
          }
        }
      } else {
        if (row.hasAttribute('data-ag-cs-forked')) {
          row.removeAttribute('data-ag-cs-forked');
        }
        if (titleWrap && titleWrap.hasAttribute('data-ag-cs-forked-title')) {
          titleWrap.removeAttribute('data-ag-cs-forked-title');
        }
        row.querySelectorAll?.('[data-ag-cs-forked-title]').forEach((el) => {
          try {
            el.removeAttribute('data-ag-cs-forked-title');
          } catch {}
        });
        if (tipTarget && tipTarget.getAttribute?.('data-ag-cs-fork-tip-owned') === '1') {
          tipTarget.removeAttribute('title');
          tipTarget.removeAttribute('data-ag-cs-fork-tip-owned');
        }
      }
    }
  }

  function teardownConversationFork() {
    forkRequestGen += 1;
    forkInFlight = false;
    forkLineageSeeded = false;
    knownForkIds.clear();
    renamedForkIds.clear();
    clearForkToast();
    removeAllForkButtons(document);
    clearForkedSidebarRows(document);
  }

  function readFiberLatestStatus(el) {
    if (!el || typeof el !== 'object') return 'unknown';
    let key = '';
    try {
      const keys = Object.keys(el);
      key =
        keys.find((k) => k.startsWith('__reactFiber$')) ||
        keys.find((k) => k.startsWith('__reactFiber')) ||
        '';
    } catch {
      return 'unknown';
    }
    let f = key ? el[key] : null;
    for (let i = 0; f && i < 60; i += 1, f = f.return) {
      const mp = f.memoizedProps;
      if (!mp || typeof mp !== 'object') continue;
      if (mp.isLatest === true || mp.container?.isLatest === true) return 'latest';
      if (mp.isLatest === false || mp.container?.isLatest === false) return 'historical';
    }
    return 'unknown';
  }

  function isConfirmedLatestCompletedTurn(toolbarEl, respEl) {
    if (!toolbarEl && !respEl) return false;
    if (
      toolbarEl?.closest?.('fieldset[disabled]') ||
      forkCore?.isTurnRunningFromFiber?.(toolbarEl, respEl)
    ) {
      return false;
    }
    const statusFromToolbar = readFiberLatestStatus(toolbarEl);
    const status = statusFromToolbar !== 'unknown' ? statusFromToolbar : readFiberLatestStatus(respEl);
    return status === 'latest';
  }

  function evaluateForkTarget(toolbarEl, respEl, btn, needRouter = true) {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) return { ok: false };
    if (btn && !btn.isConnected) return { ok: false };
    if (toolbarEl && toolbarEl.isConnected === false) return { ok: false };
    if (toolbarEl?.closest?.('[data-testid="subagent-tab-conversation"]')) return { ok: false };

    const btnContainer = btn?.parentElement || null;
    const fs = (toolbarEl || btnContainer)?.closest?.('fieldset');
    const disabledFs = Boolean(
      toolbarEl?.closest?.('fieldset[disabled]') ||
        (fs && (fs.disabled === true || fs.hasAttribute?.('disabled')))
    );
    if (disabledFs || forkCore.isTurnRunningFromFiber(toolbarEl || btn, respEl)) {
      return { ok: false };
    }
    if (
      (btnContainer && forkCore.hasNativeForkButton(btnContainer)) ||
      (toolbarEl && forkCore.hasNativeForkButton(toolbarEl))
    ) {
      return { ok: false };
    }

    const ctx = forkCore.inspectHostForkContext(toolbarEl || btn, document, window, { needRouter });
    const cascadeId =
      ctx.cascadeId ||
      resolveCascadeId(
        toolbarEl?.closest?.('[data-testid="conversation-view"]')?.querySelector?.('[data-testid="agent-input-box"]') ||
          document.querySelector('[data-testid="agent-input-box"]')
      );
    const ok = Boolean(
      !ctx.nativeForkEnabled &&
        !ctx.isBattleConversation &&
        !ctx.isRunning &&
        ctx.forkCapable &&
        ctx.svc &&
        typeof ctx.svc.forkConversation === 'function' &&
        cascadeId
    );
    return { ok, ctx, cascadeId };
  }

  function findResponseElForToolbar(toolbarEl) {
    if (!toolbarEl) return null;
    const direct = toolbarEl.closest?.('[data-testid="agent-response"]');
    if (direct) return direct;
    const fs = toolbarEl.closest?.('fieldset') || toolbarEl;
    let prev = fs.previousElementSibling;
    for (let i = 0; i < 6 && prev; i += 1, prev = prev.previousElementSibling) {
      if (prev.matches?.('[data-testid="agent-response"]')) return prev;
      const nested = prev.querySelector?.('[data-testid="agent-response"]');
      if (nested) return nested;
    }
    const parent = fs.parentElement;
    if (parent && typeof parent.querySelector === 'function') {
      const siblingResp = parent.querySelector('[data-testid="agent-response"]');
      if (siblingResp && !siblingResp.closest?.('[data-testid="subagent-tab-conversation"]')) {
        return siblingResp;
      }
    }
    return null;
  }

  function countNativeButtonsInRow(rowEl) {
    if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return 0;
    const btns = rowEl.querySelectorAll('button');
    let count = 0;
    for (let i = 0; i < btns.length; i += 1) {
      if (btns[i] && !isOwnPluginNode(btns[i])) count += 1;
    }
    return count;
  }

  function findForkButtonHostCandidates() {
    const candidates = [];
    const seenContainers = new Set();
    const toolbars = Array.from(document.querySelectorAll('[data-testid="cascade-system-message-toolbar"]'));

    if (toolbars.length > 0) {
      for (let i = 0; i < toolbars.length; i += 1) {
        const toolbar = toolbars[i];
        if (!toolbar || toolbar.closest?.('[data-testid="subagent-tab-conversation"]')) {
          removeAllForkButtons(toolbar);
          continue;
        }
        const row =
          toolbar.querySelector?.('div.flex.shrink-0.items-center') ||
          toolbar.querySelector?.('.flex.shrink-0.items-center');
        const btnContainer = row && countNativeButtonsInRow(row) >= 1 ? row : null;
        if (!btnContainer || seenContainers.has(btnContainer)) continue;
        seenContainers.add(btnContainer);
        candidates.push({
          toolbarEl: toolbar,
          btnContainer,
          respEl: findResponseElForToolbar(toolbar),
        });
      }
      return candidates;
    }

    const resps = Array.from(document.querySelectorAll('[data-testid="agent-response"]'));
    for (let i = 0; i < resps.length; i += 1) {
      const resp = resps[i];
      if (!resp || resp.closest?.('[data-testid="subagent-tab-conversation"]')) continue;
      const scopes = [resp, resp.parentElement].filter(Boolean);
      for (let s = 0; s < scopes.length; s += 1) {
        const rows = Array.from(
          scopes[s].querySelectorAll?.('div.flex.shrink-0.items-center, .flex.shrink-0.items-center') || []
        );
        for (let r = 0; r < rows.length; r += 1) {
          const row = rows[r];
          if (!row || seenContainers.has(row)) continue;
          if (row.closest?.('[data-testid="subagent-tab-conversation"]')) continue;
          if (countNativeButtonsInRow(row) < 2) continue;
          seenContainers.add(row);
          candidates.push({
            toolbarEl: row.closest?.('[data-testid="cascade-system-message-toolbar"]') || row,
            btnContainer: row,
            respEl: resp,
          });
        }
      }
    }
    return candidates;
  }

  async function handleForkClick(btn, initialToolbarEl, initialRespEl) {
    if (forkInFlight || runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) return;
    const meta = forkBtnTargetMap.get(btn) || { toolbarEl: initialToolbarEl, respEl: initialRespEl };
    const toolbarEl = meta.toolbarEl || initialToolbarEl;
    const respEl = meta.respEl || initialRespEl;
    const ui = uiText(getLang());

    const preCheck = evaluateForkTarget(toolbarEl, respEl, btn, true);
    if (!preCheck.ok) {
      showForkToast(ui.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
      return;
    }
    const cascadeId = preCheck.cascadeId;

    const reqGen = ++forkRequestGen;
    forkInFlight = true;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy', 'true');
    showForkToast(ui.forkCreating || 'Creating forked conversation…', false, 15000);

    try {
      let stepIndex = forkCore.extractStepIndexFromFiber(toolbarEl || btn, respEl, document);
      if (stepIndex < 0 && typeof preCheck.ctx.svc.getCascadeTrajectory === 'function') {
        try {
          const trajRes = await preCheck.ctx.svc.getCascadeTrajectory({ cascadeId });
          if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;
          stepIndex = forkCore.extractStepIndexFromTrajectory(trajRes, respEl || toolbarEl, document);
        } catch {}
      }
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;

      const postCheck = evaluateForkTarget(toolbarEl, respEl, btn, true);
      if (!postCheck.ok || postCheck.cascadeId !== cascadeId) {
        const abortUi = uiText(getLang());
        showForkToast(abortUi.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
        return;
      }

      if (stepIndex < 0 && !isConfirmedLatestCompletedTurn(toolbarEl, respEl)) {
        const abortUi = uiText(getLang());
        showForkToast(abortUi.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
        return;
      }

      const storeForRename = postCheck.ctx.store || preCheck.ctx.store || findHostReduxStore();
      let sourceTitle = '';
      const existingTitles = [];
      try {
        const st = storeForRename && typeof storeForRename.getState === 'function' ? storeForRename.getState() : null;
        const allSummaries = st ? forkCore.collectAllSummariesFromStoreState(st) : {};
        if (allSummaries[cascadeId]) {
          sourceTitle = forkCore.getConversationDisplayTitle(allSummaries[cascadeId]);
        }
        for (const k of Object.keys(allSummaries)) {
          const t = forkCore.getConversationDisplayTitle(allSummaries[k]);
          if (t) existingTitles.push(t);
        }
      } catch {}
      if (!sourceTitle) {
        try {
          const safeCid = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(cascadeId) : cascadeId.replace(/"/g, '\\"');
          const rowSpan = document.querySelector(`[data-testid="conversation-row-sidebar"][data-cascade-id="${safeCid}"] span.truncate`);
          sourceTitle = String(rowSpan?.textContent || '').trim();
        } catch {}
      }

      const payload = forkCore.buildForkPayload(cascadeId, stepIndex, 1);
      const res = await postCheck.ctx.svc.forkConversation(payload);
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;

      const newCascadeId = forkCore.extractNewCascadeId(res);
      if (!newCascadeId) {
        const emptyErr = new Error('The server returned no conversation to fork into.');
        emptyErr.code = 'no_target';
        throw emptyErr;
      }

      knownForkIds.add(newCascadeId);
      renamedForkIds.add(newCascadeId);
      const freshUi = uiText(getLang());
      showForkToast(freshUi.forkCreated || 'Forked conversation created', false, 2600);
      const renamePromise =
        typeof forkCore.renameForkedConversation === 'function'
          ? forkCore
              .renameForkedConversation({
                svc: postCheck.ctx.svc || preCheck.ctx.svc,
                newCascadeId,
                sourceTitle,
                existingTitles,
              })
              .catch(() => ({ ok: false, title: '' }))
          : Promise.resolve({ ok: false, title: '' });
      const navPromise = forkCore.navigateToForkedConversation({
        router: postCheck.ctx.router || preCheck.ctx.router,
        newCascadeId,
        newProjectId: res?.newProjectId || '',
        win: window,
      });
      await Promise.allSettled([navPromise, renamePromise]);
      if (reqGen === forkRequestGen && !runtime.destroyed && runtime.cfg.conversationFork !== false) {
        syncForkedSidebarRows();
      }
    } catch (err) {
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;
      const errUi = uiText(getLang());
      const kind = forkCore.classifyForkError(err);
      const msg =
        kind === 'subagent'
          ? errUi.forkSubagentUnsupported || 'Conversations that invoked subagents cannot be forked yet'
          : errUi.forkFailed || 'Failed to fork conversation';
      showForkToast(msg, true, 4500);
    } finally {
      if (reqGen === forkRequestGen) {
        forkInFlight = false;
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.classList.remove('is-loading');
          btn.removeAttribute('aria-busy');
        }
      }
    }
  }

  function syncConversationForkButtons() {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) {
      removeAllForkButtons(document);
      if (runtime.cfg.conversationFork === false) clearForkToast();
      return;
    }

    const subagentForkBtns = document.querySelectorAll('[data-testid="subagent-tab-conversation"] .' + FORK_BTN_CLS);
    subagentForkBtns.forEach((el) => {
      try {
        el.remove();
      } catch {}
    });

    const candidates = findForkButtonHostCandidates();
    if (candidates.length === 0) {
      removeAllForkButtons(document);
      return;
    }

    const hostCtx = forkCore.inspectHostForkContext(
      candidates[0].toolbarEl || candidates[0].btnContainer,
      document,
      window,
      { needRouter: false }
    );
    if (hostCtx.nativeForkEnabled || hostCtx.isBattleConversation || !hostCtx.forkCapable) {
      removeAllForkButtons(document);
      return;
    }

    const ui = uiText(getLang());
    const btnLabel = ui.forkBtnLabel || 'Fork conversation';
    const btnTitle = ui.forkBtnTitle || 'Fork conversation from here';
    const activeButtons = new Set();

    for (let i = 0; i < candidates.length; i += 1) {
      const { toolbarEl, btnContainer, respEl } = candidates[i];
      if (
        forkCore.hasNativeForkButton(btnContainer) ||
        (toolbarEl && toolbarEl !== btnContainer && forkCore.hasNativeForkButton(toolbarEl))
      ) {
        removeAllForkButtons(btnContainer);
        if (toolbarEl && toolbarEl !== btnContainer) removeAllForkButtons(toolbarEl);
        continue;
      }

      const fs = (toolbarEl || btnContainer).closest?.('fieldset');
      const disabledFs = Boolean(fs && (fs.disabled === true || fs.hasAttribute?.('disabled')));
      const running = disabledFs || forkCore.isTurnRunningFromFiber(toolbarEl || btnContainer, respEl);
      if (running) {
        removeAllForkButtons(btnContainer);
        continue;
      }

      let btn = btnContainer.querySelector?.('.' + FORK_BTN_CLS) || null;
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = FORK_BTN_CLS;
        btn.setAttribute('data-ag-no-i18n', '1');
        btn.setAttribute('aria-label', btnLabel);
        btn.setAttribute('title', btnTitle);
        // Material Symbols "fork_left" (Apache-2.0) — matches Antigravity's native fork icon 1:1
        btn.innerHTML =
          '<svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
          '<path d="M530-140V-290.77q-18.77-68.62-66-101.81T360.85-425.77q-16.39,0-33.15,1.88t-32.77,4.65l73.39,74l-42.15,42.15L180-449.23L326.15-595.38l42.15,42.15l-73.39,74q14.77-2.77 30.54-4.15t32.92-1.38q49.39,0 93.96,18.69T530-407.54V-704.69l-74,74l-42.15-42.77L560-819.61L706.15-673.46L664-631.31l-74-73.39V-140H530Z"/>' +
          '</svg>';
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          handleForkClick(btn, toolbarEl, respEl);
        });

        const firstNativeBtn =
          Array.from(btnContainer.children || []).find((c) => c.tagName === 'BUTTON' && !isOwnPluginNode(c)) ||
          Array.from(btnContainer.querySelectorAll?.('button') || []).find((b) => !isOwnPluginNode(b));
        if (firstNativeBtn && firstNativeBtn.parentElement === btnContainer) {
          btnContainer.insertBefore(btn, firstNativeBtn.nextSibling);
        } else {
          btnContainer.appendChild(btn);
        }
      } else {
        if (btn.getAttribute('aria-label') !== btnLabel) btn.setAttribute('aria-label', btnLabel);
        if (btn.getAttribute('title') !== btnTitle) btn.setAttribute('title', btnTitle);
      }

      forkBtnTargetMap.set(btn, { toolbarEl, respEl });
      activeButtons.add(btn);
    }

    document.querySelectorAll('.' + FORK_BTN_CLS).forEach((el) => {
      if (!activeButtons.has(el)) {
        try {
          el.remove();
        } catch {}
      }
    });
  }

  // ── Edit a plain-text user turn using its own host callback ──────────────
  const EDIT_ROW = '[data-testid="user-input-step"]';
  const EDIT_VIEW = '[data-testid="conversation-view"]';
  const EDIT_EXCLUDE = '[data-testid="subagent-tab-conversation"], [hidden], [inert], [aria-hidden="true"], [data-visible="false"]';
  const EDIT_RUNNING = '[data-testid="agent-loading"], [data-testid="input-cancel-button"], [data-testid="stop-button"], [data-testid="cancel-button"]';
  const editCleanupKey = Symbol.for('ag-cs.branch-edit-cleanup');
  const editButtons = new Map();
  let editRequest = null, editNotice = null, editNoticeTimer = null;
  // Recovery stays in this renderer only, keyed by conversation. Never write a backup
  // into another draft or expose its text in the DOM when the host recycles a view.
  const editBackups = new Map();

  function syncEditBackups(views) {
    for (const [id, backup] of editBackups) {
      const owners = Array.from(views).filter(v => v.isConnected && !v.closest(EDIT_EXCLUDE) &&
        v.getAttribute('data-cascade-id') === id);
      const view = owners.length === 1 && owners[0];
      if (backup.node && backup.node.parentElement !== view) {
        backup.node.remove();
        backup.node = null;
      }
      if (!view || backup.node) continue;
      const node = document.createElement('div');
      node.className = 'ag-cs-branch-recovery';
      node.setAttribute('data-ag-no-i18n', '1');
      const button = (label, action) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', e => {
          if (!e.isTrusted || !branchEditEnabled() || editBackups.get(id) !== backup ||
              !node.isConnected || node.parentElement !== view || view.closest(EDIT_EXCLUDE) ||
              view.getAttribute('data-cascade-id') !== id) return;
          e.preventDefault(); e.stopPropagation();
          action();
        });
        node.appendChild(b);
      };
      const ui = uiText(getLang());
      button(ui.branchEditSaveOriginal, () => {
        const url = URL.createObjectURL(new Blob([backup.text], { type: 'text/plain;charset=utf-8' }));
        try {
          const a = document.createElement('a');
          a.href = url; a.download = 'original-message.txt'; a.click();
        } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
      });
      button(ui.branchEditDiscard, () => { node.remove(); editBackups.delete(id); });
      view.appendChild(node);
      backup.node = node;
    }
  }

  function branchEditEnabled() {
    return !runtime.destroyed && runtime.cfg.branchEditResend === true &&
      document.documentElement.hasAttribute('data-ag-cs-style');
  }

  function clearEditNotice() {
    if (editNoticeTimer !== null) clearTimeout(editNoticeTimer);
    editNoticeTimer = null;
    editNotice?.remove();
    editNotice = null;
  }

  function teardownBranchEdit() {
    if (editRequest) editRequest.cancelled = true;
    clearEditNotice();
    for (const backup of editBackups.values()) backup.node?.remove();
    editBackups.clear();
    for (const btn of editButtons.values()) btn.remove();
    editButtons.clear();
    if (globalThis[editCleanupKey] === teardownBranchEdit) delete globalThis[editCleanupKey];
  }

  // The summary must positively identify this exact conversation as idle.
  // The shared store reader is for status only; no handler is taken from it.
  function editStatus() {
    try { return findHostReduxStore()?.getState?.(); } catch { return null; }
  }

  function editorPlainText(ed) {
    if (ed.tagName === 'TEXTAREA') return ed.value;
    const paragraphs = ed.__lexicalEditor?.getEditorState?.().toJSON?.()?.root?.children;
    if (!Array.isArray(paragraphs)) return null;
    const lines = [];
    for (const p of paragraphs) {
      if (p.type !== 'paragraph' || !Array.isArray(p.children)) return null;
      let line = '';
      for (const n of p.children) {
        if (n.type === 'text' && typeof n.text === 'string') line += n.text;
        else if (n.type === 'linebreak') line += '\n';
        else return null;
      }
      lines.push(line);
    }
    return lines.join('\n');
  }

  function editComposer(view, state, expectedText) {
    if (!view?.isConnected || view.closest(EDIT_EXCLUDE)) return null;
    const id = view.getAttribute('data-cascade-id');
    const raw = id && (state?.trajectorySummaries?.summaries?.[id] || state?.cascadeTrajectorySummaries?.[id]);
    const s = raw?.summary || raw;
    if (!id || s?.status !== 1 || s.hasActivity || s.notFullyIdle || s.fullyIdle === false ||
        s.hasRunningSubagents || s.trajectoryMetadata?.isBattleModeFork || s.battleModeInfo ||
        view.querySelector(EDIT_RUNNING) || Array.from(view.querySelectorAll('[data-testid="running-items-panel"]'))
          .some(el => el.classList.contains('grid-rows-[1fr]'))) return null;
    const boxes = Array.from(view.querySelectorAll('[data-testid="agent-input-box"]'))
      .filter(el => el.closest(EDIT_VIEW) === view && !el.closest(EDIT_EXCLUDE));
    if (boxes.length !== 1) return null;
    const box = boxes[0];
    if ((box.hasAttribute('data-cascade-id') && box.getAttribute('data-cascade-id') !== id) ||
        box.querySelector('[data-lexical-decorator], [data-chip], [data-testid="attachment-chip"], [data-testid="attachment-preview"]') ||
        Array.from(box.querySelectorAll('input[type="file"]')).some(el => el.files?.length)) return null;
    const editors = Array.from(box.querySelectorAll('textarea, [contenteditable="true"][data-lexical-editor="true"]'))
      .filter(el => !el.closest(EDIT_EXCLUDE));
    if (editors.length !== 1) return null;
    const ed = editors[0];
    if (ed.disabled || ed.readOnly || ed._agCsComposing || ed.closest('fieldset[disabled]')) return null;
    const draft = editorPlainText(ed);
    const filled = typeof expectedText === 'string' && draft === expectedText;
    if ((!filled && draft !== '') || typeof ed.focus !== 'function' || typeof ed.dispatchEvent !== 'function') return null;
    if (ed.tagName === 'TEXTAREA') {
      if (!Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement?.prototype || {}, 'value')?.set) return null;
    } else if ((!filled && ed.textContent !== '') || ed.querySelector('[contenteditable="false"], img') ||
        ed.__lexicalEditor?.isComposing?.() || ed.__lexicalEditor?.isEditable?.() === false || typeof window.DataTransfer !== 'function' ||
        typeof window.ClipboardEvent !== 'function') return null;
    return { view, id, ed, filled };
  }

  async function fillEditDraft(target, text, req) {
    const { ed } = target;
    ed.focus();
    // Focus listeners can navigate or restore a saved draft synchronously.
    const live = editComposer(target.view, editStatus());
    if (ed !== document.activeElement || live?.ed !== ed || live.id !== target.id ||
        req.cancelled || !branchEditEnabled()) return false;
    if (ed.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(ed, text);
      ed.dispatchEvent(new window.Event('input', { bubbles: true }));
      return ed.value === text;
    }
    // Targeted plain-text paste lets Lexical own the edit. No global editor,
    // execCommand, DOM text replacement, clipboard writes or simulated Enter.
    const data = new window.DataTransfer();
    data.setData('text/plain', text);
    const ev = new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    ed.dispatchEvent(ev);
    // Lexical commits after handling paste. preventDefault() alone is not proof
    // it accepted the text; inspect the committed editor state, never retry.
    await Promise.resolve();
    return editorPlainText(ed) === text;
  }

  async function onBranchEdit(ev, row, btn) {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.isTrusted !== true || editRequest || !branchEditEnabled() || btn.parentElement !== row) return;
    const initialView = row.closest(EDIT_VIEW);
    const resolve = () => {
      if (!branchEditEnabled() || !btn.isConnected || row.closest(EDIT_VIEW) !== initialView ||
          row.closest(EDIT_EXCLUDE) || row.closest('fieldset[disabled]')) return null;
      const composer = editComposer(initialView, editStatus());
      const target = composer && !editBackups.has(composer.id) && forkCore.inspectBranchEditTarget(row, initialView, composer.id);
      return target && { ...target, ...composer };
    };
    const req = {};
    editRequest = req;
    let confirmed = false, original = null, restored = false;
    try {
      const from = resolve();
      const warning = uiText(getLang()).branchEditConfirm;
      if (!from || !warning || typeof window.confirm !== 'function' || window.confirm(warning) !== true) return;
      confirmed = true;
      const current = resolve();
      if (req.cancelled || !current || from.id !== current.id || from.ed !== current.ed ||
          from.handler !== current.handler || from.stepIndex !== current.stepIndex || from.text !== current.text) return;
      original = { id: current.id, text: current.text };
      const revert = current.handler;
      const result = await revert(current.stepIndex);
      if (req.cancelled || !branchEditEnabled()) return;
      if (result !== undefined && result !== true) throw new Error();
      if (!initialView.isConnected || initialView.getAttribute('data-cascade-id') !== from.id) return;
      const after = editComposer(initialView, editStatus(), from.text);
      if (!after) throw new Error();
      if (after.filled) { restored = true; return; } // Some hosts restore the original text.
      const focused = document.activeElement;
      if ((focused && ![document.body, document.documentElement, btn, after.ed].includes(focused)) ||
          document.hidden || document.hasFocus?.() === false) return;
      restored = await fillEditDraft(after, from.text, req);
      if (!restored) throw new Error();
    } catch {
      if (confirmed && !req.cancelled && branchEditEnabled()) {
        clearEditNotice();
        editNotice = document.createElement('div');
        editNotice.className = 'ag-cs-fork-toast ag-cs-branch-edit-notice';
        editNotice.setAttribute('role', 'status');
        editNotice.setAttribute('data-ag-no-i18n', '1');
        editNotice.textContent = uiText(getLang()).branchEditUnavailable;
        document.body.appendChild(editNotice);
        editNoticeTimer = setTimeout(clearEditNotice, 5000);
      }
    } finally {
      if (editRequest === req) editRequest = null;
      if (original && !restored && !req.cancelled && branchEditEnabled()) {
        editBackups.set(original.id, { text: original.text });
        syncEditBackups(document.querySelectorAll(EDIT_VIEW));
      }
    }
  }

  function syncBranchEditButtons() {
    if (!branchEditEnabled()) { teardownBranchEdit(); return; }
    globalThis[editCleanupKey] = teardownBranchEdit;
    const active = new Set();
    try {
      const views = document.querySelectorAll(EDIT_VIEW);
      syncEditBackups(views);
      const state = views.length ? editStatus() : null;
      for (const view of views) {
        const composer = editComposer(view, state);
        if (!composer || editBackups.has(composer.id)) continue;
        for (const row of view.querySelectorAll(EDIT_ROW)) {
          if (row.closest(EDIT_VIEW) !== view || row.closest(EDIT_EXCLUDE) || row.closest('fieldset[disabled]') ||
              !forkCore?.inspectBranchEditTarget(row, view, composer.id)) continue;
          let btn = editButtons.get(row);
          if (!btn || btn.parentElement !== row) {
            btn?.remove();
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ag-cs-branch-edit';
            btn.setAttribute('data-ag-no-i18n', '1');
            btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 13-.6 3.6 3.6-.6 9-9-3-3-9 9Zm7.5-7.5 3 3"/></svg>';
            btn.addEventListener('click', ev => onBranchEdit(ev, row, btn));
            row.appendChild(btn);
            editButtons.set(row, btn);
          }
          const label = uiText(getLang()).branchEditLabel;
          if (btn.getAttribute('aria-label') !== label) {
            btn.setAttribute('aria-label', label);
            btn.title = label;
          }
          active.add(row);
        }
      }
    } catch { /* Unknown host shape: retire stale controls. */ }
    for (const [row, btn] of editButtons) {
      if (!active.has(row)) { btn.remove(); editButtons.delete(row); }
    }
  }

  return {
    refreshFileMenus, handleFileMenuResult, clearFileLinkToast, closeFileLinkMenu,
    onDocContextMenu, isOwnPluginNode, syncForkedSidebarRows, teardownConversationFork,
    syncConversationForkButtons, syncBranchEditButtons, teardownBranchEdit,
    get openFileMenu() { return openFileMenu; },
  };
});
