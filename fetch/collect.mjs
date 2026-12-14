// 금리 현황판 데이터 수집 (깃허브 Actions·PC 공용, Node 20+)
// node fetch/collect.mjs [data/rates.json]
// 1금융(은행): 은행연합회 소비자포털 — 최근 6개월 공시를 받아 등락·추이를 만든다
// 2금융(저축은행·보험·신협): 금융감독원 금융상품한눈에 — 지난번 값(history)과 비교해 등락을 만든다
// 3금융(대부업)·기준금리 등: data/market.json (사람이 확인해서 적는 값)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const target = process.argv[2] || "data/rates.json";
const UA = { "User-Agent": "Mozilla/5.0 (rate-board)" };
const euc = new TextDecoder("euc-kr");
const strip = s => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const num = s => (/^-?\d+(\.\d+)?%?$/.test(s) ? parseFloat(s) : null);
const ym = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const r2 = v => (v == null ? null : Math.round(v * 100) / 100);
const avg = a => { const v = a.filter(x => x != null); return v.length ? r2(v.reduce((s, x) => s + x, 0) / v.length) : null; };

// ---------- 1금융: 은행연합회 ----------
const SHORT = { "NH농협은행": "NH농협", "신한은행": "신한", "우리은행": "우리", "SC제일은행": "SC제일", "하나은행": "하나", "IBK기업은행": "IBK기업",
  "KB국민은행": "KB국민", "한국씨티은행": "씨티", "Sh수협은행": "Sh수협", "iM뱅크(구 대구은행)": "iM뱅크", "BNK부산은행": "BNK부산", "광주은행": "광주",
  "제주은행": "제주", "전북은행": "전북", "BNK경남은행": "BNK경남", "케이뱅크": "케이뱅크", "카카오뱅크": "카카오뱅크", "토스뱅크": "토스뱅크", "한국산업은행": "산업" };
const KIND = { "케이뱅크": "인터넷", "카카오뱅크": "인터넷", "토스뱅크": "인터넷", "BNK부산": "지방", "광주": "지방", "제주": "지방", "전북": "지방", "BNK경남": "지방", "iM뱅크": "지방",
  "NH농협": "특수", "IBK기업": "특수", "Sh수협": "특수", "산업": "특수" };
// 사이트가 멈춰도 20초면 포기 (Actions가 몇 시간 걸리지 않게)
const get = (url, opt = {}) => fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });

const page = await get("https://portal.kfb.or.kr/compare/loan_household_new.php", { headers: UA });
const cookie = (page.headers.getSetCookie?.() || []).map(c => c.split(";")[0]).join("; ");
const p = euc.decode(await page.arrayBuffer());
const bankNames = [...p.matchAll(/name="BankName" id="BankName\d+" value="([^"]+)"/g)].map(m => m[1]);
if (!bankNames.length) throw new Error("은행 목록을 못 읽음");
const str = encodeURIComponent(bankNames.join("|"));

async function bankMonth(t) {
  const body = `year=${t.getFullYear()}&month=${t.getMonth() + 1}&opt_1=1&detail=0&str=${str}&select_new_balance=1`;
  const r = await get("https://portal.kfb.or.kr/compare/loan_household_new_search_result_new.php", {
    method: "POST", body,
    headers: { ...UA, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Referer: "https://portal.kfb.or.kr/compare/loan_household_new.php", "X-Requested-With": "XMLHttpRequest" }
  });
  const h = euc.decode(await r.arrayBuffer());
  if (!h.includes("resultList_ty02")) return null;
  const out = {};
  for (const tr of h.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const td = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => strip(m[1]));
    if (td.length < 12 || td[1] !== "대출금리") continue;
    const a = num(td[11]); if (a == null) continue;
    out[SHORT[td[0]] || td[0]] = { avg: a, bands: td.slice(2, 11).map(num) };
  }
  return Object.keys(out).length >= 5 ? out : null;
}

