import { ref, onValue, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  db,
  state,
  autoCleanStaleSessionCache,
  getOrCreateDeviceId,
  fetchClientPublicIp,
  getServerNow,
  formatTimeHHMMSS,
  formatDisplayDate,
  escapeHtml,
  populateUnitsDatalist,
  parseSeatCode,
  evaluateSessionTimeWindow
} from "./utils.js";

const urlParams = new URLSearchParams(window.location.search);
const seatParam = urlParams.get("seat");
const modeParam = urlParams.get("mode");
const isGeneralCheckin = modeParam === "general";
const isSeatCheckin = Boolean(seatParam && seatParam.trim() !== "");

// Cờ đánh dấu chỉ tự động bật popup tài liệu ngay sau khi vừa bấm Xác nhận điểm danh
let shouldAutoOpenDocPopup = false;

function normalizeUnitName(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getSafeConfDocUrl(conf) {
  const rawDocUrl = (conf?.has_doc && conf?.doc_url) ? String(conf.doc_url).trim() : "";
  if (!rawDocUrl) return "";
  return /^https?:\/\//i.test(rawDocUrl) ? rawDocUrl : `https://${rawDocUrl}`;
}

window.closeGuestDocPopup = function () {
  const popup = document.getElementById("guest-doc-popup");
  if (popup) popup.remove();
};

function showGuestDocPopup(conf, safeDocUrl) {
  if (!safeDocUrl) return;
  window.closeGuestDocPopup();

  const modalHtml = `
    <div id="guest-doc-popup" class="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in">
      <div class="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl border-2 border-blue-600 text-center space-y-4 relative">
        <button onclick="closeGuestDocPopup()" aria-label="Đóng" class="absolute top-3.5 right-3.5 p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition">
          <i data-lucide="x" class="w-5 h-5"></i>
        </button>

        <div class="w-16 h-16 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center mx-auto shadow-inner">
          <i data-lucide="file-text" class="w-9 h-9"></i>
        </div>

        <div>
          <span class="inline-block px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold uppercase tracking-wider">
            Điểm danh thành công
          </span>
          <h3 class="text-lg font-black text-slate-900 mt-2">Tài liệu Phục vụ Hội nghị</h3>
          <p class="text-xs text-slate-600 mt-1.5 leading-relaxed">
            Ban Tổ chức <b>${escapeHtml(conf?.title || "Hội nghị")}</b> đã đăng tải chương trình và tài liệu họp trực tuyến. Mời đồng chí truy cập để theo dõi:
          </p>
        </div>

        <div class="pt-1 space-y-2.5">
          <a href="${escapeHtml(safeDocUrl)}" target="_blank" rel="noopener noreferrer" onclick="closeGuestDocPopup()" class="w-full py-3 px-4 bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold rounded-xl shadow-md flex items-center justify-center gap-2 transition">
            <i data-lucide="external-link" class="w-4 h-4"></i> Mở xem Tài liệu Hội nghị
          </a>
          <button onclick="closeGuestDocPopup()" class="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition">
            Để sau (Đóng thông báo)
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML("beforeend", modalHtml);
  lucide.createIcons();
}

function findExistingMembersInUnit(unitName) {
  const targetNorm = normalizeUnitName(unitName);
  if (!targetNorm) return [];

  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const sess = state.dbState.conferences[activeConfId]?.sessions?.[activeSessId];
  if (!sess) return [];

  const matches = [];
  const collect = (recordsObj) => {
    Object.values(recordsObj || {}).forEach((rec) => {
      if (rec && rec.user_name && normalizeUnitName(rec.unit) === targetNorm) {
        matches.push({
          name: rec.user_name,
          time: rec.checkin_time || ""
        });
      }
    });
  };

  collect(sess.seats);
  collect(sess.general);
  return matches;
}

window.checkUnitDuplicatePreview = function () {
  const unitInput = document.getElementById("guest-input-unit");
  const warnBox = document.getElementById("unit-duplicate-warning");
  if (!unitInput || !warnBox) return;

  const warnEnabled = state.dbState.system.warnDuplicateUnit !== false;
  if (!warnEnabled) {
    warnBox.classList.add("hidden");
    return;
  }

  const unitVal = unitInput.value.trim();
  const existing = findExistingMembersInUnit(unitVal);

  if (existing.length > 0) {
    const namesList = existing
      .map((m) => `<b>đồng chí ${escapeHtml(m.name)}</b>${m.time ? ` (${m.time})` : ""}`)
      .join(", ");
    warnBox.innerHTML = `
      <div class="flex items-start gap-2">
        <i data-lucide="alert-triangle" class="w-4 h-4 text-amber-600 shrink-0 mt-0.5"></i>
        <div>
          Đơn vị <b>${escapeHtml(unitVal)}</b> đã có ${namesList} tham gia điểm danh. Nếu đồng chí vẫn cần ghi danh bổ sung, hãy bấm <b>Xác nhận Điểm danh</b> bên dưới.
        </div>
      </div>
    `;
    warnBox.classList.remove("hidden");
    lucide.createIcons();
  } else {
    warnBox.classList.add("hidden");
    warnBox.innerHTML = "";
  }
};

function updateGuestLiveClock() {
  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const conf = state.dbState.conferences[activeConfId];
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
  const bodyEl = document.getElementById("guest-body");
  if (!isGeneralCheckin && !isSeatCheckin) {
    bodyEl.innerHTML = `<div class="text-center py-6 text-rose-600 font-semibold text-sm">Mã QR không hợp lệ (thiếu thông tin ghế hoặc chế độ quét)!</div>`;
    return;
  }

  const parsedSeat = isGeneralCheckin
    ? { seatKey: "", label: "ĐIỂM DANH CHUNG (QR TỔNG)", shortLabel: "Điểm danh chung" }
    : parseSeatCode(seatParam);

  document.getElementById("guest-seat-label").textContent = parsedSeat.label;

  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const conf = state.dbState.conferences[activeConfId];
  const sess = conf?.sessions?.[activeSessId];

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
  const deviceUsedKey = devicesData[state.deviceFingerprint];

  // 1. Thiết bị này đã điểm danh (tại bàn hoặc QR chung)
  if (deviceUsedKey) {
    const isPrevGeneral = deviceUsedKey.startsWith("GEN_");
    const myRecord = isPrevGeneral ? generalData[deviceUsedKey] : seatsData[deviceUsedKey];
    const mySeatParsed = parseSeatCode(deviceUsedKey);
    const isLate = myRecord?.attendance_status === "late";
    const safeDocUrl = getSafeConfDocUrl(conf);

    const docSectionHtml = safeDocUrl ? `
      <div class="bg-blue-50 border border-blue-200 rounded-xl p-3.5 text-left space-y-2.5">
        <div class="flex items-center gap-2 text-blue-900">
          <i data-lucide="file-text" class="w-4 h-4 text-blue-600 shrink-0"></i>
          <span class="text-xs font-extrabold uppercase tracking-wide">Tài liệu phục vụ hội nghị</span>
        </div>
        <p class="text-[11px] text-blue-800 leading-relaxed">
          Ban Tổ chức đã đính kèm chương trình và tài liệu hội nghị. Đồng chí bấm nút bên dưới để xem hoặc tải về máy:
        </p>
        <a href="${escapeHtml(safeDocUrl)}" target="_blank" rel="noopener noreferrer" class="w-full py-2.5 px-4 bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center gap-2 transition">
          <i data-lucide="external-link" class="w-4 h-4"></i> Mở xem Tài liệu Hội nghị
        </a>
      </div>
    ` : "";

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

        ${docSectionHtml}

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

    // Bật Popup gây chú ý ngay khi vừa điểm danh thành công
    if (shouldAutoOpenDocPopup && safeDocUrl) {
      shouldAutoOpenDocPopup = false;
      showGuestDocPopup(conf, safeDocUrl);
    }
    return;
  }

  // 2. Ghế tại bàn đã có người khác điểm danh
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
  const wifiRequired = state.dbState.system.wifiRequired;
  const allowedIps = state.dbState.system.allowed_ips || [];
  const isIpValid = !wifiRequired || allowedIps.length === 0 || allowedIps.includes(state.currentClientIp);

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
          IP hiện tại của bạn: <b>${state.currentClientIp || "Không xác định"}</b>
        </div>
        <button onclick="window.location.reload()" class="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2">
          <i data-lucide="refresh-cw" class="w-4 h-4"></i> Tôi đã bật Wi-Fi, kiểm tra lại
        </button>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // 4. Kiểm tra khung giờ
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

  if (document.getElementById("guest-checkin-form")) {
    window.checkUnitDuplicatePreview();
    return;
  }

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
        <input type="text" id="guest-input-unit" list="quang-ha-units" oninput="checkUnitDuplicatePreview()" onchange="checkUnitDuplicatePreview()" required placeholder="Gõ để tìm hoặc chọn đơn vị..." class="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm focus:ring-2 focus:ring-red-500 focus:border-red-500 outline-none" />
        
        <div id="unit-duplicate-warning" class="hidden mt-2 bg-amber-50 border border-amber-300 text-amber-900 px-3 py-2.5 rounded-xl text-xs leading-relaxed"></div>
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

  const activeConfId = state.dbState.system.active_conference_id;
  const activeSessId = state.dbState.system.active_session_id;
  const conf = state.dbState.conferences[activeConfId];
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

  const warnEnabled = state.dbState.system.warnDuplicateUnit !== false;
  if (warnEnabled) {
    const existingInUnit = findExistingMembersInUnit(unit);
    if (existingInUnit.length > 0) {
      const namesText = existingInUnit.map((m) => `đồng chí ${m.name}`).join(", ");
      const proceed = confirm(
        `Đơn vị "${unit}" đã có ${namesText} tham gia điểm danh rồi.\n\nĐồng chí có muốn tiếp tục ghi danh không?`
      );
      if (!proceed) {
        return;
      }
    }
  }

  const btn = document.getElementById("btn-submit-checkin");
  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Đang ghi nhận...`;
  lucide.createIcons();

  if (sess.devices && sess.devices[state.deviceFingerprint]) {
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
        device_id: state.deviceFingerprint,
        method: "qr_general"
      };
      updates[`${baseSessPath}/devices/${state.deviceFingerprint}`] = genKey;
    } else {
      updates[`${baseSessPath}/seats/${parsedSeat.seatKey}`] = {
        user_name: name,
        unit: unit,
        checkin_time: nowStr,
        attendance_status: attendanceStatus,
        device_id: state.deviceFingerprint,
        method: "qr"
      };
      updates[`${baseSessPath}/devices/${state.deviceFingerprint}`] = parsedSeat.seatKey;
    }

    // Bật cờ hiển thị Popup tài liệu ngay sau khi ghi nhận thành công
    shouldAutoOpenDocPopup = true;

    await update(ref(db), updates);
    localStorage.setItem("qh_last_scan_ts", String(Date.now()));
    renderGuestScreen();
  } catch (err) {
    shouldAutoOpenDocPopup = false;
    alert("Không thể ghi nhận điểm danh: " + err.message);
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="check-circle" class="w-4 h-4"></i> Xác nhận Điểm danh`;
    lucide.createIcons();
  }
};

async function initGuestApp() {
  populateUnitsDatalist();
  lucide.createIcons();
  state.deviceFingerprint = getOrCreateDeviceId();

  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    state.serverTimeOffset = snap.val() || 0;
  });

  await fetchClientPublicIp();

  onValue(ref(db), (snapshot) => {
    const val = snapshot.val();
    if (!val || !val.conferences) return;

    state.dbState.system = {
      active_conference_id: val.system?.active_conference_id || Object.keys(val.conferences)[0],
      active_session_id: val.system?.active_session_id || "SANG",
      allowed_ips: Array.isArray(val.system?.allowed_ips) ? val.system.allowed_ips : [],
      wifiRequired: val.system?.wifiRequired !== false,
      warnDuplicateUnit: val.system?.warnDuplicateUnit !== false
    };
    state.dbState.conferences = val.conferences || {};

    const activeConfObj = state.dbState.conferences[state.dbState.system.active_conference_id];
    const activeSessObj = activeConfObj?.sessions?.[state.dbState.system.active_session_id];
    autoCleanStaleSessionCache(
      state.dbState.system.active_conference_id,
      state.dbState.system.active_session_id,
      activeSessObj
    );

    renderGuestScreen();
  });

  let lastGuestTimeState = "";
  setInterval(() => {
    const newState = updateGuestLiveClock();
    if (newState && lastGuestTimeState && newState !== lastGuestTimeState) {
      renderGuestScreen();
    }
    if (newState) lastGuestTimeState = newState;
  }, 1000);
}

initGuestApp();