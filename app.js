"use strict";

const CELL_WIDTH = 5;
const PITCH = CELL_WIDTH + 1;
const CELL_HEIGHT = 7;
const ROW_PITCH = CELL_HEIGHT + 1;
const LAYOUTS = {
  "16x1": { cells: 16, rows: 1 },
  "24x1": { cells: 24, rows: 1 },
  "24x2": { cells: 24, rows: 2 },
};
const DEFAULT_LAYOUT = "16x1";
const MAX_WIDTH = 24 * PITCH - 1;
const MAX_HEIGHT = lcdHeight(2);
const FRAME_LIMIT = 10;
const FRAME_INTERVAL = 300;
const UPDATE_INTERVAL = 60_000;
const EDIT_CELLS = 4;
const EDIT_WIDTH = EDIT_CELLS * PITCH - 1;
const STORAGE_KEY = "pokecom-lcd-workshop-v1";
const PROJECT_VERSION = 4;
const DIRECTIONS = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};
const ARROW_KEYS = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const preview = document.querySelector("#preview-lcd");
const previewState = document.querySelector("#preview-state");
const layoutSelect = document.querySelector("#lcd-layout");
const workspace = document.querySelector("#workspace");
const editor = document.querySelector("#editor-grid");
const editorScale = document.querySelector("#editor-scale");
const editorLineControl = document.querySelector("#editor-line-control");
const editorLine = document.querySelector("#editor-line");
const columnValues = document.querySelector("#column-values");
const copyFields = ["#copy-amp", "#copy-hex", "#copy-decimal"].map(id => document.querySelector(id));
const rangeLabel = document.querySelector("#range-label");
const prevButton = document.querySelector("#range-prev");
const nextButton = document.querySelector("#range-next");
const undoButton = document.querySelector("#undo");
const spriteSelect = document.querySelector("#sprite-select");
const spriteVisible = document.querySelector("#sprite-visible");
const removeButton = document.querySelector("#remove");
const saveStatus = document.querySelector("#save-status");
const moveHint = document.querySelector("#move-hint");
const includeGaps = document.querySelector("#include-gaps");
const modeInputs = [...document.querySelectorAll('input[name="move-mode"]')];
const recordButton = document.querySelector("#record-frame");
const playButton = document.querySelector("#play-frames");
const stopButton = document.querySelector("#stop-frames");
const loopCheckbox = document.querySelector("#loop-frames");
const frameCount = document.querySelector("#frame-count");
const frameStrip = document.querySelector("#frame-strip");
const frameList = document.querySelector("#frame-list");
const removeFrameButton = document.querySelector("#remove-frame");
const clearFramesButton = document.querySelector("#clear-frames");

const previewCells = [];
const previewNumbers = [];
const previewPixels = [];
const editorLabels = [];
const editorPixels = [];
const columnValueLabels = [];
const undoStack = [];
let gesture = null;
let repeatTimer = null;
let editorCursor = 0;
let previewLayout;
let activeFrame = null;
let playbackTimer = null;
let frameDrag = null;
let suppressFrameClick = false;

function pattern(rows) {
  return rows.flatMap((row, y) => Array.from(row).flatMap((dot, x) => dot === "#" ? [[x, y]] : []));
}

function initialProject() {
  return {
    version: PROJECT_VERSION,
    sprites: [
      { id: 1, name: "プレイヤー", visible: true, x: 6, y: 1, dots: pattern([
        ".###.",
        ".#.#.",
        "#.###",
        ".###.",
        ".#.#.",
      ]) },
      { id: 2, name: "障害物", visible: true, x: 72, y: 3, dots: pattern([
        "..#..",
        ".###.",
        "#####",
        "#####",
      ]) },
    ],
    selectedId: 1,
    nextId: 3,
    start: 0,
    row: 0,
    layout: DEFAULT_LAYOUT,
    mode: "step",
    includeGaps: false,
    frames: [],
    loop: true,
  };
}

