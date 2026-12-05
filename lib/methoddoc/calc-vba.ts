import { calcSheets, roundDigits, sheetsByUnit, type CalcContract, type CalcSheet, type CalcSheets, type Node } from "./calc";
import { STEPS, calcPython, pyName, pythonScript, sheetParts } from "./calc-py";
import { calcWorkbook } from "./calc-xlsx";
import { zipStore } from "./docx";
import { rateTable, type MethodSpec } from "./spec";

/**
 * 보험료 계산 → 엑셀 VBA 모듈(.bas). 파이썬 일괄 산출(calc-py.ts)과 **같은 원천 · 같은 차례**다 —
 * 읽어 둔 식(CalcColumn.eq)의 AST 를 VBA 식으로 옮기고, 산출 단계(모듈)마다 Sub 하나를 둔다.
 *   l_{x+t+1} = l_{x+t} × ( 1 − Q_{x+t} )   →   s_l(t + 1) = (s_l(t) * (1# - s_Q(t)))
 *   N_{x+t}   = Σ_{u≥t} D_{x+u}             →   For sv1 = …: sum1 = sum1 + PfAt(s_D, sv1): Next
 * 모양은 이 PC 의 보험료 산출 VBA(PremiaFlow 형식)를 따른다 — 머리 주석 · Option Explicit · `' === 카드 이름 ===` 구역 ·
 * ReDim (0 To n) · For … Next · 결과는 ws.Cells(r, c).Value · 도움 함수는 Pf* 로 맨 뒤에.
 * 값(계약·기초율·위험률 표)만 자료이고 나머지는 모두 식이다. tests/calc-vba.test.ts 가 VBScript 로 바꿔 돌려 앱과 같은 보험료인지 확인한다.
 * 엑셀이 읽는 .bas 는 시스템 코드 페이지(한국어 Windows = CP949)라 그 글자표에 없는 글자는 바꿔 쓴다(vbaBytes).
 */
export const VBA_MODULE = "LifeCalc";

type Col = CalcSheet["cols"][number];
type Sc = CalcSheet["scalars"][number];

/** 산출 단계 → 카드 코드 (구역 제목 `' === S01 유지자 ===`) */
const CARD: Record<string, string> = { basis: "M03", rates: "M04", cond: "M01", surv: "S01", ben: "B01", cover: "B02", pay: "M07", prem: "M07", res: "M08", risk: "S01", parts: "M07", av: "M08", refund: "M08" };

/** 엔진의 기호 → VBA 변수 (계약·기초율 — 담보마다 다른 n · m · α_P · j^{공시} 는 Calc_i 가 다시 넣는다) */
const ENGINE: Record<string, string> = {
  v: "v_disc", i: "i_rate", k: "k_freq", x: "x_age", ρ: "rho", n: "n_term", m: "m_pay",
  "α_S": "alpha_S", "α_P": "alpha_P", "β_S": "beta_S", "β_G": "beta_G", "β′": "beta_prime", γ: "gamma", α: "alpha", β: "beta", "α′": "alpha_prime",
  "j^{공시}": "j_pub", 보장금액: "S_won", 기본보험료: "base_premium",
};
/** 계산 표 입력 칸 이름(CalcInput.name) → VBA 변수 */
const INPUT_VAR: Record<string, string> = {
  x_age: "x_age", sum_assured: "sum_assured", n_term: "n_term", m_pay: "m_pay", k_freq: "k_freq", i_rate: "i_rate", i_std: "i_std", S_mult: "S_mult",
  alphaS: "alpha_S", alphaP: "alpha_P", betaS: "beta_S", betaG: "beta_G", betaPrime: "beta_prime", gamma: "gamma", alpha: "alpha", beta: "beta", alphaPrime: "alpha_prime",
  j_pub: "j_pub", base_premium: "base_premium", S_won: "S_won",
};
const ENGINE_VARS = ["x_age", "sum_assured", "k_freq", "i_rate", "v_disc", "i_std", "rho", "n_term", "m_pay", "S_mult", "S_amt",
  "alpha_S", "alpha_P", "beta_S", "beta_G", "beta_prime", "gamma", "alpha", "beta", "alpha_prime", "j_pub", "S_won", "base_premium"];
const RS1 = ["rsN", "rsM", "rsAmt", "rsNstar", "rsPVB", "rsP", "rsG1", "rsPer100k", "rsPrem", "rsPrisk", "rsMat", "rsMatRatio"];
const RS2 = ["rsV", "rsW", "rsRatio", "rsAV", "rsPaid"];
const HELPERS = ["PfDiv", "PfEq", "PfLe", "PfGe", "PfLt", "PfGt", "PfMin2", "PfMax2", "PfIf", "PfRoundHU", "PfIdx", "PfAt", "PfSheet", "PfName", "PfSame"];

// ── 이름 ─────────────────────────────────────────────────────────────────────
/** 파이썬 이름에 남은 한글 → 영문 (VBA 이름은 영문이라야 어느 PC 에서나 읽힌다) */
const KO: [string, string][] = [["미발생사망", "nooccdeath"], ["일반사망", "gendeath"], ["발생", "occ"], ["생존", "live"], ["사망", "death"], ["종국", "ult"]];
function ascii(sym: string): string {
  let s = pyName(sym);
  for (const [k, v] of KO) s = s.split(k).join(v);
  return s.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "x";
}

/** VBA 는 이름의 대소문자를 가리지 않는다 — d 와 D 가 한 이름이 되지 않게 뒤에 _2 를 붙인다 */
class Names {
  private by = new Map<string, string>();
  private used = new Set<string>();
  reserve(xs: string[]) { for (const x of xs) this.used.add(x.toLowerCase()); }
  get(key: string, want: string): string {
    const hit = this.by.get(key);
    if (hit) return hit;
    let nm = want, i = 2;
    while (this.used.has(nm.toLowerCase())) nm = `${want}_${i++}`;
    this.used.add(nm.toLowerCase());
    this.by.set(key, nm);
    return nm;
  }
}

