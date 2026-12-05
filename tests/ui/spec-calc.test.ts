import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { yearRows } from "@/lib/spec-calc";
import { readSpecJson } from "@/lib/methoddoc-bridge";
import { computeSpec } from "@/lib/methoddoc/calc";
import { calcWorkbook } from "@/lib/methoddoc/calc-xlsx";

/**
 * 산출방법서 앱이 낸 MethodSpec JSON 을 "식 그대로" 계산한다 — 생활비암보험(가상 위험률)은 덧씌운 식 · 유지자 둘 · 위험률 합성이 있어
 * 상품 만들기 엔진은 그 식을 모른다. 산출방법서 앱과 같은 값이어야 한다(그쪽 tests/living-cancer: 15년 월납 10만원당 423).
 *   픽스처: 산출방법서 앱에서 FLEX_FIXTURE=1 node node_modules/vitest/vitest.mjs run tests/living-cancer.test.ts (가상 위험률만)
 */
const spec = readSpecJson(readFileSync(new URL("../fixtures/studio-living-cancer.methodspec.json", import.meta.url), "utf8"));
const c = { sex: "M" as const, age: 40, payYears: 15, freq: 12, sumAssured: 1e8 };

describe("산출방법서 식 그대로 계산 (생활비암보험)", () => {
  it("보험료가 산출방법서 앱과 같다", () => {
    const r = computeSpec(spec, c);
    expect([r.benefits[0].per100k, r.premium, r.errors]).toEqual([423, 423000, []]);
  });
  it("연도별 준비금 — 만기에 건강관리자금 30%", () => {
    const { rows, calc } = yearRows(spec, c);
    expect(calc.missingRates).toEqual([]);
    expect(rows).toHaveLength(16);
    expect(rows[15].reserve).toBeCloseTo(3e7, 4);
    expect(rows[15].paid).toBeGreaterThan(rows[1].paid);
  });
  it("엑셀(수식) 파일을 낸다", () => {
    const x = calcWorkbook(spec, c);
    expect([x[0], x[1]]).toEqual([0x50, 0x4b]);   // ZIP(PK)
  });
});

/**
 * 리필종신보험(가상 위험률) — 강의 「보장별」 순서: 발생자수(lx(2) × 주요암 발생률) → 일시금 · 진단 뒤 사망(리필) + 함께 묶는 사망 급부 둘.
 * 산출방법서 앱 tests/refill-whole: 남 40세 20년납 월납 10만원당 419. 종신(110세 표 끝)이라 연도별 표가 72줄(0 ~ 71년).
 *   픽스처: 산출방법서 앱에서 FLEX_FIXTURE=1 node node_modules/vitest/vitest.mjs run tests/refill-whole.test.ts
 */
describe("산출방법서 식 그대로 계산 (리필종신보험)", () => {
  const rw = readSpecJson(readFileSync(new URL("../fixtures/studio-refill-whole.methodspec.json", import.meta.url), "utf8"));
  const c20 = { sex: "M" as const, age: 40, payYears: 20, freq: 12, sumAssured: 1e8 };
  it("보험료가 산출방법서 앱과 같다 — 발생후 보장 · 함께 묶는 급부가 JSON 으로 그대로 온다", () => {
    expect(rw.benefits[0].after?.lump).toBe(1);
    expect(rw.benefits[0].parts?.map((p) => p.name)).toEqual(["일반 사망", "미발생 사망"]);
    const r = computeSpec(rw, c20);
    expect([r.benefits[0].per100k, r.premium, r.errors]).toEqual([419, 419000, []]);
    expect(computeSpec(rw, { ...c20, sex: "F" }).benefits[0].per100k).toBe(336);
  });
  it("연도별 준비금 · 환급금 — 그래프에 쓰는 줄이 종신까지, 납입 뒤 보험료 누계는 그대로", () => {
    const { rows, calc } = yearRows(rw, c20);
    expect(calc.missingRates).toEqual([]);
    expect(calc.sheets[0].warnings).toEqual([]);
    expect(rows).toHaveLength(72);
    expect(Math.abs(rows[20].paid / (419000 * 12 * 20) - 1)).toBeLessThan(0.001);   // 납입누계는 반올림 전 G 로 센다(10만원당 419 의 반올림 차이만)
    expect(rows[30].paid).toBe(rows[20].paid);
    expect(rows[30].reserve).toBeGreaterThan(rows[10].reserve);
    expect(rows.every((r) => Number.isFinite(r.reserve) && Number.isFinite(r.surrender))).toBe(true);
    expect(Math.max(...rows.map((r) => r.reserve))).toBeLessThan(1.51e8);                // 미발생자 한 사람의 준비금 — 이미 진단받은 사람의 일반 사망을 지지 않는다(예전 3.8억)
  });
  it("엑셀(수식) 파일을 낸다", () => {
    const x = calcWorkbook(rw, c20);
    expect([x[0], x[1]]).toEqual([0x50, 0x4b]);
  });
});