function integerIn(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function lcdHeight(rows) {
  return (rows - 1) * ROW_PITCH + CELL_HEIGHT;
}

function compactCoordinate(coordinate, pitch) {
  return coordinate - Math.floor(coordinate / pitch);
}

function validFrame(frame) {
  if (!frame || !Object.hasOwn(LAYOUTS, frame.layout) || !Array.isArray(frame.dots)) return false;
  const { cells, rows } = LAYOUTS[frame.layout];
  return frame.dots.every(index => integerIn(index, 0, MAX_WIDTH * lcdHeight(rows) - 1)
    && index % MAX_WIDTH < cells * PITCH - 1 && index % MAX_WIDTH % PITCH !== CELL_WIDTH
    && Math.floor(index / MAX_WIDTH) % ROW_PITCH !== CELL_HEIGHT);
}

function validProject(data) {
  if (!data || data.version !== PROJECT_VERSION || !Array.isArray(data.sprites) || data.sprites.length === 0) return false;
  if (!Object.hasOwn(LAYOUTS, data.layout)) return false;
  const { cells, rows } = LAYOUTS[data.layout];
  const ids = new Set();
  for (const sprite of data.sprites) {
    if (!sprite || !integerIn(sprite.id, 1, Number.MAX_SAFE_INTEGER - 1) || ids.has(sprite.id)
      || typeof sprite.name !== "string" || typeof sprite.visible !== "boolean"
      || !integerIn(sprite.x, 0, MAX_WIDTH - 1)
      || !integerIn(sprite.y, 0, MAX_HEIGHT - 1) || !Array.isArray(sprite.dots)
      || !sprite.dots.every(dot => Array.isArray(dot) && dot.length === 2
        && integerIn(dot[0], 0, Number.MAX_SAFE_INTEGER - MAX_WIDTH)
        && integerIn(dot[1], 0, Number.MAX_SAFE_INTEGER - MAX_HEIGHT))) return false;
    ids.add(sprite.id);
  }
  return ids.has(data.selectedId)
    && integerIn(data.nextId, 1, Number.MAX_SAFE_INTEGER)
    && [...ids].every(id => id < data.nextId)
    && integerIn(data.start, 0, cells - EDIT_CELLS)
    && integerIn(data.row, 0, rows - 1)
    && Array.isArray(data.frames) && data.frames.length <= FRAME_LIMIT
    && data.frames.every(validFrame) && typeof data.loop === "boolean"
    && (data.mode === "step" || data.mode === "hold")
    && typeof data.includeGaps === "boolean";
}

function migrateRows(data) {
  if (!Object.hasOwn(data, "layout")) {
    data.layout = DEFAULT_LAYOUT;
    data.row = 0;
    data.loop = true;
    data.frames = [];
    data.sprites = data.sprites.map(sprite => ({ ...sprite, visible: true }));
  }

  // Older saves stored the LCD rows back to back. Preserve each dot's visible line and position.
  for (const sprite of data.sprites) {
    const oldY = sprite.y;
    const newY = oldY < CELL_HEIGHT ? oldY : oldY + 1;
    sprite.dots = sprite.dots.map(([x, y]) => {
      const absoluteY = oldY + y;
      const migratedY = absoluteY < CELL_HEIGHT ? absoluteY : absoluteY + 1;
      return [x, migratedY - newY];
    });
    sprite.y = newY;
  }
  for (const frame of data.frames) {
    frame.dots = frame.dots.map(index => index < CELL_HEIGHT * MAX_WIDTH ? index : index + MAX_WIDTH);
  }
}

function expandCoordinate(coordinate, pitch) {
  return coordinate + Math.floor(coordinate / (pitch - 1));
}

function migrateProject(data) {
  if (!data || !Array.isArray(data.sprites)) return data;
  if (!Object.hasOwn(data, "version")) migrateRows(data);
  else if (data.version !== 2 && data.version !== 3) return data;

  if (!Object.hasOwn(data, "includeGaps")) data.includeGaps = false;
  // Version 3 projected offsets through the current mode. Save that visible
  // placement explicitly so changing modes later cannot shift a dot.
  if (data.version === 3 && !data.includeGaps) {
    for (const sprite of data.sprites) {
      const originX = compactCoordinate(sprite.x, PITCH);
      const originY = compactCoordinate(sprite.y, ROW_PITCH);
      const x = expandCoordinate(originX, PITCH);
      const y = expandCoordinate(originY, ROW_PITCH);
      sprite.dots = sprite.dots.map(([dx, dy]) => [
        expandCoordinate(originX + dx, PITCH) - x,
        expandCoordinate(originY + dy, ROW_PITCH) - y,
      ]);
      sprite.x = x;
      sprite.y = y;
    }
  }
  data.version = PROJECT_VERSION;
  return data;
}

function loadProject() {
  try {
    const stored = migrateProject(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    if (validProject(stored)) return stored;
  } catch {
    // The editor remains usable when browser storage is unavailable.
  }
  return initialProject();
}

let project = loadProject();

function save() {
  let message = "自動保存済み";
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    saveStatus.removeAttribute("data-error");
  } catch {
    message = "自動保存できません";
    saveStatus.setAttribute("data-error", "");
  }
  if (saveStatus.textContent !== message) saveStatus.textContent = message;
}

function watchForUpdates() {
  const current = document.querySelector('meta[name="pokesketch-version"]')?.content;
  if (!current) return;

  const notice = document.querySelector("#update-notice");
  let checking = false;
  async function checkVersion() {
    if (document.hidden || checking || !notice.hidden) return;
    checking = true;
    try {
      const response = await fetch("version.json", { cache: "no-store", credentials: "omit" });
      if (!response.ok) return;
      const { version } = await response.json();
      if (typeof version === "string" && /^[a-f0-9]{16}$/.test(version) && version !== current) {
        notice.hidden = false;
      }
    } catch {
      // Try again on the next check if the site cannot be reached.
    } finally {
      checking = false;
    }
  }

  document.querySelector("#reload-app").addEventListener("click", () => {
    if (saveStatus.hasAttribute("data-error")
      && !window.confirm("作業データを保存できていません。ページを更新しますか？")) return;
    stopMove();
    window.location.reload();
  });
  window.setInterval(checkVersion, UPDATE_INTERVAL);
  document.addEventListener("visibilitychange", checkVersion);
  window.addEventListener("focus", checkVersion);
  checkVersion();
}

function selectedSprite() {
  return project.sprites.find(sprite => sprite.id === project.selectedId);
}

function cellNumber(index) {
  return String(index).padStart(2, "0");
}

function cellRange(start) {
  return cellNumber(start) + "〜" + cellNumber(start + EDIT_CELLS - 1);
}

function buildPreview(layout) {
  const { cells, rows } = LAYOUTS[layout];
  previewLayout = layout;
  preview.replaceChildren();
  preview.style.setProperty("--preview-gaps", cells - 1);
  preview.style.setProperty("--preview-dots", cells * PITCH - 1);
  preview.toggleAttribute("data-two-rows", rows === 2);
  previewCells.length = 0;
  previewNumbers.length = 0;
  previewPixels.length = 0;
  for (let row = 0; row < rows; row++) {
    const line = document.createElement("div");
    line.className = "preview-row";
    const grid = document.createElement("div");
    grid.className = "preview-grid";
    const scale = document.createElement("div");
    scale.className = "preview-scale";
    scale.setAttribute("aria-hidden", "true");
    if (rows === 2 && row === 0) line.append(scale, grid);
    else line.append(grid, scale);
    preview.append(line);

    for (let cell = 0; cell < cells; cell++) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preview-cell";
      button.style.setProperty("--column", cell * 2 + 1);
      const start = Math.min(cell, cells - EDIT_CELLS);
      button.setAttribute("aria-label", (row + 1) + "行目、桁番号" + cellRange(start) + "を拡大");
      button.addEventListener("click", () => setRange(cell, row));
      previewCells.push(button);
      grid.append(button);

      const number = document.createElement("span");
      number.className = "preview-number";
      number.style.setProperty("--column", cell * 2 + 1);
      number.textContent = cellNumber(cell);
      previewNumbers.push(number);
      scale.append(number);

      for (let y = 0; y < CELL_HEIGHT; y++) {
        for (let x = 0; x < CELL_WIDTH; x++) {
          const pixel = document.createElement("span");
          pixel.className = "preview-pixel";
          pixel.setAttribute("aria-hidden", "true");
          previewPixels[(row * ROW_PITCH + y) * MAX_WIDTH + cell * PITCH + x] = pixel;
          button.append(pixel);
        }
      }
    }
  }
}

