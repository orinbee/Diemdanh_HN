document.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("keydown", (e) => {
  if (
    e.key === "F12" ||
    (e.ctrlKey && e.shiftKey && ["I", "J", "C"].includes(e.key.toUpperCase())) ||
    (e.ctrlKey && e.key.toUpperCase() === "U")
  ) {
    e.preventDefault();
  }
});
import { firebaseConfig, QUANG_HA_UNITS } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  onValue,
  set,
  update,
  remove,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const auth = getAuth(app);

let serverTimeOffset = 0;
let dbState = {
  system: {
    active_conference_id: "",
    active_session_id: "",
    allowed_ips: [],
    rowsCount: 3,
    tablesPerRow: 11,
    seatsPerTable: 4,
    wifiRequired: true
  },
  conferences: {}
};

let viewingConfId = "";
let viewingSessionId = "";
let currentClientIp = "";
let deviceFingerprint = "";
let isFirebaseConnected = false;
let isDbListenerAttached = false;

const urlParams = new URLSearchParams(window.location.search);
const seatParam = urlParams.get('seat');
const modeParam = urlParams.get('mode');
const isGeneralCheckin = modeParam === "general";
const isSeatCheckin = Boolean(seatParam && seatParam.trim() !== "");
const isGuestMode = isGeneralCheckin || isSeatCheckin;

// ==================== 1. ĐĂNG NHẬP / ĐĂNG XUẤT ADMIN ====================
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

// ==================== 2. TỰ ĐỘNG DỌN CACHE PHIÊN CŨ ====================
function autoCleanStaleSessionCache(confId, sessId, sessObj) {
  const currentSignature = `${confId}__${sessId}`;
  const savedSig = localStorage.getItem("qh_last_session_sig");
  const savedTime = Number(localStorage.getItem("qh_last_scan_ts") || 0);
  const cutoffMs = Number(sessObj?.cutoff_minutes || 25) * 60 * 1000;

  if (savedSig && savedSig !== currentSignature) {
    Object.keys(localStorage).forEach((k) => {
      if (k !== "qh_checkin_device_fp_v1") localStorage.removeItem(k);
    });
    sessionStorage.clear();
  }

  if (savedTime > 0 && (Date.now() - savedTime) > cutoffMs) {
    sessionStorage.clear();
    localStorage.removeItem("qh_last_scan_ts");
  }

  localStorage.setItem("qh_last_session_sig", currentSignature);
}

// ==================== 3. ĐỊNH DANH THIẾT BỊ & IP PUBLIC ====================
function getOrCreateDeviceId() {
  const storageKey = "qh_checkin_device_fp_v1";
  let saved = localStorage.getItem(storageKey);
  if (saved) return saved;

  const raw = [
    navigator.userAgent,
    navigator.language,
    screen.width + "x" + screen.height,
    screen.colorDepth,
    new Date().getTimezoneOffset(),
    navigator.hardwareConcurrency || "4"
  ].join("|");

  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    const chr = raw.charCodeAt(i);
    hash = ((hash << 5) - hash) + chr;
    hash |= 0;
  }
  const rand = Math.random().toString(36).substring(2, 8);
  const fp = "dev_" + Math.abs(hash).toString(16) + "_" + rand;
  localStorage.setItem(storageKey, fp);
  return fp;
}

async function fetchClientPublicIp() {
  try {
    const res = await fetch("https://api.ipify.org?format=json", { cache: "no-store" });
    const data = await res.json();
    currentClientIp = data.ip || "";
  } catch (e) {
    try {
      const res2 = await fetch("https://api64.ipify.org?format=json", { cache: "no-store" });
      const data2 = await res2.json();
      currentClientIp = data2.ip || "";
    } catch (err) {
      currentClientIp = "";
    }
  }
  const adminIpEl = document.getElementById("current-admin-ip");
  if (adminIpEl) adminIpEl.textContent = currentClientIp || "Không xác định";
}

// ==================== 4. ĐỒNG BỘ GIỜ MÁY CHỦ FIREBASE ====================
function getServerNow() {
  return new Date(Date.now() + serverTimeOffset);
}

function formatTimeHHMMSS(dateObj) {
  return dateObj.toTimeString().split(" ")[0];
}

function formatDateYYYYMMDD(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function evaluateSessionTimeWindow(sessionObj, confDateStr) {
  if (!sessionObj || !sessionObj.start_time) {
    return { state: "closed", label: "Chưa cấu hình giờ", countdown: "", rangeStr: "" };
  }

  const now = getServerNow();
  const [hh, mm] = sessionObj.start_time.split(":").map(Number);
  
  let targetStart = new Date(now);
  if (confDateStr && /^\d{4}-\d{2}-\d{2}$/.test(confDateStr)) {
    const [yy, mo, dd] = confDateStr.split("-").map(Number);
    targetStart = new Date(yy, mo - 1, dd, hh, mm, 0, 0);
  } else {
    targetStart.setHours(hh, mm, 0, 0);
  }

  const ontimeMin = Number(sessionObj.ontime_minutes || 15);
  const cutoffMin = Number(sessionObj.cutoff_minutes || 25);

  const ontimeEnd = new Date(targetStart.getTime() + ontimeMin * 60000);
  const cutoffEnd = new Date(targetStart.getTime() + cutoffMin * 60000);

  const formatHM = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const rangeStr = `${formatHM(targetStart)} - ${formatHM(ontimeEnd)}`;

  if (now < targetStart) {
    const waitSec = Math.ceil((targetStart - now) / 1000);
    const waitMin = Math.floor(waitSec / 60);
    const remSec = waitSec % 60;
    return {
      state: "upcoming",
      label: `Mở lúc ${formatHM(targetStart)}`,
      countdown: `Còn ${waitMin}p ${remSec}s nữa mở cổng`,
      rangeStr
    };
  } else if (now <= ontimeEnd) {
    const remSec = Math.ceil((ontimeEnd - now) / 1000);
    const remMin = Math.floor(remSec / 60);
    const s = remSec % 60;
    return {
      state: "ontime",
      label: `Đúng giờ (${rangeStr})`,
      countdown: `Còn ${remMin}p ${s}s đúng giờ`,
      rangeStr
    };
  } else if (now <= cutoffEnd) {
    const remSec = Math.ceil((cutoffEnd - now) / 1000);
    const remMin = Math.floor(remSec / 60);
    const s = remSec % 60;
    return {
      state: "late",
      label: `Điểm danh muộn (đến ${formatHM(cutoffEnd)})`,
      countdown: `Còn ${remMin}p ${s}s trước khi khóa`,
      rangeStr
    };
  } else {
    return {
      state: "closed",
      label: `Đã đóng cổng (${formatHM(cutoffEnd)})`,
      countdown: `Đã quá ${cutoffMin} phút quy định`,
      rangeStr
    };
  }
}

function populateUnitsDatalist() {
  const datalist = document.getElementById("quang-ha-units");
  if (!datalist || !Array.isArray(QUANG_HA_UNITS)) return;
  datalist.innerHTML = QUANG_HA_UNITS.map((u) => `<option value="${escapeHtml(u)}">`).join("");
}

// ==================== 5. KHỞI TẠO & PHÂN LUỒNG XÁC THỰC ====================
async function initApp() {
  populateUnitsDatalist();
  lucide.createIcons();
  deviceFingerprint = getOrCreateDeviceId();

  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    serverTimeOffset = snap.val() || 0;
  });

  onValue(ref(db, ".info/connected"), (snap) => {
    isFirebaseConnected = snap.val() === true;
    const badge = document.getElementById("fb-status-badge");
    if (badge) {
      if (isFirebaseConnected) {
        badge.className = "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200";
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>Đã kết nối Firebase</span>`;
      } else {
        badge.className = "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200";
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500 animate-ping"></span><span>Mất kết nối...</span>`;
      }
    }
  });

  await fetchClientPublicIp();

  if (isGuestMode) {
    // Chế độ Đại biểu quét QR: không yêu cầu đăng nhập
    document.getElementById("guest-view").classList.remove("hidden");
    document.getElementById("admin-view").classList.add("hidden");
    document.getElementById("admin-login-view").classList.add("hidden");
    attachDatabaseListener(false);
  } else {
    // Chế độ Quản trị: bắt buộc kiểm tra đăng nhập Firebase Auth
    onAuthStateChanged(auth, (user) => {
      if (user) {
        document.getElementById("admin-login-view").classList.add("hidden");
        document.getElementById("guest-view").classList.add("hidden");
        document.getElementById("admin-view").classList.remove("hidden");
        document.getElementById("admin-user-email").textContent = user.email;
        document.getElementById("qr-base-url").value = window.location.origin + window.location.pathname;
        document.getElementById("new-conf-date").value = formatDateYYYYMMDD(new Date());
        attachDatabaseListener(true);
      } else {
        document.getElementById("admin-view").classList.add("hidden");
        document.getElementById("guest-view").classList.add("hidden");
        document.getElementById("admin-login-view").classList.remove("hidden");
        const btn = document.getElementById("btn-admin-login");
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = `<i data-lucide="log-in" class="w-4 h-4"></i> Đăng nhập Hệ thống`;
        }
        lucide.createIcons();
      }
    });
  }

  let lastGuestTimeState = "";
  setInterval(() => {
    const now = getServerNow();
    const clockEl = document.getElementById("admin-clock");
    if (clockEl) clockEl.textContent = formatTimeHHMMSS(now);

    if (isGuestMode) {
      const newState = updateGuestLiveClock();
      if (newState && lastGuestTimeState && newState !== lastGuestTimeState) {
        renderGuestScreen();
      }
      if (newState) lastGuestTimeState = newState;
    }
  }, 1000);
}

