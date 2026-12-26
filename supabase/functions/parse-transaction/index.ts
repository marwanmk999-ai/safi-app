import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { phoneDay } from "./day.ts"
import { messageId } from "./duplicates.ts"
import { isOtp, looksFinancial, normalize } from "./gate.ts"
import { sha256Hex } from "./hash.ts"
import { askModel, readTransaction } from "./model.ts"
import { json, logProblem, refuse } from "./reply.ts"
import { type Db, saveExpense, saveIncome } from "./save.ts"
import { readSummary } from "./summary.ts"

const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? ""
const SB_URL = Deno.env.get("SUPABASE_URL")!
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const MAX_LENGTH = 1200
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// نصوص البنك مشفّرة في القاعدة، فلا تُكتب واضحة في السجل: شكلها يكفي للتشخيص ("aaa 99.99 aaaa")
const shapeOf = (text: string) => text.slice(0, 120).replace(/\p{L}/gu, "a").replace(/\p{N}/gu, "9")
/** اسم قصير بلا فراغات يُكتب كما هو، وما عداه قد يكون نص رسالة وُضع في غير خانته */
const labelOf = (name: string) => (/^[a-z_-]{1,30}$/i.test(name) ? name : shapeOf(name))

const readToken = (req: Request): string => {
  const auth = req.headers.get("authorization") ?? ""
  return (auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : req.headers.get("x-safi-token") ?? "").trim()
}

/** null = توكن غير معروف. أما عطل القراءة فيُرمى، حتى لا يُقال لصاحب توكن سليم إنه غير صالح. */
async function findUser(sb: Db, token: string): Promise<string | null> {
  const { data, error } = await sb.from("device_tokens").select("id, user_id")
    .eq("token_hash", await sha256Hex(token)).is("revoked_at", null).maybeSingle()
  if (error) throw error
  if (!data) return null
  sb.from("device_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id).then(() => {})
  return data.user_id
}

/** أول سبب يمنع إرسال النص إلى الموديل، أو null. */
function gateProblem(rawText: string): Response | null {
  if (!rawText.trim()) return refuse("✗ وصلت الرسالة فارغة — الأتمتة ما مرّرت النص", "empty")
  const text = normalize(rawText)
  if (Math.max(rawText.length, text.length) > MAX_LENGTH) return refuse("✗ نص طويل جدًا", "too_long")
  if (!looksFinancial(text)) return refuse("✗ مش معاملة", "not_financial")
  if (isOtp(rawText)) return refuse("✗ مش معاملة (رمز تحقق)", "otp")
  return null
}

/** GET: أرقام الودجيت */
async function answerWidget(sb: Db, userId: string, req: Request): Promise<Response> {
  try {
    const today = phoneDay(new URL(req.url).searchParams.get("today"))
    return json({ ok: true, ...(await readSummary(sb, userId, today)) })
  } catch (e) {
    logProblem("SUMMARY", e)
    return refuse("⚠️ ما قدرنا نقرأ الأرقام", "db_error", 500)
  }
}

/** PATCH: عملية ثانية فعلًا، احسبها. DELETE: مكررة، احذفها. ولا يُمسّ إلا ما ينتظر التأكيد. */
async function decide(sb: Db, userId: string, req: Request): Promise<Response> {
  const id = new URL(req.url).searchParams.get("id") ?? ""
  if (!UUID.test(id)) return refuse("✗ رقم العملية غير صالح", "bad_id", 400)
  const expenses = sb.from("expenses")
  const change = req.method === "DELETE" ? expenses.delete() : expenses.update({ status: "confirmed" })
  const { data, error } = await change.eq("id", id).eq("user_id", userId).eq("status", "pending_review").select("id")
  if (error || !data) {
    logProblem("DECIDE", error ?? "empty reply")
    return refuse("⚠️ ما انحفظ قرارك، جرّب مرة تانية", "db_error", 500)
  }
  return data.length > 0 ? json({ ok: true }) : refuse("✗ ما لقيناها، يمكن انحلّت قبل", "not_found", 404)
}

/** POST: رسالة بنك أو دفعة Apple Pay من الاختصار */
async function record(sb: Db, userId: string, req: Request): Promise<Response> {
  let body: Record<string, unknown> | null
  try { body = await req.json() } catch { return refuse("⚠️ جسم الطلب غير صالح", "bad_body", 400) }
  const rawText = typeof body?.rawText === "string" ? body.rawText : ""
  const source = typeof body?.source === "string" && body.source.trim() ? body.source.trim() : "ios_shortcut"
  console.log(`[DIAG] src=${labelOf(source)} keys=${Object.keys(body ?? {}).map(labelOf)} len=${rawText.length} shape=${JSON.stringify(shapeOf(rawText))}`)

  const problem = gateProblem(rawText)
  if (problem) return problem

  const text = normalize(rawText)
  let answer: unknown
  try { answer = await askModel(text, ANTHROPIC_KEY) } catch (e) {
    const cause = e instanceof Error ? e.message : String(e)
    if (cause === "invalid_json" || e instanceof SyntaxError) return refuse("⚠️ رد غير صالح من الموديل", "invalid_json", 502)
    return refuse(`⚠️ خطأ بالمحرك (${cause})`, "api_error", 502)
  }
  const txn = readTransaction(answer, text)
  if (!txn) return refuse("✗ مش معاملة", "not_transaction")
  const save = txn.type === "income" ? saveIncome : saveExpense
  return save(sb, { id: await messageId(SB_SERVICE, userId, rawText), userId, rawText, source }, txn)
}

const ROUTES = new Map([["POST", record], ["GET", answerWidget], ["PATCH", decide], ["DELETE", decide]])

Deno.serve(async (req) => {
  const answer = ROUTES.get(req.method)
  if (!answer) return json({ ok: false, message: "method not allowed" }, 405)
  const token = readToken(req)
  if (!token) return refuse("✗ توكن مفقود", "no_token", 401)

  const sb = createClient(SB_URL, SB_SERVICE, { auth: { persistSession: false } })
  let userId: string | null
  try { userId = await findUser(sb, token) } catch (e) {
    logProblem("AUTH", e)
    return refuse("⚠️ ما قدرنا نفحص التوكن، جرّب بعد شوي", "db_error", 500)
  }
  if (!userId) return refuse("✗ توكن غير صالح", "bad_token", 401)
  return answer(sb, userId, req)
})
