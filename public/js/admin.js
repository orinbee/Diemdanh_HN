import { ref, set, update, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { QUANG_HA_UNITS } from "./config.js";
import {
  db,
  state,
  fetchClientPublicIp,
  getServerNow,
  formatTimeHHMMSS,
  formatDisplayDate,
  escapeHtml,
  parseSeatCode,
  evaluateSessionTimeWindow,
  getGuestBaseUrl
} from "./utils.js";

export function renderAdminDashboard() {
  const selectEl = document.getElementById("select-conference");
  const confIds = Object.keys(state.dbState.conferences).sort().reverse();
  selectEl.innerHTML = confIds.map((id) => {
    const c = state.dbState.conferences[id];
    const isLive = id === state.dbState.system.active_conference_id;
    const prefix = isLive ? "🟢 [ĐANG MỞ QR] " : "⚪ ";
    return `<option value="${id}" ${id === state.viewingConfId ? "selected" : ""}>${prefix}${escapeHtml(c.title)} (Ngày ${formatDisplayDate(c.date)})</option>`;
  }).join("");

  const conf = state.dbState.conferences[state.viewingConfId];
  const sessionsContainer = document.getElementById("sessions-list-container");
  const totalSeatsCapacity = state.dbState.system.rowsCount * state.dbState.system.tablesPerRow * state.dbState.system.seatsPerTable;

  if (conf && conf.sessions) {
    const sessEntries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));
    sessionsContainer.innerHTML = sessEntries.map(([sId, sObj]) => {
      const isLiveSession = (state.viewingConfId === state.dbState.system.active_conference_id && sId === state.dbState.system.active_session_id);
      const isViewing = (sId === state.viewingSessionId);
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
              <button onclick="event.stopPropagation(); activateSession('${state.viewingConfId}', '${sId}')" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg shadow-xs">
                Kích hoạt
              </button>
            `}
          </div>
        </div>
      `;
    }).join("");
  }

  const savedIps = state.dbState.system.allowed_ips || [];
  document.getElementById("saved-hall-ip").textContent = savedIps.length > 0 ? savedIps.join(", ") : "Chưa lưu IP";
  document.getElementById("toggle-wifi-required").checked = state.dbState.system.wifiRequired;
  const wifiBadge = document.getElementById("wifi-badge-status");
  if (state.dbState.system.wifiRequired) {
    wifiBadge.className = "px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200";
    wifiBadge.textContent = "Đang bật kiểm tra IP";
  } else {
    wifiBadge.className = "px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200";
    wifiBadge.textContent = "Đang tắt (Cho phép mọi mạng)";
  }

  renderSeatingMap();
  lucide.createIcons();
}

export function renderSeatingMap() {
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[state.viewingSessionId];
  const gridEl = document.getElementById("seating-map-grid");
  const generalGridEl = document.getElementById("general-checkin-grid");

  if (!conf || !sess) {
    gridEl.innerHTML = `<div class="col-span-3 text-center py-8 text-slate-400 text-sm">Chưa có dữ liệu phiên điểm danh.</div>`;
    return;
  }

  document.getElementById("viewing-session-title").textContent = `Sơ đồ: ${conf.title} — ${sess.name} (${sess.start_time})`;
  const isLive = (state.viewingConfId === state.dbState.system.active_conference_id && state.viewingSessionId === state.dbState.system.active_session_id);
  const liveBadge = document.getElementById("viewing-session-live-badge");
  if (isLive) liveBadge.classList.remove("hidden");
  else liveBadge.classList.add("hidden");

  const rowsCount = state.dbState.system.rowsCount || 3;
  const tablesPerRow = state.dbState.system.tablesPerRow || 11;
  const seatsPerTable = state.dbState.system.seatsPerTable || 4;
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

  renderAbsentUnitsAlert(seatsData, generalData);
}

// ==================== CẢNH BÁO ĐƠN VỊ CHƯA ĐIỂM DANH ====================
let currentAbsentUnits = [];

