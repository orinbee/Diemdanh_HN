import { ref, onValue, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  db,
  auth,
  state,
  fetchClientPublicIp,
  getServerNow,
  formatTimeHHMMSS,
  formatDateYYYYMMDD,
  populateUnitsDatalist,
  getGuestBaseUrl
} from "./utils.js";
import { renderAdminDashboard, generateQrPrintSheet } from "./admin.js";
import { initReportsTab } from "./report.js";

let isDbListenerAttached = false;

window.openModal = function (id) {
  document.getElementById(id).classList.remove("hidden");
};
window.closeModal = function (id) {
  document.getElementById(id).classList.add("hidden");
};

window.handleAdminLogin = async function (e) {
  e.preventDefault();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const errBox = document.getElementById("login-error-box");
  const btn = document.getElementById("btn-admin-login");

  errBox.classList.add("hidden");
  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Đang xác thực...`;
  lucide.createIcons();

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    let msg = "Đăng nhập thất bại. Vui lòng kiểm tra lại Email hoặc Mật khẩu!";
    if (err.code === "auth/invalid-credential" || err.code === "auth/wrong-password" || err.code === "auth/user-not-found") {
      msg = "Sai Email hoặc Mật khẩu quản trị!";
    } else if (err.code === "auth/too-many-requests") {
      msg = "Thử sai quá nhiều lần. Vui lòng đợi ít phút rồi thử lại!";
    }
    errBox.textContent = msg;
    errBox.classList.remove("hidden");
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="log-in" class="w-4 h-4"></i> Đăng nhập Hệ thống`;
    lucide.createIcons();
  }
};

window.handleAdminLogout = async function () {
  if (!confirm("Bạn muốn đăng xuất khỏi trang quản trị?")) return;
  await signOut(auth);
  window.location.reload();
};

window.switchAdminTab = function (tabName) {
  ["dashboard", "reports", "qr", "settings"].forEach((t) => {
    const tabEl = document.getElementById(`admin-tab-${t}`);
    if (tabEl) tabEl.classList.add("hidden");
    const btn = document.getElementById(`tab-btn-${t}`);
    if (btn) btn.className = "admin-tab-btn py-3 text-sm font-medium border-b-2 border-transparent text-slate-500 hover:text-slate-800 flex items-center gap-2 whitespace-nowrap";
  });
  document.getElementById(`admin-tab-${tabName}`).classList.remove("hidden");
  const activeBtn = document.getElementById(`tab-btn-${tabName}`);
  activeBtn.className = "admin-tab-btn py-3 text-sm font-semibold border-b-2 border-red-600 text-red-700 flex items-center gap-2 whitespace-nowrap";

  if (tabName === "reports") {
    initReportsTab();
  } else if (tabName === "qr") {
    const filterSelect = document.getElementById("qr-filter-row");
    let opts = `<option value="ALL">Tất cả ${state.dbState.system.rowsCount} Dãy + QR Chung</option>`;
    opts += `<option value="GENERAL_ONLY">Chỉ in Mã QR Điểm danh Chung</option>`;
    for (let r = 1; r <= state.dbState.system.rowsCount; r++) {
      opts += `<option value="${r}">Chỉ in Dãy ${r} (Tổ ${r})</option>`;
    }
    filterSelect.innerHTML = opts;
    document.getElementById("qr-tables-per-row").value = state.dbState.system.tablesPerRow;
    document.getElementById("qr-seats-per-table").value = state.dbState.system.seatsPerTable;
    generateQrPrintSheet();
  } else if (tabName === "settings") {
    document.getElementById("cfg-rows-count").value = state.dbState.system.rowsCount;
    document.getElementById("cfg-tables-per-row").value = state.dbState.system.tablesPerRow;
    document.getElementById("cfg-seats-per-table").value = state.dbState.system.seatsPerTable;
    document.getElementById("cfg-allowed-ips").value = (state.dbState.system.allowed_ips || []).join(", ");
    const warnCheckbox = document.getElementById("cfg-warn-dup-unit");
    if (warnCheckbox) {
      warnCheckbox.checked = state.dbState.system.warnDuplicateUnit !== false;
    }
  }
};