// ── 수 ───────────────────────────────────────────────────────────────────────
const num15 = (x: number) => String(Number(x.toPrecision(15))).replace("e", "E");
/** 수 → VBA 글자. 정수는 `N#`(Long 넘침 막기), VBA 는 15자리까지만 읽으므로 더 긴 수는 (앞 15자리 + 나머지) */
export function vbaNum(v: number): string {
  if (!Number.isFinite(v)) return "0#";
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return `${v}#`;
  const a = Number(v.toPrecision(15));
  if (a === v) return num15(v);
  const lo = v - a;
  return lo < 0 ? `(${num15(a)} - ${num15(-lo)})` : `(${num15(a)} + ${num15(lo)})`;
}
const litE = (v: number) => { const s = vbaNum(v); return s.startsWith("-") ? `(${s})` : s; };
const str = (s: string) => `"${s.replace(/"/g, '""')}"`;

// ── 식 → VBA ────────────────────────────────────────────────────────────────
interface Env { series: Map<string, string>; scalars: Map<string, string>; extra: Map<string, string>; warn: (m: string) => void }
/** ser — 계열 식(t 가 경과연수)인지 · sums — Σ 의 변수 → 반복 변수 · pre — 식보다 먼저 둘 문장(Σ 반복·긴 식 나누기) */
interface Cx { env: Env; ser: boolean; sums: Map<string, string>; pre: string[]; locals: string[]; ctr: { n: number } }

const OP: Record<string, string> = { "+": "+", "−": "-", "×": "*" };
const CMP: Record<string, string> = { "=": "PfEq", "≤": "PfLe", "≥": "PfGe", "<": "PfLt", ">": "PfGt" };

/** 긴 식은 앞 줄의 임시 변수로 — VBA 한 줄은 1,023자까지다 */
function hoist(s: string, c: Cx): string {
  if (s.length <= 120) return s;
  const nm = `tmp${++c.ctr.n}`;
  c.locals.push(`${nm} As Double`);
  c.pre.push(`${nm} = ${s}`);
  return nm;
}

/** 식(AST) → VBA 식. 엔진과 같은 규칙: 0 으로 나누면 0 · 비교는 1/0 · 표 밖의 자리는 0 · if 는 PfIf(값을 모두 세운 뒤 고른다 — 앞의 둘 덕에 어느 쪽도 멈추지 않는다) */
function vb(node: Node, c: Cx): string {
  const sub = (x: Node) => hoist(vb(x, c), c);
  switch (node.t) {
    case "num": return litE(node.v);
    case "neg": return `(-${sub(node.a)})`;
    case "bin": {
      const a = sub(node.a), b = sub(node.b);
      if (node.op === "/") return `PfDiv(${a}, ${b})`;
      if (node.op === "^") return `(${a} ^ ${b})`;
      if (CMP[node.op]) return `${CMP[node.op]}(${a}, ${b})`;
      return `(${a} ${OP[node.op] ?? "+"} ${b})`;
    }
    case "call": {
      const args = node.args.map(sub);
      if (node.f === "if") return `PfIf(${args[0]}, ${args[1] ?? "0#"}, ${args[2] ?? "0#"})`;
      if (node.f === "min" || node.f === "max") {
        const f = node.f === "min" ? "PfMin2" : "PfMax2";
        return args.slice(1).reduce((acc, x) => hoist(`${f}(${acc}, ${x})`, c), args[0]);
      }
      if (node.f.startsWith("round")) return `PfRoundHU(${args[0]}, ${roundDigits(node.f)})`;
      c.env.warn(`함수 ${node.f}`);
      return "0#";
    }
    case "sum": {
      const from = sub(node.from), to = sub(node.to);
      const k = ++c.ctr.n, acc = `sum${k}`, sv = `sv${k}`;
      c.locals.push(`${acc} As Double`, `${sv} As Long`);
      const inner: Cx = { ...c, sums: new Map(c.sums).set(node.v, sv), pre: [] };
      const body = vb(node.body, inner);
      c.pre.push(`${acc} = 0#`, `For ${sv} = PfIdx(${from}) To PfIdx(${to})`, ...inner.pre.map((l) => `    ${l}`), `    ${acc} = ${acc} + ${body}`, `Next ${sv}`);
      return acc;
    }
    case "ref": {
      const { name } = node, e = c.env;
      if (name === "CSV") return "0#";                    // 저해지형의 해지급부 현가 — 이 앱은 0 으로 둔다
      if (node.idx === undefined) {
        const sv = c.sums.get(name);
        if (sv) return sv;
        if (name === "t" || name === "u") return c.ser ? "t" : "0#";
        const s = ENGINE[name] ?? e.extra.get(name) ?? e.scalars.get(name);
        if (s) return s;
        const arr = e.series.get(name);
        if (arr) return `${arr}(0)`;
        e.warn(`기호 ${name}`);
        return "0#";
      }
      const arr = e.series.get(name);
      if (!arr) { e.warn(`계열 ${name}`); return "0#"; }
      const ix = node.idx;
      if (c.ser && ix.t === "ref" && ix.name === "t" && !ix.idx && !c.sums.has("t")) return `${arr}(t)`;
      return `PfAt(${arr}, ${hoist(vb(ix, c), c)})`;
    }
  }
}

/** 식이 부르는 이름 전부 */
function refsOf(node: Node | undefined, out: string[] = []): string[] {
  if (!node) return out;
  if (node.t === "ref") { if (node.name !== "CSV") out.push(node.name); refsOf(node.idx, out); }   // CSV 는 0 으로 옮긴다(vb)
  else if (node.t === "bin") { refsOf(node.a, out); refsOf(node.b, out); }
  else if (node.t === "neg") refsOf(node.a, out);
  else if (node.t === "call") node.args.forEach((x) => refsOf(x, out));
  else if (node.t === "sum") { refsOf(node.from, out); refsOf(node.to, out); refsOf(node.body, out); }
  return out;
}

