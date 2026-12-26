// أرقام الودجيت: قراءة فقط. المبالغ غير مشفّرة فتُجمع من الجدول، وأسماء التجار وحدها من الـview.
import { addDays } from "./day.ts"
import { UNKNOWN_MERCHANT } from "./model.ts"
import type { Db } from "./save.ts"

const DAYS = 7
const RECENT = 6
const WAITING = 50
const DEFAULT_CURRENCY = "QAR"
const COLUMNS = "id, amount, currency, category, date, status"

export interface Row {
  id: string
  amount: number
  currency: string
  category?: string | null
  date: string
  status: string
}
export interface Summary {
  currency: string
  month: number
  today: number
  days: { date: string; spent: number }[]
  /** ما صُرف هذا الشهر بعملات غير عملة صاحبه */
  others: { currency: string; spent: number }[]
}
interface Recent {
  merchant: string
  amount: number
  currency: string
  category: string | null
  date: string
  pending: boolean
}
/** عملية تنتظر أن يقول صاحبها: احسبها أو احذفها */
interface Waiting {
  id: string
  merchant: string
  amount: number
  currency: string
  date: string
}

const monthStart = (day: string): string => `${day.slice(0, 8)}01`
const total = (rows: readonly Row[]): number =>
  Math.round(rows.reduce((sum, row) => sum + Number(row.amount), 0) * 100) / 100

export function summarize(rows: readonly Row[], today: string, currency: string): Summary {
  const confirmed = rows.filter((row) => row.status === "confirmed")
  const own = confirmed.filter((row) => row.currency === currency)
  const inMonth = (row: Row) => row.date >= monthStart(today)
  const foreign = confirmed.filter((row) => row.currency !== currency && inMonth(row))
  const spentOn = (date: string) => total(own.filter((row) => row.date === date))
  return {
    currency,
    month: total(own.filter(inMonth)),
    today: spentOn(today),
    days: Array.from({ length: DAYS }, (_, i) => addDays(today, i + 1 - DAYS)).map((date) => ({ date, spent: spentOn(date) })),
    others: [...new Set(foreign.map((row) => row.currency))]
      .map((code) => ({ currency: code, spent: total(foreign.filter((row) => row.currency === code)) })),
  }
}

/** خطأ في القراءة أو رد فارغ يُرمى: «0 ريال» عند العطل رقم كاذب. */
function rowsOf<T>({ data, error }: { data: T[] | null; error: { message: string } | null }): T[] {
  if (error || !data) throw new Error(error?.message ?? "empty reply")
  return data
}

/** الـview يفكّ تشفير كل سطر يمرّ به، فنطلب منه هذه العمليات وحدها. */
async function readMerchants(sb: Db, userId: string, rows: readonly Row[]): Promise<(id: string) => string> {
  const ids = [...new Set(rows.map((row) => row.id))]
  const named = ids.length === 0 ? [] : rowsOf(await sb.from("expenses_decrypted").select("id, merchant").eq("user_id", userId).in("id", ids))
  const merchants = new Map(named.map((row) => [row.id, row.merchant]))
  return (id) => String(merchants.get(id) ?? UNKNOWN_MERCHANT)
}

export async function readSummary(sb: Db, userId: string, today: string): Promise<Summary & { recent: Recent[]; waiting: Waiting[] }> {
  const start = monthStart(today), weekStart = addDays(today, 1 - DAYS)
  const nextMonth = monthStart(addDays(start, 32))
  const mine = () => sb.from("expenses").select(COLUMNS).eq("user_id", userId)
  const [profile, period, latest, undecided] = await Promise.all([
    sb.from("profiles").select("currency").eq("id", userId).maybeSingle(),
    mine().gte("date", weekStart < start ? weekStart : start).lt("date", nextMonth),
    mine().order("created_at", { ascending: false }).limit(RECENT),
    mine().eq("status", "pending_review").order("created_at", { ascending: false }).limit(WAITING),
  ])
  if (profile.error) throw new Error(profile.error.message)
  const currency = String(profile.data?.currency ?? DEFAULT_CURRENCY)
  const [rows, last, open] = [period, latest, undecided].map((result) => rowsOf(result) as Row[])
  const merchantOf = await readMerchants(sb, userId, [...last, ...open])
  const shown = ({ id, amount, currency, date }: Row) => ({ merchant: merchantOf(id), amount: Number(amount), currency, date })
  return {
    ...summarize(rows, today, currency),
    recent: last.map((row) => ({ ...shown(row), category: row.category ?? null, pending: row.status === "pending_review" })),
    waiting: open.map((row) => ({ id: row.id, ...shown(row) })),
  }
}