async function seedInitialDatabase() {
  const confId = "CONF_" + Date.now();
  const todayStr = formatDateYYYYMMDD(new Date());
  const initialData = {
    system: {
      active_conference_id: confId,
      active_session_id: "SANG",
      allowed_ips: state.currentClientIp ? [state.currentClientIp] : [],
      rowsCount: 3,
      tablesPerRow: 11,
      seatsPerTable: 4,
      wifiRequired: true,
      warnDuplicateUnit: true
    },
    conferences: {
      [confId]: {
        title: "Hội nghị Triển khai nhiệm vụ công tác năm 2026",
        date: todayStr,
        sessions: {
          SANG: {
            name: "Phiên Sáng",
            start_time: "07:30",
            ontime_minutes: 15,
            cutoff_minutes: 25,
            order: 1,
            seats: {},
            general: {},
            devices: {}
          }
        }
      }
    }
  };
  await update(ref(db), initialData);
}

function attachDatabaseListener() {
  if (isDbListenerAttached) return;
  isDbListenerAttached = true;

  onValue(ref(db), async (snapshot) => {
    const val = snapshot.val();
    if (!val || !val.conferences || Object.keys(val.conferences).length === 0) {
      await seedInitialDatabase();
      return;
    }

    state.dbState.system = {
      active_conference_id: val.system?.active_conference_id || Object.keys(val.conferences)[0],
      active_session_id: val.system?.active_session_id || "SANG",
      allowed_ips: Array.isArray(val.system?.allowed_ips) ? val.system.allowed_ips : [],
      rowsCount: Number(val.system?.rowsCount || 3),
      tablesPerRow: Number(val.system?.tablesPerRow || 11),
      seatsPerTable: Number(val.system?.seatsPerTable || 4),
      wifiRequired: val.system?.wifiRequired !== false,
      warnDuplicateUnit: val.system?.warnDuplicateUnit !== false
    };
    state.dbState.conferences = val.conferences || {};

    if (!state.viewingConfId || !state.dbState.conferences[state.viewingConfId]) {
      state.viewingConfId = state.dbState.system.active_conference_id;
    }
    const currentConf = state.dbState.conferences[state.viewingConfId];
    if (currentConf && currentConf.sessions) {
      if (!state.viewingSessionId || !currentConf.sessions[state.viewingSessionId]) {
        state.viewingSessionId = currentConf.sessions[state.dbState.system.active_session_id]
          ? state.dbState.system.active_session_id
          : Object.keys(currentConf.sessions)[0];
      }
    }

    renderAdminDashboard();
  });
}

async function initAdminApp() {
  populateUnitsDatalist();
  lucide.createIcons();

  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    state.serverTimeOffset = snap.val() || 0;
  });

  onValue(ref(db, ".info/connected"), (snap) => {
    state.isFirebaseConnected = snap.val() === true;
    const badge = document.getElementById("fb-status-badge");
    if (badge) {
      if (state.isFirebaseConnected) {
        badge.className = "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200";
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>Đã kết nối Firebase</span>`;
      } else {
        badge.className = "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200";
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500 animate-ping"></span><span>Mất kết nối...</span>`;
      }
    }
  });

  await fetchClientPublicIp();

  onAuthStateChanged(auth, (user) => {
    if (user) {
      document.getElementById("admin-login-view").classList.add("hidden");
      document.getElementById("admin-view").classList.remove("hidden");
      document.getElementById("admin-user-email").textContent = user.email;
      document.getElementById("qr-base-url").value = getGuestBaseUrl();
      document.getElementById("new-conf-date").value = formatDateYYYYMMDD(new Date());
      attachDatabaseListener();
    } else {
      document.getElementById("admin-view").classList.add("hidden");
      document.getElementById("admin-login-view").classList.remove("hidden");
      const btn = document.getElementById("btn-admin-login");
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<i data-lucide="log-in" class="w-4 h-4"></i> Đăng nhập Hệ thống`;
      }
      lucide.createIcons();
    }
  });

  setInterval(() => {
    const clockEl = document.getElementById("admin-clock");
    if (clockEl) clockEl.textContent = formatTimeHHMMSS(getServerNow());
  }, 1000);
}

initAdminApp();