function buildEditor() {
  for (let cell = 0; cell < EDIT_CELLS; cell++) {
    const label = document.createElement("span");
    label.style.setProperty("--label-column", cell * PITCH + 1);
    editorLabels.push(label);
    editorScale.append(label);
  }

  for (let x = 0; x < EDIT_WIDTH; x++) {
    if (x % PITCH === CELL_WIDTH) continue;
    const label = document.createElement("span");
    label.style.gridColumn = x + 1;
    columnValueLabels[x] = label;
    columnValues.append(label);
  }

  for (let y = 0; y < CELL_HEIGHT; y++) {
    for (let x = 0; x < EDIT_WIDTH; x++) {
      if (x % PITCH === CELL_WIDTH) {
        const gap = document.createElement("span");
        gap.className = "edit-gap";
        gap.setAttribute("aria-hidden", "true");
        editor.append(gap);
        continue;
      }
      const index = y * EDIT_WIDTH + x;
      const pixel = document.createElement("button");
      pixel.type = "button";
      pixel.className = "pixel";
      pixel.addEventListener("focus", () => setEditorCursor(index));
      pixel.addEventListener("click", () => toggleDot(project.start * PITCH + x, project.row * ROW_PITCH + y));
      editorPixels[index] = pixel;
      editor.append(pixel);
    }
  }
}

