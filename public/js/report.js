import { QUANG_HA_UNITS } from "./config.js";
import { state, formatDisplayDate, escapeHtml, parseSeatCode } from "./utils.js";

export function initReportsTab() {
  const confSelect = document.getElementById("report-select-conf");
  const confIds = Object.keys(state.dbState.conferences).sort().reverse();
  confSelect.innerHTML = confIds.map((id) => {
    const c = state.dbState.conferences[id];
    return `<option value="${id}" ${id === state.viewingConfId ? "selected" : ""}>${escapeHtml(c.title)} (${formatDisplayDate(c.date)})</option>`;
  }).join("");

  window.handleReportConfChange(confSelect.value || state.viewingConfId);
}

window.handleReportConfChange = function (confId) {
  const conf = state.dbState.conferences[confId];
  const sessSelect = document.getElementById("report-select-session");
  let opts = `<option value="ALL">Tất cả các phiên trong hội nghị</option>`;

  if (conf && conf.sessions) {
    const entries = Object.entries(conf.sessions).sort((a, b) => (a[1].order || 1) - (b[1].order || 1));
    entries.forEach(([sId, sObj]) => {
      opts += `<option value="${sId}">${escapeHtml(sObj.name)} (Mở lúc ${sObj.start_time})</option>`;
    });
  }
  sessSelect.innerHTML = opts;
  window.renderReportsDashboard();
};

function collectReportRecords(confId, targetSessId) {
  const conf = state.dbState.conferences[confId];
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

  document.getElementById("rep-kpi-total").textContent = total;
  document.getElementById("rep-kpi-sub-method").textContent = `${seatCount} tại bàn • ${genCount} QR chung`;
  document.getElementById("rep-kpi-ontime").textContent = ontimeCount;
  document.getElementById("rep-kpi-ontime-pct").textContent = `Chiếm ${total ? Math.round((ontimeCount / total) * 100) : 0}% tổng số`;
  document.getElementById("rep-kpi-late").textContent = lateCount;
  document.getElementById("rep-kpi-late-pct").textContent = `Chiếm ${total ? Math.round((lateCount / total) * 100) : 0}% tổng số`;
  document.getElementById("rep-kpi-units").textContent = `${activeUnitsCount} / ${allUnitsStats.length}`;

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

window.exportConferenceExcel = function () {
  const conf = state.dbState.conferences[state.viewingConfId];
  if (!conf) return;
  const records = collectReportRecords(state.viewingConfId, "ALL");
  if (records.length === 0) {
    alert("Chưa có dữ liệu đại biểu điểm danh trong hội nghị này!");
    return;
  }
  const rows = records.map((r, i) => ({
    "STT": i + 1,
    "Phiên điểm danh": r.sessionName,
    "Vị trí / Hình thức": r.location,
    "Họ và tên đại biểu": r.userName,
    "Đơn vị / Chi bộ": r.unit,
    "Thời gian quét": r.checkinTime,
    "Trạng thái": r.status === "late" ? "Đi muộn" : "Đúng giờ",
    "Nguồn": r.sourceLabel
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [{ wch: 6 }, { wch: 18 }, { wch: 24 }, { wch: 26 }, { wch: 36 }, { wch: 15 }, { wch: 14 }, { wch: 18 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "DanhSachDiemDanh");
  XLSX.writeFile(wb, `DiemDanh_${conf.date || "HoiNghi"}.xlsx`);
};

window.exportDetailedReportExcel = function () {
  const confId = document.getElementById("report-select-conf").value;
  const sessId = document.getElementById("report-select-session").value;
  const conf = state.dbState.conferences[confId];
  if (!conf) return;

  const records = collectReportRecords(confId, sessId);
  if (records.length === 0) {
    alert("Chưa có dữ liệu điểm danh để xuất báo cáo!");
    return;
  }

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