// 철새 조사구역 ↔ 하천구역 대응표(data/nibr-river-links.json)를 만든다.  실행: node tools/build_river_links.mjs
//
// 규칙(사용자 결정, 2026-12-10):
// 1. 하천형 조사구역만 확장한다: 조사구역 이름과 같은 이름의 하천(천/강 끝말 무시, 띄어쓰기 무시)이 그 구역과 실제로 겹칠 때.
//    예) 미호천 ↔ 미호강, 강릉 남대천 ↔ 강릉남대천, 포천천,영평천 ↔ 포천천·영평천. 지역명 구역(연천 등)은 확장하지 않는다.
// 2. '큰 강'은 확장하지 않는다: 같은 강이 상·중·하류나 지역 단위로 나뉜 조사구역(이름에 상류·중류·하류·하구·괄호 구간이 있거나,
//    같은 하천이 두 곳 이상의 조사구역에 대응하는 경우).
// 3. 확장 구역은 어떤 조사구역과도 겹치지 않는다(그리는 단계에서 조사구역을 모두 빼고 그린다).
// 하천의 국가·지방 구간은 코드 셋째 자리만 다르므로(예: 3001810 / 3021810) 그 자리를 뺀 값을 하천 키로 쓴다.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { decodeRivers } from '../src/tiles.js';
import { pointInGeometry } from '../src/gis.js';
import { riverKey } from '../src/birds.js';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL('assets/tiles/manifest.json', root)));
const boundaries = JSON.parse(fs.readFileSync(new URL('data/nibr-boundaries.json', root)));
const rivers = manifest.tiles.rivers.flatMap(t => decodeRivers(JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL(`assets/tiles/rivers/${t}.json.gz`, root)))), t, manifest));
const base = s => String(s).replace(/\s|·/g, '').replace(/(천|강)$/, '');
const SEGMENT = /상류|중류|하류|하구|\(/;
const bboxOf = g => { const p = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flat(2); return [Math.min(...p.map(q => q[0])), Math.min(...p.map(q => q[1])), Math.max(...p.map(q => q[0])), Math.max(...p.map(q => q[1]))]; };

const found = [];
for (const feature of boundaries.features) {
  const name = feature.properties.name, g = feature.geometry, bb = bboxOf(g);
  // 하천형 이름(…천/…강)만 대상: '서호'(저수지)가 '서호천'에 붙는 일을 막는다.
  const parts = name.split(/[,，]/).map(p => p.trim()).filter(p => /(천|강)$/.test(p)).map(base);
  const tally = new Map();
  for (const r of rivers) {
    if (!parts.includes(base(r.name))) continue;
    if (r.bbox[2] < bb[0] || r.bbox[0] > bb[2] || r.bbox[3] < bb[1] || r.bbox[1] > bb[3]) continue;
    let inside = 0;
    for (const poly of r.polys) for (const ring of poly) { const xy = ring.xy; for (let i = 0; i < xy.length; i += 2) if (pointInGeometry(g, xy[i], xy[i + 1])) inside++; }
    if (inside) tally.set(riverKey(r.code), { river: r.name, key: riverKey(r.code), inside: (tally.get(riverKey(r.code))?.inside || 0) + inside });
  }
  found.push({ name, segmented: SEGMENT.test(name), rivers: [...tally.values()] });
}
const uses = new Map();
for (const f of found) for (const r of f.rivers) uses.set(r.key, (uses.get(r.key) || 0) + 1);
const links = {}, excluded = {};
for (const f of found) {
  if (!f.rivers.length) continue;
  const shared = f.rivers.filter(r => uses.get(r.key) > 1);
  // 같은 강의 다른 구간이 따로 조사구역인 경우(예: 동진강 + 동진강중류)도 큰 강으로 본다.
  const sibling = found.find(o => o !== f && f.rivers.some(r => { const n = o.name.replace(/\s/g, ''); return n.startsWith(r.river) && SEGMENT.test(n.slice(r.river.length)); }));
  if (sibling && !f.segmented) { excluded[f.name] = `같은 강의 다른 구간(${sibling.name})이 따로 조사구역(큰 강)`; continue; }
  if (f.segmented || shared.length) { excluded[f.name] = f.segmented ? '구간으로 나뉜 조사구역(큰 강)' : `같은 하천(${shared.map(r => r.river).join(', ')})이 여러 조사구역에 대응(큰 강)`; continue; }
  links[f.name] = f.rivers.map(({ river, key }) => ({ river, key }));
}
const out = { note: 'tools/build_river_links.mjs가 만든 파일. 하천형 조사구역 → 같은 하천의 하천구역(확장용). 규칙은 그 파일 머리말 참고.', boundaries: '231개소(20250103)', links, excluded };
fs.writeFileSync(new URL('data/nibr-river-links.json', root), JSON.stringify(out, null, 1) + '\n');
console.log('확장', Object.keys(links).length, '제외', Object.keys(excluded).length);
console.log(Object.entries(links).map(([k, v]) => `${k} → ${v.map(x => x.river).join('+')}`).join(', '));
console.log('제외:', Object.entries(excluded).map(([k, v]) => `${k}(${v})`).join(', '));
