// ==================== 1. Configuration & Global State ====================
const DEFAULT_FIREBASE_URL = "https://your-project-id-default-rtdb.firebaseio.com";
const AUTHORIZED_TG_CHAT_ID = "7511657020";

let appConfig = {
  firebaseUrl: localStorage.getItem("grapes_firebase_url") || DEFAULT_FIREBASE_URL,
  firebaseAuth: localStorage.getItem("grapes_firebase_auth") || "",
  tgToken: localStorage.getItem("grapes_tg_token") || ""
};

const FACTORS = [
  { key: "MassLoss",    label: "Mass Loss",   unit: "%",   color: "#38bdf8", fieldBlock: "mass_loss_pct",    fieldLive: "mass_loss_pct" },
  { key: "Humidity",    label: "Humidity",    unit: "%RH", color: "#e879f9", fieldBlock: "avg_humidity_pct", fieldLive: "humidity_pct"  },
  { key: "Temperature", label: "Temperature", unit: "°C",  color: "#facc15", fieldBlock: "avg_temp_c",       fieldLive: "temp_c"        }
];

let activePeriod = "LIVE";
let selectedExpId = "";
let experimentsCache = {};
let generatedPngs = {};
let currentGalleryFilter = "ALL";
let dbInstance = null;

// Animation & Live Simulator State
let sweepPhase = 0;
let demoTimer = null;
let demoElapsedHours = 0;

// ==================== 2. IndexedDB Storage (Blocks + PNG Images) ====================
function initIndexedDB() {
  return new Promise((resolve) => {
    const req = indexedDB.open("GrapesSpsPngArchiveDB", 2);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("blocks")) {
        db.createObjectStore("blocks", { keyPath: "uniqueKey" });
      }
      if (!db.objectStoreNames.contains("png_charts")) {
        db.createObjectStore("png_charts", { keyPath: "id" });
      }
    };
    req.onsuccess = async (e) => {
      dbInstance = e.target.result;
      await loadBlocksFromIndexedDB();
      await loadPngsFromIndexedDB();
      resolve();
    };
    req.onerror = () => resolve();
  });
}

function saveBlockToIndexedDB(blk) {
  if (!dbInstance || !blk || !blk.exp_id) return;
  const uniqueKey = `${blk.exp_id}_blk_${String(blk.block_number).padStart(2, "0")}`;
  const tx = dbInstance.transaction("blocks", "readwrite");
  tx.objectStore("blocks").put({ ...blk, uniqueKey });
}

function savePngToIndexedDB(pngItem) {
  if (!dbInstance || !pngItem || !pngItem.id) return;
  const tx = dbInstance.transaction("png_charts", "readwrite");
  tx.objectStore("png_charts").put(pngItem);
}

function loadBlocksFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("blocks", "readonly");
    const req = tx.objectStore("blocks").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((r) => {
        if (!experimentsCache[r.exp_id]) {
          experimentsCache[r.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
        }
        if (!experimentsCache[r.exp_id].blocks.some(b => b.block_number === r.block_number)) {
          experimentsCache[r.exp_id].blocks.push(r);
        }
      });
      updateExperimentDropdown();
      resolve();
    };
  });
}

function loadPngsFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("png_charts", "readonly");
    const req = tx.objectStore("png_charts").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((item) => {
        if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
        const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
        if (idx >= 0) generatedPngs[item.expId][idx] = item;
        else generatedPngs[item.expId].push(item);
      });
      updatePngCountBadge();
      resolve();
    };
  });
}

function updatePngCountBadge() {
  const list = generatedPngs[selectedExpId] || [];
  document.getElementById("pngCountBanner").textContent = `PNG ARCHIVE: ${list.length} / 51`;
}

