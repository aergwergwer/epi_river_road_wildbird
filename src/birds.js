import { displayName } from './names.js';
// 국립생물자원관 철새 동시센서스: 조사구역 경계 + 월별 개체수.
import { measureBoundary } from './analysis.js';

export const norm = value => String(value || '').normalize('NFKC').replace(/[\s·ㆍ.,，()（）–—-]/g, '');

export const monthText = value => `${value.slice(0, 4)}년 ${Number(value.slice(4))}월`;

/** 선분 a-b 중 box([서,남,동,북]) 안에 들어오는 부분의 가운데 점. 만나지 않으면 null. */
function clipMidpoint(a, b, box) {
  let lo = 0, hi = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - box[0]], [dx, box[2] - a[0]], [-dy, a[1] - box[1]], [dy, box[3] - a[1]]]) {
    if (p === 0) { if (q < 0) return null; } else {
      const t = q / p;
      if (p < 0) lo = Math.max(lo, t); else hi = Math.min(hi, t);
      if (lo > hi) return null;
    }
  }
  return [a[0] + dx * (lo + hi) / 2, a[1] + dy * (lo + hi) / 2];
}

/**
 * 지도 범위 안에 들어오는 구역 경계 위의 한 점(라벨 기준점). 원본 웹앱과 같은 방식:
 * 경계선을 순서대로 보며 처음 범위와 만나는 선분의 가운데를 쓰고, 경계가 범위를 지나지 않으면
 * 지도 한가운데가 구역 안일 때만 그 한가운데를 쓴다. 범위와 전혀 겹치지 않으면 null.
 */
export function viewportAnchor(geometry, box) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of polygons) for (const ring of polygon) {
    for (let i = 1; i < ring.length; i++) {
      const point = clipMidpoint(ring[i - 1], ring[i], box);
      if (point) return point;
    }
  }
  const center = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return measureBoundary(geometry, center[1], center[0]).inside ? center : null;
}

/** 하천 코드 → 하천 키: 국가·지방 구간은 코드 셋째 자리만 다르므로(3001810 / 3021810) 그 자리를 뺀다. */
export const riverKey = code => { const c = String(code); return c.slice(0, 2) + c.slice(3); };

/**
 * 경계 이름 → 국립생물자원관 조사지역 이름 대응(이름이 달라 그대로는 연결되지 않는 경우만).
 * 경계 범위와 조사지역 범위가 다를 수 있어 note로 개체수의 기준을 함께 알린다.
 * 확인 근거: 조사지역 목록(visitant_obsv_area, 2026-12-03)과 경계 231개소(20250103)를 대조한 결과.
 */
export const AREA_ALIASES = new Map([
  [norm('포천천,영평천'), { area: '포천천', note: '개체수는 포천천 조사지역 기준(경계에는 영평천 포함)' }],
]);

/**
 * 경계가 없는 조사지역(예: 경안천·화성호)은 지도·표·보고서에 표시하지 않는다.
 * 속초-강릉해안(1014)도 경계가 없어 표시하지 않는다. 같은 해안은 강릉-주문진(184)·주문진-양양(185)·양양-속초(187) 세 구역으로
 * 나뉘어 경계와 개체수가 따로 있으므로, 합친 구역을 겹쳐 표시하면 같은 해안을 두 번 세게 된다.
 * 조사지역 목록 자체는 지우지 않으며, 경계 자료가 생기면(경계 파일에 같은 이름이 추가되면) 자동으로 표시된다.
 * 표시할 구역은 언제나 '경계'에서 출발해 만들기 때문이다(surveySites). 이 함수는 그런 조사지역을 확인용으로 돌려준다.
 */
export function areasWithoutBoundary(boundaries, areas) {
  const linked = new Set();
  for (const feature of boundaries.features) {
    const key = norm(feature.properties?.name || feature.properties?.area_nm);
    linked.add(key);
    const alias = AREA_ALIASES.get(key);
    if (alias) linked.add(norm(alias.area));
  }
  return areas.filter(area => !linked.has(norm(area.area_nm)));
}

/**
 * 지도 범위(box)에 걸치는 조사구역을 모두 거리순으로 돌려준다(반경 밖이라도 지도에 보이면 포함, 원본 방식).
 * 경계 GeoJSON 이름과 조사지역 목록(area_nm)을 이름으로 이어 개체수 조회용 id(area_sno)를 붙인다. 이름이 겹치면 연결하지 않는다.
 * point는 라벨 기준점(지도 범위 안의 경계 위 점), distance는 기준점(lat, lon)에서 구역 경계까지의 최단거리(구역 안이면 0)다.
 */
