// كشف التكرار. الشراء الواحد قد يصل مرتين: رسالة البنك ودفعة Apple Pay، أو الرسالة نفسها مرتين.
// وشراءان بالمبلغ نفسه خلال دقائق قد يكونان حقيقيين (قهوتان)، فلا يجوز أن يضيع الثاني بصمت.
import { qatarDay } from "./day.ts"
import { normalize } from "./gate.ts"
import { sha256Hex } from "./hash.ts"

export const DUPLICATE_WINDOW_MS = 10 * 60_000
/** نصّا الشراء الواحد يُحفظان معًا في سجله، وبينهما هذا السطر. */
export const JOINT = "\n———\n"

// ساعة العملية داخل النص: تكتبها رسائل البنك عادةً، ولا تكتبها دفعة Apple Pay
const CLOCK_TIME = /(?<!\d)\d{1,2}:\d{2}(?!\d)/
// كلام لا يكتبه إلا البنك، وكلام قد يكون اسم البطاقة في دفعة Apple Pay أيضًا
const BANK_ONLY =
  /purchase|withdr|transfer|payment|deposit|spent|charged|recharge|direct debit|(?:debit|credit)ed|\b(?:pos|atm|account|a\/c|bal|balance|bill|fees?|sent|paid|received)\b|خصم|شراء|سحب|حوال|تحويل|دفع|مشتريات|رصيد|حساب|عملي|سداد|تسديد|فاتور|رسوم|[إا]يداع|[أإا]رسا?ل|(?<!\p{L})تمت?(?!\p{L})/iu
const CARD_NAME = /debit|credit|\bcard\b|بطاق/iu
const isBankText = (text: string): boolean => BANK_ONLY.test(text) || CARD_NAME.test(text)

/** عملية سُجّلت قبلها بالمبلغ والعملة نفسيهما ضمن المهلة. raw: نص رسالتها، أو نصّا جهتيها. */
export interface Earlier {
  id: string
  raw: string
  isSure: boolean
}
/**
 * new       → لا شبيه لها
 * repeated  → العملية نفسها: النص نفسه بساعته، أو الجهة الثانية لشراء وصل من جهة واحدة (partner)
 * suspected → شبيهة وقد تكون حقيقية: تُحفظ «بحاجة تأكيد»
 */
export type Verdict = { kind: "new" | "suspected" } | { kind: "repeated"; partner?: Earlier }

/**
 * نصّان أحدهما من البنك والثاني من Apple Pay: الساعة في أحدهما، والآخر لا يتكلم كلام البنك، وإلا فهما
 * عمليتان (شراء بساعته وتحويل بلا ساعة). وإن خلا من الساعة كلاهما، فكلام البنك في أحدهما.
 */
function areTwoSides(a: string, b: string): boolean {
  const hasClock = CLOCK_TIME.test(a)
  if (hasClock !== CLOCK_TIME.test(b)) return !BANK_ONLY.test(hasClock ? b : a)
  return !hasClock && isBankText(a) !== isBankText(b)
}

export function judgeExpense(raw: string, earlier: readonly Earlier[]): Verdict {
  if (earlier.length === 0) return { kind: "new" }
  const text = normalize(raw)
  // بلا نص: عملية أُدخلت باليد. نصّان: شراء وصل من جهتيه، فلا يبتلع ثالثًا
  const seen = earlier.map((row) => ({ row, texts: row.raw.split(JOINT).map(normalize).filter(Boolean) }))
  if (CLOCK_TIME.test(text) && seen.some(({ texts }) => texts.includes(text))) return { kind: "repeated" }
  const match = seen.find(({ texts }) => texts.length === 1 && areTwoSides(texts[0], text))
  return match ? { kind: "repeated", partner: match.row } : { kind: "suspected" }
}

/**
 * رقم ثابت للرسالة، يُحفظ به الدخل لأن جدوله لا يحفظ النص ولا الحالة: إعادة إرسالها تصطدم بالمفتاح الأساسي
 * فلا تُحفظ مرتين، وأي اختلاف في النص (الساعة، الرصيد) إيداع آخر. ونص بلا ساعة قد يتكرر بحق (راتب كل شهر)،
 * فيثبت رقمه دقائق لا يومًا. السرّ يمنع من يرى الجدول من تخمين النص من رقمه.
 */
export async function messageId(secret: string, userId: string, raw: string): Promise<string> {
  const text = normalize(raw)
  const period = CLOCK_TIME.test(text) ? qatarDay() : Math.floor(Date.now() / DUPLICATE_WINDOW_MS)
  const hex = await sha256Hex([secret, userId, period, text].join("\n"))
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(12, 15)}-8${hex.slice(15, 18)}-${hex.slice(18, 30)}` // UUID v8
}