// ==================== 3. High-Resolution PNG Graph Renderer ====================
function renderChartToPngDataUrl({ title, subtitle, factorLabel, unit, color, points, averageValue }) {
  const width = 1200;
  const height = 650;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#070b12";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, width - 8, height - 8);

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(6, 6, width - 12, 84);

  ctx.fillStyle = color;
  ctx.font = "bold 26px Consolas, monospace";
  ctx.fillText(title, 28, 42);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "17px Consolas, monospace";
  ctx.fillText(subtitle, 28, 72);

  ctx.fillStyle = "#1e293b";
  ctx.fillRect(width - 310, 18, 282, 58);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(width - 310, 18, 282, 58);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 15px Consolas, monospace";
  ctx.fillText(`AVERAGE (${factorLabel})`, width - 294, 40);
  ctx.fillStyle = color;
  ctx.font = "bold 24px Consolas, monospace";
  ctx.fillText(`${averageValue.toFixed(2)} ${unit}`, width - 294, 67);

  const padLeft = 95;
  const padRight = 45;
  const padTop = 120;
  const padBottom = 75;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const vals = points.map(p => p.y);
  vals.push(averageValue);
  let minVal = Math.min(...vals);
  let maxVal = Math.max(...vals);
  if (Math.abs(maxVal - minVal) < 0.5) {
    minVal = Math.max(0, minVal - 2);
    maxVal = maxVal + 2;
  } else {
    const margin = (maxVal - minVal) * 0.15;
    minVal = Math.max(0, minVal - margin);
    maxVal = maxVal + margin;
  }

  ctx.font = "14px Consolas, monospace";
  ctx.textAlign = "right";
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const ratio = i / yTicks;
    const y = padTop + plotH - ratio * plotH;
    const val = minVal + ratio * (maxVal - minVal);

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(padLeft + plotW, y);
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${val.toFixed(1)}`, padLeft - 12, y + 5);
  }

  ctx.textAlign = "center";
  const xSteps = Math.min(points.length, 6);
  if (points.length === 1) {
    const xMid = padLeft + plotW / 2;
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(points[0].xLabel, xMid, padTop + plotH + 28);
  } else if (points.length > 1) {
    for (let i = 0; i < xSteps; i++) {
      const idx = Math.round((i / (xSteps - 1)) * (points.length - 1));
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      ctx.strokeStyle = "#1e293b";
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.fillText(points[idx].xLabel, x, padTop + plotH + 28);
    }
  }

  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.strokeRect(padLeft, padTop, plotW, plotH);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "bold 15px Consolas, monospace";
  ctx.fillText("Experiment Time (Hours)", padLeft + plotW / 2, height - 18);

  ctx.save();
  ctx.translate(26, padTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(`${factorLabel} (${unit})`, 0, 0);
  ctx.restore();

  const avgNorm = (averageValue - minVal) / (maxVal - minVal);
  const avgY = padTop + plotH - avgNorm * plotH;
  ctx.save();
  ctx.setLineDash([10, 6]);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padLeft, avgY);
  ctx.lineTo(padLeft + plotW, avgY);
  ctx.stroke();
  ctx.restore();

  if (points.length === 1) {
    const x = padLeft + plotW / 2;
    const norm = (points[0].y - minVal) / (maxVal - minVal);
    const y = padTop + plotH - norm * plotH;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
  } else if (points.length > 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = color;
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  return canvas.toDataURL("image/png");
}

// ==================== 4. Generate 36 Block PNGs + 12 (15H) PNGs + 3 Final 60H PNGs ====================
async function rebuildAllPngCharts(sendNewToTelegram = false) {
  const exp = experimentsCache[selectedExpId];
  if (!exp || exp.blocks.length === 0) return;

  if (!generatedPngs[selectedExpId]) generatedPngs[selectedExpId] = [];
  const existingIds = new Set(generatedPngs[selectedExpId].map(p => p.id));

  const sortedBlocks = [...exp.blocks].sort((a, b) => Number(a.block_number) - Number(b.block_number));

  // A. 36 Block PNG Graphs (12 Blocks x 3 Factors - 5-Hour Average per Block)
  for (const blk of sortedBlocks) {
    const bNum = Number(blk.block_number);
    const bCode = `blk_${String(bNum).padStart(2, "0")}`;
    const subSeries = (exp.blockSeries && exp.blockSeries[bCode]) ? exp.blockSeries[bCode] : [];

    for (const factor of FACTORS) {
      const pngId = `${selectedExpId}_BLOCK_${bCode}_${factor.key}`;
      const avgVal = Number(blk[factor.fieldBlock] ?? 0);

      let pts = [];
      if (subSeries.length >= 2) {
        pts = subSeries.map(s => ({
          xLabel: `${Number(s.elapsed_hours ?? 0).toFixed(1)}h`,
          y: Number(s[factor.fieldLive] ?? avgVal)
        }));
      } else {
        const startH = (bNum - 1) * 5;
        const endH = bNum * 5;
        pts = [
          { xLabel: `${startH.toFixed(1)}h`, y: avgVal },
          { xLabel: `${((startH + endH) / 2).toFixed(1)}h`, y: avgVal },
          { xLabel: `${endH.toFixed(1)}h`, y: avgVal }
        ];
      }

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — BLOCK ${String(bNum).padStart(2, "0")}/12 (5-HOUR AVERAGE)`,
        subtitle: `Exp: ${selectedExpId} | Window: ${(bNum - 1) * 5}h–${bNum * 5}h | Mode: ${blk.mode || "CONTINUOUS"} | ${blk.timestamp_utc || ""}`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "BLOCK_5H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `Block ${String(bNum).padStart(2, "0")}/12 (5H Avg) — ${factor.label}`,
        folder: `01_${factor.key}_12_Blocks_5H`,
        filename: `${selectedExpId}_BLK${String(bNum).padStart(2, "0")}_5H_${factor.key}.png`,
        dataUrl,
        timestamp: blk.timestamp_utc || new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId)) {
        await sendPngToTelegram(item);
      }
    }
  }

  // B. 12 Interval PNG Graphs (4 x 15-Hour Quarters x 3 Factors: 0-15h, 15-30h, 30-45h, 45-60h)
  for (let q = 1; q <= 4; q++) {
    const minBlk = (q - 1) * 3 + 1;
    const maxBlk = q * 3;
    const qBlocks = sortedBlocks.filter(b => Number(b.block_number) >= minBlk && Number(b.block_number) <= maxBlk);
    if (qBlocks.length === 0) continue;

    for (const factor of FACTORS) {
      const pngId = `${selectedExpId}_15H_Q${q}_${factor.key}`;
      const pts = qBlocks.map(b => ({
        xLabel: `Blk ${String(b.block_number).padStart(2, "0")} (${Number(b.elapsed_hours).toFixed(0)}h)`,
        y: Number(b[factor.fieldBlock] ?? 0)
      }));
      const avgVal = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — 15-HOUR INTERVAL Q${q} (BLOCKS ${String(minBlk).padStart(2, "0")}–${String(maxBlk).padStart(2, "0")})`,
        subtitle: `Exp: ${selectedExpId} | Period: ${(q - 1) * 15}h–${q * 15}h | Blocks Included: ${qBlocks.length}/3`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "WINDOW_15H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `15H Interval Q${q} (${(q - 1) * 15}h–${q * 15}h) — ${factor.label}`,
        folder: `02_15H_Intervals_12_Graphs`,
        filename: `${selectedExpId}_15H_Q${q}_${factor.key}.png`,
        dataUrl,
        timestamp: new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId) && qBlocks.length === 3) {
        await sendPngToTelegram(item);
      }
    }
  }

  // C. 3 Final 60-Hour Average PNG Graphs (1 Final Summary PNG per Factor across all 12 Blocks)
  for (const factor of FACTORS) {
    const pngId = `${selectedExpId}_FINAL_60H_${factor.key}`;
    const pts = sortedBlocks.map(b => ({
      xLabel: `B${String(b.block_number).padStart(2, "0")}`,
      y: Number(b[factor.fieldBlock] ?? 0)
    }));
    const finalAvg = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

    const dataUrl = renderChartToPngDataUrl({
      title: `FINAL 60-HOUR AVERAGE — ${factor.label.toUpperCase()} (${sortedBlocks.length}/12 BLOCKS)`,
      subtitle: `Exp: ${selectedExpId} | Full 60-Hour Experiment Trajectory & Overall Mean`,
      factorLabel: factor.label,
      unit: factor.unit,
      color: factor.color,
      points: pts,
      averageValue: finalAvg
    });

    const item = {
      id: pngId,
      expId: selectedExpId,
      category: "FINAL_60H",
      factorKey: factor.key,
      factorLabel: factor.label,
      title: `FINAL 60H AVG — ${factor.label}`,
      folder: `03_Final_60H_Averages_3_Graphs`,
      filename: `${selectedExpId}_FINAL_60H_AVG_${factor.key}.png`,
      dataUrl,
      timestamp: new Date().toISOString()
    };

    upsertPngItem(item);
    if (sendNewToTelegram && !existingIds.has(pngId) && sortedBlocks.length >= 12) {
      await sendPngToTelegram(item);
    }
  }

  updatePngCountBadge();
  if (document.getElementById("pngModal").style.display === "flex") {
    renderPngGalleryGrid();
  }
}

function upsertPngItem(item) {
  if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
  const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
  if (idx >= 0) generatedPngs[item.expId][idx] = item;
  else generatedPngs[item.expId].push(item);
  savePngToIndexedDB(item);
}

async function sendPngToTelegram(pngItem) {
  if (!appConfig.tgToken) return;
  try {
    const res = await fetch(pngItem.dataUrl);
    const blob = await res.blob();
    const formData = new FormData();
    formData.append("chat_id", AUTHORIZED_TG_CHAT_ID);
    formData.append("caption", `📊 ${pngItem.title}\nFile: ${pngItem.filename}`);
    formData.append("document", blob, pngItem.filename);

    await fetch(`https://api.telegram.org/bot${appConfig.tgToken}/sendDocument`, {
      method: "POST",
      body: formData
    });
  } catch (e) {
    console.warn("Telegram PNG send skipped:", e);
  }
}

