import { calcSheets, computeSpec, type CalcContract } from "@/lib/methoddoc/calc";
import type { MethodSpec } from "@/lib/methoddoc/spec";

/** 산출방법서의 식 그대로 — 계약 전체(담보 합)의 해마다 값. 식의 값은 보장금액 1원당이라 담보마다 보장금액을 곱해 더한다 */
export function yearRows(spec: MethodSpec, c: CalcContract) {
  const calc = calcSheets(spec, c), amount = new Map(computeSpec(spec, c).benefits.map((b) => [b.id, b.amount]));
  const rows: { t: number; age: number; paid: number; reserve: number; surrender: number }[] = [];
  for (const sh of calc.sheets) {
    const col = (s: string) => sh.cols.find((x) => x.sym === s)?.values ?? [];
    const [V, W, P] = [col("V"), col("W"), col("납입누계")], a = amount.get(sh.id) ?? 0;
    for (let t = 0; t <= sh.n; t++) {
      const r = (rows[t] ??= { t, age: c.age + t, paid: 0, reserve: 0, surrender: 0 });
      r.paid += (P[t] ?? 0) * a; r.reserve += (V[t] ?? 0) * a; r.surrender += (W[t] ?? 0) * a;
    }
  }
  return { calc, rows };
}