function attachDatabaseListener(isAdminAuthenticated) {
  if (isDbListenerAttached) return;
  isDbListenerAttached = true;

  onValue(ref(db), async (snapshot) => {
    const val = snapshot.val();
    if (!val || !val.conferences || Object.keys(val.conferences).length === 0) {
      if (isAdminAuthenticated) {
        await seedInitialDatabase();
      }
      return;
    }

    dbState.system = {
      active_conference_id: val.system?.active_conference_id || Object.keys(val.conferences)[0],
      active_session_id: val.system?.active_session_id || "SANG",
      allowed_ips: Array.isArray(val.system?.allowed_ips) ? val.system.allowed_ips : [],
      rowsCount: Number(val.system?.rowsCount || 3),
      tablesPerRow: Number(val.system?.tablesPerRow || 11),
      seatsPerTable: Number(val.system?.seatsPerTable || 4),
      wifiRequired: val.system?.wifiRequired !== false
    };
    dbState.conferences = val.conferences || {};

    const activeConfObj = dbState.conferences[dbState.system.active_conference_id];
    const activeSessObj = activeConfObj?.sessions?.[dbState.system.active_session_id];
    autoCleanStaleSessionCache(
      dbState.system.active_conference_id,
      dbState.system.active_session_id,
      activeSessObj
    );

    if (!viewingConfId || !dbState.conferences[viewingConfId]) {
      viewingConfId = dbState.system.active_conference_id;
    }
    const currentConf = dbState.conferences[viewingConfId];
    if (currentConf && currentConf.sessions) {
      if (!viewingSessionId || !currentConf.sessions[viewingSessionId]) {
        viewingSessionId = currentConf.sessions[dbState.system.active_session_id]
          ? dbState.system.active_session_id
          : Object.keys(currentConf.sessions)[0];
      }
    }

    if (isGuestMode) {
      renderGuestScreen();
    } else {
      renderAdminDashboard();
    }
  });
}