function sceneDots() {
  const occupancy = new Uint8Array(MAX_WIDTH * MAX_HEIGHT);
  for (const sprite of project.sprites) {
    const flag = sprite.id === project.selectedId ? 1 : 2;
    if (!sprite.visible && flag === 2) continue;
    for (const [dx, dy] of sprite.dots) {
      const x = sprite.x + dx;
      const y = sprite.y + dy;
      if (x < MAX_WIDTH && y < MAX_HEIGHT) occupancy[y * MAX_WIDTH + x] |= flag;
    }
  }
  return occupancy;
}

function renderPreview(occupancy) {
  const frame = project.frames[activeFrame];
  const layout = frame ? frame.layout : project.layout;
  if (layout !== previewLayout) buildPreview(layout);
  const recordedDots = frame && new Set(frame.dots);
  if (!frame && !occupancy) occupancy = sceneDots();
  const mask = selectedSprite().visible ? 3 : 2;
  previewPixels.forEach((pixel, index) => {
    const on = frame ? recordedDots.has(index) : Boolean(occupancy[index] & mask);
    pixel.toggleAttribute("data-on", on);
  });
  const end = project.start + EDIT_CELLS - 1;
  const { cells } = LAYOUTS[layout];
  previewCells.forEach((cell, index) => {
    const column = index % cells;
    const onEditorRow = !frame && Math.floor(index / cells) === project.row;
    const inRange = onEditorRow && column >= project.start && column <= end;
    cell.toggleAttribute("data-window", inRange);
    cell.toggleAttribute("data-window-start", inRange && column === project.start);
    cell.toggleAttribute("data-window-end", inRange && column === end);
    cell.setAttribute("aria-pressed", inRange && column === project.start);
    cell.disabled = Boolean(frame);
    previewNumbers[index].toggleAttribute("data-window", inRange);
  });
  layoutSelect.value = layout;
  layoutSelect.disabled = Boolean(frame);
}

function render() {
  const occupancy = sceneDots();
  renderPreview(occupancy);
  renderFrameControls();
  const { cells, rows } = LAYOUTS[project.layout];
  rangeLabel.value = cellRange(project.start);
  prevButton.disabled = project.start === 0;
  nextButton.disabled = project.start === cells - EDIT_CELLS;
  editorLineControl.hidden = rows === 1;
  editorLine.value = project.row;
  editorLabels.forEach((label, index) => { label.textContent = cellNumber(project.start + index); });

  const columnMasks = new Uint8Array(EDIT_WIDTH);
  editorPixels.forEach((pixel, index) => {
    const x = index % EDIT_WIDTH;
    const y = Math.floor(index / EDIT_WIDTH);
    const flag = occupancy[(project.row * ROW_PITCH + y) * MAX_WIDTH + project.start * PITCH + x];
    if (flag & 1) columnMasks[x] |= 1 << y;
    pixel.setAttribute("aria-pressed", Boolean(flag & 1));
    pixel.toggleAttribute("data-other", Boolean(flag & 2));
    const cell = project.start + Math.floor(x / PITCH);
    pixel.setAttribute("aria-label", "桁番号" + cellNumber(cell) + "、列" + (x % PITCH + 1) + "、行" + (y + 1));
    pixel.tabIndex = index === editorCursor ? 0 : -1;
  });
  const hexValues = [];
  const decimalValues = [];
  columnValueLabels.forEach((label, x) => {
    const value = columnMasks[x];
    const hex = value.toString(16).toUpperCase().padStart(2, "0");
    label.textContent = hex;
    hexValues.push(hex);
    decimalValues.push(value);
  });
  const copyValues = [
    hexValues.map(hex => "&" + hex).join(","),
    hexValues.map(hex => "0x" + hex).join(","),
    decimalValues.join(","),
  ];
  copyFields.forEach((field, index) => {
    if (field.value !== copyValues[index]) field.value = copyValues[index];
  });

  const spriteListChanged = spriteSelect.options.length !== project.sprites.length
    || project.sprites.some((sprite, index) => {
      const option = spriteSelect.options[index];
      return option.value !== String(sprite.id) || option.text !== sprite.name;
    });
  if (spriteListChanged) {
    spriteSelect.replaceChildren(...project.sprites.map(sprite => new Option(sprite.name, sprite.id)));
  }
  spriteSelect.value = project.selectedId;
  spriteVisible.checked = selectedSprite().visible;
  removeButton.disabled = project.sprites.length <= 1;
  undoButton.disabled = undoStack.length === 0;
  modeInputs.forEach(input => { input.checked = input.value === project.mode; });
  includeGaps.checked = project.includeGaps;
  moveHint.textContent = project.mode === "hold" ? "押している間だけ連続移動" : "押すたびに1ドット移動";
}