const now = new Date();
const months = []; // 최신부터
for (let k = 0; k < 9 && months.length < 6; k++) {
  const t = new Date(now.getFullYear(), now.getMonth() - k, 1);
  const d = await bankMonth(t);
  if (d) months.push({ month: ym(t), data: d });
}
if (!months.length) throw new Error("은행연합회 공시를 못 받음");
const liveLatest = months[0].month;
// 은행연합회는 최근 2개월만 보여주므로, 지난 달들은 rates.json의 bankHistory에 쌓아 둔다
let old = null;
if (existsSync(target)) { try { old = JSON.parse(readFileSync(target, "utf8")); } catch { old = null; } }
const hist = { ...(old?.bankHistory || {}) };
for (const m of months) hist[m.month] = Object.fromEntries(Object.entries(m.data).map(([n, v]) => [n, v.avg]));
const histMonths = Object.keys(hist).sort().slice(-12);
for (const k of Object.keys(hist)) if (!histMonths.includes(k)) delete hist[k];
for (const k of histMonths) if (!months.some(m => m.month === k)) months.push({ month: k, data: Object.fromEntries(Object.entries(hist[k]).map(([n, a]) => [n, { avg: a }])) });
months.sort((a, b) => b.month.localeCompare(a.month));
if (months.length < 2) throw new Error("비교할 전월 자료가 없음");
// 이번에 받은 최신 달이 쌓아 둔 기록보다 오래됐으면(일시 오류) 저장하지 않고 멈춤
if (months[0].month !== liveLatest) throw new Error(`최신 공시(${months[0].month})를 이번에 받지 못함 — 다음 실행 때 다시`);
const latest = months[0], prev = months[1];
const bank = Object.entries(latest.data).map(([name, v]) => {
  const before = prev.data[name]?.avg ?? null;
  return {
    name, kind: KIND[name] || "시중", rate: v.avg, prev: before,
    chg: before == null ? null : r2(v.avg - before),
    bands: v.bands, // [951~1000, 901~950, 851~900, 801~850, 751~800, 701~750, 651~700, 601~650, 600이하]
    spark: months.slice().reverse().map(m => m.data[name]?.avg ?? null)
  };
}).sort((a, b) => a.rate - b.rate);
console.log(`1금융 ${bank.length}곳 · 공시 ${latest.month} (비교 ${prev.month}) · 추이 ${months.length}개월`);

// ---------- 2금융: 금융상품한눈에 ----------
const base = "https://finlife.fss.or.kr/finlife/ldng/houseMrtg/list.do?menuNo=700007&pageIndex=1&pageUnit=3000&mrtgType=A&loanMoney=100000000&houseMoney=300000000&period=10&areaType=01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17&joinWay=1,2,3,4,5,9&listOrder=lendRateAsc&lendRateType%5B%5D=C&lendRateType%5B%5D=F&rpayType%5B%5D=S&rpayType%5B%5D=D1&rpayType%5B%5D=D2";
async function finRows(grp) {
  const html = await (await get(base + "&topFinGrpNo=" + grp, { headers: UA })).text();
  const rows = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => strip(m[1]));
    if (tds.length >= 8 && tds.some(t => /^\d+\.\d+%$/.test(t))) rows.push(tds);
  }
  return rows;
}
const sector = (n, tag) => tag ? "신협" : /저축은행/.test(n) ? "저축은행" : /(생명|손해|화재|해상)/.test(n) ? "보험" : null;
const shortName = n => n.replace(/주식회사\s*/g, "").replace(/\s+/g, "").replace(/생명보험$/, "생명").replace(/화재해상보험$/, "화재").replace(/해상화재보험$/, "해상").replace(/신용협동조합$/, "신협");
const by = {};
for (const [grp, tag] of [["030300,050000", ""], ["032000", "신협"]]) {
  for (const r of await finRows(grp)) {
    const [, co, , , , , mn, mx, av] = r;
    const sec = sector(co, tag); if (!sec) continue;
    const o = (by[sec + "|" + co] ||= { sec, name: shortName(co), min: null, max: null, avgs: [] });
    const a = num(mn), b = num(mx), c = num(av);
    if (a != null) o.min = o.min == null ? a : Math.min(o.min, a);
    if (b != null) o.max = o.max == null ? b : Math.max(o.max, b);
    if (c != null) o.avgs.push(c);
  }
}
const tier2 = Object.values(by).map(o => ({
  sector: o.sec, name: o.name, min: o.min, max: o.max,
  avg: o.avgs.length ? Math.min(...o.avgs) : null // 전월 평균금리(가장 낮은 상품)
}));
const cnt = s => tier2.filter(o => o.sector === s).length;
// 업권마다 따로 검사 (한쪽 요청만 실패해 통째로 빠진 채 저장되는 것 방지)
for (const [s, minN] of [["저축은행", 10], ["보험", 5], ["신협", 100]])
  if (cnt(s) < minN) throw new Error(`2금융 ${s} 행이 너무 적음 ${cnt(s)} (최소 ${minN})`);
console.log(`2금융 저축은행 ${cnt("저축은행")} · 보험 ${cnt("보험")} · 신협 ${cnt("신협")}`);