async function seedInitialDatabase() {
  const confId = "CONF_" + Date.now();
  const todayStr = formatDateYYYYMMDD(new Date());
  const initialData = {
    system: {
      active_conference_id: confId,
      active_session_id: "SANG",
      allowed_ips: currentClientIp ? [currentClientIp] : [],
      rowsCount: 3,
      tablesPerRow: 11,
      seatsPerTable: 4,
      wifiRequired: true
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

// ==================== 6. PHÂN TÍCH MÃ VỊ TRÍ & GUEST MODE ====================
function parseSeatCode(code) {
  if (!code) return { seatKey: "", label: "", shortLabel: "" };
  if (code.startsWith("GEN_")) {
    return {
      seatKey: code,
      label: "ĐIỂM DANH CHUNG (QR TỔNG)",
      shortLabel: "Điểm danh chung"
    };
  }
  const clean = code.toUpperCase().replace("-", "_");
  const parts = clean.split("_");
  if (parts.length === 3) {
    const rNum = parts[0].replace(/\D/g, "");
    const tNum = parts[1].replace(/\D/g, "").padStart(2, "0");
    const sNum = parts[2].replace(/\D/g, "").padStart(2, "0");
    return {
      seatKey: `D${rNum}_B${tNum}_G${sNum}`,
      label: `DÃY ${rNum} • BÀN ${tNum} • GHẾ ${sNum}`,
      shortLabel: `Dãy ${rNum} - Bàn ${tNum} - Ghế ${sNum}`
    };
  }
  if (parts.length === 2) {
    const tNum = parts[0].replace(/\D/g, "").padStart(2, "0");
    const sNum = parts[1].replace(/\D/g, "").padStart(2, "0");
    return {
      seatKey: `D1_B${tNum}_G${sNum}`,
      label: `DÃY 1 • BÀN ${tNum} • GHẾ ${sNum}`,
      shortLabel: `Dãy 1 - Bàn ${tNum} - Ghế ${sNum}`
    };
  }
  return { seatKey: clean, label: clean, shortLabel: clean };
}

function updateGuestLiveClock() {
  const activeConfId = dbState.system.active_conference_id;
  const activeSessId = dbState.system.active_session_id;
  const conf = dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];
  if (!conf || !sess) return "";

  const timeEval = evaluateSessionTimeWindow(sess, conf.date);
  const badge = document.getElementById("guest-time-badge");
  if (!badge) return timeEval.state;

  if (timeEval.state === "upcoming") {
    badge.className = "px-2.5 py-1 rounded-full font-bold bg-blue-100 text-blue-800";
    badge.textContent = timeEval.countdown;
  } else if (timeEval.state === "ontime") {
    badge.className = "px-2.5 py-1 rounded-full font-bold bg-emerald-100 text-emerald-800";
    badge.textContent = timeEval.countdown;
  } else if (timeEval.state === "late") {
    badge.className = "px-2.5 py-1 rounded-full font-bold bg-amber-100 text-amber-800";
    badge.textContent = timeEval.countdown;
  } else {
    badge.className = "px-2.5 py-1 rounded-full font-bold bg-rose-100 text-rose-800";
    badge.textContent = "Đã đóng điểm danh";
  }
  return timeEval.state;
}

function renderGuestScreen() {
  const parsedSeat = isGeneralCheckin
    ? { seatKey: "", label: "ĐIỂM DANH CHUNG (QR TỔNG)", shortLabel: "Điểm danh chung" }
    : parseSeatCode(seatParam);

  document.getElementById("guest-seat-label").textContent = parsedSeat.label;

  const activeConfId = dbState.system.active_conference_id;
  const activeSessId = dbState.system.active_session_id;
  const conf = dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];

  const bodyEl = document.getElementById("guest-body");
  if (!conf || !sess) {
    bodyEl.innerHTML = `<div class="text-center py-6 text-rose-600 font-semibold text-sm">Không tìm thấy phiên hội nghị đang hoạt động!</div>`;
    return;
  }

  document.getElementById("guest-conf-title").textContent = `${conf.title} (${formatDisplayDate(conf.date)})`;
  document.getElementById("guest-session-name").textContent = `${sess.name} (${sess.start_time})`;
  updateGuestLiveClock();

  const seatsData = sess.seats || {};
  const generalData = sess.general || {};
  const devicesData = sess.devices || {};
  const existingSeatInfo = isSeatCheckin ? seatsData[parsedSeat.seatKey] : null;
  const deviceUsedKey = devicesData[deviceFingerprint];

  // 1. Thiết bị này đã điểm danh thành công -> Luôn hiển thị màn hình xác nhận
  if (deviceUsedKey) {
    const isPrevGeneral = deviceUsedKey.startsWith("GEN_");
    const myRecord = isPrevGeneral ? generalData[deviceUsedKey] : seatsData[deviceUsedKey];
    const mySeatParsed = parseSeatCode(deviceUsedKey);
    const isLate = myRecord?.attendance_status === "late";

    bodyEl.innerHTML = `
      <div class="text-center space-y-4 py-2">
        <div class="w-16 h-16 rounded-full ${isLate ? 'bg-amber-100 text-amber-600' : 'bg-emerald-100 text-emerald-600'} flex items-center justify-center mx-auto">
          <i data-lucide="check-circle-2" class="w-9 h-9"></i>
        </div>
        <div>
          <span class="inline-block px-3 py-1 rounded-full text-xs font-bold uppercase ${isLate ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}">
            ${isLate ? 'Đã điểm danh (Đi muộn)' : 'Điểm danh thành công (Đúng giờ)'}
          </span>
          <h2 class="text-lg font-extrabold text-slate-900 mt-2">${escapeHtml(myRecord?.user_name || "Đại biểu")}</h2>
          <p class="text-xs font-medium text-slate-500 mt-0.5">${escapeHtml(myRecord?.unit || "")}</p>
        </div>
        <div class="bg-slate-50 rounded-xl p-3.5 border border-slate-200 text-left space-y-2 text-xs">
          <div class="flex justify-between"><span class="text-slate-500">Hình thức đã ghi nhận:</span><strong class="text-slate-900">${mySeatParsed.label}</strong></div>
          <div class="flex justify-between"><span class="text-slate-500">Thời gian quét:</span><strong class="font-mono text-slate-900">${myRecord?.checkin_time || "--:--"}</strong></div>
          <div class="flex justify-between"><span class="text-slate-500">Phiên họp:</span><strong class="text-slate-900">${escapeHtml(sess.name)}</strong></div>
        </div>
        <p class="text-[11px] text-slate-500 leading-relaxed">
          Mỗi thiết bị chỉ được chọn <b>01 trong 02 hình thức</b> (Quét QR tại bàn hoặc QR chung) trong phiên họp này.
        </p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // 2. Nếu quét QR tại bàn nhưng ghế đó vừa có người khác ngồi
  if (isSeatCheckin && existingSeatInfo && existingSeatInfo.user_name) {
    bodyEl.innerHTML = `
      <div class="text-center space-y-3 py-4">
        <div class="w-14 h-14 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center mx-auto">
          <i data-lucide="alert-triangle" class="w-7 h-7"></i>
        </div>
        <h3 class="text-base font-bold text-slate-900">Vị trí ghế này đã có người điểm danh</h3>
        <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
          Vị trí <b>${parsedSeat.label}</b> đã được ghi nhận cho đại biểu:<br/>
          <strong class="text-sm block mt-1">${escapeHtml(existingSeatInfo.user_name)}</strong>
          <span>(${escapeHtml(existingSeatInfo.unit)}) - Lúc ${existingSeatInfo.checkin_time}</span>
        </div>
        <p class="text-xs text-slate-500">Nếu bạn ngồi ở vị trí không có tem QR, vui lòng quét <b>Mã QR Điểm danh Chung</b> trên màn hình hội trường.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // 3. Kiểm tra Wi-Fi Hội trường
  const wifiRequired = dbState.system.wifiRequired;
  const allowedIps = dbState.system.allowed_ips || [];
  const isIpValid = !wifiRequired || allowedIps.length === 0 || allowedIps.includes(currentClientIp);

  if (!isIpValid) {
    bodyEl.innerHTML = `
      <div class="text-center space-y-4 py-3">
        <div class="w-14 h-14 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
          <i data-lucide="wifi-off" class="w-7 h-7"></i>
        </div>
        <div>
          <h3 class="text-base font-bold text-rose-700">Chưa kết nối Wi-Fi Hội trường</h3>
          <p class="text-xs text-slate-600 mt-1.5 leading-relaxed">
            Hệ thống yêu cầu kết nối mạng <b>Wi-Fi của Hội trường</b> để xác thực có mặt trực tiếp. Vui lòng tắt 4G/5G và kết nối đúng Wi-Fi hội nghị.
          </p>
        </div>
        <div class="bg-slate-100 rounded-xl p-2.5 text-[11px] font-mono text-slate-600">
          IP hiện tại của bạn: <b>${currentClientIp || "Không xác định"}</b>
        </div>
        <button onclick="window.location.reload()" class="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2">
          <i data-lucide="refresh-cw" class="w-4 h-4"></i> Tôi đã bật Wi-Fi, kiểm tra lại
        </button>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // 4. Kiểm tra khung giờ mở cổng
  const timeEval = evaluateSessionTimeWindow(sess, conf.date);
  if (timeEval.state === "upcoming") {
    bodyEl.innerHTML = `
      <div class="text-center space-y-3 py-5">
        <div class="w-14 h-14 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto">
          <i data-lucide="clock" class="w-7 h-7"></i>
        </div>
        <h3 class="text-base font-bold text-slate-900">Chưa đến giờ mở điểm danh</h3>
        <p class="text-xs text-slate-600">
          Phiên <b>${escapeHtml(sess.name)}</b> sẽ bắt đầu mở cổng điểm danh vào lúc <b>${sess.start_time}</b>. Hệ thống sẽ tự động mở biểu mẫu khi đến giờ.
        </p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  if (timeEval.state === "closed") {
    bodyEl.innerHTML = `
      <div class="text-center space-y-3 py-5">
        <div class="w-14 h-14 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
          <i data-lucide="lock" class="w-7 h-7"></i>
        </div>
        <h3 class="text-base font-bold text-rose-700">Đã hết thời gian điểm danh</h3>
        <p class="text-xs text-slate-600 leading-relaxed">
          Cổng quét QR của <b>${escapeHtml(sess.name)}</b> đã tự động khóa sau ${sess.cutoff_minutes} phút kể từ lúc ${sess.start_time}.<br/>
          Đại biểu đến muộn vui lòng liên hệ bàn Thư ký để được hỗ trợ điểm danh bổ sung.
        </p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // CHỐNG NHẢY FORM: Nếu form đã hiển thị rồi và người dùng đang nhập thì không vẽ lại innerHTML
  if (document.getElementById("guest-checkin-form")) {
    return;
  }

  // 5. Render Form nhập thông tin lần đầu
  const isLatePhase = timeEval.state === "late";
  bodyEl.innerHTML = `
    <form id="guest-checkin-form" onsubmit="submitGuestCheckin(event)" class="space-y-4">
      ${isLatePhase ? `
        <div class="bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2 rounded-xl text-xs flex items-center gap-2">
          <i data-lucide="alert-circle" class="w-4 h-4 shrink-0 text-amber-600"></i>
          <span>Đã quá ${sess.ontime_minutes} phút đầu giờ. Hệ thống sẽ ghi nhận trạng thái <b>Điểm danh muộn</b>.</span>
        </div>
      ` : `
        <div class="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-xl text-xs flex items-center gap-2">
          <i data-lucide="shield-check" class="w-4 h-4 shrink-0 text-emerald-600"></i>
          <span>${isGeneralCheckin ? 'Bạn đang điểm danh qua <b>Mã QR Chung</b>.' : 'Đã xác thực Wi-Fi & vị trí ghế.'} Mời nhập thông tin xác nhận có mặt.</span>
        </div>
      `}

      <div>
        <label class="block text-xs font-bold text-slate-700 mb-1">Họ và tên đại biểu <span class="text-red-600">*</span></label>
        <input type="text" id="guest-input-name" required autocomplete="name" placeholder="Nhập đầy đủ họ và tên..." class="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm font-semibold focus:ring-2 focus:ring-red-500 focus:border-red-500 outline-none" />
      </div>

      <div>
        <label class="block text-xs font-bold text-slate-700 mb-1">Đơn vị / Chi bộ công tác <span class="text-red-600">*</span></label>
        <input type="text" id="guest-input-unit" list="quang-ha-units" required placeholder="Gõ để tìm hoặc chọn đơn vị..." class="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm focus:ring-2 focus:ring-red-500 focus:border-red-500 outline-none" />
      </div>

      <button type="submit" id="btn-submit-checkin" class="w-full py-3 bg-red-700 hover:bg-red-800 text-white text-sm font-bold rounded-xl shadow-md flex items-center justify-center gap-2 transition">
        <i data-lucide="check-circle" class="w-4 h-4"></i> Xác nhận Điểm danh
      </button>
    </form>
  `;
  lucide.createIcons();
}

window.submitGuestCheckin = async function (e) {
  e.preventDefault();
  const nameInput = document.getElementById("guest-input-name");
  const unitInput = document.getElementById("guest-input-unit");
  const name = nameInput ? nameInput.value.trim() : "";
  const unit = unitInput ? unitInput.value.trim() : "";
  if (!name || !unit) return;

  const btn = document.getElementById("btn-submit-checkin");
  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Đang ghi nhận...`;
  lucide.createIcons();

  const activeConfId = dbState.system.active_conference_id;
  const activeSessId = dbState.system.active_session_id;
  const conf = dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];
  const parsedSeat = isSeatCheckin ? parseSeatCode(seatParam) : null;

  const timeEval = evaluateSessionTimeWindow(sess, conf.date);
  if (timeEval.state === "closed" || timeEval.state === "upcoming") {
    alert("Ngoài khung giờ điểm danh hợp lệ!");
    const formEl = document.getElementById("guest-checkin-form");
    if (formEl) formEl.remove();
    renderGuestScreen();
    return;
  }

  // Kiểm tra nhanh trên dữ liệu hiện tại trước khi ghi
  if (sess.devices && sess.devices[deviceFingerprint]) {
    renderGuestScreen();
    return;
  }
  if (!isGeneralCheckin && sess.seats && sess.seats[parsedSeat.seatKey]) {
    alert("Ghế này vừa có người khác điểm danh!");
    const formEl = document.getElementById("guest-checkin-form");
    if (formEl) formEl.remove();
    renderGuestScreen();
    return;
  }

  const attendanceStatus = timeEval.state === "late" ? "late" : "ontime";
  const nowStr = formatTimeHHMMSS(getServerNow());
  const baseSessPath = `conferences/${activeConfId}/sessions/${activeSessId}`;

  try {
    const updates = {};
    if (isGeneralCheckin) {
      const genKey = "GEN_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6);
      updates[`${baseSessPath}/general/${genKey}`] = {
        user_name: name,
        unit: unit,
        checkin_time: nowStr,
        attendance_status: attendanceStatus,
        device_id: deviceFingerprint,
        method: "qr_general"
      };
      updates[`${baseSessPath}/devices/${deviceFingerprint}`] = genKey;
    } else {
      updates[`${baseSessPath}/seats/${parsedSeat.seatKey}`] = {
        user_name: name,
        unit: unit,
        checkin_time: nowStr,
        attendance_status: attendanceStatus,
        device_id: deviceFingerprint,
        method: "qr"
      };
      updates[`${baseSessPath}/devices/${deviceFingerprint}`] = parsedSeat.seatKey;
    }

    await update(ref(db), updates);
    localStorage.setItem("qh_last_scan_ts", String(Date.now()));
    renderGuestScreen();
  } catch (err) {
    alert("Không thể ghi nhận điểm danh (có thể ghế đã có người ngồi hoặc mạng chập chờn): " + err.message);
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="check-circle" class="w-4 h-4"></i> Xác nhận Điểm danh`;
    lucide.createIcons();
  }
};

// ==================== 7. LOGIC GIAO DIỆN QUẢN TRỊ (ADMIN MODE) ====================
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
    let opts = `<option value="ALL">Tất cả ${dbState.system.rowsCount} Dãy + QR Chung</option>`;
    opts += `<option value="GENERAL_ONLY">Chỉ in Mã QR Điểm danh Chung</option>`;
    for (let r = 1; r <= dbState.system.rowsCount; r++) {
      opts += `<option value="${r}">Chỉ in Dãy ${r} (Tổ ${r})</option>`;
    }
    filterSelect.innerHTML = opts;
    document.getElementById("qr-tables-per-row").value = dbState.system.tablesPerRow;
    document.getElementById("qr-seats-per-table").value = dbState.system.seatsPerTable;
    generateQrPrintSheet();
  } else if (tabName === "settings") {
    document.getElementById("cfg-rows-count").value = dbState.system.rowsCount;
    document.getElementById("cfg-tables-per-row").value = dbState.system.tablesPerRow;
    document.getElementById("cfg-seats-per-table").value = dbState.system.seatsPerTable;
    document.getElementById("cfg-allowed-ips").value = (dbState.system.allowed_ips || []).join(", ");
  }
};

function renderAdminDashboard() {
  const selectEl = document.getElementById("select-conference");
  const confIds = Object.keys(dbState.conferences).sort().reverse();
  selectEl.innerHTML = confIds.map((id) => {
    const c = dbState.conferences[id];
    const isLive = id === dbState.system.active_conference_id;
    const prefix = isLive ? "🟢 [ĐANG MỞ QR] " : "⚪ ";
    return `<option value="${id}" ${id === viewingConfId ? "selected" : ""}>${prefix}${escapeHtml(c.title)} (Ngày ${formatDisplayDate(c.date)})</option>`;
  }).join("");

  const conf = dbState.conferences[viewingConfId];
  const sessionsContainer = document.getElementById("sessions-list-container");
  const totalSeatsCapacity = dbState.system.rowsCount * dbState.system.tablesPerRow * dbState.system.seatsPerTable;

  if (conf && conf.sessions) {
    const sessEntries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));
    sessionsContainer.innerHTML = sessEntries.map(([sId, sObj]) => {
      const isLiveSession = (viewingConfId === dbState.system.active_conference_id && sId === dbState.system.active_session_id);
      const isViewing = (sId === viewingSessionId);
      const countSeats = Object.keys(sObj.seats || {}).length;
      const countGen = Object.keys(sObj.general || {}).length;
      const totalAttended = countSeats + countGen;
      const timeEval = evaluateSessionTimeWindow(sObj, conf.date);

      let statusPill = `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">${timeEval.label}</span>`;
      if (timeEval.state === "ontime") statusPill = `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">${timeEval.label}</span>`;
      if (timeEval.state === "late") statusPill = `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700">${timeEval.label}</span>`;

      return `
        <div onclick="handleSelectSession('${sId}')" class="cursor-pointer rounded-xl p-4 border-2 transition ${isViewing ? 'border-red-600 bg-red-50/20' : 'border-slate-200 bg-white hover:border-slate-300'}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-sm text-slate-900">${escapeHtml(sObj.name)}</span>
                ${isLiveSession ? `<span class="px-2 py-0.5 rounded text-[10px] font-extrabold bg-emerald-600 text-white uppercase">Đang quét QR</span>` : ""}
              </div>
              <p class="text-xs text-slate-500 mt-1">
                Mở: <b>${sObj.start_time}</b> • Đúng giờ: <b>${sObj.ontime_minutes}p</b> • Đóng: <b>${sObj.cutoff_minutes}p</b>
              </p>
            </div>
            <button onclick="event.stopPropagation(); openEditSessionModal('${sId}')" title="Chỉnh sửa giờ phiên" class="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg">
              <i data-lucide="sliders-horizontal" class="w-4 h-4"></i>
            </button>
          </div>

          <div class="flex items-center justify-between mt-3">
            ${statusPill}
            <span class="text-xs font-bold text-slate-700" title="${countSeats} tại bàn + ${countGen} QR chung">
              ${totalAttended} có mặt (${countSeats}/${totalSeatsCapacity} ghế)
            </span>
          </div>

          <div class="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between">
            <span class="text-[11px] font-semibold ${isViewing ? 'text-red-700' : 'text-slate-400'}">
              ${isViewing ? '● Đang xem sơ đồ' : 'Bấm để xem sơ đồ'}
            </span>
            ${isLiveSession ? `
              <span class="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
                <i data-lucide="radio" class="w-3.5 h-3.5"></i> Đang nhận QR
              </span>
            ` : `
              <button onclick="event.stopPropagation(); activateSession('${viewingConfId}', '${sId}')" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg shadow-xs">
                Kích hoạt
              </button>
            `}
          </div>
        </div>
      `;
    }).join("");
  }

  const savedIps = dbState.system.allowed_ips || [];
  document.getElementById("saved-hall-ip").textContent = savedIps.length > 0 ? savedIps.join(", ") : "Chưa lưu IP";
  document.getElementById("toggle-wifi-required").checked = dbState.system.wifiRequired;
  const wifiBadge = document.getElementById("wifi-badge-status");
  if (dbState.system.wifiRequired) {
    wifiBadge.className = "px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200";
    wifiBadge.textContent = "Đang bật kiểm tra IP";
  } else {
    wifiBadge.className = "px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200";
    wifiBadge.textContent = "Đang tắt (Cho phép mọi mạng)";
  }

  renderSeatingMap();
  lucide.createIcons();
}

function renderSeatingMap() {
  const conf = dbState.conferences[viewingConfId];
  const sess = conf?.sessions?.[viewingSessionId];
  const gridEl = document.getElementById("seating-map-grid");
  const generalGridEl = document.getElementById("general-checkin-grid");

  if (!conf || !sess) {
    gridEl.innerHTML = `<div class="col-span-3 text-center py-8 text-slate-400 text-sm">Chưa có dữ liệu phiên điểm danh.</div>`;
    return;
  }

  document.getElementById("viewing-session-title").textContent = `Sơ đồ: ${conf.title} — ${sess.name} (${sess.start_time})`;
  const isLive = (viewingConfId === dbState.system.active_conference_id && viewingSessionId === dbState.system.active_session_id);
  const liveBadge = document.getElementById("viewing-session-live-badge");
  if (isLive) liveBadge.classList.remove("hidden");
  else liveBadge.classList.add("hidden");

  const rowsCount = dbState.system.rowsCount || 3;
  const tablesPerRow = dbState.system.tablesPerRow || 11;
  const seatsPerTable = dbState.system.seatsPerTable || 4;
  const seatsData = sess.seats || {};
  const generalData = sess.general || {};

  gridEl.className = `grid grid-cols-1 lg:grid-cols-${Math.min(rowsCount, 4)} gap-5 min-w-[960px] lg:min-w-0`;

  let countEmpty = 0;
  let countOntime = 0;
  let countLate = 0;
  let columnsHtml = "";

  const rowColors = [
    { header: "bg-red-800 text-white", border: "border-red-200 bg-red-50/20", tag: "Tổ 1 (Cánh trái)" },
    { header: "bg-slate-800 text-white", border: "border-slate-300 bg-slate-50/40", tag: "Tổ 2 (Trung tâm)" },
    { header: "bg-blue-900 text-white", border: "border-blue-200 bg-blue-50/20", tag: "Tổ 3 (Cánh phải)" }
  ];

  for (let r = 1; r <= rowsCount; r++) {
    const theme = rowColors[(r - 1) % rowColors.length];
    let rowAttendedCount = 0;
    let tablesHtml = "";

    for (let t = 1; t <= tablesPerRow; t++) {
      const tStr = String(t).padStart(2, "0");
      let seatsHtml = "";

      for (let s = 1; s <= seatsPerTable; s++) {
        const sStr = String(s).padStart(2, "0");
        const seatKey = `D${r}_B${tStr}_G${sStr}`;
        const record = seatsData[seatKey];

        if (!record) {
          countEmpty++;
          seatsHtml += `
            <button onclick="openSeatModal('${seatKey}')" title="Dãy ${r} - Bàn ${tStr} - Ghế ${s}" class="flex flex-col items-center justify-center p-1.5 rounded-lg border border-dashed border-slate-300 bg-white hover:bg-slate-100 text-slate-400 transition text-center min-h-[54px]">
              <span class="text-[10px] font-bold">Ghế ${s}</span>
              <span class="text-[9px] opacity-75">Trống</span>
            </button>
          `;
        } else {
          rowAttendedCount++;
          const isLate = record.attendance_status === "late";
          if (isLate) countLate++;
          else countOntime++;

          const cardStyle = isLate
            ? "bg-amber-50 border-amber-400 text-amber-950 hover:bg-amber-100"
            : "bg-emerald-50 border-emerald-500 text-emerald-950 hover:bg-emerald-100";
          const dotStyle = isLate ? "bg-amber-500" : "bg-emerald-600";

          seatsHtml += `
            <button onclick="openSeatModal('${seatKey}')" title="${escapeHtml(record.user_name)} - ${escapeHtml(record.unit)} (${record.checkin_time})" class="flex flex-col justify-between p-1.5 rounded-lg border-2 ${cardStyle} transition text-left min-h-[54px] shadow-2xs overflow-hidden">
              <div class="w-full flex items-center justify-between gap-1">
                <span class="text-[9px] font-extrabold uppercase opacity-75">G${s}</span>
                <span class="w-1.5 h-1.5 rounded-full ${dotStyle} shrink-0"></span>
              </div>
              <div class="w-full mt-0.5">
                <div class="text-[11px] font-bold truncate leading-tight">${escapeHtml(record.user_name)}</div>
                <div class="text-[9px] opacity-75 truncate leading-tight">${escapeHtml(record.unit)}</div>
              </div>
            </button>
          `;
        }
      }

      tablesHtml += `
        <div class="bg-white rounded-xl p-2.5 border border-slate-200 shadow-2xs">
          <div class="flex items-center justify-between mb-2">
            <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px] font-extrabold">Bàn ${t}</span>
            <span class="text-[10px] text-slate-400 font-medium">${seatsPerTable} ghế</span>
          </div>
          <div class="grid grid-cols-${Math.min(seatsPerTable, 4)} gap-1.5">
            ${seatsHtml}
          </div>
        </div>
      `;
    }

    const rowTotalSeats = tablesPerRow * seatsPerTable;
    columnsHtml += `
      <div class="rounded-2xl border-2 ${theme.border} overflow-hidden flex flex-col">
        <div class="${theme.header} px-4 py-2.5 flex items-center justify-between">
          <div>
            <h3 class="text-sm font-extrabold uppercase tracking-wide">DÃY ${r}</h3>
            <p class="text-[10px] opacity-80">${theme.tag}</p>
          </div>
          <span class="px-2.5 py-1 rounded-lg bg-white/15 text-xs font-bold">
            ${rowAttendedCount}/${rowTotalSeats} ghế
          </span>
        </div>
        <div class="p-3 space-y-2.5 flex-1">
          ${tablesHtml}
        </div>
      </div>
    `;
  }

  gridEl.innerHTML = columnsHtml;

  const genEntries = Object.entries(generalData);
  if (genEntries.length === 0) {
    generalGridEl.innerHTML = `<div class="col-span-full text-center py-4 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">Chưa có đại biểu nào điểm danh qua Mã QR Chung trong phiên này.</div>`;
  } else {
    generalGridEl.innerHTML = genEntries.map(([gKey, rec], idx) => {
      const isLate = rec.attendance_status === "late";
      if (isLate) countLate++;
      else countOntime++;

      const cardStyle = isLate
        ? "bg-amber-50 border-amber-300 text-amber-950 hover:bg-amber-100"
        : "bg-blue-50/70 border-blue-300 text-slate-900 hover:bg-blue-100/70";
      const badgeStyle = isLate ? "bg-amber-500 text-white" : "bg-blue-600 text-white";

      return `
        <button onclick="openGeneralRecordModal('${gKey}')" class="p-3 rounded-xl border ${cardStyle} text-left transition flex items-start justify-between gap-2 shadow-2xs">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-[10px] font-extrabold text-slate-400">#${idx + 1}</span>
              <span class="text-xs font-bold truncate">${escapeHtml(rec.user_name)}</span>
            </div>
            <div class="text-[11px] text-slate-600 truncate mt-0.5">${escapeHtml(rec.unit)}</div>
          </div>
          <span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${badgeStyle}">${rec.checkin_time}</span>
        </button>
      `;
    }).join("");
  }

  document.getElementById("stat-empty").textContent = countEmpty;
  document.getElementById("stat-ontime").textContent = countOntime;
  document.getElementById("stat-late").textContent = countLate;
  document.getElementById("stat-general-count").textContent = genEntries.length;
  document.getElementById("stat-total-present").textContent = countOntime + countLate;
}

// ==================== 8. CÁC THAO TÁC QUẢN TRỊ LÊN FIREBASE ====================
window.handleSelectConference = function (confId) {
  viewingConfId = confId;
  const conf = dbState.conferences[confId];
  if (conf && conf.sessions) {
    viewingSessionId = Object.keys(conf.sessions)[0];
  }
  renderAdminDashboard();
};

window.handleSelectSession = function (sessId) {
  viewingSessionId = sessId;
  renderAdminDashboard();
};

window.activateSession = async function (confId, sessId) {
  try {
    await update(ref(db, "system"), {
      active_conference_id: confId,
      active_session_id: sessId
    });
    viewingConfId = confId;
    viewingSessionId = sessId;
  } catch (err) {
    alert("Lỗi kích hoạt phiên: " + err.message);
  }
};

window.toggleNewConfAfternoon = function (val) {
  const box = document.getElementById("new-conf-s2-box");
  if (val === "fullday") box.classList.remove("hidden");
  else box.classList.add("hidden");
};

window.createNewConference = async function () {
  const title = document.getElementById("new-conf-title").value.trim();
  const date = document.getElementById("new-conf-date").value;
  const type = document.getElementById("new-conf-type").value;

  if (!title) {
    alert("Vui lòng nhập tên cuộc hội nghị!");
    return;
  }

  const confId = "CONF_" + Date.now();
  const sessions = {
    SANG: {
      name: "Phiên Sáng",
      start_time: document.getElementById("new-conf-s1-time").value || "07:30",
      ontime_minutes: Number(document.getElementById("new-conf-s1-ontime").value || 15),
      cutoff_minutes: Number(document.getElementById("new-conf-s1-cutoff").value || 25),
      order: 1,
      seats: {},
      general: {},
      devices: {}
    }
  };

  if (type === "fullday") {
    sessions.CHIEU = {
      name: "Phiên Chiều",
      start_time: document.getElementById("new-conf-s2-time").value || "13:30",
      ontime_minutes: Number(document.getElementById("new-conf-s2-ontime").value || 15),
      cutoff_minutes: Number(document.getElementById("new-conf-s2-cutoff").value || 25),
      order: 2,
      seats: {},
      general: {},
      devices: {}
    };
  }

  try {
    await update(ref(db), {
      [`conferences/${confId}`]: {
        title,
        date,
        sessions
      },
      "system/active_conference_id": confId,
      "system/active_session_id": "SANG"
    });

    viewingConfId = confId;
    viewingSessionId = "SANG";
    document.getElementById("new-conf-title").value = "";
    closeModal("modal-new-conf");
  } catch (err) {
    alert("Không thể lưu hội nghị lên Firebase: " + err.message);
  }
};

window.openEditSessionModal = function (sessId) {
  const conf = dbState.conferences[viewingConfId];
  const sess = conf?.sessions?.[sessId];
  if (!sess) return;

  document.getElementById("modal-session-title").textContent = "Chỉnh sửa thông tin phiên";
  document.getElementById("edit-session-id").value = sessId;
  document.getElementById("sess-name").value = sess.name;
  document.getElementById("sess-start-time").value = sess.start_time;
  document.getElementById("sess-ontime-min").value = sess.ontime_minutes;
  document.getElementById("sess-cutoff-min").value = sess.cutoff_minutes;
  openModal("modal-new-session");
};

window.saveSessionForm = async function () {
  const editId = document.getElementById("edit-session-id").value;
  const name = document.getElementById("sess-name").value.trim();
  const startTime = document.getElementById("sess-start-time").value;
  const ontimeMin = Number(document.getElementById("sess-ontime-min").value || 15);
  const cutoffMin = Number(document.getElementById("sess-cutoff-min").value || 25);

  if (!name || !startTime) {
    alert("Vui lòng nhập tên phiên và giờ mở cổng!");
    return;
  }

  const targetSessId = editId || ("SESS_" + Date.now());
  const conf = dbState.conferences[viewingConfId];
  const existingOrder = editId ? (conf.sessions[editId]?.order || 1) : (Object.keys(conf.sessions || {}).length + 1);

  try {
    await update(ref(db, `conferences/${viewingConfId}/sessions/${targetSessId}`), {
      name,
      start_time: startTime,
      ontime_minutes: ontimeMin,
      cutoff_minutes: cutoffMin,
      order: existingOrder
    });
    document.getElementById("edit-session-id").value = "";
    closeModal("modal-new-session");
  } catch (err) {
    alert("Lỗi lưu phiên: " + err.message);
  }
};

window.deleteCurrentConference = async function () {
  const confIds = Object.keys(dbState.conferences);
  if (confIds.length <= 1) {
    alert("Hệ thống cần giữ lại ít nhất 01 cuộc hội nghị!");
    return;
  }
  const conf = dbState.conferences[viewingConfId];
  if (!confirm(`Bạn có chắc chắn muốn xóa "${conf.title}" và toàn bộ dữ liệu điểm danh của hội nghị này?`)) return;

  await remove(ref(db, `conferences/${viewingConfId}`));
  const remainingId = confIds.find((id) => id !== viewingConfId);
  const firstSess = Object.keys(dbState.conferences[remainingId].sessions)[0];
  await update(ref(db, "system"), {
    active_conference_id: remainingId,
    active_session_id: firstSess
  });
  viewingConfId = remainingId;
  viewingSessionId = firstSess;
};

window.captureAndSaveCurrentIp = async function () {
  await fetchClientPublicIp();
  if (!currentClientIp) {
    alert("Không lấy được địa chỉ IP Public hiện tại. Vui lòng kiểm tra kết nối mạng!");
    return;
  }
  await update(ref(db, "system"), {
    allowed_ips: [currentClientIp],
    wifiRequired: true
  });
  alert(`Đã lưu IP Wi-Fi Hội trường thành công: ${currentClientIp}`);
};

window.toggleWifiRequired = async function (checked) {
  await update(ref(db, "system"), { wifiRequired: checked });
};

window.saveSystemConfig = async function () {
  const rowsCount = Number(document.getElementById("cfg-rows-count").value || 3);
  const tablesPerRow = Number(document.getElementById("cfg-tables-per-row").value || 11);
  const seatsPerTable = Number(document.getElementById("cfg-seats-per-table").value || 4);
  const rawIps = document.getElementById("cfg-allowed-ips").value;
  const allowedIps = rawIps.split(",").map((s) => s.trim()).filter(Boolean);

  await update(ref(db, "system"), {
    rowsCount,
    tablesPerRow,
    seatsPerTable,
    allowed_ips: allowedIps
  });
  alert("Đã lưu cấu hình sơ đồ 3 Tổ và Wi-Fi thành công!");
  switchAdminTab("dashboard");
};

// ==================== 9. CHI TIẾT GHẾ, QR CHUNG & ĐIỂM DANH BỔ SUNG ====================
window.openGeneralRecordModal = function (genKey) {
  const conf = dbState.conferences[viewingConfId];
  const sess = conf?.sessions?.[viewingSessionId];
  const record = sess?.general?.[genKey];
  if (!record) return;

  document.getElementById("modal-seat-header").textContent = `Điểm danh qua Mã QR Chung (${sess.name})`;
  const isLate = record.attendance_status === "late";
  document.getElementById("modal-seat-body").innerHTML = `
    <div class="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-2 text-sm">
      <div class="flex justify-between"><span class="text-slate-500">Đại biểu:</span><strong class="text-slate-900">${escapeHtml(record.user_name)}</strong></div>
      <div class="flex justify-between"><span class="text-slate-500">Đơn vị:</span><strong class="text-slate-900 text-right">${escapeHtml(record.unit)}</strong></div>
      <div class="flex justify-between"><span class="text-slate-500">Giờ điểm danh:</span><strong class="font-mono">${record.checkin_time}</strong></div>
      <div class="flex justify-between"><span class="text-slate-500">Trạng thái:</span>
        <span class="px-2 py-0.5 rounded text-xs font-bold ${isLate ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}">
          ${isLate ? 'Đi muộn' : 'Đúng giờ'}
        </span>
      </div>
    </div>
    <div class="pt-2 flex justify-between items-center gap-2">
      <button onclick="releaseGeneralRecord('${genKey}', '${record.device_id || ''}')" class="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5">
        <i data-lucide="user-x" class="w-4 h-4"></i> Hủy điểm danh này
      </button>
      <button onclick="closeModal('modal-seat-detail')" class="px-4 py-2.5 bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl">Đóng</button>
    </div>
  `;
  openModal("modal-seat-detail");
  lucide.createIcons();
};

window.releaseGeneralRecord = async function (genKey, deviceId) {
  if (!confirm("Hủy lượt điểm danh này và cho phép thiết bị đó quét lại?")) return;
  const updates = {
    [`conferences/${viewingConfId}/sessions/${viewingSessionId}/general/${genKey}`]: null
  };
  if (deviceId) {
    updates[`conferences/${viewingConfId}/sessions/${viewingSessionId}/devices/${deviceId}`] = null;
  }
  await update(ref(db), updates);
  closeModal("modal-seat-detail");
};

window.openSeatModal = function (seatKey) {
  const conf = dbState.conferences[viewingConfId];
  const sess = conf?.sessions?.[viewingSessionId];
  const record = sess?.seats?.[seatKey];
  const parsed = parseSeatCode(seatKey);

  document.getElementById("modal-seat-header").textContent = `${parsed.label} (${sess.name})`;
  const body = document.getElementById("modal-seat-body");

  if (record) {
    const isLate = record.attendance_status === "late";
    body.innerHTML = `
      <div class="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-2 text-sm">
        <div class="flex justify-between"><span class="text-slate-500">Đại biểu:</span><strong class="text-slate-900">${escapeHtml(record.user_name)}</strong></div>
        <div class="flex justify-between"><span class="text-slate-500">Đơn vị:</span><strong class="text-slate-900 text-right">${escapeHtml(record.unit)}</strong></div>
        <div class="flex justify-between"><span class="text-slate-500">Giờ điểm danh:</span><strong class="font-mono">${record.checkin_time}</strong></div>
        <div class="flex justify-between"><span class="text-slate-500">Trạng thái:</span>
          <span class="px-2 py-0.5 rounded text-xs font-bold ${isLate ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}">
            ${isLate ? 'Đi muộn' : 'Đúng giờ'}
          </span>
        </div>
        <div class="flex justify-between"><span class="text-slate-500">Hình thức:</span><span>${record.method === 'manual' ? 'Thư ký nhập thủ công' : 'Quét mã QR tại bàn'}</span></div>
      </div>
      <div class="pt-2 flex justify-between items-center gap-2">
        <button onclick="releaseSeat('${seatKey}', '${record.device_id || ''}')" class="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5">
          <i data-lucide="user-x" class="w-4 h-4"></i> Hủy điểm danh / Giải phóng ghế
        </button>
        <button onclick="closeModal('modal-seat-detail')" class="px-4 py-2.5 bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl">Đóng</button>
      </div>
    `;
  } else {
    body.innerHTML = `
      <p class="text-xs text-slate-500">Vị trí này hiện đang trống. Bạn có thể điểm danh bổ sung trực tiếp cho đại biểu ngồi tại đây:</p>
      <div class="space-y-3">
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">Họ và tên đại biểu</label>
          <input type="text" id="manual-seat-name" placeholder="Nhập họ và tên..." class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">Đơn vị / Chi bộ</label>
          <input type="text" id="manual-seat-unit" list="quang-ha-units" placeholder="Chọn hoặc nhập đơn vị..." class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">Trạng thái ghi nhận</label>
          <select id="manual-seat-status" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-semibold">
            <option value="ontime">Đúng giờ</option>
            <option value="late">Đi muộn</option>
          </select>
        </div>
      </div>
      <div class="pt-3 flex justify-end gap-2">
        <button onclick="closeModal('modal-seat-detail')" class="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">Hủy</button>
        <button onclick="submitManualSeatCheckin('${seatKey}')" class="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl">Xác nhận điểm danh</button>
      </div>
    `;
  }
  openModal("modal-seat-detail");
  lucide.createIcons();
};

window.openManualCheckinModal = function () {
  const conf = dbState.conferences[viewingConfId];
  const sess = conf?.sessions?.[viewingSessionId];
  const seatsData = sess?.seats || {};

  let firstEmpty = "D1_B01_G01";
  outer: for (let r = 1; r <= dbState.system.rowsCount; r++) {
    for (let t = 1; t <= dbState.system.tablesPerRow; t++) {
      for (let s = 1; s <= dbState.system.seatsPerTable; s++) {
        const k = `D${r}_B${String(t).padStart(2, "0")}_G${String(s).padStart(2, "0")}`;
        if (!seatsData[k]) {
          firstEmpty = k;
          break outer;
        }
      }
    }
  }
  openSeatModal(firstEmpty);
};

window.submitManualSeatCheckin = async function (seatKey) {
  const name = document.getElementById("manual-seat-name").value.trim();
  const unit = document.getElementById("manual-seat-unit").value.trim();
  const status = document.getElementById("manual-seat-status").value;

  if (!name || !unit) {
    alert("Vui lòng nhập đầy đủ họ tên và đơn vị!");
    return;
  }

  const nowStr = formatTimeHHMMSS(getServerNow());
  await set(ref(db, `conferences/${viewingConfId}/sessions/${viewingSessionId}/seats/${seatKey}`), {
    user_name: name,
    unit: unit,
    checkin_time: nowStr,
    attendance_status: status,
    method: "manual"
  });
  closeModal("modal-seat-detail");
};

window.releaseSeat = async function (seatKey, deviceId) {
  if (!confirm("Giải phóng ghế này để đại biểu khác ngồi hoặc cho phép đại biểu quét lại ở ghế mới?")) return;
  const updates = {
    [`conferences/${viewingConfId}/sessions/${viewingSessionId}/seats/${seatKey}`]: null
  };
  if (deviceId) {
    updates[`conferences/${viewingConfId}/sessions/${viewingSessionId}/devices/${deviceId}`] = null;
  }
  await update(ref(db), updates);
  closeModal("modal-seat-detail");
};

// ==================== 10. MODAL CHIẾU MÃ QR CHUNG & IN TEM QR ====================
window.openGeneralQrModal = function () {
  const baseUrl = (window.location.origin + window.location.pathname).replace(/\/$/, "");
  const generalUrl = `${baseUrl}/?mode=general`;
  const activeConf = dbState.conferences[dbState.system.active_conference_id];

  document.getElementById("modal-general-qr-conf").textContent = activeConf ? activeConf.title : "Hội nghị Đảng ủy xã Quảng Hà";
  document.getElementById("general-qr-link-input").value = generalUrl;

  const box = document.getElementById("general-qr-canvas");
  box.innerHTML = "";
  new QRCode(box, {
    text: generalUrl,
    width: 240,
    height: 240,
    colorDark: "#000000",
    colorLight: "#ffffff",
    correctLevel: QRCode.CorrectLevel.H
  });

  openModal("modal-general-qr");
  lucide.createIcons();
};

window.copyGeneralQrLink = function () {
  const input = document.getElementById("general-qr-link-input");
  input.select();
  navigator.clipboard.writeText(input.value);
  alert("Đã sao chép đường link điểm danh chung!");
};

window.generateQrPrintSheet = function () {
  const baseUrl = document.getElementById("qr-base-url").value.trim().replace(/\/$/, "");
  const filterRow = document.getElementById("qr-filter-row").value;
  const rowsTotal = dbState.system.rowsCount || 3;
  const tablesPerRow = Number(document.getElementById("qr-tables-per-row").value || 11);
  const seatsPerTable = Number(document.getElementById("qr-seats-per-table").value || 4);
  const grid = document.getElementById("qr-cards-grid");

  grid.innerHTML = "";

  if (filterRow === "ALL" || filterRow === "GENERAL_ONLY") {
    const genUrl = `${baseUrl}/?mode=general`;
    const genCard = document.createElement("div");
    genCard.className = "qr-card-item border-2 border-red-700 rounded-xl p-3 flex flex-col items-center justify-center text-center bg-red-50/30";
    genCard.innerHTML = `
      <div class="text-[10px] font-bold uppercase tracking-wider text-red-700">Đảng ủy xã Quảng Hà</div>
      <div class="mt-0.5 px-2.5 py-0.5 rounded bg-red-700 text-white text-[10px] font-extrabold uppercase tracking-wider">MÃ QR CHUNG</div>
      <div id="qr-box-GENERAL" class="my-1.5 p-1 bg-white"></div>
      <div class="text-sm font-black text-slate-900 tracking-wide">ĐIỂM DANH TỔNG</div>
      <div class="text-[9px] text-slate-600 mt-0.5">Dành cho đại biểu không ngồi ghế cố định</div>
    `;
    grid.appendChild(genCard);

    new QRCode(document.getElementById("qr-box-GENERAL"), {
      text: genUrl,
      width: 110,
      height: 110,
      colorDark: "#000000",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  if (filterRow === "GENERAL_ONLY") return;

  const startRow = filterRow === "ALL" ? 1 : Number(filterRow);
  const endRow = filterRow === "ALL" ? rowsTotal : Number(filterRow);

  for (let r = startRow; r <= endRow; r++) {
    for (let t = 1; t <= tablesPerRow; t++) {
      const tStr = String(t).padStart(2, "0");
      for (let s = 1; s <= seatsPerTable; s++) {
        const sStr = String(s).padStart(2, "0");
        const seatCode = `D${r}_B${tStr}_G${sStr}`;
        const fullUrl = `${baseUrl}/?seat=${seatCode}`;

        const card = document.createElement("div");
        card.className = "qr-card-item border border-slate-300 rounded-xl p-3 flex flex-col items-center justify-center text-center bg-white";
        card.innerHTML = `
          <div class="text-[10px] font-bold uppercase tracking-wider text-red-700">Đảng ủy xã Quảng Hà</div>
          <div class="mt-0.5 px-2 py-0.5 rounded bg-slate-900 text-amber-300 text-[10px] font-extrabold uppercase tracking-wider">DÃY ${r} (TỔ ${r})</div>
          <div id="qr-box-${seatCode}" class="my-1.5 p-1 bg-white"></div>
          <div class="text-sm font-black text-slate-900 tracking-wide">BÀN ${tStr} - GHẾ ${sStr}</div>
          <div class="text-[9px] text-slate-500 mt-0.5">Quét mã để điểm danh hội nghị</div>
        `;
        grid.appendChild(card);

        new QRCode(document.getElementById(`qr-box-${seatCode}`), {
          text: fullUrl,
          width: 110,
          height: 110,
          colorDark: "#000000",
          colorLight: "#ffffff",
          correctLevel: QRCode.CorrectLevel.M
        });
      }
    }
  }
};

// ==================== 11. XUẤT BÁO CÁO EXCEL TỔNG HỢP ====================
window.exportConferenceExcel = function () {
  const conf = dbState.conferences[viewingConfId];
  if (!conf || !conf.sessions) return;

  const sessEntries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));
  const rows = [];
  let stt = 1;

  sessEntries.forEach(([sId, sObj]) => {
    const seats = sObj.seats || {};
    Object.entries(seats).sort().forEach(([seatKey, rec]) => {
      const parsed = parseSeatCode(seatKey);
      rows.push({
        "STT": stt++,
        "Phiên điểm danh": sObj.name,
        "Vị trí / Hình thức": parsed.shortLabel,
        "Họ và tên đại biểu": rec.user_name,
        "Đơn vị / Chi bộ": rec.unit,
        "Thời gian quét": rec.checkin_time,
        "Trạng thái": rec.attendance_status === "late" ? "Đi muộn" : "Đúng giờ",
        "Nguồn": rec.method === "manual" ? "Thư ký nhập" : "Quét QR tại bàn"
      });
    });

    const general = sObj.general || {};
    Object.entries(general).forEach(([genKey, rec]) => {
      rows.push({
        "STT": stt++,
        "Phiên điểm danh": sObj.name,
        "Vị trí / Hình thức": "Điểm danh chung",
        "Họ và tên đại biểu": rec.user_name,
        "Đơn vị / Chi bộ": rec.unit,
        "Thời gian quét": rec.checkin_time,
        "Trạng thái": rec.attendance_status === "late" ? "Đi muộn" : "Đúng giờ",
        "Nguồn": "Quét QR chung"
      });
    });
  });

  if (rows.length === 0) {
    alert("Chưa có dữ liệu đại biểu điểm danh trong hội nghị này!");
    return;
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [
    { wch: 6 }, { wch: 18 }, { wch: 24 }, { wch: 26 },
    { wch: 36 }, { wch: 15 }, { wch: 14 }, { wch: 18 }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "DanhSachDiemDanh");
  XLSX.writeFile(wb, `DiemDanh_${conf.date || "HoiNghi"}.xlsx`);
};
// ==================== THỐNG KÊ & BÁO CÁO THEO HỘI NGHỊ ====================
function initReportsTab() {
  const confSelect = document.getElementById("report-select-conf");
  const confIds = Object.keys(dbState.conferences).sort().reverse();
  confSelect.innerHTML = confIds.map((id) => {
    const c = dbState.conferences[id];
    return `<option value="${id}" ${id === viewingConfId ? "selected" : ""}>${escapeHtml(c.title)} (${formatDisplayDate(c.date)})</option>`;
  }).join("");

  handleReportConfChange(confSelect.value || viewingConfId);
}

window.handleReportConfChange = function (confId) {
  const conf = dbState.conferences[confId];
  const sessSelect = document.getElementById("report-select-session");
  let opts = `<option value="ALL">Tất cả các phiên trong hội nghị</option>`;

  if (conf && conf.sessions) {
    const entries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));
    entries.forEach(([sId, sObj]) => {
      opts += `<option value="${sId}">${escapeHtml(sObj.name)} (Mở lúc ${sObj.start_time})</option>`;
    });
  }
  sessSelect.innerHTML = opts;
  renderReportsDashboard();
};

function collectReportRecords(confId, targetSessId) {
  const conf = dbState.conferences[confId];
  if (!conf || !conf.sessions) return [];

  const records = [];
  const sessEntries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));

  sessEntries.forEach(([sId, sObj]) => {
    if (targetSessId !== "ALL" && sId !== targetSessId) return;

    Object.entries(sObj.seats || {}).sort().forEach(([seatKey, rec]) => {
      const parsed = parseSeatCode(seatKey);
      records.push({
        sessionName: sObj.name,
        location: parsed.shortLabel,
        userName: rec.user_name || "",
        unit: (rec.unit || "").trim(),
        checkinTime: rec.checkin_time || "",
        status: rec.attendance_status === "late" ? "late" : "ontime",
        sourceType: "seat",
        sourceLabel: rec.method === "manual" ? "Thư ký nhập" : "Quét QR tại bàn"
      });
    });

    Object.entries(sObj.general || {}).forEach(([, rec]) => {
      records.push({
        sessionName: sObj.name,
        location: "Điểm danh chung",
        userName: rec.user_name || "",
        unit: (rec.unit || "").trim(),
        checkinTime: rec.checkin_time || "",
        status: rec.attendance_status === "late" ? "late" : "ontime",
        sourceType: "general",
        sourceLabel: "Quét QR chung"
      });
    });
  });

  return records;
}

