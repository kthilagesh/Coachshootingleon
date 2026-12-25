/* Range Card · read Megalink (MLRange) result PDFs.
   One PDF can hold many shooters (a relay): each shooter starts on a page with Relay / Lane / name.
   For every series it reads the listed shot values, inner tens (x), series totals and, from the drawn
   target, the position of every hole in mm from the centre (x right, y up).
   Works in the browser and in Node with pdf.js 4.x: readMegalink(pdfjs, Uint8Array) */
(function (root) {
  "use strict";
  const EVENTS = [   // black radius in mm, ring step in mm (radius), 10-ring radius incl. half bullet, for checking hole against value
    {re: /300\s*m/i, key: "300", black: 300, step: 50, tenR: 50},
    {re: /50\s*m/i,  key: "50",  black: 56.2, step: 8,  tenR: 8},
    {re: /10\s*m/i,  key: "10",  black: 15.25, step: 2.5, tenR: 2.75}
  ];
  const POSW = {Kneeling: "K", Prone: "P", Standing: "S"};

  const mul = (m, c) => [m[0]*c[0] + m[1]*c[2], m[0]*c[1] + m[1]*c[3], m[2]*c[0] + m[3]*c[2], m[2]*c[1] + m[3]*c[3], m[4]*c[0] + m[5]*c[2] + c[4], m[4]*c[1] + m[5]*c[3] + c[5]];
  const apply = (m, x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
  function rgb(a){
    if (typeof a === "string") { const h = a.replace("#", ""); return [0, 2, 4].map(i => parseInt(h.slice(i, i+2), 16)); }
    const v = [a[0], a[1], a[2]].map(Number); return v.every(q => q <= 1) && v.some(q => q > 0 && q < 1) ? v.map(q => Math.round(q*255)) : v;
  }
  const near = (c, g, t = 6) => c && Math.abs(c[0]-g) <= t && Math.abs(c[1]-g) <= t && Math.abs(c[2]-g) <= t;

  // every filled circle on a page, in drawing order, in PDF user space (y up)
  async function circlesOf(pg, OPS){
    const ol = await pg.getOperatorList(), out = [];
    let ctm = [1,0,0,1,0,0], fill = [0,0,0], st = [], path = null;
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i], a = ol.argsArray[i];
      if (fn === OPS.save) st.push([ctm, fill]);
      else if (fn === OPS.restore) { const t = st.pop(); if (t) [ctm, fill] = t; }
      else if (fn === OPS.transform) ctm = mul(a, ctm);
      else if (fn === OPS.paintFormXObjectBegin) { st.push([ctm, fill]); if (a && a[0]) ctm = mul(a[0], ctm); }
      else if (fn === OPS.paintFormXObjectEnd) { const t = st.pop(); if (t) [ctm, fill] = t; }
      else if (fn === OPS.setFillRGBColor) fill = rgb(a);
      else if (fn === OPS.setFillGray) { const g = Math.round(Number(a[0]) * (Number(a[0]) <= 1 ? 255 : 1)); fill = [g, g, g]; }
      else if (fn === OPS.constructPath) path = a;
      else if (fn === OPS.fill || fn === OPS.eoFill || fn === OPS.fillStroke || fn === OPS.eoFillStroke) {
        if (path && Array.from(path[0]).includes(OPS.curveTo)) {
          // bounding box of the path's points, in page space (a circle drawn with four curves)
          const co = path[1]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (let k = 0; k + 1 < co.length; k += 2) { const [px, py] = apply(ctm, co[k], co[k+1]); if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
          const w = x1 - x0, h = y1 - y0;
          if (w > 0 && Math.abs(w - h) < Math.max(0.4, w*0.04)) out.push({x: (x0 + x1)/2, y: (y0 + y1)/2, r: w/2, fill});
        }
        path = null;
      } else if (fn === OPS.endPath || fn === OPS.stroke || fn === OPS.closeStroke) path = null;
    }
    return out;
  }

  function textOf(tc){
    return tc.items.filter(i => i.str && i.str.trim()).map(i => ({s: i.str.trim(), x: i.transform[4], y: i.transform[5], h: Math.hypot(i.transform[2], i.transform[3])}));
  }

  // line up drawn holes with listed shots (misses scored 0.0 may have no hole, or a hole off the scoring area)
  function alignHoles(shots, holes, ev){
    const val = hh => 11 - Math.hypot(hh.mx, hh.my)/ev.step;
    let hi = 0;
    for (const sh of shots) {
      if (sh.v > 0) {
        let j = hi, found = -1;
        for (; j < Math.min(holes.length, hi + 4); j++) if (Math.abs(val(holes[j]) - sh.v) <= (ev.key === "300" ? 0.3 : 9)) { found = j; break; }
        if (found >= 0) { sh.x = holes[found].mx; sh.y = holes[found].my; hi = found + 1; }
      } else if (hi < holes.length && val(holes[hi]) < 1) { sh.x = holes[hi].mx; sh.y = holes[hi].my; hi++; }
    }
  }

  async function readMegalink(pdfjs, data){
    const doc = await pdfjs.getDocument({data, isEvalSupported: false}).promise;
    const OPS = pdfjs.OPS, shooters = [];
    let cur = null;
    for (let pn = 1; pn <= doc.numPages; pn++) {
      const pg = await doc.getPage(pn), items = textOf(await pg.getTextContent());
      const foot = items.filter(i => i.h < 9 && i.y < 30);
      const evTxt = (foot.find(i => /ISSF|Rifle|Pistol|\d+\s*m\b/i.test(i.s)) || {}).s || "";
      const ev = EVENTS.find(e => e.re.test(evTxt)) || EVENTS[0];
      const stamp = (foot.find(i => /\d\d:\d\d/.test(i.s)) || {}).s || "";
      const relayL = items.find(i => i.s === "Relay"), laneL = items.find(i => i.s === "Lane");
      if (relayL && laneL) {
        const bigAt = (x0, x1) => items.filter(i => i.h > 16 && i.y < relayL.y && i.y > relayL.y - 40 && i.x >= x0 && i.x < x1).sort((a, b) => a.x - b.x).map(i => i.s).join(" ").trim();
        const lineAt = (dy, x0, x1) => items.filter(i => i.h > 9 && i.h < 16 && Math.abs(i.y - (relayL.y - dy)) < 5 && i.x >= x0 && i.x < x1).sort((a, b) => a.x - b.x).map(i => i.s).join(" ").trim();
        const nameX = laneL.x + 60;
        cur = {relay: bigAt(relayL.x - 5, laneL.x - 5), lane: bigAt(laneL.x - 5, nameX), name: bigAt(nameX, 2000).replace(/\s+/g, " "),
          club: lineAt(41, 0, nameX), unit: lineAt(41, nameX, 450), sex: lineAt(41, 450, 2000),
          date: lineAt(58, 0, nameX), comp: lineAt(58, nameX, 370), org: lineAt(58, 370, 2000),
          event: evTxt.replace(/^MLRange\s*/i, ""), ev: ev.key, time: (stamp.match(/\d\d:\d\d/) || [""])[0], stamp, pages: [], series: []};
        shooters.push(cur);
      }
      if (!cur) continue;
      cur.pages.push(pn);
      // series panels: title at the panel's top-left corner
      const titles = items.filter(i => i.s === "Sight" || /^\d+\s+(Kneeling|Prone|Standing)$/.test(i.s) || /^\d+-Shots$/i.test(i.s));   // "20-Shots": practice programme without position names
      const rows = [...new Set(titles.map(t => Math.round(t.y)))].sort((a, b) => b - a);
      const circles = await circlesOf(pg, OPS);
      const discs = circles.map((c, k) => ({...c, k})).filter(c => near(c.fill, 191, 8));
      const order = titles.slice().sort((a, b) => b.y - a.y || a.x - b.x);
      for (const t of order) {
        const nextRow = rows.find(r => r < Math.round(t.y) - 5), x0 = t.x - 8, x1 = x0 + 276, yTop = t.y + 14, yBot = nextRow !== undefined ? nextRow + 14 : 0;
        const inCell = i => i.x >= x0 && i.x < x1 && i.y <= yTop && i.y > yBot;
        const cell = items.filter(inCell);
        const shots = [];
        for (const n of cell.filter(i => /^\d+:$/.test(i.s))) {
          const v = cell.filter(i => Math.abs(i.y - n.y) < 3 && i.x > n.x && i.x < n.x + 60 && /^\d+\.\d/.test(i.s)).sort((a, b) => a.x - b.x)[0];
          if (v) { const m = v.s.match(/^(\d+\.\d)(x?)/); shots.push({n: parseInt(n.s), v: parseFloat(m[1]), X: m[2] === "x" ? 1 : 0}); }
        }
        shots.sort((a, b) => a.n - b.n);
        const ser = cell.find(i => i.s === "Series");
        let total = null, xs = null, run = null, rxs = null;
        if (ser) {
          const tv = cell.filter(i => Math.abs(i.y - ser.y) < 3 && i.x > ser.x).sort((a, b) => a.x - b.x)[0];
          const tm = tv && tv.s.match(/^(\d+)\s*\(\s*(\d+)x\)/); if (tm) { total = +tm[1]; xs = +tm[2]; }
          const rv = cell.filter(i => i.y < ser.y - 5 && i.y > ser.y - 30 && /^\d+\s*\(/.test(i.s))[0];
          const rm = rv && rv.s.match(/^(\d+)\s*\(\s*(\d+)x\)/); if (rm) { run = +rm[1]; rxs = +rm[2]; }
        }
        // the target of this panel: its black disc lies in the left part of the cell
        const d = discs.filter(c => c.x >= x0 && c.x < x0 + 190 && c.y <= yTop && c.y > yBot)[0];
        if (d) {
          const nd = discs.find(c => c.k > d.k), s = ev.black / d.r;
          const holes = circles.slice(d.k + 1, nd ? nd.k : circles.length).filter(c => near(c.fill, 127, 8)).map(c => ({mx: Math.round((c.x - d.x)*s*10)/10, my: Math.round((c.y - d.y)*s*10)/10}));
          alignHoles(shots, holes, ev);
        }
        const pm = t.s.match(/(Kneeling|Prone|Standing)/);
        cur.series.push({sighter: t.s === "Sight", p: pm ? POSW[pm[1]] : null, title: t.s, shots, total, xs, run, rxs, page: pn});
      }
    }
    // "N-Shots" panels carry no position: shot numbers start again at 1 for each position; three positions in a 3-position event = Kneeling, Prone, Standing
    for (const sh of shooters) {
      const m = sh.series.filter(z => !z.sighter);
      if (!m.length || m.some(z => z.p) || !m.every(z => /-Shots$/i.test(z.title))) continue;
      const groups = []; let last = Infinity;
      for (const z of m) { const first = z.shots.length ? z.shots[0].n : null; if (first !== null && first <= last) groups.push([]); (groups[groups.length - 1] || (groups.push([]), groups[0])).push(z); if (z.shots.length) last = z.shots[z.shots.length - 1].n; }
      if (groups.length === 3) groups.forEach((g, gi) => g.forEach(z => z.p = ["K", "P", "S"][gi]));
    }
    // tidy: position for sighter blocks = the match position that follows them
    for (const sh of shooters) {
      let next = null;
      for (let i = sh.series.length - 1; i >= 0; i--) { const z = sh.series[i]; if (z.p) next = z.p; else z.p = next; }
      const m = sh.series.filter(z => !z.sighter);
      sh.total = m.length ? m[m.length-1].run ?? m.reduce((a, z) => a + (z.total || 0), 0) : 0;
      sh.xs = m.length ? m[m.length-1].rxs ?? 0 : 0;
      sh.shots = m.reduce((a, z) => a + z.shots.length, 0);
      sh.placed = sh.series.reduce((a, z) => a + z.shots.filter(q => q.x !== undefined).length, 0);
      sh.allShots = sh.series.reduce((a, z) => a + z.shots.length, 0);
      sh.pos = {}; for (const z of m) sh.pos[z.p] = (sh.pos[z.p] || 0) + (z.total || 0);
    }
    return {pages: doc.numPages, shooters};
  }
  root.readMegalink = readMegalink;
  if (typeof module !== "undefined") module.exports = {readMegalink};
})(typeof window !== "undefined" ? window : globalThis);