// ==================== 5. Cloud Synchronization (Firebase REST) ====================
function buildUrl(path) {
  const base = appConfig.firebaseUrl.replace(/\/+$/, "");
  return appConfig.firebaseAuth
    ? `${base}${path}.json?auth=${encodeURIComponent(appConfig.firebaseAuth)}`
    : `${base}${path}.json`;
}

function setEspConnectionStatus(isOnline, statusLabel) {
  const badge = document.getElementById("espConnBadge");
  badge.textContent = statusLabel;
  badge.className = isOnline ? "status-online" : "status-offline";
}

function clearDisconnectedDisplay() {
  document.getElementById("metaMode").textContent = "---";
  document.getElementById("metaMode").style.color = "var(--muted-text)";
  document.getElementById("metaBlock").textContent = "--/12 (--.-h / 60.0h)";
  document.getElementById("metaBlock").style.color = "var(--muted-text)";

  document.getElementById("valMass").textContent = "---";
  document.getElementById("valInitMass").textContent = "INIT: ---";
  document.getElementById("valLoss").textContent = "---";
  document.getElementById("valLossGrams").textContent = "--- g";
  document.getElementById("valTemp").textContent = "---";
  document.getElementById("valHumidity").textContent = "---";
  document.getElementById("valBlockRight").textContent = "BLK --/12";
  document.getElementById("espQueueText").textContent = "QUEUE: --";

  setEspConnectionStatus(false, "ESP32: DISCONNECTED");
  setNoSignalOverlays(true, "NO SENSOR SIGNAL — ESP32 DISCONNECTED");
}