// ── 글자표 (CP949) ──────────────────────────────────────────────────────────
let CP949: Map<string, number> | undefined;
/** 한국어 Windows 의 코드 페이지 — 글자 → 2바이트(앞 × 256 + 뒤). 처음 한 번 TextDecoder 로 만든다 */
function cp949(): Map<string, number> {
  if (CP949) return CP949;
  const pairs: number[] = [];
  const buf: number[] = [];
  for (let a = 0x81; a <= 0xfe; a++) for (let b = 0x41; b <= 0xfe; b++) { pairs.push(a * 256 + b); buf.push(a, b, 0x0a); }
  const out = new TextDecoder("euc-kr").decode(new Uint8Array(buf)).split("\n");
  CP949 = new Map();
  pairs.forEach((p, i) => { const ch = out[i]; if (ch && ch.length === 1 && ch !== "�" && !CP949!.has(ch)) CP949!.set(ch, p); });
  return CP949;
}
const SWAP: Record<string, string> = { "—": "-", "–": "-", "−": "-", "‐": "-", "‑": "-", "═": "=", "’": "'", "‘": "'", "“": '"', "”": '"' };
/** CP949 에 없는 글자를 바꿔 쓴다 — 대시는 -, 아래첨자는 NFKC(₁ → 1), 그래도 없으면 ? */
function cpSafe(s: string): string {
  const map = cp949();
  let out = "";
  for (const ch of s) {
    if (ch.charCodeAt(0) < 0x80 || map.has(ch)) { out += ch; continue; }
    if (SWAP[ch]) { out += SWAP[ch]; continue; }
    const k = ch.normalize("NFKC");
    out += [...k].every((x) => x.charCodeAt(0) < 0x80 || map.has(x)) ? k : "?";
  }
  return out;
}
/** .bas 바이트 — CP949. 엑셀(VBE)의 [파일 가져오기]가 이 코드 페이지로 읽는다 */
export function vbaBytes(text: string): Uint8Array {
  const map = cp949();
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 0x80) out.push(c);
    else { const p = map.get(ch); if (p === undefined) out.push(0x3f); else out.push(p >> 8, p & 0xff); }
  }
  return new Uint8Array(out);
}

// ── 모듈 만들기 ─────────────────────────────────────────────────────────────
const BAR = `' ${"=".repeat(64)}`;
const cm = (s: string) => s.split("\n").map((l) => `' ${l}`.slice(0, 900));
const head = (title: string, kind: string) => {
  const s = STEPS[kind];
  return [BAR, `' ■ ${title}`, `'   하는 일    : ${s.does}`, `'   받는 값    : ${s.takes}`, `'   내는 값    : ${s.gives}`, `'   산출방법서 : ${s.doc}`, BAR];
};
const ind = (xs: string[], n = 1) => xs.map((l) => (l ? `${"    ".repeat(n)}${l}` : l));
/** 이름 여럿을 Dim 한 줄씩 — 한 줄이 너무 길지 않게 */
const dims = (xs: string[], as: string) => {
  const out: string[] = [];
  for (let i = 0; i < xs.length; i += 6) out.push(`Dim ${xs.slice(i, i + 6).map((x) => `${x}${as}`).join(", ")}`);
  return out;
};

interface Block { lines: string[]; locals: string[] }

/**
 * 지금 조건·계약의 계산을 엑셀 VBA 모듈 글로. warnings — 옮기지 못한 기호(0 으로 둔 것). 비어 있어야 앱과 같은 값을 낸다.
 * 진입점: LifeCalc_Run(계산 + [VBA 결과] 시트) · LifeCalc_Compute(계산만 — 결과는 rs* 배열)
 */