function refresh() {
  render();
  save();
}

function remember() {
  const { sprites, selectedId, start, row } = project;
  undoStack.push(JSON.stringify({ sprites, selectedId, start, row }));
  if (undoStack.length > 80) undoStack.shift();
}

function clampRange() {
  const { cells, rows } = LAYOUTS[project.layout];
  project.start = Math.min(cells - EDIT_CELLS, Math.max(0, project.start));
  project.row = Math.min(rows - 1, project.row);
}

function setRange(start, row = project.row) {
  if (activeFrame !== null) return;
  project.start = start;
  project.row = row;
  clampRange();
  refresh();
}

function revealSprite(sprite) {
  const firstCell = Math.floor(sprite.x / PITCH);
  const [maxDx, maxDy] = spriteExtent(sprite);
  const lastCell = Math.floor((sprite.x + maxDx) / PITCH);
  const end = project.start + EDIT_CELLS - 1;
  if (firstCell < project.start || firstCell > end) {
    project.start = firstCell;
  } else if (lastCell > end && lastCell - firstCell < EDIT_CELLS) {
    project.start = lastCell - EDIT_CELLS + 1;
  }
  const top = Math.floor(sprite.y / ROW_PITCH);
  const bottom = Math.floor((sprite.y + maxDy) / ROW_PITCH);
  if (project.row < top || project.row > bottom) project.row = top;
  clampRange();
}

