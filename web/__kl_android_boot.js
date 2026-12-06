/* Kilo for Android — Native WebView Bridge (`__kl_android_boot.js`)
 *
 * 100% Native Integration (zero bolted-on cards or custom plugin/OTA modals):
 *  1. Idempotent ES2024+ WebView polyfills (AbortSignal.any/timeout, Promise.withResolvers, toSorted/toReversed)
 *  2. Capability-hardened AndroidBridge binding (256-bit __KL_BRIDGE_TOKEN__ captured in closure & scrubbed)
 *  3. Zero-flicker native splash dismissal (onUiReady) synchronized with React 19 #root mount
 *  4. Pure black (OLED) (#000000) native row cloned directly inside Kilo's Settings > Appearance
 *  5. Native Settings > About [Check for updates] <-> AppUpdateManager RSA-4096 OTA state sync
 *  6. Native Settings > About [Show in File Manager] <-> AndroidBridge diagnostics/file export
 *  7. Touch-accurate workbench corner buttons (sidebar-nav-toggle & single/multi-pane arrangement)
 *  8. KernelDialogs.open <-> Native Android SAF & Quick Workspace Folder Picker bridge
 */
(function () {
  "use strict";

  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any !== "function") {
    AbortSignal.any = function (signals) {
      var controller = new AbortController();
      var list = Array.prototype.slice.call(signals || []);
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].aborted) {
          controller.abort(list[i].reason);
          return controller.signal;
        }
      }
      for (var j = 0; j < list.length; j++) {
        (function (s) {
          if (!s || typeof s.addEventListener !== "function") return;
          s.addEventListener("abort", function () {
            if (!controller.signal.aborted) controller.abort(s.reason);
          }, { once: true });
        })(list[j]);
      }
      return controller.signal;
    };
  }

  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
    AbortSignal.timeout = function (ms) {
      var controller = new AbortController();
      setTimeout(function () {
        try {
          controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
        } catch (_) {
          controller.abort();
        }
      }, ms);
      return controller.signal;
    };
  }

  if (typeof Promise !== "undefined" && typeof Promise.withResolvers !== "function") {
    Promise.withResolvers = function () {
      var resolve, reject;
      var promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }

  if (typeof Object.hasOwn !== "function") {
    Object.hasOwn = function (obj, prop) {
      return Object.prototype.hasOwnProperty.call(obj, prop);
    };
  }

  if (!Array.prototype.toSorted) {
    Object.defineProperty(Array.prototype, "toSorted", {
      value: function (compareFn) {
        var copy = Array.prototype.slice.call(this);
        return compareFn !== undefined ? copy.sort(compareFn) : copy.sort();
      },
      writable: true,
      configurable: true
    });
  }

  if (!Array.prototype.toReversed) {
    Object.defineProperty(Array.prototype, "toReversed", {
      value: function () {
        return Array.prototype.slice.call(this).reverse();
      },
      writable: true,
      configurable: true
    });
  }
})();