function setNoSignalOverlays(visible, message) {
  ["noSignalMass", "noSignalLoss", "noSignalTemp", "noSignalHumidity"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = visible ? "flex" : "none";
    if (message) el.textContent = message;
  });
}

async function syncCloudData() {
  if (demoTimer) return; // Don't overwrite active demo mode

  if (!appConfig.firebaseUrl || appConfig.firebaseUrl.includes("your-project-id")) {
    document.getElementById("topStatusBanner").textContent = "OFFLINE | ESP32 DISCONNECTED (SET CLOUD URL)";
    document.getElementById("cloudStatusText").textContent = "CLOUD: NOT SET";
    if (Object.keys(experimentsCache).length === 0) {
      clearDisconnectedDisplay();
    }
    return;
  }

  try {
    const latestRes = await fetch(buildUrl("/live/latest"));
    if (!latestRes.ok) throw new Error("Cloud HTTP error");
    const latest = await latestRes.json();

    if (latest && latest.exp_id) {
      if (!selectedExpId) selectedExpId = latest.exp_id;
      if (!experimentsCache[latest.exp_id]) {
        experimentsCache[latest.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
      }

      // Check if ESP32 sent data within the last 60 seconds
      const lastTs = Date.parse(latest.timestamp_utc || "");
      const ageSec = isNaN(lastTs) ? 9999 : (Date.now() - lastTs) / 1000;
      const isEspLive = Boolean(latest.is_running) && ageSec < 60;

      setEspConnectionStatus(isEspLive, isEspLive ? "ESP32: CONNECTED (LIVE)" : "ESP32: OFFLINE (ARCHIVED)");
      updateDigitalReadouts(latest);
    } else if (Object.keys(experimentsCache).length === 0) {
      clearDisconnectedDisplay();
    }

    const expsRes = await fetch(buildUrl("/experiments"));
    if (expsRes.ok) {
      const expsData = await expsRes.json();
      if (expsData) {
        Object.keys(expsData).forEach((expId) => {
          const expObj = expsData[expId];
          if (!experimentsCache[expId]) {
            experimentsCache[expId] = { livePoints: [], blocks: [], blockSeries: {} };
          }
          if (expObj.live_ring) {
            experimentsCache[expId].livePoints = Object.values(expObj.live_ring)
              .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
          }
          if (expObj.block_series) {
            const parsedSeries = {};
            Object.keys(expObj.block_series).forEach(blkKey => {
              parsedSeries[blkKey] = Object.values(expObj.block_series[blkKey])
                .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
            });
            experimentsCache[expId].blockSeries = parsedSeries;
          }
          if (expObj.blocks) {
            const blks = Object.values(expObj.blocks)
              .sort((a, b) => Number(a.block_number) - Number(b.block_number));
            experimentsCache[expId].blocks = blks;
            blks.forEach(saveBlockToIndexedDB);
          }
        });
      }
    }

    updateExperimentDropdown();
    await rebuildAllPngCharts(true);
    document.getElementById("topStatusBanner").textContent = "CLOUD CONNECTED | 3-FACTOR TELEMETRY";
    document.getElementById("cloudStatusText").textContent = "CLOUD: ONLINE";
  } catch (err) {
    document.getElementById("topStatusBanner").textContent = "CLOUD UNREACHABLE | ESP32 OFFLINE";
    document.getElementById("cloudStatusText").textContent = "CLOUD: OFFLINE";
    if (Object.keys(experimentsCache).length === 0) {
      clearDisconnectedDisplay();
    }
  }
}

// ==================== 6. Built-In Live Telemetry Simulator (Optional Test Mode) ====================
function toggleLiveSimulation() {
  const btn = document.getElementById("btnDemoLive");
  const demoId = "DEMO_60H_SIM";

  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
    delete experimentsCache[demoId];
    delete generatedPngs[demoId];
    selectedExpId = "";
    btn.classList.remove("running");
    btn.textContent = "DEMO LIVE";
    document.getElementById("topStatusBanner").textContent = "OFFLINE | WAITING FOR ESP32 TELEMETRY";
    document.getElementById("cloudStatusText").textContent = appConfig.firebaseUrl.includes("your-project-id") ? "CLOUD: NOT SET" : "CLOUD: READY";
    updateExperimentDropdown();
    clearDisconnectedDisplay();
    return;
  }

  selectedExpId = demoId;
  demoElapsedHours = 0;
  experimentsCache[demoId] = { livePoints: [], blocks: [], blockSeries: {} };
  generatedPngs[demoId] = [];
  updateExperimentDropdown();

  btn.classList.add("running");
  btn.textContent = "STOP DEMO";
  setEspConnectionStatus(true, "ESP32: SIMULATED DEMO");
  document.getElementById("topStatusBanner").textContent = "DEMO LIVE | SIMULATING ALL 3 FACTORS";
  document.getElementById("cloudStatusText").textContent = "MODE: DEMO SIMULATOR";

  demoTimer = setInterval(async () => {
    demoElapsedHours += 0.5;
    if (demoElapsedHours > 60) demoElapsedHours = 0.5;

    const blkNum = Math.min(12, Math.floor((demoElapsedHours - 0.01) / 5) + 1);
    const bCode = `blk_${String(blkNum).padStart(2, "0")}`;
    const initMass = 500.0;
    const lossPct = Math.min(78.0, (demoElapsedHours / 60.0) * 68.0 + Math.sin(demoElapsedHours * 0.8) * 1.4);
    const massG = initMass * (1 - lossPct / 100.0);
    const tempC = 42.0 + Math.sin(demoElapsedHours * 0.45) * 4.5 + (Math.random() - 0.5) * 0.8;
    const humPct = Math.max(18.0, 68.0 - (demoElapsedHours / 60.0) * 42.0 + Math.cos(demoElapsedHours * 0.5) * 2.5);

    const pt = {
      exp_id: demoId,
      timestamp_utc: new Date().toISOString(),
      elapsed_hours: demoElapsedHours,
      block_number: blkNum,
      mode: "CONTINUOUS",
      mass_g: massG,
      initial_mass_g: initMass,
      mass_loss_g: initMass - massG,
      mass_loss_pct: lossPct,
      temp_c: tempC,
      humidity_pct: humPct,
      queue_pending: 0
    };

    const exp = experimentsCache[demoId];
    exp.livePoints.push(pt);
    if (exp.livePoints.length > 90) exp.livePoints.shift();

    if (!exp.blockSeries[bCode]) exp.blockSeries[bCode] = [];
    exp.blockSeries[bCode].push(pt);

    updateDigitalReadouts(pt);

    if (Math.abs(demoElapsedHours % 5) < 0.01) {
      const ptsInBlk = exp.blockSeries[bCode];
      const avgM = ptsInBlk.reduce((s, p) => s + p.mass_g, 0) / ptsInBlk.length;
      const avgL = ptsInBlk.reduce((s, p) => s + p.mass_loss_pct, 0) / ptsInBlk.length;
      const avgT = ptsInBlk.reduce((s, p) => s + p.temp_c, 0) / ptsInBlk.length;
      const avgH = ptsInBlk.reduce((s, p) => s + p.humidity_pct, 0) / ptsInBlk.length;

      const blkObj = {
        exp_id: demoId,
        timestamp_utc: new Date().toISOString(),
        elapsed_hours: demoElapsedHours,
        mode: "CONTINUOUS",
        block_number: blkNum,
        avg_mass_g: avgM,
        initial_mass_g: initMass,
        mass_loss_g: initMass - avgM,
        mass_loss_pct: avgL,
        avg_temp_c: avgT,
        avg_humidity_pct: avgH
      };

      const existingIdx = exp.blocks.findIndex(b => b.block_number === blkNum);
      if (existingIdx >= 0) exp.blocks[existingIdx] = blkObj;
      else exp.blocks.push(blkObj);

      await rebuildAllPngCharts(false);
    }
  }, 600);
}