function spriteExtent(sprite) {
  let maxX = 0;
  let maxY = 0;
  for (const [x, y] of sprite.dots) {
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [maxX, maxY];
}

function absoluteDots(sprite) {
  return sprite.dots.map(([x, y]) => [sprite.x + x, sprite.y + y]);
}

function spriteGeometry(points, emptyX, emptyY) {
  if (!points.length) return { x: emptyX, y: emptyY, dots: [] };
  const x = points.reduce((min, [px]) => Math.min(min, px), Infinity);
  const y = points.reduce((min, [, py]) => Math.min(min, py), Infinity);
  return { x, y, dots: points.map(([px, py]) => [px - x, py - y]) };
}

function toggleDot(x, y) {
  stopMove();
  remember();
  const sprite = selectedSprite();
  const points = absoluteDots(sprite);
  const index = points.findIndex(([px, py]) => px === x && py === y);
  if (index < 0) points.push([x, y]);
  else points.splice(index, 1);

  Object.assign(sprite, spriteGeometry(points, x, y));
  refresh();
}

function movePastGaps(sprite, dx, dy, limit) {
  const axis = dx ? 0 : 1;
  const step = dx || dy;
  const pitch = dx ? PITCH : ROW_PITCH;
  // A gapless step translates the pattern on the drawable grid, including its empty positions.
  const drawableDots = absoluteDots(sprite).filter(([x, y]) => x % PITCH !== CELL_WIDTH
    && y % ROW_PITCH !== CELL_HEIGHT);
  const points = drawableDots.length ? drawableDots : [[sprite.x, sprite.y]];
  for (const point of points) {
    let next = point[axis] + step;
    if ((next + 1) % pitch === 0) next += step;
    if (!integerIn(next, 0, limit)) return null;
    point[axis] = next;
  }

  const [x, y] = points[0];
  return spriteGeometry(drawableDots, x, y);
}

function move(direction, moving) {
  if (activeFrame !== null) return;
  const sprite = selectedSprite();
  const [dx, dy] = DIRECTIONS[direction];
  const x = sprite.x + dx;
  const y = sprite.y + dy;
  const { cells, rows } = LAYOUTS[project.layout];
  const [maxX, maxY] = spriteExtent(sprite);
  // Let a sprite clipped by the LCD edge move back into view.
  const right = Math.max(sprite.x, cells * PITCH - 2 - maxX);
  const bottom = Math.max(sprite.y, lcdHeight(rows) - 1 - maxY);
  let geometry;
  if (project.includeGaps) {
    if (!integerIn(x, 0, right) || !integerIn(y, 0, bottom)) return;
    geometry = { x, y };
  } else {
    geometry = movePastGaps(sprite, dx, dy, dx ? right + maxX : bottom + maxY);
    if (!geometry) return;
  }
  if (!moving.changed) {
    remember();
    moving.changed = true;
  }
  Object.assign(sprite, geometry);
  revealSprite(sprite);
  refresh();
}

function startMove(direction, source, button) {
  if (gesture || activeFrame !== null) return;
  const moving = { source, button, changed: false };
  gesture = moving;
  button.setAttribute("data-pressed", "");
  move(direction, moving);
  if (project.mode === "hold") {
    repeatTimer = window.setTimeout(() => {
      move(direction, moving);
      repeatTimer = window.setInterval(() => move(direction, moving), 75);
    }, 230);
  }
}

function stopMove(source) {
  if (!gesture || (source !== undefined && source !== gesture.source)) return;
  window.clearTimeout(repeatTimer);
  window.clearInterval(repeatTimer);
  gesture.button.removeAttribute("data-pressed");
  gesture = null;
}

function setEditorCursor(index) {
  editorPixels[editorCursor].tabIndex = -1;
  editorCursor = index;
  editorPixels[index].tabIndex = 0;
}

function renderFrameControls() {
  const count = project.frames.length;
  const viewing = activeFrame !== null;
  const playing = playbackTimer !== null;
  const frameNumber = viewing ? String(activeFrame + 1).padStart(2, "0") : "";
  const view = playing ? "playing" : viewing ? "recorded" : "editing";
  const stateText = playing ? "再生中 " + frameNumber + " / " + count
    : viewing ? "記録 " + frameNumber + " を表示中" : "編集中";
  previewState.dataset.view = view;
  if (previewState.textContent !== stateText) previewState.textContent = stateText;
  workspace.inert = viewing;
  recordButton.textContent = viewing ? "この画面を追加記録" : "画面を記録";
  recordButton.disabled = playing || count >= FRAME_LIMIT;
  playButton.disabled = count === 0 || playing;
  stopButton.hidden = !viewing;
  stopButton.textContent = playing ? "停止して編集に戻る" : "編集画面に戻る";
  loopCheckbox.checked = project.loop;
  const countText = count + " / " + FRAME_LIMIT + "枚";
  if (frameCount.value !== countText) frameCount.value = countText;
  frameStrip.hidden = count === 0;
  removeFrameButton.hidden = !viewing || playing;
  frameList.toggleAttribute("data-reorderable", count > 1 && !playing);
  if (frameList.children.length !== count) {
    endFrameDrag();
    frameList.replaceChildren(...project.frames.map((_, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button";
      button.dataset.frameIndex = String(index);
      button.textContent = String(index + 1).padStart(2, "0");
      button.setAttribute("aria-label", "記録 " + (index + 1) + " を表示");
      button.setAttribute("aria-keyshortcuts", "Shift+ArrowLeft Shift+ArrowRight");
      button.addEventListener("click", event => {
        if (suppressFrameClick && event.detail !== 0) return;
        stopMove();
        pausePlayback();
        showFrame(index);
      });
      return button;
    }));
  }
  Array.from(frameList.children).forEach((button, index) => {
    button.setAttribute("aria-pressed", index === activeFrame);
  });
}

function swapFrames(from, to) {
  const last = project.frames.length - 1;
  if (playbackTimer !== null || from === to || !integerIn(from, 0, last) || !integerIn(to, 0, last)) return;
  const frame = project.frames[from];
  project.frames[from] = project.frames[to];
  project.frames[to] = frame;
  if (activeFrame === from) activeFrame = to;
  else if (activeFrame === to) activeFrame = from;
  refresh();
}

function updateFrameDrag(event) {
  if (!frameDrag || event.pointerId !== frameDrag.pointerId) return;
  if (!suppressFrameClick && Math.hypot(event.clientX - frameDrag.x, event.clientY - frameDrag.y) < 6) return;
  suppressFrameClick = true;
  frameDrag.button.setAttribute("data-dragging", "");
  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-frame-index]");
  const target = hit && hit !== frameDrag.button && frameList.contains(hit) ? hit : null;
  if (target === frameDrag.target) return;
  frameDrag.target?.removeAttribute("data-drop-target");
  frameDrag.target = target;
  target?.setAttribute("data-drop-target", "");
}