export function calcVba(spec: MethodSpec, contract: CalcContract, calc: CalcSheets = calcSheets(spec, contract)): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const sheets = calc.sheets.filter((s) => !s.error);
  const sav = !!spec.savings;
  const K = Math.max(1, sheets.length);
  const NMAX = Math.max(1, ...sheets.map((s) => s.n));
  const sex = contract.sex === "F" ? "F" : "M";
  const names = new Names();
  names.reserve([...ENGINE_VARS, ...RS1, ...RS2, "rsUnit", "rsName", ...HELPERS, "t", "PF_K", "PF_NMAX", "LifeCalc_Run", "LifeCalc_Compute", "LifeCalc_Write", "LoadRates"]);
  const arrays = new Set<string>(), scalars = new Set<string>();
  const ctr = { n: 0 };
  const first = sheets[0];

  // 사업비 가운데 이름이 따로 있는 것(조건에 더한 사업비 기호)
  const extra = new Map<string, string>();
  for (const it of first?.inputs ?? []) if (it.sym && !ENGINE[it.sym]) { const nm = names.get(`e:${it.sym}`, ascii(it.sym)); extra.set(it.sym, nm); scalars.add(nm); }

  // 위험률 표 — 쓰는 것만(이름으로 찾는다, 파이썬과 같다). 적용해지율 w 처럼 표가 없는 것은 값으로
  const tableOf = new Map<string, { tb: string; proc: string; ages: number[]; values: number[]; source: string }>();
  for (const s of sheets) for (const col of s.cols) {
    if (col.kind !== "rate" || col.sym === "w" || tableOf.has(col.label)) continue;
    const r = spec.rates.find((x) => x.name === col.label);
    const t = r && rateTable(r, sex);
    if (!r || !t?.ages.length) continue;
    const id = ascii(r.id);
    tableOf.set(col.label, { tb: names.get(`tb:${r.id}`, `tb_${id}`), proc: names.get(`lr:${r.id}`, `LoadRate_${id}`), ages: t.ages, values: t.values, source: r.source ?? "" });
  }

  const subs: string[] = [];
  const calls: string[] = [];
  /** 단계 하나 → Sub (길면 나눈다 — VBA 프로시저는 64KB 까지) */
  const stepSubs = (base: string, kind: string, title: string, blocks: Block[]): string[] => {
    const out: string[] = [];
    let cur: Block[] = [], size = 0, part = 1;
    const flush = () => {
      if (!cur.length && part > 1) return;
      const nm = part === 1 ? base : `${base}_${part}`;
      const locals = [...new Set(cur.flatMap((b) => b.locals))];
      out.push(nm);
      subs.push([...(part === 1 ? head(title, kind) : []), `Private Sub ${nm}()`, `    Dim t As Long`, ...ind(dims(locals.map((x) => x.split(" As ")[0]), " As Double").map((l) => l.replace(/(sv\d+) As Double/g, "$1 As Long"))),
        `    ' === ${CARD[kind] ?? ""} ${STEPS[kind].name}${part > 1 ? ` (${part})` : ""} ===`, ...ind(cur.flatMap((b) => [...b.lines, ""])), "End Sub", ""].join("\n"));
      cur = []; size = 0; part++;
    };
    for (const b of blocks) {
      const len = b.lines.reduce((a, l) => a + l.length + 6, 0);
      if (size && size + len > 30000) flush();
      cur.push(b); size += len;
    }
    flush();
    return out;
  };

  sheets.forEach((s, si) => {
    const i = si + 1, tag = `담보 ${i}. ${s.name}`;
    const env: Env = { series: new Map(), scalars: new Map(), extra, warn: (m) => { if (!warnings.includes(`${s.name}: ${m}`)) warnings.push(`${s.name}: ${m}`); } };
    for (const col of s.cols) { const nm = names.get(`a:${col.sym}`, `${col.kind === "rate" ? "r" : "s"}_${ascii(col.sym)}`); env.series.set(col.sym, nm); arrays.add(nm); }
    for (const sc of [...s.scalars.map((x) => x.sym), "G₁", "G_10만"]) { const nm = names.get(`k:${sc}`, `k_${ascii(sc)}`); env.scalars.set(sc, nm); scalars.add(nm); }
    const colBlock = (col: Col): Block => {
      const nm = env.series.get(col.sym)!;
      const top = [`' ▶ ${nm} - ${col.sym} ${col.label}`, ...cm(col.formula)];
      if (!col.eq) return { lines: [...top, `ReDim ${nm}(0 To n_term)`, ...col.values.map((v, t) => `${nm}(${t}) = ${vbaNum(v)}`)], locals: [] };
      const c: Cx = { env, ser: true, sums: new Map(), pre: [], locals: [], ctr };
      const expr = vb(col.eq.expr, c);
      const off = col.offset;
      return { locals: c.locals, lines: [...top, `ReDim ${nm}(0 To n_term)`,
        ...(off ? [`${nm}(0) = ${vbaNum(col.init ?? col.values[0] ?? 0)}   ' 첫 해(t = 0)의 값에서 시작한다`, `For t = 0 To n_term - 1   ' 한 해씩 - 앞 해의 값으로 다음 해의 값을 만든다`] : [`For t = 0 To n_term   ' 경과연수 t = 0 ... n 마다 (나이 x + t)`]),
        ...ind([...c.pre, `${nm}(t${off ? ` + ${off}` : ""}) = ${expr}`]), "Next t"] };
    };
    const scBlock = (sc: Sc): Block => {
      const nm = env.scalars.get(sc.sym)!;
      const top = [`' ▶ ${nm} - ${sc.sym} ${sc.label}`, ...cm(sc.formula)];
      if (!sc.eq) return { lines: [...top, `${nm} = ${vbaNum(sc.value)}   ' 앱이 계산한 값`], locals: [] };
      const c: Cx = { env, ser: false, sums: new Map(), pre: [], locals: [], ctr };
      const expr = vb(sc.eq.expr, c);
      return { lines: [...top, ...c.pre, `${nm} = ${expr}`], locals: c.locals };
    };
    const { rates, discount, steps } = sheetParts(s);
    // 조건 — 위험률 계열(표에서 이 담보의 기간만큼) · 현가율
    const condBlocks: Block[] = [...rates.map((col): Block => {
      const nm = env.series.get(col.sym)!, t = tableOf.get(col.label);
      if (!t || col.sym === "w") return { lines: [`' ▶ ${nm} - ${col.sym} ${col.label} (${col.formula})`, `ReDim ${nm}(0 To n_term)`, ...col.values.map((v, k) => `${nm}(${k}) = ${vbaNum(v)}`)], locals: [] };
      return { lines: [`' ▶ ${nm} - ${col.sym} ${col.label} (위험률 표 ${t.tb} 에서 가입나이부터, 표에 없는 나이는 0)`, `ReDim ${nm}(0 To n_term)`, `For t = 0 To n_term`, `    ${nm}(t) = PfAt(${t.tb}, x_age + t)`, "Next t"], locals: [] };
    }), ...discount.map((col): Block => {
      const nm = env.series.get(col.sym)!, half = col.sym.includes("½");
      return { lines: [`' ▶ ${nm} - ${col.sym} ${col.formula}`, `ReDim ${nm}(0 To n_term)`, `For t = 0 To n_term`, `    ${nm}(t) = v_disc ^ ${half ? "(t + 0.5)" : "t"}`, "Next t"], locals: [] };
    })];
    const order = sav ? ["risk", "parts", "av", "refund"] : ["surv", "ben", "cover", "pay", "prem", ...(steps.res.cols.length ? ["res"] : [])];
    const procs = [...stepSubs(`C${i}_cond`, "cond", `${STEPS.cond.name} - ${tag}`, condBlocks)];
    // 값은 부르기 전에 세워 둔다 — 뒤 단계의 값을 부르는 항목(해지급부 현가 CSV 가 W^{표준} 을 부르는 것 등)은 그 단계로 미루고, 단계 안은 의존 차례로
    type It = { sym: string; stage: number; deps: string[]; block: () => Block };
    const items: It[] = order.flatMap((kind, k) => {
      const st = steps[kind];
      const cols = st.cols.map((x): It => ({ sym: x.sym, stage: k, deps: refsOf(x.eq?.expr), block: () => colBlock(x) }));
      const scs = st.scalars.map((x): It => ({ sym: x.sym, stage: k, deps: refsOf(x.eq?.expr), block: () => scBlock(x) }));
      return sav ? [...cols, ...scs] : [...scs, ...cols];
    });
    const bySym = new Map(items.map((x) => [x.sym, x]));
    const eff = new Map<It, number>();
    const stageOf = (x: It, seen = new Set<It>()): number => {
      if (eff.has(x)) return eff.get(x)!;
      seen.add(x);
      const v = Math.max(x.stage, ...x.deps.map((d) => bySym.get(d)).filter((y): y is It => !!y && y !== x && !seen.has(y)).map((y) => stageOf(y, seen)));
      eff.set(x, v);
      return v;
    };
    order.forEach((kind, k) => {
      const left = items.filter((x) => stageOf(x) === k), done = new Set<string>(), blocks: Block[] = [];
      while (left.length) {   // 앞 차례를 지키며, 부르는 값이 모두 선 첫 항목부터
        const j = Math.max(0, left.findIndex((x) => x.deps.every((d) => d === x.sym || done.has(d) || !left.some((y) => y.sym === d))));
        const [x] = left.splice(j, 1);
        done.add(x.sym); blocks.push(x.block());
      }
      if (blocks.length) procs.push(...stepSubs(`C${i}_${kind}`, kind, `${STEPS[kind].name} - ${tag}`, blocks));
    });
    // 담보 하나 — 기간 · 보장금액을 넣고 단계를 차례로 부른 뒤 결과를 rs* 에 적는다
    const inp = (name: string) => s.inputs.find((x) => x.name === name);
    const per = s.inputs.filter((x) => x.perBenefit && x.name && INPUT_VAR[x.name] && typeof x.value === "number");
    const sc = (sym: string) => env.scalars.get(sym) && s.scalars.some((x) => x.sym === sym) ? env.scalars.get(sym)! : "0#";
    const ser = (sym: string) => (s.cols.some((x) => x.sym === sym) ? env.series.get(sym) : undefined);
    const has = (sym: string) => s.scalars.some((x) => x.sym === sym);
    const yearly = (pairs: [string, string | undefined][]) => pairs.filter(([, a]) => a).map(([rs, a]) => `    ${rs}(${i}, t) = ${a}(t)`);
    const body = sav ? [
      `rsNstar(${i}) = ${sc("N*")}`, `rsPVB(${i}) = ${sc("PVB")}`, `rsP(${i}) = ${sc("P")}`, `rsPrisk(${i}) = ${sc("P^{위험}")}`,
      ...(ser("W") ? [`rsMat(${i}) = PfRoundHU(${ser("W")}(n_term) * base_premium, 0)   ' 만기환급금(원)`] : []),
      ...(ser("W") && ser("납입누계") ? [`rsMatRatio(${i}) = PfDiv(${ser("W")}(n_term), ${ser("납입누계")}(n_term))`] : []),
      `For t = 0 To n_term`, ...yearly([["rsAV", ser("AV")], ["rsW", ser("W")], ["rsPaid", ser("납입누계")], ["rsRatio", ser("환급률")]]), "Next t",
    ] : [
      `rsNstar(${i}) = ${sc("N*")}`, `rsPVB(${i}) = ${sc("PVB")}`, `rsP(${i}) = ${sc("P")}`,
      ...(has("G₁") ? [] : [`${env.scalars.get("G₁")} = PfRoundHU(${sc("G")}, 6)   ' 1원당 6자리 (식이 없어 앱의 규칙으로)`]),
      ...(has("G_10만") ? [] : [`${env.scalars.get("G_10만")} = PfRoundHU(${env.scalars.get("G₁")} * 100000#, 0)   ' 10만원당 (식이 없어 앱의 규칙으로)`]),
      `rsG1(${i}) = ${env.scalars.get("G₁")}`, `rsPer100k(${i}) = ${env.scalars.get("G_10만")}`,
      `' 담보 보험료(원) = 10만원당 × (보장금액 ÷ 10만), 10원 미만 버림`,
      `rsPrem(${i}) = Int(rsPer100k(${i}) * S_amt / 1000000# + 1E-09) * 10#`,
      `For t = 0 To n_term`, ...yearly([["rsV", ser("V")], ["rsW", ser("W")], ["rsRatio", ser("환급률")]]), "Next t",
    ];
    subs.push([
      BAR, `' ■ ${tag} (${s.unit} · ${s.group})`, `'   담보 하나를 독립된 소형 상품으로 본다 - 보장기간 n 과 납입기간 m 은 이 담보의 것`, BAR,
      `Private Sub Calc_${i}()`, `    Dim t As Long`,
      ...ind([
        `' === ${tag} - 조건 ===`,
        ...per.map((x) => `${INPUT_VAR[x.name!]} = ${vbaNum(x.value as number)}   ' ${x.label}${x.note ? ` - ${x.note}` : ""}`),
        sav ? `S_amt = S_won   ' 보장금액(원)` : s.multiple !== undefined && !s.base ? `S_amt = sum_assured * S_mult   ' 보장금액(원) = 가입금액 × 배수` : `S_amt = ${vbaNum(s.amount)}   ' 보장금액(원)${s.base ? " - 이 계약 단위 정액 보장의 1회 보험료 합 × 배수" : ""}`,
        ...(inp("alphaP") && !per.some((x) => x.name === "alphaP") ? [`alpha_P = ${vbaNum(inp("alphaP")!.value as number)}`] : []),
        ...(inp("n_term") ? [] : [`n_term = ${s.n}   ' 보험기간`]),
        ...(inp("m_pay") ? [] : [`m_pay = ${s.m}   ' 납입기간${s.m === s.n ? " (전기납)" : ""}`]),
        `' === 단계를 차례로 ===`, ...procs, "",
        `' === ${tag} - 결과 ===`,
        `rsUnit(${i}) = ${str(s.unit)}`, `rsName(${i}) = ${str(s.name)}`, `rsN(${i}) = n_term`, `rsM(${i}) = m_pay`, `rsAmt(${i}) = S_amt`,
        ...body,
      ]),
      "End Sub", "",
    ].join("\n"));
    calls.push(`Calc_${i}`);
  });

  // 공통 계약·기초율 — 첫 담보의 입력에서(담보마다 다른 것은 Calc_i 가 다시 넣는다)
  const common = (first?.inputs ?? []).filter((x) => x.name && INPUT_VAR[x.name] && !x.perBenefit && typeof x.value === "number");
  const product = spec.meta.productName || "상품";
  const units = sheetsByUnit({ ...calc, sheets }).filter((u) => u.sheets.length);
  const idxOf = (s: CalcSheet) => sheets.indexOf(s) + 1;
  const contractLine = sav
    ? `계약: ${sex === "F" ? "여" : "남"} ${contract.age}세 · 월 기본보험료 ${(contract.basePremium ?? 0).toLocaleString("en-US")}원 · 전기납 월납`
    : `계약: ${sex === "F" ? "여" : "남"} ${contract.age}세 · 가입금액 ${(contract.sumAssured ?? 1e8).toLocaleString("en-US")}원 · 납입주기 k=${contract.freq} · 납입기간 ${contract.payYears}년`;

  const write = sav ? [
    `ws.Cells(r, 1).Resize(1, 8).Value = Array("예시", "보험기간 n", "N*", "PVB", "P", "위험보험료 (1원당)", "만기환급금(원)", "만기환급률")`,
    `For i = 1 To PF_K`, `    r = r + 1`,
    `    ws.Cells(r, 1).Resize(1, 8).Value = Array(rsName(i), rsN(i), rsNstar(i), rsPVB(i), rsP(i), rsPrisk(i), rsMat(i), rsMatRatio(i))`, `Next i`,
    `' === M08 해마다 - 계약자적립액 · 환급금 ===`,
    `For i = 1 To PF_K`, `    r = r + 2`, `    ws.Cells(r, 1).Value = rsName(i) & " - 해마다 (원)"`, `    r = r + 1`,
    `    ws.Cells(r, 1).Resize(1, 6).Value = Array("경과 t", "나이", "납입누계", "계약자적립액", "환급금", "환급률")`,
    `    For t = 0 To rsN(i)`, `        r = r + 1`,
    `        ws.Cells(r, 1).Resize(1, 6).Value = Array(t, x_age + t, PfRoundHU(rsPaid(i, t) * base_premium, 0), PfRoundHU(rsAV(i, t) * base_premium, 0), PfRoundHU(rsW(i, t) * base_premium, 0), rsRatio(i, t))`,
    `    Next t`, `Next i`,
  ] : [
    `ws.Cells(r, 1).Resize(1, 11).Value = Array("계약 단위", "보장", "보장기간 n", "납입기간 m", "보장금액(원)", "N*", "PVB", "P", "G1", "10만원당", "보험료(원)")`,
    `For i = 1 To PF_K`, `    r = r + 1`,
    `    ws.Cells(r, 1).Resize(1, 11).Value = Array(rsUnit(i), rsName(i), rsN(i), rsM(i), rsAmt(i), rsNstar(i), rsPVB(i), rsP(i), rsG1(i), rsPer100k(i), rsPrem(i))`, `Next i`,
    `' === M07 계약 단위 합계 - 엑셀 수식 시트의 값과 견준다 (이름 per100k_N · prem_N) ===`,
    `r = r + 2`,
    `ws.Cells(r, 1).Resize(1, 6).Value = Array("계약 단위", "VBA 10만원당", "엑셀 10만원당", "VBA 보험료(원)", "엑셀 보험료(원)", "비교")`,
    ...units.flatMap((u, at0) => {
      const ix = u.sheets.map(idxOf);
      return [`r = r + 1`, `ws.Cells(r, 1).Value = ${str(u.unit)}`,
        `ws.Cells(r, 2).Value = ${ix.map((k) => `rsPer100k(${k})`).join(" + ")}`, `ws.Cells(r, 3).Value = PfName("per100k_${at0}")`,
        `ws.Cells(r, 4).Value = ${ix.map((k) => `rsPrem(${k})`).join(" + ")}`, `ws.Cells(r, 5).Value = PfName("prem_${at0}")`,
        `ws.Cells(r, 6).Value = PfSame(ws.Cells(r, 4).Value, ws.Cells(r, 5).Value)`];
    }),
    `' === M08 해마다 - 책임준비금 · 해지환급금 ===`,
    `For i = 1 To PF_K`, `    r = r + 2`, `    ws.Cells(r, 1).Value = rsName(i) & " - 해마다 (원)"`, `    r = r + 1`,
    `    ws.Cells(r, 1).Resize(1, 5).Value = Array("경과 t", "나이", "책임준비금 V", "해지환급금 W", "환급률")`,
    `    For t = 0 To rsN(i)`, `        r = r + 1`,
    `        ws.Cells(r, 1).Resize(1, 5).Value = Array(t, x_age + t, PfRoundHU(rsV(i, t) * rsAmt(i), 0), PfRoundHU(rsW(i, t) * rsAmt(i), 0), rsRatio(i, t))`,
    `    Next t`, `Next i`,
  ];

  const lines = [
    `Attribute VB_Name = "${VBA_MODULE}"`,
    BAR,
    `' ${product} - 보험료 산출 VBA (산출방법서 식 그대로)`,
    `' 산출방법서 · 조건 앱이 만든 모듈이다. 같은 계산이 엑셀 수식 시트 · 파이썬 일괄 산출에도 있다 - 세 곳의 값이 같아야 한다.`,
    `' ${contractLine}`,
    `'`,
    `' 실행: [개발 도구] → [매크로] → LifeCalc_Run (또는 VBE 에서 LifeCalc_Run 안에 커서를 두고 F5)`,
    `'       → [VBA 결과] 시트에 보장마다 N* · PVB · P · 10만원당 · 보험료와 해마다 준비금 · 환급금을 적고,`,
    `'         계약 단위 합계를 엑셀 수식 시트의 값(이름 per100k_N · prem_N)과 견준다.`,
    `' 읽는 법: "' ▶ 이름 - 기호 뜻" 다음 줄이 산출방법서의 식, 그 아래가 같은 식을 옮긴 코드다.`,
    `'         s_X(t) 는 가입 후 t 년 지난 해의 값(나이 x + t), k_X 는 한 값, r_X 는 위험률 계열, tb_X 는 위험률 표(연령 → 값).`,
    `'         값은 계약·기초율(LifeCalc_Compute 맨 위)과 위험률 표(LoadRate_*)뿐이고 나머지는 모두 식이다.`,
    `'         보장기간 n 은 가입나이에 따라 달라진다 - 나이를 바꾸려면 앱에서 다시 내려받는다.`,
    BAR,
    `Option Explicit`,
    ``,
    `' === 계약 · 기초율 ===`,
    ...dims(ENGINE_VARS, " As Double"),
    ...(extra.size ? dims([...extra.values()], " As Double") : []),
    `' === 위험률 표 (연령 → 값) ===`,
    ...(tableOf.size ? dims([...tableOf.values()].map((t) => `${t.tb}()`), " As Double") : []),
    `' === 계열 (담보마다 다시 채운다) ===`,
    ...dims([...arrays].map((x) => `${x}()`), " As Double"),
    `' === 한 값 ===`,
    ...dims([...scalars].filter((x) => !extra.has(x)), " As Double"),
    `' === 결과 (보장마다 · 해마다) ===`,
    `Const PF_K As Long = ${K}`,
    `Const PF_NMAX As Long = ${NMAX}`,
    `Dim rsUnit(1 To ${K}) As String, rsName(1 To ${K}) As String`,
    ...dims(RS1.map((x) => `${x}(1 To ${K})`), " As Double"),
    ...dims(RS2.map((x) => `${x}(1 To ${K}, 0 To ${NMAX})`), " As Double"),
    ``,
    BAR,
    `' ■ 실행 - 계산하고 [VBA 결과] 시트에 적는다`,
    BAR,
    `Public Sub LifeCalc_Run()`,
    `    LifeCalc_Compute`,
    `    LifeCalc_Write`,
    `    MsgBox "계산을 마쳤습니다 - [VBA 결과] 시트를 보세요.", vbInformation, "${VBA_MODULE}"`,
    `End Sub`,
    ``,
    ...head(STEPS.basis.name, "basis"),
    `Public Sub LifeCalc_Compute()`,
    `    ' === ${CARD.basis} ${STEPS.basis.name} ===`,
    ...ind(common.map((x) => `${INPUT_VAR[x.name!]} = ${vbaNum(x.value as number)}   ' ${x.label}${x.note ? ` - ${x.note}` : ""}`)),
    `    v_disc = 1# / (1# + i_rate)   ' 현가율 - 1년 뒤의 1원을 지금 가치로`,
    `    rho = ${vbaNum(spec.basis.lowRatio ?? 0)}   ' 저해지·무해지 - 납입기간 중 해지환급금 비율 (표준형 0)`,
    ...ind([...extra.entries()].map(([sym, nm]) => `${nm} = ${vbaNum(((first?.inputs ?? []).find((x) => x.sym === sym)?.value as number) ?? 0)}   ' ${sym}`)),
    `    ' === ${CARD.rates} ${STEPS.rates.name} ===`,
    `    LoadRates`,
    `    ' === 보장마다 (조건 → 유지자 → 보험금 → 보장 → 납입 → 보험료 → 준비금·환급금) ===`,
    ...ind(calls),
    `End Sub`,
    ``,
    ...subs,
    ...head(STEPS.rates.name, "rates"),
    `Private Sub LoadRates()`,
    `    ' === ${CARD.rates} ${STEPS.rates.name} (${sex === "F" ? "여" : "남"}자 표) ===`,
    ...ind([...tableOf.values()].map((t) => t.proc)),
    `End Sub`,
    ``,
    ...[...tableOf.entries()].flatMap(([name, t]) => [
      `' ▶ ${t.tb} - ${name}${t.source ? ` · ${t.source}` : ""}`,
      `Private Sub ${t.proc}()`,
      `    ReDim ${t.tb}(0 To ${Math.max(...t.ages)})`,
      ...t.ages.map((a, k) => `    ${t.tb}(${a}) = ${vbaNum(t.values[k])}`),
      `End Sub`, ``,
    ]),
    BAR,
    `' ■ 결과를 [VBA 결과] 시트에`,
    BAR,
    `Private Sub LifeCalc_Write()`,
    `    Dim ws As Worksheet, i As Long, t As Long, r As Long`,
    `    Set ws = PfSheet("VBA 결과")`,
    `    ws.Cells.Clear`,
    `    ws.Cells(1, 1).Value = ${str(`${product} - VBA 산출 결과`)}`,
    `    ws.Cells(2, 1).Value = ${str(contractLine)}`,
    `    r = 4`,
    `    ' === 보장마다 ===`,
    ...ind(write),
    `    ws.Columns("A:K").AutoFit`,
    `End Sub`,
    ``,
    BAR,
    `' ■ 도움 함수 - 산출방법서 계산기와 같은 규칙`,
    BAR,
    `' 0 으로 나누면 0 (V 의 D_{x+n} = 0, 환급률의 납입누계_0 = 0)`,
    `Private Function PfDiv(ByVal a As Double, ByVal b As Double) As Double`,
    `    If b = 0 Then PfDiv = 0 Else PfDiv = a / b`,
    `End Function`,
    `' 비교 - 참이면 1, 거짓이면 0 (같음은 1E-12 안쪽)`,
    `Private Function PfEq(ByVal a As Double, ByVal b As Double) As Double`,
    `    If Abs(a - b) < 1E-12 Then PfEq = 1 Else PfEq = 0`,
    `End Function`,
    `Private Function PfLe(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a <= b + 1E-12 Then PfLe = 1 Else PfLe = 0`,
    `End Function`,
    `Private Function PfGe(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a + 1E-12 >= b Then PfGe = 1 Else PfGe = 0`,
    `End Function`,
    `Private Function PfLt(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a < b Then PfLt = 1 Else PfLt = 0`,
    `End Function`,
    `Private Function PfGt(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a > b Then PfGt = 1 Else PfGt = 0`,
    `End Function`,
    `Private Function PfMin2(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a < b Then PfMin2 = a Else PfMin2 = b`,
    `End Function`,
    `Private Function PfMax2(ByVal a As Double, ByVal b As Double) As Double`,
    `    If a > b Then PfMax2 = a Else PfMax2 = b`,
    `End Function`,
    `' if( 조건, 참, 거짓 ) - 두 값을 모두 세운 뒤 고른다 (나누기 · 표 밖 자리가 0 이라 멈추지 않는다)`,
    `Private Function PfIf(ByVal c As Double, ByVal a As Double, ByVal b As Double) As Double`,
    `    If c <> 0 Then PfIf = a Else PfIf = b`,
    `End Function`,
    `' 반올림 - .5 는 올린다 (엑셀 ROUND 와 같다. VBA Round 는 짝수로 간다)`,
    `Private Function PfRoundHU(ByVal x As Double, ByVal d As Long) As Double`,
    `    Dim p As Double`,
    `    p = 10 ^ d`,
    `    PfRoundHU = Int(x * p + 0.5) / p`,
    `End Function`,
    `' 자리 (반올림한 정수)`,
    `Private Function PfIdx(ByVal x As Double) As Long`,
    `    PfIdx = Int(x + 0.5)`,
    `End Function`,
    `' 계열 · 표의 한 자리 - 범위 밖이면 0 (산출방법서 계산기와 같다)`,
    `Private Function PfAt(ByRef a As Variant, ByVal i As Double) As Double`,
    `    Dim k As Long`,
    `    k = Int(i + 0.5)`,
    `    If k < LBound(a) Or k > UBound(a) Then PfAt = 0 Else PfAt = a(k)`,
    `End Function`,
    `Private Function PfSheet(ByVal nm As String) As Worksheet`,
    `    On Error Resume Next`,
    `    Set PfSheet = ThisWorkbook.Worksheets(nm)`,
    `    On Error GoTo 0`,
    `    If PfSheet Is Nothing Then`,
    `        Set PfSheet = ThisWorkbook.Worksheets.Add(After:=ThisWorkbook.Worksheets(ThisWorkbook.Worksheets.Count))`,
    `        PfSheet.Name = nm`,
    `    End If`,
    `End Function`,
    `' 엑셀 수식 시트의 이름 칸 값 - 없으면 빈 값`,
    `Private Function PfName(ByVal nm As String) As Variant`,
    `    On Error Resume Next`,
    `    PfName = Empty`,
    `    PfName = ThisWorkbook.Names(nm).RefersToRange.Value`,
    `End Function`,
    `Private Function PfSame(ByVal a As Variant, ByVal b As Variant) As String`,
    `    If IsEmpty(b) Or Not IsNumeric(b) Then`,
    `        PfSame = "-"`,
    `    ElseIf Abs(a - b) < 0.5 Then`,
    `        PfSame = "같음"`,
    `    Else`,
    `        PfSame = "다름"`,
    `    End If`,
    `End Function`,
    ``,
  ];
  return { text: cpSafe(lines.join("\n")).split("\n").join("\r\n"), warnings };
}