(function () {
  "use strict";

  function getHost() {
    var h = window.Android || window.AndroidBridge || null;
    if (h && !window.AndroidBridge) {
      try { window.AndroidBridge = h; } catch (_) {}
    }
    return h;
  }

  if (window.__KL_ANDROID_BOOTED__ && getHost()) return;

  var BRIDGE_TOKEN = typeof window.__KL_BRIDGE_TOKEN__ === "string" ? window.__KL_BRIDGE_TOKEN__ : "";
  var SERVER_TOKEN = typeof window.__KL_SERVER_TOKEN__ === "string" ? window.__KL_SERVER_TOKEN__ : "";
  try { delete window.__KL_BRIDGE_TOKEN__; } catch (_) { window.__KL_BRIDGE_TOKEN__ = undefined; }
  try { delete window.__KL_SERVER_TOKEN__; } catch (_) { window.__KL_SERVER_TOKEN__ = undefined; }

  if (SERVER_TOKEN) {
    try { sessionStorage.setItem("__kl_srv_tok", SERVER_TOKEN); } catch (_) {}
  } else {
    try { SERVER_TOKEN = sessionStorage.getItem("__kl_srv_tok") || ""; } catch (_) {}
  }

  if (getHost()) {
    window.__KL_ANDROID_BOOTED__ = true;
  }

  function detectLang() {
    try {
      var saved = localStorage.getItem("kl_android_lang") || document.documentElement.getAttribute("lang") || "";
      if (!saved && typeof navigator !== "undefined" && navigator.language) {
        saved = navigator.language;
      }
      var low = String(saved || "en").toLowerCase();
      if (low.indexOf("ar") === 0) return "ar";
      if (low.indexOf("es") === 0) return "es";
      if (low.indexOf("zh") === 0) return "zh";
    } catch (_) {}
    return "en";
  }

  var I18N = {
    en: {
      dirTitle: "Select workspace folder",
      dirSub: "Choose or create a folder on this device.",
      dirSaf: "Browse device storage (System Picker)",
      dirDocs: "Shared Documents / Kilo",
      dirDown: "Downloads (/sdcard/Download)",
      dirInternal: "Internal workspace ($HOME/workspace)",
      dirNewPlaceholder: "New project folder name…",
      dirCreate: "Create & open",
      cancel: "Cancel"
    },
    es: {
      dirTitle: "Seleccionar carpeta de trabajo",
      dirSub: "Elige o crea una carpeta de proyecto en este dispositivo.",
      dirSaf: "Explorar almacenamiento (Selector de Android)",
      dirDocs: "Documentos compartidos / Kilo",
      dirDown: "Descargas (/sdcard/Download)",
      dirInternal: "Espacio interno ($HOME/workspace)",
      dirNewPlaceholder: "Nombre de nueva carpeta…",
      dirCreate: "Crear y abrir",
      cancel: "Cancelar"
    },
    zh: {
      dirTitle: "选择工作区文件夹",
      dirSub: "在此设备上选择或创建项目目录。",
      dirSaf: "浏览设备存储 (系统文件选择器)",
      dirDocs: "共享文档 / Kilo",
      dirDown: "下载目录 (/sdcard/Download)",
      dirInternal: "内部工作区 ($HOME/workspace)",
      dirNewPlaceholder: "新建文件夹名称…",
      dirCreate: "创建并打开",
      cancel: "取消"
    },
    ar: {
      dirTitle: "اختر مجلد مساحة العمل",
      dirSub: "حدد أو أنشئ مجلد مشروع على هذا الجهاز.",
      dirSaf: "تصفح تخزين الجهاز (منتقي النظام)",
      dirDocs: "المستندات المشتركة / Kilo",
      dirDown: "التنزيلات (/sdcard/Download)",
      dirInternal: "مساحة العمل الداخلية ($HOME/workspace)",
      dirNewPlaceholder: "اسم المجلد الجديد…",
      dirCreate: "إنشاء وفتح",
      cancel: "إلغاء"
    }
  };

  function tr(key) {
    var lang = detectLang();
    var dict = I18N[lang] || I18N.en;
    return dict[key] || I18N.en[key] || key;
  }

  function syncRtlDirection() {
    if (!document.documentElement) return;
    var lang = detectLang();
    if (lang === "ar") {
      document.documentElement.setAttribute("dir", "rtl");
    } else if (document.documentElement.getAttribute("dir") === "rtl") {
      document.documentElement.setAttribute("dir", "ltr");
    }
  }

  // =========================================================================
  // 1. Pure black (OLED) (#000000) Engine + Native Settings > Appearance Row
  // =========================================================================
  var OLED_STORAGE_KEY = "kl_android_oled_mode";
  var lastVisual = "";

  function isOledEnabled() {
    try { return localStorage.getItem(OLED_STORAGE_KEY) === "1"; } catch (_) { return false; }
  }

  function applyOledStyle() {
    var existing = document.getElementById("kl-android-oled-css");
    if (!isOledEnabled()) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }
    if (existing) return;
    var st = document.createElement("style");
    st.id = "kl-android-oled-css";
    st.textContent = [
      "html[data-theme='dark'], :root[data-theme='dark'] {",
      "  --background: #000000 !important;",
      "  --sidebar: #000000 !important;",
      "  --pane: #000000 !important;",
      "  --pane-surface: #000000 !important;",
      "  --pane-raised: #070709 !important;",
      "  --card: #070709 !important;",
      "  --popover: #09090c !important;",
      "  --shell-glass-opacity: 100% !important;",
      "}",
      "html[data-theme='dark'], html[data-theme='dark'] body, html[data-theme='dark'] #root {",
      "  background: #000000 !important;",
      "  background-color: #000000 !important;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }
  applyOledStyle();

  function syncTheme() {
    var host = getHost();
    if (!document.documentElement) return;
    try {
      applyOledStyle();
      var html = document.documentElement;
      var attrTheme = (html.getAttribute("data-theme") || "").toLowerCase();
      var isDark = attrTheme === "dark" || html.classList.contains("dark");
      var visual = isDark ? (isOledEnabled() ? "oled" : "dark") : "light";
      if (host && visual !== lastVisual && typeof host.onVisualThemeChanged === "function") {
        lastVisual = visual;
        host.onVisualThemeChanged(visual);
      }
    } catch (_) {}
  }

  function updateNativeOledSwitchDom(switchEl, on) {
    if (!switchEl) return;
    switchEl.setAttribute("aria-checked", on ? "true" : "false");
    if (on) {
      switchEl.setAttribute("data-checked", "");
      switchEl.removeAttribute("data-unchecked");
    } else {
      switchEl.setAttribute("data-unchecked", "");
      switchEl.removeAttribute("data-checked");
    }
    var thumb = switchEl.querySelector("[data-slot='switch-thumb']");
    if (thumb) {
      if (on) {
        thumb.setAttribute("data-checked", "");
        thumb.removeAttribute("data-unchecked");
      } else {
        thumb.setAttribute("data-unchecked", "");
        thumb.removeAttribute("data-checked");
      }
    }
  }

  function setOledEnabled(enabled) {
    var next = Boolean(enabled);
    try {
      if (next) localStorage.setItem(OLED_STORAGE_KEY, "1");
      else localStorage.removeItem(OLED_STORAGE_KEY);
    } catch (_) {}
    applyOledStyle();
    lastVisual = "";
    syncTheme();
    var liveSwitch = document.getElementById("kl-oled-switch");
    if (liveSwitch) updateNativeOledSwitchDom(liveSwitch, next);
  }

  function syncNativeAppearanceRow() {
    // Purge any legacy forced UI elements if cached
    var legacyIds = ["kl-settings-hub-card", "kl-settings-rail-btn", "kl-android-hub-modal"];
    for (var k = 0; k < legacyIds.length; k++) {
      var oldEl = document.getElementById(legacyIds[k]);
      if (oldEl && oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
    }

    var vibrancySwitch = document.querySelector("[data-qa-id='appearance-sidebar-vibrancy']");
    if (!vibrancySwitch) return;

    var existingRow = document.getElementById("kl-appearance-oled-row");
    if (existingRow) {
      updateNativeOledSwitchDom(document.getElementById("kl-oled-switch"), isOledEnabled());
      return;
    }

    var section = vibrancySwitch.closest("section");
    if (!section) return;

    // Find the direct child of <section> that wraps Sidebar vibrancy
    var templateItem = vibrancySwitch;
    while (templateItem && templateItem.parentElement !== section) {
      templateItem = templateItem.parentElement;
    }
    if (!templateItem) return;

    var clone = templateItem.cloneNode(true);
    clone.id = "kl-appearance-oled-row";
    clone.removeAttribute("data-setting");

    // Remove hidden checkbox inputs cloned from BaseUI Switch
    var inputs = clone.querySelectorAll("input");
    for (var i = 0; i < inputs.length; i++) {
      if (inputs[i].parentNode) inputs[i].parentNode.removeChild(inputs[i]);
    }

    var labelEl = clone.querySelector("label");
    if (labelEl) {
      labelEl.setAttribute("for", "kl-oled-switch");
      labelEl.id = "kl-oled-label";
      labelEl.textContent = "Pure black (OLED)";
    }

    // Update description element (sibling after Title inside Content)
    var contentBox = labelEl ? labelEl.parentElement && labelEl.parentElement.parentElement : null;
    if (contentBox && contentBox.children.length >= 2) {
      contentBox.children[1].textContent = "Use a true #000000 background in dark mode.";
    }

    var sw = clone.querySelector("[role='switch']");
    if (sw) {
      sw.id = "kl-oled-switch";
      sw.setAttribute("data-qa-id", "appearance-pure-black-oled");
      sw.setAttribute("aria-labelledby", "kl-oled-label");
      sw.setAttribute("tabindex", "0");
      updateNativeOledSwitchDom(sw, isOledEnabled());

      var toggleHandler = function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        setOledEnabled(!isOledEnabled());
      };
      sw.addEventListener("click", toggleHandler);
      sw.addEventListener("keydown", function (ev) {
        if (ev.key === " " || ev.key === "Enter") toggleHandler(ev);
      });
      if (labelEl) {
        labelEl.addEventListener("click", toggleHandler);
      }
    }

    if (templateItem.nextSibling) {
      section.insertBefore(clone, templateItem.nextSibling);
    } else {
      section.appendChild(clone);
    }
  }

  // =========================================================================
  // 2. Async Callback Registry & Native OTA / Diagnostics Bridge
  // =========================================================================
  var pendingCallbacks = Object.create(null);
  var pendingTimers = Object.create(null);
  var cbSeq = 0;

  function registerCb(prefix, timeoutMs, fn) {
    var id = (prefix || "kl_cb_") + (++cbSeq) + "_" + Date.now();
    pendingCallbacks[id] = fn;
    pendingTimers[id] = setTimeout(function () {
      var expired = pendingCallbacks[id];
      delete pendingCallbacks[id];
      delete pendingTimers[id];
      if (expired) {
        try { expired({ ok: false, error: "timeout" }); } catch (_) {}
      }
    }, timeoutMs || 90000);
    return id;
  }

  function settleCb(cbId, payload) {
    var fn = pendingCallbacks[cbId];
    if (pendingTimers[cbId]) {
      clearTimeout(pendingTimers[cbId]);
      delete pendingTimers[cbId];
    }
    if (fn) {
      delete pendingCallbacks[cbId];
      fn(payload);
    }
  }

  window.__klOnPluginOpDone = function (cbId, resJson) {
    var parsed = {};
    try { parsed = typeof resJson === "string" ? JSON.parse(resJson) : (resJson || {}); } catch (_) {}
    settleCb(cbId, parsed);
  };
  window.__klOnDirectoryPicked = function (cbId, pickedPath) {
    settleCb(cbId, typeof pickedPath === "string" ? pickedPath : "");
  };
  window.__klOnUpdateCheckDone = function (cbId, resJson) {
    var parsed = { outcome: "latest" };
    try { parsed = typeof resJson === "string" ? JSON.parse(resJson) : (resJson || { outcome: "latest" }); } catch (_) {}
    settleCb(cbId, parsed);
    // Sync final state after check completes
    syncOtaStateToKernel(null);
  };
  window.__klResolveMicAccess = function (cbId, granted) {
    settleCb(cbId, Boolean(granted));
  };

  function getAppVersionSafe() {
    var host = getHost();
    try {
      if (host && typeof host.getAppVersion === "function") {
        return host.getAppVersion() || "1.0.0-r2";
      }
    } catch (_) {}
    return "1.0.0-r2";
  }

  function syncOtaStateToKernel(explicitState) {
    var st = explicitState;
    if (!st) {
      var host = getHost();
      try {
        if (host && typeof host.getUpdateStateJson === "function") {
          st = JSON.parse(host.getUpdateStateJson() || '{"type":"idle"}');
        }
      } catch (_) {}
    }
    if (!st || typeof st !== "object") return;
    fetch("/api/android/ota-state", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-KL-Token": window.__kl_auth_token || SERVER_TOKEN || ""
      },
      body: JSON.stringify(st)
    }).catch(function () {});
  }

  window.__klOnUpdaterStateChanged = function (st) {
    syncOtaStateToKernel(st || { type: "idle" });
  };

  window.addEventListener("__kl_ota_cmd", function (ev) {
    var action = ev && ev.detail ? String(ev.detail) : "";
    var host = getHost();
    if (!host || !BRIDGE_TOKEN) return;
    try {
      if (action === "check" && typeof host.checkForAppUpdatesAsync === "function") {
        var cbId = registerCb("kl_upd_", 35000, function () {});
        host.checkForAppUpdatesAsync(BRIDGE_TOKEN, cbId, true);
      } else if (action === "download" && typeof host.downloadAppUpdateAuth === "function") {
        host.downloadAppUpdateAuth(BRIDGE_TOKEN);
      } else if (action === "install" && typeof host.applyAppUpdateAuth === "function") {
        host.applyAppUpdateAuth(BRIDGE_TOKEN);
      }
    } catch (err) {
      console.warn("[kl-boot] OTA action error:", err);
    }
  });

  window.addEventListener("__kl_show_item", function (ev) {
    var targetPath = ev && typeof ev.detail === "string" ? ev.detail : "";
    var host = getHost();
    if (host && BRIDGE_TOKEN && typeof host.revealDiagnosticsFileAuth === "function") {
      try {
        host.revealDiagnosticsFileAuth(BRIDGE_TOKEN, targetPath);
      } catch (err) {
        console.warn("[kl-boot] revealDiagnosticsFileAuth error:", err);
      }
    }
  });

  // =========================================================================
  // 3. Workbench Corner Buttons Fix (Touch Sidebar Toggle + Split/Carousel)
  // =========================================================================
  var lastTouchAt = 0;

  document.addEventListener("touchstart", function () {
    lastTouchAt = Date.now();
  }, { capture: true, passive: true });

  // Prevent touch/coarse pointer synthetic hover from locking SidebarProvider's
  // transientOpen=true when tapping the top-left [sidebar-nav-toggle] button.
  function blockTouchSidebarHover(ev) {
    var isTouch = (ev.pointerType && ev.pointerType !== "mouse") || (Date.now() - lastTouchAt < 900);
    if (!isTouch) return;
    var target = ev.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest("[data-sidebar='trigger'], [data-sidebar='sidebar'], [data-qa-id='sidebar-nav-toggle']")) {
      ev.stopPropagation();
    }
  }
  document.addEventListener("pointerenter", blockTouchSidebarHover, true);
  document.addEventListener("pointerover", blockTouchSidebarHover, true);

  // Top-right corner [chat-pane-arrangement] (`[ |▢| ]`) smart handler:
  // - When only 1 pane column is open, Carousel has nothing to pan. Tapping `[ |▢| ]`
  //   opens Kilo's native `+` ("Add tab group") menu right beside it so the user can
  //   open Terminal / Files / Changes / Browser side-by-side (and clears stuck Carousel state).
  // - When 2+ pane columns are open, `[ |▢| ]` performs its native Split Tiles <-> Carousel toggle.
  document.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || typeof target.closest !== "function") return;
    var arrangeBtn = target.closest("[data-qa-id='chat-pane-arrangement']");
    if (!arrangeBtn) return;

    var islands = document.querySelectorAll("[data-qa-id='chat-pane-island']");
    if (islands.length > 1 && window.innerWidth >= 900) {
      return; // Native multi-column Tiles <-> Carousel toggle on wide screens!
    }

    var addToolbarBtn = document.querySelector("[data-qa-id='chat-pane-toolbar-add']");
    var wasPressed = arrangeBtn.getAttribute("aria-pressed") === "true";
    if (!wasPressed) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    if (addToolbarBtn) {
      setTimeout(function () {
        try {
          addToolbarBtn.focus();
          addToolbarBtn.click();
        } catch (_) {}
      }, wasPressed ? 35 : 0);
    }
  }, true);

  // =========================================================================
  // 4. Native Android SAF & Quick Workspace Directory Picker (KernelDialogs.open)
  // =========================================================================
  function pickSafDirectoryRaw() {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN || typeof host.pickProjectDirectoryAuth !== "function") {
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var cbId = registerCb("kl_dir_", 120000, function (pickedPath) {
        resolve(typeof pickedPath === "string" && pickedPath.length > 0 ? pickedPath : null);
      });
      try {
        host.pickProjectDirectoryAuth(BRIDGE_TOKEN, cbId);
      } catch (_) {
        settleCb(cbId, "");
      }
    });
  }

  function getExtStorageRoot() {
    var host = getHost();
    try {
      if (host && typeof host.getExternalStoragePath === "function") {
        return host.getExternalStoragePath() || "/storage/emulated/0";
      }
    } catch (_) {}
    return "/storage/emulated/0";
  }

  function showWorkspacePickerDialog(defaultPath) {
    var host = getHost();
    return new Promise(function (resolve) {
      var existing = document.getElementById("kl-android-dir-modal");
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

      var extRoot = getExtStorageRoot();
      var docsPath = extRoot + "/Documents/Kilo";
      var downPath = extRoot + "/Download";
      var internalPath = defaultPath || (extRoot + "/Documents/Kilo");

      var overlay = document.createElement("div");
      overlay.id = "kl-android-dir-modal";
      overlay.className = "kl-and-backdrop";

      var panel = document.createElement("div");
      panel.className = "kl-and-dialog";
      panel.setAttribute("dir", detectLang() === "ar" ? "rtl" : "ltr");

      function finish(val) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        resolve(val || null);
      }

      var hasSaf = Boolean(host && BRIDGE_TOKEN && typeof host.pickProjectDirectoryAuth === "function");

      panel.innerHTML = [
        '<div class="kl-and-hdr">',
        '  <div>',
        '    <div class="kl-and-title">' + tr("dirTitle") + '</div>',
        '    <div class="kl-and-sub">' + tr("dirSub") + '</div>',
        '  </div>',
        '  <button type="button" class="kl-and-iconbtn" data-act="cancel">✕</button>',
        '</div>',
        '<div class="kl-and-body">',
        hasSaf ? [
          '  <button type="button" class="kl-and-choice kl-and-choice-primary" data-act="saf">',
          '    <span class="kl-and-choice-lbl">' + tr("dirSaf") + '</span>',
          '    <span class="kl-and-choice-path">Android Storage Access Framework</span>',
          '  </button>'
        ].join("\n") : "",
        '  <button type="button" class="kl-and-choice" data-path="' + docsPath + '">',
        '    <span class="kl-and-choice-lbl">' + tr("dirDocs") + '</span>',
        '    <span class="kl-and-choice-path">' + docsPath + '</span>',
        '  </button>',
        '  <button type="button" class="kl-and-choice" data-path="' + downPath + '">',
        '    <span class="kl-and-choice-lbl">' + tr("dirDown") + '</span>',
        '    <span class="kl-and-choice-path">' + downPath + '</span>',
        '  </button>',
        internalPath !== docsPath ? [
          '  <button type="button" class="kl-and-choice" data-path="' + internalPath + '">',
          '    <span class="kl-and-choice-lbl">' + tr("dirInternal") + '</span>',
          '    <span class="kl-and-choice-path">' + internalPath + '</span>',
          '  </button>'
        ].join("\n") : "",
        '  <div class="kl-and-newrow">',
        '    <input type="text" class="kl-and-input" id="kl-and-newfolder" placeholder="' + tr("dirNewPlaceholder") + '" />',
        '    <button type="button" class="kl-and-btn kl-and-btn-primary" data-act="create">' + tr("dirCreate") + '</button>',
        '  </div>',
        '  <div class="kl-and-err" id="kl-and-dir-err"></div>',
        '</div>',
        '<div class="kl-and-ftr">',
        '  <button type="button" class="kl-and-btn" data-act="cancel">' + tr("cancel") + '</button>',
        '</div>'
      ].join("\n");

      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      overlay.addEventListener("click", function (ev) {
        if (ev.target === overlay) finish(null);
      });

      panel.addEventListener("click", function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
        if (!btn) return;
        var act = btn.getAttribute("data-act");
        var directPath = btn.getAttribute("data-path");
        if (act === "cancel") {
          finish(null);
          return;
        }
        if (act === "saf") {
          btn.disabled = true;
          pickSafDirectoryRaw().then(function (picked) {
            btn.disabled = false;
            if (picked) finish(picked);
          });
          return;
        }
        if (directPath) {
          if (directPath === docsPath && host && BRIDGE_TOKEN && typeof host.createProjectDirectoryAuth === "function") {
            try { host.createProjectDirectoryAuth(BRIDGE_TOKEN, extRoot + "/Documents", "Kilo"); } catch (_) {}
          }
          finish(directPath);
          return;
        }
        if (act === "create") {
          var inp = document.getElementById("kl-and-newfolder");
          var errEl = document.getElementById("kl-and-dir-err");
          var name = inp ? String(inp.value || "").trim() : "";
          if (!name) return;
          if (host && BRIDGE_TOKEN && typeof host.createProjectDirectoryAuth === "function") {
            try {
              host.createProjectDirectoryAuth(BRIDGE_TOKEN, extRoot + "/Documents", "Kilo");
              var resRaw = host.createProjectDirectoryAuth(BRIDGE_TOKEN, docsPath, name);
              var parsed = JSON.parse(resRaw || "{}");
              if (parsed && parsed.ok && parsed.path) {
                finish(parsed.path);
              } else if (errEl) {
                errEl.textContent = (parsed && parsed.error) || "Cannot create directory";
              }
            } catch (e) {
              if (errEl) errEl.textContent = String(e);
            }
          } else {
            fetch("/api/android/fs/mkdir", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-KL-Token": window.__kl_auth_token || "" },
              body: JSON.stringify({ parent: internalPath, name: name })
            }).then(function (r) { return r.json(); }).then(function (d) {
              if (d && d.ok && d.path) finish(d.path);
              else if (errEl) errEl.textContent = (d && d.error) || "Cannot create directory";
            }).catch(function (e) {
              if (errEl) errEl.textContent = String(e);
            });
          }
        }
      });
    });
  }

  window.addEventListener("__kl_dialog_open_request", function (ev) {
    var d = ev && ev.detail;
    if (!d || typeof d.reqId !== "number") return;
    showWorkspacePickerDialog(d.defaultPath).then(function (chosen) {
      window.dispatchEvent(new CustomEvent("__kl_dialog_open_response", {
        detail: {
          reqId: d.reqId,
          canceled: !chosen,
          filePaths: chosen ? [chosen] : []
        }
      }));
    });
  });

  // =========================================================================
  // 5. Responsive Android Chrome, Touch Carousel & SAF Dialog Styling
  // =========================================================================
  function injectPlatformCss() {
    if (document.getElementById("kl-android-platform-css")) return;
    var st = document.createElement("style");
    st.id = "kl-android-platform-css";
    st.textContent = [
      ":root {",
      "  --window-controls-width: 0px !important;",
      "  --shell-sidebar-toggle-left: 0.75rem !important;",
      "}",
      "button, a, [role='button'], [role='tab'], [role='switch'], input, select, textarea { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }",
      "html, body, #root { min-height: var(--kl-vvh, 100dvh); max-height: var(--kl-vvh, 100dvh); }",
      "[data-qa-id='chat-pane-carousel-track'] { touch-action: pan-x pan-y; -webkit-overflow-scrolling: touch; }",
      "[data-qa-id='chat-pane-add-tab'] { opacity: 0.75 !important; }",
      "/* Mobile Sheet Drawer: expanded side panel with visible close button */",
      "[data-slot='sidebar'][data-mobile='true'] { width: min(94vw, 22rem) !important; max-width: 100vw !important; border-right: 1px solid var(--border, rgba(255,255,255,0.1)) !important; }",
      "[data-slot='sidebar'][data-mobile='true'] > button { display: inline-flex !important; top: 0.625rem !important; right: 0.625rem !important; z-index: 60 !important; width: 2rem !important; height: 2rem !important; align-items: center !important; justify-content: center !important; border-radius: 0.5rem !important; }",
      "/* Responsive Phone & Compact Portrait Layout (< 768px): 100% full-width chat, panes & Diff Viewer */",
      "@media (max-width: 767px) {",
      "  [data-slot='sidebar-gap'] { width: 0px !important; min-width: 0px !important; display: none !important; }",
      "  [data-qa-id='shell-main'] { margin-left: 0.25rem !important; margin-right: 0.25rem !important; margin-bottom: 0.25rem !important; }",
      "  [data-qa-id='kilo-chat-pane-canvas'] > div:last-child { overflow-x: auto !important; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; }",
      "  [data-qa-id='kilo-chat-pane-canvas'] [data-pane-group-id] { min-width: 100% !important; width: 100% !important; flex: 0 0 100% !important; scroll-snap-align: start; }",
      "  [data-qa-id='git-diff-root'] { position: relative !important; }",
      "  [data-qa-id='git-diff-files-panel'] { position: absolute !important; top: 0 !important; right: 0 !important; bottom: 0 !important; max-width: min(86vw, 19rem) !important; z-index: 35 !important; background: var(--pane, #111114) !important; border-left: 1px solid var(--border, rgba(255,255,255,0.12)) !important; box-shadow: -12px 0 32px rgba(0,0,0,0.5) !important; }",
      "  [data-qa-id='kilo-composer-toolbar'] { flex-wrap: wrap !important; row-gap: 0.25rem !important; }",
      "  [data-qa-id='kilo-composer-toolbar'] + * , [data-qa-id='kilo-composer-toolbar']:has(*) { min-width: 0 !important; }",
      "  div:has(> [data-qa-id='kilo-composer-toolbar']) { flex-wrap: wrap !important; row-gap: 0.375rem !important; }",
      "  [data-qa-id='kilo-composer-footer'] { flex-wrap: wrap !important; row-gap: 0.25rem !important; }",
      "  [role='dialog'][data-slot='dialog-content'], [data-qa-id='marketplace-catalog-dialog'] { width: calc(100vw - 0.5rem) !important; max-width: calc(100vw - 0.5rem) !important; max-height: calc(100dvh - 0.5rem) !important; }",
      "  [role='dialog'] .px-12, [role='dialog'] .px-6 { padding-left: 0.875rem !important; padding-right: 0.875rem !important; }",
      "  [role='dialog'] .grid-cols-3.gap-4 { gap: 0.5rem !important; }",
      "  .group\\/summary-card { flex-wrap: wrap !important; row-gap: 0.5rem !important; }",
      "  .group\\/summary-card > [data-slot='item-content'] { min-width: 9.5rem !important; }",
      "  .group\\/summary-card > [data-slot='item-actions'] { max-width: 100% !important; min-width: 0 !important; flex-shrink: 1 !important; flex-wrap: wrap !important; }",
      "  .group\\/summary-card:has([data-slot='select-trigger'], [data-slot='toggle-group'], [role='slider'], [data-slot='slider'], input[type='range']) > [data-slot='item-content'] { flex-basis: 100% !important; }",
      "  .group\\/summary-card:has([data-slot='select-trigger'], [data-slot='toggle-group'], [role='slider'], [data-slot='slider'], input[type='range']) > [data-slot='item-actions'] { width: 100% !important; margin-left: 0 !important; justify-content: flex-start !important; }",
      "  .group\\/summary-card [data-slot='select-trigger'] { width: 100% !important; max-width: 100% !important; }",
      "  .group\\/summary-card [data-slot='toggle-group'] { max-width: 100% !important; flex-wrap: wrap !important; }",
      "}",
      "@media (max-width: 480px) {",
      "  [data-slot='sidebar'][data-mobile='true'] { width: 100vw !important; border-right: none !important; }",
      "}",
      "textarea, [contenteditable='true'], .prose p, .prose li { unicode-bidi: plaintext; }",
      "pre, code, .xterm, .monaco-editor, [data-code-block] { direction: ltr !important; unicode-bidi: isolate !important; text-align: left !important; }",
      ".kl-and-backdrop { position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,0.65); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 16px; font-family: var(--font-sans, system-ui, sans-serif); }",
      ".kl-and-dialog { width: 100%; max-width: 460px; background: var(--popover, #141417); color: var(--popover-foreground, #f4f4f5); border: 1px solid var(--border, rgba(255,255,255,0.1)); border-radius: 12px; box-shadow: 0 24px 64px rgba(0,0,0,0.65); overflow: hidden; display: flex; flex-direction: column; max-height: 86dvh; }",
      ".kl-and-hdr { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--border, rgba(255,255,255,0.08)); }",
      ".kl-and-title { font-size: 14px; font-weight: 600; }",
      ".kl-and-sub { font-size: 12px; color: var(--muted-foreground, #a1a1aa); margin-top: 2px; }",
      ".kl-and-iconbtn { background: transparent; border: none; color: var(--muted-foreground, #a1a1aa); font-size: 15px; padding: 4px 8px; border-radius: 6px; cursor: pointer; }",
      ".kl-and-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }",
      ".kl-and-ftr { padding: 10px 16px; border-top: 1px solid var(--border, rgba(255,255,255,0.08)); display: flex; justify-content: flex-end; gap: 8px; }",
      ".kl-and-choice { width: 100%; text-align: start; background: var(--card, rgba(255,255,255,0.03)); border: 1px solid var(--border, rgba(255,255,255,0.09)); border-radius: 8px; padding: 10px 12px; color: var(--foreground, #f4f4f5); display: flex; flex-direction: column; gap: 2px; cursor: pointer; }",
      ".kl-and-choice-primary { border-color: var(--ring, rgba(255,255,255,0.22)); }",
      ".kl-and-choice-lbl { font-size: 13px; font-weight: 500; }",
      ".kl-and-choice-path { font-size: 11px; color: var(--muted-foreground, #a1a1aa); font-family: ui-monospace, monospace; direction: ltr; text-align: left; }",
      ".kl-and-newrow { display: flex; gap: 8px; margin-top: 4px; }",
      ".kl-and-input { flex: 1; background: transparent; border: 1px solid var(--border, rgba(255,255,255,0.14)); border-radius: 8px; padding: 7px 10px; color: var(--foreground, #fff); font-size: 13px; outline: none; }",
      ".kl-and-btn { background: transparent; border: 1px solid var(--border, rgba(255,255,255,0.14)); color: var(--foreground, #f4f4f5); border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }",
      ".kl-and-btn-primary { background: var(--primary-ink, #f4f4f5); border-color: transparent; color: var(--primary-ink-foreground, #09090b); }",
      ".kl-and-err { font-size: 12px; color: #f87171; min-height: 14px; }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }

  function updateVisualViewport() {
    if (!window.visualViewport) return;
    var h = Math.round(window.visualViewport.height);
    if (h > 120) {
      document.documentElement.style.setProperty("--kl-vvh", h + "px");
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateVisualViewport);
    updateVisualViewport();
  }

  // =========================================================================
  // 6. Zero-Flicker Splash Dismissal & External/Clipboard Listeners
  // =========================================================================
  var uiSignaled = false;
  function signalReady() {
    if (uiSignaled) return;
    var host = getHost();
    if (!host) return;
    uiSignaled = true;
    window.__KL_ANDROID_BOOTED__ = true;
    try {
      if (typeof host.onUiReady === "function") host.onUiReady();
    } catch (_) {}
    syncOtaStateToKernel(null);
  }

  function checkRootMounted() {
    var root = document.getElementById("root") || document.body;
    if (!root || !root.childNodes || root.childNodes.length === 0) return false;
    var hasUi = (root.innerText && root.innerText.trim().length > 0)
      || Boolean(root.querySelector("main, header, nav, aside, button, input, textarea, svg"));
    if (hasUi) {
      requestAnimationFrame(function () {
        requestAnimationFrame(signalReady);
      });
      return true;
    }
    return false;
  }

  window.__KL_ANDROID_PLATFORM__ = {
    getAppVersion: getAppVersionSafe,
    pickDirectory: showWorkspacePickerDialog,
    isOledEnabled: isOledEnabled,
    setOledEnabled: setOledEnabled
  };

  window.addEventListener("__kl_open_external", function (ev) {
    var url = ev && ev.detail ? String(ev.detail).trim() : "";
    if (!url) return;
    var h = getHost();
    if (h && typeof h.openUrlAuth === "function" && BRIDGE_TOKEN) {
      try { h.openUrlAuth(BRIDGE_TOKEN, url); } catch (err) { console.warn("[kl-boot] openUrlAuth error:", err); }
    }
  });

  window.addEventListener("__kl_clipboard_write", function (ev) {
    var text = ev && ev.detail !== undefined ? String(ev.detail) : "";
    var h = getHost();
    if (h && typeof h.copyClipboardAuth === "function" && BRIDGE_TOKEN) {
      try { h.copyClipboardAuth(BRIDGE_TOKEN, text); } catch (err) { console.warn("[kl-boot] copyClipboardAuth error:", err); }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).catch(function () {});
    }
  });

  function checkResumeHealth() {
    if (document.visibilityState === "hidden") return;
    fetch("/api/android/health", { cache: "no-store" }).catch(function () {});
  }
  document.addEventListener("visibilitychange", checkResumeHealth);
  window.addEventListener("focus", checkResumeHealth);
  window.addEventListener("kl:host-theme", syncTheme);

  var domSyncTimer = null;
  function scheduleDomSync() {
    if (domSyncTimer || document.visibilityState === "hidden") return;
    domSyncTimer = setTimeout(function () {
      domSyncTimer = null;
      if (!uiSignaled) checkRootMounted();
      syncTheme();
      syncRtlDirection();
      syncNativeAppearanceRow();
    }, 80);
  }

  function startObservers() {
    injectPlatformCss();
    updateVisualViewport();
    syncTheme();
    syncRtlDirection();
    checkRootMounted();
    syncNativeAppearanceRow();

    if (typeof MutationObserver === "function") {
      var bodyObs = new MutationObserver(scheduleDomSync);
      bodyObs.observe(document.body || document.documentElement, { childList: true, subtree: true });
      if (document.documentElement) {
        var attrObs = new MutationObserver(function () {
          syncTheme();
          syncRtlDirection();
        });
        attrObs.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "data-theme", "lang", "style"]
        });
      }
    }
    setTimeout(signalReady, 4500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObservers, { once: true });
  } else {
    startObservers();
  }
})();
