// Windmill Photo Trainer (Procedural 2D) using p5.js
// No images, no 3D models. Everything is drawn and "camera effects" are simulated.

let ui = {};
let livePreview = false;

let sceneW = 960;
let sceneH = 600;

// We render the "photo" into this buffer, then optionally post-process it.
let photoBuffer;      // p5.Graphics
let blurBufferNear;   // p5.Graphics (strong blur)
let blurBufferMid;    // p5.Graphics (medium blur)

// "Frozen" output shown to user (after clicking Take photo), unless live preview enabled.
let frozenFrame = null;

function setup() {
  const cnv = createCanvas(sceneW, sceneH);
  cnv.parent("canvasHost");

  photoBuffer = createGraphics(sceneW, sceneH);
  blurBufferNear = createGraphics(sceneW, sceneH);
  blurBufferMid = createGraphics(sceneW, sceneH);

  wireUI();
  updateUILabels();

  // Start with one render
  frozenFrame = renderPhoto();
}

function draw() {
  background(10);

  livePreview = ui.live.checked();

  if (livePreview) {
    const frame = renderPhoto();
    image(frame, 0, 0);
  } else if (frozenFrame) {
    image(frozenFrame, 0, 0);
  } else {
    // fallback
    image(renderPhoto(), 0, 0);
  }
}

function wireUI() {
  ui.iso = select("#iso");
  ui.shutter = select("#shutter");
  ui.f = select("#f");
  ui.focus = select("#focus");
  ui.rpm = select("#rpm");
  ui.live = select("#live");

  ui.isoVal = select("#isoVal");
  ui.shutterVal = select("#shutterVal");
  ui.fVal = select("#fVal");
  ui.focusVal = select("#focusVal");
  ui.rpmVal = select("#rpmVal");

  ui.debugBox = select("#debugBox");
  select("#takeBtn").mousePressed(() => {
    frozenFrame = renderPhoto();
  });

  const inputs = [ui.iso, ui.shutter, ui.f, ui.focus, ui.rpm, ui.live];
  for (const inp of inputs) {
    inp.input(() => {
      updateUILabels();
      if (ui.live.checked()) {
        // live draw will update anyway
      }
    });
  }
}

function updateUILabels() {
  const iso = Number(ui.iso.value());
  const shutter = Number(ui.shutter.value());
  const f = Number(ui.f.value());
  const focus = Number(ui.focus.value());
  const rpm = Number(ui.rpm.value());

  ui.isoVal.html(String(iso));
  ui.shutterVal.html(shutter < 0.01 ? `1/${Math.round(1 / shutter)}` : shutter.toFixed(3));
  ui.fVal.html(f.toFixed(1));
  ui.focusVal.html(focus.toFixed(2));
  ui.rpmVal.html(String(rpm));
}