export function surveySites(boundaries, areas, lat, lon, box) {
  const byName = new Map();
  for (const area of areas) {
    const key = norm(area.area_nm);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(area);
  }
  const sites = [];
  for (const feature of boundaries.features) {
    const geometry = feature.geometry;
    if (!['Polygon', 'MultiPolygon'].includes(geometry?.type)) continue;
    const anchor = viewportAnchor(geometry, box);
    if (!anchor) continue;
    const found = measureBoundary(geometry, lat, lon);
    const name = String(feature.properties?.name || feature.properties?.area_nm || '이름 없음');
    const alias = AREA_ALIASES.get(norm(name));
    const matches = byName.get(norm(name)) || (alias && byName.get(norm(alias.area))) || [];
    const area = matches.length === 1 ? matches[0] : null;
    sites.push({
      // name: 보여 줄 이름(미호천 → 미호강), areaName: 경계 자료의 원래 이름(연결·대응표용)
      id: feature.id, name: displayName(name), areaName: name, geometry, distance: Number.isFinite(found.distance) ? found.distance : null, inside: found.inside, point: anchor,
      nibrId: area?.area_sno ?? null, count: null, countNote: area && alias ? alias.note : '',
      reason: area ? '선택 월 자료 없음' : matches.length ? '동명 조사지역 확인 필요' : '조사지역명 불일치',
    });
  }
  return sites.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || a.name.localeCompare(b.name, 'ko'));
}

/** /api/counts 응답(FeatureCollection)의 cnt_tot을 사이트에 반영한다. */
export function applyCounts(sites, countFeatures) {
  const byId = new Map(countFeatures.map(f => [Number(f.properties.area_sno), f.properties]));
  for (const site of sites) {
    if (!site.nibrId) continue;
    const raw = byId.get(Number(site.nibrId))?.cnt_tot;
    const valid = raw !== null && raw !== undefined && String(raw).trim() !== '' && Number.isSafeInteger(Number(raw)) && Number(raw) >= 0;
    site.count = valid ? Number(raw) : null;
    site.reason = valid ? '' : '선택 월 자료 없음';
  }
  return sites;
}

/**
 * 하천구역 확장 체크칸의 기본값: 슬라이드 1 하천·호수 목록(waters)에 나온 하천과 같은 하천(국가·지방 구간 통합 키)으로
 * 확장되는 도래지만 켠다. 그 밖의 확장은 꺼 둔다(사용자가 표에서 켤 수 있음).
 */
export function defaultExtensions(waters, sites) {
  const slide1Rivers = new Set(waters.filter(row => row.kind === 'river').map(row => riverKey(row.key.slice(2))));
  return new Set(sites.filter(site => site.extension?.keys?.some(key => slide1Rivers.has(key))));
}

/**
 * 도래지에 보여 줄 거리: 하천구역 확장이 켜져 있으면 조사구역·확장 하천구역 중 가까운 쪽(extDistance), 아니면 조사구역까지.
 * 표 순서·번호와 지도 칸 위치는 조사구역 기준 그대로 두고 거리 숫자만 바꾼다(사용자 결정, 2026-12-10).
 */
export function shownDistance(site, extendedSites) {
  return site.extension && extendedSites?.has(site) && Number.isFinite(site.extDistance) ? Math.min(site.distance, site.extDistance) : site.distance;
}

/**
 * 선택한 조사구역의 개체수 합계 판정(지도·DOM 없이 계산). 자료 없음(null)을 0으로 더하지 않는다.
 * 반환: { selected, measured, missing, total(자료 있는 구역의 합, 자료가 하나도 없으면 null), state }
 * state: 'none'(선택 없음) · 'unknown'(모두 자료 없음) · 'partial'(일부만 자료) · 'complete'(전부 자료, 실제 0 포함)
 */
export function summarizeCounts(sites) {
  const measured = sites.filter(site => Number.isFinite(site.count));
  const total = measured.length ? measured.reduce((sum, site) => sum + site.count, 0) : null;
  const state = !sites.length ? 'none' : !measured.length ? 'unknown' : measured.length < sites.length ? 'partial' : 'complete';
  return { selected: sites.length, measured: measured.length, missing: sites.length - measured.length, total, state };
}

/** 합계 문구(화면 제목·PPTX 노트 공통). */
export function countSummaryText(summary) {
  const n = value => value.toLocaleString('ko-KR');
  if (summary.state === 'none') return '선택한 구역 없음';
  if (summary.state === 'unknown') return `합계 미확인(선택 ${summary.selected}곳 모두 자료 없음)`;
  if (summary.state === 'partial') return `자료 있는 ${summary.measured}/${summary.selected}곳 부분합 ${n(summary.total)}개체`;
  return `합계 ${n(summary.total)}개체(${summary.selected}곳 모두 자료 있음)`;
}

/** 서버 API 호출. fetchImpl은 테스트에서 바꿔 끼운다. */
export function createBirdApi(fetchImpl = globalThis.fetch.bind(globalThis)) {
  const json = async url => {
    const response = await fetchImpl(url);
    let body;
    try { body = await response.json(); } catch { throw new Error('서버 응답을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.'); }
    if (!response.ok) throw new Error(body?.error || '철새 자료 서버 오류 (HTTP ' + response.status + ')');
    return body;
  };
  return {
    metadata: () => json('/api/metadata'),
    // 경계: 서버(/api/boundaries)가 안 되면 웹앱과 함께 배포된 저장본 파일을 직접 읽는다.
    async boundaries() {
      try { return await json('/api/boundaries'); } catch (error) {
        const body = await json('/data/nibr-boundaries.json').catch(() => { throw error; });
        return { ...body, snapshot: true };
      }
    },
    async counts(ids, month) {
      const features = [];
      for (let i = 0; i < ids.length; i += 100) {
        const body = await json('/api/counts?' + new URLSearchParams({ ids: ids.slice(i, i + 100).join(','), month }));
        features.push(...body.features);
      }
      return features;
    },
  };
}
