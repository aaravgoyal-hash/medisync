// =====================================================
// MediSync AI - medicine supply intelligence (frontend demo)
// All data below is simulated.
// =====================================================

// ---------- Settings you can tweak ----------
const BUFFER_DAYS = 14;      // how many days of stock a facility should hold
const MAX_TRANSFER_KM = 60;  // transport constraint
const MIN_SHELF_LIFE = 10;   // don't send stock that expires within these days
const RISK_DAYS = 7;         // below this many days we propose a transfer

// ---------- Simulated master data ----------
const medicines = [
  { id: "X", name: "Amoxicillin 500mg", leadTime: 5 },
  { id: "Y", name: "Insulin Glargine", leadTime: 7 },
  { id: "Z", name: "Metformin 500mg", leadTime: 4 },
];

const facilities = [
  { id: "A", name: "Civil Hospital" },
  { id: "B", name: "Rural CHC" },
  { id: "C", name: "District Hospital" },
  { id: "D", name: "Urban PHC" },
];

// distance between facilities in km (key is the two ids in alphabetical order)
const distanceTable = { AB: 18, AC: 35, AD: 12, BC: 22, BD: 30, CD: 48 };

// med = medicine id, fac = facility id, expiryDays = days left on current batch
const baseInventory = [
  { med: "X", fac: "A", stock: 5,   dailyUse: 1.25, expiryDays: 200 },
  { med: "X", fac: "B", stock: 100, dailyUse: 2,    expiryDays: 30 },
  { med: "X", fac: "C", stock: 20,  dailyUse: 2,    expiryDays: 150 },
  { med: "X", fac: "D", stock: 40,  dailyUse: 3,    expiryDays: 120 },
  { med: "Y", fac: "A", stock: 80,  dailyUse: 3,    expiryDays: 90 },
  { med: "Y", fac: "B", stock: 10,  dailyUse: 2,    expiryDays: 100 },
  { med: "Y", fac: "C", stock: 15,  dailyUse: 1.5,  expiryDays: 80 },
  { med: "Y", fac: "D", stock: 25,  dailyUse: 1,    expiryDays: 60 },
  { med: "Z", fac: "A", stock: 20,  dailyUse: 4,    expiryDays: 150 },
  { med: "Z", fac: "B", stock: 15,  dailyUse: 1,    expiryDays: 140 },
  { med: "Z", fac: "C", stock: 120, dailyUse: 3,    expiryDays: 25 },
  { med: "Z", fac: "D", stock: 60,  dailyUse: 4,    expiryDays: 110 },
];

// ---------- App state ----------
let inventory = JSON.parse(JSON.stringify(baseInventory));
let approvedLog = [];
let rejectedIds = new Set();
let selectedMedicine = "all";

// ---------- Small helpers ----------
const $ = (id) => document.getElementById(id);
const medName = (id) => medicines.find((m) => m.id === id).name;
const facName = (id) => facilities.find((f) => f.id === id).name;
const distance = (a, b) => distanceTable[[a, b].sort().join("")];

function addDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + Math.floor(days));
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2200);
}

