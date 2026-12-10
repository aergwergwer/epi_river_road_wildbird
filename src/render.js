// 슬라이드 지도 그리기: 하천·호수 면, 국도·지방도 선과 번호 표지, 철새 조사구역 경계를 캔버스에 굽는다.
// 말풍선·이름표는 layout.js가 배치하고 PPTX에서는 편집 가능한 도형으로 올린다.

export const COLORS = {
  national: '#123d89', local: '#36a9df', lake: '#00877e', bird: '#6b57d6',
  ink: '#173440',
};
export const FONT = '"Malgun Gothic","Apple SD Gothic Neo","Noto Sans CJK KR","Noto Sans KR",system-ui,sans-serif';

const intersects = (box, view) => !(box[2] < view.bbox[0] || box[0] > view.bbox[2] || box[3] < view.bbox[1] || box[1] > view.bbox[3]);

function screenRing(view, xy) {
  const out = new Float64Array(xy.length);
  for (let i = 0; i < xy.length; i += 2) {
    const p = view.toPx(xy[i], xy[i + 1]);
    out[i] = p[0];
    out[i + 1] = p[1];
  }
  return out;
}

function tracePolygon(ctx, rings) {
  ctx.beginPath();
  for (const px of rings) {
    ctx.moveTo(px[0], px[1]);
    for (let i = 2; i < px.length; i += 2) ctx.lineTo(px[i], px[i + 1]);
    ctx.closePath();
  }
}

/** 실제 경계만 선으로 긋는다(타일 클리핑으로 생긴 인위적 변은 건너뜀). */
function strokeEdges(ctx, px, art) {
  ctx.beginPath();
  let pen = false;
  for (let i = 0, edge = 0; i + 3 < px.length; i += 2, edge++) {
    if (art && art[edge]) { pen = false; continue; }
    if (!pen) { ctx.moveTo(px[i], px[i + 1]); pen = true; }
    ctx.lineTo(px[i + 2], px[i + 3]);
  }
  ctx.stroke();
}

function drawAreas(ctx, view, features, fill, stroke) {
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  for (const feature of features) {
    if (!intersects(feature.bbox, view)) continue;
    for (const polygon of feature.polys) {
      const px = polygon.map(ring => screenRing(view, ring.xy));
      tracePolygon(ctx, px);
      ctx.fill('evenodd');
      polygon.forEach((ring, i) => strokeEdges(ctx, px[i], ring.art));
    }
  }
}

/**
 * 슬라이드 1 지도: 하천·호수 면과 국도·지방도 선. 국도는 굵게, 지방도는 가늘게 그려 구분하고
 * 위성·일반 어느 배경에서도 보이도록 흰 선 아래에 옅은 테두리를 깐다.
 */
/**
 * 지도에 덧그릴 도형만 고른다. show = { waters: Set<'r:하천코드' | 'l:호수id'>, routes: Set<'국도:13'> }(표의 행 key).
 * show가 없으면 전부. 표에 없는 도형(조회 반경 밖)은 고를 수 없으므로 show가 있을 때는 그리지 않는다.
 * 도로는 노선 번호를 여럿 겹쳐 갖는 선분이 있어, 선택한 노선이 하나라도 있으면 그 선분을 그린다.
 */
export function selectShapes({ rivers, lakes, roads }, show = null) {
  if (!show) return { rivers, lakes, roads };
  return {
    rivers: rivers.filter(r => show.waters.has('r:' + r.code)),
    lakes: lakes.filter(l => show.waters.has('l:' + l.id)),
    roads: roads.filter(road => road.numbers.some(n => show.routes.has(road.kind + ':' + n))),
  };
}

export function drawWaterRoadScene(ctx, view, data, show = null) {
  const { rivers, lakes, roads } = selectShapes(data, show);
  // 타일 이음매에서 같은 하천이 겹쳐 들어오므로, 불투명으로 따로 그린 뒤 한 번에 합성한다(겹침이 진하게 보이지 않도록).
  const layer = ctx.canvas.ownerDocument.createElement('canvas');
  layer.width = ctx.canvas.width;
  layer.height = ctx.canvas.height;
  const layerCtx = layer.getContext('2d');
  drawAreas(layerCtx, view, lakes, COLORS.lake, '#00665f');
  drawAreas(layerCtx, view, rivers.filter(r => r.grade === '지방'), COLORS.local, '#2386b8');
  drawAreas(layerCtx, view, rivers.filter(r => r.grade === '국가'), COLORS.national, '#0b2a63');
  ctx.save();
  ctx.globalAlpha = 0.88;
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
  const visible = roads.filter(road => intersects(road.bbox, view));
  ctx.lineCap = ctx.lineJoin = 'round';
  const width = { 국도: 13, 지방도: 7 };
  for (const [extra, color] of [[4, 'rgba(15,25,35,0.30)'], [0, '#ffffff']]) {
    for (const kind of ['지방도', '국도']) {
      ctx.lineWidth = width[kind] + extra;
      ctx.strokeStyle = color;
      for (const road of visible) {
        if (road.kind !== kind) continue;
        const px = screenRing(view, road.xy);
        ctx.beginPath();
        ctx.moveTo(px[0], px[1]);
        for (let i = 2; i < px.length; i += 2) ctx.lineTo(px[i], px[i + 1]);
        ctx.stroke();
      }
    }
  }
}