// ==================== 7. Monitor Readouts & Real-Time Animated Waveforms ====================
function updateExperimentDropdown() {
  const sel = document.getElementById("expSelector");
  const ids = Object.keys(experimentsCache).sort().reverse();
  if (ids.length === 0) {
    sel.innerHTML = `<option value="">NO DATA (ESP32 OFFLINE)</option>`;
    updatePngCountBadge();
    return;
  }
  if (!selectedExpId || !experimentsCache[selectedExpId]) {
    selectedExpId = ids[0];
  }
  sel.innerHTML = ids.map(id => `<option value="${id}" ${id === selectedExpId ? "selected" : ""}>${id}</option>`).join("");
  updatePngCountBadge();
}

async function onExperimentChanged() {
  selectedExpId = document.getElementById("expSelector").value;
  const exp = experimentsCache[selectedExpId];
  if (exp) {
    const lastRec = exp.livePoints.at(-1) || exp.blocks.at(-1);
    if (lastRec) updateDigitalReadouts(lastRec);
  } else {
    clearDisconnectedDisplay();
  }
  await rebuildAllPngCharts(false);
}

function updateDigitalReadouts(rec) {
  setNoSignalOverlays(false);

  const mass = Number(rec.mass_g ?? rec.avg_mass_g ?? 0);
  const initMass = Number(rec.initial_mass_g ?? mass);
  const lossPct = Number(rec.mass_loss_pct ?? 0);
  const lossG = Number(rec.mass_loss_g ?? Math.max(0, initMass - mass));
  const temp = Number(rec.temp_c ?? rec.avg_temp_c ?? 0);
  const hum = Number(rec.humidity_pct ?? rec.avg_humidity_pct ?? 0);
  const blk = Number(rec.block_number ?? 1);
  const elapsed = Number(rec.elapsed_hours ?? 0);
  const pending = Number(rec.queue_pending ?? 0);

  document.getElementById("metaMode").textContent = rec.mode || "CONTINUOUS";
  document.getElementById("metaMode").style.color = "var(--cyan-loss)";
  document.getElementById("metaBlock").textContent = `${String(blk).padStart(2, "0")}/12 (${elapsed.toFixed(1)}h / 60.0h)`;
  document.getElementById("metaBlock").style.color = "var(--white-text)";

  document.getElementById("valMass").textContent = mass.toFixed(1);
  document.getElementById("valInitMass").textContent = `INIT: ${initMass.toFixed(0)}`;
  document.getElementById("valLoss").textContent = lossPct.toFixed(1);
  document.getElementById("valLossGrams").textContent = `-${lossG.toFixed(1)}g`;
  document.getElementById("valTemp").textContent = temp.toFixed(1);
  document.getElementById("valHumidity").textContent = hum.toFixed(1);
  document.getElementById("valBlockRight").textContent = `BLK ${String(blk).padStart(2, "0")}/12`;
  document.getElementById("espQueueText").textContent = `QUEUE: ${pending}`;

  const tgBadge = document.getElementById("tgSyncBadge");
  tgBadge.textContent = pending === 0 ? "TG & CLOUD: SYNCED" : `PENDING QUEUE: ${pending}`;
  tgBadge.style.color = pending === 0 ? "var(--green-mass)" : "#f87171";
}

