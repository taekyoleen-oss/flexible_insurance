"use client";
import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button, Card } from "@/components/ui";
import { wonShort } from "@/lib/format";
import { computeByPayMethod, computeSpec, PAY_METHODS, SUM_ASSURED_DEFAULT, type CalcContract } from "@/lib/methoddoc/calc";
import { calcWorkbook } from "@/lib/methoddoc/calc-xlsx";
import { yearTerm, yearTerms, type MethodSpec } from "@/lib/methoddoc/spec";
import { yearRows } from "@/lib/spec-calc";

const n0 = (x: number) => Math.round(x).toLocaleString("ko-KR");
const SUMS = [1e7, 3e7, 5e7, 1e8, 2e8];
const sel = "rounded border border-navy/20 bg-white px-2 py-1 text-sm";

/**
 * 산출방법서(MethodSpec)의 식 그대로 계산 — Life_ins_Doc_Convert_Studio 와 같은 엔진(lib/methoddoc/calc)이라
 * 덧씌운 식 · 유지자 여럿 · 위험률 합성까지 그 앱과 끝자리까지 같다. 엑셀은 같은 식을 수식으로 옮긴 것(calcWorkbook).
 */
export function SpecCalc({ spec, name }: { spec: MethodSpec; name: string }) {
  const terms = yearTerms(spec);
  const [c, setC] = useState<CalcContract>(() => ({
    sex: spec.contract.sex ?? "M", age: spec.contract.age ?? 40,
    payYears: spec.contract.payYears ?? (terms.length ? yearTerm(spec, 0) ?? 20 : 20),
    freq: spec.contract.freq ?? 12, sumAssured: spec.contract.sumAssured ?? SUM_ASSURED_DEFAULT,
  }));
  const put = (k: keyof CalcContract, v: string) => setC((x) => ({ ...x, [k]: k === "sex" ? v : Number(v) }));
  const { byPay, calc, rows, now } = useMemo(() => {
    const { calc, rows } = yearRows(spec, c);
    return { byPay: computeByPayMethod(spec, c), calc, rows, now: computeSpec(spec, c) };
  }, [spec, c]);
  const warns = [...new Set([
    ...(calc.missingRates.length ? [`값 표가 없어 0 으로 둔 위험률: ${calc.missingRates.join(", ")}`] : []),
    ...calc.sheets.flatMap((s) => s.warnings), ...now.errors,
  ])];
  const xlsx = () => {
    const url = URL.createObjectURL(new Blob([calcWorkbook(spec, c) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a"); a.href = url; a.download = `${name.replace(/[^\w가-힣()]+/g, "_")}_보험료계산.xlsx`; a.click(); URL.revokeObjectURL(url);
  };

  if (spec.savings) return <Card title="산출방법서 식 그대로 계산"><p className="text-sm text-navy/60">적립형(저축보험)은 아직 이 화면에서 계산하지 않습니다 — 산출방법서 앱의 [＝ 보험료 계산]을 쓰세요.</p></Card>;
  return (
    <Card title="산출방법서 식 그대로 계산 — 보험료 · 연도별 준비금 · 엑셀">
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} aria-label="성별" value={c.sex ?? "M"} onChange={(e) => put("sex", e.target.value)}><option value="M">남</option><option value="F">여</option></select>
        <select className={sel} aria-label="가입나이" value={c.age} onChange={(e) => put("age", e.target.value)}>{Array.from({ length: 61 }, (_, i) => i + 15).map((a) => <option key={a} value={a}>{a}세</option>)}</select>
        {terms.length
          ? <select className={sel} aria-label="보험기간" value={yearTerm(spec, c.payYears)} onChange={(e) => put("payYears", e.target.value)}>{terms.map((y) => <option key={y} value={y}>{y}년 만기 (전기납)</option>)}</select>
          : <select className={sel} aria-label="납입기간" value={c.payYears} onChange={(e) => put("payYears", e.target.value)}>{[5, 10, 15, 20, 30].map((y) => <option key={y} value={y}>{y}년납</option>)}</select>}
        <select className={sel} aria-label="납입방법" value={c.freq} onChange={(e) => put("freq", e.target.value)}>{PAY_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select className={sel} aria-label="가입금액" value={c.sumAssured} onChange={(e) => put("sumAssured", e.target.value)}>{[...new Set([...SUMS, c.sumAssured ?? SUM_ASSURED_DEFAULT])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>가입금액 {n0(v)}원</option>)}</select>
        <span className="ml-auto text-sm">보험료 <b className="text-lg text-sky">{n0(now.premium)}원</b> <span className="text-xs text-navy/55">10만원당 {n0(calc.per100k)}원</span></span>
        <Button onClick={xlsx} title="같은 계산을 엑셀 수식으로 — 엑셀에서 열면 다시 계산됩니다">엑셀 (수식)</Button>
      </div>
      {warns.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-[#92400e]">{warns.map((w, i) => <li key={i}>· {w}</li>)}</ul>}

      <table className="mt-3 w-full text-xs">
        <thead className="text-navy/60"><tr><th className="py-1 text-left font-medium">담보</th><th className="text-left font-medium">계약 단위</th><th className="text-right font-medium">보장금액</th><th className="text-right font-medium">보험기간 · 납입</th><th className="text-right font-medium">10만원당</th><th className="text-right font-medium">보험료</th></tr></thead>
        <tbody>{now.benefits.map((b) => (
          <tr key={b.id} className="border-t border-navy/10"><td className="py-1 text-navy/80">{b.name}</td><td className="text-navy/60">{b.unit}</td><td className="text-right font-mono">{n0(b.amount)}</td><td className="text-right font-mono">{b.n}년 · {b.m}년</td><td className="text-right font-mono">{n0(b.per100k)}</td><td className="text-right font-mono">{n0(b.premium)}</td></tr>
        ))}</tbody>
      </table>
      <p className="mt-2 text-xs text-navy/60">납입방법별 보험료 — {byPay.map((p) => `${p.label} ${n0(p.premium)}원`).join(" · ")}</p>

      <div className="mt-3 h-64">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
            <CartesianGrid stroke="#1b284518" />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} unit="년" fontSize={11} />
            <YAxis width={64} fontSize={11} tickFormatter={(v: unknown) => wonShort(Number(v))} />
            <Tooltip labelFormatter={(t) => `${t}년 경과`} formatter={(v: unknown) => `${n0(Number(v))}원`} />
            <Legend />
            <Line dataKey="paid" name="보험료 누계" stroke="#94a3b8" strokeDasharray="4 3" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="reserve" name="책임준비금" stroke="#1b2845" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="surrender" name="해약환급금" stroke="#4A90C2" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-sm text-navy/70">연도별 표 ({rows.length}줄)</summary>
        <table className="mt-1 w-full text-xs">
          <thead className="text-navy/60"><tr><th className="py-1 text-left font-medium">경과</th><th className="text-left font-medium">나이</th><th className="text-right font-medium">보험료 누계</th><th className="text-right font-medium">책임준비금</th><th className="text-right font-medium">해약환급금</th><th className="text-right font-medium">환급률</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.t} className="border-t border-navy/10"><td className="py-0.5">{r.t}년</td><td>{r.age}세</td><td className="text-right font-mono">{n0(r.paid)}</td><td className="text-right font-mono">{n0(r.reserve)}</td><td className="text-right font-mono">{n0(r.surrender)}</td><td className="text-right font-mono">{r.paid ? `${(r.surrender / r.paid * 100).toFixed(1)}%` : "—"}</td></tr>
          ))}</tbody>
        </table>
      </details>
      <p className="mt-2 text-xs text-navy/50">
        산출방법서 앱(Life_ins_Doc_Convert_Studio)과 같은 엔진으로 산출방법서의 식을 그대로 셉니다 — 그 앱에서 덧씌운 식까지 따릅니다. 값은 보장금액 1원당 식에 보장금액을 곱한 것이고,
        엑셀 파일은 같은 식을 엑셀 수식으로 옮겨 엑셀에서 열면 다시 계산됩니다.
      </p>
    </Card>
  );
}
