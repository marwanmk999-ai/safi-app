// حفظ العملية ثم مقارنتها بما سبقها. الحفظ أولًا: رسالة البنك ودفعة Apple Pay قد تصلان في اللحظة
// نفسها، فلو فُحص التكرار قبل الحفظ لما رأت إحداهما الأخرى. والأحدث حفظًا هي التي تُحذف.
import type { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { DUPLICATE_WINDOW_MS, type Earlier, JOINT, judgeExpense } from "./duplicates.ts"
import type { Txn } from "./model.ts"
import { json, logProblem, refuse } from "./reply.ts"

const CONFIDENCE_GATE = 0.8
const MAX_SAVED_TEXT = 1000
const DECIDE_THERE = "قرّر من ودجيت صافي"
/** مصدر شراء اكتملت جهتاه: لا يُدمج به ثالث، ولا يُحذف */
const BOTH_SIDES = "both_sides"
const SAME_ID = "23505" // خطأ Postgres حين يتكرر المفتاح الأساسي
const EMPTY_REPLY = { message: "empty reply" }

export type Db = ReturnType<typeof createClient>
export interface Message {
  /** رقم ثابت لهذه الرسالة نفسها */
  id: string
  userId: string
  rawText: string
  source: string
}
interface Saved {
  id: string
  amount: number
  created_at: string
}
type Change = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>

const headOf = ({ amount, currency, merchant }: Txn) => `${amount.toFixed(2)} ${currency} — ${merchant}`

function saveFailed(problem: { message: string }): Response {
  logProblem("SAVE", problem)
  return refuse("⚠️ فشل الحفظ", "db_error", 500)
}

/** هل تغيّر سجل فعلًا؟ تعديل لم يجد سجله ينجح بلا خطأ، فلا يكفي غياب الخطأ. */
async function changesOne(change: Change): Promise<boolean> {
  const { data, error } = await change
  if (error) logProblem("DUP", error)
  return data?.length === 1
}

/** ما سُجّل قبلها بالمبلغ والعملة نفسيهما ضمن المهلة، الأحدث أولًا. النصوص مشفّرة في الجدول، فالقراءة من الـview. */
async function readEarlier(sb: Db, userId: string, currency: string, mine: Saved): Promise<Earlier[]> {
  const since = new Date(Date.parse(mine.created_at) - DUPLICATE_WINDOW_MS).toISOString()
  const { data, error } = await sb.from("expenses_decrypted").select("id, raw_sms, confidence")
    .eq("user_id", userId).eq("amount", mine.amount).eq("currency", currency)
    .gte("created_at", since).lt("created_at", mine.created_at).order("created_at", { ascending: false })
  // عملية مكررة يحذفها صاحبها، أما الضائعة فلا يعرف بها: عند العطل تبقى محفوظة
  if (error) logProblem("DUP", error)
  return (data ?? []).map((row) => ({ id: row.id, raw: row.raw_sms ?? "", isSure: !(row.confidence < CONFIDENCE_GATE) }))
}

/**
 * يضمّ رسالتنا إلى سجل الجهة الأولى. الشرط داخل التعديل نفسه: سجل اختفى أو سبقنا إليه غيرنا لا يتغيّر، فلا نُحذف.
 * وإن كانت الأولى غير واضحة ورسالتنا واضحة فقد تأكدت.
 */
const joinPartner = (sb: Db, partner: Earlier, raw: string, canConfirm: boolean): Promise<boolean> =>
  changesOne(sb.from("expenses")
    .update({ raw_sms: partner.raw + JOINT + raw, source: BOTH_SIDES, ...(canConfirm && !partner.isSure ? { status: "confirmed" } : {}) })
    .eq("id", partner.id).neq("source", BOTH_SIDES).select("id"))

/** يعيد ما آل إليه السجل فعلًا: إن لم يُحذف بقي «بحاجة تأكيد»، وإن لم يُعلَّم بقي كما حُفظ. */
async function settleExpense(sb: Db, mine: Saved, raw: string, isSure: boolean, earlier: readonly Earlier[]): Promise<"new" | "repeated" | "suspected"> {
  const verdict = judgeExpense(raw, earlier)
  if (verdict.kind === "new") return "new"
  // إن كان قبلها أكثر من شبيهة، فقد تكون إحداهن تنتظر لأنها «ممكن مكررة» لا لأنها غير واضحة: لا نؤكدها عن صاحبها
  const canConfirm = isSure && earlier.length === 1
  const isJoined = verdict.kind === "repeated" && (!verdict.partner || await joinPartner(sb, verdict.partner, raw, canConfirm))
  if (isJoined && await changesOne(sb.from("expenses").delete().eq("id", mine.id).neq("source", BOTH_SIDES).select("id"))) return "repeated"
  return await changesOne(sb.from("expenses").update({ status: "pending_review" }).eq("id", mine.id).select("id")) ? "suspected" : "new"
}

export async function saveExpense(sb: Db, { userId, rawText, source }: Message, txn: Txn): Promise<Response> {
  const { amount, currency, merchant, category, confidence, date, type } = txn
  const raw = rawText.slice(0, MAX_SAVED_TEXT), isSure = confidence >= CONFIDENCE_GATE
  const { data: mine, error } = await sb.from("expenses").insert({
    user_id: userId, amount, currency, description: merchant, category, merchant,
    source, raw_sms: raw, confidence, status: isSure ? "confirmed" : "pending_review", date,
  }).select("id, amount, created_at").single<Saved>()
  if (error || !mine) return saveFailed(error ?? EMPTY_REPLY)

  const outcome = await settleExpense(sb, mine, raw, isSure, await readEarlier(sb, userId, currency, mine))
  if (outcome === "repeated") return json({ ok: true, message: `↺ مكرّرة، تجاهلناها: ${headOf(txn)}`, status: "deduped", type })
  const head = `${headOf(txn)} (${category})`
  if (outcome === "suspected") return json({ ok: true, status: "pending_review", type, message: `⏸ ممكن مكررة: ${head} · ${DECIDE_THERE}` })
  return isSure
    ? json({ ok: true, status: "confirmed", type, message: `✓ سجلنالك: ${head}` })
    : json({ ok: true, status: "pending_review", type, message: `⏸ بحاجة تأكيد: ${head} · ثقة ${Math.round(confidence * 100)}% · ${DECIDE_THERE}` })
}

export async function saveIncome(sb: Db, { id, userId }: Message, txn: Txn): Promise<Response> {
  const { amount, currency, merchant, date, type } = txn
  const { data, error } = await sb.from("income")
    .insert({ id, user_id: userId, amount, currency, description: merchant, date }).select("id")
  if (error?.code === SAME_ID)
    return json({ ok: true, message: `↺ نفس الدخل وصل قبل شوي، ما سجلناه مرة تانية: ${headOf(txn)}`, status: "deduped", type })
  if (error || !data) return saveFailed(error ?? EMPTY_REPLY)
  return json({ ok: true, message: `✓ سجلنالك دخل: ${headOf(txn)}`, status: "confirmed", type })
}