function setGraphPeriod(period, btnEl) {
  activePeriod = period;
  document.querySelectorAll(".softkey[data-period]").forEach(b => b.classList.remove("active"));
  btnEl.classList.add("active");

  const labels = {
    "LIVE": "LIVE STREAM",
    "5H": "5 HOURS (1 BLOCK)",
    "15H": "15 HOURS (3 BLOCKS)",
    "60H": "60 HOURS (ALL 12 BLOCKS)"
  };
  document.getElementById("metaPeriod").textContent = labels[period] || "LIVE STREAM";
}

function getFilteredDataSeries() {
  const exp = experimentsCache[selectedExpId];
  if (!exp) return [];
  if (activePeriod === "LIVE") {
    return exp.livePoints.length > 0 ? exp.livePoints : exp.blocks;
  }
  const source = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  if (source.length === 0) return [];
  const maxH = Math.max(...source.map(r => Number(r.elapsed_hours || 0)));
  const windowH = activePeriod === "5H" ? 5 : activePeriod === "15H" ? 15 : 60;
  return source.filter(r => Number(r.elapsed_hours || 0) >= (maxH - windowH));
}

function animateMonitorLoop() {
  sweepPhase = (sweepPhase + 0.004) % 1;
  const series = getFilteredDataSeries();

  drawAnimatedWaveform("canvasMass",     series.map(d => Number(d.mass_g ?? d.avg_mass_g ?? 0)), "#2ee65b", sweepPhase);
  drawAnimatedWaveform("canvasLoss",     series.map(d => Number(d.mass_loss_pct ?? 0)), "#38bdf8", sweepPhase);
  drawAnimatedWaveform("canvasTemp",     series.map(d => Number(d.temp_c ?? d.avg_temp_c ?? 0)), "#facc15", sweepPhase);
  drawAnimatedWaveform("canvasHumidity", series.map(d => Number(d.humidity_pct ?? d.avg_humidity_pct ?? 0)), "#e879f9", sweepPhase);

  requestAnimationFrame(animateMonitorLoop);
}