window.renderReportsDashboard = function () {
  const confId = document.getElementById("report-select-conf").value;
  const sessId = document.getElementById("report-select-session").value;
  const searchKw = (document.getElementById("rep-search-unit").value || "").toLowerCase().trim();
  const statusFilter = document.getElementById("rep-filter-unit-status").value;

  const records = collectReportRecords(confId, sessId);
  const total = records.length;
  const ontimeCount = records.filter((r) => r.status === "ontime").length;
  const lateCount = records.filter((r) => r.status === "late").length;
  const seatCount = records.filter((r) => r.sourceType === "seat").length;
  const genCount = records.filter((r) => r.sourceType === "general").length;

  // Gom nhóm theo tên Đơn vị
  const unitMap = new Map();
  QUANG_HA_UNITS.forEach((u) => {
    unitMap.set(u, { unitName: u, total: 0, ontime: 0, late: 0, members: [] });
  });

  records.forEach((rec) => {
    const uKey = rec.unit || "Đơn vị khác";
    if (!unitMap.has(uKey)) {
      unitMap.set(uKey, { unitName: uKey, total: 0, ontime: 0, late: 0, members: [] });
    }
    const item = unitMap.get(uKey);
    item.total += 1;
    if (rec.status === "late") item.late += 1;
    else item.ontime += 1;
    item.members.push(`${rec.userName} (${rec.checkinTime})`);
  });

  const allUnitsStats = Array.from(unitMap.values());
  const activeUnitsCount = allUnitsStats.filter((u) => u.total > 0).length;

  // Cập nhật 4 thẻ KPI
  document.getElementById("rep-kpi-total").textContent = total;
  document.getElementById("rep-kpi-sub-method").textContent = `${seatCount} tại bàn • ${genCount} QR chung`;
  document.getElementById("rep-kpi-ontime").textContent = ontimeCount;
  document.getElementById("rep-kpi-ontime-pct").textContent = `Chiếm ${total ? Math.round((ontimeCount / total) * 100) : 0}% tổng số`;
  document.getElementById("rep-kpi-late").textContent = lateCount;
  document.getElementById("rep-kpi-late-pct").textContent = `Chiếm ${total ? Math.round((lateCount / total) * 100) : 0}% tổng số`;
  document.getElementById("rep-kpi-units").textContent = `${activeUnitsCount} / ${allUnitsStats.length}`;

  // Lọc bảng đơn vị
  const filteredUnits = allUnitsStats.filter((u) => {
    if (searchKw && !u.unitName.toLowerCase().includes(searchKw)) return false;
    if (statusFilter === "PRESENT" && u.total === 0) return false;
    if (statusFilter === "ABSENT" && u.total > 0) return false;
    return true;
  });

  const tbody = document.getElementById("rep-units-tbody");
  if (filteredUnits.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-400">Không tìm thấy đơn vị phù hợp với bộ lọc.</td></tr>`;
  } else {
    tbody.innerHTML = filteredUnits.map((u, idx) => {
      const rowBg = u.total > 0 ? "bg-white hover:bg-slate-50" : "bg-slate-50/40 text-slate-400";
      return `
        <tr class="${rowBg}">
          <td class="py-2.5 px-3 text-center font-semibold">${idx + 1}</td>
          <td class="py-2.5 px-3 font-bold ${u.total > 0 ? 'text-slate-900' : 'text-slate-500'}">${escapeHtml(u.unitName)}</td>
          <td class="py-2.5 px-3 text-center font-extrabold ${u.total > 0 ? 'text-blue-700' : ''}">${u.total}</td>
          <td class="py-2.5 px-3 text-center font-bold ${u.ontime > 0 ? 'text-emerald-700' : ''}">${u.ontime}</td>
          <td class="py-2.5 px-3 text-center font-bold ${u.late > 0 ? 'text-amber-600' : ''}">${u.late}</td>
          <td class="py-2.5 px-3 text-[11px] text-slate-600">${u.members.length > 0 ? escapeHtml(u.members.join("; ")) : "—"}</td>
        </tr>
      `;
    }).join("");
  }
  lucide.createIcons();
};