function renderPhoto() {
  const iso = Number(ui.iso.value());
  const shutter = Number(ui.shutter.value()); // seconds
  const f = Number(ui.f.value());
  const focus = Number(ui.focus.value());     // 0 far -> 1 near
  const rpm = Number(ui.rpm.value());

  // --- 1) Draw clean scene into photoBuffer (no camera effects yet)
  drawScene(photoBuffer, { rpm, shutter });

  // --- 2) Exposure simulation (simple but consistent)
  // Rough relative exposure ~ ISO * shutter / f^2
  // We'll normalize around a "baseline" (ISO 200, 1/250, f/2.8).
  const base = (200 * (1 / 250)) / (2.8 * 2.8);
  const cur = (iso * shutter) / (f * f);
  const exposureMult = constrain(cur / base, 0.25, 4.0);

  // --- 3) Build blurred versions (used for DOF)
  // Stronger blur for wide aperture (small f)
  // DOF width grows as f increases.
  const blurNearPx = constrain((8 / f) * 10, 0, 18); // strong blur for background/foreground out-of-focus
  const blurMidPx = constrain((8 / f) * 5, 0, 10);   // medium blur

  blurBufferNear.clear();
  blurBufferNear.drawingContext.filter = `blur(${blurNearPx}px)`;
  blurBufferNear.image(photoBuffer, 0, 0);
  blurBufferNear.drawingContext.filter = "none";

  blurBufferMid.clear();
  blurBufferMid.drawingContext.filter = `blur(${blurMidPx}px)`;
  blurBufferMid.image(photoBuffer, 0, 0);
  blurBufferMid.drawingContext.filter = "none";

  // --- 4) Composite with "depth-aware" DOF
  // We'll composite per-layer (not per-pixel) since our scene is procedural.
  // Each object has a depth value (0 far, 1 near). Focus is a depth value.
  //
  // DOF tolerance: wide aperture -> very small tolerance, narrow aperture -> bigger tolerance.
  const dofTolerance = constrain(0.04 + (f / 16) * 0.25, 0.04, 0.30);

  // We'll redraw scene into final buffer using sharp/mid/near blur based on each object's depth distance.
  const final = createGraphics(sceneW, sceneH);
  final.clear();

  // Apply exposure by tinting during drawing (approx)
  // We'll draw three passes: far objects first, then windmill, then near foreground (if any).
  // Each object decides whether it uses sharp, mid, or strong blur based on focus.
  const layers = getSceneLayers(); // objects with depth + draw function

  for (const obj of layers) {
    const dist = Math.abs(obj.depth - focus);

    let source;
    if (dist <= dofTolerance) source = photoBuffer;           // sharp
    else if (dist <= dofTolerance * 2.2) source = blurBufferMid;
    else source = blurBufferNear;

    // Draw only the object's region by redrawing object mask into final.
    // Simpler: we re-render object directly with blur style (fake) by choosing which source and then clipping.
    // We'll use p5's "mask" approach via an offscreen buffer.
    const maskG = createGraphics(sceneW, sceneH);
    maskG.clear();
    obj.drawMask(maskG); // white where object is

    const cut = createGraphics(sceneW, sceneH);
    cut.clear();
    cut.image(source, 0, 0);
    cut.mask(maskG);

    final.image(cut, 0, 0);
  }

  // --- 5) Apply exposure multiplier (post)
  final.loadPixels();
  for (let i = 0; i < final.pixels.length; i += 4) {
    final.pixels[i] = constrain(final.pixels[i] * exposureMult, 0, 255);
    final.pixels[i + 1] = constrain(final.pixels[i + 1] * exposureMult, 0, 255);
    final.pixels[i + 2] = constrain(final.pixels[i + 2] * exposureMult, 0, 255);
  }
  final.updatePixels();

  // --- 6) ISO noise (grain) - stronger at higher ISO
  const isoNorm = constrain((iso - 100) / (6400 - 100), 0, 1);
  const grain = 2 + isoNorm * 18;

  final.loadPixels();
  for (let i = 0; i < final.pixels.length; i += 4) {
    const n = (Math.random() - 0.5) * grain;

    final.pixels[i] = constrain(final.pixels[i] + n, 0, 255);
    final.pixels[i + 1] = constrain(final.pixels[i + 1] + n, 0, 255);
    final.pixels[i + 2] = constrain(final.pixels[i + 2] + n, 0, 255);
  }
  final.updatePixels();

  // --- Debug info
  ui.debugBox.html(
    [
      `exposureMult: ${exposureMult.toFixed(2)}`,
      `blurNearPx:   ${blurNearPx.toFixed(1)} px`,
      `blurMidPx:    ${blurMidPx.toFixed(1)} px`,
      `dofTolerance: ${dofTolerance.toFixed(3)} depth`,
      `isoNorm:      ${isoNorm.toFixed(2)}`,
    ].join("\n")
  );

  // Return as p5.Image
  return final.get();
}

// ------------------ Scene definition ------------------

function drawScene(g, { rpm, shutter }) {
  g.push();
  g.clear();

  // Background wall gradient
  drawWall(g);

  // Table
  drawTable(g);

  // Background toys at different depths
  drawToyPyramid(g, 700, 230, 0.15);
  drawToySphere(g, 560, 245, 0.20);
  drawToyCube(g, 820, 270, 0.28);

  // Windmill base + stick (sharp)
  drawWindmillStand(g, 240, 360);

  // Windmill blades with motion blur simulation
  drawWindmillBlades(g, 240, 275, { rpm, shutter });

  // Small foreground object (optional) for more DOF feel (near)
  drawForegroundEraser(g, 120, 520);

  g.pop();
}

