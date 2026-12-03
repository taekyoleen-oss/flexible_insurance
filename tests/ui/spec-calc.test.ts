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