// ---------- 지표: COFIX (은행연합회, 월간 + 주간 단기) ----------
let cofix = null;
try {
  const ch = euc.decode(await (await get("https://portal.kfb.or.kr/fingoods/cofix.php", { headers: UA })).arrayBuffer());
  const t = ch.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const monthly = [...t.matchAll(/(\d{4})\/(\d{2})\/(\d{2}) (\d{4})\/(\d{2}) (\d+\.\d+) (\d+\.\d+) (\d+\.\d+)/g)]
    .map(m => ({ date: `${m[1]}-${m[2]}-${m[3]}`, month: `${m[4]}-${m[5]}`, newAmt: +m[6], balance: +m[7], newBalance: +m[8] }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const weekly = [...t.matchAll(/(\d{4})\/(\d{2})\/(\d{2}) (\d{4})\/(\d{2})\/(\d{2}) ~ (\d{4})\/(\d{2})\/(\d{2}) (\d+\.\d+)/g)]
    .map(m => ({ date: `${m[1]}-${m[2]}-${m[3]}`, rate: +m[10] })).sort((a, b) => a.date.localeCompare(b.date));
  const nx = t.match(/다음 공시일 : (\d{4})\. (\d{2})\. (\d{2})\./);
  if (monthly.length >= 2) cofix = { monthly, weekly, next: nx ? `${nx[1]}-${nx[2]}-${nx[3]}` : null };
  console.log(`COFIX 월 ${monthly.length}개 · 단기 ${weekly.length}개`);
} catch (e) { console.error("COFIX 실패(건너뜀):", e.message); }
if (!cofix && existsSync(target)) cofix = old?.cofix || null;

// ---------- 지난 값과 비교 ----------
const ymd = d => `${ym(d)}-${String(d.getDate()).padStart(2, "0")}`;
const today = ymd(now);
const key = o => o.sector + "|" + o.name;
// 2금융 비교 기준은 회사마다 따로: [값, 기준('avg'|'min'), 그 값을 확인한 날]
// 값이 바뀌면 직전 값이 새 기준이 되고, 그대로면 기존 기준 유지(→ 보합 0)
// 기준 종류가 다르면(취급평균 ↔ 공시최저) 비교하지 않음(null)
const lastSnap = {};
for (const o of old?.tier2 || []) lastSnap[key(o)] = o;
const sameAsLast = old && JSON.stringify((old.tier2 || []).map(o => [key(o), o.min, o.max, o.avg]).sort()) ===
  JSON.stringify(tier2.map(o => [key(o), o.min, o.max, o.avg]).sort());
const basisOf = o => (o.avg != null ? "avg" : "min");
const oldRefs = old?.tier2Ref || {};
const tier2Ref = {};
for (const o of tier2) {
  const k = key(o), cur = o.avg ?? o.min, basis = basisOf(o), prevItem = lastSnap[k];
  let ref = Array.isArray(oldRefs[k]) ? oldRefs[k] : null;
  if (prevItem) {
    const pv = prevItem.avg ?? prevItem.min, pb = basisOf(prevItem);
    if (pv !== cur || pb !== basis) ref = [pv, pb, old.checked || old.updated];
    else if (!ref) ref = [pv, pb, old.tier2RefDate || old.checked || old.updated]; // 예전 형식에서 옮겨오기
  }
  if (ref) tier2Ref[k] = ref;
  o.chg = ref && ref[1] === basis && cur != null ? r2(cur - ref[0]) : null;
  o.refDate = ref ? ref[2] : null;
  o.isNew = !!old && !prevItem;
}
const refDates = tier2.map(o => o.refDate).filter(Boolean).sort();
const refDate = refDates.length ? refDates[0] : null; // 가장 오래된 비교 기준일
tier2.sort((a, b) => (a.avg ?? a.min) - (b.avg ?? b.min));

// 업권 평균은 실제 취급 평균(avg)이 있는 회사만으로 (공시 최저금리와 섞으면 낮게 나옴)
const sectorAvg = s => avg(tier2.filter(o => o.sector === s && o.avg != null).map(o => o.avg));
// 은행 평균의 등락·추이는 '비교하는 달 모두 자료가 있는 은행'끼리만 (토스뱅크처럼 새로 생긴 곳이 섞이면 틀어짐)
const both = bank.filter(b => b.prev != null);
const common = bank.map(b => b.name).filter(n => months.every(m => m.data[n]?.avg != null));
const sparkSet = common.length >= 5 ? common : null;
const summary = {
  bank: avg(bank.map(b => b.rate)),
  bankPrev: avg(bank.map(b => b.prev)),
  bankChg: both.length ? r2(avg(both.map(b => b.rate)) - avg(both.map(b => b.prev))) : null,
  bankChgBasis: both.length, // 등락 계산에 쓴 은행 수
  savings: sectorAvg("저축은행"), insurance: sectorAvg("보험"), shinhyup: sectorAvg("신협"),
  bankSpark: months.slice().reverse().map(m => avg(Object.entries(m.data).filter(([n]) => !sparkSet || sparkSet.includes(n)).map(([, v]) => v.avg))),
  bankMonths: months.slice().reverse().map(m => m.month)
};

const changed = !old || old.bankMonth !== latest.month || JSON.stringify(old.bank) !== JSON.stringify(bank) || !sameAsLast
  || JSON.stringify(old.cofix) !== JSON.stringify(cofix);
const data = {
  updated: changed ? today : (old.updated || today), checked: today,
  bankMonth: latest.month, bankPrevMonth: prev.month,
  summary, cofix, bank, tier2, tier2Ref, tier2RefDate: refDate, bankHistory: hist
};
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(data, null, 1));
console.log(changed ? `저장 — 금리 변동 있음 (${today})` : `저장 — 변동 없음, 확인 날짜만 ${today}`);
