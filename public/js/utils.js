import { firebaseConfig, QUANG_HA_UNITS } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);

export const state = {
  serverTimeOffset: 0,
  viewingConfId: "",
  viewingSessionId: "",
  currentClientIp: "",
  deviceFingerprint: "",
  isFirebaseConnected: false,
  dbState: {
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
  }
};

export function autoCleanStaleSessionCache(confId, sessId, sessObj) {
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

export function getOrCreateDeviceId() {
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

export async function fetchClientPublicIp() {
  try {
    const res = await fetch("https://api.ipify.org?format=json", { cache: "no-store" });
    const data = await res.json();
    state.currentClientIp = data.ip || "";
  } catch (e) {
    try {
      const res2 = await fetch("https://api64.ipify.org?format=json", { cache: "no-store" });
      const data2 = await res2.json();
      state.currentClientIp = data2.ip || "";
    } catch (err) {
      state.currentClientIp = "";
    }
  }
  const adminIpEl = document.getElementById("current-admin-ip");
  if (adminIpEl) adminIpEl.textContent = state.currentClientIp || "Không xác định";
}

export function getServerNow() {
  return new Date(Date.now() + state.serverTimeOffset);
}

export function formatTimeHHMMSS(dateObj) {
  return dateObj.toTimeString().split(" ")[0];
}

export function formatDateYYYYMMDD(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatDisplayDate(dateStr) {
  if (!dateStr || !dateStr.includes("-")) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

export function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function populateUnitsDatalist() {
  const datalist = document.getElementById("quang-ha-units");
  if (!datalist || !Array.isArray(QUANG_HA_UNITS)) return;
  datalist.innerHTML = QUANG_HA_UNITS.map((u) => `<option value="${escapeHtml(u)}">`).join("");
}

export function parseSeatCode(code) {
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

export function evaluateSessionTimeWindow(sessionObj, confDateStr) {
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

export function getGuestBaseUrl() {
  const origin = window.location.origin;
  const path = window.location.pathname;
  const dir = path.substring(0, path.lastIndexOf("/") + 1);
  return `${origin}${dir}checkin.html`;
}