function normalizeUnitKey(str) {
  return String(str || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function renderAbsentUnitsAlert(seatsData, generalData) {
  const alertBox = document.getElementById("absent-units-alert-box");
  const countEl = document.getElementById("absent-units-count");
  const container = document.getElementById("absent-units-tags-container");
  if (!alertBox || !countEl || !container) return;

  const presentUnitsSet = new Set();
  Object.values(seatsData || {}).forEach((rec) => {
    if (rec && rec.unit) presentUnitsSet.add(normalizeUnitKey(rec.unit));
  });
  Object.values(generalData || {}).forEach((rec) => {
    if (rec && rec.unit) presentUnitsSet.add(normalizeUnitKey(rec.unit));
  });

  currentAbsentUnits = QUANG_HA_UNITS.filter(
    (unitName) => !presentUnitsSet.has(normalizeUnitKey(unitName))
  );

  countEl.textContent = currentAbsentUnits.length;

  if (currentAbsentUnits.length === 0) {
    alertBox.className = "my-4 bg-emerald-50 border border-emerald-300 rounded-2xl p-4 transition-all";
    container.innerHTML = `
      <div class="w-full py-1 text-xs font-bold text-emerald-800 flex items-center gap-2">
        <i data-lucide="check-circle-2" class="w-4 h-4 text-emerald-600"></i>
        <span>Tất cả 50/50 đơn vị, chi/đảng bộ trực thuộc đều đã có đại biểu tham gia điểm danh!</span>
      </div>
    `;
    return;
  }

  alertBox.className = "my-4 bg-amber-50/90 border border-amber-300 rounded-2xl p-4 transition-all";
  container.innerHTML = currentAbsentUnits
    .map(
      (unit) => `
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-[11px] font-semibold text-amber-950 shadow-2xs">
        <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
        ${escapeHtml(unit)}
      </span>
    `
    )
    .join("");
}

window.toggleAbsentUnitsCollapse = function () {
  const container = document.getElementById("absent-units-tags-container");
  const btn = document.getElementById("btn-toggle-absent-list");
  if (!container || !btn) return;
  const isHidden = container.classList.toggle("hidden");
  btn.textContent = isHidden ? "Mở rộng danh sách" : "Thu gọn";
};

window.copyAbsentUnitsList = function () {
  if (currentAbsentUnits.length === 0) {
    alert("Tất cả 50/50 đơn vị đều đã có đại biểu điểm danh!");
    return;
  }
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[state.viewingSessionId];
  const header = `THÔNG BÁO ĐÔN ĐỐC ĐIỂM DANH (${conf?.title || "Hội nghị"} - ${sess?.name || ""}):\nHiện còn ${currentAbsentUnits.length} đơn vị/chi bộ chưa có đại biểu quét mã điểm danh:\n`;
  const body = currentAbsentUnits.map((u, i) => `${i + 1}. ${u}`).join("\n");
  const footer = `\nĐề nghị các đơn vị khẩn trương quét mã QR điểm danh để Ban Tổ chức tổng hợp báo cáo Thường trực Đảng ủy.`;

  navigator.clipboard.writeText(header + body + footer);
  alert(`Đã sao chép danh sách ${currentAbsentUnits.length} đơn vị chưa điểm danh vào bộ nhớ tạm! Bạn có thể dán (Ctrl+V) gửi ngay lên nhóm Zalo.`);
};

// ==================== THAO TÁC HỘI NGHỊ & PHIÊN ====================
window.handleSelectConference = function (confId) {
  state.viewingConfId = confId;
  const conf = state.dbState.conferences[confId];
  if (conf && conf.sessions) {
    state.viewingSessionId = Object.keys(conf.sessions)[0];
  }
  renderAdminDashboard();
};

window.handleSelectSession = function (sessId) {
  state.viewingSessionId = sessId;
  renderAdminDashboard();
};

window.activateSession = async function (confId, sessId) {
  try {
    await update(ref(db, "system"), {
      active_conference_id: confId,
      active_session_id: sessId
    });
    state.viewingConfId = confId;
    state.viewingSessionId = sessId;
  } catch (err) {
    alert("Lỗi kích hoạt phiên: " + err.message);
  }
};

window.toggleNewConfAfternoon = function (val) {
  const box = document.getElementById("new-conf-s2-box");
  if (val === "fullday") box.classList.remove("hidden");
  else box.classList.add("hidden");
};

window.toggleNewConfDocInput = function (checked) {
  const box = document.getElementById("new-conf-doc-box");
  if (checked) box.classList.remove("hidden");
  else box.classList.add("hidden");
};

window.createNewConference = async function () {
  const title = document.getElementById("new-conf-title").value.trim();
  const date = document.getElementById("new-conf-date").value;
  const type = document.getElementById("new-conf-type").value;
  const hasDoc = document.getElementById("new-conf-has-doc")?.checked || false;
  const docUrl = hasDoc ? (document.getElementById("new-conf-doc-url")?.value.trim() || "") : "";

  if (!title) {
    alert("Vui lòng nhập tên cuộc hội nghị!");
    return;
  }
  if (hasDoc && !docUrl) {
    alert("Bạn đã tích chọn có tài liệu, vui lòng dán đường link tài liệu (Google Drive)!");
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
      [`conferences/${confId}`]: { title, date, has_doc: hasDoc, doc_url: docUrl, sessions },
      "system/active_conference_id": confId,
      "system/active_session_id": "SANG"
    });

    state.viewingConfId = confId;
    state.viewingSessionId = "SANG";
    document.getElementById("new-conf-title").value = "";
    if (document.getElementById("new-conf-has-doc")) {
      document.getElementById("new-conf-has-doc").checked = false;
      document.getElementById("new-conf-doc-url").value = "";
      document.getElementById("new-conf-doc-box").classList.add("hidden");
    }
    window.closeModal("modal-new-conf");
  } catch (err) {
    alert("Không thể lưu hội nghị lên Firebase: " + err.message);
  }
};