function drawAnimatedWaveform(canvasId, values, strokeColor, phase) {
  const canvas = document.getElementById(canvasId);
  const box = canvas.parentElement;
  const w = box.clientWidth;
  const h = box.clientHeight;
  if (w <= 10 || h <= 10) return;

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Background telemetry grid
  ctx.strokeStyle = "#161e2a";
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 28) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

  // Do NOT draw fake lines when ESP32 is disconnected / no data points exist
  if (values.length === 0) return;

  // Animated scanner sweep line only when telemetry data is present
  const sweepX = phase * w;
  const grad = ctx.createLinearGradient(sweepX - 50, 0, sweepX, 0);
  grad.addColorStop(0, "rgba(255,255,255,0)");
  grad.addColorStop(1, "rgba(255,255,255,0.06)");
  ctx.fillStyle = grad;
  ctx.fillRect(Math.max(0, sweepX - 50), 0, 50, h);

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (Math.abs(max - min) < 0.1) { min -= 1; max += 1; }

  const padTop = 26;
  const padBottom = 10;
  const drawH = Math.max(10, h - padTop - padBottom);

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.beginPath();

  let lastX = 10;
  let lastY = padTop + drawH / 2;

  if (values.length === 1) {
    const norm = (values[0] - min) / (max - min);
    lastY = padTop + (1 - norm) * drawH;
    lastX = w - 24;
    ctx.moveTo(10, lastY);
    ctx.lineTo(lastX, lastY);
  } else {
    values.forEach((v, i) => {
      const x = 10 + (i / (values.length - 1)) * (w - 28);
      const norm = (v - min) / (max - min);
      const y = padTop + (1 - norm) * drawH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      lastX = x;
      lastY = y;
    });
  }
  ctx.stroke();

  const pulseRadius = 4 + Math.sin(phase * Math.PI * 8) * 1.8;
  ctx.fillStyle = strokeColor;
  ctx.beginPath();
  ctx.arc(lastX, lastY, pulseRadius, 0, Math.PI * 2);
  ctx.fill();
}

// ==================== 8. PNG Gallery & ZIP / CSV Downloads ====================
async function openPngGalleryModal() {
  await rebuildAllPngCharts(false);
  document.getElementById("pngModal").style.display = "flex";
  renderPngGalleryGrid();
}