// =====================================================
// Core analysis: turns raw inventory into decisions
// =====================================================
function analyse() {
  // 1. Stockout prediction + expiry check for every row
  const rows = inventory.map((item) => {
    const cover = item.stock / item.dailyUse;
    let status = "safe";
    if (cover < 5) status = "critical";
    else if (cover < 10) status = "warning";

    // units that will still be left when the batch expires
    const wastage = Math.max(0, Math.round(item.stock - item.dailyUse * item.expiryDays));
    return { ...item, cover, status, wastage };
  });

  // 2. Redistribution: match shortages with facilities that have spare stock
  const donors = rows.map((r) => ({
    ...r,
    spare: Math.floor(r.stock - r.dailyUse * BUFFER_DAYS),
  }));

  const transfers = [];
  rows.filter((r) => r.cover < RISK_DAYS).forEach((needy) => {
    let needed = Math.ceil(needy.dailyUse * BUFFER_DAYS - needy.stock);

    const options = donors
      .filter((d) =>
        d.med === needy.med && d.fac !== needy.fac &&
        d.spare > 0 && d.expiryDays > MIN_SHELF_LIFE &&
        distance(d.fac, needy.fac) <= MAX_TRANSFER_KM)
      // prefer donors whose stock would otherwise expire, then the nearest one
      .sort((a, b) =>
        (b.wastage > 0) - (a.wastage > 0) ||
        distance(a.fac, needy.fac) - distance(b.fac, needy.fac));

    options.forEach((donor) => {
      if (needed <= 0) return;
      const qty = Math.min(needed, donor.spare);
      donor.spare -= qty;
      needed -= qty;
      transfers.push({
        id: `${needy.med}-${donor.fac}-${needy.fac}`,
        med: needy.med, from: donor.fac, to: needy.fac, qty,
        km: distance(donor.fac, needy.fac),
        saveWaste: donor.wastage > 0,
        donorExpiry: donor.expiryDays,
        receiverCover: needy.cover,
      });
    });
  });

  // 3. Procurement: network level demand vs stock
  const orders = medicines.map((m) => {
    const list = rows.filter((r) => r.med === m.id);
    const demand = list.reduce((sum, r) => sum + r.dailyUse, 0);
    const stock = list.reduce((sum, r) => sum + r.stock, 0);
    const suggested = Math.ceil(demand * (m.leadTime + 30) - stock);
    const cover = stock / demand;
    let urgency = "low";
    if (cover < m.leadTime + 7) urgency = "high";
    else if (cover < m.leadTime + 20) urgency = "medium";
    return { med: m.id, leadTime: m.leadTime, demand, stock, suggested, urgency };
  });

  return { rows, transfers, orders };
}

// =====================================================
// Rendering
// =====================================================
function render() {
  const { rows, transfers, orders } = analyse();
  const visible = (item) => selectedMedicine === "all" || item.med === selectedMedicine;
  const shownTransfers = transfers.filter((t) => visible(t) && !rejectedIds.has(t.id));

  renderKpis(rows, transfers);
  renderStockout(rows.filter(visible));
  renderExpiry(rows.filter((r) => visible(r) && r.wastage > 0));
  renderTransfers(shownTransfers);
  renderProcurement(orders.filter((o) => visible(o) && o.suggested > 0));
  renderInsights(rows.filter((r) => visible(r) && r.status !== "safe"), transfers);
  renderLog();
}

function renderKpis(rows, transfers) {
  const atRisk = rows.filter((r) => r.status !== "safe").length;
  const wasteUnits = rows.reduce((sum, r) => sum + r.wastage, 0);
  $("kpiGrid").innerHTML = `
    <div class="kpi red"><div class="value">${atRisk}</div><div class="label">Facility-medicine pairs at risk</div></div>
    <div class="kpi amber"><div class="value">${wasteUnits}</div><div class="label">Units likely to expire unused</div></div>
    <div class="kpi blue"><div class="value">${transfers.length}</div><div class="label">Transfers proposed</div></div>
    <div class="kpi green"><div class="value">${approvedLog.length}</div><div class="label">Transfers approved</div></div>`;
}

function renderStockout(rows) {
  // show the most urgent rows first
  const sorted = [...rows].sort((a, b) => a.cover - b.cover);
  $("stockoutBody").innerHTML = sorted.map((r) => {
    const width = Math.min(100, (r.cover / 30) * 100);
    return `<tr>
      <td>${medName(r.med)}</td>
      <td>${facName(r.fac)}</td>
      <td>${r.stock}</td>
      <td>${r.dailyUse.toFixed(1)}/day</td>
      <td>${r.cover.toFixed(1)} days <span class="meter"><span class="${r.status}" style="width:${width}%"></span></span></td>
      <td>${addDays(r.cover)}</td>
      <td><span class="badge ${r.status}">${r.status}</span></td>
    </tr>`;
  }).join("");
}

function renderExpiry(rows) {
  if (!rows.length) {
    $("expiryGrid").innerHTML = `<p class="empty">No expiry wastage expected for this selection.</p>`;
    return;
  }
  $("expiryGrid").innerHTML = rows.map((r) => `
    <div class="card expiry">
      <h4>${medName(r.med)}</h4>
      <p>${facName(r.fac)}</p>
      <p><strong>${r.wastage} units</strong> will remain when the batch expires in ${r.expiryDays} days.</p>
      <p>Action: move surplus to a busier facility or use it first (FEFO).</p>
    </div>`).join("");
}

