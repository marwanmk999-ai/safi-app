// سؤال الموديل وفحص جوابه
import { transactionDay } from "./day.ts"

const MODEL = "claude-haiku-4-5"
const MAX_TOKENS = 300
const API_URL = "https://api.anthropic.com/v1/messages"
/** حين لا تذكر الرسالة التاجر ولا المرسل */
export const UNKNOWN_MERCHANT = "غير محدد"

const SYSTEM_PROMPT = `أنت محلل رسائل بنكية. أعد JSON فقط بلا أي نص آخر، بالمخطط:
{"is_transaction":bool,"amount":number,"currency":"ISO4217","merchant":string,
"type":"expense"|"income","category":string,"occurred_at":string|null,"confidence":number}
التصنيفات المسموحة: طعام، مواصلات، اشتراكات، أدوات عمل، فواتير، تسوق، صحة، ترفيه، سكن، أخرى.
رسالة OTP أو إعلان أو استعلام رصيد => {"is_transaction":false}.
كن متحفظًا بالثقة: إن لم يتضح المبلغ أو العملة بيقين، أنزل confidence تحت 0.8.`

export interface Txn {
  amount: number
  currency: string
  merchant: string
  category: string
  type: "expense" | "income"
  date: string
  confidence: number
}

function extractJson(raw: string): unknown {
  const cleaned = raw.replace(/```json/gi, "").replace(/```/g, "").trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const block = cleaned.match(/\{[\s\S]*\}/)
    if (block) return JSON.parse(block[0])
    throw new Error("invalid_json")
  }
}

export async function askModel(text: string, key: string): Promise<unknown> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, system: SYSTEM_PROMPT, messages: [{ role: "user", content: text }] }),
  })
  if (!res.ok) throw new Error(`anthropic_${res.status}`)
  const data = await res.json()
  return extractJson(data.content?.[0]?.text ?? "")
}

const cleanText = (value: unknown, fallback: string): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback

/** null = ليست معاملة، أو جواب بلا مبلغ وعملة صالحين. text: النص الذي سُئل عنه. */
export function readTransaction(answer: unknown, text: string): Txn | null {
  const a = (answer ?? {}) as Record<string, unknown>
  const amount = Number(a.amount), currency = cleanText(a.currency, "").toUpperCase()
  if (a.is_transaction !== true || !Number.isFinite(amount) || amount <= 0 || !/^[A-Z]{3}$/.test(currency)) return null

  const confidence = Number(a.confidence)
  return {
    amount,
    currency,
    merchant: cleanText(a.merchant, UNKNOWN_MERCHANT),
    category: cleanText(a.category, "أخرى"),
    type: a.type === "income" ? "income" : "expense",
    date: transactionDay(a.occurred_at, text),
    // ثقة مفقودة أو خارج المدى تُعامل كمنخفضة: لا تسجيل صامت خاطئ
    confidence: Number.isFinite(confidence) ? Math.min(Math.max(confidence, 0), 1) : 0,
  }
}
