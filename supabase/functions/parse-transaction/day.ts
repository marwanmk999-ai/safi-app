// الأيام كما يراها صاحب التلفون، لا كما يراها الخادم: بعد منتصف الليل في قطر يبقى الخادم في أمس ثلاث ساعات.
const DAY_MS = 86_400_000
const QATAR_OFFSET_MS = 3 * 3_600_000 // قطر والأردن، صيفًا وشتاءً
const FRESH_DAYS = 20 // قلب اليوم والشهر يُبعد التاريخ ٢٧ يومًا على الأقل

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
export const qatarDay = (): string => new Date(Date.now() + QATAR_OFFSET_MS).toISOString().slice(0, 10)

/** اليوم الذي يطلبه التلفون، إن كان على بُعد يوم واحد من يومنا */
export const phoneDay = (asked: string | null, today = qatarDay()): string =>
  [-1, 0, 1].map((n) => addDays(today, n)).find((day) => day === asked) ?? today

const isRealDay = (day: string): boolean => !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && addDays(day, 0) === day

/** هل كُتب هذا اليوم في النص؟ وحده (5 أو 05) أو داخل تاريخ ملتصق (20261205) */
const isWritten = (date: string, text: string): boolean => new RegExp(`(?<!\\d)(?:0?${Number(date)}(?!\\d)|(?=\\d{6})\\d*${date})`).test(text)

/**
 * يوم العملية كما قرأه الموديل. وقد يقلب اليوم والشهر («05/12» ← 12 أيار) أو يخمّن سنة لم تُكتب، فتختفي
 * العملية في شهر بعيد: إن بَعُد ما قرأه، نأخذ من قراءاته الأخرى ما يقع قريبًا من اليوم. وبلا تاريخ: اليوم.
 * وتاريخ لا يذكره النص اختراع من الموديل (دفعة Apple Pay بلا تاريخ): اليوم.
 */
export function transactionDay(given: unknown, text: string, today = qatarDay()): string {
  const [day, year, month, date] = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(given ?? "")) ?? []
  if (!day || !isWritten(date, text)) return today
  const thisYear = today.slice(0, 4), lastYear = String(Number(thisYear) - 1)
  const readings = [year, thisYear, lastYear].flatMap((y) => [`${y}-${month}-${date}`, `${y}-${date}-${month}`]).filter(isRealDay)
  const isNear = (reading: string) => reading >= addDays(today, -FRESH_DAYS) && reading <= addDays(today, 1)
  const isOld = isRealDay(day) && day < today // رسالة قديمة أرسلها صاحبها بيده
  return readings.find(isNear) ?? (isOld ? day : today)
}