window.openEditDocLinkModal = function () {
  const conf = state.dbState.conferences[state.viewingConfId];
  if (!conf) return;
  const hasDoc = Boolean(conf.has_doc && conf.doc_url);
  document.getElementById("edit-conf-has-doc").checked = hasDoc;
  document.getElementById("edit-conf-doc-url").value = conf.doc_url || "";
  document.getElementById("edit-conf-doc-box").classList.toggle("hidden", !hasDoc);
  window.openModal("modal-conf-doc");
};

window.saveConfDocLink = async function () {
  const hasDoc = document.getElementById("edit-conf-has-doc").checked;
  const docUrl = hasDoc ? document.getElementById("edit-conf-doc-url").value.trim() : "";

  if (hasDoc && !docUrl) {
    alert("Vui lòng nhập đường dẫn tài liệu!");
    return;
  }

  await update(ref(db, `conferences/${state.viewingConfId}`), {
    has_doc: hasDoc,
    doc_url: docUrl
  });
  window.closeModal("modal-conf-doc");
  alert(hasDoc ? "Đã cập nhật đường dẫn tài liệu hội nghị!" : "Đã tắt hiển thị tài liệu cho hội nghị này.");
};

window.openEditSessionModal = function (sessId) {
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[sessId];
  if (!sess) return;

  document.getElementById("modal-session-title").textContent = "Chỉnh sửa thông tin phiên";
  document.getElementById("edit-session-id").value = sessId;
  document.getElementById("sess-name").value = sess.name;
  document.getElementById("sess-start-time").value = sess.start_time;
  document.getElementById("sess-ontime-min").value = sess.ontime_minutes;
  document.getElementById("sess-cutoff-min").value = sess.cutoff_minutes;
  window.openModal("modal-new-session");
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
  const conf = state.dbState.conferences[state.viewingConfId];
  const existingOrder = editId ? (conf.sessions[editId]?.order || 1) : (Object.keys(conf.sessions || {}).length + 1);

  try {
    await update(ref(db, `conferences/${state.viewingConfId}/sessions/${targetSessId}`), {
      name,
      start_time: startTime,
      ontime_minutes: ontimeMin,
      cutoff_minutes: cutoffMin,
      order: existingOrder
    });
    document.getElementById("edit-session-id").value = "";
    window.closeModal("modal-new-session");
  } catch (err) {
    alert("Lỗi lưu phiên: " + err.message);
  }
};

window.deleteCurrentConference = async function () {
  const confIds = Object.keys(state.dbState.conferences);
  if (confIds.length <= 1) {
    alert("Hệ thống cần giữ lại ít nhất 01 cuộc hội nghị!");
    return;
  }
  const conf = state.dbState.conferences[state.viewingConfId];
  if (!confirm(`Bạn có chắc chắn muốn xóa "${conf.title}" và toàn bộ dữ liệu điểm danh của hội nghị này?`)) return;

  await remove(ref(db, `conferences/${state.viewingConfId}`));
  const remainingId = confIds.find((id) => id !== state.viewingConfId);
  const firstSess = Object.keys(state.dbState.conferences[remainingId].sessions)[0];
  await update(ref(db, "system"), {
    active_conference_id: remainingId,
    active_session_id: firstSess
  });
  state.viewingConfId = remainingId;
  state.viewingSessionId = firstSess;
};