function endFrameDrag() {
  if (!frameDrag) return;
  const { button, target, pointerId } = frameDrag;
  frameDrag = null;
  button.removeAttribute("data-dragging");
  target?.removeAttribute("data-drop-target");
  if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
}

function recordFrame() {
  if (playbackTimer !== null || project.frames.length >= FRAME_LIMIT) return;
  stopMove();
  const source = project.frames[activeFrame];
  const frame = source ? { layout: source.layout, dots: [...source.dots] } : captureScene();
  project.frames.push(frame);
  refresh();
}

function captureScene() {
  const { cells, rows } = LAYOUTS[project.layout];
  const occupancy = sceneDots();
  const mask = selectedSprite().visible ? 3 : 2;
  const dots = [];
  for (let y = 0; y < lcdHeight(rows); y++) {
    if (y % ROW_PITCH === CELL_HEIGHT) continue;
    for (let x = 0; x < cells * PITCH - 1; x++) {
      if (x % PITCH === CELL_WIDTH) continue;
      const index = y * MAX_WIDTH + x;
      if (occupancy[index] & mask) dots.push(index);
    }
  }
  return { layout: project.layout, dots };
}

function showFrame(index) {
  activeFrame = index;
  renderPreview();
  renderFrameControls();
}

function pausePlayback() {
  window.clearInterval(playbackTimer);
  playbackTimer = null;
}

function playFrames() {
  if (!project.frames.length || playbackTimer !== null) return;
  stopMove();
  endFrameDrag();
  playbackTimer = window.setInterval(() => {
    const next = activeFrame + 1;
    if (next < project.frames.length) {
      showFrame(next);
    } else if (project.loop) {
      showFrame(0);
    } else {
      pausePlayback();
      renderFrameControls();
    }
  }, FRAME_INTERVAL);
  showFrame(0);
  stopButton.focus();
}

buildEditor();
refresh();

prevButton.addEventListener("click", () => setRange(project.start - 1));
nextButton.addEventListener("click", () => setRange(project.start + 1));
editorLine.addEventListener("change", () => setRange(project.start, Number(editorLine.value)));
layoutSelect.addEventListener("change", () => {
  stopMove();
  project.layout = layoutSelect.value;
  clampRange();
  refresh();
});
recordButton.addEventListener("click", recordFrame);
playButton.addEventListener("click", playFrames);
stopButton.addEventListener("click", () => {
  pausePlayback();
  showFrame(null);
  playButton.focus();
});
loopCheckbox.addEventListener("change", () => {
  project.loop = loopCheckbox.checked;
  save();
});
frameList.addEventListener("pointerdown", event => {
  if (frameDrag || !event.isPrimary || event.button !== 0) return;
  const button = event.target.closest("[data-frame-index]");
  if (!button) return;
  suppressFrameClick = false;
  if (playbackTimer !== null || project.frames.length < 2) return;
  frameDrag = { button, pointerId: event.pointerId, x: event.clientX, y: event.clientY, target: null };
  button.setPointerCapture(event.pointerId);
});
frameList.addEventListener("pointermove", updateFrameDrag);
frameList.addEventListener("pointerup", event => {
  if (!frameDrag || event.pointerId !== frameDrag.pointerId) return;
  updateFrameDrag(event);
  const { button, target } = frameDrag;
  endFrameDrag();
  if (target) swapFrames(Number(button.dataset.frameIndex), Number(target.dataset.frameIndex));
});
for (const name of ["pointercancel", "lostpointercapture"]) {
  frameList.addEventListener(name, event => {
    if (frameDrag?.pointerId === event.pointerId) endFrameDrag();
  });
}
frameList.addEventListener("keydown", event => {
  if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
    || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
  const button = event.target.closest("[data-frame-index]");
  if (!button) return;
  event.preventDefault();
  const from = Number(button.dataset.frameIndex);
  const to = from + (event.key === "ArrowLeft" ? -1 : 1);
  if (playbackTimer !== null || !integerIn(to, 0, project.frames.length - 1)) return;
  endFrameDrag();
  swapFrames(from, to);
  frameList.children[to].focus();
});
removeFrameButton.addEventListener("click", () => {
  if (activeFrame === null || playbackTimer !== null) return;
  project.frames.splice(activeFrame, 1);
  activeFrame = null;
  refresh();
  recordButton.focus();
});
clearFramesButton.addEventListener("click", () => {
  if (!project.frames.length || !window.confirm("記録した画面をすべて消去しますか？")) return;
  pausePlayback();
  project.frames = [];
  activeFrame = null;
  refresh();
  recordButton.focus();
});