function drawWall(g) {
  g.push();
  for (let y = 0; y < sceneH; y++) {
    const t = y / sceneH;
    const c = lerpColor(color(30, 36, 50), color(18, 20, 28), t);
    g.stroke(c);
    g.line(0, y, sceneW, y);
  }
  g.pop();
}

function drawTable(g) {
  g.push();
  g.noStroke();
  g.fill(80, 60, 45);
  g.rect(0, 340, sceneW, 260);

  // simple "wood grain"
  g.stroke(95, 72, 54, 70);
  for (let i = 0; i < 70; i++) {
    const y = 360 + i * 3;
    g.line(0, y + sin(i * 0.6) * 2, sceneW, y + sin(i * 0.6) * 2);
  }
  g.pop();
}

function drawToyCube(g, x, y, s) {
  g.push();
  g.translate(x, y);
  g.noStroke();
  g.fill(190, 80, 80);
  g.rect(-40 * s, -40 * s, 80 * s, 80 * s);
  g.fill(220, 110, 110);
  g.rect(-40 * s, -40 * s, 80 * s, 20 * s);
  g.fill(150, 60, 60);
  g.rect(-40 * s, 40 * s - 18 * s, 80 * s, 18 * s);
  g.pop();
}

function drawToySphere(g, x, y, r) {
  g.push();
  g.translate(x, y);
  g.noStroke();
  const rr = 120 * r;
  // fake highlight
  g.fill(80, 150, 220);
  g.circle(0, 0, rr);
  g.fill(120, 190, 255, 140);
  g.circle(-rr * 0.18, -rr * 0.18, rr * 0.55);
  g.pop();
}

function drawToyPyramid(g, x, y, s) {
  g.push();
  g.translate(x, y);
  g.noStroke();
  g.fill(220, 200, 90);
  g.triangle(0, -80 * s, -70 * s, 60 * s, 70 * s, 60 * s);
  g.fill(200, 175, 70);
  g.triangle(0, -80 * s, 0, 60 * s, 70 * s, 60 * s);
  g.pop();
}

function drawWindmillStand(g, x, yBase) {
  g.push();
  g.noStroke();

  // base block
  g.fill(120, 120, 130);
  g.rect(x - 55, yBase + 110, 110, 35, 10);

  // stick
  g.fill(150, 150, 160);
  g.rect(x - 8, yBase - 20, 16, 140, 8);

  // hub
  g.fill(190, 190, 200);
  g.circle(x, yBase - 45, 18);

  g.pop();
}

function drawWindmillBlades(g, x, yHub, { rpm, shutter }) {
  g.push();
  g.translate(x, yHub);

  // Blade colors (max 3): red, blue, yellow
  const colA = color(220, 70, 70);
  const colB = color(70, 140, 220);
  const colC = color(230, 205, 80);

  // Motion blur: draw multiple blade angles across exposure time
  // angle sweep = omega * shutter, where omega = rpm * 2pi / 60
  const omega = (rpm * TWO_PI) / 60;
  const sweep = omega * shutter; // radians blurred during exposure

  // Determine samples: more sweep => more samples
  const samples = constrain(Math.floor(10 + sweep * 20), 10, 80);

  // Use low alpha per sample to accumulate blur
  const alphaPer = constrain(255 / samples, 3, 18);

  // Base angle changes over time to make live preview dynamic
  const t = millis() / 1000;
  const baseAngle = omega * t;

  for (let i = 0; i < samples; i++) {
    const a = baseAngle + map(i, 0, samples - 1, -sweep / 2, sweep / 2);

    // each sample slightly transparent
    drawBladeSet(g, a, colA, colB, colC, alphaPer);
  }

  // hub on top
  g.noStroke();
  g.fill(235);
  g.circle(0, 0, 14);

  g.pop();
}