/** 슬라이드 2 지도: 철새 조사구역 경계(투명 캔버스에 그려 따로 올린다). boundaries는 GeoJSON Feature 배열. */
/**
 * extensions: 하천형 조사구역을 같은 하천의 하천구역으로 넓힌 부분(river 피처 목록). scratch 캔버스에 그린 뒤
 * 모든 조사구역(체크 여부와 무관)을 지워 '어떤 조사구역과도 겹치지 않게' 하고, 옅은 보라로 얹는다.
 */
export function drawBirdScene(ctx, view, { boundaries, highlight = new Set(), extensions = [], scratch = null }) {
  ctx.lineJoin = 'round';
  if (extensions.length && scratch) {
    // 조사구역과 비슷한 모양(보라 면 + 진한 보라 테두리)으로 그리되, 면은 조금 옅게 해 '비조사 구간'임을 구분한다.
    // 면과 테두리를 각각 scratch에 그린 뒤 모든 조사구역을 지워 어떤 조사구역과도 겹치지 않게 한다.
    const sctx = scratch.getContext('2d');
    const eraseSurveys = () => {
      sctx.globalCompositeOperation = 'destination-out';
      sctx.fillStyle = '#000';
      for (const feature of boundaries) {
        const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
        for (const polygon of polygons) { tracePolygon(sctx, polygon.map(ring => screenRing(view, Float64Array.from(ring.flatMap(p => [p[0], p[1]]))))); sctx.fill('evenodd'); }
      }
      sctx.globalCompositeOperation = 'source-over';
    };
    const shapes = extensions.filter(feature => intersects(feature.bbox, view))
      .flatMap(feature => feature.polys.map(polygon => ({ polygon, px: polygon.map(ring => screenRing(view, ring.xy)) })));
    // 1) 면: 불투명하게 칠한 뒤(타일 경계에서 겹쳐도 진해지지 않게) 반투명으로 얹는다.
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.fillStyle = '#6b57d6';
    for (const { px } of shapes) { tracePolygon(sctx, px); sctx.fill('evenodd'); }
    eraseSurveys();
    ctx.save();
    ctx.globalAlpha = 0.38; // 조사구역 면(0.50)보다 조금 옅게
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
    // 2) 테두리: 조사구역과 같은 색·굵기. 타일 경계로 잘린 가짜 변은 긋지 않는다.
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.lineJoin = 'round';
    sctx.strokeStyle = '#4b3bb3';
    sctx.lineWidth = 3;
    for (const { polygon, px } of shapes) polygon.forEach((ring, i) => strokeEdges(sctx, px[i], ring.art));
    eraseSurveys();
    ctx.drawImage(scratch, 0, 0);
  }
  for (const feature of boundaries) {
    const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    const listed = highlight.has(feature.id);
    if (!listed) continue; // 체크를 해제한 조사구역은 보라색 구역도 그리지 않는다
    ctx.fillStyle = 'rgba(107,87,214,0.50)';
    ctx.strokeStyle = '#4b3bb3';
    ctx.lineWidth = 3;
    for (const polygon of polygons) {
      const px = polygon.map(ring => screenRing(view, Float64Array.from(ring.flatMap(p => [p[0], p[1]]))));
      tracePolygon(ctx, px);
      ctx.fill('evenodd');
      ctx.stroke();
    }
  }
}

export function textWidth(text, fontPx) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.charCodeAt(0) >= 0x1100 ? 1 : 0.58), 0) * fontPx;
}

/** GIS 엑셀 지점: 엑셀 '표현색'(없으면 주황)의 점에 흰 테두리. groups는 gisEntries의 목록(엑셀 한 줄 = 하나)이다. */
export function drawGisDots(ctx, view, groups) {
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#ffffff';
  for (const group of groups) for (const p of group.points) {
    const [x, y] = view.toPx(p.lon, p.lat);
    ctx.fillStyle = '#' + (p.color || 'E8590C');
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}