undoButton.addEventListener("click", () => {
  stopMove();
  if (!undoStack.length) return;
  Object.assign(project, JSON.parse(undoStack.pop()));
  clampRange();
  refresh();
});

spriteSelect.addEventListener("change", () => {
  stopMove();
  project.selectedId = Number(spriteSelect.value);
  revealSprite(selectedSprite());
  refresh();
});

spriteVisible.addEventListener("change", () => {
  stopMove();
  remember();
  selectedSprite().visible = spriteVisible.checked;
  refresh();
});

document.querySelector("#add").addEventListener("click", () => {
  stopMove();
  remember();
  const id = project.nextId++;
  project.sprites.push({
    id,
    name: "キャラ " + id,
    visible: true,
    x: project.start * PITCH,
    y: project.row * ROW_PITCH,
    dots: [],
  });
  project.selectedId = id;
  refresh();
});

removeButton.addEventListener("click", () => {
  if (project.sprites.length <= 1) return;
  stopMove();
  remember();
  const index = project.sprites.findIndex(sprite => sprite.id === project.selectedId);
  project.sprites.splice(index, 1);
  project.selectedId = project.sprites[Math.min(index, project.sprites.length - 1)].id;
  revealSprite(selectedSprite());
  refresh();
});

for (const input of modeInputs) {
  input.addEventListener("change", () => {
    stopMove();
    project.mode = input.value;
    refresh();
  });
}

includeGaps.addEventListener("change", () => {
  stopMove();
  project.includeGaps = includeGaps.checked;
  refresh();
});

const moveButtons = {};
for (const button of document.querySelectorAll("[data-direction]")) {
  const direction = button.dataset.direction;
  moveButtons[direction] = button;
  button.addEventListener("pointerdown", event => {
    if (event.button !== 0 || gesture) return;
    button.setPointerCapture(event.pointerId);
    startMove(direction, event.pointerId, button);
  });
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(eventName, event => stopMove(event.pointerId));
  }
  button.addEventListener("click", event => {
    if (event.detail === 0 && !gesture) move(direction, { changed: false });
  });
}

editor.addEventListener("keydown", event => {
  const direction = ARROW_KEYS[event.key];
  if (!direction) return;
  event.preventDefault();
  const [dx, dy] = DIRECTIONS[direction];
  let x = editorCursor % EDIT_WIDTH + dx;
  const y = Math.floor(editorCursor / EDIT_WIDTH) + dy;
  if (x % PITCH === CELL_WIDTH) x += dx;
  if (integerIn(x, 0, EDIT_WIDTH - 1) && integerIn(y, 0, CELL_HEIGHT - 1)) {
    editorPixels[y * EDIT_WIDTH + x].focus();
  }
});

document.addEventListener("keydown", event => {
  if (activeFrame !== null || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
    || event.target.closest("select, input, textarea, [contenteditable]")) return;
  const direction = ARROW_KEYS[event.key];
  if (!direction) return;
  event.preventDefault();
  if (!event.repeat) startMove(direction, event.key, moveButtons[direction]);
});
document.addEventListener("keyup", event => stopMove(event.key));
window.addEventListener("blur", () => stopMove());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopMove();
});
watchForUpdates();