function renderTransfers(list) {
  if (!list.length) {
    $("transferGrid").innerHTML = `<p class="empty">No transfers needed right now.</p>`;
    return;
  }
  $("transferGrid").innerHTML = list.map((t) => `
    <div class="card transfer">
      <h4>${medName(t.med)}</h4>
      <div class="route">${facName(t.from)} &rarr; ${facName(t.to)}</div>
      <p>Move <strong>${t.qty} units</strong> | ${t.km} km</p>
      <p>${t.saveWaste ? "Also reduces expiry wastage at the donor." : "Nearest facility with safe surplus."}</p>
      <div class="actions">
        <button class="btn btn-ok" data-approve="${t.id}">Approve</button>
        <button class="btn btn-no" data-reject="${t.id}">Reject</button>
      </div>
    </div>`).join("");
}

function renderProcurement(orders) {
  if (!orders.length) {
    $("procurementBody").innerHTML = `<tr><td colspan="6" class="empty">Stock is enough for this selection.</td></tr>`;
    return;
  }
  $("procurementBody").innerHTML = orders.map((o) => `
    <tr>
      <td>${medName(o.med)}</td>
      <td>${o.stock}</td>
      <td>${o.demand.toFixed(1)}/day</td>
      <td>${o.leadTime} days</td>
      <td><strong>${o.suggested} units</strong></td>
      <td><span class="badge ${o.urgency}">${o.urgency}</span></td>
    </tr>`).join("");
}

// Builds a plain-English explanation for every risky row
function renderInsights(riskyRows, transfers) {
  if (!riskyRows.length) {
    $("insightList").innerHTML = `<p class="empty">All facilities look healthy.</p>`;
    return;
  }
  $("insightList").innerHTML = riskyRows.map((r) => {
    const fix = transfers.find((t) => t.med === r.med && t.to === r.fac);
    const action = fix
      ? `Suggested action: ${fix.qty} units from ${facName(fix.from)} (${fix.km} km away).`
      : "Suggested action: raise an urgent purchase order, no nearby surplus found.";
    // a rough confidence score: more consumption = steadier pattern
    const confidence = Math.min(96, 78 + Math.round(r.dailyUse * 3));
    return `<div class="insight"><span class="dot"></span><div>
      <p><strong>${facName(r.fac)}</strong> may run out of ${medName(r.med)} around ${addDays(r.cover)}
      because it uses ${r.dailyUse.toFixed(1)} units a day against ${r.stock} in stock.</p>
      <p>${action}</p>
      <small>Model confidence: ${confidence}%</small>
    </div></div>`;
  }).join("");
}

function renderLog() {
  $("transferLog").innerHTML = approvedLog.length
    ? approvedLog.map((l) => `<li>${l}</li>`).join("")
    : `<li style="background:#f3f6fa;color:#6b7a8c">No transfers approved yet.</li>`;
}

// =====================================================
// User actions
// =====================================================
function approveTransfer(id) {
  const t = analyse().transfers.find((x) => x.id === id);
  if (!t) return;
  // actually move the stock so the whole dashboard updates
  inventory.find((i) => i.med === t.med && i.fac === t.from).stock -= t.qty;
  inventory.find((i) => i.med === t.med && i.fac === t.to).stock += t.qty;
  approvedLog.push(`${t.qty} units of ${medName(t.med)}: ${facName(t.from)} to ${facName(t.to)}`);
  showToast("Transfer approved, stock updated");
  render();
}

function rerunSimulation() {
  // vary daily consumption by -15% to +20% to mimic new data
  inventory = baseInventory.map((item) => ({
    ...item,
    dailyUse: +(item.dailyUse * (0.85 + Math.random() * 0.35)).toFixed(2),
  }));
  approvedLog = [];
  rejectedIds.clear();
  showToast("Simulation refreshed with new consumption data");
  render();
}

// ---------- Event wiring ----------
$("transferGrid").addEventListener("click", (e) => {
  if (e.target.dataset.approve) approveTransfer(e.target.dataset.approve);
  if (e.target.dataset.reject) {
    rejectedIds.add(e.target.dataset.reject);
    showToast("Transfer rejected");
    render();
  }
});

$("rerunBtn").addEventListener("click", rerunSimulation);
$("medicineFilter").addEventListener("change", (e) => {
  selectedMedicine = e.target.value;
  render();
});

// ---------- Start ----------
$("medicineFilter").innerHTML =
  `<option value="all">All medicines</option>` +
  medicines.map((m) => `<option value="${m.id}">${m.name}</option>`).join("");
render();