window.captureAndSaveCurrentIp = async function () {
  await fetchClientPublicIp();
  if (!state.currentClientIp) {
    alert("Không lấy được địa chỉ IP Public hiện tại. Vui lòng kiểm tra kết nối mạng!");
    return;
  }
  await update(ref(db, "system"), {
    allowed_ips: [state.currentClientIp],
    wifiRequired: true
  });
  alert(`Đã lưu IP Wi-Fi Hội trường thành công: ${state.currentClientIp}`);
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
  const warnCheckbox = document.getElementById("cfg-warn-dup-unit");
  const warnDuplicateUnit = warnCheckbox ? warnCheckbox.checked : true;

  await update(ref(db, "system"), {
    rowsCount,
    tablesPerRow,
    seatsPerTable,
    allowed_ips: allowedIps,
    warnDuplicateUnit
  });
  alert("Đã lưu cấu hình sơ đồ 3 Tổ và Wi-Fi thành công!");
  window.switchAdminTab("dashboard");
};

// ==================== CHI TIẾT GHẾ, QR CHUNG & IN TEM ====================
window.openGeneralRecordModal = function (genKey) {
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[state.viewingSessionId];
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
  window.openModal("modal-seat-detail");
  lucide.createIcons();
};

window.releaseGeneralRecord = async function (genKey, deviceId) {
  if (!confirm("Hủy lượt điểm danh này và cho phép thiết bị đó quét lại?")) return;
  const updates = {
    [`conferences/${state.viewingConfId}/sessions/${state.viewingSessionId}/general/${genKey}`]: null
  };
  if (deviceId) {
    updates[`conferences/${state.viewingConfId}/sessions/${state.viewingSessionId}/devices/${deviceId}`] = null;
  }
  await update(ref(db), updates);
  window.closeModal("modal-seat-detail");
};

window.openSeatModal = function (seatKey) {
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[state.viewingSessionId];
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
  window.openModal("modal-seat-detail");
  lucide.createIcons();
};

window.openManualCheckinModal = function () {
  const conf = state.dbState.conferences[state.viewingConfId];
  const sess = conf?.sessions?.[state.viewingSessionId];
  const seatsData = sess?.seats || {};

  let firstEmpty = "D1_B01_G01";
  outer: for (let r = 1; r <= state.dbState.system.rowsCount; r++) {
    for (let t = 1; t <= state.dbState.system.tablesPerRow; t++) {
      for (let s = 1; s <= state.dbState.system.seatsPerTable; s++) {
        const k = `D${r}_B${String(t).padStart(2, "0")}_G${String(s).padStart(2, "0")}`;
        if (!seatsData[k]) {
          firstEmpty = k;
          break outer;
        }
      }
    }
  }
  window.openSeatModal(firstEmpty);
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
  await set(ref(db, `conferences/${state.viewingConfId}/sessions/${state.viewingSessionId}/seats/${seatKey}`), {
    user_name: name,
    unit: unit,
    checkin_time: nowStr,
    attendance_status: status,
    method: "manual"
  });
  window.closeModal("modal-seat-detail");
};

window.releaseSeat = async function (seatKey, deviceId) {
  if (!confirm("Giải phóng ghế này để đại biểu khác ngồi hoặc cho phép đại biểu quét lại ở ghế mới?")) return;
  const updates = {
    [`conferences/${state.viewingConfId}/sessions/${state.viewingSessionId}/seats/${seatKey}`]: null
  };
  if (deviceId) {
    updates[`conferences/${state.viewingConfId}/sessions/${state.viewingSessionId}/devices/${deviceId}`] = null;
  }
  await update(ref(db), updates);
  window.closeModal("modal-seat-detail");
};

window.openGeneralQrModal = function () {
  const guestUrl = getGuestBaseUrl();
  const generalUrl = `${guestUrl}?mode=general`;
  const activeConf = state.dbState.conferences[state.dbState.system.active_conference_id];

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

  window.openModal("modal-general-qr");
  lucide.createIcons();
};

window.copyGeneralQrLink = function () {
  const input = document.getElementById("general-qr-link-input");
  input.select();
  navigator.clipboard.writeText(input.value);
  alert("Đã sao chép đường link điểm danh chung!");
};

export function generateQrPrintSheet() {
  const guestUrl = document.getElementById("qr-base-url").value.trim().replace(/\?.*$/, "");
  const filterRow = document.getElementById("qr-filter-row").value;
  const rowsTotal = state.dbState.system.rowsCount || 3;
  const tablesPerRow = Number(document.getElementById("qr-tables-per-row").value || 11);
  const seatsPerTable = Number(document.getElementById("qr-seats-per-table").value || 4);
  const grid = document.getElementById("qr-cards-grid");

  grid.innerHTML = "";

  if (filterRow === "ALL" || filterRow === "GENERAL_ONLY") {
    const genUrl = `${guestUrl}?mode=general`;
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
        const fullUrl = `${guestUrl}?seat=${seatCode}`;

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
}

window.generateQrPrintSheet = generateQrPrintSheet;