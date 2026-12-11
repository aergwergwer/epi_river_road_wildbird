// 화면 연결: 입력 → 조회 → 미리보기 → PPTX 저장.
import { TileStore } from './tiles.js';
import { createBirdApi, monthText, countSummaryText, shownDistance } from './birds.js';
import { searchAddress, cleanKey } from './geocode.js';
import { BACKGROUNDS, loadEarthEngineLibrary, loadSentinel } from './basemap.js';
import { lookup, renderSlides, parseCoordinate } from './pipeline.js';
import { buildReport, fmtDistance, fmtCount, boundaryLabel } from './report.js';
import { routeName as roadName } from './analysis.js';
import { readXlsx, parseGis } from './gis.js';
import { createGisInput } from './gisInput.js';

const $ = id => document.getElementById(id);
const birdApi = createBirdApi();
let riverLinks = {}; // 하천형 조사구역 → 하천구역 확장 대응표(data/nibr-river-links.json). 못 읽으면 확장 없이 진행
let store = null, birdContext = null, busy = false, last = null, eeReady = null;

const gisInput = createGisInput({
  read: async file => {
    const rows = await readXlsx(await file.arrayBuffer());
    return { ...parseGis(rows), sheet: rows.sheetName };
  },
  onInvalidate: () => invalidate(),
  onChange: ({ message, tone, hasFile, reading, failed }) => {
    $('gisStatus').textContent = message;
    $('gisStatus').className = 'note' + (tone === 'error' ? ' error' : '');
    $('gisClear').hidden = !hasFile && !reading;
    if (failed) $('gisFile').value = '';
    refreshControls();
  },
});
const loadGis = file => gisInput.load(file);
let address = { items: [], page: 1, pages: 0 };

function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'note ' + kind;
}