window.exportDetailedReportExcel = function () {
  const confId = document.getElementById("report-select-conf").value;
  const sessId = document.getElementById("report-select-session").value;
  const conf = dbState.conferences[confId];
  if (!conf) return;

  const records = collectReportRecords(confId, sessId);
  if (records.length === 0) {
    alert("Chưa có dữ liệu điểm danh để xuất báo cáo!");
    return;
  }

  // Sheet 1: Danh sách chi tiết đại biểu
  const detailRows = records.map((r, i) => ({
    "STT": i + 1,
    "Phiên họp": r.sessionName,
    "Vị trí / Hình thức": r.location,
    "Họ và tên đại biểu": r.userName,
    "Đơn vị / Chi bộ": r.unit,
    "Giờ điểm danh": r.checkinTime,
    "Trạng thái": r.status === "late" ? "Đi muộn" : "Đúng giờ",
    "Nguồn ghi nhận": r.sourceLabel
  }));

  // Sheet 2: Tổng hợp theo Đơn vị / Chi bộ
  const unitMap = new Map();
  QUANG_HA_UNITS.forEach((u) => unitMap.set(u, { unitName: u, total: 0, ontime: 0, late: 0, members: [] }));
  records.forEach((r) => {
    const k = r.unit || "Đơn vị khác";
    if (!unitMap.has(k)) unitMap.set(k, { unitName: k, total: 0, ontime: 0, late: 0, members: [] });
    const item = unitMap.get(k);
    item.total++;
    if (r.status === "late") item.late++;
    else item.ontime++;
    item.members.push(r.userName);
  });

  const summaryRows = Array.from(unitMap.values()).map((u, i) => ({
    "STT": i + 1,
    "Đơn vị / Chi bộ trực thuộc": u.unitName,
    "Tổng số có mặt": u.total,
    "Đúng giờ": u.ontime,
    "Đi muộn": u.late,
    "Danh sách đại biểu tham dự": u.members.join(", ")
  }));

  const wb = XLSX.utils.book_new();
  const wsDetail = XLSX.utils.json_to_sheet(detailRows);
  wsDetail["!cols"] = [{ wch: 6 }, { wch: 16 }, { wch: 24 }, { wch: 26 }, { wch: 36 }, { wch: 15 }, { wch: 14 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, wsDetail, "ChiTietDaiBieu");

  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 6 }, { wch: 38 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 45 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "TongHopTheoDonVi");

  XLSX.writeFile(wb, `BaoCao_DiemDanh_${conf.date || "HoiNghi"}.xlsx`);
};
// ==================== 12. TIỆN ÍCH CHUNG ====================
window.openModal = function (id) {
  document.getElementById(id).classList.remove("hidden");
};
window.closeModal = function (id) {
  document.getElementById(id).classList.add("hidden");
};
function formatDisplayDate(dateStr) {
  if (!dateStr || !dateStr.includes("-")) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

initApp();