function filterPngGallery(filter, btn) {
  currentGalleryFilter = filter;
  document.querySelectorAll(".gallery-tabs .tab-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  renderPngGalleryGrid();
}

function renderPngGalleryGrid() {
  const container = document.getElementById("pngGridContainer");
  const allPngs = generatedPngs[selectedExpId] || [];

  const filtered = allPngs.filter(item => {
    if (currentGalleryFilter === "ALL") return true;
    if (["BLOCK_5H", "WINDOW_15H", "FINAL_60H"].includes(currentGalleryFilter)) {
      return item.category === currentGalleryFilter;
    }
    return item.factorKey === currentGalleryFilter;
  });

  document.getElementById("pngModalTitle").textContent =
    `PNG Archive [${selectedExpId || "NONE"}] — Showing ${filtered.length} of ${allPngs.length} Saved PNG Graphs`;

  if (filtered.length === 0) {
    container.innerHTML = `<div style="color:#94a3b8; padding:20px;">No PNG graphs generated yet. Connect your ESP32 via Cloud URL or click <b>DEMO LIVE</b> to test.</div>`;
    return;
  }

  container.innerHTML = filtered.map(item => `
    <div class="png-card">
      <img src="${item.dataUrl}" alt="${item.title}" />
      <div class="png-card-footer">
        <span>${item.title}</span>
        <button class="mini-btn" onclick="downloadSinglePng('${item.id}')">⬇ PNG</button>
      </div>
    </div>
  `).join("");
}

function downloadSinglePng(pngId) {
  const item = (generatedPngs[selectedExpId] || []).find(p => p.id === pngId);
  if (!item) return;
  const a = document.createElement("a");
  a.href = item.dataUrl;
  a.download = item.filename;
  a.click();
}

async function downloadAllPngsZip() {
  await rebuildAllPngCharts(false);
  const list = generatedPngs[selectedExpId] || [];
  if (list.length === 0) {
    alert("No PNG charts available yet because no experiment data is loaded.");
    return;
  }

  if (typeof JSZip !== "undefined") {
    const zip = new JSZip();
    list.forEach(item => {
      const base64Data = item.dataUrl.split(",")[1];
      zip.folder(item.folder).file(item.filename, base64Data, { base64: true });
    });
    const content = await zip.generateAsync({ type: "blob" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(content);
    link.download = `${selectedExpId}_All_PNG_Graphs_${list.length}_Files.zip`;
    link.click();
  } else {
    list.forEach((item, idx) => {
      setTimeout(() => downloadSinglePng(item.id), idx * 250);
    });
  }
}

function exportCsvBackup() {
  const exp = experimentsCache[selectedExpId];
  if (!exp || (exp.blocks.length === 0 && exp.livePoints.length === 0)) {
    alert("No records available yet because ESP32 has not sent any data.");
    return;
  }
  const rows = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  const header = "exp_id,timestamp_utc,elapsed_hours,mode,block_number,avg_mass_g,initial_mass_g,mass_loss_g,mass_loss_pct,avg_temp_c,avg_humidity_pct\n";
  const csvBody = rows.map(r => [
    r.exp_id, r.timestamp_utc, Number(r.elapsed_hours ?? 0).toFixed(2), r.mode, r.block_number,
    Number(r.avg_mass_g ?? r.mass_g ?? 0).toFixed(3), Number(r.initial_mass_g ?? 0).toFixed(3),
    Number(r.mass_loss_g ?? 0).toFixed(3), Number(r.mass_loss_pct ?? 0).toFixed(2),
    Number(r.avg_temp_c ?? r.temp_c ?? 0).toFixed(2), Number(r.avg_humidity_pct ?? r.humidity_pct ?? 0).toFixed(2)
  ].join(",")).join("\n");

  const blob = new Blob([header + csvBody], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${selectedExpId || "GRAPES_SPS"}_Records.csv`;
  link.click();
}

function openConfigModal() {
  document.getElementById("inputFirebaseUrl").value = appConfig.firebaseUrl;
  document.getElementById("inputFirebaseAuth").value = appConfig.firebaseAuth;
  document.getElementById("inputTgToken").value = appConfig.tgToken;
  document.getElementById("configModal").style.display = "flex";
}

function closeModal(id) {
  document.getElementById(id).style.display = "none";
}

function saveCloudConfig() {
  appConfig.firebaseUrl = document.getElementById("inputFirebaseUrl").value.trim();
  appConfig.firebaseAuth = document.getElementById("inputFirebaseAuth").value.trim();
  appConfig.tgToken = document.getElementById("inputTgToken").value.trim();
  localStorage.setItem("grapes_firebase_url", appConfig.firebaseUrl);
  localStorage.setItem("grapes_firebase_auth", appConfig.firebaseAuth);
  localStorage.setItem("grapes_tg_token", appConfig.tgToken);
  closeModal("configModal");
  syncCloudData();
}

// ==================== 9. Boot ====================
setInterval(() => {
  document.getElementById("digitalClock").textContent = new Date().toTimeString().split(" ")[0];
}, 1000);

(async function boot() {
  clearDisconnectedDisplay();
  await initIndexedDB();
  requestAnimationFrame(animateMonitorLoop);
  await syncCloudData();
  setInterval(syncCloudData, 10000);
})();