/** 타일은 gzip 그대로 받아 푼다. 서버가 이미 풀어서 보내면(gzip 머리말 없음) 그대로 읽는다. */
async function fetchTile(layer, name) {
  const response = await fetch(`assets/tiles/${layer}/${name}.json.gz`);
  if (!response.ok) throw new Error(`지도 데이터(${layer}/${name})를 읽지 못했습니다. 배포 파일의 assets/tiles 폴더를 확인하세요.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const stream = new Response(bytes).body;
  const text = await new Response(gzipped ? stream.pipeThrough(new DecompressionStream('gzip')) : stream).text();
  return JSON.parse(text);
}

function setBusy(value) {
  busy = value;
  for (const el of document.querySelectorAll('input, select, button')) el.disabled = value;
  if (!value) refreshControls();
}

function refreshControls() {
  $('run').disabled = busy || gisInput.reading || !store; // 철새 자료가 없어도 하천·도로(슬라이드 1)는 만들 수 있다
  $('save').disabled = busy || !last;
  $('addrPrev').disabled = busy || address.page <= 1;
  $('addrNext').disabled = busy || address.page >= address.pages;
}

function invalidate() {
  if (!last) return;
  last = null;
  $('save').disabled = true;
  $('results').hidden = true;
  setStatus('입력이 바뀌었습니다. 다시 조회해 주세요.');
}

// ---- 초기화: 타일 목록과 철새 자료 연결 ----
async function init() {
  for (const id of ['waterBackground', 'birdBackground']) for (const [value, info] of Object.entries(BACKGROUNDS)) $(id).append(new Option(info.label, value));
  $('waterBackground').value = 'Satellite'; // 하천·도로: 위성
  $('birdBackground').value = 'Base'; // 철새도래지: 일반지도
  await fetch('data/nibr-river-links.json').then(r => (r.ok ? r.json() : { links: {} })).then(j => { riverLinks = j.links || {}; }).catch(() => {});
  const [manifest, bird] = await Promise.allSettled([
    fetch('assets/tiles/manifest.json').then(r => { if (!r.ok) throw new Error('assets/tiles/manifest.json'); return r.json(); }),
    connectBird(),
  ]);
  if (manifest.status === 'fulfilled') store = new TileStore(manifest.value, fetchTile);
  if (manifest.status !== 'fulfilled') setStatus('하천·도로 내장 데이터 목록을 읽지 못했습니다(' + manifest.reason.message + '). 새로고침 후 다시 시도해 주세요.', 'error');
  else if (bird.status !== 'fulfilled') setStatus(birdOffText(bird.reason.message), 'warn');
  else if (birdContext?.offline) setStatus(`국립생물자원관 철새 자료에 연결하지 못했습니다(${birdContext.offline}). 철새도래지(슬라이드 2)는 저장된 조사구역 경계로 만들고 개체수는 비워 둡니다. 조회할 때 연결을 한 번 더 시도합니다.`, 'warn');
  else if (!$('month').value) setStatus('선택할 수 있는 철새 조사월이 없어 하천·도로(슬라이드 1)만 만듭니다. 위치를 입력하고 조회하세요.', 'warn');
  else setStatus('위치를 입력하고 조회하세요.');
  refreshControls();
}

const birdOffText = reason => `국립생물자원관 철새 자료에 연결하지 못했습니다(${reason}). 하천·도로(슬라이드 1)만 만들 수 있습니다. 조회할 때 철새 자료 연결을 한 번 더 시도합니다.`;

/**
 * 국립생물자원관 조사월·조사구역 연결.
 * 조사월 목록(metadata)을 못 받아도 경계(저장본 포함)가 있으면 birdContext.offline에 사유를 적고 슬라이드 2를 개체수 없이 만든다.
 * 경계까지 없으면 birdContext는 null(하천·도로만)로 두고 오류를 던진다.
 */
async function connectBird() {
  const [metaResult, boundaryResult] = await Promise.allSettled([birdApi.metadata(), birdApi.boundaries()]);
  if (boundaryResult.status === 'fulfilled' && metaResult.status !== 'fulfilled') {
    birdContext = { meta: { areas: [], dates: [] }, boundaries: boundaryResult.value, offline: metaResult.reason.message };
    $('month').replaceChildren(new Option('조사월 미확인(연결 실패)', ''));
    return;
  }
  try {
    if (metaResult.status !== 'fulfilled') throw metaResult.reason;
    if (boundaryResult.status !== 'fulfilled') throw boundaryResult.reason;
    const meta = metaResult.value, boundaries = boundaryResult.value;
    birdContext = { meta, boundaries };
    const nowMonth = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 7).replace('-', '');
    const months = meta.dates.filter(d => d <= nowMonth);
    const keep = $('month').value;
    $('month').replaceChildren(...(months.length ? months.map(d => new Option(monthText(d), d)) : [new Option('자료 없음', '')]));
    if (months.includes(keep)) $('month').value = keep;
  } catch (error) {
    birdContext = null;
    $('month').replaceChildren(new Option('자료 없음(연결 실패)', ''));
    throw error;
  }
}

// ---- 주소 검색 ----
function renderCandidates() {
  const box = $('addrResults');
  box.replaceChildren();
  for (const item of address.items) {
    const row = document.createElement('div');
    row.className = 'candidate';
    const text = document.createElement('div');
    for (const line of [item.title && item.title !== item.label ? item.title : '', item.road ? '도로명 · ' + item.road : '', item.parcel ? '지번 · ' + item.parcel : '', !item.road && !item.parcel ? item.label : ''].filter(Boolean)) {
      const p = document.createElement('p');
      p.textContent = line;
      text.append(p);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '이 위치 선택';
    button.onclick = () => {
      $('lat').value = item.lat;
      $('lon').value = item.lon;
      if (!$('pointName').value.trim()) $('pointName').value = item.title || item.label.split(',')[0].slice(0, 40);
      $('addrStatus').textContent = `선택한 위치 · ${item.label} · 위도 ${item.lat.toFixed(6)}, 경도 ${item.lon.toFixed(6)}`;
      invalidate();
    };
    row.append(text, button);
    box.append(row);
  }
  $('addrPager').hidden = address.pages <= 1;
  $('addrPage').textContent = `${address.page} / ${address.pages} 페이지`;
}

async function findAddress(page = 1) {
  if (busy) return;
  const query = $('addrQuery').value.trim();
  if (!query) { $('addrStatus').textContent = '주소 또는 장소명을 입력해 주세요.'; return; }
  setBusy(true);
  $('addrStatus').textContent = '주소 후보를 검색하는 중…';
  try {
    const result = await searchAddress(query, $('addrType').value, $('vworldKey').value, { region: $('addrRegion').value, page });
    address = { items: result.items, page: result.page, pages: result.pages };
    $('addrStatus').textContent = result.total
      ? `검색 결과 ${result.total.toLocaleString('ko-KR')}건 · 출처: ${result.source}. 위치를 확인하고 선택해 주세요.`
      : '검색 결과가 없습니다. 주소 유형이나 지역을 바꿔 보세요.';
    renderCandidates();
  } catch (error) {
    address = { items: [], page: 1, pages: 0 };
    renderCandidates();
    $('addrStatus').textContent = error.message;
  } finally {
    setBusy(false);
  }
}

// ---- Earth Engine (Sentinel-2) ----
let eeJob = 0; // 연결 요청 번호(GIS 업로드와 같은 방식)
const STALE = new Error('stale');
function connectEarthEngine() {
  const project = $('eeProject').value.trim(), client = $('eeClient').value.trim();
  const status = $('eeStatus');
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(client)) {
    status.textContent = 'Cloud 프로젝트 ID와 OAuth 웹 클라이언트 ID를 입력해 주세요.';
    return;
  }
  eeReady = null;
  const job = ++eeJob; // 설정 변경·재시도 뒤 늦게 끝난 이전 연결이 현재 상태를 덮어쓰지 않게 한다
  const current = () => job === eeJob;
  status.textContent = 'Earth Engine 라이브러리를 불러오는 중…';
  loadEarthEngineLibrary().then(({ local }) => new Promise((resolve, reject) => {
    if (!current()) return reject(STALE);
    status.textContent = 'Google 로그인 창에서 연결을 완료해 주세요.' + (local ? '' : ' (고정되지 않은 외부 스크립트를 사용 중입니다. vendor/ee_api_js.js를 두면 그 파일을 씁니다.)');
    const timer = setTimeout(() => reject(new Error('로그인이 완료되지 않았습니다. 팝업과 승인된 JavaScript 원본을 확인해 주세요.')), 120000);
    const fail = error => { clearTimeout(timer); reject(new Error(error?.message || String(error || 'OAuth 설정을 확인해 주세요.'))); };
    try {
      ee.data.authenticateViaOauth(client, () => ee.initialize(null, null, () => { clearTimeout(timer); resolve(); }, fail, null, project), fail);
    } catch (error) { fail(error); }
  })).then(() => {
    if (!current()) return;
    eeReady = { project, client };
    status.textContent = 'Earth Engine에 연결되었습니다.';
  }).catch(error => { if (current() && error !== STALE) status.textContent = 'Google 연결 실패 · ' + error.message; });
}

// ---- 조회와 미리보기 ----
/**
 * 세 표(하천·호수 / 국도·지방도 / 철새도래지)는 같은 형식이다: 체크 | 번호 | 이름 | 구분 | 거리 | 비고.
 * rows: [{item, name, kind, distance, note}], checked: 처음 체크할 항목 Set, onChange(체크된 항목 Set)
 */
function fillTable(table, rows, checked, onChange) {
  const body = table.tBodies[0], all = table.querySelector('input.all');
  body.replaceChildren();
  const boxes = [];
  const update = () => {
    const on = new Set(boxes.filter(box => box.checked).map(box => box.item));
    boxes.forEach(box => box.closest('tr').classList.toggle('off', !box.checked));
    all.checked = boxes.length > 0 && on.size === boxes.length;
    all.indeterminate = on.size > 0 && on.size < boxes.length;
    table.querySelector('.cap').textContent = `· 지도 표시 ${on.size} / ${boxes.length}`;
    return on;
  };
  rows.forEach((row, i) => {
    const tr = body.insertRow();
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.item = row.item;
    box.checked = checked.has(row.item);
    box.setAttribute('aria-label', row.name + ' 지도 표시');
    box.onchange = () => onChange(update());
    boxes.push(box);
    tr.insertCell().append(box);
    tr.cells[0].className = 'chk';
    for (const value of [i + 1, row.name, row.kind, row.distance, row.note || '']) tr.insertCell().textContent = value;
    if ('ext' in row) { // 철새도래지 표: 하천구역 확장 칸
      const cell = tr.insertCell();
      if (row.ext) {
        const label = document.createElement('label');
        const extBox = document.createElement('input');
        extBox.type = 'checkbox';
        extBox.className = 'ext';
        extBox.checked = row.ext.checked;
        extBox.setAttribute('aria-label', row.name + ' 하천구역 확장 표시');
        extBox.onchange = () => row.ext.onChange(extBox.checked, tr);
        label.className = 'ext-label';
        label.append(extBox, row.ext.label);
        cell.append(label);
      } else cell.textContent = '—';
    }
    if (row.extra !== undefined) tr.insertCell().textContent = row.extra;
  });
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = table.tHead.rows[0].cells.length;
    cell.textContent = '해당 없음';
  }
  all.disabled = !rows.length;
  all.onchange = () => { boxes.forEach(box => { box.checked = all.checked; }); onChange(update()); };
  update();
}

function showPreviews() {
  const { rendered } = last;
  for (const [id, source] of [['preview1', rendered.water.preview], ...(rendered.bird ? [['preview2', rendered.bird.preview]] : [])]) {
    const canvas = $(id);
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext('2d').drawImage(source, 0, 0);
  }
}

function birdCaption() {
  const b = last.rendered.bird;
  $('birdTable').querySelector('caption').firstChild.textContent = (b.birdOffline ? '철새도래지 · 국립생물자원관 연결 실패 · 개체수 미확인(저장된 경계) ' : b.countsError ? `철새도래지 · ${b.monthLabel} · 개체수 조회 실패 ` : `철새도래지 · ${b.monthLabel} · 표시 구역 ${countSummaryText(b.summary)} `);
}

function buildTables() {
  const { rendered } = last, w = rendered.water, b = rendered.bird;
  const selected = { waters: new Set(w.selectedWaters), routes: new Set(w.selectedRoutes) };
  const redrawWater = () => { w.relayout(selected); showPreviews(); waterNotice(); };
  const waterNotice = () => {
    const names = [...w.unplacedWaters.map(r => r.name), ...w.unplacedRoutes.map(r => roadName(r))];
    $('waterNote').hidden = !names.length;
    $('waterNote').textContent = names.length ? `지도에 이름표·번호 표지를 놓을 자리가 없는 항목 ${names.length}건(선·면은 지도에 표시됩니다): ${names.join(', ')}` : '';
  };
  fillTable($('waterTable'), w.rivers.map(r => ({
    item: r, name: r.name, kind: r.grade, distance: r.inside ? '구역 안' : fmtDistance(r.distance),
    note: r.grade === '호수·저수지' && r.area ? `면적 ${Math.round(r.area).toLocaleString('ko-KR')}㎡` : '',
  })), selected.waters, on => { selected.waters = on; redrawWater(); });
  fillTable($('roadTable'), w.roads.map(r => ({ item: r, name: r.name, kind: r.kind, distance: fmtDistance(r.distance) })), selected.routes, on => { selected.routes = on; redrawWater(); });
  $('birdArticle').hidden = !b;
  $('birdOff').hidden = !!b;
  $('birdOff').textContent = b ? '' : `슬라이드 2(철새도래지)는 만들지 않았습니다: ${last.data.birdSkipped} 국립생물자원관 연결이 돌아오면 다시 조회해 주세요.`;
  if (!b) { waterNotice(); return; }
  let selectedSites = new Set(b.labeled), selectedGis = new Set(b.labeledGis), selectedExt = new Set(b.defaultExtended);
  const redrawBird = () => { b.relayout(selectedSites, selectedGis, selectedExt); birdCaption(); showPreviews(); };
  fillTable($('birdTable'), b.sites.map(s => ({
    item: s, name: s.name, kind: '철새도래지', distance: fmtDistance(shownDistance(s, selectedExt)),
    note: (s.countUnknown ? '개체수 미확인(연결 실패)' : s.count === null ? `개체수 ${fmtCount(s.count)}` : `개체수 ${s.count.toLocaleString('ko-KR')}`) + (s.countNote ? ` · ${s.countNote}` : ''),
    // 하천구역 확장: 확장이 있는 도래지만 체크칸(기본 켜짐). 끄면 그 도래지의 옅은 보라 확장 구간만 지도에서 빠진다.
    ext: s.extension ? { label: `${s.extension.rivers.join('·')}(비조사 구간)`, checked: selectedExt.has(s), onChange: (on, tr) => { on ? selectedExt.add(s) : selectedExt.delete(s); tr.cells[4].textContent = fmtDistance(shownDistance(s, selectedExt)); redrawBird(); } } : null, // 순서·번호는 그대로, 거리만 바뀐다
    extra: s.gis.map(g => `${g.kind} ${g.count}건`).join(', '),
  })), selectedSites, on => { selectedSites = on; redrawBird(); });
  $('gisTable').hidden = !gisInput.points.length;
  fillTable($('gisTable'), b.gis.map(g => ({
    item: g, name: g.name, kind: g.kinds.join(', '), distance: fmtDistance(g.distance),
    note: g.dates,
  })), selectedGis, on => { selectedGis = on; redrawBird(); });
  waterNotice();
  birdCaption();
  const boundary = boundaryLabel(b.boundaryInfo);
  $('boundaryNote').hidden = false;
  $('boundaryNote').className = 'note' + (boundary.warn ? ' warn' : '');
  $('boundaryNote').textContent = `조사구역 경계: ${boundary.short.replace(/^경계 /, '')}${b.birdOffline ? ' · 국립생물자원관 연결 실패로 조사월·개체수 없음' : ` · 개체수 조사월 ${b.monthLabel}(경계 수집일과 다른 정보입니다)`}`;
}

async function run() {
  if (busy) return;
  let place;
  try { place = parseCoordinate($('lat').value, $('lon').value); } catch (error) { setStatus(error.message, 'error'); return; }
  const modes = { water: $('waterBackground').value, bird: $('birdBackground').value }, key = cleanKey($('vworldKey').value);
  for (const [label, mode] of [['하천·도로', modes.water], ['철새도래지', modes.bird]]) {
    if (BACKGROUNDS[mode].needsKey && !key) {
      $('addressBox').open = true;
      $('vworldKey').focus();
      setStatus(`${label} 배경(${BACKGROUNDS[mode].label})에는 브이월드 인증키가 필요합니다. 위치 항목의 "브이월드 인증키" 칸에 입력하거나 다른 배경을 고르세요.`, 'error');
      return;
    }
  }
  if (Object.values(modes).includes('sentinel') && !eeReady) { setStatus('Sentinel-2 배경은 Earth Engine 연결(Google 로그인)이 필요합니다.', 'error'); return; }
  setBusy(true);
  $('results').hidden = true;
  last = null;
  try {
    let birdError = '';
    if (!birdContext || birdContext.offline) { // 시작할 때 실패했으면 조회 때 한 번 더 연결해 본다
      setStatus('국립생물자원관 철새 자료에 다시 연결하는 중…');
      try { await connectBird(); } catch (error) { birdError = error.message; }
    }
    const month = $('month').value;
    const data = await lookup({
      ...place, waterRadiusM: Number($('waterRadius').value), birdRadiusM: Number($('birdRadius').value), month,
      store, birdApi, birdContext, gisPoints: gisInput.points, riverLinks, onStatus: text => setStatus(text),
    });
    const pointName = $('pointName').value.trim() || '조회 지점';
    const rendered = await renderSlides(data, {
      pointName, backgrounds: { water: { mode: modes.water, key }, bird: { mode: modes.bird, key } },
      deps: { sentinelFor: view => loadSentinel(view, ee) },
      onStatus: text => setStatus(text),
    });
    last = { data, rendered, pointName };
    showPreviews();
    buildTables();
    $('results').hidden = false;
    if (data.birdSkipped) {
      setStatus(`하천·호수 ${data.waters.length}건, 국도·지방도 ${data.routes.length}개 노선을 찾았습니다. ${data.birdSkipped.replace(/\.$/, '')}${birdError ? `(${birdError})` : ''}. 철새도래지(슬라이드 2)는 만들지 않고 하천·도로(슬라이드 1)만 저장합니다.`, 'warn');
      return;
    }
    const notes = [`하천·호수 ${data.waters.length}건, 국도·지방도 ${data.routes.length}개 노선, 철새 조사구역 ${data.sites.length}곳${gisInput.points.length ? `, GIS 지점 ${data.gis.length}곳(지도 범위)` : ''}을 찾았습니다.`];
    if (data.birdOffline) notes.push(`국립생물자원관에 연결하지 못해(${data.birdOffline}) 철새도래지는 저장된 조사구역 경계로 만들고 개체수는 비워 두었습니다.`);
    if (data.extensionError) notes.push(`하천구역 확장 자료를 읽지 못해 확장 없이 표시했습니다(${data.extensionError}). 조사구역·거리·개체수는 그대로입니다.`);
    if (data.countsError) notes.push('철새 개체수를 가져오지 못해 "자료 없음"으로 표시했습니다: ' + data.countsError);
    setStatus(notes.join(' '), data.countsError || data.birdOffline || data.extensionError ? 'warn' : '');
  } catch (error) {
    last = null;
    setStatus('조회에 실패했습니다. ' + error.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function save() {
  if (busy || !last) return;
  setBusy(true);
  $('saveStatus').textContent = 'PPTX를 만드는 중…';
  try {
    const { data, rendered, pointName } = last;
    const buffer = await buildReport(globalThis.PptxGenJS, {
      meta: { pointName, lat: data.lat, lon: data.lon }, water: rendered.water, bird: rendered.bird,
    });
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
    const name = `하천도로철새_${pointName.replace(/[\\/:*?"<>|\s]+/g, '_')}_${data.lat.toFixed(4)}_${data.lon.toFixed(4)}.pptx`;
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('saveStatus').textContent = `${name} 파일을 만들었습니다(슬라이드 ${rendered.bird ? '2장' : '1장: 하천·도로만, 철새 자료 연결 실패'}).`;
  } catch (error) {
    $('saveStatus').textContent = 'PPTX 생성에 실패했습니다. ' + error.message;
  } finally {
    setBusy(false);
  }
}

$('gisFile').onchange = () => loadGis($('gisFile').files[0]);
$('gisClear').onclick = () => { $('gisFile').value = ''; loadGis(null); };
$('run').onclick = run;
$('save').onclick = save;
$('addressForm').addEventListener('submit', event => { event.preventDefault(); findAddress(1); });
$('addrPrev').onclick = () => findAddress(address.page - 1);
$('addrNext').onclick = () => findAddress(address.page + 1);
$('eeLogin').onclick = connectEarthEngine;
for (const id of ['waterBackground', 'birdBackground']) {
  $(id).onchange = () => {
    $('eePanel').hidden = ![$('waterBackground').value, $('birdBackground').value].includes('sentinel');
    invalidate();
  };
}
for (const id of ['pointName', 'lat', 'lon', 'waterRadius', 'birdRadius', 'month', 'vworldKey']) $(id).addEventListener('input', invalidate);
for (const id of ['eeProject', 'eeClient']) $(id).addEventListener('input', () => { eeJob++; eeReady = null; $('eeStatus').textContent = '설정이 바뀌었습니다. Google 로그인으로 다시 연결해 주세요.'; });

init().catch(error => setStatus('초기화에 실패했습니다. ' + error.message, 'error'));
