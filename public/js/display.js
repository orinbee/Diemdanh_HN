import { ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  db,
  state,
  getServerNow,
  formatTimeHHMMSS,
  formatDisplayDate,
  escapeHtml,
  parseSeatCode,
  evaluateSessionTimeWindow,
  getGuestBaseUrl
} from "./utils.js";

let isQrRendered = false;

window.toggleFullScreen = function () {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else if (document.exitFullscreen) {
    document.exitFullscreen();
  }
};

function renderStaticGeneralQr() {
  if (isQrRendered) return;
  const generalUrl = `${getGuestBaseUrl()}?mode=general`;
  const box = document.getElementById("disp-general-qr");
  if (!box) return;

  box.innerHTML = "";
  new QRCode(box, {
    text: generalUrl,
    width: 240,
    height: 240,
    colorDark: "#000000",
    colorLight: "#ffffff",
    correctLevel: QRCode.CorrectLevel.H
  });
  isQrRendered = true;
}

function updateDisplayClockAndTimer() {
  const now = getServerNow();
  const clockEl = document.getElementById("disp-live-clock");
  if (clockEl) clockEl.textContent = formatTimeHHMMSS(now);

  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const conf = state.dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];
  if (!conf || !sess) return;

  const timeEval = evaluateSessionTimeWindow(sess, conf.date);
  const timerBox = document.getElementById("disp-timer-box");
  const statusEl = document.getElementById("disp-timer-status");
  const countEl = document.getElementById("disp-timer-countdown");

  if (timeEval.state === "upcoming") {
    timerBox.className = "w-full rounded-2xl p-4 bg-blue-50 border-2 border-blue-300";
    statusEl.className = "text-xs font-extrabold uppercase tracking-wider text-blue-700";
    statusEl.textContent = timeEval.label;
    countEl.className = "text-2xl sm:text-3xl font-black text-blue-900 mt-1 font-mono";
    countEl.textContent = timeEval.countdown;
  } else if (timeEval.state === "ontime") {
    timerBox.className = "w-full rounded-2xl p-4 bg-emerald-50 border-2 border-emerald-400";
    statusEl.className = "text-xs font-extrabold uppercase tracking-wider text-emerald-700";
    statusEl.textContent = `Đang mở điểm danh Đúng giờ (${timeEval.rangeStr})`;
    countEl.className = "text-2xl sm:text-3xl font-black text-emerald-800 mt-1 font-mono";
    countEl.textContent = timeEval.countdown;
  } else if (timeEval.state === "late") {
    timerBox.className = "w-full rounded-2xl p-4 bg-amber-50 border-2 border-amber-400";
    statusEl.className = "text-xs font-extrabold uppercase tracking-wider text-amber-800";
    statusEl.textContent = timeEval.label;
    countEl.className = "text-2xl sm:text-3xl font-black text-amber-700 mt-1 font-mono";
    countEl.textContent = timeEval.countdown;
  } else {
    timerBox.className = "w-full rounded-2xl p-4 bg-rose-50 border-2 border-rose-300";
    statusEl.className = "text-xs font-extrabold uppercase tracking-wider text-rose-700";
    statusEl.textContent = "Đã hết thời gian điểm danh";
    countEl.className = "text-xl sm:text-2xl font-black text-rose-800 mt-1";
    countEl.textContent = timeEval.label;
  }
}

