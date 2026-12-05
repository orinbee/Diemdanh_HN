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

function buildUnitStats(records) {
  const unitMap = new Map();
  QUANG_HA_UNITS.forEach((u) => {
    unitMap.set(u, { unitName: u, total: 0, ontime: 0, late: 0, members: [], plainNames: [] });
  });

  records.forEach((rec) => {
    const uKey = rec.unit || "Đơn vị khác";
    if (!unitMap.has(uKey)) {
      unitMap.set(uKey, { unitName: uKey, total: 0, ontime: 0, late: 0, members: [], plainNames: [] });
    }
    const item = unitMap.get(uKey);
    item.total += 1;
    if (rec.status === "late") item.late += 1;
    else item.ontime += 1;
    item.members.push(`${rec.userName} (${rec.checkinTime})`);
    item.plainNames.push(rec.userName);
  });

  return Array.from(unitMap.values());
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

  const allUnitsStats = buildUnitStats(records);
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

// ==================== XUẤT EXCEL ====================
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

  const unitStats = buildUnitStats(records);
  const summaryRows = unitStats.map((u, i) => ({
    "STT": i + 1,
    "Đơn vị / Chi bộ trực thuộc": u.unitName,
    "Tổng số có mặt": u.total,
    "Đúng giờ": u.ontime,
    "Đi muộn": u.late,
    "Danh sách đại biểu tham dự": u.plainNames.join(", ")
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

// ==================== XUẤT BÁO CÁO WORD (.DOCX) CHUẨN THỂ THỨC ĐẢNG ====================
window.exportDetailedReportWord = async function () {
  if (!window.docx) {
    alert("Thư viện xuất Word đang tải, vui lòng thử lại sau 2 giây!");
    return;
  }

  const confId = document.getElementById("report-select-conf").value;
  const sessId = document.getElementById("report-select-session").value;
  const conf = state.dbState.conferences[confId];
  if (!conf) return;

  const records = collectReportRecords(confId, sessId);
  if (records.length === 0) {
    alert("Chưa có dữ liệu điểm danh để xuất báo cáo Word!");
    return;
  }

  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    Table,
    TableRow,
    TableCell,
    AlignmentType,
    WidthType,
    BorderStyle,
    VerticalAlign
  } = window.docx;

  const totalPresent = records.length;
  const ontimeCount = records.filter((r) => r.status === "ontime").length;
  const lateCount = records.filter((r) => r.status === "late").length;
  const seatCount = records.filter((r) => r.sourceType === "seat").length;
  const genCount = records.filter((r) => r.sourceType === "general").length;
  const ontimePct = totalPresent ? ((ontimeCount / totalPresent) * 100).toFixed(1) : "0";
  const latePct = totalPresent ? ((lateCount / totalPresent) * 100).toFixed(1) : "0";

  const unitStats = buildUnitStats(records);
  const presentUnitsCount = unitStats.filter((u) => u.total > 0).length;
  const absentUnitsList = unitStats.filter((u) => u.total === 0);

  let sessionLabel = "tất cả các phiên";
  if (sessId !== "ALL" && conf.sessions?.[sessId]) {
    sessionLabel = `${conf.sessions[sessId].name} (bắt đầu lúc ${conf.sessions[sessId].start_time})`;
  }

  const dateParts = (conf.date || "").split("-");
  const dayStr = dateParts[2] || "   ";
  const monthStr = dateParts[1] || "   ";
  const yearStr = dateParts[0] || "    ";

  const FONT = "Times New Roman";
  const pRun = (text, opts = {}) =>
    new TextRun({
      text,
      font: FONT,
      size: opts.size || 28, // 28 half-points = 14pt
      bold: Boolean(opts.bold),
      italics: Boolean(opts.italics)
    });

  const noBorders = {
    top: { style: BorderStyle.NONE, size: 0, color: "auto" },
    bottom: { style: BorderStyle.NONE, size: 0, color: "auto" },
    left: { style: BorderStyle.NONE, size: 0, color: "auto" },
    right: { style: BorderStyle.NONE, size: 0, color: "auto" },
    insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "auto" },
    insideVertical: { style: BorderStyle.NONE, size: 0, color: "auto" }
  };

  const gridBorders = {
    top: { style: BorderStyle.SINGLE, size: 6, color: "000000" },
    bottom: { style: BorderStyle.SINGLE, size: 6, color: "000000" },
    left: { style: BorderStyle.SINGLE, size: 6, color: "000000" },
    right: { style: BorderStyle.SINGLE, size: 6, color: "000000" },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
    insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "000000" }
  };

  const makeDataCell = (text, opts = {}) =>
    new TableCell({
      width: opts.widthPct ? { size: opts.widthPct, type: WidthType.PERCENTAGE } : undefined,
      verticalAlign: VerticalAlign.CENTER,
      margins: { top: 80, bottom: 80, left: 100, right: 100 },
      shading: opts.header ? { fill: "F1F5F9" } : undefined,
      children: [
        new Paragraph({
          alignment: opts.align || AlignmentType.LEFT,
          spacing: { before: 0, after: 0, line: 276 },
          children: [pRun(String(text), { size: 28, bold: Boolean(opts.bold || opts.header), italics: Boolean(opts.italics) })]
        })
      ]
    });

  // 1. BẢNG QUỐC HIỆU & TIÊU ĐỀ CƠ QUAN BAN HÀNH
  const headerTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders,
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: 44, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 40 },
                children: [pRun("ĐẢNG ỦY XÃ QUẢNG HÀ", { size: 28 })]
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 20 },
                children: [pRun("VĂN PHÒNG", { size: 28, bold: true })]
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 60 },
                children: [pRun("*", { size: 28, bold: true })]
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 0 },
                children: [pRun("Số     -BC/VPĐU", { size: 28 })]
              })
            ]
          }),
          new TableCell({
            width: { size: 56, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 40 },
                children: [pRun("ĐẢNG CỘNG SẢN VIỆT NAM", { size: 28, bold: true })]
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 140 },
                children: [pRun("-------------------------------", { size: 22, bold: true })]
              }),
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                spacing: { after: 0 },
                children: [pRun(`Quảng Hà, ngày ${dayStr} tháng ${monthStr} năm ${yearStr}`, { size: 28, italics: true })]
              })
            ]
          })
        ]
      })
    ]
  });

  // 2. BIỂU SỐ 01: TỔNG HỢP THEO ĐƠN VỊ / CHI BỘ (50 ĐẦU MỐI)
  const table1Rows = [
    new TableRow({
      tableHeader: true,
      children: [
        makeDataCell("TT", { header: true, align: AlignmentType.CENTER, widthPct: 7 }),
        makeDataCell("Tên Chi bộ, Đảng bộ, Cơ quan, Đơn vị", { header: true, align: AlignmentType.CENTER, widthPct: 43 }),
        makeDataCell("Có mặt", { header: true, align: AlignmentType.CENTER, widthPct: 10 }),
        makeDataCell("Đúng giờ", { header: true, align: AlignmentType.CENTER, widthPct: 10 }),
        makeDataCell("Muộn", { header: true, align: AlignmentType.CENTER, widthPct: 8 }),
        makeDataCell("Họ tên đại biểu tham dự", { header: true, align: AlignmentType.CENTER, widthPct: 22 })
      ]
    }),
    ...unitStats.map((u, idx) =>
      new TableRow({
        children: [
          makeDataCell(idx + 1, { align: AlignmentType.CENTER }),
          makeDataCell(u.unitName, { bold: u.total > 0 }),
          makeDataCell(u.total, { align: AlignmentType.CENTER, bold: u.total > 0 }),
          makeDataCell(u.ontime, { align: AlignmentType.CENTER }),
          makeDataCell(u.late, { align: AlignmentType.CENTER }),
          makeDataCell(u.plainNames.length > 0 ? u.plainNames.join(", ") : "Vắng", { italics: u.total === 0 })
        ]
      })
    ),
    new TableRow({
      children: [
        makeDataCell("", { header: true }),
        makeDataCell("TỔNG CỘNG", { header: true, align: AlignmentType.CENTER }),
        makeDataCell(totalPresent, { header: true, align: AlignmentType.CENTER }),
        makeDataCell(ontimeCount, { header: true, align: AlignmentType.CENTER }),
        makeDataCell(lateCount, { header: true, align: AlignmentType.CENTER }),
        makeDataCell(`${presentUnitsCount}/${unitStats.length} đơn vị có mặt`, { header: true })
      ]
    })
  ];

  const table1 = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: gridBorders,
    rows: table1Rows
  });

  // 3. BIỂU SỐ 02: DANH SÁCH CHI TIẾT ĐẠI BIỂU ĐIỂM DANH
  const table2Rows = [
    new TableRow({
      tableHeader: true,
      children: [
        makeDataCell("TT", { header: true, align: AlignmentType.CENTER, widthPct: 7 }),
        makeDataCell("Họ và tên đại biểu", { header: true, align: AlignmentType.CENTER, widthPct: 26 }),
        makeDataCell("Đơn vị / Chi bộ", { header: true, align: AlignmentType.CENTER, widthPct: 33 }),
        makeDataCell("Vị trí / Hình thức", { header: true, align: AlignmentType.CENTER, widthPct: 16 }),
        makeDataCell("Giờ quét", { header: true, align: AlignmentType.CENTER, widthPct: 9 }),
        makeDataCell("Trạng thái", { header: true, align: AlignmentType.CENTER, widthPct: 9 })
      ]
    }),
    ...records.map((r, idx) =>
      new TableRow({
        children: [
          makeDataCell(idx + 1, { align: AlignmentType.CENTER }),
          makeDataCell(r.userName, { bold: true }),
          makeDataCell(r.unit),
          makeDataCell(r.location, { align: AlignmentType.CENTER }),
          makeDataCell(r.checkinTime, { align: AlignmentType.CENTER }),
          makeDataCell(r.status === "late" ? "Muộn" : "Đúng giờ", { align: AlignmentType.CENTER })
        ]
      })
    )
  ];

  const table2 = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: gridBorders,
    rows: table2Rows
  });

  // 4. BẢNG NƠI NHẬN & CHỮ KÝ CHÁNH VĂN PHÒNG
  const footerTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders,
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                spacing: { before: 120, after: 40 },
                children: [pRun("Nơi nhận:", { size: 28, bold: true, italics: true })]
              }),
              new Paragraph({
                spacing: { after: 0 },
                children: [pRun("- Lưu VPĐU.", { size: 22 })]
              })
            ]
          }),
          new TableCell({
            width: { size: 50, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 120, after: 900 }, // Chừa khoảng trống ký & đóng dấu
                children: [pRun("CHÁNH VĂN PHÒNG", { size: 28, bold: true })]
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 0 },
                children: [pRun("Lương Thị Hương", { size: 28, bold: true })]
              })
            ]
          })
        ]
      })
    ]
  });

  // LẮP RÁP TOÀN BỘ VĂN BẢN
  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1134,    // 2.0 cm
              bottom: 1134, // 2.0 cm
              left: 1701,   // 3.0 cm
              right: 1134   // 2.0 cm
            }
          }
        },
        children: [
          headerTable,
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 280, after: 60 },
            children: [pRun("BÁO CÁO", { size: 30, bold: true })]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 220 },
            children: [pRun(`Kết quả điểm danh tại ${conf.title}`, { size: 28, bold: true })]
          }),
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            indent: { firstLine: 567 }, // Thụt đầu dòng 1.0 cm
            spacing: { after: 120, line: 312 },
            children: [
              pRun(
                `Thực hiện nhiệm vụ phục vụ ${conf.title} tổ chức ngày ${formatDisplayDate(conf.date)}, Văn phòng Đảng ủy xã Quảng Hà đã triển khai hệ thống điểm danh trực tuyến bằng mã QR cho đại biểu tham dự (${sessionLabel}). Kết quả tổng hợp cụ thể như sau:`
              )
            ]
          }),
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            indent: { firstLine: 567 },
            spacing: { after: 100, line: 312 },
            children: [
              pRun("1. Tổng hợp tình hình đại biểu có mặt: ", { bold: true }),
              pRun(
                `Tổng số đại biểu đã thực hiện điểm danh là ${totalPresent} đồng chí (trong đó: ${seatCount} đại biểu quét mã QR tại vị trí ghế ngồi theo 03 Tổ và ${genCount} đại biểu điểm danh qua mã QR chung). Số đại biểu có mặt đúng giờ quy định là ${ontimeCount} đồng chí (đạt tỷ lệ ${ontimePct}%); số đại biểu điểm danh muộn là ${lateCount} đồng chí (chiếm tỷ lệ ${latePct}%).`
              )
            ]
          }),
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            indent: { firstLine: 567 },
            spacing: { after: 180, line: 312 },
            children: [
              pRun("2. Tình hình tham dự của các chi bộ, đảng bộ, cơ quan, đơn vị: ", { bold: true }),
              pRun(
                `Có ${presentUnitsCount}/${unitStats.length} đầu mối trực thuộc có đại biểu tham gia điểm danh` +
                (absentUnitsList.length > 0
                  ? `; còn ${absentUnitsList.length} đơn vị chưa ghi nhận lượt điểm danh trên hệ thống.`
                  : ` (đạt 100% đầu mối trực thuộc tham dự).`)
              )
            ]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 120 },
            children: [pRun("BIỂU SỐ 01: TỔNG HỢP SỐ LƯỢNG ĐẠI BIỂU THEO ĐƠN VỊ, CHI BỘ", { size: 28, bold: true })]
          }),
          table1,
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 280, after: 120 },
            children: [pRun("BIỂU SỐ 02: DANH SÁCH CHI TIẾT ĐẠI BIỂU THAM DỰ HỘI NGHỊ", { size: 28, bold: true })]
          }),
          table2,
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            indent: { firstLine: 567 },
            spacing: { before: 200, after: 120, line: 312 },
            children: [
              pRun("Văn phòng Đảng ủy xã Quảng Hà trân trọng báo cáo Thường trực Đảng ủy, Ban Tổ chức hội nghị./.")
            ]
          }),
          footerTable
        ]
      }
    ]
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `BaoCao_DiemDanh_VPDU_${conf.date || "HoiNghi"}.docx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};