function drawBladeSet(g, angle, colA, colB, colC, alphaPer) {
  g.push();
  g.rotate(angle);

  // blade shape
  const bladeW = 18;
  const bladeL = 88;

  // 4 blades at 90 deg
  for (let k = 0; k < 4; k++) {
    g.push();
    g.rotate(k * HALF_PI);

    const c = k % 3 === 0 ? colA : k % 3 === 1 ? colB : colC;
    g.noStroke();
    g.fill(red(c), green(c), blue(c), alphaPer);

    // blade polygon (paper look)
    g.beginShape();
    g.vertex(0, 0);
    g.vertex(bladeW, 10);
    g.vertex(bladeW - 4, bladeL);
    g.vertex(0, bladeL - 8);
    g.endShape(CLOSE);

    // small fold line
    g.stroke(255, 255, 255, alphaPer * 0.55);
    g.line(2, 8, bladeW - 3, bladeL - 6);

    g.pop();
  }

  g.pop();
}

function drawForegroundEraser(g, x, y) {
  g.push();
  g.noStroke();
  g.fill(210, 120, 160);
  g.rect(x, y, 140, 45, 10);
  g.fill(230, 150, 185);
  g.rect(x, y, 140, 12, 10);
  g.pop();
}

// ------------------ DOF layer system ------------------

function getSceneLayers() {
  // Each layer provides:
  // - depth: 0..1 (0 far, 1 near)
  // - drawMask(g): draws a white silhouette where the object exists
  //
  // Order matters: far first.

  return [
    // Wall (far)
    {
      name: "wall",
      depth: 0.05,
      drawMask: (g) => {
        g.push();
        g.noStroke();
        g.fill(255);
        g.rect(0, 0, sceneW, 340);
        g.pop();
      },
    },

    // Background toys (mid-far)
    {
      name: "pyramid",
      depth: 0.18,
      drawMask: (g) => {
        g.push();
        g.translate(700, 230);
        g.noStroke();
        g.fill(255);
        const s = 0.15;
        g.triangle(0, -80 * s, -70 * s, 60 * s, 70 * s, 60 * s);
        g.pop();
      },
    },
    {
      name: "sphere",
      depth: 0.22,
      drawMask: (g) => {
        g.push();
        g.translate(560, 245);
        g.noStroke();
        g.fill(255);
        const r = 0.20;
        g.circle(0, 0, 120 * r);
        g.pop();
      },
    },
    {
      name: "cube",
      depth: 0.26,
      drawMask: (g) => {
        g.push();
        g.translate(820, 270);
        g.noStroke();
        g.fill(255);
        const s = 0.28;
        g.rect(-40 * s, -40 * s, 80 * s, 80 * s);
        g.pop();
      },
    },

    // Table plane (mid)
    {
      name: "table",
      depth: 0.40,
      drawMask: (g) => {
        g.push();
        g.noStroke();
        g.fill(255);
        g.rect(0, 340, sceneW, 260);
        g.pop();
      },
    },

    // Windmill stand (near)
    {
      name: "windmill_stand",
      depth: 0.75,
      drawMask: (g) => {
        g.push();
        g.noStroke();
        g.fill(255);

        const x = 240, yBase = 360;
        g.rect(x - 55, yBase + 110, 110, 35, 10);
        g.rect(x - 8, yBase - 20, 16, 140, 8);
        g.circle(x, yBase - 45, 18);

        g.pop();
      },
    },

    // Windmill blades (very near)
    {
      name: "windmill_blades",
      depth: 0.82,
      drawMask: (g) => {
        g.push();
        g.translate(240, 275);
        g.noStroke();
        g.fill(255);

        // approximate a circular area for blades
        g.circle(0, 0, 210);
        g.pop();
      },
    },

    // Foreground eraser (closest)
    {
      name: "eraser",
      depth: 0.95,
      drawMask: (g) => {
        g.push();
        g.noStroke();
        g.fill(255);
        g.rect(120, 520, 140, 45, 10);
        g.pop();
      },
    },
  ];
}