function renderDisplayScreen() {
  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const conf = state.dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];

  if (!conf || !sess) return;

  document.getElementById("disp-conf-title").textContent = conf.title;
  document.getElementById("disp-date").textContent = `Ngày ${formatDisplayDate(conf.date)}`;
  document.getElementById("disp-session-name").textContent = `${sess.name} (Bắt đầu ${sess.start_time})`;

  const seatsData = sess.seats || {};
  const generalData = sess.general || {};
  const seatEntries = Object.entries(seatsData);
  const genEntries = Object.entries(generalData);

  const allRecords = [];
  let ontimeCount = 0;
  let lateCount = 0;
  const distinctUnits = new Set();

  seatEntries.forEach(([seatKey, rec]) => {
    if (rec.attendance_status === "late") lateCount++;
    else ontimeCount++;
    if (rec.unit) distinctUnits.add(rec.unit.trim());

    allRecords.push({
      name: rec.user_name,
      unit: rec.unit,
      time: rec.checkin_time || "00:00:00",
      place: parseSeatCode(seatKey).shortLabel
    });
  });

  genEntries.forEach(([, rec]) => {
    if (rec.attendance_status === "late") lateCount++;
    else ontimeCount++;
    if (rec.unit) distinctUnits.add(rec.unit.trim());

    allRecords.push({
      name: rec.user_name,
      unit: rec.unit,
      time: rec.checkin_time || "00:00:00",
      place: "Điểm danh chung"
    });
  });

  const totalPresent = ontimeCount + lateCount;
  document.getElementById("disp-stat-total").textContent = totalPresent;
  document.getElementById("disp-stat-breakdown").textContent = `${seatEntries.length} tại bàn • ${genEntries.length} QR chung`;

  document.getElementById("disp-stat-ontime").textContent = ontimeCount;
  document.getElementById("disp-stat-ontime-pct").textContent = `${totalPresent ? Math.round((ontimeCount / totalPresent) * 100) : 0}% đại biểu`;

  document.getElementById("disp-stat-late").textContent = lateCount;
  document.getElementById("disp-stat-late-pct").textContent = `${totalPresent ? Math.round((lateCount / totalPresent) * 100) : 0}% đại biểu`;

  document.getElementById("disp-units-count").textContent = `${distinctUnits.size} đơn vị / chi bộ đã có mặt`;

  // Tính tiến độ theo từng Dãy (Tổ 1, Tổ 2, Tổ 3)
  const rowsCount = state.dbState.system.rowsCount || 3;
  const tablesPerRow = state.dbState.system.tablesPerRow || 11;
  const seatsPerTable = state.dbState.system.seatsPerTable || 4;
  const capacityPerRow = tablesPerRow * seatsPerTable;

  const rowNames = ["Tổ 1 (Dãy 1 - Cánh trái)", "Tổ 2 (Dãy 2 - Trung tâm)", "Tổ 3 (Dãy 3 - Cánh phải)"];
  const barColors = ["bg-amber-400", "bg-emerald-400", "bg-sky-400"];

  let rowsHtml = "";
  for (let r = 1; r <= rowsCount; r++) {
    const prefix = `D${r}_`;
    const rowCount = seatEntries.filter(([k]) => k.startsWith(prefix)).length;
    const pct = capacityPerRow > 0 ? Math.min(100, Math.round((rowCount / capacityPerRow) * 100)) : 0;
    const label = rowNames[r - 1] || `Tổ ${r} (Dãy ${r})`;
    const barColor = barColors[(r - 1) % barColors.length];

    rowsHtml += `
      <div>
        <div class="flex items-center justify-between text-sm font-bold mb-1.5">
          <span class="text-white">${label}</span>
          <span class="text-amber-300 font-mono">${rowCount} / ${capacityPerRow} ghế (${pct}%)</span>
        </div>
        <div class="w-full h-3.5 bg-black/40 rounded-full overflow-hidden border border-white/10">
          <div class="h-full ${barColor} rounded-full transition-all duration-500" style="width: ${pct}%"></div>
        </div>
      </div>
    `;
  }
  document.getElementById("disp-rows-progress").innerHTML = rowsHtml;

  // Hiển thị đại biểu mới điểm danh gần nhất
  const latestEl = document.getElementById("disp-latest-checkin");
  if (allRecords.length > 0) {
    allRecords.sort((a, b) => b.time.localeCompare(a.time));
    const latest = allRecords[0];
    latestEl.innerHTML = `<span class="text-amber-300 font-bold">${escapeHtml(latest.name)}</span> (${escapeHtml(latest.unit)}) — <span class="text-emerald-300">${latest.place}</span> lúc <span class="font-mono">${latest.time}</span>`;
  } else {
    latestEl.textContent = "Đang chờ đại biểu quét mã điểm danh...";
  }

  updateDisplayClockAndTimer();
  lucide.createIcons();
}

function initDisplayApp() {
  lucide.createIcons();
  renderStaticGeneralQr();

  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    state.serverTimeOffset = snap.val() || 0;
  });

  onValue(ref(db), (snapshot) => {
    const val = snapshot.val();
    if (!val || !val.conferences) return;

    state.dbState.system = {
      active_conference_id: val.system?.active_conference_id || Object.keys(val.conferences)[0],
      active_session_id: val.system?.active_session_id || "SANG",
      rowsCount: Number(val.system?.rowsCount || 3),
      tablesPerRow: Number(val.system?.tablesPerRow || 11),
      seatsPerTable: Number(val.system?.seatsPerTable || 4)
    };
    state.dbState.conferences = val.conferences || {};

    renderDisplayScreen();
  });

  setInterval(updateDisplayClockAndTimer, 1000);
}

initDisplayApp();