/** VBA 모듈을 엑셀에 넣는 법 — 내려받기 묶음에 함께 싣는다 */
export function vbaGuide(base: string): string {
  return [
    `${base} - 보험료 산출 묶음`,
    ``,
    `  ${base}_보험료계산.xlsx : 엑셀 수식 시트 (계약 단위마다 한 장 - 위험률만 값, 나머지는 모두 수식)`,
    `  ${base}_산출.bas        : 같은 계산을 단계마다 옮긴 VBA 모듈 (${VBA_MODULE})`,
    `  ${base}_일괄산출.py      : 같은 계산의 파이썬 코드`,
    ``,
    `■ VBA 모듈 넣고 실행하기`,
    `  1. ${base}_보험료계산.xlsx 를 엑셀에서 연다.`,
    `  2. Alt + F11 (Visual Basic 편집기) → [파일] → [파일 가져오기] → ${base}_산출.bas 를 고른다.`,
    `     - 가져오기가 안 되면: .bas 를 메모장으로 열어 첫 줄(Attribute VB_Name …)을 뺀 나머지를 복사하고,`,
    `       VBE 의 [삽입] → [모듈] 에 붙여 넣는다.`,
    `     - 손으로 가져오기·붙여 넣기에는 따로 허용할 설정이 없다. (프로그램이 VBA 를 자동으로 넣으려면`,
    `       엑셀 [보안 센터] → [매크로 설정] 의 "VBA 프로젝트 개체 모델에 대한 신뢰할 수 있는 액세스" 가 필요하다.)`,
    `  3. LifeCalc_Run 안에 커서를 두고 F5 (또는 [개발 도구] → [매크로] → LifeCalc_Run).`,
    `  4. [VBA 결과] 시트에서 보장마다의 10만원당 · 보험료와 계약 단위 합계를 본다.`,
    `     "비교" 열이 "같음" 이면 VBA 와 엑셀 수식 시트의 보험료가 같다.`,
    `  5. 매크로를 남기려면 "Excel 매크로 사용 통합 문서(*.xlsm)" 로 저장한다.`,
    ``,
    `■ 알아 둘 것`,
    `  - 매크로가 꺼져 있으면 엑셀 위의 노란 띠에서 [콘텐츠 사용] 을 누른다.`,
    `  - .bas 는 한국어 Windows 의 글자표(CP949)로 저장했다. 다른 언어 Windows 에서는 주석의 한글이 깨져 보일 수 있다(계산에는 영향 없음).`,
    `  - 파이썬: python ${base}_일괄산출.py 로 돌리면 마지막 줄에 같은 값(COMPARE)을 찍는다.`,
    ``,
  ].join("\r\n");
}

/** 보험료 산출 엑셀을 내려받을 때 함께 받는 묶음(.zip) — 엑셀 수식 · VBA · 파이썬 · 넣는 법 */
export function calcBundle(spec: MethodSpec, contract: CalcContract, base: string, calc: CalcSheets = calcSheets(spec, contract)): { zip: Uint8Array; warnings: string[] } {
  const vba = calcVba(spec, contract, calc);
  const enc = new TextEncoder();
  const zip = zipStore([
    [`${base}_보험료계산.xlsx`, calcWorkbook(spec, contract, calc)],
    [`${base}_산출.bas`, vbaBytes(vba.text)],
    [`${base}_일괄산출.py`, enc.encode(pythonScript(calcPython(spec, contract, calc)))],
    ["VBA_가져오기.txt", new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(vbaGuide(base))])],
  ]);
  return { zip, warnings: vba.warnings };
}
